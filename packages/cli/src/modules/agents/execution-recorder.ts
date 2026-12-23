import type { StreamChunk } from '@n8n/agents';
import {
	applyForwardedChildChunk,
	emptyChildTrace,
	settleChildTrace,
	unwrapToolCatalogCall,
	WORKFLOW_WAIT_SUSPEND_TYPE,
	type PersistedChildTrace,
	type AgentBackgroundJobSignal,
	type ToolCallSimulation,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { isSensitiveKey } from '@n8n/utils/redaction/sensitive-key';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';
import escapeRegExp from 'lodash/escapeRegExp';
import { isDeepStrictEqual } from 'node:util';
import {
	extractFromAICalls,
	isBlankFromAINumberDefault,
	isFromAIOnlyExpression,
	type FromAIArgument,
} from 'n8n-workflow';

import type { ToolRegistry, ToolRegistryEntry } from './tool-registry';
import { readableAgentErrorMessage } from './utils/readable-agent-error';

/** Cap on child trace characters persisted per delegation. Tighter than the
 *  live forwarding budget because this is written into every parent execution row. */
const CHILD_TRACE_PERSIST_CHAR_BUDGET = 4_000;
const TIMELINE_BLOCK_MAX_DURATION_MS = 1_000;

/**
 * Walk a nodeParameters tree and substitute templated values with what the
 * LLM passed: both `$fromAI('key', ...)` placeholders and `={{ $json.path }}`
 * lookups (the LLM's structured input is the node's `$json` at runtime — see
 * `node-tool-factory.ts` where input flows in as `[{ json: input }]`). Used
 * when recording a `kind: 'node'` tool call so the timeline shows the values
 * the node would have run with, not the raw template strings the user
 * configured.
 *
 * Pure best-effort: parsing failures fall through to the raw string. The
 * goal is a clearer log entry, not exact expression-engine fidelity.
 */
function resolveTemplatesInValue(value: unknown, llmArgs: Record<string, unknown>): unknown {
	if (typeof value === 'string') return resolveTemplatesInString(value, llmArgs);
	if (Array.isArray(value)) return value.map((v) => resolveTemplatesInValue(v, llmArgs));
	if (value !== null && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [k, resolveTemplatesInValue(v, llmArgs)]),
		);
	}
	return value;
}

function resolveTemplatesInString(str: string, llmArgs: Record<string, unknown>): unknown {
	const afterFromAI = resolveFromAIInString(str, llmArgs);
	if (typeof afterFromAI !== 'string') return afterFromAI;
	return resolveJsonRefsInString(afterFromAI, llmArgs);
}

function resolveFromAIArgument(call: FromAIArgument, llmArgs: Record<string, unknown>): unknown {
	if (Object.hasOwn(llmArgs, call.key)) return llmArgs[call.key];
	if (isBlankFromAINumberDefault(call.type, call.defaultValue)) return undefined;
	return call.defaultValue;
}

function resolveFromAIInString(str: string, llmArgs: Record<string, unknown>): unknown {
	if (!str.includes('$fromAI')) return str;

	let calls: ReturnType<typeof extractFromAICalls>;
	try {
		calls = extractFromAICalls(str);
	} catch {
		return str;
	}
	if (calls.length === 0) return str;

	// Full-string `$fromAI(...)` — replace the entire value with the resolved
	// arg so the timeline shows e.g. the literal prompt text, not `={{ ... }}`.
	if (isFromAIOnlyExpression(str)) {
		const resolved = resolveFromAIArgument(calls[0], llmArgs);
		return resolved === undefined ? str : resolved;
	}

	// Mixed-content expression — substitute each `$fromAI(...)` call inline.
	// We re-scan with a forgiving pattern; precise expression-engine rules
	// (e.g. nested calls) aren't supported, but the common case of a single
	// call inside `={{ ... }}` works.
	const pattern = /\$fromAI\s*\([^)]*\)/g;
	return str.replace(pattern, (match) => {
		try {
			const inner = extractFromAICalls(match);
			if (inner.length === 0) return match;
			const resolved = resolveFromAIArgument(inner[0], llmArgs);
			if (resolved === undefined) return match;
			if (typeof resolved === 'object') return JSON.stringify(resolved);
			return String(resolved);
		} catch {
			return match;
		}
	});
}

// Single full-string expression like `={{ $json.foo.bar }}`. Captures the
// dotted path after `$json`. Bracket access and JS expressions are out of
// scope here — this resolver is for display only, not for actual node
// execution.
const FULL_JSON_REF_PATTERN = /^=\s*\{\{\s*\$json((?:\s*\.\s*[a-zA-Z_$][\w$]*)+)\s*\}\}\s*$/;
const INLINE_JSON_REF_PATTERN = /\{\{\s*\$json((?:\s*\.\s*[a-zA-Z_$][\w$]*)+)\s*\}\}/g;

function resolveJsonRefsInString(str: string, llmArgs: Record<string, unknown>): unknown {
	if (!str.startsWith('=') || !str.includes('$json')) return str;

	const fullMatch = str.match(FULL_JSON_REF_PATTERN);
	if (fullMatch) {
		const resolved = lookupJsonPath(llmArgs, fullMatch[1]);
		return resolved === undefined ? str : resolved;
	}

	let replaced = false;
	const out = str.replace(INLINE_JSON_REF_PATTERN, (match, path: string) => {
		const resolved = lookupJsonPath(llmArgs, path);
		if (resolved === undefined) return match;
		replaced = true;
		if (typeof resolved === 'object') return JSON.stringify(resolved);
		return String(resolved);
	});
	return replaced ? out : str;
}

function lookupJsonPath(root: Record<string, unknown>, dottedPath: string): unknown {
	const segments = dottedPath
		.split('.')
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
	let cur: unknown = root;
	for (const seg of segments) {
		if (cur === null || cur === undefined) return undefined;
		if (typeof cur !== 'object' || !Object.hasOwn(cur, seg)) return undefined;
		cur = (cur as Record<string, unknown>)[seg];
	}
	return cur;
}

/**
 * Tool errors arrive on the `tool-result` chunk as raw `Error` instances
 * (see `agent-runtime.ts` → `tool-result` write on `batch.errors`). Persisting
 * those directly produces `"output": {}` because `Error.name`/`message`/`stack`
 * are non-enumerable, so the timeline drops the diagnostic the UI needs. Wrap
 * Errors and bare strings into an enumerable `{ error }` shape; pass through
 * objects that already carry their own shape.
 */
function normaliseToolErrorOutput(output: unknown): unknown {
	if (output instanceof Error) {
		return { error: output.message || output.name || 'Tool execution failed' };
	}
	if (typeof output === 'string') {
		return { error: output };
	}
	return output;
}

function normaliseStreamError(error: unknown): string {
	// The same text as the chat stream showed, so the chat does not change it after a reload.
	const readableMessage = readableAgentErrorMessage(error);
	if (readableMessage) return scrubSecretsInText(readableMessage);
	if (error instanceof Error) {
		return scrubSecretsInText(error.message || error.name || 'Agent execution failed');
	}
	if (typeof error === 'string') return scrubSecretsInText(error);

	const sanitized = sanitizeExecutionLogValue(error);
	try {
		return scrubSecretsInText(JSON.stringify(sanitized));
	} catch {
		return scrubSecretsInText(String(error));
	}
}

const REDACTED_VALUE = '[REDACTED]';
const CIRCULAR_VALUE = '[Circular]';

function sanitizeExecutionLogValue(value: unknown, seen = new WeakSet<object>()): unknown {
	if (typeof value === 'string') return scrubSecretsInText(value);

	if (Array.isArray(value)) {
		if (seen.has(value)) return CIRCULAR_VALUE;
		seen.add(value);
		const sanitized = value.map((item) => sanitizeExecutionLogValue(item, seen));
		seen.delete(value);
		return sanitized;
	}

	if (!isRecord(value)) return value;

	if (seen.has(value)) return CIRCULAR_VALUE;
	seen.add(value);

	const sanitized = Object.fromEntries(
		Object.entries(value).map(([key, item]) => [
			key,
			isSensitiveKey(key) ? REDACTED_VALUE : sanitizeExecutionLogValue(item, seen),
		]),
	);

	seen.delete(value);
	return sanitized;
}

function sanitizeExecutionLogRecord(value: unknown): Record<string, unknown> | undefined {
	const sanitized = sanitizeExecutionLogValue(value);
	return isRecord(sanitized) ? sanitized : undefined;
}

export function buildApprovalArgs(input: unknown, entry?: ToolRegistryEntry): unknown {
	const formattedInput = sanitizeExecutionLogValue(input);
	if (!entry?.nodeParameters || Object.keys(entry.nodeParameters).length === 0) {
		return formattedInput;
	}

	const parameters = sanitizeExecutionLogValue(
		resolveTemplatesInValue(entry.nodeParameters, isRecord(formattedInput) ? formattedInput : {}),
	);
	return {
		parameters: isRecord(parameters) ? parameters : undefined,
		...(isRecord(input) && Object.keys(input).length === 0 ? {} : { input: formattedInput }),
	};
}

function normalizeSummaryText(text: string): string {
	return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function summaryCouldExposeNodeParameter(
	value: unknown,
	input: Record<string, unknown>,
	summary: string,
	masked = false,
): boolean {
	if (Array.isArray(value)) {
		return value.some((item) => summaryCouldExposeNodeParameter(item, input, summary, masked));
	}
	if (isRecord(value)) {
		return Object.entries(value).some(([key, item]) =>
			summaryCouldExposeNodeParameter(item, input, summary, masked || isSensitiveKey(key)),
		);
	}
	if (typeof value !== 'string' && typeof value !== 'number') return false;

	if (typeof value === 'string') {
		const isTemplate = value.includes('$fromAI') || (value.startsWith('=') && value.includes('{{'));
		// The display resolver does not support all expressions in masked parameters.
		if (masked && isTemplate) return true;
		const resolved = isTemplate ? resolveTemplatesInString(value, input) : value;
		if (!isDeepStrictEqual(resolved, sanitizeExecutionLogValue(resolved))) return true;
	}

	// A fixed value does not hide the summary unless the summary repeats it.
	if (!masked) return false;
	const text = normalizeSummaryText(String(value));
	if (!text) return false;
	return text.length > 3
		? summary.includes(text)
		: new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(text)}(?![\\p{L}\\p{N}_])`, 'u').test(summary);
}

export function approvalSummaryNeedsRedaction(
	input: unknown,
	summary: string,
	entry?: ToolRegistryEntry,
): boolean {
	return (
		!isDeepStrictEqual(input, sanitizeExecutionLogValue(input)) ||
		(entry?.nodeParameters !== undefined &&
			summaryCouldExposeNodeParameter(
				entry.nodeParameters,
				isRecord(input) ? input : {},
				normalizeSummaryText(summary),
			))
	);
}

export interface RecordedUsage {
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
}

export type TimelineEvent =
	| { type: 'input'; messageId: string; timestamp: number }
	| { type: 'background-task-signal'; signal: AgentBackgroundJobSignal; timestamp: number }
	| { type: 'text'; content: string; timestamp: number; endTime?: number }
	| { type: 'reasoning'; content: string; timestamp: number; endTime?: number }
	| {
			type: 'tool-call';
			kind: ToolRegistryEntry['kind'];
			name: string;
			toolCallId: string;
			input: unknown;
			output: unknown;
			startTime: number;
			endTime: number;
			success: boolean;
			canceled?: boolean;
			workflowId?: string;
			workflowName?: string;
			workflowExecutionId?: string;
			triggerType?: string;
			nodeType?: string;
			nodeTypeVersion?: number;
			nodeDisplayName?: string;
			/**
			 * Configured node parameters from the agent's JSON config (only set
			 * for `kind: 'node'`). The LLM's runtime args go into `input`; this
			 * field carries the node's actual configuration so the session-
			 * detail viewer can show what the node was set up to do.
			 */
			nodeParameters?: Record<string, unknown>;
			childTrace?: PersistedChildTrace;
			/** Host-only data from the tool's `toTraceOutput`, e.g. recalled memory entry ids. */
			traceOutput?: unknown;
			/** How the tool call ran in a test run (safe testing). */
			simulation?: ToolCallSimulation;
	  }
	| {
			type: 'suspension';
			toolName: string;
			toolCallId: string;
			timestamp: number;
			input?: unknown;
			suspendPayload?: unknown;
	  }
	| {
			type: 'hitl-response';
			toolCallId: string;
			response: unknown;
			timestamp: number;
	  }
	| {
			type: 'guardrail';
			code: string;
			timestamp: number;
	  }
	| {
			/** A custom event that a system-agent provider emitted during the turn. */
			type: 'host-event';
			name: string;
			/** A later event with the same name and key replaces this one. */
			key?: string;
			payload: unknown;
			timestamp: number;
	  };

/**
 * Collects execution data from agent stream chunks.
 * Used to build an execution record after a message cycle completes.
 */
export interface MessageRecord {
	assistantResponse: string;
	model: string | null;
	finishReason: string;
	usage: RecordedUsage | null;
	totalCost: number | null;
	/** Input tokens read from the prompt cache. A subset of `usage.promptTokens`. */
	cacheReadTokens: number | null;
	/** Input tokens written to the prompt cache. A subset of `usage.promptTokens`. */
	cacheWriteTokens: number | null;
	timeline: TimelineEvent[];
	startTime: number;
	duration: number;
	error: string | null;
	guardrailCode: string | null;
}

export class ExecutionRecorder {
	private readonly registry: ToolRegistry;

	constructor(
		registry?: ToolRegistry,
		private readonly onTimelineSnapshot?: (timeline: TimelineEvent[]) => void,
		backgroundJobSignal?: AgentBackgroundJobSignal,
		startedAt: Date = new Date(),
		seed?: TimelineEvent[],
	) {
		this.startTime = startedAt.getTime();
		this.registry = registry ?? new Map();
		if (seed) {
			const closedAt = Date.now();
			this.timeline = seed.map((event) =>
				event.type === 'tool-call' && event.endTime === 0
					? {
							...event,
							endTime: closedAt,
							success: false,
							output: 'n8n restarted before this step finished.',
						}
					: event,
			);
		}

		if (backgroundJobSignal) {
			this.timeline.push({
				type: 'background-task-signal',
				timestamp: this.startTime,
				signal: {
					...(backgroundJobSignal.isFinal ? { isFinal: true } : {}),
					tasks: backgroundJobSignal.tasks.map(({ id, title, kind, status, files }) => ({
						id,
						title: scrubSecretsInText(title),
						kind,
						status,
						...(files?.length
							? {
									files: files.map((file) => ({
										...file,
										fileName: scrubSecretsInText(file.fileName),
									})),
								}
							: {}),
					})),
				},
			});
		}
	}

	private textParts: string[] = [];

	/** Text buffer for the current segment (flushed to timeline on boundaries). */
	private textBuffer: string[] = [];

	/** Reasoning buffer for the current segment (kept separate from user-facing text). */
	private reasoningBuffer: string[] = [];

	private model: string | null = null;

	private finishReason = 'unknown';

	private guardrailCode: string | null = null;

	private usage: RecordedUsage | null = null;

	private totalCost: number | null = null;

	private cacheReadTokens: number | null = null;

	private cacheWriteTokens: number | null = null;

	private timeline: TimelineEvent[] = [];

	/** Wall-clock when the first text-delta of the current segment arrived. */
	private textStartTime: number | null = null;

	/** Wall-clock when the current reasoning segment started. */
	private reasoningStartTime: number | null = null;

	private timelineSnapshotTimer?: NodeJS.Timeout;

	private _suspended = false;

	private error: string | null = null;

	private readonly startTime: number;

	private childTraceChars = new Map<string, number>();

	/** Record additional input only after its transaction commits. */
	recordInputs(events: Array<Extract<TimelineEvent, { type: 'input' }>>): void {
		this.flushReasoningBuffer();
		this.flushTextBuffer();
		for (const event of events) {
			if (this.timeline.some((item) => item.type === 'input' && item.messageId === event.messageId))
				continue;
			this.appendCompletedEvent(event);
		}
	}

	/** Record the human response that caused a suspended tool call to resume. */
	recordHitlResponse(toolCallId: string, response: unknown): void {
		this.flushReasoningBuffer();
		this.flushTextBuffer();
		// The workflow wake-up arrives before its approval result is read.
		const wakeUp = this.timeline.findIndex(
			(event) =>
				event.type === 'hitl-response' &&
				event.toolCallId === toolCallId &&
				isRecord(event.response) &&
				event.response.type === 'workflow_finished',
		);
		if (wakeUp !== -1 && isRecord(response) && typeof response.approved === 'boolean') {
			this.timeline.splice(wakeUp, 1);
		}
		this.appendCompletedEvent({
			type: 'hitl-response',
			toolCallId,
			response: sanitizeExecutionLogValue(response),
			timestamp: Date.now(),
		});
	}

	/**
	 * Record a custom host event at its position in the turn. The payload is
	 * stored as the host sent it. Host code builds it, not the model, and the
	 * secret heuristics of the other recorded values damage ordinary fields
	 * such as `credentialType`. When the turn already has an event with the
	 * same name and key, the new payload replaces the old one in its position.
	 * Returns the recorded event, so that the live stream can send the same
	 * payload.
	 */
	recordHostEvent(
		name: string,
		payload: unknown,
		key?: string,
	): Extract<TimelineEvent, { type: 'host-event' }> {
		// Copy, so a host that changes the object later does not change the record.
		const recorded = structuredClone(payload);
		if (key !== undefined) {
			const index = this.timeline.findIndex(
				(item) => item.type === 'host-event' && item.name === name && item.key === key,
			);
			const existing = this.timeline[index];
			if (existing?.type === 'host-event') {
				const replaced = { ...existing, payload: recorded };
				this.timeline[index] = replaced;
				// Text or reasoning can still stream here, so keep it in the snapshot.
				this.emitTimelineSnapshot(this.activeBlock());
				return replaced;
			}
		}
		this.flushReasoningBuffer();
		this.flushTextBuffer();
		const event: Extract<TimelineEvent, { type: 'host-event' }> = {
			type: 'host-event',
			name,
			...(key !== undefined ? { key } : {}),
			payload: recorded,
			timestamp: Date.now(),
		};
		this.appendCompletedEvent(event);
		return event;
	}

	/** Feed a stream chunk into the recorder. */
	record(
		chunk:
			| StreamChunk
			| ((StreamChunk & { type: 'tool-result' }) & { simulation?: ToolCallSimulation }),
	): void {
		switch (chunk.type) {
			case 'text-delta':
				this.flushReasoningBuffer();
				if (this.textStartTime === null) {
					this.textStartTime = Date.now();
				}
				this.textParts.push(chunk.delta);
				this.textBuffer.push(chunk.delta);
				this.scheduleTimelineSnapshot();
				break;
			case 'reasoning-start':
				this.flushTextBuffer();
				this.flushReasoningBuffer();
				this.reasoningStartTime = Date.now();
				break;
			case 'reasoning-delta':
				this.flushTextBuffer();
				if (this.reasoningStartTime === null) {
					this.reasoningStartTime = Date.now();
				}
				this.reasoningBuffer.push(chunk.delta);
				this.scheduleTimelineSnapshot();
				break;
			case 'reasoning-end':
				this.flushReasoningBuffer();
				break;
			case 'tool-call':
				this.recordToolCall(chunk.toolCallId, chunk.toolName, chunk.input);
				break;
			case 'tool-approval':
				if (chunk.phase === 'resolved') {
					this.recordHitlResponse(chunk.toolCallId, chunk.response);
				} else {
					this.flushReasoningBuffer();
					this.flushTextBuffer();
					this.appendCompletedEvent({
						type: 'suspension',
						toolName: chunk.toolName,
						toolCallId: chunk.toolCallId,
						timestamp: Date.now(),
						suspendPayload: sanitizeExecutionLogValue(chunk.request),
					});
				}
				break;
			case 'tool-execution-start':
				this.recordToolExecutionStart(chunk.toolCallId, chunk.startTime);
				break;
			case 'tool-execution-end':
				this.recordToolExecutionEnd(chunk.toolCallId, chunk.isError, chunk.endTime);
				break;
			case 'subagent-chunk': {
				if (chunk.parentToolCallId === undefined) break;
				const entry = this.findOpenTimelineToolCall(chunk.parentToolCallId);
				if (!entry) break;
				let inner = chunk.chunk;
				if (inner.type === 'text-delta' || inner.type === 'reasoning-delta') {
					// Trim rather than skip whole: a delta straddling the cap would
					// otherwise be persisted in full and overshoot it.
					const used = this.childTraceChars.get(chunk.parentToolCallId) ?? 0;
					const remaining = CHILD_TRACE_PERSIST_CHAR_BUDGET - used;
					if (remaining <= 0) break;
					const delta = inner.delta.slice(0, remaining);
					this.childTraceChars.set(chunk.parentToolCallId, used + delta.length);
					inner = { ...inner, delta };
				}
				entry.childTrace ??= emptyChildTrace();
				applyForwardedChildChunk(entry.childTrace, inner);
				this.scheduleTimelineSnapshot();
				break;
			}
			case 'tool-result':
				this.recordToolResult(chunk);
				break;
			case 'usage':
				this.usage = {
					promptTokens: chunk.usage.promptTokens,
					completionTokens: chunk.usage.completionTokens,
					totalTokens: chunk.usage.totalTokens,
				};
				this.model = chunk.model;
				this.totalCost = chunk.usage.cost ?? null;
				break;
			case 'finish':
				this.flushReasoningBuffer();
				this.flushTextBuffer();
				if (chunk.guardrail) {
					this.guardrailCode = chunk.guardrail.code;
					this.appendCompletedEvent({
						type: 'guardrail',
						code: chunk.guardrail.code,
						timestamp: Date.now(),
					});
				}
				this.finishReason = chunk.finishReason;
				if (chunk.usage) {
					this.usage = {
						promptTokens: chunk.usage.promptTokens,
						completionTokens: chunk.usage.completionTokens,
						totalTokens: chunk.usage.totalTokens,
					};
					this.totalCost = chunk.usage.cost ?? null;
					this.cacheReadTokens = chunk.usage.inputTokenDetails?.cacheRead ?? null;
					this.cacheWriteTokens = chunk.usage.inputTokenDetails?.cacheWrite ?? null;
				}
				this.model = chunk.model ?? this.model;
				break;
			case 'tool-call-suspended':
				this.flushReasoningBuffer();
				this.flushTextBuffer();
				this._suspended = true;
				if (
					isRecord(chunk.suspendPayload) &&
					chunk.suspendPayload.type === WORKFLOW_WAIT_SUSPEND_TYPE &&
					!this.timeline.some(
						(event) => event.type === 'hitl-response' && event.toolCallId === chunk.toolCallId,
					) &&
					this.timeline.some(
						(event) =>
							event.type === 'suspension' &&
							event.toolCallId === chunk.toolCallId &&
							isRecord(event.suspendPayload) &&
							event.suspendPayload.type === 'approval',
					)
				)
					break;
				this.appendCompletedEvent({
					type: 'suspension',
					toolName: chunk.toolName ?? '',
					toolCallId: chunk.toolCallId ?? '',
					timestamp: Date.now(),
					...(chunk.input !== undefined && {
						input: sanitizeExecutionLogValue(chunk.input),
					}),
					...(chunk.suspendPayload !== undefined && {
						suspendPayload: sanitizeExecutionLogValue(chunk.suspendPayload),
					}),
				});
				break;
			case 'error': {
				this.flushReasoningBuffer();
				this.flushTextBuffer();
				this.error ??= normaliseStreamError(chunk.error);
				break;
			}
		}
	}

	/** Whether the stream ended with a tool-call suspension (incomplete cycle). */
	get suspended(): boolean {
		return this._suspended;
	}

	get startedAt(): Date {
		return new Date(this.startTime);
	}

	/** Build the final message record after the stream has ended. */
	getMessageRecord(): MessageRecord {
		clearTimeout(this.timelineSnapshotTimer);
		this.timelineSnapshotTimer = undefined;
		this.flushReasoningBuffer();
		this.flushTextBuffer();
		return {
			assistantResponse: this.textParts.join(''),
			model: this.model,
			finishReason: this.finishReason,
			usage: this.usage,
			totalCost: this.totalCost,
			cacheReadTokens: this.cacheReadTokens,
			cacheWriteTokens: this.cacheWriteTokens,
			timeline: this.timeline,
			startTime: this.startTime,
			duration: Date.now() - this.startTime,
			error: this.error,
			guardrailCode: this.guardrailCode,
		};
	}

	/** Flush accumulated text into a timeline event. */
	private flushTextBuffer(): void {
		if (this.textStartTime !== null && this.timelineSnapshotTimer) {
			clearTimeout(this.timelineSnapshotTimer);
			this.timelineSnapshotTimer = undefined;
		}
		if (this.textBuffer.length === 0) return;
		const content = this.textBuffer.join('');
		if (content.trim()) {
			const now = Date.now();
			this.appendCompletedEvent({
				type: 'text',
				content,
				// Generation start (first text-delta) → end (now). Falls back to `now`
				// if no start was recorded (defensive: empty segment shouldn't reach here).
				timestamp: this.textStartTime ?? now,
				endTime: now,
			});
		}
		this.textBuffer = [];
		this.textStartTime = null;
	}

	/** Flush accumulated reasoning without including it in `assistantResponse`. */
	private flushReasoningBuffer(): void {
		if (this.reasoningStartTime !== null && this.timelineSnapshotTimer) {
			clearTimeout(this.timelineSnapshotTimer);
			this.timelineSnapshotTimer = undefined;
		}
		if (this.reasoningBuffer.length === 0) {
			this.reasoningStartTime = null;
			return;
		}
		const content = this.reasoningBuffer.join('');
		if (content.trim()) {
			const now = Date.now();
			this.appendCompletedEvent({
				type: 'reasoning',
				content,
				timestamp: this.reasoningStartTime ?? now,
				endTime: now,
			});
		}
		this.reasoningBuffer = [];
		this.reasoningStartTime = null;
	}

	private scheduleTimelineSnapshot(): void {
		if (this.timelineSnapshotTimer) return;
		this.timelineSnapshotTimer = setTimeout(() => {
			this.timelineSnapshotTimer = undefined;
			this.emitTimelineSnapshot(this.activeBlock());
		}, TIMELINE_BLOCK_MAX_DURATION_MS);
		this.timelineSnapshotTimer.unref();
	}

	/**
	 * Record a discrete `tool-call` chunk from the stream. The matching
	 * `tool-result` chunk closes the timeline entry.
	 */
	private recordToolCall(toolCallId: string, name: string, input: unknown): void {
		this.flushReasoningBuffer();
		this.flushTextBuffer();

		const { toolName: effectiveName, args: effectiveInput } = unwrapToolCatalogCall(name, input);
		const recordedInput = sanitizeExecutionLogValue(effectiveInput);

		const entry = this.registry.get(effectiveName);
		// Resolve both `$fromAI(...)` placeholders and simple `={{ $json.x }}`
		// references in nodeParameters using the LLM's args, so the timeline
		// shows the values the node would have run with (e.g. the actual
		// prompt text) rather than raw template strings.
		const llmArgs =
			effectiveInput !== null && typeof effectiveInput === 'object'
				? (effectiveInput as Record<string, unknown>)
				: {};
		const resolvedNodeParameters =
			entry?.nodeParameters !== undefined
				? sanitizeExecutionLogRecord(resolveTemplatesInValue(entry.nodeParameters, llmArgs))
				: undefined;
		this.timeline.push({
			type: 'tool-call',
			kind: entry?.kind ?? 'tool',
			name: effectiveName,
			toolCallId,
			input: recordedInput,
			output: undefined as unknown,
			startTime: Date.now(),
			endTime: 0,
			success: false,
			workflowId: entry?.workflowId,
			workflowName: entry?.workflowName,
			triggerType: entry?.triggerType,
			nodeType: entry?.nodeType,
			nodeTypeVersion: entry?.nodeTypeVersion,
			nodeDisplayName: entry?.nodeDisplayName,
			nodeParameters: resolvedNodeParameters,
		});
	}

	/**
	 * Real per-tool execution start, bridged from the runtime event bus. The
	 * `tool-call` chunk only marks when the model emitted the call; this marks
	 * when the handler actually started. Uses the server-stamped `startTime`
	 * carried on the chunk so the persisted duration matches the live one
	 * exactly (the FE reads the same value off the stream).
	 */
	private recordToolExecutionStart(toolCallId: string, startTime: number): void {
		if (!toolCallId) return;
		const entry = this.findOpenTimelineToolCall(toolCallId);
		if (entry) {
			entry.startTime = startTime;
			this.emitTimelineSnapshot();
		}
	}

	/**
	 * Real per-tool execution end, bridged from the runtime event bus. Closes
	 * the timeline entry with the server-stamped finish time so concurrently-
	 * executed tools keep distinct durations — the batched `tool-result` chunks
	 * all arrive together and would otherwise share a single end timestamp.
	 */
	private recordToolExecutionEnd(toolCallId: string, isError: boolean, endTime: number): void {
		if (!toolCallId) return;
		const entry = this.findOpenTimelineToolCall(toolCallId);
		if (entry) {
			entry.endTime = endTime;
			entry.success = !isError;
			if (entry.childTrace) settleChildTrace(entry.childTrace);
			this.emitTimelineSnapshot();
		}
	}

	/** Most recent not-yet-closed timeline tool-call entry for a tool call id. */
	private findOpenTimelineToolCall(
		toolCallId: string,
	): (TimelineEvent & { type: 'tool-call' }) | undefined {
		return [...this.timeline]
			.reverse()
			.find(
				(e): e is TimelineEvent & { type: 'tool-call' } =>
					e.type === 'tool-call' && e.toolCallId === toolCallId && e.endTime === 0,
			);
	}

	/**
	 * Record a discrete `tool-result` chunk from the stream. Closes the
	 * matching open timeline entry by `toolCallId` (preferred) or by name as
	 * a fallback.
	 *
	 * On HITL/approval resume, the SDK replays the `tool-result` for the
	 * pending call without a preceding `tool-call`, so there is no open
	 * timeline entry to close. In that case we synthesize one from the
	 * registry so workflow rows and execution-log links still render.
	 */
	private recordToolResult(
		chunk: (StreamChunk & { type: 'tool-result' }) & { simulation?: ToolCallSimulation },
	): void {
		const { toolCallId, toolName: name, output } = chunk;
		// The detail can hold a raw simulator error, so it is scrubbed like the output.
		const simulation =
			chunk.simulation?.detail !== undefined
				? { ...chunk.simulation, detail: scrubSecretsInText(chunk.simulation.detail) }
				: chunk.simulation;
		const isError = chunk.isError === true;
		const canceled = chunk.canceled === true;
		const recordedOutput = sanitizeExecutionLogValue(
			isError ? normaliseToolErrorOutput(output) : output,
		);
		const traceOutput =
			chunk.traceOutput !== undefined ? sanitizeExecutionLogValue(chunk.traceOutput) : undefined;

		const pendingTimeline = [...this.timeline]
			.reverse()
			.find(
				(e): e is TimelineEvent & { type: 'tool-call' } =>
					e.type === 'tool-call' &&
					(toolCallId ? e.toolCallId === toolCallId : e.name === name && e.endTime === 0),
			);
		if (pendingTimeline) {
			pendingTimeline.output = recordedOutput;
			pendingTimeline.success = !isError;
			if (canceled) pendingTimeline.canceled = true;
			if (traceOutput !== undefined) pendingTimeline.traceOutput = traceOutput;
			if (simulation) pendingTimeline.simulation = simulation;
			// `tool-execution-end` (real per-tool finish) normally closed this entry
			// already; only fall back to the batched result time if it never fired.
			if (pendingTimeline.endTime === 0) {
				pendingTimeline.endTime = Date.now();
			}
			if (pendingTimeline.childTrace) settleChildTrace(pendingTimeline.childTrace);

			if (pendingTimeline.kind === 'workflow' && isRecord(recordedOutput)) {
				const execId = recordedOutput.executionId;
				if (typeof execId === 'string') {
					pendingTimeline.workflowExecutionId = execId;
				}
			}
			this.emitTimelineSnapshot();
			return;
		}

		this.flushReasoningBuffer();
		this.flushTextBuffer();
		const entry = this.registry.get(name);
		const now = Date.now();
		const synthesized: TimelineEvent = {
			type: 'tool-call',
			kind: entry?.kind ?? 'tool',
			name,
			toolCallId,
			input: undefined,
			output: recordedOutput,
			startTime: now,
			endTime: now,
			success: !isError,
			...(canceled ? { canceled: true } : {}),
			...(traceOutput !== undefined ? { traceOutput } : {}),
			...(simulation ? { simulation } : {}),
			workflowId: entry?.workflowId,
			workflowName: entry?.workflowName,
			triggerType: entry?.triggerType,
			nodeType: entry?.nodeType,
			nodeTypeVersion: entry?.nodeTypeVersion,
			nodeDisplayName: entry?.nodeDisplayName,
			nodeParameters:
				entry?.nodeParameters !== undefined
					? sanitizeExecutionLogRecord(entry.nodeParameters)
					: undefined,
		};
		if (synthesized.kind === 'workflow' && isRecord(recordedOutput)) {
			const execId = recordedOutput.executionId;
			if (typeof execId === 'string') {
				synthesized.workflowExecutionId = execId;
			}
		}
		this.appendCompletedEvent(synthesized);
	}

	private appendCompletedEvent(event: TimelineEvent): void {
		this.timeline.push(event);
		this.emitTimelineSnapshot();
	}

	/** The text or reasoning block that still streams, as it would be flushed now. */
	private activeBlock(): TimelineEvent | undefined {
		const now = Date.now();
		if (this.textStartTime !== null && this.textBuffer.length > 0) {
			return {
				type: 'text',
				content: this.textBuffer.join(''),
				timestamp: this.textStartTime,
				endTime: now,
			};
		}
		if (this.reasoningStartTime !== null && this.reasoningBuffer.length > 0) {
			return {
				type: 'reasoning',
				content: this.reasoningBuffer.join(''),
				timestamp: this.reasoningStartTime,
				endTime: now,
			};
		}
		return undefined;
	}

	private emitTimelineSnapshot(activeEvent?: TimelineEvent): void {
		if (!this.onTimelineSnapshot) return;
		const timeline = activeEvent ? [...this.timeline, activeEvent] : this.timeline;
		this.onTimelineSnapshot(structuredClone(timeline));
	}
}
