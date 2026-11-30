import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { workflowGraphSchema } from '@n8n/engine';
import { describe, expect, it } from 'vitest';

import { requireCapability, tryLoadModule } from './showcase-helpers';

describe('Track 4 — Agent Convergence (Before/After Architectural Showcase)', () => {
	it('supports first-class type:"agent" steps in Engine v2 WorkflowGraph (replacing UnimplementedError executeAgent/listAgents)', async () => {
		// Document baseline Engine v2 defect: engine-additional-data.ts stubs executeAgent/listAgents as unimplemented
		const additionalDataSrc = await readFile(
			resolve(__dirname, '../../modules/engine-v2/engine-additional-data.ts'),
			'utf8',
		);
		expect(additionalDataSrc).toContain('executeAgent');
		expect(additionalDataSrc).toContain('listAgents');

		// Test real Engine v2 workflowGraphSchema acceptance of first-class `type: 'agent'` step
		const parsed = workflowGraphSchema.safeParse({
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

		expect(
			parsed.success,
			'DEFECT (Baseline): Engine v2 workflowGraphSchema rejects first-class `type: "agent"` nodes and executeAgent/listAgents throw UnimplementedError',
		).toBe(true);
	});

	it('executes a durable multi-turn agent round with redacted streaming chunks, HITL suspend/resume, and mid-run signals', async () => {
		const engineMod = await tryLoadModule<{
			AgentRoundLedger?: new () => unknown;
			InMemoryExecutionSignalInbox?: new () => {
				enqueue: (signal: Record<string, unknown>) => void;
			};
			lifecycleEventSchema?: { parse: (e: unknown) => unknown };
		}>('@n8n/engine');

		const convergenceMod = await tryLoadModule<{
			DataPlaneAgentStepExecutor: new (
				opts: Record<string, unknown>,
			) => {
				executeRound: (input: Record<string, unknown>) => Promise<{
					status: string;
					spawnedActions: Array<{ actionId: string; requiresApproval?: boolean }>;
					roundState: Record<string, unknown>;
				}>;
			};
			ControlPlaneAgentSseBridge: new (
				opts: Record<string, unknown>,
			) => {
				toSseFrame: (
					event: unknown,
					viewerUserId: string,
					securityContext: unknown,
				) => Record<string, unknown> | null;
			};
			ControlPlaneAgentLedgerBridge: new (
				opts: Record<string, unknown>,
			) => {
				onRoundPersisted: (roundState: unknown, securityContext: unknown, stepKind: string) => void;
			};
			InMemorySnapshotBlobStore: new () => unknown;
		}>('@/modules/engine-v2/agent-convergence');

		const AgentRoundLedger = requireCapability(
			engineMod?.AgentRoundLedger,
			'DEFECT (Baseline): @n8n/engine lacks AgentRoundLedger for durable O(R) multi-turn agent rounds',
		);
		const InMemoryExecutionSignalInbox = requireCapability(
			engineMod?.InMemoryExecutionSignalInbox,
			'DEFECT (Baseline): @n8n/engine lacks ExecutionSignalInbox for mid-run HITL approvals and prompt steering',
		);
		const {
			DataPlaneAgentStepExecutor,
			ControlPlaneAgentSseBridge,
			ControlPlaneAgentLedgerBridge,
			InMemorySnapshotBlobStore,
		} = requireCapability(
			convergenceMod,
			'DEFECT (Baseline): Engine v2 lacks DataPlaneAgentStepExecutor and Control Plane SSE/ledger convergence bridges',
		);

		const securityContext = {
			actor: { kind: 'user', id: 'user-42', tenantId: 'tenant-acme' },
			authMethod: 'session',
			projectId: 'proj-ops',
			redactionFloor: { policyId: 'enterprise-pii-secret-v1', version: '1.0.0' },
			trustSource: 'cp-sts',
		};

		const roundLedger = new AgentRoundLedger();
		const signalInbox = new InMemoryExecutionSignalInbox();
		const blobStore = new InMemorySnapshotBlobStore();
		const sseFrames: Array<Record<string, unknown>> = [];
		const ledgerEntries: Array<Record<string, unknown>> = [];

		const sseBridge = new ControlPlaneAgentSseBridge({
			beforeStreamChunkPush: ({
				viewerUserId,
				chunk,
			}: {
				viewerUserId: string;
				chunk: { payload: unknown };
			}) =>
				viewerUserId === 'viewer-authorized'
					? { allow: true, payload: chunk.payload }
					: { allow: false },
		});

		const ledgerBridge = new ControlPlaneAgentLedgerBridge({
			recordEnvelope: () => {},
			recordLedgerEntry: (entry: Record<string, unknown>) => ledgerEntries.push(entry),
		});

		const executor = new DataPlaneAgentStepExecutor({
			roundLedger,
			signalInbox,
			blobStore,
			redactionGuard: {
				redact: <T>(value: T): T =>
					JSON.parse(JSON.stringify(value).replaceAll('API_KEY_12345', '[REDACTED]')) as T,
			},
			emitLifecycleEvent: (event: unknown) => {
				engineMod?.lifecycleEventSchema?.parse(event);
				const frame = sseBridge.toSseFrame(event, 'viewer-authorized', securityContext);
				if (frame) sseFrames.push(frame);
			},
			clock: () => '2026-11-30T11:00:00.000Z',
		});

		const modelDriver = {
			async generateRound({ round }: { round: number }) {
				if (round === 0) {
					return {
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
				return {
					textChunks: ['Approval received; worker restarted cleanly.'],
					plannedActions: [],
				};
			},
		};

		const stepBase = {
			executionId: 'exec-agent-showcase-1',
			stepId: 'step-agent-1',
			nodeId: 'agent-1',
			nodeName: 'Ops Assistant',
			iteration: 0,
			config: { agentId: 'ops-assistant', maxRounds: 6, inlinePayloadLimitBytes: 4096 },
			securityContext,
			modelDriver,
		};

		// Turn 1 (Round 0): proposes approval-gated action -> suspends on waiting_signal
		const r0 = await executor.executeRound({
			...stepBase,
			initialSequence: 0,
			incomingPrompt: 'Restart worker-1 with API_KEY_12345',
		});
		ledgerBridge.onRoundPersisted(r0.roundState, securityContext, 'graph');

		expect(r0.status).toBe('waiting_signal');
		expect(r0.spawnedActions).toHaveLength(1);
		expect(r0.spawnedActions[0].requiresApproval).toBe(true);

		// Enqueue mid-run HITL approval signal
		signalInbox.enqueue({
			signalId: 'sig-approve-1',
			executionId: 'exec-agent-showcase-1',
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
			createdAt: '2026-11-30T11:00:01.000Z',
		});

		// Turn 2 (Round 1): resumes after signal and completes cleanly
		const r1 = await executor.executeRound({
			...stepBase,
			initialSequence: 10,
		});
		ledgerBridge.onRoundPersisted(r1.roundState, securityContext, 'graph');

		expect(r1.status).toBe('completed');
		expect(sseFrames.length).toBeGreaterThan(0);
		expect(JSON.stringify(sseFrames)).not.toContain('API_KEY_12345');
		expect(ledgerEntries).toHaveLength(2);
	});
});
