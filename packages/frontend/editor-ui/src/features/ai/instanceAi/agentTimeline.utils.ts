import {
	AGENT_BUILDER_TOOL_NAMES,
	REMOVED_BUILDER_TOOL_NAMES,
	WORKFLOW_BUILDER_TOOL_NAMES,
} from '@n8n/api-types';
import type {
	InstanceAiAgentNode,
	InstanceAiTimelineEntry,
	InstanceAiToolCallState,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { firstNonBlank, isActiveBuilderAgent, isBuilderAgent } from './builderAgents';
import { isCloudBrowserAgent } from './cloudBrowserAgents';
import {
	isSimulatedTestRunOutcome,
	resolveAssistantTestRunCard,
	type AssistantTestRunCardView,
} from './assistantTestRunCard.utils';
import { isPreferenceWriteOutcome, SAVE_USER_PREFERENCE_TOOL_NAME } from './preferenceCard.utils';

/** Tool calls that are internal bookkeeping and should not be shown to the user.
 *  `leave-onboarding` ends the turn right after the model's reply: hiding it keeps
 *  that reply a user-facing final message instead of narration before a tool call. */
export const HIDDEN_TOOLS = new Set([
	'updateWorkingMemory',
	'leave-onboarding',
	// Removed plan tools: older threads still contain these calls.
	REMOVED_BUILDER_TOOL_NAMES.CREATE_TASKS,
	REMOVED_BUILDER_TOOL_NAMES.COMPLETE_CHECKPOINT,
	'create-tasks',
	'complete-checkpoint',
]);

/** Render hints whose tool calls produce no output in the timeline — they are
 *  represented elsewhere (child agent sections, artifact cards). */
const INVISIBLE_RENDER_HINTS = new Set(['data-table', 'eval-setup']);

/** Streamed tail text up to this length is treated as thinking narration;
 *  beyond it, it is likely the final answer and renders outside the block. */
const TAIL_NARRATION_MAX_LENGTH = 200;

/**
 * How long the transcript must stay quiet before the typing indicator shows.
 *
 * Short silences are normal: the tail of a streamed answer, or a run that ends
 * after its last token. A real stall is much longer. A provider that buffers
 * tool calls can go quiet for 10s to 53s (INS-1224).
 *
 * The client cannot tell the two apart, so a threshold is used. A server
 * signal for "mid-generation" would replace it.
 */
export const ACTIVITY_INDICATOR_DELAY_MS = 5_000;

type TextEntry = Extract<InstanceAiTimelineEntry, { type: 'text' }>;

/**
 * The timeline reduced to renderable blocks.
 *
 * A `thinking` block is a maximal run of trace content — reasoning segments,
 * generic tool calls, and the intermediate narration text the model emits
 * between them — split only by user-facing content (answer text, answered
 * questions, task checklists, child agents). Invisible entries (hidden
 * tools, builder hints, pending questions) are
 * dropped without splitting a run.
 */
export type TimelineBlock =
	| { type: 'thinking'; key: string; entries: InstanceAiTimelineEntry[]; active: boolean }
	| { type: 'text'; key: string; entry: TextEntry }
	| { type: 'tasks'; key: string; toolCall: InstanceAiToolCallState }
	| { type: 'mcp-connect'; key: string; toolCall: InstanceAiToolCallState }
	| { type: 'app-blueprint'; key: string; toolCall: InstanceAiToolCallState }
	| { type: 'questions'; key: string; toolCall: InstanceAiToolCallState }
	| { type: 'preference'; key: string; toolCall: InstanceAiToolCallState }
	| {
			type: 'assistant-test-run';
			key: string;
			toolCall: InstanceAiToolCallState;
			card: AssistantTestRunCardView;
	  }
	| { type: 'child'; key: string; child: InstanceAiAgentNode }
	| { type: 'activity'; key: string };

type ToolCallKind =
	| 'hidden'
	| 'tasks'
	| 'mcp-connect'
	| 'app-blueprint'
	| 'questions'
	| 'questions-pending'
	| 'preference'
	| 'assistant-test-run'
	| 'trace';

/**
 * How a tool call renders in the timeline. `trace` rows join thinking blocks;
 * `tasks`/`mcp-connect`/`questions`/`preference` render standalone
 * UI; `hidden` calls are dropped without splitting a run.
 *
 * Builder calls delegated to a sub-agent (`*-with-agent`) are hidden — the
 * child agent section represents them. In-thread builds (`workflow_builder_build_workflow`)
 * render as trace rows so the build step is visible inside the thinking block.
 */
function classifyToolCall(tc: InstanceAiToolCallState, preferencesEnabled: boolean): ToolCallKind {
	if (HIDDEN_TOOLS.has(tc.toolName)) return 'hidden';
	if (tc.renderHint === 'tasks') return 'tasks';
	if (tc.renderHint === 'builder' && tc.toolName.endsWith('-with-agent')) return 'hidden';
	if (tc.renderHint && INVISIBLE_RENDER_HINTS.has(tc.renderHint)) return 'hidden';
	// The card is the whole render for a finished preference write, saved or refused.
	// A call still in flight drops instead of joining the thinking block.
	if (tc.toolName === SAVE_USER_PREFERENCE_TOOL_NAME) {
		return preferencesEnabled && isPreferenceWriteOutcome(tc) ? 'preference' : 'hidden';
	}
	if (tc.confirmation?.mcpConnectRequest) return 'mcp-connect';
	if (tc.confirmation?.appBlueprint) return 'app-blueprint';
	if (tc.confirmation?.inputType === 'questions') {
		return tc.isLoading ? 'questions-pending' : 'questions';
	}
	if (isSimulatedTestRunOutcome(tc)) return 'assistant-test-run';
	return 'trace';
}

function hasBuilderChildInResponse(
	responseId: string | undefined,
	builderChildResponseIds: Set<string>,
): boolean {
	return responseId !== undefined && builderChildResponseIds.has(responseId);
}

export function buildTimelineBlocks(
	entries: InstanceAiTimelineEntry[],
	toolCallsById: Record<string, InstanceAiToolCallState>,
	childrenById: Record<string, InstanceAiAgentNode>,
	agentStatus: InstanceAiAgentNode['status'],
	preferencesEnabled: boolean,
	/**
	 * Activity trace v2: every text entry is its own block, so narration shows
	 * in its real place and never folds into a thinking block.
	 */
	textInPlace = false,
): TimelineBlock[] {
	// A text entry is intermediate narration (part of the thinking trace) when
	// trace content from the SAME model response follows it — i.e. the model
	// kept working after writing it. Trailing text of a response (and text
	// without a responseId, from old snapshots) is user-facing.
	const lastTraceIdxByResponse = new Map<string, number>();
	// Index of the first trace entry anywhere in the run — tells the tail guard
	// below that the model is already in a tool loop, whatever response it is on.
	let firstTraceIdx: number | undefined;
	const markTrace = (responseId: string, idx: number) => {
		lastTraceIdxByResponse.set(responseId, idx);
		firstTraceIdx ??= idx;
	};
	const builderChildResponseIds = new Set(
		entries
			.filter(
				(entry): entry is Extract<InstanceAiTimelineEntry, { type: 'child' }> =>
					entry.type === 'child' &&
					entry.responseId !== undefined &&
					!!childrenById[entry.agentId] &&
					isBuilderAgent(childrenById[entry.agentId]),
			)
			.map((entry) => entry.responseId)
			.filter((responseId): responseId is string => responseId !== undefined),
	);

	entries.forEach((entry, idx) => {
		if (entry.responseId === undefined) return;
		if (entry.type === 'reasoning') {
			markTrace(entry.responseId, idx);
		} else if (entry.type === 'tool-call') {
			const tc = toolCallsById[entry.toolCallId];
			if (
				tc &&
				classifyToolCall(tc, preferencesEnabled) === 'trace' &&
				// Keep the explanation before a confirmation outside the trace.
				tc.confirmation === undefined &&
				!(
					tc.toolName === AGENT_BUILDER_TOOL_NAMES.BUILD_AGENT &&
					hasBuilderChildInResponse(entry.responseId, builderChildResponseIds)
				)
			) {
				markTrace(entry.responseId, idx);
			}
		}
	});

	const isIntermediateText = (entry: TextEntry, idx: number): boolean => {
		if (entry.responseId === undefined) return false;
		const lastTraceIdx = lastTraceIdxByResponse.get(entry.responseId);
		if (lastTraceIdx !== undefined && lastTraceIdx > idx) return true;
		// Streaming tail text is ambiguous — narration before the next tool call
		// and the final answer look identical until either a tool call follows
		// or the run ends. Rendering it outside and folding it back in reads as
		// an answer flashing and vanishing, so short tail text is optimistically
		// kept INSIDE the block (its first sentence feeds the status line). It
		// promotes out — an additive, non-jarring motion — once it grows
		// answer-length or the run settles.
		//
		// The condition is run-scoped, not response-scoped: a step that emits no
		// reasoning leads with its narration text, so keying on the current
		// response would render it outside for the few hundred ms until that
		// step's tool call lands. Trace content earlier in the run is enough to
		// know the model is mid-tool-loop; a first answer with no trace at all
		// still renders as text immediately.
		return (
			agentStatus === 'active' &&
			idx === entries.length - 1 &&
			firstTraceIdx !== undefined &&
			firstTraceIdx < idx &&
			entry.content.length <= TAIL_NARRATION_MAX_LENGTH
		);
	};

	const blocks: TimelineBlock[] = [];
	let run: Extract<TimelineBlock, { type: 'thinking' }> | null = null;

	const pushStandalone = (block: TimelineBlock) => {
		run = null;
		blocks.push(block);
	};

	const pushTrace = (entry: InstanceAiTimelineEntry, idx: number) => {
		if (!run) {
			run = { type: 'thinking', key: `thinking-${idx}`, entries: [], active: false };
			blocks.push(run);
		}
		run.entries.push(entry);
	};

	entries.forEach((entry, idx) => {
		if (entry.type === 'reasoning') {
			pushTrace(entry, idx);
			return;
		}

		// Keep the context summary inside the trace, not in a separate message.
		if (entry.type === 'instance-context' || entry.type === 'skill-update') {
			pushTrace(entry, idx);
			return;
		}

		if (entry.type === 'text') {
			if (!textInPlace && isIntermediateText(entry, idx)) pushTrace(entry, idx);
			else pushStandalone({ type: 'text', key: `text-${idx}`, entry });
			return;
		}

		if (entry.type === 'child') {
			const child = childrenById[entry.agentId];
			// Running builder sub-agents are extracted and rendered at the bottom
			// of the conversation by InstanceAiView; once a builder finishes it
			// reappears here in its chronological slot. A cloud browser sub-agent is never
			// drawn here since it runs in the background
			if (child && !isCloudBrowserAgent(child) && !isActiveBuilderAgent(child)) {
				pushStandalone({ type: 'child', key: `child-${idx}`, child });
			}
			return;
		}

		const tc = toolCallsById[entry.toolCallId];
		if (!tc) return;
		if (
			tc.toolName === AGENT_BUILDER_TOOL_NAMES.BUILD_AGENT &&
			hasBuilderChildInResponse(entry.responseId, builderChildResponseIds)
		) {
			return;
		}
		switch (classifyToolCall(tc, preferencesEnabled)) {
			case 'tasks':
				pushStandalone({ type: 'tasks', key: `tasks-${idx}`, toolCall: tc });
				return;
			case 'mcp-connect':
				pushStandalone({ type: 'mcp-connect', key: `mcp-connect-${idx}`, toolCall: tc });
				return;
			case 'app-blueprint':
				pushStandalone({ type: 'app-blueprint', key: `app-blueprint-${idx}`, toolCall: tc });
				return;
			case 'questions':
				pushStandalone({ type: 'questions', key: `questions-${idx}`, toolCall: tc });
				return;
			case 'preference':
				pushStandalone({ type: 'preference', key: `preference-${idx}`, toolCall: tc });
				return;
			case 'assistant-test-run': {
				// Resolve the card once here, so the template does not parse the result on each render.
				const card = resolveAssistantTestRunCard(tc);
				if (card) {
					pushStandalone({
						type: 'assistant-test-run',
						key: `assistant-test-run-${idx}`,
						toolCall: tc,
						card,
					});
				}
				return;
			}
			case 'trace':
				pushTrace(entry, idx);
				return;
			// hidden and pending question forms drop without splitting the run
			default:
				return;
		}
	});

	// While the agent streams, the trailing thinking block stays active as long
	// as only (tentative) text follows it — tail text may still fold back into
	// the block if same-response trace content arrives, so settling the block
	// early would flicker "Thought for Xs" → "Thinking". Real interruptions
	// (cards, questions, child agents) settle it immediately, and so does text
	// that outgrew the narration cap: it is a committed answer, so keeping the
	// block behind it "thinking" reads as lag.
	if (agentStatus === 'active' && textInPlace) {
		// Text after the last thinking block settles it, but the run goes on, so
		// it gets the same indicator as a committed answer below.
		const last = blocks.at(-1);
		if (last?.type === 'thinking') last.active = true;
		else if (last?.type === 'text') blocks.push({ type: 'activity', key: 'activity' });
	} else if (agentStatus === 'active') {
		let activated = false;
		let settledByNarrationCap = false;
		for (let i = blocks.length - 1; i >= 0; i--) {
			const block = blocks[i];
			if (block.type === 'thinking') {
				block.active = true;
				activated = true;
				break;
			}
			if (block.type !== 'text') break;
			if (block.entry.content.length > TAIL_NARRATION_MAX_LENGTH) {
				settledByNarrationCap = true;
				break;
			}
		}
		// A committed answer settles the block behind it, but the run is still
		// going — and with a provider that emits nothing while it generates a
		// tool call, the next trace entry can be a minute away. Without this the
		// transcript reads as finished while the composer still shows stop
		// (INS-1224). Only the narration-cap exit gets an indicator: the other
		// exits are cards, questions and child agents, which carry their own
		// state or are waiting on the user.
		if (!activated && settledByNarrationCap) {
			blocks.push({ type: 'activity', key: 'activity' });
		}
	}

	return blocks;
}

/**
 * True while `entry` is the timeline entry still receiving stream deltas.
 * The reducer only ever appends to an agent's LAST timeline entry, so any
 * entry before the tail is settled — even while the agent itself is still
 * active (e.g. text written before a tool call or an HITL pause). Used to
 * scope the markdown decoration deferral to the one actively-growing block.
 */
export function isStreamingTimelineEntry(
	agentNode: InstanceAiAgentNode,
	entry: InstanceAiTimelineEntry,
): boolean {
	return agentNode.status === 'active' && entry === agentNode.timeline.at(-1);
}

export interface ArtifactInfo {
	type: 'workflow' | 'data-table' | 'agent';
	resourceId: string;
	name: string;
	projectId?: string;
	/** ISO timestamp of the tool call that produced this artifact. */
	completedAt?: string;
}

/** The fields the artifact extractors read. The Agents chat maps its tool calls to them too. */
type ArtifactSourceToolCall = Pick<
	InstanceAiToolCallState,
	'toolName' | 'args' | 'result' | 'isLoading' | 'completedAt'
>;

/** The workflow a workflow_builder_build_workflow / submit-workflow call wrote, if it wrote one. */
function workflowArtifactFromToolCall(tc: ArtifactSourceToolCall): ArtifactInfo | undefined {
	if (
		tc.toolName !== WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW &&
		tc.toolName !== REMOVED_BUILDER_TOOL_NAMES.SUBMIT_WORKFLOW
	)
		return undefined;
	if (!tc.result || typeof tc.result !== 'object') return undefined;
	const result = tc.result as Record<string, unknown>;
	if (typeof result.workflowId !== 'string') return undefined;

	const name =
		firstNonBlank(
			typeof result.workflowName === 'string' ? result.workflowName : undefined,
			typeof (tc.args as Record<string, unknown>)?.name === 'string'
				? ((tc.args as Record<string, unknown>).name as string)
				: undefined,
		) ?? 'Untitled';
	return {
		type: 'workflow',
		resourceId: result.workflowId,
		name,
		completedAt: tc.completedAt,
	};
}

/**
 * Workflows the agent built with its own tool calls, not through a sub-agent.
 * Only successful builds count, each workflow once.
 */
export function extractBuiltWorkflowArtifacts(
	toolCalls: readonly ArtifactSourceToolCall[],
): ArtifactInfo[] {
	const artifacts = new Map<string, ArtifactInfo>();
	for (const tc of toolCalls) {
		if ((tc.result as { success?: unknown } | undefined)?.success === false) continue;
		const workflow = workflowArtifactFromToolCall(tc);
		if (workflow && !artifacts.has(workflow.resourceId)) {
			artifacts.set(workflow.resourceId, workflow);
		}
	}
	return [...artifacts.values()];
}

/** The Agent an orchestrator builder call created or changed, if it did. */
function agentArtifactFromToolCall(tc: ArtifactSourceToolCall): ArtifactInfo | undefined {
	if (tc.isLoading || !isRecord(tc.result)) return undefined;
	const result = tc.result;
	if (typeof result.agentId !== 'string') return undefined;
	const changed =
		tc.toolName === AGENT_BUILDER_TOOL_NAMES.SELECT_AGENT
			? result.ok === true && result.agentChange === 'created'
			: result.configMutated === true;
	if (!changed) return undefined;

	return {
		type: 'agent',
		resourceId: result.agentId,
		name: typeof result.agentName === 'string' ? result.agentName : '',
		...(typeof result.projectId === 'string' ? { projectId: result.projectId } : {}),
		completedAt: tc.completedAt,
	};
}

/**
 * Agents the orchestrator created or changed with its own builder tool calls.
 * Each Agent appears once, with the name and project of its latest change.
 */
export function extractBuiltAgentArtifacts(
	toolCalls: readonly ArtifactSourceToolCall[],
): ArtifactInfo[] {
	const artifacts = new Map<string, ArtifactInfo>();
	for (const tc of toolCalls) {
		const agent = agentArtifactFromToolCall(tc);
		if (!agent) continue;
		const previous = artifacts.get(agent.resourceId);
		artifacts.set(agent.resourceId, {
			...agent,
			name: firstNonBlank(agent.name, previous?.name) ?? 'Untitled',
			projectId: agent.projectId ?? previous?.projectId,
		});
	}
	return [...artifacts.values()];
}

/** Extract all artifacts (workflows, data tables, and agents) from a node's tool calls. */
export function extractArtifacts(node: InstanceAiAgentNode): ArtifactInfo[] {
	if (node.status !== 'completed') return [];

	const artifacts: ArtifactInfo[] = [];
	const seenIds = new Set<string>();

	// Check targetResource first (single-resource agents)
	if (
		node.targetResource?.id &&
		node.targetResource.type &&
		(node.targetResource.type !== 'agent' ||
			node.agentChange === 'created' ||
			node.agentChange === 'updated' ||
			node.agentChange === undefined)
	) {
		const type = node.targetResource.type;
		if (type === 'workflow' || type === 'data-table' || type === 'agent') {
			seenIds.add(node.targetResource.id);
			const artifact: ArtifactInfo = {
				type,
				resourceId: node.targetResource.id,
				name: firstNonBlank(node.targetResource.name, node.subtitle) ?? 'Untitled',
				completedAt: undefined,
			};
			if (node.targetResource.projectId) artifact.projectId = node.targetResource.projectId;
			artifacts.push(artifact);
		}
	}

	// Scan tool calls for additional artifacts
	for (const tc of node.toolCalls) {
		if (!tc.result || typeof tc.result !== 'object') continue;
		const result = tc.result as Record<string, unknown>;

		const workflow = workflowArtifactFromToolCall(tc);
		if (workflow) {
			if (!seenIds.has(workflow.resourceId)) {
				seenIds.add(workflow.resourceId);
				artifacts.push(workflow);
			}
			continue;
		}

		// Data table artifacts
		let tableId: string | undefined;
		let tableName: string | undefined;
		let tableProjectId: string | undefined;

		if (typeof result.tableId === 'string') tableId = result.tableId;
		if (typeof result.dataTableId === 'string') tableId = result.dataTableId;
		if (typeof result.name === 'string') tableName = result.name;
		if (typeof result.tableName === 'string') tableName = result.tableName;
		if (typeof result.projectId === 'string') tableProjectId = result.projectId;

		const table = result.table;
		if (table && typeof table === 'object') {
			const t = table as Record<string, unknown>;
			if (typeof t.id === 'string') tableId = t.id;
			if (typeof t.name === 'string') tableName = t.name;
			if (typeof t.projectId === 'string') tableProjectId = t.projectId;
		}

		if (tableId && !seenIds.has(tableId)) {
			seenIds.add(tableId);
			artifacts.push({
				type: 'data-table',
				resourceId: tableId,
				name: firstNonBlank(tableName) ?? 'Untitled',
				projectId: tableProjectId,
				completedAt: tc.completedAt,
			});
		}
	}

	// Recurse into children
	for (const child of node.children) {
		for (const artifact of extractArtifacts(child)) {
			if (!seenIds.has(artifact.resourceId)) {
				seenIds.add(artifact.resourceId);
				artifacts.push(artifact);
			}
		}
	}

	return artifacts;
}
