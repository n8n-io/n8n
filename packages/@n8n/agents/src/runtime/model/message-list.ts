import type { ProviderOptions } from '@ai-sdk/provider-utils';
import type { ModelMessage, SystemModelMessage } from 'ai';

import { toAiMessages } from './messages';
import { filterLlmMessages, getCreatedAt, markRuntimeMessage } from '../../sdk/message';
import { detectLoadedSkills } from '../../skills/loaded-skills';
import type { MemoryClock } from '../../types/sdk/memory';
import type { SerializedMessageList } from '../../types/runtime/message-list';
import type {
	AgentDbMessage,
	AgentMessage,
	ContentToolCall,
	ToolCallSuspensionInfo,
} from '../../types/sdk/message';
import type { ReasoningReplayScope } from '../../types/sdk/provider';
import type { JSONValue } from '../../types/utils/json';
import { stringifyError } from '../loop/runtime-helpers';
import { compareKeyset } from '../memory/memory-store';
import { withoutAnthropicSignatures } from './encrypted-reasoning';
import { stripOrphanedToolMessages } from '../memory/strip-orphaned-tool-messages';
import {
	extractOffloadedToolResultReferences,
	formatOffloadedToolResultsReminder,
} from '../memory/tool-result-memory';

export type { SerializedMessageList };

/**
 * Synthetic user message prepended to the LLM window when observation masking
 * leaves it empty or starting with a non-user message. Built per `forLlm` call —
 * never added to the list, persisted, or serialized.
 */
export const OBSERVATION_CONTINUATION_REMINDER =
	'<system-reminder>Earlier conversation was reviewed for memory. Use the observation log if one is present. Continue the task from the available context. Do not repeat completed work. Do not mention this memory processing to the user.</system-reminder>';

/**
 * Put the notes at the start of the first user message, so the model reads
 * the notes and then the request in one turn. A new user message carries
 * them when the window does not start with one.
 */
function prependNotes(messages: ModelMessage[], notes: string): void {
	const first = messages[0];
	if (first?.role !== 'user') {
		messages.unshift(markRuntimeMessage({ role: 'user', content: notes }));
		return;
	}
	const parts =
		typeof first.content === 'string'
			? [{ type: 'text' as const, text: first.content }]
			: first.content;
	messages[0] = { ...first, content: [{ type: 'text', text: notes }, ...parts] };
}

export type LlmContext = {
	system: SystemModelMessage | SystemModelMessage[];
	messages: ModelMessage[];
};

/**
 * Build the system message(s) for an LLM call. `baseInstructions` is always
 * the cached, stable message. Observation-log memory and volatile
 * tool-instruction fragments (from deferred tools loaded mid-conversation)
 * are both kept out of it and folded into a second, uncached system message
 * instead — either would otherwise change the bytes under the instruction
 * cache breakpoint (and OpenAI's automatic prefix cache) on nearly every
 * call, for no future read. Providers that do not support multiple system
 * messages receive one merged message instead.
 */
export function buildSystemMessages(
	baseInstructions: string,
	observationLogMemory: string | undefined,
	instructionProviderOptions?: ProviderOptions,
	volatileInstructions?: string,
	mcpConnectionNote?: string,
	splitSystemMessages = true,
): SystemModelMessage | SystemModelMessage[] {
	const cacheOptions = instructionProviderOptions
		? { providerOptions: instructionProviderOptions }
		: {};
	const volatileSections = [
		volatileInstructions?.trim(),
		mcpConnectionNote?.trim(),
		observationLogMemory?.trim(),
	].filter((s): s is string => Boolean(s));

	if (!splitSystemMessages || volatileSections.length === 0) {
		return {
			role: 'system',
			content: [baseInstructions, ...volatileSections].join('\n\n'),
			...cacheOptions,
		};
	}

	const messages: SystemModelMessage[] = [
		{
			role: 'system',
			content: baseInstructions,
			...cacheOptions,
		},
	];
	if (volatileSections.length > 0) {
		messages.push({
			role: 'system',
			content: `\n\n${volatileSections.join('\n\n')}`,
		});
	}
	return messages;
}

type MessageSource = 'history' | 'input' | 'response';

/**
 * Message container with Set-based source tracking.
 *
 * Three named sources:
 *   history   — messages loaded from memory at the start of the turn.
 *               Never included in turnDelta(); already persisted.
 *   input     — the caller's raw input for this turn (custom messages preserved).
 *   response  — LLM replies, tool results, and custom tool messages from this turn.
 *
 * After each `addHistory` / `addInput` / `addResponse` batch, `all` is sorted by
 * `createdAt` ascending, then `id`, so transcript order matches timestamps.
 *
 * Serialization stores the flat message array plus the IDs of each set so
 * the full three-way source distinction survives a round-trip.
 */
export class AgentMessageList {
	private all: AgentDbMessage[] = [];

	private historySet = new Set<AgentDbMessage>();

	private inputSet = new Set<AgentDbMessage>();

	private responseSet = new Set<AgentDbMessage>();
	// Observation can cover a tool batch before the model gets its first look at it.
	private readonly unseenToolHosts = new Set<AgentDbMessage>();

	private lastCreatedAt: number = 0;

	/** Dates live messages. See {@link MemoryClock}. */
	private readonly now: () => number;

	constructor(clock?: MemoryClock) {
		this.now = clock ? () => clock().getTime() : () => Date.now();
	}

	private toolContinuation?: SerializedMessageList['toolContinuation'];

	/**
	 * Observation-cursor keyset boundary. When set, messages at or before it are
	 * hidden from the LLM window (`forLlm`) but remain in `all` for turnDelta /
	 * responseDelta / serialize. Runtime-only — not serialized; resume paths
	 * re-derive it from the persisted cursor.
	 */
	private observationMaskBoundary: { createdAt: Date; id: string } | undefined;

	/**
	 * Skills that `load_skill` loaded in thread messages that this run did not
	 * load, because the resume point starts after them.
	 */
	private earlierLoadedSkillIds = new Set<string>();

	/**
	 * Normalize an AgentMessage into an AgentDbMessage and push it onto `this.all`,
	 * enforcing monotonically increasing createdAt across the list.
	 *
	 * source === 'history':
	 *   The message is loaded from the database and already carries the authoritative
	 *   createdAt.  It is preserved exactly; lastCreatedAt is updated to the max so
	 *   that subsequent live messages stay strictly later.
	 *
	 * source === 'input' | 'response':
	 *   The message is a live, in-flight message.  Its existing createdAt (if any)
	 *   is used as a hint, but it is bumped to max(hint, lastCreatedAt + 1) so
	 *   every message in the list has a unique, ordered timestamp.
	 *   If no createdAt is present, the list's clock is used as the hint.
	 */
	private addMessage(message: AgentMessage, source: MessageSource): AgentDbMessage {
		const id = 'id' in message && typeof message.id === 'string' ? message.id : crypto.randomUUID();
		const existing = getCreatedAt(message);

		let createdAt: Date;
		if (existing !== null && source === 'history') {
			// DB-loaded history message — keep the original timestamp exactly
			createdAt = existing;
			this.lastCreatedAt = Math.max(this.lastCreatedAt, createdAt.getTime());
		} else {
			// Live message — use any existing createdAt as a hint, then ensure monotonicity
			const hint = existing !== null ? existing.getTime() : this.now();
			const ts = Math.max(hint, this.lastCreatedAt + 1);
			createdAt = new Date(ts);
			this.lastCreatedAt = ts;
		}

		const dbMsg: AgentDbMessage = { ...message, id, createdAt };
		this.all.push(dbMsg);
		return dbMsg;
	}

	/** Sort key for chronological ordering; non-finite times sort last. */
	private createdAtSortKey(m: AgentDbMessage): number {
		const t = m.createdAt instanceof Date ? m.createdAt.getTime() : new Date(m.createdAt).getTime();
		return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
	}

	/** Stable sort by `createdAt`, then `id`; refreshes `lastCreatedAt` from `all`. */
	private sortAllByCreatedAt(): void {
		this.all.sort((a, b) => {
			const ta = this.createdAtSortKey(a);
			const tb = this.createdAtSortKey(b);
			if (ta !== tb) return ta < tb ? -1 : 1;
			return a.id.localeCompare(b.id);
		});
		let max = 0;
		for (const m of this.all) {
			const t =
				m.createdAt instanceof Date ? m.createdAt.getTime() : new Date(m.createdAt).getTime();
			if (Number.isFinite(t) && t > max) max = t;
		}
		this.lastCreatedAt = Math.max(this.lastCreatedAt, max);
	}

	/** Rendered observation-log memory for this run. Set by buildMessageList / resume. */
	observationLogMemory: string | undefined;

	/** References to calls excluded at turn start, before this list loaded. */
	earlierCompactedToolCalls: string[] = [];

	/**
	 * Where the observation log goes. `system` folds it into the volatile system
	 * message; `message` sends it as the first conversation message, so log
	 * updates leave the system prefix byte-stable.
	 */
	observationLogPlacement: 'system' | 'message' = 'message';

	/**
	 * Short, model-facing note about MCP servers that failed to connect for
	 * this run, so the agent can mention them to the user when relevant. Set
	 * by `runAgentLoop` from `AgentRuntimeConfig.mcpConnectionFailures`. Folded
	 * into the uncached volatile system message — never persisted to memory.
	 */
	mcpConnectionNote: string | undefined;

	/**
	 * Bump the monotonic clock so subsequent live messages are timestamped strictly
	 * after the given moment. Used to keep new live messages ordered after activity
	 * the resource-filtered history does not reflect (e.g. resources sharing a
	 * thread). The observation-log cursor relies on (createdAt, id) keyset
	 * monotonicity within a thread.
	 */
	seedLastCreatedAt(timestamp: number): void {
		if (Number.isFinite(timestamp) && timestamp > this.lastCreatedAt) {
			this.lastCreatedAt = timestamp;
		}
	}

	addHistory(messages: AgentMessage[] | AgentDbMessage[]): void {
		for (const m of messages) {
			const dbMsg = this.addMessage(m, 'history');
			this.historySet.add(dbMsg);
		}
		this.sortAllByCreatedAt();
	}

	/** Replace stored history while keeping this turn's input and results. */
	refreshHistory(messages: AgentDbMessage[]): void {
		const activeIds = new Set(this.turnDelta().map(({ id }) => id));
		this.all = this.all.filter(
			(message) => !this.historySet.has(message) || activeIds.has(message.id),
		);
		this.historySet.clear();
		this.addHistory(messages.filter(({ id }) => !activeIds.has(id)));
	}

	setToolContinuation(toolCallId: string, instruction: string): void {
		this.toolContinuation = { toolCallId, instruction };
	}

	hasToolContinuation(toolCallId: string): boolean {
		return this.toolContinuation?.toolCallId === toolCallId;
	}

	completeToolContinuation(toolCallId: string): void {
		if (this.toolContinuation?.toolCallId === toolCallId) this.toolContinuation.ready = true;
	}

	clearToolContinuationInstruction(): void {
		if (this.toolContinuation) delete this.toolContinuation.instruction;
	}

	addInput(messages: AgentMessage[] | AgentDbMessage[]): void {
		for (const m of messages) {
			const dbMsg = this.addMessage(m, 'input');
			this.inputSet.add(dbMsg);
		}
		this.sortAllByCreatedAt();
	}

	addResponse(messages: AgentMessage[] | AgentDbMessage[]): void {
		for (const m of messages) {
			const dbMsg = this.addMessage(m, 'response');
			this.responseSet.add(dbMsg);
		}
		this.sortAllByCreatedAt();
	}

	/**
	 * Locate the assistant message hosting the given toolCallId and mark the
	 * block as resolved with the supplied output.
	 *
	 * Returns the mutated host message, or `undefined` if the toolCallId is
	 * not found (internal invariant violation — caller should log/throw).
	 */
	setToolCallResult(
		toolCallId: string,
		output: JSONValue,
		options?: { canceled?: boolean },
	): AgentDbMessage | undefined {
		const host = this.findToolCallHost(toolCallId);
		if (!host) return undefined;

		const block = this.findToolCallBlock(host, toolCallId);
		if (!block) return undefined;

		const mutableBlock = block;
		mutableBlock.state = 'resolved';
		(mutableBlock as Extract<ContentToolCall, { state: 'resolved' }>).output = output;
		if (options?.canceled) {
			(mutableBlock as Extract<ContentToolCall, { state: 'resolved' }>).canceled = true;
		} else if ('canceled' in mutableBlock) {
			delete (mutableBlock as { canceled?: boolean }).canceled;
		}
		if ('error' in mutableBlock) {
			delete (mutableBlock as { error: unknown }).error;
		}

		this.responseSet.add(host);
		this.unseenToolHosts.add(host);
		return host;
	}

	/**
	 * Locate the assistant message hosting the given toolCallId and mark the
	 * block as rejected with the supplied error.
	 *
	 * Returns the mutated host message, or `undefined` if the toolCallId is
	 * not found (internal invariant violation — caller should log/throw).
	 */
	setToolCallError(toolCallId: string, error: unknown): AgentDbMessage | undefined {
		const host = this.findToolCallHost(toolCallId);
		if (!host) return undefined;

		const block = this.findToolCallBlock(host, toolCallId)!;
		const mutableBlock = block;
		mutableBlock.state = 'rejected';
		(mutableBlock as Extract<ContentToolCall, { state: 'rejected' }>).error = stringifyError(error);
		if ('output' in mutableBlock) {
			delete (mutableBlock as { output: unknown }).output;
		}

		this.responseSet.add(host);
		this.unseenToolHosts.add(host);
		return host;
	}

	/**
	 * Record on a pending tool-call block what confirmation the user was shown
	 * (HITL suspension). No-op when the toolCallId is unknown or the block is
	 * already settled. Lets a later history load of an abandoned suspension
	 * explain the unanswered confirmation instead of silently dropping it.
	 */
	markToolCallSuspended(toolCallId: string, suspension: ToolCallSuspensionInfo): void {
		const host = this.findToolCallHost(toolCallId);
		if (!host) return;
		const block = this.findToolCallBlock(host, toolCallId);
		if (block?.state !== 'pending') return;
		block.suspension = suspension;
	}

	private findToolCallHost(toolCallId: string): AgentDbMessage | undefined {
		// Start from the last message and go backwards to find the host message
		for (let i = this.all.length - 1; i >= 0; i--) {
			const m = this.all[i];
			if (
				'content' in m &&
				Array.isArray(m.content) &&
				m.content.some((c) => c.type === 'tool-call' && c.toolCallId === toolCallId)
			) {
				return m;
			}
		}
		return undefined;
	}

	private findToolCallBlock(host: AgentDbMessage, toolCallId: string): ContentToolCall | undefined {
		if (!('content' in host) || !Array.isArray(host.content)) return undefined;
		return host.content.find(
			(c): c is ContentToolCall => c.type === 'tool-call' && c.toolCallId === toolCallId,
		);
	}

	/**
	 * Full LLM context for a generateText / streamText call.
	 * Returns the system prompt separately (observation-log memory and any
	 * volatile tool-instruction fragments in their own uncached system
	 * message when the provider supports split system messages) and
	 * conversation messages stripped via filterLlmMessages.
	 */
	forLlm(
		baseInstructions: string,
		instructionProviderOptions?: ProviderOptions,
		volatileInstructions?: string,
		splitSystemMessages = true,
		providerId?: string,
		replayReasoning?: ReasoningReplayScope,
	): LlmContext {
		let visible = this.llmVisibleMessages();
		if (this.observationMaskBoundary) {
			// Anthropic binds signed thinking to the content before it. Masking
			// removed that content, so messages from earlier runs cannot replay
			// their signatures. This run's own messages (its input and responses,
			// whatever synthetic user messages sit between its tool steps) keep
			// theirs: interleaved thinking needs them.
			visible = visible.map((message) =>
				this.inputSet.has(message) || this.responseSet.has(message)
					? message
					: withoutAnthropicSignatures(message),
			);
		}
		const messages = toAiMessages(
			filterLlmMessages(stripOrphanedToolMessages(visible)),
			providerId,
			replayReasoning,
		);
		// A masked window may be empty or start mid-exchange; anchor it with a
		// synthetic user message so the model call stays valid.
		if (this.observationMaskBoundary && messages[0]?.role !== 'user') {
			messages.unshift(
				markRuntimeMessage({ role: 'user', content: OBSERVATION_CONTINUATION_REMINDER }),
			);
		}
		const offloadedReminder = this.maskedOffloadedToolResultsReminder();
		if (offloadedReminder) prependNotes(messages, offloadedReminder);
		const logInMessage =
			this.observationLogPlacement === 'message' && this.observationLogMemory?.trim();
		if (logInMessage) prependNotes(messages, logInMessage);
		if (this.toolContinuation?.ready && this.toolContinuation.instruction) {
			messages.push(
				markRuntimeMessage({
					role: 'user',
					content: `<system-reminder>${this.toolContinuation.instruction}</system-reminder>`,
				}),
			);
		}
		return {
			system: buildSystemMessages(
				baseInstructions,
				logInMessage ? undefined : this.observationLogMemory,
				instructionProviderOptions,
				volatileInstructions,
				this.mcpConnectionNote,
				splitSystemMessages,
			),
			messages,
		};
	}

	/**
	 * Hide messages at or before the observation cursor from the LLM window.
	 * Later calls overwrite the boundary (cursors only move forward).
	 */
	maskObservedMessages(cursor?: { lastObservedAt: Date; lastObservedMessageId: string }): void {
		if (!cursor) {
			this.observationMaskBoundary = undefined;
			return;
		}
		// Store adapters are an open interface: a JSON-backed one can hand back
		// lastObservedAt as an ISO string. An unusable date would compare as NaN
		// and mask every message, so fail open and leave the window unmasked.
		const lastObservedAt =
			cursor.lastObservedAt instanceof Date
				? cursor.lastObservedAt
				: new Date(cursor.lastObservedAt);
		if (isNaN(lastObservedAt.getTime())) return;
		this.observationMaskBoundary = {
			createdAt: lastObservedAt,
			id: cursor.lastObservedMessageId,
		};
	}

	clearUnseenToolHosts(): void {
		this.unseenToolHosts.clear();
	}

	private getResumedToolCallHost(): AgentDbMessage | undefined {
		return this.toolContinuation?.ready
			? this.findToolCallHost(this.toolContinuation.toolCallId)
			: undefined;
	}

	private isVisibleUnderMask(
		m: AgentDbMessage,
		boundary: { createdAt: Date; id: string },
		resumedToolCallHost?: AgentDbMessage,
		includeUnseenTools = true,
	): boolean {
		if (m === resumedToolCallHost || (includeUnseenTools && this.unseenToolHosts.has(m))) {
			return true;
		}
		if (this.inputSet.has(m) && 'role' in m && m.role === 'user') return true;
		// createdAt can be an ISO string after a checkpoint JSON round-trip. An
		// unparseable date cannot be compared — keep the message visible rather
		// than silently dropping it from the window.
		const createdAt = getCreatedAt(m);
		if (!createdAt) return true;
		return compareKeyset({ createdAt, id: m.id }, boundary) > 0;
	}

	/**
	 * Surface readable current-run offloaded result paths whose messages were
	 * masked, without keeping sibling content from those observed steps.
	 */
	private maskedOffloadedToolResultsReminder(): string | undefined {
		const boundary = this.observationMaskBoundary;
		if (!boundary) return undefined;
		const resumedToolCallHost = this.getResumedToolCallHost();
		const maskedResponses = this.all.filter(
			(m) => this.responseSet.has(m) && !this.isVisibleUnderMask(m, boundary, resumedToolCallHost),
		);
		return formatOffloadedToolResultsReminder(
			extractOffloadedToolResultReferences(maskedResponses),
		);
	}

	/**
	 * Messages visible to the LLM: everything after the observation mask
	 * boundary. Every user input of the current turn stays visible after a
	 * mid-turn swap, so the model sees the notes, then the request (and any
	 * follow-ups added during the run), then its own steps.
	 */
	llmVisibleMessages({ includeUnseenTools = true } = {}): AgentDbMessage[] {
		const boundary = this.observationMaskBoundary;
		if (!boundary) return this.all;
		const resumedToolCallHost = this.getResumedToolCallHost();
		return this.all.filter((m) =>
			this.isVisibleUnderMask(m, boundary, resumedToolCallHost, includeUnseenTools),
		);
	}

	/**
	 * Current-turn delta for memory persistence (input + responses).
	 * Non-destructive — safe to call multiple times (e.g. on retry).
	 */
	turnDelta(): AgentDbMessage[] {
		return this.all.filter((m) => this.inputSet.has(m) || this.responseSet.has(m));
	}

	/**
	 * Only the LLM-produced messages from this turn (responses + tool results).
	 * Used for GenerateResult.messages — callers should not see their own input echoed back.
	 */
	responseDelta(): AgentDbMessage[] {
		return this.all.filter((m) => this.responseSet.has(m));
	}

	/**
	 * Only this turn's input messages (excludes history and responses).
	 * Used to persist the user's input eagerly, before the turn completes.
	 */
	inputDelta(): AgentDbMessage[] {
		return this.all.filter((m) => this.inputSet.has(m));
	}

	/**
	 * Text parts of the last user message, in order. This is the text the
	 * user stored. A model copy can add a file label or observation notes,
	 * and those are not included.
	 */
	lastUserTextParts(): string[] | undefined {
		for (let i = this.all.length - 1; i >= 0; i--) {
			const message = this.all[i];
			if (!('role' in message) || message.role !== 'user' || !Array.isArray(message.content)) {
				continue;
			}
			return message.content.flatMap((part) =>
				part.type === 'text' && part.text.length > 0 ? [part.text] : [],
			);
		}
		return undefined;
	}

	/**
	 * The id of the last user message. A before-model check runs once for
	 * this id. A later step of the same message reuses that result.
	 */
	lastUserMessageId(): string | undefined {
		for (let i = this.all.length - 1; i >= 0; i--) {
			const message = this.all[i];
			if (!('role' in message) || message.role !== 'user') continue;
			return message.id;
		}
		return undefined;
	}

	/**
	 * Replace the text parts of the last user message in place. The message id
	 * stays the same, so a later save updates the stored row. File parts stay.
	 * Pass the user's own text. A file label or observation note belongs on
	 * the model copy only, and must not be saved here.
	 */
	replaceLastUserMessageText(text: string): void {
		for (let i = this.all.length - 1; i >= 0; i--) {
			const message = this.all[i];
			if (!('role' in message) || message.role !== 'user' || !Array.isArray(message.content)) {
				continue;
			}
			const nonText = message.content.filter((part) => part.type !== 'text');
			message.content = [{ type: 'text', text }, ...nonText];
			return;
		}
	}

	removeInput(messageIds: readonly string[]): void {
		const ids = new Set(messageIds);
		this.all = this.all.filter((message) => {
			if (!this.inputSet.has(message) || !ids.has(message.id)) return true;
			this.inputSet.delete(message);
			return false;
		});
	}

	/** Record skills that earlier messages loaded, when the list does not hold those messages. */
	addEarlierLoadedSkills(skillIds: Iterable<string>): void {
		for (const id of skillIds) this.earlierLoadedSkillIds.add(id);
	}

	/** Skills that `load_skill` loaded in the thread, also where compaction hides the call. */
	loadedSkillIds(): Set<string> {
		return new Set([...this.earlierLoadedSkillIds, ...detectLoadedSkills(this.all)]);
	}

	/** All messages currently in the list, as live references. */
	messages(): readonly AgentDbMessage[] {
		return this.all;
	}

	serialize(): SerializedMessageList {
		const toIds = (set: Set<AgentDbMessage>) => Array.from(set).map((m) => m.id);
		return {
			messages: [...this.all],
			historyIds: toIds(this.historySet),
			inputIds: toIds(this.inputSet),
			responseIds: toIds(this.responseSet),
			...(this.unseenToolHosts.size > 0 && { unseenToolHostIds: toIds(this.unseenToolHosts) }),
			...(this.toolContinuation && { toolContinuation: { ...this.toolContinuation } }),
			...(this.earlierLoadedSkillIds.size > 0 && {
				earlierLoadedSkillIds: [...this.earlierLoadedSkillIds],
			}),
			...(this.earlierCompactedToolCalls.length > 0 && {
				earlierCompactedToolCalls: [...this.earlierCompactedToolCalls],
			}),
		};
	}

	static deserialize(data: SerializedMessageList, clock?: MemoryClock): AgentMessageList {
		const list = new AgentMessageList(clock);
		const historyIdSet = new Set(data.historyIds);
		const inputIdSet = new Set(data.inputIds);
		const responseIdSet = new Set(data.responseIds);
		const unseenToolHostIds = new Set(data.unseenToolHostIds);
		for (const m of data.messages) {
			// createdAt is an ISO string after the checkpoint JSON round-trip —
			// rehydrate so downstream consumers can rely on the declared Date type.
			const createdAt = getCreatedAt(m) ?? m.createdAt;
			const msg = createdAt === m.createdAt ? m : { ...m, createdAt };
			list.all.push(msg);
			if (historyIdSet.has(msg.id)) list.historySet.add(msg);
			if (inputIdSet.has(msg.id)) list.inputSet.add(msg);
			if (responseIdSet.has(msg.id)) list.responseSet.add(msg);
			if (unseenToolHostIds.has(msg.id)) list.unseenToolHosts.add(msg);
		}
		list.toolContinuation = data.toolContinuation && { ...data.toolContinuation };
		list.addEarlierLoadedSkills(data.earlierLoadedSkillIds ?? []);
		list.earlierCompactedToolCalls = data.earlierCompactedToolCalls ?? [];
		list.sortAllByCreatedAt();
		return list;
	}
}
