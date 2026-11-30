import { describe, expect, it } from 'vitest';
import type { RoundModelDriver } from '@n8n/agents';
import {
	AgentRoundLedger,
	InMemoryExecutionSignalInbox,
	lifecycleEventSchema,
	workflowGraphSchema,
	type ExecutionSecurityContext,
	type LifecycleEvent,
} from '@n8n/engine';

import {
	ControlPlaneAgentLedgerBridge,
	ControlPlaneAgentSseBridge,
	DataPlaneAgentStepExecutor,
	InMemorySnapshotBlobStore,
	type AgentExecutionEventEnvelope,
	type AgentExecutionLedgerEntry,
	type AgentSseFrame,
	type RedactionGuard,
} from '../index';

const securityContext: ExecutionSecurityContext = {
	actor: { kind: 'user', id: 'user-42', tenantId: 'tenant-acme' },
	authMethod: 'session',
	projectId: 'proj-ops',
	redactionFloor: { policyId: 'enterprise-pii-secret-v1', version: '1.0.0' },
	trustSource: 'cp-sts',
};

const secretRedactingGuard: RedactionGuard = {
	redact<T>(value: T): T {
		const cleaned = JSON.stringify(value).replaceAll('API_KEY_12345', '[REDACTED]');
		return JSON.parse(cleaned) as T;
	},
};

describe('Agent Convergence vertical slice (2-turn HITL + tool + SSE + O(R) + G&O ledger)', () => {
	it('executes a 2-turn agent run end-to-end across Engine v2, DurableAgentHost, SSE, and G&O ledger', async () => {
		// 1. Validate WorkflowGraph with first-class `type: 'agent'` step
		const graph = workflowGraphSchema.parse({
			nodes: [
				{ id: 'trigger-1', name: 'Chat Trigger', type: 'trigger' },
				{
					id: 'agent-1',
					name: 'Ops Assistant',
					type: 'agent',
					config: { agentId: 'ops-assistant', maxRounds: 6, inlinePayloadLimitBytes: 4096 },
				},
			],
			edges: [{ from: 'trigger-1', to: 'agent-1', outputIndex: 0, inputIndex: 0 }],
		});
		expect(graph.nodes[1].type).toBe('agent');

		// 2. Wire Data Plane + Control Plane convergence primitives
		const roundLedger = new AgentRoundLedger();
		const signalInbox = new InMemoryExecutionSignalInbox();
		const blobStore = new InMemorySnapshotBlobStore();
		const lifecycleEvents: LifecycleEvent[] = [];
		const sseFrames: AgentSseFrame[] = [];
		const envelopes: AgentExecutionEventEnvelope[] = [];
		const ledgerEntries: AgentExecutionLedgerEntry[] = [];

		const sseBridge = new ControlPlaneAgentSseBridge({
			beforeStreamChunkPush({ viewerUserId, chunk }) {
				if (viewerUserId !== 'viewer-authorized') {
					return { allow: false };
				}
				return { allow: true, payload: chunk.payload };
			},
		});

		const ledgerBridge = new ControlPlaneAgentLedgerBridge({
			recordEnvelope: (e) => envelopes.push(e),
			recordLedgerEntry: (l) => ledgerEntries.push(l),
		});

		const executor = new DataPlaneAgentStepExecutor({
			roundLedger,
			signalInbox,
			blobStore,
			redactionGuard: secretRedactingGuard,
			emitLifecycleEvent: (event) => {
				lifecycleEventSchema.parse(event);
				lifecycleEvents.push(event);
				const frame = sseBridge.toSseFrame(event, 'viewer-authorized', securityContext);
				if (frame) sseFrames.push(frame);
			},
			clock: () => '2026-11-29T14:35:00.000Z',
		});

		const modelDriver: RoundModelDriver = {
			async generateRound({ round, messages }) {
				if (round === 0) {
					return {
						reasoningChunks: ['Need approval before restarting service'],
						textChunks: ['Requesting approval for API_KEY_12345 restart.'],
						plannedActions: [
							{
								actionId: 'act-restart',
								target: {
									kind: 'tool',
									toolName: 'restart_worker',
									backend: 'sandbox',
									toolCallId: 'tc-restart',
								},
								input: { service: 'worker-1', token: 'API_KEY_12345' },
								requiresApproval: true,
							},
						],
					};
				}
				if (round === 1) {
					return {
						textChunks: ['Approval received, invoking restart_worker.'],
						plannedActions: [
							{
								actionId: 'act-restart',
								target: {
									kind: 'tool',
									toolName: 'restart_worker',
									backend: 'sandbox',
									toolCallId: 'tc-restart',
								},
								input: { service: 'worker-1', token: 'API_KEY_12345' },
								requiresApproval: true,
							},
						],
					};
				}
				const toolOutput = messages.find((m) => m.role === 'tool')?.content ?? 'unknown';
				return {
					textChunks: ['Worker restarted cleanly: ', toolOutput],
					plannedActions: [],
				};
			},
		};

		const stepBase = {
			executionId: 'exec-vertical-1',
			stepId: 'step-agent-1',
			nodeId: 'agent-1',
			nodeName: 'Ops Assistant',
			iteration: 0,
			config: { agentId: 'ops-assistant', maxRounds: 6, inlinePayloadLimitBytes: 4096 },
			securityContext,
			modelDriver,
		};

		// --- Turn 1 (Round 0): proposes gated tool call -> suspends on waiting_signal ---
		const r0 = await executor.executeRound({
			...stepBase,
			initialSequence: 0,
			incomingPrompt: 'Restart worker-1 using API_KEY_12345',
		});
		ledgerBridge.onRoundPersisted(r0.roundState, securityContext, 'graph');

		expect(r0.status).toBe('waiting_signal');
		expect(r0.spawnedActions).toHaveLength(1);
		expect(r0.spawnedActions[0].requiresApproval).toBe(true);

		// --- External HITL approval + duplicate retry + concurrent prompt signal ---
		signalInbox.enqueue({
			signalId: 'sig-approve-1',
			executionId: 'exec-vertical-1',
			stepId: 'step-agent-1',
			kind: 'approval',
			idempotencyKey: 'approve:act-restart',
			securityContext,
			payload: {
				kind: 'inline',
				value: { actionId: 'act-restart', approved: true },
				bytes: 41,
				redacted: true,
			},
			createdAt: '2026-11-29T14:35:01.000Z',
		});
		signalInbox.enqueue({
			signalId: 'sig-approve-1-dup',
			executionId: 'exec-vertical-1',
			stepId: 'step-agent-1',
			kind: 'approval',
			idempotencyKey: 'approve:act-restart',
			securityContext,
			payload: {
				kind: 'inline',
				value: { actionId: 'act-restart', approved: true },
				bytes: 41,
				redacted: true,
			},
			createdAt: '2026-11-29T14:35:02.000Z',
		});
		signalInbox.enqueue({
			signalId: 'sig-prompt-1',
			executionId: 'exec-vertical-1',
			stepId: 'step-agent-1',
			kind: 'prompt',
			idempotencyKey: 'prompt:check-health',
			securityContext,
			payload: {
				kind: 'inline',
				value: { text: 'Confirm health status after restart.' },
				bytes: 47,
				redacted: true,
			},
			createdAt: '2026-11-29T14:35:03.000Z',
		});

		// --- Turn 1 Resume (Round 1): approval drains -> waiting_actions ---
		const r1 = await executor.executeRound({
			...stepBase,
			initialSequence: r0.nextSequence,
		});
		ledgerBridge.onRoundPersisted(r1.roundState, securityContext, 'spawned');

		expect(r1.status).toBe('waiting_actions');
		expect(r1.spawnedActions[0].requiresApproval).toBe(false);

		// --- Turn 2 (Round 2): settled tool result arrives -> completed ---
		const r2 = await executor.executeRound({
			...stepBase,
			initialSequence: r1.nextSequence,
			settledActions: [
				{
					actionId: 'act-restart',
					toolCallId: 'tc-restart',
					toolName: 'restart_worker',
					output: 'healthy (pid 9021)',
				},
			],
		});
		ledgerBridge.onRoundPersisted(r2.roundState, securityContext, 'graph');

		expect(r2.status).toBe('completed');
		expect(r2.finalText).toBe('Worker restarted cleanly: healthy (pid 9021)');

		// --- Convergence Invariant Proofs ---
		// 1. O(R) round storage: 3 monotonic rounds; Round 2 turnDelta contains ONLY Round 2 messages
		const persistedRounds = roundLedger.list('exec-vertical-1', 'step-agent-1');
		expect(persistedRounds.map((r) => r.round)).toEqual([0, 1, 2]);
		expect(r2.roundState.turnDelta.kind).toBe('inline');
		if (r2.roundState.turnDelta.kind === 'inline') {
			const delta = r2.roundState.turnDelta.value as { addedMessages: Array<{ role: string }> };
			expect(delta.addedMessages.map((m) => m.role)).toEqual(['tool', 'assistant']);
		}

		// 2. Fail-closed redaction: secret NEVER appears in any SSE frame, lifecycle event, or snapshot blob
		for (const frame of sseFrames) {
			expect(JSON.stringify(frame)).not.toContain('API_KEY_12345');
		}
		for (const round of persistedRounds) {
			expect(round.snapshotRef.redacted).toBe(true);
			const blob = await blobStore.read(round.snapshotRef);
			expect(blob).not.toContain('API_KEY_12345');
			expect(blob).toContain('[REDACTED]');
		}

		// 3. Strictly monotonic SSE sequence across both turns
		expect(sseFrames.map((f) => f.data.sequence)).toEqual(sseFrames.map((_, i) => i));
		expect(sseFrames.length).toBe(lifecycleEvents.length);

		// 4. Unified G&O execution_ledger & ExecutionEventEnvelope with executionKind: 'agent_run'
		expect(envelopes).toHaveLength(3);
		expect(envelopes.every((e) => e.executionKind === 'agent_run')).toBe(true);
		expect(ledgerEntries[ledgerEntries.length - 1]).toEqual({
			executionId: 'exec-vertical-1',
			entityType: 'agent',
			executionKind: 'agent_run',
			projectId: 'proj-ops',
			actorId: 'user-42',
			status: 'completed',
			roundCount: 3,
			latestSnapshotUri: r2.roundState.snapshotRef.uri,
			recordedAt: '2026-11-29T14:35:00.000Z',
		});
	});
});
