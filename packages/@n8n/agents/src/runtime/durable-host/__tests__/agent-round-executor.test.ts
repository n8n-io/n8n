import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
	executeSingleRound,
	type AgentRoundCheckpoint,
	type DurableAgentHost,
	type HostBlobRef,
	type HostBoundedPayload,
	type HostExecutionSecurityContext,
	type HostExecutionSignal,
	type HostStreamChunk,
	type RoundModelDriver,
} from '../index';

const securityContext: HostExecutionSecurityContext = {
	actor: { kind: 'user', id: 'user-1', tenantId: 'tenant-1' },
	authMethod: 'session',
	projectId: 'proj-1',
	redactionFloor: { policyId: 'default-redaction', version: '1.0.0' },
	trustSource: 'cp-sts',
};

function createTestHost() {
	const snapshots = new Map<string, AgentRoundCheckpoint>();
	const signals: HostExecutionSignal[] = [];
	const chunks: HostStreamChunk[] = [];

	const host: DurableAgentHost = {
		hostKind: 'local',
		nowIso: () => '2026-11-29T14:20:00.000Z',
		async readSnapshot(ref) {
			const snap = snapshots.get(ref.uri);
			if (!snap) throw new Error(`Missing snapshot ${ref.uri}`);
			return snap;
		},
		async writeSnapshot(checkpoint) {
			const serialized = JSON.stringify(checkpoint);
			const uri = `mem://${checkpoint.executionId}/${checkpoint.stepId}/round-${checkpoint.round}.json`;
			snapshots.set(uri, checkpoint);
			const ref: HostBlobRef = {
				uri,
				sha256: createHash('sha256').update(serialized).digest('hex'),
				bytes: Buffer.byteLength(serialized, 'utf8'),
				contentType: 'application/json',
				expiresAt: '2026-12-06T00:00:00.000Z',
				redacted: true,
			};
			return ref;
		},
		async redactAndBound<T>(value: T): Promise<HostBoundedPayload<T>> {
			const serialized = JSON.stringify(value);
			return {
				kind: 'inline',
				value,
				bytes: Buffer.byteLength(serialized, 'utf8'),
				redacted: true,
			};
		},
		async drainSignals() {
			return signals.splice(0, signals.length);
		},
		async emitStreamChunk(chunk) {
			chunks.push(chunk);
		},
	};

	return { host, snapshots, signals, chunks };
}

describe('executeSingleRound (DurableAgentHost)', () => {
	it('runs a 2-round tool cycle with O(R) append-only turn deltas and monotonic stream chunks', async () => {
		const { host, chunks } = createTestHost();
		const driver: RoundModelDriver = {
			async generateRound({ round }) {
				if (round === 0) {
					return {
						textChunks: ['Checking ', 'weather...'],
						plannedActions: [
							{
								actionId: 'act-weather',
								target: {
									kind: 'tool',
									toolName: 'get_weather',
									backend: 'mcp',
									toolCallId: 'tc-1',
								},
								input: { city: 'Berlin' },
							},
						],
					};
				}
				return {
					textChunks: ['Berlin is 12C.'],
					plannedActions: [],
				};
			},
		};

		const r0 = await executeSingleRound(host, driver, {
			executionId: 'exec-1',
			stepId: 'step-agent',
			agentId: 'agent-1',
			round: 0,
			initialSequence: 0,
			securityContext,
			incomingPrompt: 'Weather in Berlin?',
		});

		expect(r0.status).toBe('waiting_actions');
		expect(r0.spawnedActions).toHaveLength(1);
		expect(r0.spawnedActions[0].target.kind).toBe('tool');
		expect(r0.snapshotRef.redacted).toBe(true);
		expect(r0.turnDelta.kind).toBe('inline');
		if (r0.turnDelta.kind === 'inline') {
			expect(r0.turnDelta.value.addedMessages).toHaveLength(2);
		}

		const r1 = await executeSingleRound(host, driver, {
			executionId: 'exec-1',
			stepId: 'step-agent',
			agentId: 'agent-1',
			round: 1,
			initialSequence: r0.nextSequence,
			securityContext,
			priorSnapshotRef: r0.snapshotRef,
			settledActions: [
				{
					actionId: 'act-weather',
					toolCallId: 'tc-1',
					toolName: 'get_weather',
					output: '12C cloudy',
				},
			],
		});

		expect(r1.status).toBe('completed');
		expect(r1.finalText).toBe('Berlin is 12C.');
		// O(R) check: round 1 turnDelta only holds round 1's tool result + assistant answer, not round 0's user prompt
		expect(r1.turnDelta.kind).toBe('inline');
		if (r1.turnDelta.kind === 'inline') {
			expect(r1.turnDelta.value.addedMessages.map((m) => m.role)).toEqual(['tool', 'assistant']);
		}

		// Monotonic stream chunk sequence across rounds
		expect(chunks.map((c) => c.sequence)).toEqual(chunks.map((_, idx) => idx));
	});

	it('suspends for HITL approval and resumes when approval signal arrives', async () => {
		const { host, signals, chunks } = createTestHost();
		const driver: RoundModelDriver = {
			async generateRound() {
				return {
					textChunks: ['Requesting deletion approval.'],
					plannedActions: [
						{
							actionId: 'act-delete',
							target: {
								kind: 'sub-agent',
								agentId: 'cleanup-agent',
								projectId: 'proj-2',
								toolCallId: 'tc-del',
							},
							input: { recordId: 'rec-9' },
							requiresApproval: true,
						},
					],
				};
			},
		};

		const suspended = await executeSingleRound(host, driver, {
			executionId: 'exec-2',
			stepId: 'step-agent',
			agentId: 'agent-1',
			round: 0,
			initialSequence: 0,
			securityContext,
			incomingPrompt: 'Delete rec-9',
		});

		expect(suspended.status).toBe('waiting_signal');
		expect(chunks.some((c) => c.chunkType === 'approval-requested')).toBe(true);

		signals.push({
			signalId: 'sig-approve-1',
			executionId: 'exec-2',
			stepId: 'step-agent',
			signalSeq: 0,
			kind: 'approval',
			idempotencyKey: 'approve-act-delete',
			securityContext,
			payload: {
				kind: 'inline',
				value: { actionId: 'act-delete', approved: true },
				bytes: 40,
				redacted: true,
			},
			createdAt: '2026-11-29T14:20:05.000Z',
		});

		const resumed = await executeSingleRound(host, driver, {
			executionId: 'exec-2',
			stepId: 'step-agent',
			agentId: 'agent-1',
			round: 1,
			initialSequence: suspended.nextSequence,
			securityContext,
			priorSnapshotRef: suspended.snapshotRef,
		});

		expect(resumed.status).toBe('waiting_actions');
		expect(resumed.spawnedActions[0].requiresApproval).toBe(false);
		expect(resumed.spawnedActions[0].target).toEqual({
			kind: 'sub-agent',
			agentId: 'cleanup-agent',
			projectId: 'proj-2',
			toolCallId: 'tc-del',
		});
	});

	it('honors abort signal before calling model', async () => {
		const { host, signals } = createTestHost();
		let modelCalled = false;
		const driver: RoundModelDriver = {
			async generateRound() {
				modelCalled = true;
				return { textChunks: ['should not run'], plannedActions: [] };
			},
		};

		signals.push({
			signalId: 'sig-abort',
			executionId: 'exec-3',
			stepId: 'step-agent',
			signalSeq: 0,
			kind: 'abort',
			idempotencyKey: 'abort-1',
			securityContext,
			payload: { kind: 'inline', value: { reason: 'user-cancelled' }, bytes: 27, redacted: true },
			createdAt: '2026-11-29T14:20:00.000Z',
		});

		const outcome = await executeSingleRound(host, driver, {
			executionId: 'exec-3',
			stepId: 'step-agent',
			agentId: 'agent-1',
			round: 0,
			initialSequence: 0,
			securityContext,
			incomingPrompt: 'Do work',
		});

		expect(modelCalled).toBe(false);
		expect(outcome.status).toBe('failed');
		if (outcome.turnDelta.kind === 'inline') {
			expect(outcome.turnDelta.value.finishReason).toBe('aborted');
		}
	});
});
