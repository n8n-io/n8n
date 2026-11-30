import { describe, expect, it, vi } from 'vitest';
import type { RoundModelDriver } from '@n8n/agents';
import {
	AgentRoundLedger,
	InMemoryExecutionSignalInbox,
	lifecycleEventSchema,
	type ExecutionSecurityContext,
	type LifecycleEvent,
	type StepExecutionRequest,
} from '@n8n/engine';
import type { BinaryDataService } from 'n8n-core';

import { DataPlaneAgentStepExecutor } from '../dp-agent-step-executor';
import {
	EngineV2DurableAgentHost,
	InMemorySnapshotBlobStore,
	type RedactionGuard,
} from '../engine-v2-durable-agent-host';
import {
	BinaryDataSnapshotBlobStore,
	DefaultAgentRedactionGuard,
	DurableAgentRoundLedger,
	DurableExecutionSignalInbox,
	EngineV2AgentStepExecutorAdapter,
} from '../production-agent-adapters';

const securityContext: ExecutionSecurityContext = {
	actor: { kind: 'user', id: 'user-1', tenantId: 'tenant-1' },
	authMethod: 'session',
	projectId: 'proj-1',
	redactionFloor: { policyId: 'pii-floor', version: '1.0.0' },
	trustSource: 'cp-sts',
};

const maskingRedactionGuard: RedactionGuard = {
	redact<T>(value: T): T {
		const raw = JSON.stringify(value).replaceAll('SECRET_TOKEN', '[REDACTED]');
		return JSON.parse(raw) as T;
	},
};

describe('DataPlaneAgentStepExecutor', () => {
	it('redacts payloads before blob storage and ephemeral stream emission', async () => {
		const roundLedger = new AgentRoundLedger();
		const signalInbox = new InMemoryExecutionSignalInbox();
		const blobStore = new InMemorySnapshotBlobStore();
		const emitted: LifecycleEvent[] = [];

		const executor = new DataPlaneAgentStepExecutor({
			roundLedger,
			signalInbox,
			blobStore,
			redactionGuard: maskingRedactionGuard,
			emitLifecycleEvent: (event) => emitted.push(event),
			clock: () => '2026-11-29T14:25:00.000Z',
		});

		const driver: RoundModelDriver = {
			async generateRound() {
				return {
					textChunks: ['Found key: SECRET_TOKEN'],
					plannedActions: [],
				};
			},
		};

		const result = await executor.executeRound({
			executionId: 'exec-dp-1',
			stepId: 'step-agent-1',
			nodeId: 'node-agent',
			nodeName: 'Support Agent',
			iteration: 0,
			config: { agentId: 'support-agent', maxRounds: 5 },
			securityContext,
			initialSequence: 0,
			incomingPrompt: 'Lookup token',
			modelDriver: driver,
		});

		expect(result.status).toBe('completed');
		expect(roundLedger.list('exec-dp-1', 'step-agent-1')).toHaveLength(1);

		// Verify every emitted event parses against Engine v2's lifecycleEventSchema and is redacted
		expect(emitted.length).toBeGreaterThanOrEqual(3);
		for (const evt of emitted) {
			expect(lifecycleEventSchema.parse(evt)).toEqual(evt);
			expect(JSON.stringify(evt)).not.toContain('SECRET_TOKEN');
		}

		// Verify offloaded snapshot blob is redacted before write
		const rawBlob = await blobStore.read(result.roundState.snapshotRef);
		expect(rawBlob).not.toContain('SECRET_TOKEN');
		expect(rawBlob).toContain('[REDACTED]');
	});

	it('fails closed when redaction guard throws', async () => {
		const executor = new DataPlaneAgentStepExecutor({
			roundLedger: new AgentRoundLedger(),
			signalInbox: new InMemoryExecutionSignalInbox(),
			blobStore: new InMemorySnapshotBlobStore(),
			redactionGuard: {
				redact() {
					throw new Error('Redaction policy unavailable');
				},
			},
			emitLifecycleEvent: () => {},
		});

		await expect(
			executor.executeRound({
				executionId: 'exec-dp-fail',
				stepId: 'step-agent-1',
				nodeId: 'node-agent',
				nodeName: 'Support Agent',
				iteration: 0,
				config: { agentId: 'support-agent', maxRounds: 3 },
				securityContext,
				initialSequence: 0,
				incomingPrompt: 'Hi',
				modelDriver: {
					async generateRound() {
						return { textChunks: ['hi'], plannedActions: [] };
					},
				},
			}),
		).rejects.toThrow(/Redaction policy unavailable/);
	});

	it('enforces maxRounds ceiling', async () => {
		const roundLedger = new AgentRoundLedger();
		const executor = new DataPlaneAgentStepExecutor({
			roundLedger,
			signalInbox: new InMemoryExecutionSignalInbox(),
			blobStore: new InMemorySnapshotBlobStore(),
			redactionGuard: maskingRedactionGuard,
			emitLifecycleEvent: () => {},
			clock: () => '2026-11-29T14:25:00.000Z',
		});

		const driver: RoundModelDriver = {
			async generateRound() {
				return {
					textChunks: ['looping'],
					plannedActions: [
						{
							actionId: 'act-1',
							target: { kind: 'tool', toolName: 'ping', backend: 'code', toolCallId: 'tc-1' },
							input: {},
						},
					],
				};
			},
		};

		await executor.executeRound({
			executionId: 'exec-dp-cap',
			stepId: 'step-agent-1',
			nodeId: 'node-agent',
			nodeName: 'Support Agent',
			iteration: 0,
			config: { agentId: 'support-agent', maxRounds: 1 },
			securityContext,
			initialSequence: 0,
			incomingPrompt: 'Ping',
			modelDriver: driver,
		});

		await expect(
			executor.executeRound({
				executionId: 'exec-dp-cap',
				stepId: 'step-agent-1',
				nodeId: 'node-agent',
				nodeName: 'Support Agent',
				iteration: 0,
				config: { agentId: 'support-agent', maxRounds: 1 },
				securityContext,
				initialSequence: 4,
				modelDriver: driver,
			}),
		).rejects.toThrow(/exceeded maxRounds \(1\)/);
	});

	it('DefaultAgentRedactionGuard redacts sensitive keys and secrets', () => {
		const guard = new DefaultAgentRedactionGuard();
		const redacted = guard.redact(
			{
				apiKey: 'sk-live-secret-1234567890',
				note: 'Authorization: Bearer top-secret-token-value',
				safe: 'hello',
			},
			securityContext,
		);

		expect(JSON.stringify(redacted)).not.toContain('sk-live-secret-1234567890');
		expect(JSON.stringify(redacted)).not.toContain('top-secret-token-value');
		expect(redacted.safe).toBe('hello');
	});

	it('BinaryDataSnapshotBlobStore persists via BinaryDataService with dynamic TTL', async () => {
		const storedBuffers = new Map<string, Buffer>();
		const binaryDataService = {
			store: vi.fn(async (_loc, buf: Buffer, meta: { mimeType?: string }) => {
				const id = `filesystem:snap-${storedBuffers.size + 1}`;
				storedBuffers.set(id, Buffer.from(buf));
				return { id, data: 'filesystem', mimeType: meta.mimeType ?? 'application/json' };
			}),
			getAsBuffer: vi.fn(async (binaryData: { id?: string }) => {
				const buf = storedBuffers.get(binaryData.id ?? '');
				if (!buf) throw new Error('missing');
				return buf;
			}),
		} as unknown as BinaryDataService;

		const fixedNow = Date.parse('2026-11-30T12:00:00.000Z');
		const blobStore = new BinaryDataSnapshotBlobStore(binaryDataService, {
			ttlMs: 3_600_000,
			clock: () => fixedNow,
		});

		const ref = await blobStore.offload('{"round":0}', 'application/json');
		expect(ref.expiresAt).toBe('2026-11-30T13:00:00.000Z');
		expect(ref.expiresAt).not.toBe('2026-12-06T00:00:00.000Z');
		expect(await blobStore.read(ref)).toBe('{"round":0}');
	});

	it('EngineV2AgentStepExecutorAdapter delegates execute() to DataPlaneAgentStepExecutor', async () => {
		const persistedRounds: string[] = [];
		const dpAgentExecutor = new DataPlaneAgentStepExecutor({
			roundLedger: new DurableAgentRoundLedger({
				saveRound: (entry) => persistedRounds.push(`${entry.executionId}:${entry.round}`),
			}),
			signalInbox: new DurableExecutionSignalInbox(),
			blobStore: new InMemorySnapshotBlobStore(),
			redactionGuard: new DefaultAgentRedactionGuard(),
			emitLifecycleEvent: () => {},
		});

		const adapter = new EngineV2AgentStepExecutorAdapter({
			dpAgentExecutor,
			resolveModelDriver: () => ({
				async generateRound() {
					return {
						textChunks: ['Done with task'],
						plannedActions: [],
					};
				},
			}),
		});

		const request = {
			node: {
				id: 'agent-node-1',
				name: 'Ops Agent',
				type: 'agent',
				config: { agentId: 'ops-agent', maxRounds: 3 },
			},
			inputs: [[{ json: { prompt: 'Run health check' } }]],
			inputSources: [[]],
			context: {
				executionId: 'exec-adapter-1',
				stepId: 'step-adapter-1',
				workflowId: 'wf-1',
				mode: 'regular',
				iteration: 0,
				callerContext: { securityContext },
				responseExpectation: 'none',
			},
			respond: { send: vi.fn() },
		} as unknown as StepExecutionRequest;

		const result = await adapter.execute(request);
		expect(result.outputs).toBeDefined();
		expect(persistedRounds).toEqual(['exec-adapter-1:0']);
	});

	it('EngineV2DurableAgentHost.ackSignals fallback preserves concurrent unacked signals', async () => {
		const pending = [
			{
				signalId: 'sig-1',
				executionId: 'exec-1',
				stepId: 'step-1',
				signalSeq: 0,
				kind: 'prompt' as const,
				idempotencyKey: 'k1',
				securityContext,
				payload: { kind: 'inline' as const, value: 'first', bytes: 7, redacted: true as const },
				createdAt: '2026-11-30T10:00:00.000Z',
			},
			{
				signalId: 'sig-2',
				executionId: 'exec-1',
				stepId: 'step-1',
				signalSeq: 1,
				kind: 'prompt' as const,
				idempotencyKey: 'k2',
				securityContext,
				payload: { kind: 'inline' as const, value: 'second', bytes: 8, redacted: true as const },
				createdAt: '2026-11-30T10:00:01.000Z',
			},
		];
		const legacyInbox = {
			enqueue: vi.fn(),
			peekPending: () => [...pending],
			drainPending: () => pending.splice(0, pending.length),
		};
		const host = new EngineV2DurableAgentHost({
			executionId: 'exec-1',
			stepId: 'step-1',
			nodeId: 'n1',
			nodeName: 'Agent',
			iteration: 0,
			inlinePayloadLimitBytes: 16 * 1024,
			securityContext,
			redactionGuard: new DefaultAgentRedactionGuard(),
			blobStore: new InMemorySnapshotBlobStore(),
			signalInbox: legacyInbox as never,
			emitLifecycleEvent: vi.fn(),
		});

		await host.ackSignals('exec-1', 'step-1', ['sig-1']);
		const remaining = await host.peekSignals('exec-1', 'step-1');
		expect(remaining.map((s) => s.signalId)).toEqual(['sig-2']);
	});
});
