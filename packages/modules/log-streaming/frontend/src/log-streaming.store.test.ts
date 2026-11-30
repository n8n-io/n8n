import { useLogStreamingStore } from './log-streaming.store';

describe('useLogStreamingStore', () => {
	it('starts not ready and flips once marked', () => {
		const store = useLogStreamingStore();

		expect(store.isReady).toBe(false);

		store.markReady();

		expect(store.isReady).toBe(true);
	});
});
