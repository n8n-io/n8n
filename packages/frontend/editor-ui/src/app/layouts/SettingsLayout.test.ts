import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import SettingsLayout from './SettingsLayout.vue';
import { describe, it, expect, vi } from 'vitest';
import { ref } from 'vue';

const fetchWallet = vi.fn();
const isGatewayEnabled = ref(true);
vi.mock('@/app/composables/useAiGateway', () => ({
	useAiGateway: () => ({ fetchWallet, isEnabled: isGatewayEnabled }),
}));

const renderComponent = createComponentRenderer(SettingsLayout, {
	pinia: createTestingPinia(),
	global: {
		stubs: {
			AppNavigation: { template: '<nav data-test-id="app-navigation" />' },
			LayoutRouterView: { template: '<div>Settings Content</div>' },
		},
	},
});

describe('SettingsLayout', () => {
	it('shows the app navigation in the sidebar, which lists the settings pages', () => {
		const { getByTestId, container } = renderComponent();

		expect(container.querySelector('aside#sidebar')).toContainElement(
			getByTestId('app-navigation'),
		);
	});

	it('loads the Gateway credits balance for the settings panel', () => {
		fetchWallet.mockClear();
		isGatewayEnabled.value = true;
		renderComponent();
		expect(fetchWallet).toHaveBeenCalledTimes(1);

		fetchWallet.mockClear();
		isGatewayEnabled.value = false;
		renderComponent();
		expect(fetchWallet).not.toHaveBeenCalled();
	});

	it('shows the settings page in the content area, with no header', () => {
		const { getByText, container } = renderComponent();

		expect(container.querySelector('main#content')).toContainElement(getByText('Settings Content'));
		expect(container.querySelector('header#header')).not.toBeInTheDocument();
	});
});
