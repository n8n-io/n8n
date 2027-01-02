import { sleep } from '@n8n/utils/sleep';

import { ConcurrencyQueue } from '../concurrency-queue';

describe('ConcurrencyQueue', () => {
	beforeAll(() => {
		vi.useFakeTimers();
	});

	it('should limit concurrency', async () => {
		const queue = new ConcurrencyQueue(1);
		const state: Record<string, 'started' | 'finished'> = {};

		// eslint-disable-next-line @typescript-eslint/promise-function-async
		const sleepSpy = vi.fn(() => sleep(500));

		const testFn = async (item: { executionId: string }) => {
			await queue.enqueue(item.executionId);
			state[item.executionId] = 'started';
			await sleepSpy();
			queue.dequeue();
			state[item.executionId] = 'finished';
		};

		void Promise.all([
			testFn({ executionId: '1' }),
			testFn({ executionId: '2' }),
			testFn({ executionId: '3' }),
			testFn({ executionId: '4' }),
			testFn({ executionId: '5' }),
		]);

		// At T+0 seconds this method hasn't yielded to the event-loop, so no `testFn` calls are made
		expect(sleepSpy).toHaveBeenCalledTimes(0);
		expect(state).toEqual({});

		// At T+0.4 seconds the first `testFn` has been called, but hasn't resolved
		await vi.advanceTimersByTimeAsync(400);
		expect(sleepSpy).toHaveBeenCalledTimes(1);
		expect(state).toEqual({ 1: 'started' });

		// At T+0.5 seconds the first promise has resolved, and the second one has stared
		await vi.advanceTimersByTimeAsync(100);
		expect(sleepSpy).toHaveBeenCalledTimes(2);
		expect(state).toEqual({ 1: 'finished', 2: 'started' });

		// At T+1 seconds the first two promises have resolved, and the third one has stared
		await vi.advanceTimersByTimeAsync(500);
		expect(sleepSpy).toHaveBeenCalledTimes(3);
		expect(state).toEqual({ 1: 'finished', 2: 'finished', 3: 'started' });

		// If the fourth promise is removed, the fifth one is started in the next tick
		queue.remove('4');
		await vi.advanceTimersByTimeAsync(1);
		expect(sleepSpy).toHaveBeenCalledTimes(4);
		expect(state).toEqual({ 1: 'finished', 2: 'finished', 3: 'started', 5: 'started' });

		// at T+5 seconds, all but the fourth promise should be resolved
		await vi.advanceTimersByTimeAsync(4000);
		expect(sleepSpy).toHaveBeenCalledTimes(4);
		expect(state).toEqual({ 1: 'finished', 2: 'finished', 3: 'finished', 5: 'finished' });
	});

	describe('with a blocked execution', () => {
		/** One execution runs, and `waiting` executions wait. Returns the started ones, in order. */
		const setUp = async (waiting: string[]) => {
			const queue = new ConcurrencyQueue(1);
			const started: string[] = [];
			await queue.enqueue('running');
			for (const id of waiting) void queue.enqueue(id).then(() => started.push(id));
			return { queue, started };
		};
		const flush = async () => await vi.advanceTimersByTimeAsync(0);

		it('gives a free place to the next execution that is not blocked', async () => {
			const { queue, started } = await setUp(['1', '2']);

			queue.block('1');
			queue.dequeue();
			await flush();
			expect(started).toEqual(['2']);

			// Execution 2 has the only place, so execution 1 waits for it to end.
			queue.unblock('1');
			await flush();
			expect(started).toEqual(['2']);

			queue.dequeue();
			await flush();
			expect(started).toEqual(['2', '1']);
		});

		it('gives the place that it did not take to a later execution when it is removed', async () => {
			const { queue, started } = await setUp(['1']);

			queue.block('1');
			queue.dequeue();
			void queue.enqueue('2').then(() => started.push('2'));
			queue.remove('1');
			await flush();

			expect(started).toEqual(['2']);
			expect(queue.currentCapacity).toBe(0);
		});

		it('stays blocked until each block has ended', async () => {
			const { queue, started } = await setUp(['1']);

			queue.block('1');
			queue.block('1');
			queue.dequeue();
			queue.unblock('1');
			await flush();
			expect(started).toEqual([]);

			queue.unblock('1');
			await flush();
			expect(started).toEqual(['1']);
		});
	});

	it('should debounce emitting of the `concurrency-check` event', async () => {
		const queue = new ConcurrencyQueue(10);
		const emitSpy = vi.fn();
		queue.on('concurrency-check', emitSpy);

		// eslint-disable-next-line @typescript-eslint/promise-function-async
		Array.from({ length: 10 }, (_, i) => i).forEach(() => queue.enqueue('1'));

		expect(queue.currentCapacity).toBe(0);
		await vi.advanceTimersByTimeAsync(1000);
		expect(emitSpy).toHaveBeenCalledTimes(1);
	});
});
