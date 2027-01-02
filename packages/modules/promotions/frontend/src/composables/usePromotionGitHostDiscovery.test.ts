import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { effectScope, reactive, nextTick } from 'vue';

import { fetchPromotionBranches } from '../promotionsSettings.api';
import { usePromotionGitHostDiscovery } from './usePromotionGitHostDiscovery';

vi.mock('../promotionsSettings.api', () => ({
	fetchPromotionRepositories: vi.fn(),
	fetchPromotionBranches: vi.fn(),
}));

beforeEach(() => {
	vi.resetAllMocks();
	createTestingPinia();
	vi.mocked(fetchPromotionBranches).mockResolvedValue({
		data: [{ name: 'main', isDefault: true }],
		nextCursor: null,
	});
});

it('loads branches after repository selection and skips retry for an invalid search', async () => {
	const context = reactive<{ providerId: string; kind: 'branch'; repositoryId?: string }>({
		providerId: 'gitlab-1',
		kind: 'branch',
	});
	const scope = effectScope();
	try {
		const discovery = scope.run(() => usePromotionGitHostDiscovery(context));
		if (!discovery) throw new Error('The discovery scope did not start');
		await flushPromises();
		expect(fetchPromotionBranches).not.toHaveBeenCalled();
		context.repositoryId = '42';
		await nextTick();
		await flushPromises();
		expect(discovery.options.value).toEqual([{ value: 'main', label: 'main' }]);
		expect(discovery.loading.value).toBe(false);

		discovery.onSearch('a'.repeat(256));
		await discovery.retry();
		expect(fetchPromotionBranches).toHaveBeenCalledTimes(1);
	} finally {
		scope.stop();
	}
});
