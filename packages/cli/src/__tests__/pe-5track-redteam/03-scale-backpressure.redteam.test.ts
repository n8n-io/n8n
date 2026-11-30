import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import {
	BackpressureAdmittance,
	BoundedReconciliationGuard,
	boundPayload,
	encodeBoundedWebhookResponse,
	PayloadTooLargeError,
	resolveBoundedPayload,
	type PayloadBlobStore,
	type PayloadRedactor,
} from '@n8n/engine';

import { StartExecutionService } from '../../../../@n8n/engine/src/execution/start-execution.service';

import { DegradedBootState } from '@/degraded-boot.state';
import { createDegradedModeMiddleware } from '@/middlewares/degraded-mode.middleware';
import { WorkerBackpressureGuard } from '@/scaling/worker-backpressure-guard';

import {
	evaluateScaleSlo,
	SCALE_5X_10X_PROFILES,
} from '../../../../quality/environments/containers/nfq/scale-5x-10x.profile';

const REPO_ROOT = resolve(__dirname, '../../../../..');

const passthroughRedactor: PayloadRedactor = {
	redact: <T>(v: T): T => v,
};

function makeMemoryBlobStore() {
	const blobs = new Map<string, Buffer>();
	let seq = 0;
	const store: PayloadBlobStore & { blobs: Map<string, Buffer> } = {
		blobs,
		put: async ({ body, sha256, contentType, ttlSeconds }) => {
			seq += 1;
			const uri = `blob://redteam/obj-${seq}`;
			blobs.set(uri, Buffer.from(body));
			return {
				uri,
				sha256,
				bytes: body.byteLength,
				contentType,
				expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
			};
		},
		get: async (uri) => {
			const buf = blobs.get(uri);
			if (!buf) throw new Error(`Blob not found: ${uri}`);
			return buf;
		},
	};
	return store;
}

function invokeDegradedMiddleware(state: DegradedBootState, path: string, retryAfterSeconds = 30) {
	const middleware = createDegradedModeMiddleware(state, retryAfterSeconds);
	let statusCode = 200;
	let body: unknown;
	const headers: Record<string, string> = {};
	const next = vi.fn();
	const res = {
		setHeader: (k: string, v: string) => {
			headers[k] = v;
		},
		status: (code: number) => {
			statusCode = code;
			return res;
		},
		json: (payload: unknown) => {
			body = payload;
			return res;
		},
	} as unknown as Response;

	middleware({ path } as Request, res, next);
	return { statusCode, body, headers, nextCalled: next.mock.calls.length > 0 };
}

describe('Track 3 Red Team — Scale & Backpressure Adversarial Audit (RED Invariants)', () => {
	describe('1. Wiring Reality vs. Theatre', () => {
		it('P1 WIRING: production Engine v2 entrypoints must wire BackpressureAdmittance instead of AllowAllAdmittance', () => {
			const cliRuntimeSrc = readFileSync(
				resolve(REPO_ROOT, 'packages/cli/src/modules/engine-v2/engine-v2.runtime.ts'),
				'utf8',
			);
			const standaloneServeSrc = readFileSync(
				resolve(REPO_ROOT, 'packages/@n8n/engine/src/serve.ts'),
				'utf8',
			);

			expect(cliRuntimeSrc).not.toContain('admittance: new AllowAllAdmittance()');
			expect(cliRuntimeSrc).toContain('BackpressureAdmittance');

			expect(standaloneServeSrc).not.toContain('admittance: new AllowAllAdmittance()');
			expect(standaloneServeSrc).toContain('BackpressureAdmittance');
		});

		it('P1 WIRING: StartExecutionService.start() must pass estimatedPayloadBytes so oversized requests fail closed with 413 PAYLOAD_TOO_LARGE', async () => {
			const gate = new BackpressureAdmittance(
				{
					sample: async () => ({
						degradedMode: false,
						redisMemoryBlocked: false,
						heapUsedRatio: 0.2,
						rssRatio: 0.2,
						queueDepth: 0,
						activeExecutions: 0,
					}),
				},
				{
					maxPayloadBytes: 64,
					maxHeapUsedRatio: 0.85,
					maxRssRatio: 0.85,
					maxQueueDepth: 500,
					maxActiveExecutions: 200,
					baseRetryAfterSeconds: 5,
				},
			);

			const service = new StartExecutionService(
				gate,
				{
					createExecution: vi.fn().mockResolvedValue({}),
					loadExecutionStatus: vi.fn(),
				} as never,
				{ loadStep: vi.fn() } as never,
				{ publish: vi.fn().mockResolvedValue(undefined) } as never,
				() => {},
			);

			await expect(
				service.start({
					executionId: '0193c9c0-0000-7000-8000-000000000001',
					workflowId: 'wf-oversized',
					graph: { nodes: [], edges: [] } as never,
					workflow: { id: 'wf-oversized', huge: 'X'.repeat(50_000) } as never,
					triggerOutputs: [[{ big: 'Y'.repeat(50_000) }]] as never,
					callerContext: { hostMode: 'regular' },
				}),
			).rejects.toMatchObject({
				name: 'AdmittanceRejectedError',
				httpStatus: 413,
				code: 'PAYLOAD_TOO_LARGE',
			});
		});

		it('P1 WIRING: DegradedBootState, WorkerBackpressureGuard, BoundedReconciliationGuard, and encodeBoundedWebhookResponse must be wired into production entrypoints', () => {
			const startCmdSrc = readFileSync(
				resolve(REPO_ROOT, 'packages/cli/src/commands/start.ts'),
				'utf8',
			);
			const scalingSvcSrc = readFileSync(
				resolve(REPO_ROOT, 'packages/cli/src/scaling/scaling.service.ts'),
				'utf8',
			);
			const sweeperSrc = readFileSync(
				resolve(REPO_ROOT, 'packages/@n8n/engine/src/reconciliation/reconciliation-sweeper.ts'),
				'utf8',
			);
			const webhookRelaySrc = readFileSync(
				resolve(REPO_ROOT, 'packages/cli/src/scaling/webhook-response-relay.ts'),
				'utf8',
			);

			expect(startCmdSrc).toContain('DegradedBootState');
			expect(scalingSvcSrc).toContain('WorkerBackpressureGuard');
			expect(sweeperSrc).toContain('BoundedReconciliationGuard');
			expect(webhookRelaySrc).toContain('encodeBoundedWebhookResponse');
		});
	});

	describe('2. Payload & Memory Bombs', () => {
		it('P0 OOM-BEFORE-CHECK: boundPayload must reject payloads exceeding hardMaxBytes before redacting/cloning the full object', async () => {
			const store = makeMemoryBlobStore();
			const redactSpy = vi.fn(<T>(v: T): T => structuredClone(v));
			const trackingRedactor: PayloadRedactor = {
				redact: <T>(v: T): T => redactSpy(v) as T,
			};

			const fiveMbPayload = { bomb: 'A'.repeat(5 * 1024 * 1024) };

			await expect(
				boundPayload(fiveMbPayload, trackingRedactor, store, {
					inlineMaxBytes: 64,
					hardMaxBytes: 128,
				}),
			).rejects.toBeInstanceOf(PayloadTooLargeError);

			// Safe invariant: size guard short-circuits before cloning/redacting a 5 MiB bomb
			expect(redactSpy).not.toHaveBeenCalled();
		});

		it('P0 CRASH: boundPayload must reject deeply nested JSON and circular objects with PayloadTooLargeError instead of crashing with raw RangeError/TypeError', async () => {
			const store = makeMemoryBlobStore();
			const opts = { inlineMaxBytes: 64, hardMaxBytes: 1024 };

			let nested: Record<string, unknown> = { leaf: 1 };
			for (let i = 0; i < 15_000; i += 1) {
				nested = { a: nested };
			}
			await expect(boundPayload(nested, passthroughRedactor, store, opts)).rejects.toBeInstanceOf(
				PayloadTooLargeError,
			);

			const circular: Record<string, unknown> = { name: 'loop' };
			circular.self = circular;
			await expect(boundPayload(circular, passthroughRedactor, store, opts)).rejects.toBeInstanceOf(
				PayloadTooLargeError,
			);
		});

		it('P0 BOUNDS BYPASS: boundPayload must reject NaN and Infinity bounds with RangeError', async () => {
			const store = makeMemoryBlobStore();

			await expect(
				boundPayload({ huge: 'Z'.repeat(1024) }, passthroughRedactor, store, {
					inlineMaxBytes: 64,
					hardMaxBytes: Number.NaN,
				}),
			).rejects.toThrow(RangeError);

			await expect(
				boundPayload({ huge: 'Z'.repeat(1024) }, passthroughRedactor, store, {
					inlineMaxBytes: Number.POSITIVE_INFINITY,
					hardMaxBytes: Number.POSITIVE_INFINITY,
				}),
			).rejects.toThrow(RangeError);
		});

		it('P0 SILENT CORRUPTION & EXPIRED BLOB: resolveBoundedPayload must verify sha256, bytes, and expiresAt before returning data', async () => {
			const store = makeMemoryBlobStore();
			const original = await boundPayload(
				{ amount: 100, padded: 'x'.repeat(256) },
				passthroughRedactor,
				store,
				{ inlineMaxBytes: 64, hardMaxBytes: 4096 },
			);
			expect(original.kind).toBe('blob_ref');
			if (original.kind !== 'blob_ref') throw new Error('expected blob_ref');

			// 1. Tampered/corrupted bytes in blob store must be rejected
			store.blobs.set(
				original.ref.uri,
				Buffer.from(JSON.stringify({ amount: 999_999, tampered: true }), 'utf8'),
			);
			await expect(resolveBoundedPayload(original, store)).rejects.toThrow(
				/sha256|checksum|integrity|corrupt|mismatch|size/i,
			);

			// 2. Expired BlobRef must be rejected even if blob still exists in storage
			const fresh = await boundPayload(
				{ amount: 100, padded: 'y'.repeat(256) },
				passthroughRedactor,
				store,
				{ inlineMaxBytes: 64, hardMaxBytes: 4096 },
			);
			if (fresh.kind !== 'blob_ref') throw new Error('expected blob_ref');
			const expiredRef = {
				kind: 'blob_ref' as const,
				ref: { ...fresh.ref, expiresAt: '2020-01-01T00:00:00.000Z' },
			};
			await expect(resolveBoundedPayload(expiredRef, store)).rejects.toThrow(/expir/i);
		});

		it('P1 RELAY BYPASS: encodeBoundedWebhookResponse must redact/bound headers and honor Title-Case Content-Type', async () => {
			const store = makeMemoryBlobStore();
			const secretRedactor: PayloadRedactor = {
				redact: <T>(v: T): T =>
					JSON.parse(JSON.stringify(v).replaceAll('RAW_SECRET_999', '[REDACTED]')) as T,
			};

			const envelope = await encodeBoundedWebhookResponse(
				{
					statusCode: 200,
					headers: {
						'Content-Type': 'text/plain',
						Authorization: 'Bearer RAW_SECRET_999',
					},
					body: { ok: true, big: 'B'.repeat(256) },
				},
				secretRedactor,
				store,
				{ inlineMaxBytes: 64, hardMaxBytes: 4096 },
			);

			expect(envelope.headers.Authorization).not.toContain('RAW_SECRET_999');
			expect(envelope.body.kind).toBe('blob_ref');
			if (envelope.body.kind === 'blob_ref') {
				expect(envelope.body.ref.contentType).toBe('text/plain');
			}
		});

		it('HELD UP: boundPayload measures multi-byte UTF-8 accurately via Buffer.byteLength (not JS string .length)', async () => {
			const store = makeMemoryBlobStore();
			const emojiPayload = { e: '🔥'.repeat(50) };
			expect(JSON.stringify(emojiPayload).length).toBeLessThan(120);

			await expect(
				boundPayload(emojiPayload, passthroughRedactor, store, {
					inlineMaxBytes: 64,
					hardMaxBytes: 150,
				}),
			).rejects.toBeInstanceOf(PayloadTooLargeError);
		});
	});

	describe('3. Admission Controller Races, NaN Fail-Open & Outages', () => {
		it('P0 TOCTOU STORM: BackpressureAdmittance must admit at most 1 caller out of 100 concurrent requests when 99/100 slots are active', async () => {
			const gate = new BackpressureAdmittance(
				{
					sample: async () => {
						await Promise.resolve();
						return {
							degradedMode: false,
							redisMemoryBlocked: false,
							heapUsedRatio: 0.3,
							rssRatio: 0.3,
							queueDepth: 10,
							activeExecutions: 99,
						};
					},
				},
				{
					maxPayloadBytes: 65_536,
					maxHeapUsedRatio: 0.85,
					maxRssRatio: 0.85,
					maxQueueDepth: 500,
					maxActiveExecutions: 100,
					baseRetryAfterSeconds: 5,
				},
			);

			const decisions = await Promise.all(
				Array.from({ length: 100 }, (_, i) => gate.evaluate({ workflowId: `wf-${i}` })),
			);
			const admittedCount = decisions.filter((d) => d.accept).length;

			expect(admittedCount).toBeLessThanOrEqual(1);
		});

		it('P0 NaN FAIL-OPEN: BackpressureAdmittance must fail closed on NaN telemetry and emit a finite positive Retry-After', async () => {
			const gate = new BackpressureAdmittance(
				{
					sample: async () => ({
						degradedMode: false,
						redisMemoryBlocked: false,
						heapUsedRatio: Number.NaN,
						rssRatio: Number.NaN,
						queueDepth: Number.NaN,
						activeExecutions: Number.NaN,
					}),
				},
				{
					maxPayloadBytes: 64,
					maxHeapUsedRatio: 0.85,
					maxRssRatio: 0.85,
					maxQueueDepth: 10,
					maxActiveExecutions: 10,
					baseRetryAfterSeconds: Number.NaN,
				},
			);

			const decision = await gate.evaluate({
				workflowId: 'wf-nan',
				estimatedPayloadBytes: Number.NaN,
			});

			expect(decision.accept).toBe(false);
			if (!decision.accept) {
				expect(Number.isFinite(decision.retryAfterSeconds)).toBe(true);
				expect(decision.retryAfterSeconds).toBeGreaterThanOrEqual(1);
			}
		});

		it('P0 OUTAGE CRASH: BackpressureAdmittance must fail closed with 503 when signals.sample() throws (Redis OOM/timeout)', async () => {
			const gate = new BackpressureAdmittance(
				{
					sample: async () => {
						throw new Error("OOM command not allowed when used memory > 'maxmemory'");
					},
				},
				{
					maxPayloadBytes: 65_536,
					maxHeapUsedRatio: 0.85,
					maxRssRatio: 0.85,
					maxQueueDepth: 500,
					maxActiveExecutions: 200,
					baseRetryAfterSeconds: 5,
				},
			);

			const decision = await gate.evaluate({ workflowId: 'wf-1' });
			expect(decision).toMatchObject({ accept: false, httpStatus: 503 });
		});

		it('P0 WORKER GUARD RACE & NaN BLINDNESS: WorkerBackpressureGuard must serialize concurrent pause(), pause at 99% heap even if rssRatio is NaN, and reject NaN config', async () => {
			// 1. Concurrent evaluate() must not double-pause
			let pauseCalls = 0;
			const resolvers: Array<() => void> = [];
			const slowQueue = {
				pause: async () => {
					pauseCalls += 1;
					await new Promise<void>((r) => {
						resolvers.push(r);
					});
				},
				resume: async () => {},
			};

			const racingGuard = new WorkerBackpressureGuard(
				slowQueue,
				() => ({ heapUsedRatio: 0.92, rssRatio: 0.92 }),
				{ pauseHeapRatio: 0.85, resumeHeapRatio: 0.72 },
			);

			const p1 = racingGuard.evaluate();
			const p2 = racingGuard.evaluate();
			for (const r of resolvers) r();
			await Promise.all([p1, p2]);
			expect(pauseCalls).toBe(1);

			// 2. Single NaN in rssRatio must not blind 99% heap OOM
			const pauseSpy = vi.fn().mockResolvedValue(undefined);
			const blindGuard = new WorkerBackpressureGuard(
				{ pause: pauseSpy, resume: vi.fn().mockResolvedValue(undefined) },
				() => ({ heapUsedRatio: 0.99, rssRatio: Number.NaN }),
				{ pauseHeapRatio: 0.85, resumeHeapRatio: 0.72 },
			);
			const outcome = await blindGuard.evaluate();
			expect(outcome).toBe('paused');
			expect(pauseSpy).toHaveBeenCalledTimes(1);

			// 3. NaN config must throw RangeError
			expect(
				() =>
					new WorkerBackpressureGuard(
						{ pause: vi.fn(), resume: vi.fn() },
						() => ({ heapUsedRatio: 0.99, rssRatio: 0.99 }),
						{ pauseHeapRatio: Number.NaN, resumeHeapRatio: 0.72 },
					),
			).toThrow(RangeError);
		});
	});

	describe('4. Fail-Closed Degraded Boot Bypasses', () => {
		it('P0 PATH TRAVERSAL: degraded mode must block /healthz/../webhook/... and /rest/license/../../webhook/... with 503', () => {
			const state = new DegradedBootState();
			state.enterDegradedMode('LICENSE_EXPIRED');

			const viaHealthz = invokeDegradedMiddleware(state, '/healthz/../webhook/order-created');
			expect(viaHealthz.statusCode).toBe(503);
			expect(viaHealthz.nextCalled).toBe(false);

			const viaLicense = invokeDegradedMiddleware(
				state,
				'/rest/license/../../webhook/order-created',
			);
			expect(viaLicense.statusCode).toBe(503);
			expect(viaLicense.nextCalled).toBe(false);
		});

		it('P0 READINESS PROBE BYPASS: degraded mode must return 503 for /healthz/readiness/ and /healthz/READINESS', () => {
			const state = new DegradedBootState();
			state.enterDegradedMode('MULTI_MAIN_LICENSE_REQUIRED');

			const trailingSlash = invokeDegradedMiddleware(state, '/healthz/readiness/');
			expect(trailingSlash.statusCode).toBe(503);
			expect(trailingSlash.nextCalled).toBe(false);

			const mixedCase = invokeDegradedMiddleware(state, '/healthz/READINESS');
			expect(mixedCase.statusCode).toBe(503);
			expect(mixedCase.nextCalled).toBe(false);
		});
	});

	describe('5. Sweeper DLQ Poison-Pill Loops & NFQ Sizing Math', () => {
		it('P0 POISON-PILL LOOP (OVERSIZED ERROR): BoundedReconciliationGuard must still recordDeadLetter when error exceeds 64 KiB', async () => {
			const store = makeMemoryBlobStore();
			const recordDeadLetter = vi.fn().mockResolvedValue(undefined);
			const guard = new BoundedReconciliationGuard(
				{ maxAttempts: 3, baseBackoffMs: 1000, maxBackoffMs: 30_000 },
				{ recordDeadLetter },
				passthroughRedactor,
				store,
			);

			const outcome = await guard.evaluateAttempt({
				executionId: 'exec-poison-1',
				workflowId: 'wf-1',
				priorAttempts: 2,
				error: { message: 'STACK_DUMP: ' + 'E'.repeat(70 * 1024), code: 'POISON' },
			});

			expect(outcome.action).toBe('dead_letter');
			expect(recordDeadLetter).toHaveBeenCalledTimes(1);
		});

		it('P0 POISON-PILL LOOP (BLOB STORE OUTAGE): BoundedReconciliationGuard must still recordDeadLetter when blobStore.put() fails', async () => {
			const failingStore: PayloadBlobStore = {
				put: async () => {
					throw new Error('S3/BlobStore ECONNREFUSED');
				},
				get: async () => {
					throw new Error('S3/BlobStore ECONNREFUSED');
				},
			};
			const recordDeadLetter = vi.fn().mockResolvedValue(undefined);
			const guard = new BoundedReconciliationGuard(
				{ maxAttempts: 3, baseBackoffMs: 1000, maxBackoffMs: 30_000 },
				{ recordDeadLetter },
				passthroughRedactor,
				failingStore,
			);

			const outcome = await guard.evaluateAttempt({
				executionId: 'exec-poison-2',
				workflowId: 'wf-1',
				priorAttempts: 2,
				error: { message: 'M'.repeat(8 * 1024) },
			});

			expect(outcome.action).toBe('dead_letter');
			expect(recordDeadLetter).toHaveBeenCalledTimes(1);
		});

		it('P2 INVALID POLICY: BoundedReconciliationGuard must reject Infinity maxAttempts and negative/NaN backoff', () => {
			const store = makeMemoryBlobStore();
			expect(
				() =>
					new BoundedReconciliationGuard(
						{
							maxAttempts: Number.POSITIVE_INFINITY,
							baseBackoffMs: -1000,
							maxBackoffMs: 30_000,
						},
						{ recordDeadLetter: vi.fn() },
						passthroughRedactor,
						store,
					),
			).toThrow(RangeError);
		});

		it('P0 NFQ SLO BYPASS: evaluateScaleSlo must fail closed on NaN metrics, negative metrics, and profileId mismatches', () => {
			const profile = SCALE_5X_10X_PROFILES['redis-noeviction-saturation'];

			const nanResult = evaluateScaleSlo(profile, {
				profileId: 'steady-5x',
				oomKills: Number.NaN,
				lostAcceptedExecutions: Number.NaN,
				p99LatencyMs: Number.NaN,
				peakWorkerRssMb: Number.NaN,
				blobOffloadCount: Number.NaN,
				status429Count: Number.NaN,
				status503Count: Number.NaN,
			});
			expect(nanResult.passed).toBe(false);
			expect(nanResult.violations.length).toBeGreaterThan(0);

			const burstProfile = SCALE_5X_10X_PROFILES['burst-10x-large-payload'];
			const negBurst = evaluateScaleSlo(burstProfile, {
				profileId: 'burst-10x-large-payload',
				oomKills: -1,
				lostAcceptedExecutions: -5,
				p99LatencyMs: -100,
				peakWorkerRssMb: -50,
				blobOffloadCount: -1,
				status429Count: 0,
				status503Count: 0,
			});
			expect(negBurst.passed).toBe(false);

			const negSaturation = evaluateScaleSlo(profile, {
				profileId: 'redis-noeviction-saturation',
				oomKills: 0,
				lostAcceptedExecutions: 0,
				p99LatencyMs: 100,
				peakWorkerRssMb: 100,
				blobOffloadCount: 0,
				status429Count: -1,
				status503Count: 0,
			});
			expect(negSaturation.passed).toBe(false);
		});
	});
});
