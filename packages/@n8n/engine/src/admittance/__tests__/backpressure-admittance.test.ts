import { describe, expect, it } from 'vitest';

import { BackpressureAdmittance } from '../backpressure-admittance';
import type { BackpressureSignals, BackpressureThresholds } from '../admittance.types';

const DEFAULT_THRESHOLDS: BackpressureThresholds = {
	maxHeapUsedRatio: 0.85,
	maxRssRatio: 0.9,
	maxQueueDepth: 1000,
	maxActiveExecutions: 100,
	maxPayloadBytes: 10 * 1024 * 1024,
	baseRetryAfterSeconds: 5,
};

function makeSignals(overrides: Partial<BackpressureSignals> = {}): BackpressureSignals {
	return {
		heapUsedRatio: 0.4,
		rssRatio: 0.4,
		queueDepth: 10,
		activeExecutions: 5,
		redisMemoryBlocked: false,
		degradedMode: false,
		...overrides,
	};
}

describe('BackpressureAdmittance', () => {
	it('admits executions when all signals are below thresholds', async () => {
		const gate = new BackpressureAdmittance(
			{ sample: async () => makeSignals() },
			DEFAULT_THRESHOLDS,
		);

		const decision = await gate.evaluate({ workflowId: 'wf-1', estimatedPayloadBytes: 1024 });
		expect(decision).toEqual({ accept: true });
	});

	it('fails closed with 503 DEGRADED_MODE when instance is in degraded boot mode', async () => {
		const gate = new BackpressureAdmittance(
			{ sample: async () => makeSignals({ degradedMode: true }) },
			DEFAULT_THRESHOLDS,
		);

		const decision = await gate.evaluate({ workflowId: 'wf-1' });
		expect(decision).toMatchObject({
			accept: false,
			code: 'DEGRADED_MODE',
			httpStatus: 503,
			retryAfterSeconds: 5,
		});
	});

	it('fails closed with 503 REDIS_MEMORY_LIMIT when Redis hits noeviction cap', async () => {
		const gate = new BackpressureAdmittance(
			{ sample: async () => makeSignals({ redisMemoryBlocked: true }) },
			DEFAULT_THRESHOLDS,
		);

		const decision = await gate.evaluate({ workflowId: 'wf-1' });
		expect(decision).toMatchObject({
			accept: false,
			code: 'REDIS_MEMORY_LIMIT',
			httpStatus: 503,
			retryAfterSeconds: 10,
		});
	});

	it('rejects oversized payloads with 413 PAYLOAD_TOO_LARGE', async () => {
		const gate = new BackpressureAdmittance(
			{ sample: async () => makeSignals() },
			DEFAULT_THRESHOLDS,
		);

		const decision = await gate.evaluate({
			workflowId: 'wf-1',
			estimatedPayloadBytes: 20 * 1024 * 1024,
		});
		expect(decision).toMatchObject({
			accept: false,
			code: 'PAYLOAD_TOO_LARGE',
			httpStatus: 413,
		});
	});

	it('sheds load with 429 MEMORY_PRESSURE and QUEUE_SATURATED', async () => {
		const memGate = new BackpressureAdmittance(
			{ sample: async () => makeSignals({ heapUsedRatio: 0.91 }) },
			DEFAULT_THRESHOLDS,
		);
		expect(await memGate.evaluate({ workflowId: 'wf-1' })).toMatchObject({
			accept: false,
			code: 'MEMORY_PRESSURE',
			httpStatus: 429,
			retryAfterSeconds: 5,
		});

		const queueGate = new BackpressureAdmittance(
			{ sample: async () => makeSignals({ queueDepth: 1000 }) },
			DEFAULT_THRESHOLDS,
		);
		expect(await queueGate.evaluate({ workflowId: 'wf-1' })).toMatchObject({
			accept: false,
			code: 'QUEUE_SATURATED',
			httpStatus: 429,
			retryAfterSeconds: 5,
		});
	});
});
