import { describe, expect, it, vi } from 'vitest';

import {
	validateRedisMemoryConfiguration,
	WorkerBackpressureGuard,
	type PausableWorkerQueue,
	type WorkerMemorySnapshot,
} from '../worker-backpressure-guard';

describe('WorkerBackpressureGuard', () => {
	it('pauses local queue consumption on memory pressure and resumes with hysteresis', async () => {
		const queue: PausableWorkerQueue = {
			pause: vi.fn(async () => {}),
			resume: vi.fn(async () => {}),
		};
		let snapshot: WorkerMemorySnapshot = { heapUsedRatio: 0.5, rssRatio: 0.5 };
		const guard = new WorkerBackpressureGuard(queue, () => snapshot, {
			pauseHeapRatio: 0.85,
			resumeHeapRatio: 0.72,
		});

		expect(await guard.evaluate()).toBe('unchanged');
		expect(guard.isPaused).toBe(false);

		snapshot = { heapUsedRatio: 0.88, rssRatio: 0.6 };
		expect(await guard.evaluate()).toBe('paused');
		expect(guard.isPaused).toBe(true);
		expect(queue.pause).toHaveBeenCalledWith(true);

		// Still inside hysteresis band (0.72 < 0.78 < 0.85): stay paused
		snapshot = { heapUsedRatio: 0.78, rssRatio: 0.6 };
		expect(await guard.evaluate()).toBe('unchanged');
		expect(guard.isPaused).toBe(true);

		// Drops below resumeHeapRatio: resume local pull
		snapshot = { heapUsedRatio: 0.7, rssRatio: 0.65 };
		expect(await guard.evaluate()).toBe('resumed');
		expect(guard.isPaused).toBe(false);
		expect(queue.resume).toHaveBeenCalledWith(true);
	});

	it('serializes concurrent pause calls, fails closed on NaN samples, and rejects NaN config', async () => {
		let pauseCalls = 0;
		const resolvers: Array<() => void> = [];
		const guard = new WorkerBackpressureGuard(
			{
				pause: async () => {
					pauseCalls += 1;
					await new Promise<void>((resolve) => {
						resolvers.push(resolve);
					});
				},
				resume: async () => {},
			},
			() => ({ heapUsedRatio: 0.92, rssRatio: 0.92 }),
			{ pauseHeapRatio: 0.85, resumeHeapRatio: 0.72 },
		);

		const p1 = guard.evaluate();
		const p2 = guard.evaluate();
		for (const resolve of resolvers) resolve();
		await Promise.all([p1, p2]);
		expect(pauseCalls).toBe(1);

		const pauseSpy = vi.fn(async () => {});
		const nanGuard = new WorkerBackpressureGuard(
			{ pause: pauseSpy, resume: vi.fn(async () => {}) },
			() => ({ heapUsedRatio: 0.99, rssRatio: Number.NaN }),
			{ pauseHeapRatio: 0.85, resumeHeapRatio: 0.72 },
		);
		expect(await nanGuard.evaluate()).toBe('paused');
		expect(pauseSpy).toHaveBeenCalledTimes(1);

		expect(
			() =>
				new WorkerBackpressureGuard(
					{ pause: vi.fn(), resume: vi.fn() },
					() => ({ heapUsedRatio: 0.5, rssRatio: 0.5 }),
					{ pauseHeapRatio: Number.NaN, resumeHeapRatio: 0.72 },
				),
		).toThrow(RangeError);
	});

	it('fails closed when only one of heapUsedRatio or rssRatio is NaN', async () => {
		const pauseHeap = vi.fn().mockResolvedValue(undefined);
		const guardBadHeap = new WorkerBackpressureGuard(
			{ pause: pauseHeap, resume: vi.fn().mockResolvedValue(undefined) },
			() => ({ heapUsedRatio: Number.NaN, rssRatio: 0.2 }),
			{ pauseHeapRatio: 0.85, resumeHeapRatio: 0.72 },
		);
		expect(await guardBadHeap.evaluate()).toBe('paused');
		expect(pauseHeap).toHaveBeenCalledTimes(1);

		const pauseRss = vi.fn().mockResolvedValue(undefined);
		const guardBadRss = new WorkerBackpressureGuard(
			{ pause: pauseRss, resume: vi.fn().mockResolvedValue(undefined) },
			() => ({ heapUsedRatio: 0.2, rssRatio: Number.NaN }),
			{ pauseHeapRatio: 0.85, resumeHeapRatio: 0.72 },
		);
		expect(await guardBadRss.evaluate()).toBe('paused');
		expect(pauseRss).toHaveBeenCalledTimes(1);
	});

	it('recovers when heap drops below resumeHeapRatio even if RSS stays elevated from allocator retention, while pausing on genuine RSS emergency', async () => {
		const queue: PausableWorkerQueue = {
			pause: vi.fn(async () => {}),
			resume: vi.fn(async () => {}),
		};
		let snapshot: WorkerMemorySnapshot = { heapUsedRatio: 0.9, rssRatio: 0.86 };
		const guard = new WorkerBackpressureGuard(queue, () => snapshot, {
			pauseHeapRatio: 0.85,
			resumeHeapRatio: 0.72,
			emergencyRssRatio: 0.95,
		});

		// Heap spikes to 0.90 -> pause
		expect(await guard.evaluate()).toBe('paused');
		expect(guard.isPaused).toBe(true);

		// GC reclaims heap to 0.50 while glibc/V8 retains RSS at 0.86 -> worker MUST recover
		snapshot = { heapUsedRatio: 0.5, rssRatio: 0.86 };
		expect(await guard.evaluate()).toBe('resumed');
		expect(guard.isPaused).toBe(false);

		// Genuine RSS OOM (>= 0.95 of workerMemoryLimitMb) -> MUST pause even if heap is low
		snapshot = { heapUsedRatio: 0.4, rssRatio: 0.96 };
		expect(await guard.evaluate()).toBe('paused');
		expect(guard.isPaused).toBe(true);

		// Stays paused while RSS remains in emergency OOM band
		snapshot = { heapUsedRatio: 0.3, rssRatio: 0.95 };
		expect(await guard.evaluate()).toBe('unchanged');
		expect(guard.isPaused).toBe(true);
	});

	it('validateRedisMemoryConfiguration flags policy mismatch and memory overage', async () => {
		const warn = vi.fn();
		const debug = vi.fn();

		const badResult = await validateRedisMemoryConfiguration(
			{
				config: async () => ['maxmemory-policy', 'allkeys-lru'],
				info: async () => `# Memory\r\nused_memory:${300 * 1024 * 1024}\r\n`,
			},
			'noeviction',
			256,
			{ warn, debug },
		);
		expect(badResult.policyMismatch).toBe(true);
		expect(badResult.memoryExceeded).toBe(true);
		expect(badResult.activePolicy).toBe('allkeys-lru');
		expect(warn).toHaveBeenCalledTimes(2);

		warn.mockClear();
		const goodResult = await validateRedisMemoryConfiguration(
			{
				config: async () => ['maxmemory-policy', 'noeviction'],
				info: async () => `# Memory\r\nused_memory:${128 * 1024 * 1024}\r\n`,
			},
			'noeviction',
			256,
			{ warn, debug },
		);
		expect(goodResult.policyMismatch).toBe(false);
		expect(goodResult.memoryExceeded).toBe(false);
		expect(warn).not.toHaveBeenCalled();
	});
});
