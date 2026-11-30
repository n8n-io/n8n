import {
	BoundedExporterQueue,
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

	it('scrubs default inline payloads, blob_ref URIs, envelope metadata, and enforces actual byte sizes', () => {
		const gate = new TelemetryRedactionGate();

		const inlineResult = gate.verifyAndRedact(
			makeEnvelope({
				payload: {
					kind: 'inline',
					value: {
						apiKey: 'sk-proj-1234567890abcdef1234567890abcdef',
						prompt: 'Email bob@acme.com',
					},
					bytes: 12,
					redacted: true,
				},
			}),
		);
		expect(inlineResult.accepted).toBe(true);
		if (inlineResult.accepted && inlineResult.envelope.payload.kind === 'inline') {
			const serialized = JSON.stringify(inlineResult.envelope.payload.value);
			expect(serialized).not.toContain('sk-proj-1234567890abcdef1234567890abcdef');
			expect(serialized).not.toContain('bob@acme.com');
		}

		// Spoofed small byte count with huge payload -> rejected
		const spoofed = gate.verifyAndRedact(
			makeEnvelope({
				payload: {
					kind: 'inline',
					value: { dump: 'X'.repeat(100_000) },
					bytes: 10,
					redacted: true,
				},
			}),
			{ maxInlineBytes: 65_536 },
		);
		expect(spoofed).toEqual({ accepted: false, reason: 'inline-bytes-exceeded' });

		// Circular payload -> fail closed
		const circular: Record<string, unknown> = { ok: true };
		circular.self = circular;
		expect(
			gate.verifyAndRedact(
				makeEnvelope({
					payload: { kind: 'inline', value: circular, bytes: 16, redacted: true },
				}),
			),
		).toEqual({ accepted: false, reason: 'redaction-hook-error' });

		// blob_ref URI query params & envelope metadata scrubbed
		const blobResult = gate.verifyAndRedact(
			makeEnvelope({
				executionId: 'exec-Bearer-sk-live-secret',
				payload: {
					kind: 'blob_ref',
					ref: {
						uri: 'https://s3.amazonaws.com/bucket/trace.json?X-Amz-Signature=RAW_SIG&token=inv-777',
						sha256: 'abc',
						bytes: 1024,
						contentType: 'application/json',
						expiresAt: '2026-12-01T00:00:00.000Z',
						redacted: true,
					},
				},
			}),
		);
		expect(blobResult.accepted).toBe(true);
		if (blobResult.accepted && blobResult.envelope.payload.kind === 'blob_ref') {
			expect(blobResult.envelope.payload.ref.uri).not.toContain('RAW_SIG');
			expect(blobResult.envelope.payload.ref.uri).not.toContain('inv-777');
			expect(blobResult.envelope.executionId).not.toContain('sk-live-secret');
		}

		// Non-HTTP(S) blob_ref URI (userinfo, query, fragment) & status/securityContext metadata scrubbed
		const s3BlobResult = gate.verifyAndRedact(
			makeEnvelope({
				status: 'failed: Bearer sk-live-status-secret-9999',
				securityContext: {
					...securityContext,
					actor: { id: 'sk-proj-actor-secret-1234567890', kind: 'user' },
					projectId: 'proj-ghp_1234567890abcdef1234567890',
				},
				payload: {
					kind: 'blob_ref',
					ref: {
						uri: 's3://my_secret_userinfo@bucket/path/file.json?X-Amz-Signature=deadbeef9999&sig=topsecret#fragSecret123',
						sha256: 'a'.repeat(64),
						bytes: 100,
						contentType: 'application/json',
						expiresAt: '2026-12-01T00:00:00.000Z',
						redacted: true,
					},
				},
			}),
		);
		expect(s3BlobResult.accepted).toBe(true);
		if (s3BlobResult.accepted) {
			const serialized = JSON.stringify(s3BlobResult.envelope);
			expect(serialized).not.toContain('my_secret_userinfo');
			expect(serialized).not.toContain('deadbeef9999');
			expect(serialized).not.toContain('topsecret');
			expect(serialized).not.toContain('fragSecret123');
			expect(serialized).not.toContain('sk-live-status-secret-9999');
			expect(serialized).not.toContain('sk-proj-actor-secret-1234567890');
			expect(serialized).not.toContain('ghp_1234567890abcdef1234567890');
		}
	});

	it('retries metering batches on transient failure and bounds hung exporters during flushAll()', async () => {
		const gate = new TelemetryRedactionGate();
		const dispatcher = new TelemetrySpineDispatcher(gate);

		let meteringCalls = 0;
		const meteringExporter: BoundedTelemetryExporter = {
			name: 'billing-metering',
			kind: 'metering',
			exportBatch: async () => {
				meteringCalls += 1;
				if (meteringCalls === 1) {
					throw new Error('HTTP 429 Too Many Requests');
				}
			},
		};
		const hungExporter: BoundedTelemetryExporter = {
			name: 'hung-sink',
			kind: 'insights',
			exportBatch: () => new Promise<void>(() => {}),
		};

		const meteringQueue = dispatcher.registerExporter(meteringExporter, {
			maxQueuedEvents: 10,
			maxBatchSize: 5,
		});
		dispatcher.registerExporter(hungExporter, { exportTimeoutMs: 20 });

		dispatcher.dispatch([makeEnvelope({ eventId: 'b1' }), makeEnvelope({ eventId: 'b2' })], {
			diagnosticsEnabled: true,
		});

		const firstFlush = await dispatcher.flushAll({ timeoutMs: 20 });
		expect(firstFlush['billing-metering']).toBe(2);
		expect(firstFlush['hung-sink']).toBe(0);
		expect(meteringQueue.getStats().droppedEvents).toBe(0);
		expect(meteringQueue.getStats().exportedEvents).toBe(2);
	});

	it('allows realistic 80ms exports under default timeout, rejects NaN caps, and retains metering retries under concurrent flushOnce()', async () => {
		const slowQueue = new BoundedExporterQueue(
			{
				name: 'otel-slow',
				tier: 'best-effort',
				exportBatch: async (batch) => {
					await new Promise((r) => setTimeout(r, 80));
					return batch.length;
				},
			},
			{ maxEvents: 10, maxBytes: 100_000, maxRetries: 1 },
		);
		slowQueue.enqueue(makeEnvelope({ eventId: 'slow-1' }));
		expect(await slowQueue.flushOnce()).toBe(1);

		const nanQueue = new BoundedExporterQueue(
			{
				name: 'nan-exporter',
				kind: 'otel',
				exportBatch: vi.fn().mockResolvedValue(undefined),
			},
			{ maxQueuedEvents: Number.NaN, maxQueuedBytes: Number.NaN },
		);
		expect(nanQueue.enqueue(makeEnvelope({ eventId: 'nan-1' }))).toBe(false);

		let rejectFirst!: (err: Error) => void;
		let calls = 0;
		const concurrentQueue = new BoundedExporterQueue(
			{
				name: 'metering-concurrent',
				kind: 'metering',
				exportBatch: vi.fn().mockImplementation(async () => {
					calls += 1;
					if (calls === 1) {
						return await new Promise<void>((_, reject) => {
							rejectFirst = reject;
						});
					}
				}),
			},
			{ maxQueuedEvents: 2, maxBatchSize: 1, maxRetries: 2 },
		);
		concurrentQueue.enqueue(makeEnvelope({ eventId: 'm1' }));
		concurrentQueue.enqueue(makeEnvelope({ eventId: 'm2' }));
		const f1 = concurrentQueue.flushOnce();
		const f2 = concurrentQueue.flushOnce();
		concurrentQueue.enqueue(makeEnvelope({ eventId: 'm3' }));
		concurrentQueue.enqueue(makeEnvelope({ eventId: 'm4' }));
		rejectFirst(new Error('transient'));
		await Promise.all([f1, f2]);

		expect(concurrentQueue.stats().droppedEvents).toBe(0);
	});

	it('tracks per-reason drop counters in TelemetryRedactionGate.getDropStats() for oversized, circular, unredacted, and hook errors', () => {
		const gate = new TelemetryRedactionGate();

		// 1. Oversized (>32 KB)
		const oversized = gate.verifyAndRedact(
			makeEnvelope({
				payload: { kind: 'inline', value: { big: 'x'.repeat(40_000) }, bytes: 0, redacted: true },
			}),
			{ maxInlineBytes: 32 * 1024 },
		);
		expect(oversized.accepted).toBe(false);

		// 2. Circular payload
		const circularObj: Record<string, unknown> = { ok: true };
		circularObj.self = circularObj;
		const circular = gate.verifyAndRedact(
			makeEnvelope({
				payload: { kind: 'inline', value: circularObj, bytes: 0, redacted: true },
			}),
		);
		expect(circular.accepted).toBe(false);

		// 3. Unredacted payload
		const unredacted = gate.verifyAndRedact(
			makeEnvelope({
				payload: {
					kind: 'inline',
					value: { ok: true },
					bytes: 16,
					redacted: false as unknown as true,
				},
			}),
		);
		expect(unredacted.accepted).toBe(false);

		// 4. Redaction hook error
		gate.setRedactionHook({
			redact: () => {
				throw new Error('boom');
			},
		});
		const hookErr = gate.verifyAndRedact(makeEnvelope());
		expect(hookErr.accepted).toBe(false);

		expect(gate.getDropStats()).toEqual({
			totalDropped: 4,
			oversized: 1,
			circular: 1,
			unredacted: 1,
			redactionError: 1,
		});
	});
});
