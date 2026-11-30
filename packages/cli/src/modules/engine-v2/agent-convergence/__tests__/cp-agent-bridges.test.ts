import { describe, expect, it } from 'vitest';
import type { AgentStepRoundState, ExecutionSecurityContext, LifecycleEvent } from '@n8n/engine';

import {
	ControlPlaneAgentLedgerBridge,
	ControlPlaneAgentSseBridge,
	type AgentExecutionEventEnvelope,
	type AgentExecutionLedgerEntry,
} from '../index';

const securityContext: ExecutionSecurityContext = {
	actor: { kind: 'user', id: 'user-owner', tenantId: 'tenant-1' },
	authMethod: 'session',
	projectId: 'proj-1',
	redactionFloor: { policyId: 'default-redaction', version: '1.0.0' },
	trustSource: 'cp-sts',
};

describe('ControlPlaneAgentSseBridge', () => {
	it('translates ephemeral step:stream-chunk to SSE frame and ignores non-stream events', () => {
		const bridge = new ControlPlaneAgentSseBridge({
			beforeStreamChunkPush({ viewerUserId, chunk }) {
				if (viewerUserId === 'viewer-blocked') {
					return { allow: false };
				}
				return { allow: true, payload: chunk.payload };
			},
		});

		const streamEvent: LifecycleEvent = {
			type: 'step:stream-chunk',
			executionId: 'exec-1',
			stepId: 'step-1',
			nodeId: 'node-agent',
			nodeName: 'Agent',
			iteration: 0,
			at: '2026-11-29T14:30:00.000Z',
			ephemeral: true,
			round: 0,
			sequence: 2,
			chunkType: 'text-delta',
			payload: { text: 'Hello' },
		};

		const nonStreamEvent: LifecycleEvent = {
			type: 'step:started',
			executionId: 'exec-1',
			stepId: 'step-1',
			nodeId: 'node-agent',
			nodeName: 'Agent',
			iteration: 0,
			at: '2026-11-29T14:30:00.000Z',
		};

		expect(bridge.toSseFrame(nonStreamEvent, 'viewer-1', securityContext)).toBeNull();
		expect(bridge.toSseFrame(streamEvent, 'viewer-blocked', securityContext)).toBeNull();

		const frame = bridge.toSseFrame(streamEvent, 'viewer-1', securityContext);
		expect(frame).not.toBeNull();
		expect(frame?.id).toBe('exec-1:step-1:2');
		expect(frame?.event).toBe('text-delta');

		const wire = bridge.formatSseWireFrame(frame!);
		expect(wire).toContain('id: exec-1:step-1:2\n');
		expect(wire).toContain('event: text-delta\n');
		expect(wire).toContain('"text":"Hello"');
	});
});

describe('ControlPlaneAgentLedgerBridge', () => {
	it('emits ExecutionEventEnvelope and G&O execution_ledger entry with executionKind agent_run', () => {
		const envelopes: AgentExecutionEventEnvelope[] = [];
		const ledgerEntries: AgentExecutionLedgerEntry[] = [];

		const bridge = new ControlPlaneAgentLedgerBridge({
			recordEnvelope: (e) => envelopes.push(e),
			recordLedgerEntry: (l) => ledgerEntries.push(l),
		});

		const roundState: AgentStepRoundState = {
			executionId: 'exec-1',
			stepId: 'step-agent',
			round: 1,
			status: 'completed',
			snapshotRef: {
				uri: 'abs://engine-v2/round-1.json',
				sha256: 'sha1',
				bytes: 256,
				contentType: 'application/json',
				expiresAt: '2026-12-06T00:00:00.000Z',
				redacted: true,
			},
			turnDelta: { kind: 'inline', value: { round: 1 }, bytes: 11, redacted: true },
			spawnedActionIds: [],
			recordedAt: '2026-11-29T14:30:05.000Z',
		};

		const { envelope, ledgerEntry } = bridge.onRoundPersisted(roundState, securityContext);

		expect(envelopes).toHaveLength(1);
		expect(ledgerEntries).toHaveLength(1);
		expect(envelope.executionKind).toBe('agent_run');
		expect(envelope.securityContext).toEqual(securityContext);
		expect(ledgerEntry).toEqual({
			executionId: 'exec-1',
			entityType: 'agent',
			executionKind: 'agent_run',
			projectId: 'proj-1',
			actorId: 'user-owner',
			status: 'completed',
			roundCount: 2,
			latestSnapshotUri: 'abs://engine-v2/round-1.json',
			recordedAt: '2026-11-29T14:30:05.000Z',
		});
	});
});
