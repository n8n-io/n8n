import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';

import { DegradedBootState } from '@/degraded-boot.state';
import { createDegradedModeMiddleware } from '@/middlewares/degraded-mode.middleware';

function invokeMiddleware(state: DegradedBootState, path: string) {
	const middleware = createDegradedModeMiddleware(state, 30);
	const headers = new Map<string, string>();
	let statusCode = 200;
	let body: unknown;
	const next = vi.fn() as unknown as NextFunction;

	const req = { path } as Request;
	const res = {
		setHeader(name: string, value: string) {
			headers.set(name, value);
			return this;
		},
		status(code: number) {
			statusCode = code;
			return this;
		},
		json(payload: unknown) {
			body = payload;
			return this;
		},
	} as unknown as Response;

	middleware(req, res, next);
	return {
		statusCode,
		body,
		headers,
		nextCalled: (next as ReturnType<typeof vi.fn>).mock.calls.length > 0,
	};
}

describe('DegradedBootState & createDegradedModeMiddleware', () => {
	it('allows all routes in normal mode', () => {
		const state = new DegradedBootState();
		const res = invokeMiddleware(state, '/webhook/order-created');
		expect(res.nextCalled).toBe(true);
		expect(state.isDegraded).toBe(false);
	});

	it('blocks intake with 503 while allowing health and license recovery in degraded mode (CP-3847 / CAP-213)', () => {
		const state = new DegradedBootState();
		state.enterDegradedMode('MULTI_MAIN_LICENSE_REQUIRED', new Date('2026-11-29T12:00:00.000Z'));

		// Liveness & license recovery pass through
		expect(invokeMiddleware(state, '/healthz').nextCalled).toBe(true);
		expect(invokeMiddleware(state, '/rest/license/activate').nextCalled).toBe(true);
		expect(invokeMiddleware(state, '/rest/login').nextCalled).toBe(true);

		// Readiness returns 503 with degraded status
		const readiness = invokeMiddleware(state, '/healthz/readiness');
		expect(readiness.nextCalled).toBe(false);
		expect(readiness.statusCode).toBe(503);
		expect(readiness.body).toMatchObject({
			status: 'degraded',
			reason: 'MULTI_MAIN_LICENSE_REQUIRED',
		});

		// Webhook intake fails closed with 503 + Retry-After
		const webhook = invokeMiddleware(state, '/webhook/order-created');
		expect(webhook.nextCalled).toBe(false);
		expect(webhook.statusCode).toBe(503);
		expect(webhook.headers.get('Retry-After')).toBe('30');
		expect(webhook.body).toMatchObject({
			code: 'DEGRADED_MODE',
			reason: 'MULTI_MAIN_LICENSE_REQUIRED',
		});
	});

	it('recovers live without restart when valid license is applied', () => {
		const state = new DegradedBootState();
		state.enterDegradedMode('LICENSE_EXPIRED');
		expect(invokeMiddleware(state, '/rest/executions').statusCode).toBe(503);

		state.recover();
		expect(state.isDegraded).toBe(false);
		expect(invokeMiddleware(state, '/rest/executions').nextCalled).toBe(true);
	});

	it('blocks path traversal and non-canonical readiness probe bypasses with 503', () => {
		const state = new DegradedBootState();
		state.enterDegradedMode('LICENSE_EXPIRED');

		for (const bypassPath of [
			'/healthz/../webhook/order-created',
			'/rest/license/../../webhook/order-created',
			'/healthz/%2e%2e/webhook/order-created',
			'/healthz/readiness/',
			'/healthz/READINESS',
			'/HEALTHZ/readiness/',
		]) {
			const result = invokeMiddleware(state, bypassPath);
			expect(result.statusCode).toBe(503);
			expect(result.nextCalled).toBe(false);
		}
	});
});
