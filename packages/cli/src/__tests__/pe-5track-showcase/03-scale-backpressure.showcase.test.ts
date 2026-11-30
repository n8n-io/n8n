import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { requireCapability, tryLoadModule } from './showcase-helpers';

describe('Track 3 — Scale & Backpressure (Before/After Architectural Showcase)', () => {
	it('enforces BoundedPayload<T> / BlobRef spilling with redact-before-spill and hard max rejection', async () => {
		const engineMod = await tryLoadModule<{
			boundPayload?: (
				value: unknown,
				redactor: { redact: <T>(v: T) => T },
				blobStore: {
					put: (input: {
						body: Buffer;
						contentType: string;
						sha256: string;
						ttlSeconds: number;
					}) => Promise<{ uri: string; expiresAt: string }>;
				},
				options: { inlineMaxBytes: number; hardMaxBytes: number },
			) => Promise<{
				kind: 'inline' | 'blob_ref';
				redacted?: boolean;
				ref?: { uri: string; redacted: boolean; bytes: number };
			}>;
		}>('@n8n/engine');

		const boundPayload = requireCapability(
			engineMod?.boundPayload,
			'DEFECT (Baseline): @n8n/engine has no BoundedPayload<T> / BlobRef spilling contract; large payloads remain unbounded',
		);

		const storedBodies: string[] = [];
		const blobStore = {
			put: async ({ body }: { body: Buffer }) => {
				storedBodies.push(body.toString('utf8'));
				return { uri: 'blob://test/obj-1', expiresAt: '2026-12-07T00:00:00.000Z' };
			},
		};
		const redactor = {
			redact: <T>(v: T): T =>
				JSON.parse(JSON.stringify(v).replaceAll('RAW_SECRET_999', '[REDACTED]')) as T,
		};

		// 1. Small payload stays inline and marked redacted
		const inlineRes = await boundPayload(
			{ ok: true, secret: 'RAW_SECRET_999' },
			redactor,
			blobStore,
			{
				inlineMaxBytes: 128,
				hardMaxBytes: 1024,
			},
		);
		expect(inlineRes.kind).toBe('inline');
		expect(inlineRes.redacted).toBe(true);
		expect(JSON.stringify(inlineRes)).not.toContain('RAW_SECRET_999');

		// 2. Payload > inlineMaxBytes spills to blob_ref AFTER redaction
		const spilledRes = await boundPayload(
			{ secret: 'RAW_SECRET_999', blob: 'a'.repeat(256) },
			redactor,
			blobStore,
			{ inlineMaxBytes: 128, hardMaxBytes: 1024 },
		);
		expect(spilledRes.kind).toBe('blob_ref');
		expect(spilledRes.ref?.redacted).toBe(true);
		expect(storedBodies).toHaveLength(1);
		expect(storedBodies[0]).not.toContain('RAW_SECRET_999');

		// 3. Payload > hardMaxBytes fails closed with PayloadTooLargeError
		await expect(
			boundPayload({ huge: 'b'.repeat(2048) }, redactor, blobStore, {
				inlineMaxBytes: 128,
				hardMaxBytes: 1024,
			}),
		).rejects.toThrow(/exceeds hard limit/i);
	});

	it('enforces unified BackpressureAdmittance watermarks in fail-closed order', async () => {
		const engineMod = await tryLoadModule<{
			BackpressureAdmittance?: new (
				signals: { sample: () => Promise<Record<string, unknown>> },
				thresholds: Record<string, number>,
			) => {
				evaluate: (req: Record<string, unknown>) => Promise<{
					accept: boolean;
					code?: string;
					httpStatus?: number;
					retryAfterSeconds?: number;
				}>;
			};
		}>('@n8n/engine');

		const BackpressureAdmittance = requireCapability(
			engineMod?.BackpressureAdmittance,
			'DEFECT (Baseline): @n8n/engine has no unified BackpressureAdmittance gate enforcing memory, queue, and Redis watermarks',
		);

		let currentSample = {
			degradedMode: true,
			redisMemoryBlocked: false,
			heapUsedRatio: 0.4,
			rssRatio: 0.4,
			queueDepth: 10,
			activeExecutions: 5,
		};

		const gate = new BackpressureAdmittance(
			{ sample: async () => currentSample },
			{
				maxPayloadBytes: 65_536,
				maxHeapUsedRatio: 0.85,
				maxRssRatio: 0.85,
				maxQueueDepth: 500,
				maxActiveExecutions: 200,
				baseRetryAfterSeconds: 5,
			},
		);

		// Degraded mode -> 503 DEGRADED_MODE
		const degraded = await gate.evaluate({ workflowId: 'wf-1', mode: 'webhook' });
		expect(degraded).toMatchObject({ accept: false, code: 'DEGRADED_MODE', httpStatus: 503 });

		// Redis noeviction -> 503 REDIS_MEMORY_LIMIT
		currentSample = { ...currentSample, degradedMode: false, redisMemoryBlocked: true };
		const redisBlocked = await gate.evaluate({ workflowId: 'wf-1', mode: 'webhook' });
		expect(redisBlocked).toMatchObject({
			accept: false,
			code: 'REDIS_MEMORY_LIMIT',
			httpStatus: 503,
		});

		// Heap pressure -> 429 MEMORY_PRESSURE with Retry-After
		currentSample = { ...currentSample, redisMemoryBlocked: false, heapUsedRatio: 0.92 };
		const memPressure = await gate.evaluate({ workflowId: 'wf-1', mode: 'webhook' });
		expect(memPressure).toMatchObject({
			accept: false,
			code: 'MEMORY_PRESSURE',
			httpStatus: 429,
			retryAfterSeconds: 5,
		});

		// Healthy -> accept: true
		currentSample = { ...currentSample, heapUsedRatio: 0.45 };
		const healthy = await gate.evaluate({ workflowId: 'wf-1', mode: 'webhook' });
		expect(healthy.accept).toBe(true);
	});

	it('fails closed in degraded license boot while keeping health and license recovery routes reachable', async () => {
		const stateMod = await tryLoadModule<{
			DegradedBootState: new () => {
				isDegraded: boolean;
				enterDegradedMode: (reason: string) => void;
				recover: () => void;
			};
		}>('@/degraded-boot.state');

		const middlewareMod = await tryLoadModule<{
			createDegradedModeMiddleware: (
				state: unknown,
				retryAfterSeconds?: number,
			) => (req: Request, res: Response, next: NextFunction) => void;
		}>('@/middlewares/degraded-mode.middleware');

		const { DegradedBootState } = requireCapability(
			stateMod,
			'DEFECT (Baseline): No DegradedBootState exists; license boot failures fail open or crashloop',
		);
		const { createDegradedModeMiddleware } = requireCapability(
			middlewareMod,
			'DEFECT (Baseline): No createDegradedModeMiddleware exists to block workflow intake with 503 during degraded boot',
		);

		const state = new DegradedBootState();
		state.enterDegradedMode('LICENSE_EXPIRED');
		const middleware = createDegradedModeMiddleware(state, 30);

		const runReq = (path: string) => {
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
		};

		// Readiness & workflow intake fail closed with 503 + Retry-After
		const webhookRes = runReq('/webhook/order-created');
		expect(webhookRes.statusCode).toBe(503);
		expect(webhookRes.headers['Retry-After']).toBe('30');
		expect(webhookRes.nextCalled).toBe(false);

		const readinessRes = runReq('/healthz/readiness');
		expect(readinessRes.statusCode).toBe(503);

		// Liveness and license recovery stay reachable
		expect(runReq('/healthz').nextCalled).toBe(true);
		expect(runReq('/rest/license/activate').nextCalled).toBe(true);

		// Recovering license restores normal intake without restart
		state.recover();
		expect(runReq('/webhook/order-created').nextCalled).toBe(true);
	});
});
