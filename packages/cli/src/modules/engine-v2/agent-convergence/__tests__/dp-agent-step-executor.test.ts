import { describe, expect, it } from 'vitest';
import type { RoundModelDriver } from '@n8n/agents';
import {
	AgentRoundLedger,
	InMemoryExecutionSignalInbox,
	lifecycleEventSchema,
	type ExecutionSecurityContext,
	type LifecycleEvent,
} from '@n8n/engine';

import { DataPlaneAgentStepExecutor } from '../dp-agent-step-executor';
import { InMemorySnapshotBlobStore, type RedactionGuard } from '../engine-v2-durable-agent-host';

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
});
