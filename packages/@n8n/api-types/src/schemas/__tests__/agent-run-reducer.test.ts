import { deepCopy } from 'n8n-workflow';

import {
	createInitialState,
	reduceEvent,
	findAgent,
	toAgentTree,
	stateFromAgentTree,
	normalizeLegacyReasoningTimeline,
	normalizeAgentTree,
} from '../agent-run-reducer';
import type { AgentRunState } from '../agent-run-reducer';
import type {
	InstanceAiAgentNode,
	InstanceAiEvent,
	InstanceAiTimelineEntry,
	InstanceAiToolCallState,
	InstanceContextReach,
} from '../instance-ai.schema';

// ---------------------------------------------------------------------------
// Factory helpers
// ---------------------------------------------------------------------------

function makeRunStart(
	runId: string,
	agentId: string,
): Extract<InstanceAiEvent, { type: 'run-start' }> {
	return { type: 'run-start', runId, agentId, payload: { messageId: 'msg-1' } };
}

function makeRunFinish(
	runId: string,
	agentId: string,
	status: 'completed' | 'cancelled' | 'error',
	reason?: string,
): Extract<InstanceAiEvent, { type: 'run-finish' }> {
	return { type: 'run-finish', runId, agentId, payload: { status, ...(reason ? { reason } : {}) } };
}

function makeInstanceContext(
	runId: string,
	agentId: string,
	payload: Extract<InstanceAiEvent, { type: 'instance-context' }>['payload'],
): Extract<InstanceAiEvent, { type: 'instance-context' }> {
	return { type: 'instance-context', runId, agentId, payload };
}

const INJECTED_PAYLOAD = {
	injection: {
		state: 'injected' as const,
		isUpdate: false,
		legs: { inventory: 3, events: 2, runs: 1 },
		chars: 420,
	},
};

function makeTextDelta(
	runId: string,
	agentId: string,
	text: string,
	responseId?: string,
): Extract<InstanceAiEvent, { type: 'text-delta' }> {
	return {
		type: 'text-delta',
		runId,
		agentId,
		...(responseId ? { responseId } : {}),
		payload: { text },
	};
}

function makeReasoningDelta(
	runId: string,
	agentId: string,
	text: string,
	responseId?: string,
): Extract<InstanceAiEvent, { type: 'reasoning-delta' }> {
	return {
		type: 'reasoning-delta',
		runId,
		agentId,
		...(responseId ? { responseId } : {}),
		payload: { text },
	};
}

function makeToolCall(
	runId: string,
	agentId: string,
	toolCallId: string,
	toolName: string,
): Extract<InstanceAiEvent, { type: 'tool-call' }> {
	return { type: 'tool-call', runId, agentId, payload: { toolCallId, toolName, args: {} } };
}

function makeToolResult(
	runId: string,
	agentId: string,
	toolCallId: string,
	result: unknown,
): Extract<InstanceAiEvent, { type: 'tool-result' }> {
	return { type: 'tool-result', runId, agentId, payload: { toolCallId, result } };
}

function makeToolError(
	runId: string,
	agentId: string,
	toolCallId: string,
	error: string,
): Extract<InstanceAiEvent, { type: 'tool-error' }> {
	return { type: 'tool-error', runId, agentId, payload: { toolCallId, error } };
}

function makeAgentSpawned(
	runId: string,
	agentId: string,
	parentId: string,
	role = 'sub-agent',
	tools = ['tool-a'],
	targetResource?: Extract<InstanceAiEvent, { type: 'agent-spawned' }>['payload']['targetResource'],
	display?: Pick<
		Extract<InstanceAiEvent, { type: 'agent-spawned' }>['payload'],
		'activity' | 'title'
	>,
): Extract<InstanceAiEvent, { type: 'agent-spawned' }> {
	return {
		type: 'agent-spawned',
		runId,
		agentId,
		payload: { parentId, role, tools, targetResource, ...display },
	};
}

function makeAgentCompleted(
	runId: string,
	agentId: string,
	result: string,
	error?: string,
): Extract<InstanceAiEvent, { type: 'agent-completed' }> {
	return { type: 'agent-completed', runId, agentId, payload: { role: 'sub-agent', result, error } };
}

function makeConfirmationRequest(
	runId: string,
	agentId: string,
	toolCallId: string,
): Extract<InstanceAiEvent, { type: 'confirmation-request' }> {
	return {
		type: 'confirmation-request',
		runId,
		agentId,
		payload: {
			requestId: 'req-1',
			toolCallId,
			toolName: 'dangerous-tool',
			args: {},
			severity: 'warning',
			message: 'Are you sure?',
			targetApproval: {
				toolName: 'delete_record',
				displayName: 'Delete record',
				args: { id: 'record-1' },
			},
		},
	};
}

function makeError(
	runId: string,
	agentId: string,
	content: string,
): Extract<InstanceAiEvent, { type: 'error' }> {
	return { type: 'error', runId, agentId, payload: { content } };
}

function makeTasksUpdate(
	runId: string,
	agentId: string,
): Extract<InstanceAiEvent, { type: 'tasks-update' }> {
	return {
		type: 'tasks-update',
		runId,
		agentId,
		payload: { tasks: { tasks: [{ id: 't1', description: 'Do thing', status: 'todo' }] } },
	};
}

function makeSetupItems(
	runId: string,
	agentId: string,
	workflowId: string,
	credentialType: string,
): Extract<InstanceAiEvent, { type: 'setup-items' }> {
	return {
		type: 'setup-items',
		runId,
		agentId,
		payload: {
			workflowId,
			items: [
				{
					id: `${workflowId}:credential:${credentialType}`,
					kind: 'credential',
					credentialType,
				},
			],
		},
	};
}

/** Create a state with an active run. */
function stateWithRun(runId: string, agentId: string): AgentRunState {
	const state = createInitialState(agentId);
	reduceEvent(state, makeRunStart(runId, agentId));
	return state;
}

function expectStateMapsNotPolluted(state: AgentRunState): void {
	expect(Object.getPrototypeOf(state.agentsById)).toBe(Object.prototype);
	expect(Object.getPrototypeOf(state.parentByAgentId)).toBe(Object.prototype);
	expect(Object.getPrototypeOf(state.toolCallsById)).toBe(Object.prototype);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('agent-run-reducer', () => {
	it('keeps skill updates through history restore and deduplicates replay', () => {
		const state = stateWithRun('run-1', 'root');
		const event: InstanceAiEvent = {
			type: 'skill-update',
			runId: 'run-1',
			agentId: 'root',
			payload: {
				skillId: 'hub:1',
				name: 'Writing',
				version: 'v2',
				change: 'updated',
				content: 'Skill "Writing" changed after you loaded it.',
			},
		};
		reduceEvent(state, event);
		const restored = stateFromAgentTree(deepCopy(toAgentTree(state)))!;
		reduceEvent(restored, event);
		expect(restored.agentsById.root.timeline).toEqual([
			{ type: 'skill-update', runId: 'run-1', ...event.payload },
		]);
		reduceEvent(restored, {
			...event,
			payload: { skillId: 'hub:1', version: null, change: 'unavailable' },
		});
		expect(restored.agentsById.root.timeline).toHaveLength(2);
		expect(restored.agentsById.root.toolCalls).toEqual([]);
	});

	describe('instance context', () => {
		it('appends what the turn was handed to the root timeline', () => {
			const state = stateWithRun('run-1', 'root');

			reduceEvent(state, makeInstanceContext('run-1', 'root', INJECTED_PAYLOAD));

			// The event carries a summary, not the raw block.
			expect(state.agentsById.root.timeline).toEqual([
				{
					type: 'instance-context',
					runId: 'run-1',
					injection: INJECTED_PAYLOAD.injection,
				},
			]);
		});

		it('records an absent block, so a turn told nothing stays distinguishable', () => {
			const state = stateWithRun('run-1', 'root');

			reduceEvent(
				state,
				makeInstanceContext('run-1', 'root', {
					injection: { state: 'absent', reason: 'empty' },
				}),
			);

			expect(state.agentsById.root.timeline).toEqual([
				{
					type: 'instance-context',
					runId: 'run-1',
					injection: { state: 'absent', reason: 'empty' },
				},
			]);
		});

		/** Replay re-delivers persisted events, and the entry describes the turn, not each delivery. */
		it('appends only once when the event is delivered twice', () => {
			const state = stateWithRun('run-1', 'root');

			reduceEvent(state, makeInstanceContext('run-1', 'root', INJECTED_PAYLOAD));
			reduceEvent(state, makeInstanceContext('run-1', 'root', INJECTED_PAYLOAD));

			expect(state.agentsById.root.timeline).toHaveLength(1);
		});

		/**
		 * A message group accumulates several runs, so two turns can fold into one state.
		 * Deduping by type alone dropped the second turn's entry entirely.
		 */
		it('keeps an entry for each turn in a group that holds more than one run', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeInstanceContext('run-1', 'root', INJECTED_PAYLOAD));
			reduceEvent(state, makeInstanceContext('run-2', 'root', INJECTED_PAYLOAD));

			expect(
				state.agentsById.root.timeline.filter((e) => e.type === 'instance-context'),
			).toHaveLength(2);
		});

		it("attaches each turn's reach to its own entry", () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeInstanceContext('run-1', 'root', INJECTED_PAYLOAD));
			reduceEvent(state, makeInstanceContext('run-2', 'root', INJECTED_PAYLOAD));

			reduceEvent(state, {
				type: 'run-finish',
				runId: 'run-2',
				agentId: 'root',
				payload: { status: 'completed', contextReach: { surfaces: ['workflow-read'] } },
			});

			const entries = state.agentsById.root.timeline.filter(
				(e): e is Extract<typeof e, { type: 'instance-context' }> => e.type === 'instance-context',
			);
			expect(entries.find((e) => e.runId === 'run-1')?.reach).toBeUndefined();
			expect(entries.find((e) => e.runId === 'run-2')?.reach).toEqual({
				surfaces: ['workflow-read'],
			});
		});

		it('folds onto the root even when a sub-agent emitted it', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));

			reduceEvent(state, makeInstanceContext('run-1', 'sub-1', INJECTED_PAYLOAD));

			// The root timeline also carries the spawn's own `child` entry, so count only these.
			expect(
				state.agentsById.root.timeline.filter((e) => e.type === 'instance-context'),
			).toHaveLength(1);
			expect(state.agentsById['sub-1'].timeline).toEqual([]);
		});

		// The terminal event contains the combined reads from all segments.
		it.each<InstanceContextReach>([
			{ surfaces: ['activity-expand'] },
			{ surfaces: ['activity-list', 'workflow-read'] },
		])('completes the entry on run-finish: %j', ({ surfaces }) => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeInstanceContext('run-1', 'root', INJECTED_PAYLOAD));

			reduceEvent(state, {
				type: 'run-finish',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					status: 'completed',
					contextReach: { surfaces },
				},
			});

			const entry = state.agentsById.root.timeline[0];
			expect(entry.type).toBe('instance-context');
			if (entry.type !== 'instance-context') throw new Error('unreachable');
			expect(entry.reach).toEqual({ surfaces });
		});

		it('leaves the reach unset when the run reported none', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeInstanceContext('run-1', 'root', INJECTED_PAYLOAD));

			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));

			const entry = state.agentsById.root.timeline[0];
			if (entry.type !== 'instance-context') throw new Error('unreachable');
			expect(entry.reach).toBeUndefined();
		});
	});

	describe('createInitialState', () => {
		it('creates state with default root agent', () => {
			const state = createInitialState();
			expect(state.rootAgentId).toBe('agent-001');
			expect(state.agentsById['agent-001']).toBeDefined();
			expect(state.agentsById['agent-001'].role).toBe('orchestrator');
			expect(state.status).toBe('active');
		});

		it('accepts custom root agentId', () => {
			const state = createInitialState('custom-root');
			expect(state.rootAgentId).toBe('custom-root');
			expect(state.agentsById['custom-root']).toBeDefined();
		});
	});

	describe('findAgent', () => {
		it('finds root agent', () => {
			const state = stateWithRun('run-1', 'root');
			expect(findAgent(state, 'root')).toBeDefined();
			expect(findAgent(state, 'root')!.role).toBe('orchestrator');
		});

		it('finds child agent', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			expect(findAgent(state, 'sub-1')).toBeDefined();
			expect(findAgent(state, 'sub-1')!.role).toBe('sub-agent');
		});

		it('finds deeply nested agent (grandchild)', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(state, makeAgentSpawned('run-1', 'grandchild', 'child'));
			expect(findAgent(state, 'grandchild')).toBeDefined();
		});

		it('returns undefined for unknown agentId', () => {
			const state = stateWithRun('run-1', 'root');
			expect(findAgent(state, 'unknown')).toBeUndefined();
		});
	});

	describe('run lifecycle', () => {
		it('run-start initializes state with correct root agent', () => {
			const state = createInitialState();
			reduceEvent(state, makeRunStart('run-1', 'agent-root'));

			expect(state.rootAgentId).toBe('agent-root');
			expect(state.agentsById['agent-root']).toBeDefined();
			expect(state.agentsById['agent-root'].status).toBe('active');
			expect(state.status).toBe('active');
		});

		it('run-finish(completed) sets status to completed', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));

			expect(state.status).toBe('completed');
			expect(state.agentsById['root'].status).toBe('completed');
		});

		it('run-finish(cancelled) sets status to cancelled', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeRunFinish('run-1', 'root', 'cancelled'));

			expect(state.status).toBe('cancelled');
			expect(state.agentsById['root'].status).toBe('cancelled');
		});

		it('run-finish(cancelled) categorizes the cancellation reason', () => {
			const cases: Array<[string | undefined, string | undefined]> = [
				['user_cancelled', 'user'],
				['timeout', 'timeout'],
				['service_shutdown', 'shutdown'],
				['some-unknown-reason', undefined],
				[undefined, undefined],
			];
			for (const [reason, expected] of cases) {
				const state = stateWithRun('run-1', 'root');
				reduceEvent(state, makeRunFinish('run-1', 'root', 'cancelled', reason));
				expect(state.agentsById['root'].cancellationReason).toBe(expected);
			}
		});

		it('run-finish(completed) does not set a cancellation reason', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed', 'user_cancelled'));
			expect(state.agentsById['root'].cancellationReason).toBeUndefined();
		});

		it('stamps the start of the first run and the finish of the last run on the root', () => {
			const state = createInitialState();
			reduceEvent(state, {
				...makeRunStart('run-1', 'root'),
				ts: Date.parse('2026-01-01T00:00:00Z'),
			});
			reduceEvent(state, makeTextDelta('run-1', 'root', 'Working on it'));
			reduceEvent(state, {
				...makeRunFinish('run-1', 'root', 'completed'),
				ts: Date.parse('2026-01-01T00:00:40Z'),
			});
			reduceEvent(state, {
				...makeRunStart('run-2', 'orchestrator-run-2'),
				ts: Date.parse('2026-01-01T00:01:00Z'),
			});
			reduceEvent(state, {
				...makeRunFinish('run-2', 'orchestrator-run-2', 'completed'),
				ts: Date.parse('2026-01-01T00:01:30Z'),
			});

			const root = toAgentTree(state);
			expect(root.startedAt).toBe('2026-01-01T00:00:00.000Z');
			expect(root.completedAt).toBe('2026-01-01T00:01:30.000Z');
		});

		it('run-finish(error) sets status to error', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeRunFinish('run-1', 'root', 'error'));

			expect(state.status).toBe('error');
			expect(state.agentsById['root'].status).toBe('error');
		});

		it('run-finish(cancelled) clears isLoading on all tool calls', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'publish-workflow'));
			reduceEvent(state, makeConfirmationRequest('run-1', 'root', 'tc-1'));

			expect(state.toolCallsById['tc-1'].isLoading).toBe(true);

			reduceEvent(state, makeRunFinish('run-1', 'root', 'cancelled'));

			expect(state.toolCallsById['tc-1'].isLoading).toBe(false);
		});

		it.each(['tool-call', 'tool-input-start'] as const)(
			'ignores a late %s after cancellation',
			(type) => {
				const state = stateWithRun('run-1', 'root');
				reduceEvent(state, makeRunFinish('run-1', 'root', 'cancelled'));
				reduceEvent(state, { ...makeToolCall('run-1', 'root', 'late', 'read-agent'), type });
				expect(toAgentTree(state).toolCalls).toEqual([]);
				expect(state.status).toBe('cancelled');
			},
		);

		it('settles nested children and ignores late child activity after cancellation', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(state, makeAgentSpawned('run-1', 'nested', 'child'));
			reduceEvent(state, makeToolCall('run-1', 'nested', 'tc-1', 'read-agent'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'cancelled'));
			reduceEvent(state, makeToolCall('run-1', 'nested', 'late', 'read-agent'));
			reduceEvent(state, makeTextDelta('run-1', 'nested', 'late text'));
			reduceEvent(state, makeAgentSpawned('run-1', 'late-child', 'root'));
			reduceEvent(state, makeAgentCompleted('run-1', 'nested', 'late result'));
			expect(state.agentsById.child.status).toBe('cancelled');
			expect(state.agentsById.nested.status).toBe('cancelled');
			expect(state.agentsById.nested.textContent).toBe('');
			expect(state.agentsById['late-child']).toBeUndefined();
			expect(state.toolCallsById['tc-1'].isLoading).toBe(false);
			expect(state.toolCallsById.late).toBeUndefined();
		});

		it('ignores late tools from an ended child while its sibling continues', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(state, makeAgentSpawned('run-1', 'sibling', 'root'));
			reduceEvent(state, makeAgentCompleted('run-1', 'child', 'done'));
			reduceEvent(state, makeToolCall('run-1', 'child', 'late', 'read-agent'));
			reduceEvent(state, makeToolCall('run-1', 'sibling', 'live', 'read-agent'));
			expect(state.toolCallsById.late).toBeUndefined();
			expect(state.toolCallsById.live.isLoading).toBe(true);
		});

		it('keeps a new turn active when cancelled-turn events arrive later', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'cancelled'));
			reduceEvent(state, makeRunStart('run-2', 'root-2'));
			reduceEvent(state, makeToolCall('run-2', 'root-2', 'live', 'read-agent'));
			reduceEvent(state, makeToolCall('run-1', 'root', 'late', 'read-agent'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'cancelled'));
			expect(state.status).toBe('active');
			expect(toAgentTree(state).status).toBe('active');
			expect(state.toolCallsById.live.isLoading).toBe(true);
			expect(state.toolCallsById.late).toBeUndefined();
		});

		it('restores cancellation guards while a follow-up is active', () => {
			const original = stateWithRun('run-1', 'root');
			reduceEvent(original, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(original, makeRunFinish('run-1', 'root', 'cancelled'));
			reduceEvent(original, makeRunStart('run-2', 'root'));
			const state = stateFromAgentTree(deepCopy(toAgentTree(original)))!;
			reduceEvent(state, makeToolCall('run-1', 'root', 'late', 'read-agent'));
			reduceEvent(state, makeToolCall('run-2', 'root', 'live', 'read-agent'));
			expect(state.toolCallsById.late).toBeUndefined();
			expect(state.toolCallsById.live.isLoading).toBe(true);
			expect(state.status).toBe('active');
		});

		it('reactivates a reused builder for a new run and ignores the old run', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'builder', 'root'));
			reduceEvent(state, makeAgentCompleted('run-1', 'builder', 'done'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));
			reduceEvent(state, makeRunStart('run-2', 'root-2'));
			reduceEvent(state, makeAgentSpawned('run-2', 'builder', 'root-2'));
			reduceEvent(state, makeToolCall('run-1', 'builder', 'late', 'read-agent'));
			reduceEvent(state, makeToolCall('run-2', 'builder', 'live', 'read-agent'));
			expect(state.agentsById.builder.status).toBe('active');
			expect(state.toolCallsById.late).toBeUndefined();
			expect(state.toolCallsById.live.isLoading).toBe(true);
		});

		it('settles an older run without changing a newer turn in the same group', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(state, makeToolCall('run-1', 'child', 'old', 'read-agent'));
			reduceEvent(state, makeRunStart('run-2', 'root-2'));
			reduceEvent(state, makeToolCall('run-2', 'root-2', 'live', 'read-agent'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'cancelled'));
			expect(toAgentTree(state).status).toBe('active');
			expect(state.agentsById.child.status).toBe('cancelled');
			expect(state.toolCallsById.old.isLoading).toBe(false);
			expect(state.toolCallsById.live.isLoading).toBe(true);
		});

		it('settles stale cancelled snapshots and preserves the guard after a new turn', () => {
			const original = stateWithRun('run-1', 'root');
			reduceEvent(original, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(original, makeToolCall('run-1', 'child', 'old', 'read-agent'));
			const tree = toAgentTree(original);
			tree.status = 'cancelled';
			const state = stateFromAgentTree(tree)!;
			expect(state.agentsById.child.status).toBe('cancelled');
			expect(state.toolCallsById.old.isLoading).toBe(false);
			reduceEvent(state, makeRunStart('run-2', 'root-2'));
			reduceEvent(state, makeToolCall('run-1', 'root', 'late', 'read-agent'));
			expect(state.toolCallsById.late).toBeUndefined();
			expect(state.status).toBe('active');
		});

		it('run-finish(error) clears isLoading on all tool calls', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'some-tool'));

			reduceEvent(state, makeRunFinish('run-1', 'root', 'error'));

			expect(state.toolCallsById['tc-1'].isLoading).toBe(false);
		});

		it('run-finish(completed) does not clear isLoading on tool calls', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'background-tool'));

			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));

			// A completed run may still have background tasks with in-flight tool calls
			expect(state.toolCallsById['tc-1'].isLoading).toBe(true);
		});

		it('follow-up run-start preserves a reasoning-only tree', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeReasoningDelta('run-1', 'root', 'deep thoughts'));
			// Turn produced reasoning only — no text, tools, or children.
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));

			reduceEvent(state, makeRunStart('run-2', 'root'));

			expect(state.agentsById['root'].reasoning).toBe('deep thoughts');
			expect(state.status).toBe('active');
			expect(state.agentsById['root'].status).toBe('active');
		});

		it('follow-up run-start clears the end time of the previous run', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeTextDelta('run-1', 'root', 'Working on it'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));
			const startedAt = state.agentsById['root'].startedAt;
			expect(state.agentsById['root'].completedAt).toBeDefined();

			reduceEvent(state, makeRunStart('run-2', 'root'));

			expect(state.agentsById['root'].startedAt).toBe(startedAt);
			expect(state.agentsById['root'].completedAt).toBeUndefined();
		});

		it('follow-up run-start preserves root-only status/result/error', () => {
			const state = stateWithRun('run-1', 'root');
			const root = state.agentsById['root'];
			root.statusMessage = 'Recalling conversation...';
			root.result = 'done';
			root.error = 'boom';
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));

			reduceEvent(state, makeRunStart('run-2', 'root'));

			expect(state.agentsById['root'].statusMessage).toBe('Recalling conversation...');
			expect(state.agentsById['root'].result).toBe('done');
			expect(state.agentsById['root'].error).toBe('boom');
			expect(state.agentsById['root'].status).toBe('active');
		});

		it("follow-up run under a new agentId routes that run's tool calls and confirmations to the tree", () => {
			// First run establishes the group's root agent and some content.
			const state = stateWithRun('run-1', 'orchestrator-run-1');
			reduceEvent(
				state,
				makeToolCall('run-1', 'orchestrator-run-1', 'tc-build', 'workflow_builder_build_workflow'),
			);
			reduceEvent(state, makeRunFinish('run-1', 'orchestrator-run-1', 'completed'));

			// An auto-continue/resume run is merged into the same group but streams
			// under its own per-run agentId (differs from the original root).
			reduceEvent(state, makeRunStart('run-2', 'orchestrator-run-2'));
			reduceEvent(
				state,
				makeToolCall('run-2', 'orchestrator-run-2', 'tc-setup', 'workflow_builder_workflows'),
			);
			reduceEvent(state, makeConfirmationRequest('run-2', 'orchestrator-run-2', 'tc-setup'));

			// The resume run's tool call must land in the tree (not dropped as an
			// orphan) with its confirmation attached, so the FE can surface the card.
			const setupTc = state.toolCallsById['tc-setup'];
			expect(setupTc).toBeDefined();
			expect(setupTc.isLoading).toBe(true);
			expect(setupTc.confirmation?.requestId).toBe('req-1');

			// It attaches to the group's original root; the tree stays anchored there.
			const root = toAgentTree(state);
			expect(root.agentId).toBe('orchestrator-run-1');
			expect(root.toolCalls.map((tc) => tc.toolCallId)).toContain('tc-setup');
			expectStateMapsNotPolluted(state);
		});

		it('routes a follow-up run to the tree after the state is rebuilt from a snapshot', () => {
			// A two-run group, as a run-sync frame or history hydration delivers it.
			const original = stateWithRun('run-1', 'orchestrator-run-1');
			reduceEvent(original, makeToolCall('run-1', 'orchestrator-run-1', 'tc-first', 'workspace'));
			reduceEvent(original, makeRunStart('run-2', 'orchestrator-run-2'));
			reduceEvent(original, makeToolCall('run-2', 'orchestrator-run-2', 'tc-folder', 'workspace'));
			const state = stateFromAgentTree(deepCopy(toAgentTree(original)))!;

			// The snapshot holds no alias for run-2, and its run-start is not replayed.
			expect(findAgent(state, 'orchestrator-run-2')).toBeUndefined();

			reduceEvent(
				state,
				makeToolResult('run-2', 'orchestrator-run-2', 'tc-folder', { id: 'folder-1' }),
			);
			reduceEvent(state, makeToolCall('run-2', 'orchestrator-run-2', 'tc-move', 'workspace'));
			reduceEvent(state, makeConfirmationRequest('run-2', 'orchestrator-run-2', 'tc-move'));

			const moveTc = state.toolCallsById['tc-move'];
			expect(moveTc?.isLoading).toBe(true);
			expect(moveTc?.confirmation?.requestId).toBe('req-1');
			const root = toAgentTree(state);
			expect(root.agentId).toBe('orchestrator-run-1');
			expect(root.timeline.at(-1)).toEqual(
				expect.objectContaining({ type: 'tool-call', toolCallId: 'tc-move' }),
			);
			expectStateMapsNotPolluted(state);
		});

		it('attaches a sub-agent spawned by a follow-up run after a snapshot rebuild', () => {
			const original = stateWithRun('run-1', 'orchestrator-run-1');
			reduceEvent(original, makeToolCall('run-1', 'orchestrator-run-1', 'tc-first', 'workspace'));
			const state = stateFromAgentTree(deepCopy(toAgentTree(original)))!;

			reduceEvent(
				state,
				makeAgentSpawned('run-2', 'builder-1', 'orchestrator-run-2', 'workflow-builder'),
			);

			expect(toAgentTree(state).children.map((child) => child.agentId)).toEqual(['builder-1']);
		});

		it('does not alias an agent whose id is not the orchestrator id of its run', () => {
			const original = stateWithRun('run-1', 'orchestrator-run-1');
			reduceEvent(original, makeToolCall('run-1', 'orchestrator-run-1', 'tc-first', 'workspace'));
			const state = stateFromAgentTree(deepCopy(toAgentTree(original)))!;

			reduceEvent(state, makeToolCall('run-2', 'orchestrator-run-3', 'tc-stray', 'workspace'));
			reduceEvent(state, makeToolCall('run-2', 'unknown-agent', 'tc-unknown', 'workspace'));

			expect(state.toolCallsById['tc-stray']).toBeUndefined();
			expect(state.toolCallsById['tc-unknown']).toBeUndefined();
		});

		it('does not alias into a fresh state before its run-start', () => {
			const state = createInitialState();

			reduceEvent(state, makeToolCall('run-1', 'orchestrator-run-1', 'tc-early', 'workspace'));
			reduceEvent(state, makeRunStart('run-1', 'orchestrator-run-1'));

			expect(state.rootAgentId).toBe('orchestrator-run-1');
			expect(state.toolCallsById['tc-early']).toBeUndefined();
		});

		it('run-start with unsafe agentId is ignored', () => {
			const state = createInitialState();

			reduceEvent(state, makeRunStart('run-1', '__proto__'));

			expect(state.rootAgentId).toBe('agent-001');
			expect(findAgent(state, '__proto__')).toBeUndefined();
			expectStateMapsNotPolluted(state);
		});
	});

	describe('content streaming', () => {
		it('text-delta appends to agent textContent and timeline', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeTextDelta('run-1', 'root', 'Hello'));
			reduceEvent(state, makeTextDelta('run-1', 'root', ' world'));

			expect(state.agentsById['root'].textContent).toBe('Hello world');
			// Consecutive text should merge into one timeline entry
			expect(state.agentsById['root'].timeline).toHaveLength(1);
			expect(state.agentsById['root'].timeline[0]).toEqual({
				type: 'text',
				content: 'Hello world',
			});
		});

		it('text-delta for sub-agent appends only to sub-agent', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeTextDelta('run-1', 'sub-1', 'sub text'));

			expect(state.agentsById['sub-1'].textContent).toBe('sub text');
			expect(state.agentsById['root'].textContent).toBe('');
		});

		it('text-delta for unknown agent is silently dropped', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeTextDelta('run-1', 'unknown', 'dropped'));

			expect(state.agentsById['root'].textContent).toBe('');
		});

		it('reasoning-delta appends to agent reasoning and timeline', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeReasoningDelta('run-1', 'root', 'thinking'));
			reduceEvent(state, makeReasoningDelta('run-1', 'root', ' hard'));

			expect(state.agentsById['root'].reasoning).toBe('thinking hard');
			// Consecutive reasoning should merge into one timeline entry
			expect(state.agentsById['root'].timeline).toEqual([
				{ type: 'reasoning', content: 'thinking hard' },
			]);
		});

		it('reasoning deltas with different responseIds create separate timeline entries', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeReasoningDelta('run-1', 'root', 'step one', 'run-1:step:1'));
			reduceEvent(state, makeReasoningDelta('run-1', 'root', 'step two', 'run-1:step:2'));

			expect(state.agentsById['root'].reasoning).toBe('step onestep two');
			expect(state.agentsById['root'].timeline).toEqual([
				{ type: 'reasoning', content: 'step one', responseId: 'run-1:step:1' },
				{ type: 'reasoning', content: 'step two', responseId: 'run-1:step:2' },
			]);
		});

		it('reasoning-delta for sub-agent appends only to sub-agent', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeReasoningDelta('run-1', 'sub-1', 'sub thinking'));

			expect(state.agentsById['sub-1'].reasoning).toBe('sub thinking');
			expect(state.agentsById['root'].reasoning).toBe('');
		});
	});

	describe('tool execution', () => {
		it('tool-call adds to toolCallsById and timeline', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'workflow_builder_task_control'));

			const tc = state.toolCallsById['tc-1'];
			expect(tc).toBeDefined();
			expect(tc.toolCallId).toBe('tc-1');
			expect(tc.toolName).toBe('workflow_builder_task_control');
			expect(tc.isLoading).toBe(true);
			expect(tc.renderHint).toBe('tasks');

			expect(state.agentsById['root'].toolCalls.map((t) => t.toolCallId)).toContain('tc-1');
			expect(state.agentsById['root'].timeline).toContainEqual({
				type: 'tool-call',
				toolCallId: 'tc-1',
			});
		});

		it('stores the current name and render hint for a legacy builder tool name', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-legacy', 'build-workflow'));

			const tc = state.toolCallsById['tc-legacy'];
			expect(tc.toolName).toBe('workflow_builder_build_workflow');
			expect(tc.renderHint).toBe('builder');
		});

		it('shows the tool that a tool catalog call_tool call runs', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, {
				type: 'tool-input-start',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: 'tc-catalog', toolName: 'call_tool' },
			});
			reduceEvent(state, {
				type: 'tool-call',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					toolCallId: 'tc-catalog',
					toolName: 'call_tool',
					args: { tool: 'build-workflow', arguments: { name: 'Tickets' } },
				},
			});

			const tc = state.toolCallsById['tc-catalog'];
			expect(tc.toolName).toBe('workflow_builder_build_workflow');
			expect(tc.args).toEqual({ name: 'Tickets' });
			expect(tc.renderHint).toBe('builder');
		});

		it('applies rich render hints to background agent tools', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(
				state,
				makeToolCall('run-1', 'root', 'tc-builder', 'workflow_builder_build_workflow'),
			);
			reduceEvent(
				state,
				makeToolCall('run-1', 'root', 'tc-legacy-builder', 'build-workflow-with-agent'),
			);
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-research', 'research-with-agent'));
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-skill', 'load_skill'));

			expect(state.toolCallsById['tc-builder'].renderHint).toBe('builder');
			expect(state.toolCallsById['tc-legacy-builder'].renderHint).toBe('builder');
			expect(state.toolCallsById['tc-research'].renderHint).toBe('researcher');
			expect(state.toolCallsById['tc-skill'].renderHint).toBe('skill');
		});

		it('keeps the eval-setup render hint when replaying a historical tool call', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-eval-setup', 'eval-setup-with-agent'));

			expect(state.toolCallsById['tc-eval-setup'].renderHint).toBe('eval-setup');
		});

		it('tool-input-start announces a pending tool call before its args stream', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, {
				type: 'tool-input-start',
				runId: 'run-1',
				agentId: 'root',
				responseId: 'resp-1',
				payload: { toolCallId: 'tc-1', toolName: 'workflow_builder_build_workflow' },
			});

			const tc = state.toolCallsById['tc-1'];
			expect(tc).toBeDefined();
			expect(tc.args).toEqual({});
			expect(tc.isLoading).toBe(true);
			expect(tc.renderHint).toBe('builder');
			expect(state.agentsById['root'].timeline).toContainEqual({
				type: 'tool-call',
				toolCallId: 'tc-1',
				responseId: 'resp-1',
			});
		});

		it('tool-call fills args on an announced call without duplicating it', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, {
				type: 'tool-input-start',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: 'tc-1', toolName: 'workflow_builder_build_workflow' },
			});
			reduceEvent(state, {
				type: 'tool-call',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_build_workflow',
					args: { filePath: 'a.ts' },
				},
			});

			expect(state.toolCallsById['tc-1'].args).toEqual({ filePath: 'a.ts' });
			expect(state.agentsById['root'].toolCalls).toHaveLength(1);
			expect(state.agentsById['root'].timeline.filter((e) => e.type === 'tool-call')).toHaveLength(
				1,
			);
		});

		it('duplicate tool-input-start events are idempotent', () => {
			const state = stateWithRun('run-1', 'root');
			const event = {
				type: 'tool-input-start',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: 'tc-1', toolName: 'some-tool' },
			} as const;
			reduceEvent(state, event);
			reduceEvent(state, event);

			expect(state.agentsById['root'].toolCalls).toHaveLength(1);
			expect(state.agentsById['root'].timeline.filter((e) => e.type === 'tool-call')).toHaveLength(
				1,
			);
		});

		it('uses the event publish timestamp for tool timing when present', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, {
				type: 'tool-call',
				runId: 'run-1',
				agentId: 'root',
				ts: Date.parse('2026-01-01T00:00:00Z'),
				payload: { toolCallId: 'tc-1', toolName: 'some-tool', args: {} },
			});
			reduceEvent(state, {
				type: 'tool-result',
				runId: 'run-1',
				agentId: 'root',
				ts: Date.parse('2026-01-01T00:01:30Z'),
				payload: { toolCallId: 'tc-1', result: {} },
			});

			// Replayed events must reconstruct the original timing, not "now".
			const tc = state.toolCallsById['tc-1'];
			expect(tc.startedAt).toBe('2026-01-01T00:00:00.000Z');
			expect(tc.completedAt).toBe('2026-01-01T00:01:30.000Z');
		});

		it('tool-result resolves tool call', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'some-tool'));
			reduceEvent(state, makeToolResult('run-1', 'root', 'tc-1', { ok: true }));

			const tc = state.toolCallsById['tc-1'];
			expect(tc.isLoading).toBe(false);
			expect(tc.result).toEqual({ ok: true });
		});

		it('tool-error sets error on tool call', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'some-tool'));
			reduceEvent(state, makeToolError('run-1', 'root', 'tc-1', 'something broke'));

			const tc = state.toolCallsById['tc-1'];
			expect(tc.isLoading).toBe(false);
			expect(tc.error).toBe('something broke');
		});

		it('tool-result for unknown toolCallId is silently ignored', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolResult('run-1', 'root', 'unknown-tc', 'result'));

			expect(state.toolCallsById['unknown-tc']).toBeUndefined();
		});

		it('unsafe toolCallId events are ignored', () => {
			const state = stateWithRun('run-1', 'root');

			reduceEvent(state, makeToolCall('run-1', 'root', '__proto__', 'some-tool'));
			reduceEvent(state, makeToolResult('run-1', 'root', '__proto__', { ok: true }));
			reduceEvent(state, makeToolError('run-1', 'root', '__proto__', 'something broke'));
			reduceEvent(state, makeConfirmationRequest('run-1', 'root', '__proto__'));

			expect(toAgentTree(state).toolCalls).toHaveLength(0);
			expectStateMapsNotPolluted(state);
		});
	});

	describe('agent lifecycle', () => {
		it('agent-spawned creates child and adds to parent timeline', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));

			expect(state.agentsById['sub-1']).toBeDefined();
			expect(state.agentsById['sub-1'].role).toBe('sub-agent');
			expect(state.agentsById['sub-1'].status).toBe('active');
			expect(state.parentByAgentId['sub-1']).toBe('root');
			expect(state.agentsById['root'].children.map((c) => c.agentId)).toContain('sub-1');
			expect(state.agentsById['root'].timeline).toContainEqual({
				type: 'child',
				agentId: 'sub-1',
			});
		});

		it('hydrates the kind from a historical eval-setup agent event', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, {
				type: 'agent-spawned',
				runId: 'run-1',
				agentId: 'legacy-eval',
				payload: {
					parentId: 'root',
					role: 'evaluation setup',
					tools: ['workflow_builder_workflows'],
					kind: 'eval-setup',
				},
			});

			expect(state.agentsById['legacy-eval'].kind).toBe('eval-setup');
		});

		it('hydrates activity and title from an agent-spawned event', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], undefined, {
					activity: 'exploring',
					title: 'Exploring agent',
				}),
			);

			expect(state.agentsById['sub-1']).toMatchObject({
				activity: 'exploring',
				title: 'Exploring agent',
			});
		});

		it('updates repeated display metadata and preserves omitted values', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], undefined, {
					activity: 'exploring',
					title: 'Exploring agent',
				}),
			);
			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], undefined, {
					activity: 'editing',
					title: 'Editing agent',
				}),
			);
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));

			expect(state.agentsById['sub-1']).toMatchObject({
				activity: 'editing',
				title: 'Editing agent',
			});
		});

		it('agent-spawned with unknown parent is silently dropped', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'orphan', 'unknown-parent'));

			expect(state.agentsById['orphan']).toBeUndefined();
		});

		it('agent-completed sets status and result', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', 'done'));

			expect(state.agentsById['sub-1'].status).toBe('completed');
			expect(state.agentsById['sub-1'].result).toBe('done');
			expect(state.agentsById['sub-1'].error).toBeUndefined();
		});

		it('agent-completed stores the Agent change outcome', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, {
				type: 'agent-completed',
				runId: 'run-1',
				agentId: 'sub-1',
				payload: {
					role: 'agent-builder',
					result: 'No changes needed.',
					agentChange: 'none',
				},
			});

			expect(state.agentsById['sub-1'].agentChange).toBe('none');
		});

		it('agent-result-delivered marks a completed agent whose result reached the orchestrator', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', 'done'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));
			reduceEvent(state, {
				type: 'agent-result-delivered',
				runId: 'run-1',
				agentId: 'sub-1',
				payload: {},
			});

			expect(state.agentsById['sub-1'].resultDelivered).toBe(true);
			expect(state.agentsById['sub-1'].status).toBe('completed');
			expect(toAgentTree(state).children[0].resultDelivered).toBe(true);
		});

		it.each(['error', 'cancelled'] as const)(
			'agent-result-delivered marks a completed agent after the run finished with %s',
			(runStatus) => {
				const state = stateWithRun('run-1', 'root');
				reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
				reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', 'done'));
				reduceEvent(state, makeRunFinish('run-1', 'root', runStatus));
				reduceEvent(state, {
					type: 'agent-result-delivered',
					runId: 'run-1',
					agentId: 'sub-1',
					payload: {},
				});

				expect(state.agentsById['sub-1'].resultDelivered).toBe(true);
				expect(state.agentsById['sub-1'].status).toBe('completed');
			},
		);

		it('cloud-browser-window-changed counts the window changes of the agent', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			const windowChanged: InstanceAiEvent = {
				type: 'cloud-browser-window-changed',
				runId: 'run-1',
				agentId: 'sub-1',
				payload: {},
			};

			reduceEvent(state, windowChanged);
			expect(state.agentsById['sub-1'].cloudBrowserWindowChanges).toBe(1);

			reduceEvent(state, windowChanged);
			expect(state.agentsById['sub-1'].cloudBrowserWindowChanges).toBe(2);
			expect(toAgentTree(state).children[0].cloudBrowserWindowChanges).toBe(2);
		});

		it('cloud-browser-window-changed for an unknown agent changes nothing', () => {
			const state = stateWithRun('run-1', 'root');

			reduceEvent(state, {
				type: 'cloud-browser-window-changed',
				runId: 'run-1',
				agentId: 'missing',
				payload: {},
			});

			expect(findAgent(state, 'missing')).toBeUndefined();
		});

		it('agent-completed with error sets error status', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', '', 'failed'));

			expect(state.agentsById['sub-1'].status).toBe('error');
			expect(state.agentsById['sub-1'].error).toBe('failed');
		});

		it('agent-completed with status cancelled yields cancelled without error', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, {
				type: 'agent-completed',
				runId: 'run-1',
				agentId: 'sub-1',
				payload: { role: 'sub-agent', result: '', status: 'cancelled' },
			});

			expect(state.agentsById['sub-1'].status).toBe('cancelled');
			expect(state.agentsById['sub-1'].error).toBeUndefined();
		});

		it('agent-completed without status still derives error from legacy error field', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', '', 'Cancelled by user'));

			expect(state.agentsById['sub-1'].status).toBe('error');
			expect(state.agentsById['sub-1'].error).toBe('Cancelled by user');
		});

		it('agent-completed clears isLoading on agent tool calls', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'some-tool'));
			reduceEvent(state, makeConfirmationRequest('run-1', 'sub-1', 'tc-1'));

			expect(state.toolCallsById['tc-1'].isLoading).toBe(true);

			reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', '', 'Cancelled by user'));

			expect(state.toolCallsById['tc-1'].isLoading).toBe(false);
		});

		it('agent-completed does not clear tool calls of other agents', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-2', 'root'));
			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'tool-a'));
			reduceEvent(state, makeToolCall('run-1', 'sub-2', 'tc-2', 'tool-b'));

			reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', '', 'Cancelled by user'));

			expect(state.toolCallsById['tc-1'].isLoading).toBe(false);
			expect(state.toolCallsById['tc-2'].isLoading).toBe(true);
		});

		it('agent-spawned with unsafe ids is ignored', () => {
			const state = stateWithRun('run-1', 'root');

			reduceEvent(state, makeAgentSpawned('run-1', '__proto__', 'root'));
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', '__proto__'));

			expect(findAgent(state, '__proto__')).toBeUndefined();
			expect(findAgent(state, 'sub-1')).toBeUndefined();
			expect(toAgentTree(state).children).toHaveLength(0);
			expectStateMapsNotPolluted(state);
		});
	});

	describe('confirmation', () => {
		it('confirmation-request sets confirmation on tool call', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'dangerous-tool'));
			reduceEvent(state, makeConfirmationRequest('run-1', 'root', 'tc-1'));

			const tc = state.toolCallsById['tc-1'];
			expect(tc.confirmation).toEqual({
				requestId: 'req-1',
				severity: 'warning',
				message: 'Are you sure?',
				targetApproval: {
					toolName: 'delete_record',
					displayName: 'Delete record',
					args: { id: 'record-1' },
				},
			});
		});

		it('confirmation-request passes through webSearch metadata when present', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'research'));
			reduceEvent(state, {
				type: 'confirmation-request',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					requestId: 'req-ws',
					toolCallId: 'tc-1',
					toolName: 'research',
					args: { action: 'web-search', query: 'sanuli' },
					severity: 'info',
					message: 'n8n AI wants to search the web for: sanuli',
					webSearch: { query: 'sanuli' },
				},
			});

			const tc = state.toolCallsById['tc-1'];
			expect(tc.confirmation).toEqual({
				requestId: 'req-ws',
				severity: 'info',
				message: 'n8n AI wants to search the web for: sanuli',
				webSearch: { query: 'sanuli' },
			});
		});

		it('confirmation-request passes through credential destination metadata when present', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'workflow_builder_workflows'));
			reduceEvent(state, {
				type: 'confirmation-request',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					requestId: 'req-destination',
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_workflows',
					args: { action: 'setup' },
					severity: 'warning',
					message: 'Review where this credential will be used',
					credentialDestination: {
						origin: 'https://api.example.com',
						nodeNames: ['Fetch data'],
					},
				},
			});

			const tc = state.toolCallsById['tc-1'];
			expect(tc.confirmation).toEqual({
				requestId: 'req-destination',
				severity: 'warning',
				message: 'Review where this credential will be used',
				credentialDestination: {
					origin: 'https://api.example.com',
					nodeNames: ['Fetch data'],
				},
			});
		});

		it('confirmation-request passes through projectId when present', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'setup-credentials'));
			reduceEvent(state, {
				type: 'confirmation-request',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					requestId: 'req-2',
					toolCallId: 'tc-1',
					toolName: 'setup-credentials',
					args: {},
					severity: 'info',
					message: 'Select credentials',
					projectId: 'proj-456',
				},
			});

			const tc = state.toolCallsById['tc-1'];
			expect(tc.confirmation).toEqual({
				requestId: 'req-2',
				severity: 'info',
				message: 'Select credentials',
				projectId: 'proj-456',
			});
		});

		it('confirmation-request preserves explicit credential selection on replay', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'setup-credentials'));
			reduceEvent(state, {
				type: 'confirmation-request',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					requestId: 'req-2',
					toolCallId: 'tc-1',
					toolName: 'setup-credentials',
					args: {},
					severity: 'info',
					message: 'Select credentials',
					requireUserSelection: true,
				},
			});

			const tc = state.toolCallsById['tc-1'];
			expect(tc.confirmation).toEqual({
				requestId: 'req-2',
				severity: 'info',
				message: 'Select credentials',
				requireUserSelection: true,
			});
		});
	});

	describe('tasks-update', () => {
		it('sets tasks on agent', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeTasksUpdate('run-1', 'root'));

			expect(state.agentsById['root'].tasks).toBeDefined();
			expect(state.agentsById['root'].tasks!.tasks).toHaveLength(1);
		});
	});

	describe('setup-items', () => {
		it('folds the latest snapshot per workflowId onto the root node', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeSetupItems('run-1', 'root', 'wf-1', 'slackApi'));
			reduceEvent(state, makeSetupItems('run-1', 'root', 'wf-1', 'notionApi'));
			reduceEvent(state, makeSetupItems('run-1', 'root', 'wf-2', 'gmailOAuth2'));
			reduceEvent(state, makeSetupItems('run-1', 'root', 'wf-1', 'notionApi'));
			expect(state.agentsById['root'].latestSetupAnnouncement).toMatchObject({
				workflowId: 'wf-1',
				agentId: 'root',
			});

			const byWorkflowId = state.agentsById['root'].setupItemsByWorkflowId!;
			expect(byWorkflowId['wf-1']).toHaveLength(1);
			expect(byWorkflowId['wf-1'][0]).toMatchObject({ credentialType: 'notionApi' });
			expect(byWorkflowId['wf-2'][0]).toMatchObject({ credentialType: 'gmailOAuth2' });
		});

		it('folds onto the root node even when a sub-agent emits', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeSetupItems('run-1', 'sub-1', 'wf-1', 'slackApi'));

			expect(state.agentsById['root'].setupItemsByWorkflowId?.['wf-1']).toHaveLength(1);
			expect(state.agentsById['sub-1'].setupItemsByWorkflowId).toBeUndefined();
			expect(state.agentsById['root'].latestSetupAnnouncement?.agentId).toBe('sub-1');
		});

		it('preserves the emitting agent identity across an aliased follow-up run', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeSetupItems('run-1', 'root', 'wf-1', 'slackApi'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));
			reduceEvent(state, makeRunStart('run-2', 'follow-up-root'));
			reduceEvent(
				state,
				makeToolCall('run-2', 'follow-up-root', 'build-2', 'workflow_builder_build_workflow'),
			);
			reduceEvent(state, makeSetupItems('run-2', 'follow-up-root', 'wf-2', 'notionApi'));

			const root = toAgentTree(state);
			expect(root.latestSetupAnnouncement).toMatchObject({
				workflowId: 'wf-2',
				agentId: root.agentId,
			});
			expect(root.toolCalls).toContainEqual(
				expect.objectContaining({ toolCallId: 'build-2', isLoading: true }),
			);
		});

		it('survives a tree snapshot round trip (history restore)', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeSetupItems('run-1', 'root', 'wf-1', 'slackApi'));

			// Serialize in between: toAgentTree returns the live root and adoption
			// is by reference, so without it this would compare a node to itself.
			const snapshot = deepCopy(toAgentTree(state));
			const restored = stateFromAgentTree(snapshot);

			expect(restored?.agentsById['root'].setupItemsByWorkflowId?.['wf-1'][0]).toMatchObject({
				credentialType: 'slackApi',
			});
			expect(restored?.agentsById['root'].latestSetupAnnouncement).toEqual(
				state.agentsById['root'].latestSetupAnnouncement,
			);
		});

		it('is preserved across a follow-up run-start when it is the only content', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeSetupItems('run-1', 'root', 'wf-1', 'slackApi'));

			reduceEvent(state, makeRunStart('run-2', 'root'));

			expect(state.agentsById['root'].setupItemsByWorkflowId?.['wf-1']).toHaveLength(1);
		});

		it('ignores an unsafe workflowId key', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeSetupItems('run-1', 'root', '__proto__', 'slackApi'));

			expect(state.agentsById['root'].setupItemsByWorkflowId).toBeUndefined();
			expectStateMapsNotPolluted(state);
		});
	});

	describe('auto-approval', () => {
		it('folds the auto-approval onto its tool call', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'publish_workflow'));

			reduceEvent(state, {
				type: 'auto-approval',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					toolCallId: 'tc-1',
					message: 'Publish "Lead router"',
					reason: 'The user asked to publish it.',
					decidedBy: 'judge',
				},
			});

			expect(state.toolCallsById['tc-1'].autoApproval).toEqual({
				message: 'Publish "Lead router"',
				reason: 'The user asked to publish it.',
				decidedBy: 'judge',
			});
		});

		it('ignores an auto-approval for an unknown or unsafe tool call', () => {
			const state = stateWithRun('run-1', 'root');

			for (const toolCallId of ['missing', '__proto__']) {
				reduceEvent(state, {
					type: 'auto-approval',
					runId: 'run-1',
					agentId: 'root',
					payload: { toolCallId, message: 'Publish', reason: 'Asked for.', decidedBy: 'rule' },
				});
			}

			expect(Object.keys(state.toolCallsById)).toEqual([]);
			expect('autoApproval' in Object.prototype).toBe(false);
			expectStateMapsNotPolluted(state);
		});
	});

	describe('preference-card', () => {
		function savedPreferenceState(): AgentRunState {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'save_user_preference'));
			reduceEvent(
				state,
				makeToolResult('run-1', 'root', 'tc-1', {
					ok: true,
					preference: { id: 'pref-1', content: 'Keep replies short.', scope: 'user' },
				}),
			);
			return state;
		}

		it('folds an edit and an undo onto the tool call that saved the preference', () => {
			const state = savedPreferenceState();

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					toolCallId: 'tc-1',
					preferenceId: 'pref-1',
					state: 'edited',
					content: 'Keep replies brief.',
				},
			});
			expect(state.toolCallsById['tc-1'].preferenceCard).toEqual({
				state: 'edited',
				content: 'Keep replies brief.',
			});

			// The undo fact carries no content, so the edited text must survive it. Without
			// that, the resolver falls back to the tool result and strikes out the text the
			// user replaced rather than the one they removed.
			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: 'tc-1', preferenceId: 'pref-1', state: 'undone' },
			});
			expect(state.toolCallsById['tc-1'].preferenceCard).toEqual({
				state: 'undone',
				content: 'Keep replies brief.',
			});
		});

		it('leaves the content unset on an undo with no edit before it', () => {
			const state = savedPreferenceState();

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: 'tc-1', preferenceId: 'pref-1', state: 'undone' },
			});

			// Nothing replaced the saved text, so the resolver reads the tool result.
			expect(state.toolCallsById['tc-1'].preferenceCard).toEqual({
				state: 'undone',
				content: undefined,
			});
		});

		it('keeps the scope and project an edit fact names, through a later undo', () => {
			// Review focus 3: a move to the instance must survive a reload and a later undo.
			const state = savedPreferenceState();

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					toolCallId: 'tc-1',
					preferenceId: 'pref-1',
					state: 'edited',
					content: 'Keep replies short.',
					scope: 'instance',
					projectId: null,
				},
			});
			expect(state.toolCallsById['tc-1'].preferenceCard).toEqual({
				state: 'edited',
				content: 'Keep replies short.',
				scope: 'instance',
				projectId: null,
			});

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: 'tc-1', preferenceId: 'pref-1', state: 'undone' },
			});
			expect(state.toolCallsById['tc-1'].preferenceCard).toEqual({
				state: 'undone',
				content: 'Keep replies short.',
				scope: 'instance',
				projectId: null,
			});
		});

		it('names a project on a move into one', () => {
			const state = savedPreferenceState();

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					toolCallId: 'tc-1',
					preferenceId: 'pref-1',
					state: 'edited',
					content: 'Keep replies short.',
					scope: 'project',
					projectId: 'p-1',
				},
			});

			expect(state.toolCallsById['tc-1'].preferenceCard).toEqual({
				state: 'edited',
				content: 'Keep replies short.',
				scope: 'project',
				projectId: 'p-1',
			});
		});

		it('clears the project when a later edit moves the row out of it', () => {
			// The `??` the other fields use is wrong here: `null` must beat the last project.
			const state = savedPreferenceState();

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					toolCallId: 'tc-1',
					preferenceId: 'pref-1',
					state: 'edited',
					content: 'Keep replies short.',
					scope: 'project',
					projectId: 'p-1',
				},
			});

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					toolCallId: 'tc-1',
					preferenceId: 'pref-1',
					state: 'edited',
					content: 'Keep replies short.',
					scope: 'user',
					projectId: null,
				},
			});

			expect(state.toolCallsById['tc-1'].preferenceCard).toEqual({
				state: 'edited',
				content: 'Keep replies short.',
				scope: 'user',
				projectId: null,
			});
		});

		it('ignores a card fact for an unknown tool call', () => {
			const state = stateWithRun('run-1', 'root');

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: 'nope', preferenceId: 'pref-1', state: 'undone' },
			});

			expect(Object.keys(state.toolCallsById)).toHaveLength(0);
		});

		it('ignores an unsafe toolCallId key', () => {
			const state = stateWithRun('run-1', 'root');

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: '__proto__', preferenceId: 'pref-1', state: 'undone' },
			});

			expectStateMapsNotPolluted(state);
		});

		it('ignores a toolCallId that names an inherited property', () => {
			const state = savedPreferenceState();

			reduceEvent(state, {
				type: 'preference-card',
				runId: 'run-1',
				agentId: 'root',
				payload: { toolCallId: 'toString', preferenceId: 'pref-1', state: 'undone' },
			});

			expect(Object.hasOwn(state.toolCallsById, 'toString')).toBe(false);
			expect('preferenceCard' in Object.prototype.toString).toBe(false);
			expect(state.toolCallsById['tc-1'].preferenceCard).toBeUndefined();
		});
	});

	describe('error routing', () => {
		it('routes error to specific agent', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeError('run-1', 'sub-1', 'sub failed'));

			expect(state.agentsById['sub-1'].textContent).toContain('sub failed');
		});

		it('falls back to root when agentId is unknown', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeError('run-1', 'unknown', 'root fallback'));

			expect(state.agentsById['root'].textContent).toContain('root fallback');
		});

		it('does not append raw error text for a structured (coded) error', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, {
				type: 'error',
				runId: 'run-1',
				agentId: 'root',
				payload: { content: 'Have reached end of quota', code: 'quota_exhausted' },
			});

			expect(state.agentsById['root'].textContent).toBe('');
			expect(state.agentsById['root'].timeline).toHaveLength(0);
		});

		it('keeps the text and details of a coded error on the agent, so a tree rebuilt from events can show it', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, {
				type: 'error',
				runId: 'run-1',
				agentId: 'root',
				payload: {
					content: 'The response was interrupted.',
					code: 'response_interrupted',
					provider: 'Anthropic',
					technicalDetails: 'HTTP 200: Failed to process successful response: terminated',
				},
			});
			reduceEvent(state, makeRunFinish('run-1', 'root', 'error'));

			const tree = toAgentTree(state);
			expect(tree.status).toBe('error');
			expect(tree.error).toBe('The response was interrupted.');
			expect(tree.errorDetails).toEqual({
				code: 'response_interrupted',
				provider: 'Anthropic',
				technicalDetails: 'HTTP 200: Failed to process successful response: terminated',
			});
		});

		it('still appends raw error text for an unrecognized error code', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, {
				type: 'error',
				runId: 'run-1',
				agentId: 'root',
				// An unknown code (older/newer service) has no dedicated UI state,
				// so the transcript must still show the raw error.
				payload: { content: 'boom', code: 'not_a_real_code' },
			});

			expect(state.agentsById['root'].textContent).toContain('boom');
		});
	});

	describe('deep nesting', () => {
		it('supports agents spawning sub-sub-agents', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(state, makeAgentSpawned('run-1', 'grandchild', 'child'));
			reduceEvent(state, makeTextDelta('run-1', 'grandchild', 'deep text'));
			reduceEvent(state, makeAgentCompleted('run-1', 'grandchild', 'deep done'));

			expect(state.agentsById['grandchild'].textContent).toBe('deep text');
			expect(state.agentsById['grandchild'].status).toBe('completed');
			expect(state.parentByAgentId['grandchild']).toBe('child');
			expect(state.agentsById['child'].children.map((c) => c.agentId)).toContain('grandchild');
		});
	});

	describe('text between tool calls', () => {
		it('preserves text entries interleaved with tool calls in timeline', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeTextDelta('run-1', 'sub-1', 'before tool'));
			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'search'));
			reduceEvent(state, makeToolResult('run-1', 'sub-1', 'tc-1', 'found'));
			reduceEvent(state, makeTextDelta('run-1', 'sub-1', 'after tool'));

			const timeline = state.agentsById['sub-1'].timeline;
			expect(timeline).toHaveLength(3);
			expect(timeline[0]).toEqual({ type: 'text', content: 'before tool' });
			expect(timeline[1]).toEqual({ type: 'tool-call', toolCallId: 'tc-1' });
			expect(timeline[2]).toEqual({ type: 'text', content: 'after tool' });
		});

		it('preserves reasoning entries interleaved with tool calls in timeline', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeReasoningDelta('run-1', 'root', 'plan the search'));
			reduceEvent(state, makeToolCall('run-1', 'root', 'tc-1', 'search'));
			reduceEvent(state, makeToolResult('run-1', 'root', 'tc-1', 'found'));
			reduceEvent(state, makeReasoningDelta('run-1', 'root', 'evaluate the result'));
			reduceEvent(state, makeTextDelta('run-1', 'root', 'the answer'));

			const timeline = state.agentsById['root'].timeline;
			expect(timeline).toHaveLength(4);
			expect(timeline[0]).toEqual({ type: 'reasoning', content: 'plan the search' });
			expect(timeline[1]).toEqual({ type: 'tool-call', toolCallId: 'tc-1' });
			expect(timeline[2]).toEqual({ type: 'reasoning', content: 'evaluate the result' });
			expect(timeline[3]).toEqual({ type: 'text', content: 'the answer' });
			expect(state.agentsById['root'].reasoning).toBe('plan the searchevaluate the result');
		});
	});

	describe('toAgentTree', () => {
		it('reconstructs correct nested tree from flat state', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeTextDelta('run-1', 'root', 'hello'));
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root', 'builder', ['build']));
			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'workflow_builder_build_workflow'));
			reduceEvent(state, makeToolResult('run-1', 'sub-1', 'tc-1', 'ok'));
			reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', 'built'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));

			const tree = toAgentTree(state);

			expect(tree.agentId).toBe('root');
			expect(tree.role).toBe('orchestrator');
			expect(tree.status).toBe('completed');
			expect(tree.textContent).toBe('hello');
			expect(tree.children).toHaveLength(1);

			const child = tree.children[0];
			expect(child.agentId).toBe('sub-1');
			expect(child.role).toBe('builder');
			expect(child.tools).toEqual(['build']);
			expect(child.status).toBe('completed');
			expect(child.result).toBe('built');
			expect(child.toolCalls).toHaveLength(1);
			expect(child.toolCalls[0].toolCallId).toBe('tc-1');
			expect(child.toolCalls[0].isLoading).toBe(false);
		});

		it('reconstructs deeply nested tree', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'child', 'root'));
			reduceEvent(state, makeAgentSpawned('run-1', 'grandchild', 'child'));

			const tree = toAgentTree(state);
			expect(tree.children).toHaveLength(1);
			expect(tree.children[0].agentId).toBe('child');
			expect(tree.children[0].children).toHaveLength(1);
			expect(tree.children[0].children[0].agentId).toBe('grandchild');
		});

		it('includes timeline entries on child nodes', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeTextDelta('run-1', 'sub-1', 'text'));
			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'tool'));

			const tree = toAgentTree(state);
			const child = tree.children[0];
			expect(child.timeline).toHaveLength(2);
			expect(child.timeline[0]).toEqual({ type: 'text', content: 'text' });
			expect(child.timeline[1]).toEqual({ type: 'tool-call', toolCallId: 'tc-1' });
		});

		it('returns valid tree for empty state', () => {
			const state = createInitialState();
			const tree = toAgentTree(state);

			expect(tree.agentId).toBe('agent-001');
			expect(tree.children).toEqual([]);
			expect(tree.toolCalls).toEqual([]);
			expect(tree.timeline).toEqual([]);
		});
	});

	describe('multi-run group replay', () => {
		it('second run-start preserves agents from first run', () => {
			const state = createInitialState('root');
			// Run A: spawn a builder
			reduceEvent(state, makeRunStart('run-A', 'root'));
			reduceEvent(state, makeAgentSpawned('run-A', 'builder-1', 'root'));
			reduceEvent(state, makeToolCall('run-A', 'builder-1', 'tc-1', 'search'));
			reduceEvent(state, makeRunFinish('run-A', 'root', 'completed'));

			// Run B (follow-up): should NOT wipe builder-1
			reduceEvent(state, makeRunStart('run-B', 'root'));
			reduceEvent(state, makeTextDelta('run-B', 'root', 'follow-up text'));

			// builder-1 from run A should still exist
			expect(findAgent(state, 'builder-1')).toBeDefined();
			expect(state.toolCallsById['tc-1']).toBeDefined();
			expect(state.agentsById['root'].children.map((c) => c.agentId)).toContain('builder-1');

			const tree = toAgentTree(state);
			expect(tree.children).toHaveLength(1);
			expect(tree.children[0].agentId).toBe('builder-1');
			expect(tree.textContent).toContain('follow-up text');
		});

		it('three-run chain preserves all agents', () => {
			const state = createInitialState('root');
			reduceEvent(state, makeRunStart('run-A', 'root'));
			reduceEvent(state, makeAgentSpawned('run-A', 'bg-A', 'root'));
			reduceEvent(state, makeRunFinish('run-A', 'root', 'completed'));

			reduceEvent(state, makeRunStart('run-B', 'root'));
			reduceEvent(state, makeAgentSpawned('run-B', 'bg-B', 'root'));
			reduceEvent(state, makeRunFinish('run-B', 'root', 'completed'));

			reduceEvent(state, makeRunStart('run-C', 'root'));
			reduceEvent(state, makeAgentCompleted('run-C', 'bg-A', 'done-A'));

			expect(findAgent(state, 'bg-A')?.result).toBe('done-A');
			expect(findAgent(state, 'bg-B')).toBeDefined();

			const tree = toAgentTree(state);
			expect(tree.children).toHaveLength(2);
		});

		it('first run-start still initializes from scratch', () => {
			const state = createInitialState();
			reduceEvent(state, makeRunStart('run-1', 'custom-root'));

			expect(state.rootAgentId).toBe('custom-root');
			expect(Object.keys(state.agentsById)).toEqual(['custom-root']);
		});
	});

	describe('multiple concurrent builders', () => {
		it('tracks distinct agents with different metadata', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'builder-1', 'root', 'workflow-builder', ['build']),
			);
			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'builder-2', 'root', 'workflow-builder', ['build']),
			);

			expect(state.agentsById['root'].children.map((c) => c.agentId)).toEqual([
				'builder-1',
				'builder-2',
			]);
			expect(findAgent(state, 'builder-1')).toBeDefined();
			expect(findAgent(state, 'builder-2')).toBeDefined();

			// Each gets independent tool calls
			reduceEvent(state, makeToolCall('run-1', 'builder-1', 'tc-1', 'search-nodes'));
			reduceEvent(state, makeToolCall('run-1', 'builder-2', 'tc-2', 'search-nodes'));

			expect(state.agentsById['builder-1'].toolCalls.map((t) => t.toolCallId)).toEqual(['tc-1']);
			expect(state.agentsById['builder-2'].toolCalls.map((t) => t.toolCallId)).toEqual(['tc-2']);

			const tree = toAgentTree(state);
			expect(tree.children).toHaveLength(2);
			expect(tree.children[0].toolCalls).toHaveLength(1);
			expect(tree.children[1].toolCalls).toHaveLength(1);
		});
	});

	describe('live tree view', () => {
		it('toAgentTree returns the state root node itself (stable identity)', () => {
			const state = stateWithRun('run-1', 'root');
			const tree = toAgentTree(state);

			expect(tree).toBe(state.agentsById['root']);
			expect(toAgentTree(state)).toBe(tree);
		});

		it('mutations after toAgentTree are visible through the returned tree', () => {
			const state = stateWithRun('run-1', 'root');
			const tree = toAgentTree(state);

			reduceEvent(state, makeTextDelta('run-1', 'root', 'streamed'));
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'search'));

			expect(tree.textContent).toBe('streamed');
			expect(tree.children).toHaveLength(1);
			expect(tree.children[0]).toBe(state.agentsById['sub-1']);
			expect(tree.children[0].toolCalls[0]).toBe(state.toolCallsById['tc-1']);
		});

		it('duplicate agent-spawned for an existing agent is ignored', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeTextDelta('run-1', 'sub-1', 'kept'));

			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));

			expect(state.agentsById['root'].children).toHaveLength(1);
			expect(state.agentsById['sub-1'].textContent).toBe('kept');
		});

		it('republished agent-spawned for the same target upserts targetResource without a second node', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], {
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
				}),
			);

			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], {
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'Support Bot',
				}),
			);

			expect(state.agentsById['root'].children).toHaveLength(1);
			expect(state.agentsById['sub-1'].targetResource).toEqual({
				type: 'agent',
				id: 'agent-1',
				projectId: 'proj-1',
				name: 'Support Bot',
			});
		});

		it('an unnamed replayed agent-spawned does not erase a known targetResource name', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], {
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'Support Bot',
				}),
			);

			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], {
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
				}),
			);

			expect(state.agentsById['sub-1'].targetResource?.name).toBe('Support Bot');
		});

		it('a replayed agent-spawned for a different target resource leaves the node untouched', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], {
					type: 'agent',
					id: 'agent-1',
					projectId: 'proj-1',
					name: 'Support Bot',
				}),
			);

			reduceEvent(
				state,
				makeAgentSpawned('run-1', 'sub-1', 'root', 'agent-builder', [], {
					type: 'agent',
					id: 'agent-2',
					projectId: 'proj-1',
					name: 'Other Agent',
				}),
			);

			expect(state.agentsById['root'].children).toHaveLength(1);
			expect(state.agentsById['sub-1'].targetResource).toEqual({
				type: 'agent',
				id: 'agent-1',
				projectId: 'proj-1',
				name: 'Support Bot',
			});
		});
	});

	describe('detached agents', () => {
		function spawnDetached(state: AgentRunState) {
			reduceEvent(state, {
				type: 'agent-spawned',
				runId: 'run-1',
				agentId: 'browser-1',
				detachedFromTurn: true,
				payload: { parentId: 'root', role: 'cloud-browser', tools: [] },
			});
		}

		function completeDetached(state: AgentRunState) {
			reduceEvent(state, {
				...makeAgentCompleted('run-1', 'browser-1', 'done'),
				detachedFromTurn: true,
			});
		}

		it.each(['error', 'cancelled'] as const)(
			'keeps a detached agent running when its run ends as %s, and takes its later events',
			(status) => {
				const state = stateWithRun('run-1', 'root');
				spawnDetached(state);
				reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
				reduceEvent(state, makeRunFinish('run-1', 'root', status));

				expect(state.agentsById['sub-1'].status).toBe(status);
				expect(state.agentsById['browser-1'].status).toBe('active');

				// Every event the detached agent publishes carries the flag.
				reduceEvent(state, {
					...makeToolCall('run-1', 'browser-1', 'tc-1', 'browser_navigate'),
					detachedFromTurn: true,
				});
				completeDetached(state);

				expect(state.agentsById['browser-1'].toolCalls.map((tc) => tc.toolCallId)).toEqual([
					'tc-1',
				]);
				expect(state.agentsById['browser-1'].status).toBe('completed');
			},
		);

		it.each(['error', 'cancelled'] as const)(
			"keeps a detached agent's tool call loading when its run ends as %s",
			(status) => {
				const state = stateWithRun('run-1', 'root');
				spawnDetached(state);
				reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
				reduceEvent(state, {
					...makeToolCall('run-1', 'browser-1', 'tc-browser', 'browser_navigate'),
					detachedFromTurn: true,
				});
				reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-sub', 'search_nodes'));

				reduceEvent(state, makeRunFinish('run-1', 'root', status));

				expect(state.toolCallsById['tc-browser'].isLoading).toBe(true);
				expect(state.toolCallsById['tc-sub'].isLoading).toBe(false);
			},
		);

		it.each(['error', 'cancelled'] as const)(
			'keeps a detached agent running after a tree whose run ended as %s is saved and restored',
			(status) => {
				const state = stateWithRun('run-1', 'root');
				spawnDetached(state);
				reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
				reduceEvent(state, makeRunFinish('run-1', 'root', status));
				const restored = stateFromAgentTree(deepCopy(toAgentTree(state)))!;

				expect(restored.agentsById['sub-1'].status).toBe(status);
				expect(restored.agentsById['browser-1'].status).toBe('active');

				completeDetached(restored);

				expect(restored.agentsById['browser-1'].status).toBe('completed');
			},
		);

		it('drops the events of a non-detached agent after its run ended with an error', () => {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'error'));

			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'browser_navigate'));

			expect(state.agentsById['sub-1'].toolCalls).toEqual([]);
		});

		it('closes a detached agent with its own agent-completed', () => {
			const state = stateWithRun('run-1', 'root');
			spawnDetached(state);
			reduceEvent(state, makeAgentCompleted('run-1', 'browser-1', 'done'));

			reduceEvent(state, makeToolCall('run-1', 'browser-1', 'tc-1', 'browser_navigate'));

			expect(state.agentsById['browser-1'].toolCalls).toEqual([]);
		});
	});

	describe('stateFromAgentTree', () => {
		function buildSnapshotTree() {
			const state = stateWithRun('run-1', 'root');
			reduceEvent(state, makeTextDelta('run-1', 'root', 'hello'));
			reduceEvent(state, makeAgentSpawned('run-1', 'sub-1', 'root', 'builder', ['build']));
			reduceEvent(state, makeToolCall('run-1', 'sub-1', 'tc-1', 'workflow_builder_build_workflow'));
			reduceEvent(state, makeToolResult('run-1', 'sub-1', 'tc-1', 'ok'));
			reduceEvent(state, makeAgentCompleted('run-1', 'sub-1', 'built'));
			reduceEvent(state, makeRunFinish('run-1', 'root', 'completed'));
			// Deep copy to simulate a backend snapshot (fresh objects).
			return deepCopy(toAgentTree(state));
		}

		it('round-trips a snapshot tree back into an equivalent state', () => {
			const tree = buildSnapshotTree();
			const state = stateFromAgentTree(tree);

			expect(state).toBeDefined();
			expect(state!.rootAgentId).toBe('root');
			expect(state!.status).toBe('completed');
			expect(state!.parentByAgentId['sub-1']).toBe('root');
			expect(state!.toolCallsById['tc-1'].result).toBe('ok');
			expect(toAgentTree(state!)).toEqual(tree);
		});

		it('adopts the given nodes instead of copying them', () => {
			const tree = buildSnapshotTree();
			const state = stateFromAgentTree(tree);

			expect(toAgentTree(state!)).toBe(tree);
			expect(state!.agentsById['sub-1']).toBe(tree.children[0]);
			expect(state!.toolCallsById['tc-1']).toBe(tree.children[0].toolCalls[0]);

			// Live continuation: reducing into the adopted state mutates the original tree
			reduceEvent(state!, makeTextDelta('run-2', 'root', ' again'));
			expect(tree.textContent).toBe('hello again');
		});

		it('preserves an active run status', () => {
			const tree = buildSnapshotTree();
			tree.status = 'active';
			const state = stateFromAgentTree(tree);

			expect(state!.status).toBe('active');
		});

		it('returns undefined for an unsafe root agentId', () => {
			const tree = buildSnapshotTree();
			tree.agentId = '__proto__';

			expect(stateFromAgentTree(tree)).toBeUndefined();
		});

		it('drops children and tool calls with unsafe ids', () => {
			const tree = buildSnapshotTree();
			tree.children.push({
				...tree.children[0],
				agentId: '__proto__',
			});
			tree.toolCalls.push({
				toolCallId: '__proto__',
				toolName: 'evil',
				args: {},
				isLoading: false,
			});
			tree.timeline.push({ type: 'child', agentId: '__proto__' });
			tree.timeline.push({ type: 'tool-call', toolCallId: '__proto__' });

			const state = stateFromAgentTree(tree);

			expect(findAgent(state!, '__proto__')).toBeUndefined();
			expect(tree.children).toHaveLength(1);
			expect(tree.toolCalls).toHaveLength(0);
			expect(tree.timeline.some((e) => e.type === 'child' && e.agentId === '__proto__')).toBe(
				false,
			);
			expect(
				tree.timeline.some((e) => e.type === 'tool-call' && e.toolCallId === '__proto__'),
			).toBe(false);
			expectStateMapsNotPolluted(state!);
		});

		it('normalizes missing or non-array collections instead of throwing', () => {
			// Simulates a truncated/malformed snapshot — run-sync frames and
			// hydrated messages are not schema-validated.
			const child = {
				agentId: 'sub-1',
				role: 'builder',
				status: 'completed',
				textContent: '',
				reasoning: '',
				// children / toolCalls / timeline missing entirely
			} as unknown as InstanceAiAgentNode;
			const tree = {
				agentId: 'root',
				role: 'orchestrator',
				status: 'active',
				textContent: 'hi',
				reasoning: '',
				children: [child],
				toolCalls: 'junk',
				timeline: undefined,
			} as unknown as InstanceAiAgentNode;

			const state = stateFromAgentTree(tree);

			expect(state).toBeDefined();
			expect(tree.toolCalls).toEqual([]);
			expect(tree.timeline).toEqual([]);
			expect(child.children).toEqual([]);
			expect(child.toolCalls).toEqual([]);
			expect(child.timeline).toEqual([]);

			// The repaired node is reducible: appendTimelineText reads timeline.at()
			reduceEvent(state!, makeTextDelta('run-1', 'sub-1', 'live'));
			expect(child.textContent).toBe('live');
			expect(child.timeline).toEqual([{ type: 'text', content: 'live' }]);
		});

		it('drops junk entries inside snapshot collections', () => {
			const tree = buildSnapshotTree();
			tree.children.push(null as unknown as InstanceAiAgentNode);
			tree.children.push({ role: 'no-id' } as unknown as InstanceAiAgentNode);
			tree.toolCalls.push(null as unknown as InstanceAiToolCallState);
			tree.timeline.push(null as unknown as InstanceAiTimelineEntry);

			const state = stateFromAgentTree(tree);

			expect(state).toBeDefined();
			expect(tree.children).toHaveLength(1);
			expect(tree.toolCalls).toHaveLength(0);
			expect(tree.timeline.every((entry) => entry !== null)).toBe(true);
			expect(findAgent(state!, 'undefined')).toBeUndefined();
		});

		it('returns undefined when the root agentId is missing', () => {
			const tree = buildSnapshotTree();
			Reflect.deleteProperty(tree, 'agentId');

			expect(stateFromAgentTree(tree)).toBeUndefined();
		});

		it('drops unsafe ids on nested descendants, not just the root level', () => {
			const tree = buildSnapshotTree();
			const child = tree.children[0];
			child.children.push({
				agentId: '__proto__',
				role: 'evil',
				status: 'active',
				textContent: '',
				reasoning: '',
				toolCalls: [],
				children: [],
				timeline: [],
			});
			child.toolCalls.push({
				toolCallId: 'constructor',
				toolName: 'evil',
				args: {},
				isLoading: true,
			});
			child.timeline.push({ type: 'child', agentId: '__proto__' });

			const state = stateFromAgentTree(tree);

			expect(findAgent(state!, '__proto__')).toBeUndefined();
			// Plain-object lookup would hit Object.prototype.constructor — assert own keys.
			expect(Object.prototype.hasOwnProperty.call(state!.toolCallsById, 'constructor')).toBe(false);
			expect(child.children).toHaveLength(0);
			expect(child.toolCalls.some((tc) => tc.toolCallId === 'constructor')).toBe(false);
			expect(child.timeline.some((e) => e.type === 'child' && e.agentId === '__proto__')).toBe(
				false,
			);
			expectStateMapsNotPolluted(state!);
		});

		it('normalizes aggregate reasoning into the timeline when adopting legacy trees', () => {
			const tree: InstanceAiAgentNode = {
				agentId: 'root',
				role: 'orchestrator',
				status: 'completed',
				textContent: 'Answer',
				reasoning: 'Old aggregate reasoning',
				toolCalls: [],
				children: [],
				timeline: [{ type: 'text', content: 'Answer' }],
			};

			stateFromAgentTree(tree);

			expect(tree.timeline).toEqual([
				{ type: 'reasoning', content: 'Old aggregate reasoning' },
				{ type: 'text', content: 'Answer' },
			]);
		});
	});

	describe('normalizeLegacyReasoningTimeline', () => {
		it('copies aggregate reasoning into an empty timeline once', () => {
			const node: InstanceAiAgentNode = {
				agentId: 'root',
				role: 'orchestrator',
				status: 'completed',
				textContent: '',
				reasoning: 'Legacy reasoning',
				toolCalls: [],
				children: [],
				timeline: [],
			};

			normalizeLegacyReasoningTimeline(node);

			expect(node.timeline).toEqual([{ type: 'reasoning', content: 'Legacy reasoning' }]);
		});

		it('is a no-op when the timeline already has reasoning entries', () => {
			const timeline: InstanceAiTimelineEntry[] = [{ type: 'reasoning', content: 'Already here' }];
			const node: InstanceAiAgentNode = {
				agentId: 'root',
				role: 'orchestrator',
				status: 'completed',
				textContent: '',
				reasoning: 'Legacy reasoning',
				toolCalls: [],
				children: [],
				timeline,
			};

			normalizeLegacyReasoningTimeline(node);

			expect(node.timeline).toEqual([{ type: 'reasoning', content: 'Already here' }]);
		});

		it('preserves legacy reasoning when a resumed run appends new timeline reasoning', () => {
			const tree: InstanceAiAgentNode = {
				agentId: 'root',
				role: 'orchestrator',
				status: 'completed',
				textContent: '',
				reasoning: 'Old aggregate reasoning',
				toolCalls: [],
				children: [],
				timeline: [],
			};
			const state = stateFromAgentTree(tree)!;

			reduceEvent(state, makeRunStart('run-2', 'root'));
			reduceEvent(state, makeReasoningDelta('run-2', 'root', 'New reasoning', 'resp-2'));

			expect(tree.timeline).toEqual([
				{ type: 'reasoning', content: 'Old aggregate reasoning' },
				{ type: 'reasoning', content: 'New reasoning', responseId: 'resp-2' },
			]);
		});

		it('normalizes nested child nodes via normalizeAgentTree', () => {
			const child: InstanceAiAgentNode = {
				agentId: 'sub-1',
				role: 'builder',
				status: 'completed',
				textContent: '',
				reasoning: 'Child reasoning',
				toolCalls: [],
				children: [],
				timeline: [],
			};
			const tree: InstanceAiAgentNode = {
				agentId: 'root',
				role: 'orchestrator',
				status: 'completed',
				textContent: '',
				reasoning: '',
				toolCalls: [],
				children: [child],
				timeline: [],
			};

			normalizeAgentTree(tree);

			expect(child.timeline).toEqual([{ type: 'reasoning', content: 'Child reasoning' }]);
		});
	});
	describe('durable-log replay (block replace semantics + interrupted facts)', () => {
		const RUN = 'run-dl';
		const AGENT = 'orchestrator-run-dl';

		function makeTextBlock(
			text: string,
			responseId?: string,
		): Extract<InstanceAiEvent, { type: 'text-block' }> {
			return {
				type: 'text-block',
				runId: RUN,
				agentId: AGENT,
				...(responseId ? { responseId } : {}),
				payload: { text },
			};
		}

		function makeReasoningBlock(
			text: string,
			responseId?: string,
		): Extract<InstanceAiEvent, { type: 'reasoning-block' }> {
			return {
				type: 'reasoning-block',
				runId: RUN,
				agentId: AGENT,
				...(responseId ? { responseId } : {}),
				payload: { text },
			};
		}

		it('text-block REPLACES the open streamed segment with the same responseId', () => {
			// Mid-block reconnect: the client saw partial deltas live, then the
			// replayed block carries the segment's full text.
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			state = reduceEvent(state, makeTextDelta(RUN, AGENT, 'AAA', 'msg-open'));
			state = reduceEvent(state, makeTextDelta(RUN, AGENT, 'BBB', 'msg-open'));
			state = reduceEvent(state, makeTextBlock('AAABBBCCC', 'msg-open'));

			const agent = findAgent(state, AGENT)!;
			expect(agent.textContent).toBe('AAABBBCCC');
			expect(agent.timeline.filter((e) => e.type === 'text')).toEqual([
				{ type: 'text', content: 'AAABBBCCC', responseId: 'msg-open' },
			]);
		});

		it('reasoning-block strips exactly the open segment before appending the full text', () => {
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			// A previously closed reasoning segment must be preserved verbatim.
			state = reduceEvent(state, makeReasoningDelta(RUN, AGENT, 'first thoughts. ', 'msg-1'));
			state = reduceEvent(state, makeReasoningBlock('first thoughts. ', 'msg-1'));
			// Open segment: two partial deltas, then the replayed block.
			state = reduceEvent(state, makeReasoningDelta(RUN, AGENT, 'sec', 'msg-2'));
			state = reduceEvent(state, makeReasoningDelta(RUN, AGENT, 'ond', 'msg-2'));
			state = reduceEvent(state, makeReasoningBlock('second thoughts.', 'msg-2'));

			const agent = findAgent(state, AGENT)!;
			expect(agent.reasoning).toBe('first thoughts. second thoughts.');
			expect(agent.timeline.filter((e) => e.type === 'reasoning')).toEqual([
				{ type: 'reasoning', content: 'first thoughts. ', responseId: 'msg-1' },
				{ type: 'reasoning', content: 'second thoughts.', responseId: 'msg-2' },
			]);
		});

		it('mid-block reconnect deep-equals the never-disconnected state (text)', () => {
			// Never disconnected: the full delta stream, then the closing block.
			let live = createInitialState(AGENT);
			live = reduceEvent(live, makeRunStart(RUN, AGENT));
			for (const text of ['AAA', 'BBB', 'CCC']) {
				live = reduceEvent(live, makeTextDelta(RUN, AGENT, text, 'msg-open'));
			}
			live = reduceEvent(live, makeTextBlock('AAABBBCCC', 'msg-open'));

			// Reconnected mid-block: partial deltas seen live, then the replayed
			// block (deltas are never persisted, so the tail is never re-sent).
			let reconnected = createInitialState(AGENT);
			reconnected = reduceEvent(reconnected, makeRunStart(RUN, AGENT));
			for (const text of ['AAA', 'BBB']) {
				reconnected = reduceEvent(reconnected, makeTextDelta(RUN, AGENT, text, 'msg-open'));
			}
			reconnected = reduceEvent(reconnected, makeTextBlock('AAABBBCCC', 'msg-open'));

			expect(reconnected).toEqual(live);
		});

		it('mid-block reconnect deep-equals the never-disconnected state (reasoning)', () => {
			let live = createInitialState(AGENT);
			live = reduceEvent(live, makeRunStart(RUN, AGENT));
			for (const text of ['deep ', 'thoughts', '...']) {
				live = reduceEvent(live, makeReasoningDelta(RUN, AGENT, text, 'msg-open'));
			}
			live = reduceEvent(live, makeReasoningBlock('deep thoughts...', 'msg-open'));

			let reconnected = createInitialState(AGENT);
			reconnected = reduceEvent(reconnected, makeRunStart(RUN, AGENT));
			for (const text of ['deep ', 'thoughts']) {
				reconnected = reduceEvent(reconnected, makeReasoningDelta(RUN, AGENT, text, 'msg-open'));
			}
			reconnected = reduceEvent(reconnected, makeReasoningBlock('deep thoughts...', 'msg-open'));

			expect(reconnected).toEqual(live);
		});

		it('text-block heals a suffix-only attacher to deep-equal the block-only state', () => {
			// Mid-segment attach (refresh served by a main without the coalescer
			// buffer): the client holds only the segment's tail when the block
			// arrives, so the entry is a SUFFIX of the block, not a prefix.
			let suffixOnly = createInitialState(AGENT);
			suffixOnly = reduceEvent(suffixOnly, makeRunStart(RUN, AGENT));
			suffixOnly = reduceEvent(suffixOnly, makeTextDelta(RUN, AGENT, ' 4', 'msg-open'));
			suffixOnly = reduceEvent(suffixOnly, makeTextDelta(RUN, AGENT, ' 5', 'msg-open'));
			suffixOnly = reduceEvent(suffixOnly, makeTextBlock('1 2 3 4 5', 'msg-open'));

			let blockOnly = createInitialState(AGENT);
			blockOnly = reduceEvent(blockOnly, makeRunStart(RUN, AGENT));
			blockOnly = reduceEvent(blockOnly, makeTextBlock('1 2 3 4 5', 'msg-open'));

			expect(suffixOnly).toEqual(blockOnly);
		});

		it('reasoning-block heals a suffix-only attacher to deep-equal the block-only state', () => {
			let suffixOnly = createInitialState(AGENT);
			suffixOnly = reduceEvent(suffixOnly, makeRunStart(RUN, AGENT));
			suffixOnly = reduceEvent(suffixOnly, makeReasoningDelta(RUN, AGENT, 'oughts', 'msg-open'));
			suffixOnly = reduceEvent(suffixOnly, makeReasoningDelta(RUN, AGENT, '...', 'msg-open'));
			suffixOnly = reduceEvent(suffixOnly, makeReasoningBlock('deep thoughts...', 'msg-open'));

			let blockOnly = createInitialState(AGENT);
			blockOnly = reduceEvent(blockOnly, makeRunStart(RUN, AGENT));
			blockOnly = reduceEvent(blockOnly, makeReasoningBlock('deep thoughts...', 'msg-open'));

			expect(suffixOnly).toEqual(blockOnly);
		});

		it('a block with a DIFFERENT responseId appends instead of replacing', () => {
			// Pure replay (no live deltas seen): every block appends.
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			state = reduceEvent(state, makeTextBlock('first segment. ', 'msg-1'));
			state = reduceEvent(state, makeTextBlock('second segment.', 'msg-2'));

			const agent = findAgent(state, AGENT)!;
			expect(agent.textContent).toBe('first segment. second segment.');
			expect(agent.timeline.filter((e) => e.type === 'text')).toHaveLength(2);
		});

		it('adjacent id-less blocks append — undefined ids never match as one segment', () => {
			// Synthetic blocks (crash-resume markers, correction lines) carry no
			// responseId; the second must not overwrite the first.
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			state = reduceEvent(state, makeTextBlock('first line. '));
			state = reduceEvent(state, makeTextBlock('second line.'));

			const agent = findAgent(state, AGENT)!;
			expect(agent.textContent).toBe('first line. second line.');
			// Same-key adjacency merges into one display entry — but never drops text.
			expect(agent.timeline.filter((e) => e.type === 'text')).toEqual([
				{ type: 'text', content: 'first line. second line.' },
			]);
		});

		it('an id-less block never replaces, even when it textually extends the previous one', () => {
			// Id-less blocks have no identity to match on, so text alone must
			// never decide a replace: a block that merely happens to start with
			// the previous block's text would silently overwrite it. Stream
			// segments are stamped with responseIds, so the replace path never
			// needs the id-less case.
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			state = reduceEvent(state, makeTextBlock('Hello. '));
			state = reduceEvent(state, makeTextBlock('Hello. World.'));

			const agent = findAgent(state, AGENT)!;
			// Nothing dropped: both blocks' text present, in order.
			expect(agent.textContent).toBe('Hello. Hello. World.');
			expect(agent.timeline.filter((e) => e.type === 'text')).toEqual([
				{ type: 'text', content: 'Hello. Hello. World.' },
			]);
		});

		it('a block reusing a responseId with unrelated text appends', () => {
			// Same id but not a textual extension of the open entry: this is a new
			// message, not the completion of the partial one.
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			state = reduceEvent(state, makeTextBlock('Task one finished. ', 'bg-outcome:run-dl'));
			state = reduceEvent(state, makeTextBlock('Task two failed.', 'bg-outcome:run-dl'));

			const agent = findAgent(state, AGENT)!;
			expect(agent.textContent).toBe('Task one finished. Task two failed.');
			expect(agent.timeline.filter((e) => e.type === 'text')).toEqual([
				{
					type: 'text',
					content: 'Task one finished. Task two failed.',
					responseId: 'bg-outcome:run-dl',
				},
			]);
		});

		it('adjacent id-less reasoning-blocks append — undefined ids never match as one segment', () => {
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			state = reduceEvent(state, makeReasoningBlock('first thoughts. '));
			state = reduceEvent(state, makeReasoningBlock('second thoughts.'));

			const agent = findAgent(state, AGENT)!;
			expect(agent.reasoning).toBe('first thoughts. second thoughts.');
			expect(agent.timeline.filter((e) => e.type === 'reasoning')).toEqual([
				{ type: 'reasoning', content: 'first thoughts. second thoughts.' },
			]);
		});

		it('an id-less reasoning-block never replaces, even when it textually extends the previous one', () => {
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			state = reduceEvent(state, makeReasoningBlock('so far. '));
			state = reduceEvent(state, makeReasoningBlock('so far. and further.'));

			const agent = findAgent(state, AGENT)!;
			expect(agent.reasoning).toBe('so far. so far. and further.');
			expect(agent.timeline.filter((e) => e.type === 'reasoning')).toEqual([
				{ type: 'reasoning', content: 'so far. so far. and further.' },
			]);
		});

		it('tool-interrupted resolves the call terminally and run-finish{interrupted} folds to cancelled', () => {
			let state = createInitialState(AGENT);
			state = reduceEvent(state, makeRunStart(RUN, AGENT));
			state = reduceEvent(state, makeToolCall(RUN, AGENT, 'tc-1', 'update-workflow'));
			state = reduceEvent(state, {
				type: 'tool-interrupted',
				runId: RUN,
				agentId: AGENT,
				payload: { toolCallId: 'tc-1', error: 'Interrupted by a process restart' },
			});
			state = reduceEvent(state, {
				type: 'run-finish',
				runId: RUN,
				agentId: AGENT,
				payload: { status: 'interrupted', reason: 'crash_interrupted' },
			});

			const tc = state.toolCallsById['tc-1'];
			expect(tc.isLoading).toBe(false);
			expect(tc.error).toContain('Interrupted');
			expect(tc.interrupted).toBe(true);
			expect(state.status).toBe('cancelled');
			const agent = findAgent(state, AGENT)!;
			expect(agent.cancellationReason).toBe('interrupted');
		});
	});
});
