import {
	WORKFLOW_WAIT_SUSPEND_TYPE,
	type AgentBackgroundJobSignal,
	type AgentPersistedMessageDto,
} from '@n8n/api-types';
import type { BadgeVariant } from '@n8n/design-system';
import type { BaseTextKey, useI18n } from '@n8n/i18n';
import { isRecord } from '@n8n/utils/is-record';
import { approvalDecisionOf } from '@/features/ai/shared/agentsChat/approvalDecision';
import { convertDbMessages } from '@/features/ai/shared/agentsChat/messageMappers';
import { resolveToolCatalogCall } from '@/features/ai/shared/agentsChat/toolCatalogCall';
import type { ThinkingSegment } from '@/features/ai/shared/agentsChat/types';
import type {
	EventKind,
	HitlRequestType,
	SessionAlert,
	HitlResponseStatus,
	TimelineActivityStatus,
	MemoryAction,
	TimelineItem,
	TimelineStatusFilterKey,
	TimelineTokenBreakdown,
	TimelineTurnUsage,
	ToolCallOutcome,
} from './session-timeline.types';
import type { AgentExecution } from './composables/useAgentThreadsApi';
import { backgroundTaskPresentation } from './utils/background-task-timeline';
import { backgroundJobResultLabel } from './utils/background-job-labels';
import { parseGuardrailStopOutput, type GuardrailStop } from './utils/guardrail-stop';
import { isDelegateSubAgentTool } from './utils/delegate-tool';
import {
	formatToolNameForDisplay,
	getToolNameTranslationKey,
	resolveToolNameForDisplay,
} from './utils/toolDisplayName';

const LOAD_SKILL_TOOL_NAME = 'load_skill';
const MEMORY_ACTIONS: Partial<Record<string, MemoryAction>> = {
	recall_memory: 'recall',
	flag_memory: 'flag',
};

const GUARDRAIL_STOP_MESSAGE_KEYS: Partial<Record<string, BaseTextKey>> = {
	'budget.session': 'agentSessions.timeline.guardrailStop.session',
	'budget.monthly': 'agentSessions.timeline.guardrailStop.monthly',
	'budget.credits': 'agentSessions.timeline.guardrailStop.credits',
	'budget.freeCredits': 'agentSessions.timeline.guardrailStop.freeCredits',
};

export function endTimestampOf(item: TimelineItem): number {
	return item.endTimestamp ?? item.timestamp;
}

/** A `delegate_subagent` tool call — rendered as a sub-agent (bot icon) rather than a plain tool. */
export function isSubAgentTimelineItem(item: TimelineItem): boolean {
	return item.kind === 'tool' && isDelegateSubAgentTool(item.toolName);
}

function errorTextFromValue(value: unknown): string {
	if (typeof value === 'string' && value.length > 0) return value;
	if (isRecord(value) && typeof value.message === 'string' && value.message.length > 0) {
		return value.message;
	}
	return '';
}

/** MCP CallToolResult stores the message in structuredContent.error or text content. */
function mcpErrorMessage(output: Record<string, unknown>): string {
	if (isRecord(output.structuredContent)) {
		const fromStructured = errorTextFromValue(output.structuredContent.error);
		if (fromStructured) return fromStructured;
	}

	if (!Array.isArray(output.content)) return '';
	for (const block of output.content) {
		if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') continue;
		const text = block.text.trim();
		if (!text) continue;
		try {
			const parsed: unknown = JSON.parse(text);
			if (typeof parsed === 'string' && parsed.length > 0) return parsed;
			if (isRecord(parsed)) {
				const fromJson = errorTextFromValue(parsed.error);
				if (fromJson) return fromJson;
			}
		} catch {
			return text;
		}
	}
	return '';
}

function isToolCallKind(item: TimelineItem): boolean {
	return (
		item.kind === 'tool' ||
		item.kind === 'skill' ||
		item.kind === 'workflow' ||
		item.kind === 'node'
	);
}

/** The tool guardrail that stopped a failed tool call, if one did. */
export function timelineItemGuardrailStop(item: TimelineItem): GuardrailStop | undefined {
	if (!isToolCallKind(item)) return undefined;
	const failed =
		item.toolOutcome === 'error' || (item.toolOutcome === undefined && item.toolSuccess === false);
	if (!failed) return undefined;
	const output = item.toolOutput;
	if (typeof output === 'string') return parseGuardrailStopOutput(output);
	if (!isRecord(output)) return undefined;
	return parseGuardrailStopOutput(errorTextFromValue(output.error) || errorTextFromValue(output));
}

/**
 * A tool/workflow/node call is failed when the runtime recorded an error
 * outcome, or when a built-in tool returned a soft-failure payload instead
 * of throwing. In-flight calls without output are not failed.
 */
export function isErroredToolCallTimelineItem(item: TimelineItem): boolean {
	if (!isToolCallKind(item)) return false;
	// A guardrail stop is expected behavior, not an error.
	if (timelineItemGuardrailStop(item)) return false;
	if (item.toolOutcome === 'error') return true;
	if (item.toolOutcome === undefined && item.toolSuccess === false) return true;
	if (!isRecord(item.toolOutput)) return false;

	const { error, status, success, ok, isError } = item.toolOutput;
	const hasErrorMessage =
		(typeof error === 'string' && error.length > 0) ||
		(isRecord(error) && typeof error.message === 'string' && error.message.length > 0);

	return (
		hasErrorMessage ||
		status === 'error' ||
		status === 'failed' ||
		success === false ||
		ok === false ||
		isError === true
	);
}

export function isErroredTimelineItem(item: TimelineItem): boolean {
	return (
		item.kind === 'execution-error' ||
		item.backgroundTask?.status === 'failed' ||
		isErroredToolCallTimelineItem(item)
	);
}

/** Extracts a human-readable error message from a failed item's tool output. */
export function timelineItemErrorMessage(item: TimelineItem): string {
	if (!isErroredToolCallTimelineItem(item)) return '';
	const output = item.toolOutput;
	if (!isRecord(output)) return '';
	return errorTextFromValue(output.error) || mcpErrorMessage(output);
}

const HITL_REQUEST_LABEL_KEYS: Record<HitlRequestType, BaseTextKey> = {
	approval: 'agentSessions.timeline.approvalRequested',
	interaction: 'agentSessions.timeline.hitlRequested',
	wait: 'agentSessions.timeline.waitRequested',
};

/** Search/filter keys resolved by the label maps in the timeline panel and table. */
const HITL_REQUEST_FILTER_KEYS: Record<HitlRequestType, string> = {
	approval: 'approval-requested',
	interaction: 'hitl-requested',
	wait: 'wait-requested',
};

/** Label for a suspension row. Legacy items with no request type read as an interaction. */
export function hitlRequestLabelKey(requestType: HitlRequestType | undefined): BaseTextKey {
	return HITL_REQUEST_LABEL_KEYS[requestType ?? 'interaction'];
}

export function hitlTimelineNameKey(item: TimelineItem): BaseTextKey | undefined {
	if (item.hitlRequestType !== 'approval') return undefined;
	if (item.kind === 'suspension') return 'agentSessions.timeline.approvalRequestForTool';
	if (item.kind === 'hitl-response') return 'agentSessions.timeline.approvalResponseForTool';
	return undefined;
}

type TimelineI18n = Pick<ReturnType<typeof useI18n>, 'baseText'>;

export function backgroundJobSignalSummary(
	item: TimelineItem,
	i18n: Pick<ReturnType<typeof useI18n>, 'baseText' | 'locale'>,
): string {
	const labels = (item.backgroundJobSignal?.tasks ?? []).map((job) =>
		backgroundJobResultLabel(job, i18n),
	);
	return new Intl.ListFormat(i18n.locale, { style: 'long', type: 'conjunction' }).format(labels);
}

/** Row name of a memory item: what the run recalled or flagged. */
export function memoryTimelineName(item: TimelineItem, i18n: TimelineI18n): string {
	return i18n.baseText(
		item.memoryAction === 'flag'
			? 'agentSessions.timeline.memory.flagged'
			: 'agentSessions.timeline.memory.recalled',
	);
}

export function executionErrorLabel(item: TimelineItem, i18n: TimelineI18n): string {
	if (item.guardrailCode) return i18n.baseText('agentSessions.timeline.guardrailStop.label');
	return i18n.baseText(
		item.executionStatus === 'interrupted'
			? 'agentSessions.timeline.executionInterrupted'
			: 'agentSessions.timeline.executionFailed',
	);
}

export function executionErrorMessage(item: TimelineItem, i18n: TimelineI18n): string {
	if (item.guardrailCode) {
		return i18n.baseText(
			GUARDRAIL_STOP_MESSAGE_KEYS[item.guardrailCode] ??
				'agentSessions.timeline.guardrailStop.fallback',
		);
	}
	if (item.content) return item.content;
	return i18n.baseText(
		item.executionStatus === 'interrupted'
			? 'agentSessions.timeline.executionInterruptedFallback'
			: 'agentSessions.timeline.executionFailedFallback',
	);
}

export function linkedToolDisplayName(item: TimelineItem, i18n: TimelineI18n): string {
	return (
		item.hitlToolDisplayName ??
		item.workflowName ??
		item.nodeDisplayName ??
		resolveToolNameForDisplay(item.toolName, i18n, item.toolOutput)
	);
}

export function hitlTimelineName(item: TimelineItem, i18n: TimelineI18n): string {
	const toolName = linkedToolDisplayName(item, i18n);
	const nameKey = hitlTimelineNameKey(item);
	return nameKey ? i18n.baseText(nameKey, { interpolate: { toolName } }) : toolName;
}

export type TimelineItemStatus = {
	kind: 'hitl-response' | 'tool-error' | 'tool-guardrail' | 'background-task';
	labelKey: BaseTextKey;
	theme: Extract<BadgeVariant, 'outline' | 'success' | 'danger' | 'info'>;
};

export function timelineItemStatus(item: TimelineItem): TimelineItemStatus | undefined {
	if (item.backgroundTask) {
		return {
			kind: 'background-task',
			labelKey: backgroundTaskPresentation[item.backgroundTask.status].labelKey,
			theme:
				item.backgroundTask.status === 'failed'
					? 'danger'
					: item.backgroundTask.status === 'completed'
						? 'success'
						: 'outline',
		};
	}
	if (item.kind === 'hitl-response') {
		if (item.hitlResponseStatus === 'approved') {
			return {
				kind: 'hitl-response',
				labelKey: 'agentSessions.timeline.approved',
				theme: 'success',
			};
		}
		return {
			kind: 'hitl-response',
			labelKey:
				item.hitlResponseStatus === 'declined'
					? 'agentSessions.timeline.declined'
					: 'agentSessions.timeline.responseReceived',
			theme: 'outline',
		};
	}
	if (isErroredTimelineItem(item)) {
		return { kind: 'tool-error', labelKey: 'agentSessions.timeline.error', theme: 'danger' };
	}
	if (timelineItemGuardrailStop(item)) {
		return {
			kind: 'tool-guardrail',
			labelKey: 'agentSessions.timeline.guardrail',
			theme: 'info',
		};
	}
	return undefined;
}

/** Requests that a person must answer. A `wait` request resumes from its workflow. */
const PERSON_REQUEST_TYPES: readonly HitlRequestType[] = ['approval', 'interaction'];

/**
 * The alert of one event, or `undefined` when the event is not an alert.
 * The checks run in this order, and the first match wins:
 *
 * | Event                                            | Alert         | Label                   | Action                       |
 * | ------------------------------------------------ | ------------- | ----------------------- | ---------------------------- |
 * | `execution-error` with a `guardrailCode`         | `guardrail`   | Guardrail stop message  | None                         |
 * | `execution-error`, `interrupted`                 | `interrupted` | "Execution interrupted" | None                         |
 * | `execution-error`, other                         | `error`       | "Execution failed"      | Fix with Assistant           |
 * | Tool, node or workflow call stopped by guardrail | `guardrail`   | Tool name               | None                         |
 * | `background-task`, `failed`                      | `error`       | Task title              | Fix with Assistant           |
 * | `background-task`, `suspended`                   | `approval`    | Task title              | Status: pending              |
 * | Tool, node or workflow call with an error        | `error`       | Tool name               | Fix with Assistant           |
 * | `suspension` for `approval` or `interaction`     | `approval`    | Tool name               | Status: response, or pending |
 *
 * Not alerts: `wait` suspensions, `hitl-response` (it is the status of its
 * request), and all other kinds. To add an alert, add a kind to
 * `SessionAlertKind`, a check here, and an icon in `AgentSessionDetails.vue`.
 */
function sessionAlertOf(
	item: TimelineItem,
	responses: Map<string | undefined, TimelineItem>,
	i18n: TimelineI18n,
): Omit<SessionAlert, 'key'> | undefined {
	if (item.kind === 'execution-error') {
		if (item.guardrailCode) {
			return { kind: 'guardrail', label: executionErrorMessage(item, i18n) };
		}
		const kind = item.executionStatus === 'interrupted' ? 'interrupted' : 'error';
		return { kind, label: executionErrorLabel(item, i18n) };
	}
	if (timelineItemGuardrailStop(item)) {
		return { kind: 'guardrail', label: linkedToolDisplayName(item, i18n) };
	}
	if (item.backgroundTask?.status === 'failed') {
		return { kind: 'error', label: item.backgroundTask.title };
	}
	if (item.backgroundTask?.status === 'suspended') {
		return {
			kind: 'approval',
			label: item.backgroundTask.title,
			status: i18n.baseText('agentSessions.details.pending'),
			pending: true,
		};
	}
	if (isErroredTimelineItem(item)) {
		return {
			kind: 'error',
			label: linkedToolDisplayName(item, i18n) || i18n.baseText('agentSessions.details.toolFailed'),
		};
	}
	/** Legacy requests without a type are interactions. */
	if (
		item.kind === 'suspension' &&
		PERSON_REQUEST_TYPES.includes(item.hitlRequestType ?? 'interaction')
	) {
		const response = responses.get(item.toolCallId);
		const status = response ? timelineItemStatus(response) : undefined;
		return {
			kind: 'approval',
			/** The pulse dot shows that it is a request, so the label is only the tool name. */
			label:
				linkedToolDisplayName(item, i18n) ||
				i18n.baseText(hitlRequestLabelKey(item.hitlRequestType)),
			status: i18n.baseText(status?.labelKey ?? 'agentSessions.details.pending'),
			pending: !response,
		};
	}
	return undefined;
}

/** The alerts of a session, in timeline order. See `sessionAlertOf` for the rules. */
export function sessionAlertsOf(items: TimelineItem[], i18n: TimelineI18n): SessionAlert[] {
	const responses = new Map(
		items
			.filter((item) => item.kind === 'hitl-response' && item.toolCallId)
			.map((item) => [item.toolCallId, item]),
	);
	return items.flatMap((item) => {
		const alert = sessionAlertOf(item, responses, i18n);
		return alert ? [{ key: timelineItemKey(item), ...alert }] : [];
	});
}

export function itemFilterKey(item: TimelineItem): string {
	// All tool-call kinds collapse to one filter entry per kind so the dropdown
	// stays compact regardless of how many distinct tools the agent uses; the
	// search input handles per-tool drill-down.
	return item.kind;
}

export function itemStatusFilterKey(item: TimelineItem): TimelineStatusFilterKey | undefined {
	if (isErroredTimelineItem(item)) return 'error';
	if (timelineItemGuardrailStop(item)) return 'guardrail';
	if (
		item.kind === 'hitl-response' &&
		(item.hitlResponseStatus === 'approved' || item.hitlResponseStatus === 'declined')
	) {
		return item.hitlResponseStatus;
	}
	return undefined;
}

export function matchesTimelineFilters(item: TimelineItem, selectedFilters: Set<string>): boolean {
	if (selectedFilters.size === 0 || selectedFilters.has(itemFilterKey(item))) return true;
	const statusKey = itemStatusFilterKey(item);
	return statusKey !== undefined && selectedFilters.has(statusKey);
}

export type TimelineLabelResolver = (key: string) => string;

function searchableValueText(value: unknown): string | undefined {
	if (value === undefined) return undefined;
	if (value === null) return 'null';
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
		return String(value);
	}

	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

export function timelineItemSearchText(
	item: TimelineItem,
	labelForKey: TimelineLabelResolver,
): string {
	const parts: Array<string | undefined> = [];

	parts.push(labelForKey(itemFilterKey(item)));
	if (item.kind === 'execution-error' && item.executionStatus === 'interrupted') {
		parts.push(labelForKey('execution-interrupted'));
	}
	if (item.kind === 'suspension') {
		parts.push(labelForKey(HITL_REQUEST_FILTER_KEYS[item.hitlRequestType ?? 'interaction']));
	}
	if (item.kind === 'hitl-response') {
		parts.push(labelForKey('hitl-response'));
	}
	if (item.hitlResponseStatus) {
		parts.push(labelForKey(item.hitlResponseStatus));
	}
	if (isErroredTimelineItem(item)) {
		parts.push(labelForKey('error'));
	}
	if (timelineItemGuardrailStop(item)) {
		parts.push(labelForKey('guardrail'));
	}

	if (item.backgroundTask) {
		parts.push(
			item.backgroundTask.title,
			labelForKey(`background-task-current-${item.backgroundTask.status}`),
		);
	}

	for (const job of item.backgroundJobSignal?.tasks ?? []) {
		parts.push(job.title, labelForKey(`background-task-${job.status}`));
	}

	parts.push(
		item.content,
		item.toolName,
		item.workflowName,
		item.nodeDisplayName,
		item.skillName,
		item.subAgentName,
		searchableValueText(item.toolInput),
		searchableValueText(item.toolOutput),
		searchableValueText(item.hitlRequest),
		searchableValueText(item.hitlResponse),
	);
	if (item.toolName) parts.push(formatToolNameForDisplay(item.toolName));

	const toolKey = builtinToolLabelKey(item.toolName, item.toolOutput);
	if (toolKey) parts.push(labelForKey(toolKey));

	return parts
		.filter((part): part is string => typeof part === 'string')
		.join(' ')
		.toLowerCase();
}

export function matchesSearch(
	item: TimelineItem,
	query: string,
	labelForKey: TimelineLabelResolver,
): boolean {
	if (!query) return true;
	return timelineItemSearchText(item, labelForKey).includes(query.toLowerCase());
}

export function filteredTimelineItemIndexes(
	items: TimelineItem[],
	visibleKinds: Set<string>,
	searchQuery: string,
	labelForKey: TimelineLabelResolver,
): number[] {
	return items
		.map((item, index) => ({ item, index }))
		.filter(
			({ item }) =>
				matchesTimelineFilters(item, visibleKinds) &&
				matchesSearch(item, searchQuery.trim(), labelForKey),
		)
		.map(({ index }) => index);
}

export function sessionBounds(items: TimelineItem[]): { start: number; end: number } {
	if (items.length === 0) return { start: 0, end: 1 };
	let start = Infinity;
	let end = -Infinity;
	for (const item of items) {
		if (item.timestamp < start) start = item.timestamp;
		const e = endTimestampOf(item);
		if (e > end) end = e;
	}
	if (end <= start) end = start + 1;
	return { start, end };
}

export function builtinToolLabelKey(
	toolName: string | undefined,
	output?: unknown,
): BaseTextKey | null {
	return getToolNameTranslationKey(toolName, output) ?? null;
}

export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return '';
	if (ms < 1000) return `${ms}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.floor((ms % 60_000) / 1000);
	if (minutes < 60) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	const remMinutes = minutes % 60;
	return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

interface RawToolCallEvent {
	type: 'tool-call';
	kind?: 'tool' | 'workflow' | 'node' | 'skill';
	name: string;
	toolCallId: string;
	input: unknown;
	output: unknown;
	startTime: number;
	endTime: number;
	success: boolean;
	workflowId?: string;
	workflowName?: string;
	workflowExecutionId?: string;
	triggerType?: string;
	nodeType?: string;
	nodeTypeVersion?: number;
	nodeDisplayName?: string;
	nodeParameters?: Record<string, unknown>;
}

interface RawTextEvent {
	type: 'text';
	content: string;
	timestamp: number;
	endTime?: number;
}

interface RawReasoningEvent {
	type: 'reasoning';
	content: string;
	timestamp: number;
	endTime?: number;
}

interface RawInputEvent {
	type: 'input';
	messageId: string;
	timestamp: number;
}

interface RawSuspensionEvent {
	type: 'suspension';
	toolName: string;
	toolCallId: string;
	timestamp: number;
	input?: unknown;
	suspendPayload?: unknown;
}

interface RawHitlResponseEvent {
	type: 'hitl-response';
	toolCallId: string;
	response: unknown;
	timestamp: number;
}

interface RawBackgroundJobSignalEvent {
	type: 'background-task-signal';
	timestamp: number;
	signal: AgentBackgroundJobSignal;
}

interface GuardrailEvent {
	type: 'guardrail';
	timestamp: number;
	code: string;
}

type RawEvent =
	| RawToolCallEvent
	| RawTextEvent
	| RawReasoningEvent
	| RawInputEvent
	| RawSuspensionEvent
	| RawHitlResponseEvent
	| RawBackgroundJobSignalEvent
	| GuardrailEvent;

/**
 * Cast the loose API timeline shape (`Record<string, unknown> & { type }`)
 * into the discriminated union used by the renderer. The backend writes
 * the same producer schema both layers expect; the API type is loose so
 * `useAgentThreadsApi.ts` doesn't have to import the renderer's types.
 */
function timelineEvents(exec: AgentExecution): RawEvent[] {
	return (exec.timeline ?? []) as unknown as RawEvent[];
}

function isDeclinedToolOutput(output: unknown): boolean {
	return isRecord(output) && output.declined === true;
}

function isApprovalRequest(value: unknown): boolean {
	return (
		isRecord(value) &&
		(value.type === 'approval' ||
			(value.type === WORKFLOW_WAIT_SUSPEND_TYPE && value.approval === true))
	);
}

function isIntegrationActionRequest(value: unknown): boolean {
	return isRecord(value) && value.type === 'integration_action';
}

function isWaitRequest(value: unknown): boolean {
	return isRecord(value) && value.type === WORKFLOW_WAIT_SUSPEND_TYPE;
}

function toolCallOutcome(event: RawToolCallEvent): ToolCallOutcome | undefined {
	if (event.endTime === 0) return undefined;
	return event.success ? 'success' : 'error';
}

function toolActivityStatus(event: RawToolCallEvent, exec: AgentExecution): TimelineActivityStatus {
	if (event.endTime !== 0) return event.success ? 'completed' : 'failed';
	return exec.status === 'running' ? 'running' : 'interrupted';
}

function isSkillToolCall(event: RawToolCallEvent): boolean {
	return event.kind === 'skill' || event.name === LOAD_SKILL_TOOL_NAME;
}

/** Only a completed, successful memory call becomes a memory row; others stay tool rows. */
function memoryActionOf(event: RawToolCallEvent): MemoryAction | undefined {
	if (toolCallOutcome(event) !== 'success') return undefined;
	return MEMORY_ACTIONS[event.name];
}

function toolCallKind(event: RawToolCallEvent): EventKind {
	if (event.kind === 'workflow') return 'workflow';
	if (event.kind === 'node') return 'node';
	if (isSkillToolCall(event)) return 'skill';
	if (memoryActionOf(event)) return 'memory';
	return 'tool';
}

function skillNameFromText(value: string): string | undefined {
	const match = /^\[Skill: ([^\]]+)\]/m.exec(value);
	const name = match?.[1];
	if (!name) return undefined;
	if (!name.startsWith('"')) return name;
	if (!name.endsWith('"')) return name.slice(1);

	try {
		const parsed: unknown = JSON.parse(name);
		return typeof parsed === 'string' ? parsed : name;
	} catch {
		return name.slice(1, -1);
	}
}

function skillNameFromOutput(output: unknown): string | undefined {
	if (!isRecord(output)) return undefined;
	if (typeof output.name === 'string' && output.name.length > 0) return output.name;
	if (!Array.isArray(output.value)) return undefined;

	for (const part of output.value) {
		if (!isRecord(part) || typeof part.text !== 'string') continue;
		const name = skillNameFromText(part.text);
		if (name) return name;
	}
	return undefined;
}

function skillNameFromEvent(event: RawToolCallEvent): string | undefined {
	const outputName = skillNameFromOutput(event.output);
	if (outputName) return outputName;
	if (!isRecord(event.input)) return undefined;
	if (typeof event.input.name === 'string' && event.input.name.length > 0) return event.input.name;
	return typeof event.input.skillId === 'string' && event.input.skillId.length > 0
		? event.input.skillId
		: undefined;
}

interface HitlContext {
	requestType: HitlRequestType;
	toolName: string;
	toolCallId: string;
	toolCall?: RawToolCallEvent;
	toolItem?: TimelineItem;
	toolDisplayName?: string;
	approvalWorkflowId?: string;
	approvalWorkflowExecutionId?: string;
	hasExplicitResponse: boolean;
}

function inferHitlRequestType(
	event: RawSuspensionEvent,
	toolCall: RawToolCallEvent | undefined,
	legacyApprovalToolCallIds: Set<string>,
): HitlRequestType {
	if (isApprovalRequest(event.suspendPayload)) return 'approval';
	if (legacyApprovalToolCallIds.has(event.toolCallId)) return 'approval';
	// A workflow tool parked on a Wait node: no one is being asked anything, so it
	// must not read as a request for user input.
	if (isWaitRequest(event.suspendPayload)) return 'wait';
	// Any other payload that is present but not an approval is an interaction,
	// whatever the tool kind.
	if (event.suspendPayload !== undefined) return 'interaction';
	// Older records persisted no payload at all. There, node and workflow tools are
	// the legacy approval-gated cases; generic action tools were interactions.
	return toolCall?.kind === 'node' || toolCall?.kind === 'workflow' ? 'approval' : 'interaction';
}

function collectLegacyApprovalToolCallIds(executions: AgentExecution[]): Set<string> {
	const toolCallIds = new Set<string>();
	for (const exec of executions) {
		for (const event of timelineEvents(exec)) {
			if (event.type === 'tool-call' && isDeclinedToolOutput(event.output)) {
				toolCallIds.add(event.toolCallId);
			}
		}
	}
	return toolCallIds;
}

function hitlRequestPayload(
	event: RawSuspensionEvent,
	toolCall: RawToolCallEvent | undefined,
	requestType: HitlRequestType,
): unknown {
	if (requestType === 'approval') {
		return (
			event.suspendPayload ?? {
				type: 'approval',
				toolName: event.toolName,
				args: event.input ?? toolCall?.input,
			}
		);
	}
	if (event.suspendPayload !== undefined && !isIntegrationActionRequest(event.suspendPayload)) {
		return event.suspendPayload;
	}
	return event.input ?? toolCall?.input ?? event.suspendPayload;
}

function approvalDisplayName(payload: unknown): string | undefined {
	if (!isRecord(payload) || typeof payload.displayName !== 'string') return undefined;
	return payload.displayName;
}

function hitlResponseStatus(
	requestType: HitlRequestType,
	response: unknown,
	isLegacyResponse = false,
): HitlResponseStatus {
	const approved = requestType === 'approval' ? approvalDecisionOf(response) : undefined;
	if (approved !== undefined) return approved ? 'approved' : 'declined';
	if (isDeclinedToolOutput(response)) return 'declined';
	if (isLegacyResponse && requestType === 'approval') return 'approved';
	return 'responded';
}

function mergeResumedToolResult(
	item: TimelineItem | undefined,
	event: RawToolCallEvent,
	exec: AgentExecution,
): void {
	if (!item) return;
	item.activityStatus = toolActivityStatus(event, exec);
	item.endTimestamp = event.endTime || undefined;
	if (isDeclinedToolOutput(event.output)) return;
	item.toolOutput = event.output;
	item.toolOutcome = toolCallOutcome(event);
	item.toolSuccess = event.endTime === 0 ? undefined : event.success;
	if (item.kind === 'workflow') item.workflowExecutionId = event.workflowExecutionId;
}

function hitlResponseItem(
	context: HitlContext,
	executionId: string,
	response: unknown,
	timestamp: number,
	isLegacyResponse = false,
): TimelineItem {
	return {
		kind: 'hitl-response',
		executionId,
		toolName: context.toolName,
		toolCallId: context.toolCallId,
		hitlRequestType: context.requestType,
		hitlResponse: response,
		hitlResponseStatus: hitlResponseStatus(context.requestType, response, isLegacyResponse),
		hitlToolDisplayName: context.toolDisplayName,
		approvalWorkflowId: context.approvalWorkflowId,
		approvalWorkflowExecutionId: context.approvalWorkflowExecutionId,
		timestamp,
		endTimestamp: timestamp,
		workflowName: context.toolCall?.workflowName,
		nodeDisplayName: context.toolCall?.nodeDisplayName,
	};
}

function inputTimelineItem(
	input: AgentPersistedMessageDto,
	executionId: string,
	timestamp: number,
): TimelineItem | undefined {
	const [message] = convertDbMessages([input]);
	if (!message) return undefined;
	return {
		kind: 'user',
		executionId,
		id: `${executionId}:user:${input.id}`,
		content: message.content,
		timestamp,
		...(input.author && { authorName: input.author.name }),
		attachments: message.attachments?.flatMap(({ fileId, fileName, mimeType, sizeBytes }) =>
			fileId ? [{ id: fileId, fileName, mimeType, sizeBytes: sizeBytes ?? 0 }] : [],
		),
	};
}

function toEpoch(date: string | null): number | null {
	return date ? new Date(date).getTime() : null;
}

/** The usage of a turn, or `undefined` when the turn recorded no tokens. */
export function turnUsageOf(exec: AgentExecution): TimelineTurnUsage | undefined {
	const inputTokens = exec.promptTokens ?? 0;
	const outputTokens = exec.completionTokens ?? 0;
	const totalTokens = exec.totalTokens ?? inputTokens + outputTokens;
	if (totalTokens <= 0) return undefined;
	return {
		inputTokens,
		cacheReadTokens: exec.cacheReadTokens ?? null,
		cacheWriteTokens: exec.cacheWriteTokens ?? null,
		outputTokens,
		totalTokens,
		cost: exec.cost,
		startedAt: toEpoch(exec.startedAt),
		stoppedAt: toEpoch(exec.stoppedAt),
	};
}

/**
 * The token breakdown of a whole thread: the sum of its turns. The cache counts
 * are `null` unless every turn reported cache data: the input of a turn without
 * it would otherwise show as uncached.
 */
export function threadTokenBreakdownOf(
	executions: AgentExecution[],
): TimelineTokenBreakdown & { turns: number } {
	const sum: TimelineTokenBreakdown & { turns: number } = {
		inputTokens: 0,
		cacheReadTokens: null,
		cacheWriteTokens: null,
		outputTokens: 0,
		totalTokens: 0,
		turns: 0,
	};
	let cacheRead = 0;
	let cacheWrite = 0;
	let everyTurnHasCacheData = true;
	for (const exec of executions) {
		const usage = turnUsageOf(exec);
		if (!usage) continue;
		sum.turns++;
		sum.inputTokens += usage.inputTokens;
		sum.outputTokens += usage.outputTokens;
		sum.totalTokens += usage.totalTokens;
		if (usage.cacheReadTokens === null && usage.cacheWriteTokens === null) {
			everyTurnHasCacheData = false;
		}
		cacheRead += usage.cacheReadTokens ?? 0;
		cacheWrite += usage.cacheWriteTokens ?? 0;
	}
	if (sum.turns > 0 && everyTurnHasCacheData) {
		sum.cacheReadTokens = cacheRead;
		sum.cacheWriteTokens = cacheWrite;
	}
	return sum;
}

/**
 * Puts the usage of a turn on its last agent message, the reply that closes the
 * turn. A turn without an agent message, such as one that waits for an approval,
 * shows no usage row. The header total still counts it.
 */
function attachTurnUsage(items: TimelineItem[], execStart: number, exec: AgentExecution): void {
	const usage = turnUsageOf(exec);
	if (!usage) return;
	for (let index = items.length - 1; index >= execStart; index--) {
		const item = items[index];
		if (item.kind === 'agent' && item.executionId === exec.id) {
			item.turnUsage = usage;
			return;
		}
	}
}

export function flattenExecutionsToTimelineItems(executions: AgentExecution[]): TimelineItem[] {
	const items: TimelineItem[] = [];
	const initialToolCalls = new Map<string, RawToolCallEvent>();
	const initialToolItems = new Map<string, TimelineItem>();
	const hitlContexts = new Map<string, HitlContext>();
	const legacyApprovalToolCallIds = collectLegacyApprovalToolCallIds(executions);
	for (const exec of executions) {
		const execStart = items.length;
		const isResumed = exec.hitlStatus === 'resumed';
		let resumedTagUsed = false;

		const events = timelineEvents(exec);
		const timestamp = exec.startedAt ? new Date(exec.startedAt).getTime() : 0;
		let thinkingSegments: ThinkingSegment[] = [];
		let thinkingItemIndex = items.length;
		const appendAgentItem = (event: RawTextEvent, insertAt = items.length) => {
			const showResumed = isResumed && !resumedTagUsed;
			if (showResumed) resumedTagUsed = true;
			const startTs = event.timestamp ?? 0;
			items.splice(insertAt, 0, {
				kind: 'agent',
				executionId: exec.id,
				content: event.content,
				timestamp: startTs,
				// Older records have no generation duration.
				endTimestamp: event.endTime && event.endTime > startTs ? event.endTime : undefined,
				resumed: showResumed,
				...(thinkingSegments.length > 0 && { thinkingSegments }),
			});
			thinkingSegments = [];
		};
		const flushThinking = () => {
			if (!thinkingSegments.length) return;
			appendAgentItem(
				{
					type: 'text',
					content: '',
					timestamp: thinkingSegments[0].startTime ?? timestamp,
					endTime: thinkingSegments.at(-1)?.endTime,
				},
				thinkingItemIndex,
			);
		};
		if (exec.inputMessages !== undefined) {
			const steeredIds = new Set(
				events.filter((event) => event.type === 'input').map((event) => event.messageId),
			);
			for (const input of exec.inputMessages) {
				if (steeredIds.has(input.id)) continue;
				const item = inputTimelineItem(input, exec.id, timestamp);
				if (item) items.push(item);
			}
		} else if (exec.userMessage || exec.attachments?.length) {
			items.push({
				kind: 'user',
				executionId: exec.id,
				content: exec.userMessage ?? '',
				timestamp,
				...(exec.author && { authorName: exec.author.name }),
				...(exec.attachments?.length && { attachments: exec.attachments }),
			});
		}

		for (const [eventIndex, event] of events.entries()) {
			if (event.type === 'background-task-signal') {
				items.push({
					kind: 'background-task-signal',
					executionId: exec.id,
					timestamp: event.timestamp,
					backgroundJobSignal: event.signal,
				});
			} else if (event.type === 'input') {
				flushThinking();
				const input = exec.inputMessages?.find(({ id }) => id === event.messageId);
				if (!input) continue;
				const item = inputTimelineItem(input, exec.id, event.timestamp);
				if (item) items.push(item);
			} else if (event.type === 'reasoning') {
				if (!event.content.trim()) continue;
				if (!thinkingSegments.length) thinkingItemIndex = items.length;
				thinkingSegments.push({
					id: `${exec.id}:reasoning:${eventIndex}`,
					content: event.content,
					startTime: event.timestamp,
					endTime: event.endTime,
				});
			} else if (event.type === 'text') {
				appendAgentItem(event);
			} else if (event.type === 'tool-call') {
				const hitlContext = hitlContexts.get(event.toolCallId);
				if (hitlContext) {
					mergeResumedToolResult(hitlContext.toolItem, event, exec);
					if (!hitlContext.hasExplicitResponse) {
						items.push(hitlResponseItem(hitlContext, exec.id, event.output, event.startTime, true));
					}
					hitlContexts.delete(event.toolCallId);
					continue;
				}

				const isWorkflow = event.kind === 'workflow';
				const isNode = event.kind === 'node';
				const kind = toolCallKind(event);
				const call = resolveToolCatalogCall(event.name, event.input);
				if (event.toolCallId) {
					initialToolCalls.set(event.toolCallId, { ...event, name: call.tool, input: call.input });
				}
				const item: TimelineItem = {
					kind,
					executionId: exec.id,
					toolName: call.tool,
					skillName: kind === 'skill' ? skillNameFromEvent(event) : undefined,
					memoryAction: kind === 'memory' ? memoryActionOf(event) : undefined,
					toolCallId: event.toolCallId,
					toolInput: call.input,
					toolOutput: event.output,
					toolOutcome: toolCallOutcome(event),
					toolSuccess: event.endTime === 0 ? undefined : event.success,
					activityStatus: toolActivityStatus(event, exec),
					timestamp: event.startTime,
					endTimestamp: event.endTime || undefined,
					workflowId: isWorkflow ? event.workflowId : undefined,
					workflowName: isWorkflow ? event.workflowName : undefined,
					workflowExecutionId: isWorkflow ? event.workflowExecutionId : undefined,
					workflowTriggerType: isWorkflow ? event.triggerType : undefined,
					nodeType: isNode ? event.nodeType : undefined,
					nodeTypeVersion: isNode ? event.nodeTypeVersion : undefined,
					nodeDisplayName: isNode ? event.nodeDisplayName : undefined,
					nodeParameters: isNode ? event.nodeParameters : undefined,
				};
				items.push(item);
				if (event.toolCallId) initialToolItems.set(event.toolCallId, item);
			} else if (event.type === 'suspension') {
				const toolCall = initialToolCalls.get(event.toolCallId);
				// A suspended tool catalog call is recorded as `call_tool`. Show the tool it runs.
				const suspendedCall = resolveToolCatalogCall(event.toolName, event.input);
				const suspension = {
					...event,
					toolName: suspendedCall.tool,
					...(event.input !== undefined && { input: suspendedCall.input }),
				};
				const requestType = inferHitlRequestType(suspension, toolCall, legacyApprovalToolCallIds);
				const request = hitlRequestPayload(suspension, toolCall, requestType);
				const toolDisplayName = approvalDisplayName(request);
				const approvalWorkflowId =
					requestType === 'approval' && isRecord(request) && typeof request.workflowId === 'string'
						? request.workflowId
						: undefined;
				const approvalWorkflowExecutionId =
					requestType === 'approval' &&
					isRecord(request) &&
					typeof request.workflowExecutionId === 'string'
						? request.workflowExecutionId
						: undefined;
				if (event.toolCallId) {
					const toolItem = initialToolItems.get(event.toolCallId);
					if (toolItem && !toolCall?.endTime) {
						toolItem.activityStatus =
							exec.status === 'error' ||
							exec.status === 'cancelled' ||
							exec.status === 'interrupted'
								? 'interrupted'
								: 'waiting';
					}
					hitlContexts.set(event.toolCallId, {
						requestType,
						toolName: suspension.toolName || toolCall?.name || '',
						toolCallId: event.toolCallId,
						toolCall,
						toolItem: initialToolItems.get(event.toolCallId),
						toolDisplayName,
						approvalWorkflowId,
						approvalWorkflowExecutionId,
						hasExplicitResponse: false,
					});
				}
				items.push({
					kind: 'suspension',
					executionId: exec.id,
					toolName: suspension.toolName,
					toolCallId: event.toolCallId,
					timestamp: event.timestamp ?? 0,
					hitlRequestType: requestType,
					hitlRequest: request,
					hitlToolDisplayName: toolDisplayName,
					approvalWorkflowId,
					approvalWorkflowExecutionId,
					workflowName: toolCall?.workflowName,
					nodeDisplayName: toolCall?.nodeDisplayName,
				});
			} else if (event.type === 'hitl-response') {
				const hitlContext = hitlContexts.get(event.toolCallId);
				if (!hitlContext) continue;
				hitlContext.hasExplicitResponse = true;
				if (hitlContext.toolItem && !hitlContext.toolCall?.endTime) {
					const responseStatus = hitlResponseStatus(hitlContext.requestType, event.response);
					if (responseStatus === 'declined') {
						hitlContext.toolItem.activityStatus = 'completed';
					} else {
						hitlContext.toolItem.activityStatus =
							exec.status === 'running' ? 'running' : 'interrupted';
					}
				}
				items.push(hitlResponseItem(hitlContext, exec.id, event.response, event.timestamp ?? 0));
			} else if (event.type === 'guardrail') {
				items.push({
					kind: 'execution-error',
					executionId: exec.id,
					guardrailCode: event.code,
					timestamp: event.timestamp ?? 0,
				});
			}
		}
		flushThinking();
		if (exec.status === 'error' || exec.status === 'interrupted') {
			const terminalTimestamp = exec.stoppedAt ?? exec.startedAt ?? exec.createdAt;
			items.push({
				kind: 'execution-error',
				executionId: exec.id,
				executionStatus: exec.status,
				content: exec.error ?? undefined,
				timestamp: terminalTimestamp ? new Date(terminalTimestamp).getTime() : 0,
			});
		}
		attachTurnUsage(items, execStart, exec);
	}
	/** Count equal identities before task merging and sorting. Content can change during streaming. */
	const occurrences = new Map<string, number>();
	for (const item of items) {
		const key = `${item.executionId}:${item.kind}:${item.toolCallId ?? item.timestamp}`;
		const occurrence = occurrences.get(key) ?? 0;
		occurrences.set(key, occurrence + 1);
		item.id ??= `${key}:${occurrence}`;
	}
	return items;
}

/** Use the same identity for selection, row state, and size measurements. */
export function timelineItemKey(item: TimelineItem): string {
	if (item.backgroundTask) return `background-task-${item.backgroundTask.id}`;
	return item.id ?? `${item.executionId}:${item.kind}:${item.toolCallId ?? item.timestamp}`;
}
