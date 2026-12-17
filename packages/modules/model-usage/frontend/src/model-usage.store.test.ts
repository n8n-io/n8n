import { useModelUsageStore } from './model-usage.store';

describe('useModelUsageStore', () => {
	it('starts not ready and flips once marked', () => {
		const store = useModelUsageStore();

		expect(store.isReady).toBe(false);

		store.markReady();

		expect(store.isReady).toBe(true);
	});
});
