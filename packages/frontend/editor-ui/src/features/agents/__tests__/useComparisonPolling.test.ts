import { effectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useComparisonPolling } from '@/features/agents/composables/useComparisonPolling';

describe('useComparisonPolling', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	const settle = async () => await vi.advanceTimersByTimeAsync(0);

	it('fetches at once, then on the interval while the comparison runs', async () => {
		const fetch = vi.fn().mockResolvedValue({ status: 'running' });
		const { start, stop } = useComparisonPolling(fetch, 3000);

		start();
		await settle();
		expect(fetch).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(3000);
		expect(fetch).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(3000);
		expect(fetch).toHaveBeenCalledTimes(3);
		stop();
	});

	it.each(['completed', 'failed', 'cancelled'])('stops after the status %s', async (status) => {
		const fetch = vi
			.fn()
			.mockResolvedValueOnce({ status: 'running' })
			.mockResolvedValueOnce({ status });
		const { start, polling } = useComparisonPolling(fetch, 3000);

		start();
		await settle();
		await vi.advanceTimersByTimeAsync(3000);
		await vi.advanceTimersByTimeAsync(30_000);

		expect(fetch).toHaveBeenCalledTimes(2);
		expect(polling.value).toBe(false);
	});

	it('keeps polling after a failed request', async () => {
		const fetch = vi
			.fn()
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce({ status: 'running' });
		const { start, stop } = useComparisonPolling(fetch, 3000);

		start();
		await settle();
		await vi.advanceTimersByTimeAsync(3000);

		expect(fetch).toHaveBeenCalledTimes(2);
		stop();
	});

	it('stops on a permanent error, and keeps polling on a timeout or a rate limit', async () => {
		for (const [httpStatusCode, polls] of [
			[404, false],
			[403, false],
			[408, true],
			[429, true],
			[503, true],
		] as const) {
			const fetch = vi
				.fn()
				.mockRejectedValue(Object.assign(new Error('failed'), { httpStatusCode }));
			const { start, stop, polling } = useComparisonPolling(fetch, 3000);

			start();
			await settle();
			await vi.advanceTimersByTimeAsync(3000);

			expect(polling.value).toBe(polls);
			expect(fetch).toHaveBeenCalledTimes(polls ? 2 : 1);
			stop();
		}
	});

	it('does not start a second chain when start is called twice', async () => {
		const fetch = vi.fn().mockResolvedValue({ status: 'running' });
		const { start, stop } = useComparisonPolling(fetch, 3000);

		start();
		start();
		await settle();
		await vi.advanceTimersByTimeAsync(3000);

		expect(fetch).toHaveBeenCalledTimes(2);
		stop();
	});

	it('does not poll again after stop, also when a request was in flight', async () => {
		let answer: (value: { status: string }) => void = () => {};
		const fetch = vi.fn().mockReturnValue(
			new Promise<{ status: string }>((resolve) => {
				answer = resolve;
			}),
		);
		const { start, stop, polling } = useComparisonPolling(fetch, 3000);

		start();
		await settle();
		stop();
		answer({ status: 'running' });
		await vi.advanceTimersByTimeAsync(30_000);

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(polling.value).toBe(false);
	});

	it('stops when its scope ends, as when the page closes', async () => {
		const fetch = vi.fn().mockResolvedValue({ status: 'running' });
		const scope = effectScope();
		const polling = scope.run(() => useComparisonPolling(fetch, 3000));

		polling?.start();
		await settle();
		scope.stop();
		await vi.advanceTimersByTimeAsync(30_000);

		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
