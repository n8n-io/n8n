import type { Logger } from '@n8n/backend-common';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { AgentStepRoundState, ExecutionSecurityContext, LifecycleEvent } from '@n8n/engine';

import { PublicExecutionPushHooksService } from '@/hooks-api/v2/public-execution-push-hooks.service';
import type { Push } from '@/push';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import { EngineLifecycleEventPushRelay } from '../../lifecycle-events/engine-lifecycle-event-push-relay';
import {
	ControlPlaneAgentLedgerBridge,
	ControlPlaneAgentSseBridge,
	DefaultStreamChunkViewerFilter,
	type AgentExecutionEventEnvelope,
	type AgentExecutionLedgerEntry,
	type AgentSseFrame,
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

	it('resumes cursor sequence monotonically across restarts via AgentLedgerCursorStore', () => {
		let persistedSeq = 41;
		const cursorStore = {
			loadCursorSeq: () => persistedSeq,
			saveCursorSeq: (seq: number) => {
				persistedSeq = seq;
			},
		};
		const sink = {
			recordEnvelope: vi.fn(),
			recordLedgerEntry: vi.fn(),
		};

		const bridge = new ControlPlaneAgentLedgerBridge(sink, cursorStore);
		const result = bridge.onRoundPersisted(
			{
				executionId: 'exec-restart',
				stepId: 'step-1',
				round: 0,
				status: 'running',
				snapshotRef: {
					uri: 'binary-data://filesystem:snap-1',
					sha256: 'sha256-1',
					bytes: 64,
					contentType: 'application/json',
					expiresAt: '2026-12-07T00:00:00.000Z',
					redacted: true,
				},
				turnDelta: { kind: 'inline', value: { round: 0 }, bytes: 11, redacted: true },
				spawnedActionIds: [],
				recordedAt: '2026-11-30T10:00:00.000Z',
			},
			securityContext,
		);

		expect(result.envelope.cursor).toBe('agent:000000000042');
		expect(persistedSeq).toBe(42);
		expect(bridge.getCursorSeq()).toBe(42);
	});
});

describe('EngineLifecycleEventPushRelay agent SSE forwarding & EngineV2PushRegistry', () => {
	it('forwards redacted step:stream-chunk events via ControlPlaneAgentSseBridge and fails closed without securityContext', () => {
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		const push = mock<Push>();
		const registry = new EngineV2PushRegistry();
		const pushHooks = new PublicExecutionPushHooksService(logger);
		const relay = new EngineLifecycleEventPushRelay(registry, push, logger, pushHooks);

		const received: Array<{ frame: AgentSseFrame; wire: string }> = [];
		relay.subscribeAgentStream('exec-sse-1', (frame, wire) => {
			received.push({ frame, wire });
		});

		registry.register('exec-sse-1', {
			pushRef: 'push-1',
			userId: 'user-owner',
			workflowId: 'wf-1',
			securityContext,
		});

		relay.relay([
			{
				type: 'step:stream-chunk',
				executionId: 'exec-sse-1',
				stepId: 'step-agent',
				nodeId: 'node-agent',
				nodeName: 'Agent',
				iteration: 0,
				at: '2026-11-30T12:00:00.000Z',
				ephemeral: true,
				round: 0,
				sequence: 1,
				chunkType: 'text-delta',
				payload: { text: 'Bearer secret-token-value', apiKey: 'sk-live-1234567890' },
			},
		]);

		expect(received).toHaveLength(1);
		expect(received[0].frame.id).toBe('exec-sse-1:step-agent:1');
		expect(received[0].wire).not.toContain('secret-token-value');
		expect(received[0].wire).not.toContain('sk-live-1234567890');

		// Session without securityContext must fail closed
		const unauthReceived: AgentSseFrame[] = [];
		relay.subscribeAgentStream('exec-sse-no-ctx', (frame) => unauthReceived.push(frame));
		registry.register('exec-sse-no-ctx', {
			pushRef: 'push-2',
			userId: 'user-owner',
			workflowId: 'wf-1',
		});
		relay.relay([
			{
				type: 'step:stream-chunk',
				executionId: 'exec-sse-no-ctx',
				stepId: 'step-agent',
				nodeId: 'node-agent',
				nodeName: 'Agent',
				iteration: 0,
				at: '2026-11-30T12:00:00.000Z',
				ephemeral: true,
				round: 0,
				sequence: 1,
				chunkType: 'text-delta',
				payload: { text: 'should not leak' },
			},
		]);
		expect(unauthReceived).toHaveLength(0);

		// DefaultStreamChunkViewerFilter rejects anonymous actors
		const filter = new DefaultStreamChunkViewerFilter();
		const anonDecision = filter.beforeStreamChunkPush({
			viewerUserId: 'viewer-1',
			securityContext: {
				...securityContext,
				actor: { kind: 'anonymous', id: 'anon' },
			},
			chunk: {
				type: 'step:stream-chunk',
				executionId: 'exec-sse-1',
				stepId: 'step-agent',
				nodeId: 'node-agent',
				nodeName: 'Agent',
				iteration: 0,
				at: '2026-11-30T12:00:00.000Z',
				ephemeral: true,
				round: 0,
				sequence: 1,
				chunkType: 'text-delta',
				payload: { text: 'blocked' },
			},
		});
		expect(anonDecision).toEqual({ allow: false });
	});

	it('EngineV2PushRegistry.register() releases an existing session before overwriting', () => {
		const registry = new EngineV2PushRegistry();
		const ended: string[] = [];
		registry.onSessionEnd((id) => ended.push(id));

		registry.register('exec-dup', {
			pushRef: 'push-old',
			userId: 'u1',
			workflowId: 'wf-1',
			start: undefined,
			trigger: undefined,
		});
		const oldSession = registry.get('exec-dup')!;
		expect(oldSession.released).toBe(false);

		registry.register('exec-dup', {
			pushRef: 'push-new',
			userId: 'u1',
			workflowId: 'wf-1',
			start: undefined,
			trigger: undefined,
		});

		expect(oldSession.released).toBe(true);
		expect(ended).toEqual(['exec-dup']);
		expect(registry.get('exec-dup')?.pushRef).toBe('push-new');
		expect(registry.get('exec-dup')?.released).toBe(false);
	});
});
