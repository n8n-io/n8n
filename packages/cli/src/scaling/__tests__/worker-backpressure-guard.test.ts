import { describe, expect, it, vi } from 'vitest';

import {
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
});
