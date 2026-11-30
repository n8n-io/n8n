import { sleepUnlessAborted } from '../promises';

describe('sleepUnlessAborted', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('resolves after the given time', async () => {
		let resolved = false;
		void sleepUnlessAborted(300, undefined).then(() => {
			resolved = true;
		});

		await vi.advanceTimersByTimeAsync(299);
		expect(resolved).toBe(false);

		await vi.advanceTimersByTimeAsync(1);
		expect(resolved).toBe(true);
	});

	it('resolves at once when the signal aborts during the wait', async () => {
		const controller = new AbortController();
		let resolved = false;
		void sleepUnlessAborted(300, controller.signal).then(() => {
			resolved = true;
		});

		controller.abort();
		await vi.advanceTimersByTimeAsync(0);

		expect(resolved).toBe(true);
	});

	it('resolves at once when the signal has already aborted', async () => {
		const controller = new AbortController();
		controller.abort();
		let resolved = false;
		void sleepUnlessAborted(300, controller.signal).then(() => {
			resolved = true;
		});

		await vi.advanceTimersByTimeAsync(0);

		expect(resolved).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});
});
