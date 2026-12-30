import { createTestingPinia } from '@pinia/testing';
import { nextTick, reactive } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import { FORCE_FIRST_WORKFLOW_ROUTE_NAME } from '@/experiments/forceFirstWorkflow/constants';

import AppBanners from './AppBanners.vue';

const route = reactive<{ name: string }>({ name: 'WorkflowsView' });

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRoute: () => route,
}));

const renderComponent = createComponentRenderer(AppBanners, {
	global: {
		stubs: { BannerStack: { template: '<div data-test-id="banner-stack" />' } },
	},
});

describe('AppBanners', () => {
	beforeEach(() => {
		route.name = 'WorkflowsView';
	});

	it('shows the banners on a usual page', () => {
		const { getByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(getByTestId('banner-stack')).toBeInTheDocument();
	});

	it('shows no banner on the page of the demo', () => {
		route.name = VIEWS.DEMO;
		const { queryByTestId } = renderComponent({ pinia: createTestingPinia() });

		expect(queryByTestId('banner-stack')).not.toBeInTheDocument();
	});

	describe('the first workflow flow', () => {
		it('hides the banners, so the flow fits the screen', () => {
			route.name = FORCE_FIRST_WORKFLOW_ROUTE_NAME;
			const { queryByTestId } = renderComponent({ pinia: createTestingPinia() });

			expect(queryByTestId('banner-stack')).not.toBeInTheDocument();
		});

		it('clears the height of the banners, so menus keep no distance for them', () => {
			route.name = FORCE_FIRST_WORKFLOW_ROUTE_NAME;
			const pinia = createTestingPinia();
			renderComponent({ pinia });

			expect(useBannersStore(pinia).updateBannersHeight).toHaveBeenCalledWith(0);
		});

		it('brings the banners back when the user leaves the flow', async () => {
			route.name = FORCE_FIRST_WORKFLOW_ROUTE_NAME;
			const { queryByTestId } = renderComponent({ pinia: createTestingPinia() });
			expect(queryByTestId('banner-stack')).not.toBeInTheDocument();

			route.name = 'WorkflowsView';
			await nextTick();

			expect(queryByTestId('banner-stack')).toBeInTheDocument();
		});
	});
});
