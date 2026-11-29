import {
	type BoundedTelemetryExporter,
	TelemetrySpineDispatcher,
} from '../bounded-telemetry-exporter';
import type {
	ExecutionEventEnvelope,
	ExecutionSecurityContext,
} from '../execution-event-envelope.types';
import { TelemetryRedactionGate } from '../telemetry-redaction-gate.service';

const securityContext: ExecutionSecurityContext = {
	actor: { id: 'user-7', kind: 'user' },
	authMethod: 'session',
	projectId: 'proj-sec',
	redactionFloor: { policyId: 'strict-pii', version: '2' },
	trustSource: 'local',
};

function makeEnvelope(overrides: Partial<ExecutionEventEnvelope> = {}): ExecutionEventEnvelope {
	return {
		eventId: 'evt-1',
		cursor: 'cur-1',
		executionId: 'exec-1',
		executionKind: 'workflow_v2',
		status: 'completed',
		timestamp: '2026-11-29T12:30:00.000Z',
		securityContext,
		payload: {
			kind: 'inline',
			value: { workflowId: 'wf-1', secret: 'raw-token' },
			bytes: 64,
			redacted: true,
		},
		...overrides,
	};
}

describe('TelemetryRedactionGate & TelemetrySpineDispatcher', () => {
	it('fails closed on unredacted payloads, oversized inline payloads, and redaction hook errors', () => {
		const gate = new TelemetryRedactionGate();

		// Unredacted inline payload (runtime violation)
		const unredacted = makeEnvelope({
			payload: {
				kind: 'inline',
				value: { leak: 'yes' },
				bytes: 32,
				redacted: false as unknown as true,
			},
		});
		expect(gate.verifyAndRedact(unredacted)).toEqual({
			accepted: false,
			reason: 'unredacted-payload',
		});

		// Oversized inline payload
		const oversized = makeEnvelope({
			payload: {
				kind: 'inline',
				value: { big: 'x' },
				bytes: 100_000,
				redacted: true,
			},
		});
		expect(gate.verifyAndRedact(oversized, { maxInlineBytes: 65_536 })).toEqual({
			accepted: false,
			reason: 'inline-bytes-exceeded',
		});

		// Hook throws -> fail closed
		gate.setRedactionHook({
			redact: () => {
				throw new Error('policy engine crashed');
			},
		});
		expect(gate.verifyAndRedact(makeEnvelope())).toEqual({
			accepted: false,
			reason: 'redaction-hook-error',
		});
	});

	it('applies redaction hook, enforces bounded queue caps, and isolates failing exporters', async () => {
		const gate = new TelemetryRedactionGate();
		gate.setRedactionHook({
			redact: (payload) => ({ ...payload, secret: '[REDACTED]' }),
		});

		const dispatcher = new TelemetrySpineDispatcher(gate);
		const insightsBatches: ExecutionEventEnvelope[][] = [];

		const failingOtel: BoundedTelemetryExporter = {
			name: 'otel',
			kind: 'otel',
			exportBatch: async () => {
				throw new Error('collector unreachable');
			},
		};
		const insightsExporter: BoundedTelemetryExporter = {
			name: 'insights',
			kind: 'insights',
			exportBatch: async (events) => {
				insightsBatches.push([...events]);
			},
		};
		const externalCloudExporter: BoundedTelemetryExporter = {
			name: 'external-diagnostics',
			kind: 'langtracer',
			requiresDiagnostics: true,
			exportBatch: async () => {},
		};

		const otelQueue = dispatcher.registerExporter(failingOtel, { maxQueuedEvents: 2 });
		const insightsQueue = dispatcher.registerExporter(insightsExporter, { maxQueuedEvents: 2 });
		const externalQueue = dispatcher.registerExporter(externalCloudExporter, {
			maxQueuedEvents: 2,
		});

		// Dispatch 3 events with N8N_DIAGNOSTICS_ENABLED=false -> 3rd dropped by maxQueuedEvents=2
		const summary = dispatcher.dispatch(
			[
				makeEnvelope({ eventId: 'e1' }),
				makeEnvelope({ eventId: 'e2' }),
				makeEnvelope({ eventId: 'e3' }),
			],
			{ diagnosticsEnabled: false },
		);

		expect(summary.accepted).toBe(3);
		expect(summary.rejectedByGate).toBe(0);
		expect(summary.enqueuedByExporter['insights']).toBe(2);
		expect(summary.droppedByExporter['insights']).toBe(1);
		expect(summary.enqueuedByExporter['external-diagnostics']).toBe(0);

		const flushed = await dispatcher.flushAll();
		expect(flushed['otel']).toBe(0);
		expect(flushed['insights']).toBe(2);
		expect(otelQueue.getStats().failedBatches).toBe(1);
		expect(insightsQueue.getStats().exportedEvents).toBe(2);
		expect(externalQueue.getStats().exportedEvents).toBe(0);

		// Verify redaction hook scrubbed payload before export
		expect(insightsBatches[0][0].payload).toEqual(
			expect.objectContaining({
				kind: 'inline',
				value: expect.objectContaining({ secret: '[REDACTED]' }),
				redacted: true,
			}),
		);
	});
});
