import { existsSync, symlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';

import { createPrivateCa, prepareCustomCaDir } from '../helpers/tls-certs';
import { ResourceTracker } from '../resource-tracker';

function container(id: string, stop = vi.fn().mockResolvedValue(undefined)) {
	return {
		getId: () => id,
		stop,
	};
}

describe('ResourceTracker', () => {
	test('waits for a late acquisition before cleanup', async () => {
		const tracker = new ResourceTracker();
		const endAcquisition = tracker.beginAcquisition();
		const lateContainer = container('late-container');
		const cleanup = tracker.dispose();

		tracker.trackContainer(lateContainer as never);
		endAcquisition();

		await expect(cleanup).resolves.toEqual({ failures: [], remaining: [] });
		await expect(tracker.dispose()).resolves.toEqual({ failures: [], remaining: [] });
		expect(lateContainer.stop).toHaveBeenCalledTimes(1);
	});

	test.each([
		{ options: undefined, beforeRelease: ['worker', 'database'] },
		{ options: { timeout: 30_000 }, beforeRelease: ['worker'] },
	])(
		'waits for all containers before removing the network (options: $options)',
		async ({ options, beforeRelease }) => {
			const tracker = new ResourceTracker();
			const order: string[] = [];
			let release!: () => void;
			const worker = new Promise<void>((resolve) => {
				release = resolve;
			});
			tracker.trackNetwork({ stop: async () => order.push('network') } as never);
			tracker.trackContainer(
				container(
					'database',
					vi.fn(async () => order.push('database')),
				) as never,
			);
			tracker.trackContainer(
				container(
					'worker',
					vi.fn(async () => {
						order.push('worker');
						await worker;
						order.push('worker stopped');
					}),
				) as never,
			);

			const cleanup = tracker.dispose(options);
			expect(order).toEqual(beforeRelease);
			release();
			await expect(cleanup).resolves.toEqual({ failures: [], remaining: [] });
			expect(order.at(-1)).toBe('network');
			expect(order).toContain('worker stopped');
			expect(order).toContain('database');
		},
	);

	test('reports cleanup failures and keeps the original resource', async () => {
		const stop = vi.fn().mockRejectedValue(new Error('daemon refused to stop'));
		const tracker = new ResourceTracker();
		tracker.trackContainer(container('stuck-container', stop) as never);

		const cleanup = await tracker.dispose();

		expect(cleanup.failures).toHaveLength(1);
		expect(cleanup.failures[0]?.resource).toBe('container stuck-container');
		expect(cleanup.failures[0]?.error.message).toBe('daemon refused to stop');
		expect(cleanup.remaining).toEqual(['container stuck-container']);
	});

	test('runs before-stop steps while containers still run, and ignores their failures', async () => {
		const order: string[] = [];
		const tracker = new ResourceTracker();
		tracker.trackContainer(
			container(
				'n8n',
				vi.fn(async () => {
					order.push('stop');
				}),
			) as never,
		);
		tracker.beforeStop(async () => {
			order.push('failing step');
			throw new Error('container already gone');
		});
		tracker.beforeStop(async () => {
			order.push('step');
		});

		await expect(tracker.dispose()).resolves.toEqual({ failures: [], remaining: [] });
		expect(order).toEqual(['failing step', 'step', 'stop']);
	});

	test.each([undefined, { timeout: 25 }])(
		'continues cleanup when a before-stop step stalls (options: %j)',
		async (options) => {
			const tracker = new ResourceTracker();
			const started = container('n8n');
			const step = vi.fn(async (_signal: AbortSignal) => await new Promise<void>(() => {}));
			tracker.trackContainer(started as never);
			tracker.beforeStop(step);

			vi.useFakeTimers();
			try {
				const cleanup = tracker.dispose(options);
				expect(started.stop).not.toHaveBeenCalled();
				if (options) {
					await vi.advanceTimersByTimeAsync(options.timeout - 1);
					expect(started.stop).not.toHaveBeenCalled();
					await vi.advanceTimersByTimeAsync(1);
				} else {
					await vi.runAllTimersAsync();
				}
				expect(started.stop).toHaveBeenCalledOnce();
				await expect(cleanup).resolves.toEqual({ failures: [], remaining: [] });
				expect(step.mock.calls[0][0].aborted).toBe(true);
			} finally {
				vi.useRealTimers();
			}
		},
	);

	test('skips containers untracked before dispose', async () => {
		const tracker = new ResourceTracker();
		const stoppedEarly = container('replaced-main');
		const active = container('replacement-main');
		tracker.trackContainer(stoppedEarly as never);
		tracker.trackContainer(active as never);

		tracker.untrackContainer(stoppedEarly as never);

		await expect(tracker.dispose()).resolves.toEqual({ failures: [], remaining: [] });
		expect(stoppedEarly.stop).not.toHaveBeenCalled();
		expect(active.stop).toHaveBeenCalledTimes(1);
	});

	test('removes tracked private-CA temp directories on dispose', async () => {
		const tracker = new ResourceTracker();
		const ca = createPrivateCa({ leaves: { postgres: ['postgres'] } });
		tracker.trackPath(ca.dir);

		expect(existsSync(ca.dir)).toBe(true);
		await expect(tracker.dispose()).resolves.toEqual({ failures: [], remaining: [] });
		expect(existsSync(ca.dir)).toBe(false);
	});

	test('removes tracked custom-CA mount directories including c_rehash symlinks on dispose', async () => {
		const tracker = new ResourceTracker();
		const ca = createPrivateCa();
		const customCaDir = prepareCustomCaDir([ca.caCertPem]);
		symlinkSync(basename(customCaDir.certFiles[0]), join(customCaDir.dir, 'deadbeef.0'));
		tracker.trackPath(ca.dir);
		tracker.trackPath(customCaDir.dir);

		expect(existsSync(customCaDir.dir)).toBe(true);
		await expect(tracker.dispose()).resolves.toEqual({ failures: [], remaining: [] });
		expect(existsSync(ca.dir)).toBe(false);
		expect(existsSync(customCaDir.dir)).toBe(false);
	});
});
