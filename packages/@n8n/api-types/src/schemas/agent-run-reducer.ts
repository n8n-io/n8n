/**
 * Shared event reducer for Instance AI agent runs.
 *
 * Used by both the frontend (live SSE updates) and the backend (history folds, run-sync bootstrap).
 * All state is plain objects/arrays — no Map/Set — so it's Pinia-safe and easy
 * to inspect in tests.
 *
 * The state is node-centric: `agentsById` holds the actual `InstanceAiAgentNode`
 * objects, each embedding its own `toolCalls`, `timeline`, and `children`. The
 * agent tree and the flat lookups share the same objects — the tree rooted at
 * `rootAgentId` IS the state, viewed hierarchically. Events mutate nodes in
 * place, so consumers holding a node (or the tree root) always observe current
 * data without any synchronization layer.
 *
 * Nodes never reference their parent (parent links live in `parentByAgentId`
 * as plain ids), so the tree stays acyclic and `toAgentTree(state)` is
 * JSON-serializable. Don't JSON round-trip the state itself: `agentsById`
 * aliases the tree nodes, so stringify duplicates every shared subtree and
 * parse yields a state whose index and tree no longer share objects.
 */

import {
	acceptInstanceAiEvent,
	createInstanceAiEventLifecycle,
} from './instance-ai-event-lifecycle';
import type { InstanceAiEventLifecycle } from './instance-ai-event-lifecycle';
import { getRenderHint, isKnownInstanceAiErrorCode, isSafeObjectKey } from './instance-ai.schema';
import { resolveBuilderToolName, unwrapToolCatalogCall } from '../builder-tool-names';
import type {
	InstanceAiEvent,
	InstanceAiAgentNode,
	InstanceAiCancellationReason,
	InstanceAiTimelineEntry,
	InstanceAiToolCallState,
} from './instance-ai.schema';

/** Map the backend's run-finish reason string to a semantic cancellation cause. */
function categorizeCancellation(
	reason: string | undefined,
): InstanceAiCancellationReason | undefined {
	if (reason === 'timeout') return 'timeout';
	if (reason === 'service_shutdown') return 'shutdown';
	if (reason === 'user_cancelled') return 'user';
	if (reason === 'crash_interrupted') return 'interrupted';
	return undefined;
}

// ---------------------------------------------------------------------------
// State types
// ---------------------------------------------------------------------------

export interface AgentRunState {
	/** Terminal facts stay scoped to their run across merged follow-up turns. */
	lifecycle: InstanceAiEventLifecycle;
	currentRunId?: string;
	rootAgentId: string;
	/**
	 * Flat agent lookup — supports any nesting depth. Values are the live tree
	 * nodes: `agentsById[id].children[n]` is the same object as
	 * `agentsById[childId]`.
	 */
	agentsById: Record<string, InstanceAiAgentNode>;
	/** Maps child agentId → parent agentId. Root agent has no entry. */
	parentByAgentId: Record<string, string>;
	/**
	 * Flat tool-call lookup — same objects as in the owning node's `toolCalls`
	 * array, so result/error updates are visible from both sides.
	 */
	toolCallsById: Record<string, InstanceAiToolCallState>;
	/** Run status — tracks the overall run lifecycle. */
	status: 'active' | 'completed' | 'cancelled' | 'error';
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

function createNode(agentId: string, role: string): InstanceAiAgentNode {
	return {
		agentId,
		role,
		status: 'active',
		textContent: '',
		reasoning: '',
		toolCalls: [],
		children: [],
		timeline: [],
	};
}

export function createInitialState(rootAgentId = 'agent-001'): AgentRunState {
	const safeRootAgentId = isSafeObjectKey(rootAgentId) ? rootAgentId : 'agent-001';
	return {
		lifecycle: createInstanceAiEventLifecycle(),
		rootAgentId: safeRootAgentId,
		agentsById: {
			[safeRootAgentId]: createNode(safeRootAgentId, 'orchestrator'),
		},
		parentByAgentId: {},
		toolCallsById: {},
		status: 'active',
	};
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

export function findAgent(state: AgentRunState, agentId: string): InstanceAiAgentNode | undefined {
	if (!isSafeObjectKey(agentId)) return undefined;
	return state.agentsById[agentId];
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function ensureAgent(state: AgentRunState, agentId: string): InstanceAiAgentNode | undefined {
	if (!isSafeObjectKey(agentId)) return undefined;
	return state.agentsById[agentId];
}

/**
 * Per-run orchestrator agent id. A follow-up run merged into an existing
 * message group streams under this id, not under the group's root agent id.
 */
export function orchestratorAgentId(runId: string): string {
	return `orchestrator-${runId}`;
}

/**
 * Alias a follow-up run's orchestrator to the group's root agent.
 *
 * `run-start` creates this alias, but a state rebuilt from a snapshot tree
 * (a `run-sync` frame or history hydration) only indexes the tree's own
 * nodes. Without the alias, every later event of that run is dropped as an
 * orphan, including the tool call that a confirmation attaches to.
 */
function aliasRunOrchestrator(state: AgentRunState, agentId: string, runId: string): void {
	if (!isSafeObjectKey(agentId) || state.agentsById[agentId]) return;
	if (agentId !== orchestratorAgentId(runId)) return;
	const root = state.agentsById[state.rootAgentId];
	// Same test as a follow-up `run-start`: a fresh state has no group to join.
	if (!root || (Object.keys(state.agentsById).length <= 1 && !nodeHasContent(root))) return;
	state.agentsById[agentId] = root;
}

/** When the event was published — falls back to "now" for live events and
 *  old persisted events that predate the `ts` envelope field. Replays must
 *  use the publish time or tool durations collapse to processing time. */
function eventTimestamp(event: { ts?: number }): string {
	return (event.ts !== undefined ? new Date(event.ts) : new Date()).toISOString();
}

/** Append text to timeline — merges consecutive text entries within the same responseId. */
function appendTimelineText(
	timeline: InstanceAiTimelineEntry[],
	text: string,
	responseId?: string,
): void {
	const last = timeline.at(-1);
	if (last?.type === 'text' && last.responseId === responseId) {
		last.content += text;
	} else {
		timeline.push({ type: 'text', content: text, ...(responseId ? { responseId } : {}) });
	}
}

/**
 * Append reasoning to timeline — merges consecutive reasoning entries within
 * the same responseId, so each LLM step (and anything interleaved with tool
 * calls or text) gets its own reasoning segment.
 */
function appendTimelineReasoning(
	timeline: InstanceAiTimelineEntry[],
	text: string,
	responseId?: string,
): void {
	const last = timeline.at(-1);
	if (last?.type === 'reasoning' && last.responseId === responseId) {
		last.content += text;
	} else {
		timeline.push({ type: 'reasoning', content: text, ...(responseId ? { responseId } : {}) });
	}
}

/**
 * Trees persisted before reasoning became a timeline entry carry only the
 * aggregate `reasoning` string. Copy it into the timeline once so resumed
 * runs can append new reasoning segments without dropping the old block.
 */
export function normalizeLegacyReasoningTimeline(node: InstanceAiAgentNode): void {
	if (!node.reasoning || node.timeline.some((entry) => entry.type === 'reasoning')) return;
	node.timeline.unshift({ type: 'reasoning', content: node.reasoning });
}

/** Walk an agent tree and normalize legacy reasoning on every node. */
export function normalizeAgentTree(tree: InstanceAiAgentNode): void {
	normalizeLegacyReasoningTimeline(tree);
	for (const child of tree.children) {
		normalizeAgentTree(child);
	}
}

/**
 * Whether a node carries any content worth preserving across a follow-up
 * `run-start`. Covers every renderable field a turn can populate — not just
 * text/tools/children — so a reasoning-, status-, result-, or error-only tree
 * is not wiped when the next run in the group starts. Optional-chained because
 * adopted run-sync trees are not schema-validated, so a malformed node must not
 * throw here.
 */
function nodeHasContent(node: InstanceAiAgentNode | undefined): boolean {
	if (!node) return false;
	return (
		(node.textContent?.length ?? 0) > 0 ||
		(node.reasoning?.length ?? 0) > 0 ||
		(node.timeline?.length ?? 0) > 0 ||
		(node.toolCalls?.length ?? 0) > 0 ||
		(node.children?.length ?? 0) > 0 ||
		!!node.statusMessage ||
		!!node.result ||
		!!node.error ||
		!!node.tasks ||
		!!node.setupItemsByWorkflowId
	);
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/**
 * Pure event reducer. Mutates `state` in-place for performance (same pattern
 * as the existing frontend reducer). Returns the same state reference.
 */
export function reduceEvent(state: AgentRunState, event: InstanceAiEvent): AgentRunState {
	if (!acceptInstanceAiEvent(state.lifecycle, event)) return state;
	if (event.type !== 'run-start') {
		aliasRunOrchestrator(state, event.agentId, event.runId);
		if (event.type === 'agent-spawned') {
			aliasRunOrchestrator(state, event.payload.parentId, event.runId);
		}
	}

	switch (event.type) {
		case 'run-start': {
			const rootId = event.agentId;
			state.currentRunId = event.runId;
			if (!isSafeObjectKey(rootId)) break;
			const root = state.agentsById[state.rootAgentId];
			const hasExistingAgents = Object.keys(state.agentsById).length > 1 || nodeHasContent(root);

			if (hasExistingAgents) {
				// Follow-up run in a merged group: preserve existing agent tree,
				// just re-activate the root orchestrator for the new run's events.
				state.status = 'active';
				if (root) {
					root.status = 'active';
					root.runId = event.runId;
					// A merged follow-up/resume run streams under its own per-run agentId
					// (e.g. `orchestrator-<runId>`). Alias it to the existing root so its
					// tool calls and confirmations resolve an agent instead of being
					// dropped as orphans; rootAgentId and toAgentTree stay on the original.
					if (rootId !== state.rootAgentId) state.agentsById[rootId] = root;
					root.startedAt ??= eventTimestamp(event);
					// The end time of the previous run does not apply to this run.
					root.completedAt = undefined;
				}
			} else {
				// First run: initialize from scratch.
				state.rootAgentId = rootId;
				state.agentsById = {
					[rootId]: {
						...createNode(rootId, 'orchestrator'),
						runId: event.runId,
						startedAt: eventTimestamp(event),
					},
				};
				state.parentByAgentId = {};
				state.toolCallsById = {};
				state.status = 'active';
			}
			break;
		}

		case 'text-delta': {
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				agent.textContent += event.payload.text;
				appendTimelineText(agent.timeline, event.payload.text, event.responseId);
			}
			break;
		}

		case 'reasoning-delta': {
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				agent.reasoning += event.payload.text;
				appendTimelineReasoning(agent.timeline, event.payload.text, event.responseId);
			}
			break;
		}

		case 'tool-input-start': {
			// Announces a tool call whose arguments are still streaming — surfaces
			// the pending call immediately; `tool-call` fills the args in later.
			if (!isSafeObjectKey(event.payload.toolCallId)) break;
			if (state.toolCallsById[event.payload.toolCallId]) break;
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				const tc: InstanceAiToolCallState = {
					runId: event.runId,
					toolCallId: event.payload.toolCallId,
					toolName: resolveBuilderToolName(event.payload.toolName),
					args: {},
					isLoading: true,
					renderHint: getRenderHint(event.payload.toolName),
					startedAt: eventTimestamp(event),
				};
				state.toolCallsById[event.payload.toolCallId] = tc;
				agent.toolCalls.push(tc);
				agent.timeline.push({
					type: 'tool-call',
					toolCallId: event.payload.toolCallId,
					...(event.responseId ? { responseId: event.responseId } : {}),
				});
			}
			break;
		}

		case 'text-block': {
			// Coalesced segment from the durable log (replay path). When the last
			// timeline entry is this segment's streamed deltas (mid-block reconnect:
			// the client saw part of the text live), REPLACE it instead of appending
			// so no text renders twice. The log flushes a block immediately before
			// the segment's next structural fact, so on replay the partial deltas
			// are always the last text entry when this event arrives.
			// Replace requires a PRESENT, matching responseId: id-less blocks
			// (synthetic markers, backfill) have no identity to match on, so they
			// always append — two of them can never overwrite each other. The
			// block must also textually contain the entry at one end: a genuine
			// partial is a prefix when the client streamed the segment from its
			// start (mid-block reconnect) and a suffix when it attached mid-segment
			// (refresh served by a main without the coalescer buffer); the same id
			// reused with unrelated text is a new message, not the open segment.
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				const last = agent.timeline.at(-1);
				const isOpenSegment =
					last?.type === 'text' &&
					event.responseId !== undefined &&
					last.responseId === event.responseId &&
					(event.payload.text.startsWith(last.content) ||
						event.payload.text.endsWith(last.content));
				if (isOpenSegment && agent.textContent.endsWith(last.content)) {
					agent.textContent =
						agent.textContent.slice(0, agent.textContent.length - last.content.length) +
						event.payload.text;
					last.content = event.payload.text;
				} else {
					agent.textContent += event.payload.text;
					appendTimelineText(agent.timeline, event.payload.text, event.responseId);
				}
			}
			break;
		}

		case 'reasoning-block': {
			// Coalesced reasoning segment from the durable log (replay path). Same
			// replace semantics as text-block (present matching responseId plus a
			// prefix or suffix match): the segment's open streamed deltas are its
			// timeline entry, so REPLACE that entry and strip the partial text
			// from the aggregate — no text renders twice.
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				const last = agent.timeline.at(-1);
				const isOpenSegment =
					last?.type === 'reasoning' &&
					event.responseId !== undefined &&
					last.responseId === event.responseId &&
					(event.payload.text.startsWith(last.content) ||
						event.payload.text.endsWith(last.content));
				if (isOpenSegment && agent.reasoning.endsWith(last.content)) {
					agent.reasoning =
						agent.reasoning.slice(0, agent.reasoning.length - last.content.length) +
						event.payload.text;
					last.content = event.payload.text;
				} else {
					agent.reasoning += event.payload.text;
					appendTimelineReasoning(agent.timeline, event.payload.text, event.responseId);
				}
			}
			break;
		}

		case 'tool-call': {
			if (!isSafeObjectKey(event.payload.toolCallId)) break;
			// Show the tool that a tool catalog `call_tool` call runs. Events stored
			// before the server unwrapped these calls still carry `call_tool`.
			const call = unwrapToolCatalogCall(event.payload.toolName, event.payload.args);
			// Announced by a preceding tool-input-start: fill in the streamed args
			// on the existing entry instead of duplicating it.
			const announced = state.toolCallsById[event.payload.toolCallId];
			if (announced) {
				announced.args = call.args;
				announced.toolName = resolveBuilderToolName(call.toolName, call.args.action);
				announced.renderHint = getRenderHint(call.toolName);
				break;
			}
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				const tc: InstanceAiToolCallState = {
					runId: event.runId,
					toolCallId: event.payload.toolCallId,
					toolName: resolveBuilderToolName(call.toolName, call.args.action),
					args: call.args,
					isLoading: true,
					renderHint: getRenderHint(call.toolName),
					startedAt: eventTimestamp(event),
				};
				state.toolCallsById[event.payload.toolCallId] = tc;
				agent.toolCalls.push(tc);
				agent.timeline.push({
					type: 'tool-call',
					toolCallId: event.payload.toolCallId,
					...(event.responseId ? { responseId: event.responseId } : {}),
				});
			}
			break;
		}

		case 'tool-result': {
			if (!isSafeObjectKey(event.payload.toolCallId)) break;
			const tc = state.toolCallsById[event.payload.toolCallId];
			if (tc) {
				tc.result = event.payload.result;
				tc.isLoading = false;
				tc.completedAt = eventTimestamp(event);
			}
			break;
		}

		case 'tool-error': {
			if (!isSafeObjectKey(event.payload.toolCallId)) break;
			const tc = state.toolCallsById[event.payload.toolCallId];
			if (tc) {
				tc.error = event.payload.error;
				tc.isLoading = false;
				tc.completedAt = eventTimestamp(event);
			}
			break;
		}

		case 'tool-interrupted': {
			// Durable fact for a tool call in flight when the process died:
			// terminal like tool-error, effect unverified, never blind-retried.
			if (!isSafeObjectKey(event.payload.toolCallId)) break;
			const tc = state.toolCallsById[event.payload.toolCallId];
			if (tc) {
				tc.error = event.payload.error;
				tc.interrupted = true;
				tc.isLoading = false;
				tc.completedAt = eventTimestamp(event);
			}
			break;
		}

		case 'agent-spawned': {
			if (!isSafeObjectKey(event.agentId) || !isSafeObjectKey(event.payload.parentId)) break;
			// A repeated agent-spawned for a known agent is an upsert of display
			// metadata, never a second node or timeline entry: the builder
			// republishes the event when the target agent's name changes, so
			// refresh targetResource — but never erase a known name with an
			// unnamed replay.
			const existingNode = state.agentsById[event.agentId];
			if (existingNode) {
				if (existingNode.runId && existingNode.runId !== event.runId) {
					existingNode.status = 'active';
				}
				existingNode.runId = event.runId;
				existingNode.activity = event.payload.activity ?? existingNode.activity;
				existingNode.title = event.payload.title ?? existingNode.title;
				const incoming = event.payload.targetResource;
				if (incoming && incoming.id === existingNode.targetResource?.id) {
					existingNode.targetResource = {
						...incoming,
						name: incoming.name ?? existingNode.targetResource?.name,
					};
				}
				break;
			}
			const parentAgent = ensureAgent(state, event.payload.parentId);
			if (parentAgent) {
				const child: InstanceAiAgentNode = {
					...createNode(event.agentId, event.payload.role),
					runId: event.runId,
					tools: event.payload.tools,
					taskId: event.payload.taskId,
					...(event.detachedFromTurn ? { detachedFromTurn: true } : {}),
					kind: event.payload.kind,
					activity: event.payload.activity,
					title: event.payload.title,
					subtitle: event.payload.subtitle,
					goal: event.payload.goal,
					targetResource: event.payload.targetResource,
				};
				state.agentsById[event.agentId] = child;
				state.parentByAgentId[event.agentId] = event.payload.parentId;
				parentAgent.children.push(child);
				// Inherit responseId from the parent's last entry when not set on the event
				// (agent-spawned events are emitted from tool code, not the stream executor).
				const inheritedResponseId = event.responseId ?? parentAgent.timeline.at(-1)?.responseId;
				parentAgent.timeline.push({
					type: 'child',
					agentId: event.agentId,
					...(inheritedResponseId ? { responseId: inheritedResponseId } : {}),
				});
			}
			break;
		}

		case 'agent-completed': {
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				agent.status = event.payload.status ?? (event.payload.error ? 'error' : 'completed');
				agent.result = event.payload.result;
				agent.error = event.payload.error;
				agent.agentChange = event.payload.agentChange;
				// A completed/errored agent can't have tool calls still in-flight.
				// Clear isLoading so folded history trees don't show stale confirmations.
				for (const tc of agent.toolCalls) {
					if (tc.isLoading) {
						tc.isLoading = false;
					}
				}
			}
			break;
		}

		case 'agent-result-delivered': {
			const agent = ensureAgent(state, event.agentId);
			if (agent) agent.resultDelivered = true;
			break;
		}

		case 'cloud-browser-window-changed': {
			const agent = ensureAgent(state, event.agentId);
			if (agent) agent.cloudBrowserWindowChanges = (agent.cloudBrowserWindowChanges ?? 0) + 1;
			break;
		}

		case 'confirmation-request': {
			if (!isSafeObjectKey(event.payload.toolCallId)) break;
			const tc = state.toolCallsById[event.payload.toolCallId];
			if (tc) {
				const {
					toolCallId: _toolCallId,
					toolName: _toolName,
					args: _args,
					...confirmation
				} = event.payload;
				tc.confirmation = confirmation;
			}
			break;
		}

		case 'auto-approval': {
			if (!isSafeObjectKey(event.payload.toolCallId)) break;
			const tc = state.toolCallsById[event.payload.toolCallId];
			if (tc) {
				const { message, reason, decidedBy } = event.payload;
				tc.autoApproval = { message, reason, decidedBy };
			}
			break;
		}

		case 'instance-context': {
			// Store the row on the root so history replay restores it.
			const root = ensureAgent(state, state.rootAgentId);
			// Match by run ID. A message group can contain several turns.
			const alreadyShown = root?.timeline.some(
				(entry) => entry.type === 'instance-context' && entry.runId === event.runId,
			);
			if (root && !alreadyShown) {
				root.timeline.push({
					type: 'instance-context',
					runId: event.runId,
					injection: event.payload.injection,
					...(event.responseId ? { responseId: event.responseId } : {}),
				});
			}
			break;
		}

		case 'skill-update': {
			const agent = ensureAgent(state, event.agentId);
			const alreadyShown = agent?.timeline.some(
				(entry) =>
					entry.type === 'skill-update' &&
					entry.runId === event.runId &&
					entry.skillId === event.payload.skillId &&
					entry.version === event.payload.version &&
					entry.change === event.payload.change,
			);
			if (agent && !alreadyShown) {
				agent.timeline.push({
					type: 'skill-update',
					runId: event.runId,
					...event.payload,
					...(event.responseId ? { responseId: event.responseId } : {}),
				});
			}
			break;
		}

		case 'tasks-update': {
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				agent.tasks = event.payload.tasks;
			}
			break;
		}

		case 'setup-items': {
			// Thread-level state, so it folds onto the ROOT node regardless of the
			// emitting agent — history restore reads only the tree root. Full-snapshot
			// semantics: last event wins per workflowId.
			const root = ensureAgent(state, state.rootAgentId);
			if (root && isSafeObjectKey(event.payload.workflowId)) {
				root.latestSetupAnnouncement = {
					workflowId: event.payload.workflowId,
					agentId: ensureAgent(state, event.agentId)?.agentId ?? event.agentId,
					timestamp: eventTimestamp(event),
				};
				root.setupItemsByWorkflowId = {
					...root.setupItemsByWorkflowId,
					[event.payload.workflowId]: event.payload.items,
				};
			}
			break;
		}

		// A later fact about a preference the `save_user_preference` tool saved: the user
		// edited it or undid it from the card. It folds onto the tool call so the card
		// renders the current state after a reload, without asking the database.
		case 'preference-card': {
			// The id comes from a request body, so an inherited name like `toString`
			// must not resolve to a function on the prototype.
			if (!Object.hasOwn(state.toolCallsById, event.payload.toolCallId)) break;
			const tc = state.toolCallsById[event.payload.toolCallId];
			if (tc) {
				// An edit fact names a scope; an undo fact names none.
				const namesScope = event.payload.scope !== undefined;
				tc.preferenceCard = {
					state: event.payload.state,
					// An undo fact carries no content, scope or project, so keep the last ones a
					// fact named. An edit then an undo must strike out the edited text, not the
					// text the tool result still holds, and must still name where the row was.
					content: event.payload.content ?? tc.preferenceCard?.content,
					scope: event.payload.scope ?? tc.preferenceCard?.scope,
					// A fact that names a scope also decides the project: `null` on a move out of
					// a project must win over the project the last fact named, so `??` is wrong here.
					projectId: namesScope ? (event.payload.projectId ?? null) : tc.preferenceCard?.projectId,
				};
			}
			break;
		}

		case 'status': {
			const agent = ensureAgent(state, event.agentId);
			if (agent) {
				agent.statusMessage = event.payload.message || undefined;
			}
			break;
		}

		case 'error': {
			const agent = ensureAgent(state, event.agentId) ?? state.agentsById[state.rootAgentId];
			if (!agent) break;
			const { content, statusCode, code, provider, technicalDetails } = event.payload;
			// A recognized error code is rendered by a dedicated UI state from the error
			// payload, so don't also inline the raw text. Keep the payload on the agent:
			// history rebuilds the tree with this reducer only, and without it the
			// dedicated state is gone after a reload. An unknown code (older/newer
			// service) has no such state — fall through and show the raw error.
			if (isKnownInstanceAiErrorCode(code)) {
				agent.error = content;
				agent.errorDetails = {
					...(statusCode !== undefined ? { statusCode } : {}),
					code,
					...(provider ? { provider } : {}),
					...(technicalDetails ? { technicalDetails } : {}),
				};
				break;
			}
			const errorText = '\n\n*Error: ' + content + '*';
			agent.textContent += errorText;
			appendTimelineText(agent.timeline, errorText, event.responseId);
			break;
		}

		case 'run-finish': {
			const { status, contextReach } = event.payload;
			const contextEntry = state.agentsById[state.rootAgentId]?.timeline.find(
				(entry) => entry.type === 'instance-context' && entry.runId === event.runId,
			);
			if (contextReach && contextEntry?.type === 'instance-context')
				contextEntry.reach = contextReach;
			const cancelGroup =
				(status === 'cancelled' || status === 'interrupted') &&
				(!state.currentRunId || state.currentRunId === event.runId);
			if (status !== 'completed') {
				const detachedToolCallIds = new Set<string>();
				for (const agent of Object.values(state.agentsById)) {
					// An agent detached from its turn outlives the run that started it, and so do its tool
					// calls. Its own events end them.
					if (agent.detachedFromTurn) {
						for (const tc of agent.toolCalls) detachedToolCallIds.add(tc.toolCallId);
						continue;
					}
					if (agent.status === 'active' && (agent.runId === event.runId || cancelGroup)) {
						agent.status = status === 'error' ? 'error' : 'cancelled';
						if (agent.runId && isSafeObjectKey(agent.runId))
							state.lifecycle.closedRuns[agent.runId] = true;
					}
				}
				for (const tc of Object.values(state.toolCallsById)) {
					if (detachedToolCallIds.has(tc.toolCallId)) continue;
					if (tc.runId === event.runId || cancelGroup) tc.isLoading = false;
				}
			}
			if (state.currentRunId && state.currentRunId !== event.runId) break;
			// 'interrupted' renders as a cancellation whose reason attributes the
			// crash — no dedicated FE state needed.
			state.status =
				status === 'completed'
					? 'completed'
					: status === 'cancelled' || status === 'interrupted'
						? 'cancelled'
						: 'error';
			const root = state.agentsById[state.rootAgentId];
			if (root) {
				root.status = state.status;
				root.completedAt = eventTimestamp(event);
				if (state.status === 'cancelled') {
					root.cancellationReason = categorizeCancellation(event.payload.reason);
				}
			}

			break;
		}

		// `preferences-applied` names the saved preferences the turn carried. The chat and
		// the plus menu read it from the durable log, so the run tree holds no copy.
		case 'thread-title-updated':
		case 'preferences-applied': {
			// Handled externally — no state change
			break;
		}
	}

	return state;
}

// ---------------------------------------------------------------------------
// Tree view (for rendering and snapshot serialization)
// ---------------------------------------------------------------------------

/**
 * Returns the agent tree rooted at `rootAgentId`. This is a live view — the
 * root node and everything below it are the state's own objects, kept current
 * by `reduceEvent` mutations. JSON-serializable (no cycles); callers that need
 * an immutable snapshot must clone it themselves.
 */
export function toAgentTree(state: AgentRunState): InstanceAiAgentNode {
	const root = state.agentsById[state.rootAgentId] ?? createNode(state.rootAgentId, 'unknown');
	root.eventLifecycle = state.lifecycle;
	return root;
}

/**
 * Adopted snapshots are not schema-validated (run-sync frames are plain
 * `JSON.parse`, hydrated messages a cast REST response), so an id must be
 * checked for presence and type before it is trusted as an object key.
 * Note `isSafeObjectKey(undefined)` would return true — `Set.has` on a
 * missing key is just false — so the string check is load-bearing.
 */
function isAdoptableId(id: unknown): id is string {
	return typeof id === 'string' && isSafeObjectKey(id);
}

function isClosed(value: unknown): value is true {
	return value === true;
}

/**
 * Inverse of `toAgentTree`: index an existing snapshot tree (e.g. from session
 * restore or a `run-sync` frame) into an `AgentRunState`.
 *
 * The nodes are adopted, not copied — the returned state's `agentsById` points
 * at the given tree's own objects, so subsequent `reduceEvent` calls mutate the
 * tree the caller already holds. Snapshots are not schema-validated: entries
 * with unsafe or missing ids are dropped and missing/junk collections are
 * normalized to empty arrays, in place — adoption never throws, and adopted
 * nodes are always safe to reduce into and render.
 */
export function stateFromAgentTree(tree: InstanceAiAgentNode): AgentRunState | undefined {
	if (!isAdoptableId(tree.agentId)) return undefined;

	const state: AgentRunState = {
		lifecycle: createInstanceAiEventLifecycle(),
		rootAgentId: tree.agentId,
		agentsById: {},
		parentByAgentId: {},
		toolCallsById: {},
		status: tree.status === 'active' ? 'active' : tree.status,
	};
	adoptNode(state, tree, undefined);
	const currentRunId = isAdoptableId(tree.runId) ? tree.runId : undefined;
	const saved = tree.eventLifecycle;
	for (const [runId, closed] of Object.entries(saved?.closedRuns ?? {})) {
		if (isSafeObjectKey(runId) && isClosed(closed)) state.lifecycle.closedRuns[runId] = true;
	}
	for (const [runId, agents] of Object.entries(saved?.closedAgents ?? {})) {
		if (!isSafeObjectKey(runId) || !agents || typeof agents !== 'object') continue;
		for (const [agentId, closed] of Object.entries(agents)) {
			if (isSafeObjectKey(agentId) && isClosed(closed)) {
				(state.lifecycle.closedAgents[runId] ??= {})[agentId] = true;
			}
		}
	}
	state.currentRunId = currentRunId;
	if (tree.status === 'cancelled' || tree.status === 'error') {
		for (const node of Object.values(state.agentsById)) {
			if (node.detachedFromTurn) continue;
			if (node.status === 'active') node.status = tree.status;
			if (isAdoptableId(node.runId)) state.lifecycle.closedRuns[node.runId] = true;
			for (const tc of node.toolCalls) tc.isLoading = false;
		}
	}
	tree.eventLifecycle = state.lifecycle;
	return state;
}

function adoptNode(
	state: AgentRunState,
	node: InstanceAiAgentNode,
	parentId: string | undefined,
): void {
	if (!isAdoptableId(node.agentId)) return;

	state.agentsById[node.agentId] = node;
	if (parentId && isSafeObjectKey(parentId)) state.parentByAgentId[node.agentId] = parentId;

	node.children = Array.isArray(node.children)
		? node.children.filter((child) => isAdoptableId(child?.agentId))
		: [];
	node.toolCalls = Array.isArray(node.toolCalls)
		? node.toolCalls.filter((toolCall) => isAdoptableId(toolCall?.toolCallId))
		: [];
	node.timeline = Array.isArray(node.timeline)
		? node.timeline.filter((entry) => {
				if (entry?.type === 'child') return isAdoptableId(entry.agentId);
				if (entry?.type === 'tool-call') return isAdoptableId(entry.toolCallId);
				return Boolean(entry);
			})
		: [];
	for (const tc of node.toolCalls) {
		state.toolCallsById[tc.toolCallId] = tc;
	}
	normalizeLegacyReasoningTimeline(node);
	for (const child of node.children) {
		adoptNode(state, child, node.agentId);
	}
}
