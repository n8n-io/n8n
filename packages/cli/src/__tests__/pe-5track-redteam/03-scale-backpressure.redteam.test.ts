import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import {
	BackpressureAdmittance,
	BoundedReconciliationGuard,
	boundPayload,
	decodeBoundedWebhookResponse,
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
	buildContainerScaleEnv,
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

describe('Track 3 Red Team — Scale & Backpressure Adversarial Audit', () => {
	describe('1. Wiring Reality vs. Theatre (Production Bypass Proofs)', () => {
		it('P1 WIRING GAP: production Engine v2 entrypoints hardcode AllowAllAdmittance instead of BackpressureAdmittance', () => {
			const cliRuntimeSrc = readFileSync(
				resolve(REPO_ROOT, 'packages/cli/src/modules/engine-v2/engine-v2.runtime.ts'),
				'utf8',
			);
			const standaloneServeSrc = readFileSync(
				resolve(REPO_ROOT, 'packages/@n8n/engine/src/serve.ts'),
				'utf8',
			);

			expect(cliRuntimeSrc).toContain('admittance: new AllowAllAdmittance()');
			expect(cliRuntimeSrc).not.toContain('BackpressureAdmittance');

			expect(standaloneServeSrc).toContain('admittance: new AllowAllAdmittance()');
			expect(standaloneServeSrc).not.toContain('BackpressureAdmittance');
		});

		it('P1 WIRING GAP: StartExecutionService.start() omits estimatedPayloadBytes, making PAYLOAD_TOO_LARGE (413) unreachable even when BackpressureAdmittance is wired', async () => {
			const evaluateSpy = vi.fn();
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
					maxPayloadBytes: 64, // tiny 64-byte hard cap
					maxHeapUsedRatio: 0.85,
					maxRssRatio: 0.85,
					maxQueueDepth: 500,
					maxActiveExecutions: 200,
					baseRetryAfterSeconds: 5,
				},
			);

			const wrappedGate = {
				evaluate: async (req: Parameters<BackpressureAdmittance['evaluate']>[0]) => {
					evaluateSpy(req);
					return await gate.evaluate(req);
				},
			};

			const service = new StartExecutionService(
				wrappedGate,
				{
					createExecution: vi.fn().mockResolvedValue({}),
					loadExecutionStatus: vi.fn(),
				} as never,
				{ loadStep: vi.fn() } as never,
				{ publish: vi.fn().mockResolvedValue(undefined) } as never,
				() => {},
			);

			// 50 KiB trigger payload vs 64-byte maxPayloadBytes limit
			const result = await service.start({
				executionId: '0193c9c0-0000-7000-8000-000000000001',
				workflowId: 'wf-oversized',
				graph: { nodes: [], edges: [] } as never,
				workflow: { id: 'wf-oversized', huge: 'X'.repeat(50_000) } as never,
				triggerOutputs: [[{ big: 'Y'.repeat(50_000) }]] as never,
				callerContext: { hostMode: 'regular' },
			});

			// PROOF: admitted despite 50 KiB payload because StartExecutionService never passes estimatedPayloadBytes
			expect(result.executionId).toBe('0193c9c0-0000-7000-8000-000000000001');
			expect(evaluateSpy).toHaveBeenCalledWith({ workflowId: 'wf-oversized' });
			expect(evaluateSpy.mock.calls[0]?.[0]?.estimatedPayloadBytes).toBeUndefined();
		});

		it('P1 WIRING GAP: DegradedBootState, WorkerBackpressureGuard, BoundedReconciliationGuard, and NFQ env vars are unwired in production', () => {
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

			expect(startCmdSrc).not.toContain('DegradedBootState');
			expect(startCmdSrc).not.toContain('createDegradedModeMiddleware');
			expect(scalingSvcSrc).not.toContain('WorkerBackpressureGuard');
			expect(sweeperSrc).not.toContain('BoundedReconciliationGuard');
			expect(webhookRelaySrc).not.toContain('encodeBoundedWebhookResponse');

			// NFQ profile emits phantom env vars that are not read by @n8n/config
			const env = buildContainerScaleEnv(SCALE_5X_10X_PROFILES['redis-noeviction-saturation']);
			expect(env).toHaveProperty('N8N_REDIS_MAXMEMORY_POLICY', 'noeviction');
			expect(env).toHaveProperty('N8N_REDIS_MAXMEMORY_MB', '64');
			expect(env).toHaveProperty('N8N_WORKER_MEMORY_LIMIT_MB', '1024');
			expect(env).toHaveProperty('N8N_PAYLOAD_OFFLOAD_ENABLED', 'true');
		});
	});

	describe('2. Payload & Memory Bombs (boundPayload, resolveBoundedPayload, Webhook Relay)', () => {
		it('P0 OOM-BEFORE-CHECK: boundPayload runs full redaction + JSON.stringify + Buffer.from BEFORE checking hardMaxBytes', async () => {
			const store = makeMemoryBlobStore();
			let redactedBytesSeen = 0;
			const trackingRedactor: PayloadRedactor = {
				redact: <T>(v: T): T => {
					const clone = structuredClone(v);
					redactedBytesSeen = JSON.stringify(clone).length;
					return clone;
				},
			};

			const fiveMbPayload = { bomb: 'A'.repeat(5 * 1024 * 1024) };

			await expect(
				boundPayload(fiveMbPayload, trackingRedactor, store, {
					inlineMaxBytes: 64,
					hardMaxBytes: 128,
				}),
			).rejects.toBeInstanceOf(PayloadTooLargeError);

			// PROOF: the entire 5 MiB payload was cloned and serialized before the 128-byte cap rejected it
			expect(redactedBytesSeen).toBeGreaterThan(5 * 1024 * 1024);
		});

		it('P0 CRASH: deeply nested JSON triggers RangeError stack overflow and circular objects throw raw TypeError', async () => {
			const store = makeMemoryBlobStore();
			const opts = { inlineMaxBytes: 64, hardMaxBytes: 1024 };

			// 1. Deeply nested JSON -> stack overflow in JSON.stringify before size check
			let nested: Record<string, unknown> = { leaf: 1 };
			for (let i = 0; i < 15_000; i += 1) {
				nested = { a: nested };
			}
			await expect(boundPayload(nested, passthroughRedactor, store, opts)).rejects.toThrow(
				RangeError,
			);

			// 2. Circular object -> unhandled TypeError
			const circular: Record<string, unknown> = { name: 'loop' };
			circular.self = circular;
			await expect(boundPayload(circular, passthroughRedactor, store, opts)).rejects.toThrow(
				TypeError,
			);
		});

		it('P0 BOUNDS BYPASS: NaN or Infinity hardMaxBytes silently disables size enforcement', async () => {
			const store = makeMemoryBlobStore();

			// NaN hardMaxBytes passes validation (NaN < 64 is false) and skips PayloadTooLargeError (bytes > NaN is false)
			const nanBypass = await boundPayload(
				{ huge: 'Z'.repeat(500_000) },
				passthroughRedactor,
				store,
				{ inlineMaxBytes: 64, hardMaxBytes: Number.NaN },
			);
			expect(nanBypass.kind).toBe('blob_ref');
			expect(store.blobs.size).toBe(1);

			// Infinity inlineMaxBytes & hardMaxBytes passes validation and keeps arbitrarily large payload inline
			const infBypass = await boundPayload(
				{ huge: 'Z'.repeat(500_000) },
				passthroughRedactor,
				store,
				{ inlineMaxBytes: Number.POSITIVE_INFINITY, hardMaxBytes: Number.POSITIVE_INFINITY },
			);
			expect(infBypass.kind).toBe('inline');
		});

		it('P0 SILENT CORRUPTION & EXPIRED BLOB: resolveBoundedPayload ignores sha256, bytes, and expiresAt', async () => {
			const store = makeMemoryBlobStore();
			const original = await boundPayload(
				{ amount: 100, padded: 'x'.repeat(256) },
				passthroughRedactor,
				store,
				{ inlineMaxBytes: 64, hardMaxBytes: 4096 },
			);
			expect(original.kind).toBe('blob_ref');
			if (original.kind !== 'blob_ref') throw new Error('expected blob_ref');

			// Attacker or storage corruption overwrites blob with completely different content & size
			store.blobs.set(
				original.ref.uri,
				Buffer.from(JSON.stringify({ amount: 999_999, tampered: true }), 'utf8'),
			);

			// Also forge an expired TTL from 2020
			const expiredAndTampered = {
				kind: 'blob_ref' as const,
				ref: {
					...original.ref,
					expiresAt: '2020-01-01T00:00:00.000Z',
				},
			};

			// PROOF: resolveBoundedPayload returns the tampered, expired payload with zero integrity check
			const resolved = await resolveBoundedPayload<{ amount: number; tampered?: boolean }>(
				expiredAndTampered,
				store,
			);
			expect(resolved).toEqual({ amount: 999_999, tampered: true });
		});

		it('P1 RELAY BYPASS: encodeBoundedWebhookResponse leaks unredacted/unbounded headers and misses Title-Case Content-Type', async () => {
			const store = makeMemoryBlobStore();
			const secretRedactor: PayloadRedactor = {
				redact: <T>(v: T): T =>
					JSON.parse(JSON.stringify(v).replaceAll('RAW_SECRET_999', '[REDACTED]')) as T,
			};

			const hugeUnredactedHeader = `Bearer RAW_SECRET_999 ${'H'.repeat(100_000)}`;
			const envelope = await encodeBoundedWebhookResponse(
				{
					statusCode: 200,
					headers: {
						'Content-Type': 'text/plain',
						Authorization: hugeUnredactedHeader,
					},
					body: { ok: true, big: 'B'.repeat(256) },
				},
				secretRedactor,
				store,
				{ inlineMaxBytes: 64, hardMaxBytes: 4096 },
			);

			// PROOF 1: 100 KiB secret header bypassed BOTH redaction and the 4 KiB hardMaxBytes limit
			expect(envelope.headers.Authorization).toContain('RAW_SECRET_999');
			expect(envelope.headers.Authorization.length).toBeGreaterThan(100_000);

			// PROOF 2: Title-Case 'Content-Type' was ignored, defaulting to 'application/json'
			expect(envelope.body.kind).toBe('blob_ref');
			if (envelope.body.kind === 'blob_ref') {
				expect(envelope.body.ref.contentType).toBe('application/json');
			}

			// Round-trip still returns unredacted header
			const decoded = await decodeBoundedWebhookResponse(envelope, store);
			expect(decoded.headers.Authorization).toContain('RAW_SECRET_999');
		});

		it('HELD UP: boundPayload measures multi-byte UTF-8 accurately via Buffer.byteLength (not JS string .length)', async () => {
			const store = makeMemoryBlobStore();
			// 50 four-byte emojis = 100 UTF-16 code units (.length), but 200 UTF-8 bytes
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
		it('P0 TOCTOU STORM BYPASS: 100 concurrent callers bypass maxActiveExecutions=100 when 99 are active', async () => {
			let activeExecutions = 99;
			const gate = new BackpressureAdmittance(
				{
					sample: async () => {
						// Yield to simulate async Redis/DB telemetry read
						await Promise.resolve();
						return {
							degradedMode: false,
							redisMemoryBlocked: false,
							heapUsedRatio: 0.3,
							rssRatio: 0.3,
							queueDepth: 10,
							activeExecutions,
						};
					},
				},
				{
					maxPayloadBytes: 65_536,
					maxHeapUsedRatio: 0.85,
					maxRssRatio: 0.85,
					maxQueueDepth: 500,
					maxActiveExecutions: 100, // only 1 slot left!
					baseRetryAfterSeconds: 5,
				},
			);

			const decisions = await Promise.all(
				Array.from({ length: 100 }, (_, i) => gate.evaluate({ workflowId: `wf-${i}` })),
			);
			const admittedCount = decisions.filter((d) => d.accept).length;
			activeExecutions += admittedCount;

			// PROOF: all 100 concurrent requests admitted into 1 remaining slot (199 active vs max 100)
			expect(admittedCount).toBe(100);
			expect(activeExecutions).toBe(199);
		});

		it('P0 NaN FAIL-OPEN: NaN telemetry signals and NaN payload sizes bypass all BackpressureAdmittance watermarks', async () => {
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

			// PROOF: fails OPEN despite every numeric signal being NaN
			expect(decision).toEqual({ accept: true });

			// Also verify NaN baseRetryAfterSeconds produces retryAfterSeconds: NaN on rejection
			const degradedGate = new BackpressureAdmittance(
				{
					sample: async () => ({
						degradedMode: true,
						redisMemoryBlocked: false,
						heapUsedRatio: 0.1,
						rssRatio: 0.1,
						queueDepth: 0,
						activeExecutions: 0,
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
			const degraded = await degradedGate.evaluate({ workflowId: 'wf-1' });
			expect(degraded.accept).toBe(false);
			if (!degraded.accept) {
				expect(Number.isNaN(degraded.retryAfterSeconds)).toBe(true);
			}
		});

		it('P0 OUTAGE CRASH: Redis OOM / timeout in signals.sample() throws unhandled error instead of fail-closed 503 decision', async () => {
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

			// PROOF: rejects with raw Redis error instead of returning { accept: false, httpStatus: 503 }
			await expect(gate.evaluate({ workflowId: 'wf-1' })).rejects.toThrow(
				/OOM command not allowed/,
			);
		});

		it('P0 WORKER GUARD RACE & NaN BLINDNESS: concurrent evaluate() double-pauses and single NaN rssRatio blinds 99% heap OOM', async () => {
			// 1. Concurrent evaluate() race: both calls invoke queue.pause(true)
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
			// Both entered pause() concurrently before this.paused flipped
			expect(pauseCalls).toBe(2);
			for (const r of resolvers) r();
			expect(await Promise.all([p1, p2])).toEqual(['paused', 'paused']);

			// 2. Single NaN in rssRatio poisons Math.max(0.99, NaN) === NaN, blinding 99% heap OOM
			const pauseSpy = vi.fn().mockResolvedValue(undefined);
			const blindGuard = new WorkerBackpressureGuard(
				{ pause: pauseSpy, resume: vi.fn().mockResolvedValue(undefined) },
				() => ({ heapUsedRatio: 0.99, rssRatio: Number.NaN }),
				{ pauseHeapRatio: 0.85, resumeHeapRatio: 0.72 },
			);

			const outcome = await blindGuard.evaluate();
			expect(outcome).toBe('unchanged');
			expect(blindGuard.isPaused).toBe(false);
			expect(pauseSpy).not.toHaveBeenCalled();

			// 3. NaN config bypasses constructor hysteresis check
			expect(
				() =>
					new WorkerBackpressureGuard(
						{ pause: vi.fn(), resume: vi.fn() },
						() => ({ heapUsedRatio: 0.99, rssRatio: 0.99 }),
						{ pauseHeapRatio: Number.NaN, resumeHeapRatio: 0.72 },
					),
			).not.toThrow();
		});
	});

	describe('4. Fail-Closed Degraded Boot Bypasses', () => {
		it('P0 PATH TRAVERSAL BYPASS: /healthz/../webhook/... and /rest/license/../../webhook/... bypass degraded mode 503', () => {
			const state = new DegradedBootState();
			state.enterDegradedMode('LICENSE_EXPIRED');

			const viaHealthz = invokeDegradedMiddleware(state, '/healthz/../webhook/order-created');
			expect(viaHealthz.nextCalled).toBe(true);
			expect(viaHealthz.statusCode).toBe(200);

			const viaLicense = invokeDegradedMiddleware(
				state,
				'/rest/license/../../webhook/order-created',
			);
			expect(viaLicense.nextCalled).toBe(true);
			expect(viaLicense.statusCode).toBe(200);
		});

		it('P0 READINESS PROBE BYPASS: trailing slash (/healthz/readiness/) and uppercase (/healthz/READINESS) bypass 503', () => {
			const state = new DegradedBootState();
			state.enterDegradedMode('MULTI_MAIN_LICENSE_REQUIRED');

			const trailingSlash = invokeDegradedMiddleware(state, '/healthz/readiness/');
			expect(trailingSlash.nextCalled).toBe(true);
			expect(trailingSlash.statusCode).toBe(200);

			const mixedCase = invokeDegradedMiddleware(state, '/healthz/READINESS');
			expect(mixedCase.nextCalled).toBe(true);
			expect(mixedCase.statusCode).toBe(200);
		});
	});

	describe('5. Sweeper DLQ Poison-Pill Loops & NFQ Sizing Math', () => {
		it('P0 POISON-PILL INFINITE LOOP: oversized error (>64 KiB) throws PayloadTooLargeError BEFORE recordDeadLetter()', async () => {
			const store = makeMemoryBlobStore();
			const recordDeadLetter = vi.fn().mockResolvedValue(undefined);
			const guard = new BoundedReconciliationGuard(
				{ maxAttempts: 3, baseBackoffMs: 1000, maxBackoffMs: 30_000 },
				{ recordDeadLetter },
				passthroughRedactor,
				store,
			);

			// Poison-pill error > 64 KiB on final attempt (priorAttempts=2 -> attempt=3 >= maxAttempts=3)
			await expect(
				guard.evaluateAttempt({
					executionId: 'exec-poison-1',
					workflowId: 'wf-1',
					priorAttempts: 2,
					error: { message: 'STACK_DUMP: ' + 'E'.repeat(70 * 1024), code: 'POISON' },
				}),
			).rejects.toBeInstanceOf(PayloadTooLargeError);

			// PROOF: recordDeadLetter was NEVER called -> sweeper will retry this poison pill forever
			expect(recordDeadLetter).not.toHaveBeenCalled();
		});

		it('P0 POISON-PILL INFINITE LOOP: blobStore outage during DLQ write blocks recordDeadLetter()', async () => {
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

			// Error > 4 KiB inline threshold triggers blobStore.put()
			await expect(
				guard.evaluateAttempt({
					executionId: 'exec-poison-2',
					workflowId: 'wf-1',
					priorAttempts: 2,
					error: { message: 'M'.repeat(8 * 1024) },
				}),
			).rejects.toThrow('S3/BlobStore ECONNREFUSED');

			expect(recordDeadLetter).not.toHaveBeenCalled();
		});

		it('P2 INVALID POLICY INPUTS: Infinity maxAttempts loops forever; negative/NaN backoff causes tight 0ms hot-loop', async () => {
			const store = makeMemoryBlobStore();
			const recordDeadLetter = vi.fn().mockResolvedValue(undefined);
			const badGuard = new BoundedReconciliationGuard(
				{
					maxAttempts: Number.POSITIVE_INFINITY,
					baseBackoffMs: -1000,
					maxBackoffMs: 30_000,
				},
				{ recordDeadLetter },
				passthroughRedactor,
				store,
			);

			const outcome = await badGuard.evaluateAttempt({
				executionId: 'exec-inf',
				workflowId: 'wf-1',
				priorAttempts: 10_000,
				error: { message: 'fail' },
			});

			expect(outcome.action).toBe('retry');
			if (outcome.action === 'retry') {
				expect(outcome.backoffMs).toBeLessThan(0);
			}
			expect(recordDeadLetter).not.toHaveBeenCalled();
		});

		it('P0 NFQ SLO BYPASS: NaN and negative observations silently pass all evaluateScaleSlo() gates, and profileId mismatch is ignored', () => {
			const profile = SCALE_5X_10X_PROFILES['redis-noeviction-saturation'];

			// 1. All-NaN observation silently passes every SLO check!
			const nanResult = evaluateScaleSlo(profile, {
				profileId: 'steady-5x', // wrong profileId too!
				oomKills: Number.NaN,
				lostAcceptedExecutions: Number.NaN,
				p99LatencyMs: Number.NaN,
				peakWorkerRssMb: Number.NaN,
				blobOffloadCount: Number.NaN,
				status429Count: Number.NaN,
				status503Count: Number.NaN,
			});
			expect(nanResult.passed).toBe(true);
			expect(nanResult.violations).toEqual([]);

			// 2. Negative metrics silently pass requireBlobOffload and requireBackpressureResponses!
			const burstProfile = SCALE_5X_10X_PROFILES['burst-10x-large-payload'];
			const negBurst = evaluateScaleSlo(burstProfile, {
				profileId: 'burst-10x-large-payload',
				oomKills: -1,
				lostAcceptedExecutions: -5,
				p99LatencyMs: -100,
				peakWorkerRssMb: -50,
				blobOffloadCount: -1, // requireBlobOffload: true -> -1 === 0 is false!
				status429Count: 0,
				status503Count: 0,
			});
			expect(negBurst.passed).toBe(true);

			const negSaturation = evaluateScaleSlo(profile, {
				profileId: 'redis-noeviction-saturation',
				oomKills: 0,
				lostAcceptedExecutions: 0,
				p99LatencyMs: 100,
				peakWorkerRssMb: 100,
				blobOffloadCount: 0,
				status429Count: -1, // requireBackpressureResponses: true -> -1 + 0 === 0 is false!
				status503Count: 0,
			});
			expect(negSaturation.passed).toBe(true);
		});
	});
});
