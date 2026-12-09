import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';
import type { IMenuItem } from '@n8n/design-system';
import { createComponentRenderer } from '@/__tests__/render';
import BottomMenu from './BottomMenu.vue';

const setSettingsItemRefMock = vi.hoisted(() => vi.fn());

vi.mock('@/experiments/gatewayCreditsTopUpNudges/composables/useBalanceBadgeVariant', () => ({
	useBalanceBadgeVariant: () => ({ trackExposureWhenLow: () => setSettingsItemRefMock }),
}));

const creditsItem: IMenuItem = {
	id: 'settings-n8n-connect',
	label: 'Gateway credits',
	creditsTag: '$0.20 left',
	creditsTagVariant: 'warning',
};
const settingsItem: IMenuItem = {
	id: 'settings',
	label: 'Settings',
	icon: 'settings',
	children: [{ id: 'settings-users', label: 'Users' }, creditsItem],
};

const renderComponent = createComponentRenderer(BottomMenu, {
	props: { items: [settingsItem], isCollapsed: false },
});

describe('BottomMenu', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('shows the Gateway credits balance in its badge color', async () => {
		const { getByTestId, findByText } = renderComponent({ pinia: createTestingPinia() });

		await userEvent.click(within(getByTestId('main-sidebar-settings')).getByTestId('menu-item'));

		const badge = await findByText('$0.20 left');
		expect(badge.closest('.n8n-badge')?.className).toContain('warning');
	});

	it('shows the Gateway credits balance in green without a badge color', async () => {
		const plainCreditsItem: IMenuItem = { ...creditsItem, creditsTagVariant: undefined };
		const { getByTestId, findByText } = renderComponent({
			pinia: createTestingPinia(),
			props: { items: [{ ...settingsItem, children: [plainCreditsItem] }] },
		});

		await userEvent.click(within(getByTestId('main-sidebar-settings')).getByTestId('menu-item'));

		const badge = await findByText('$0.20 left');
		expect(badge.closest('.n8n-badge')?.className).toContain('success');
	});

	it('gives the settings rows to the exposure tracking of the badge', async () => {
		const { getByTestId, findByText } = renderComponent({ pinia: createTestingPinia() });

		await userEvent.click(within(getByTestId('main-sidebar-settings')).getByTestId('menu-item'));
		await findByText('$0.20 left');

		expect(setSettingsItemRefMock).toHaveBeenCalledWith('settings-n8n-connect', expect.anything());
	});
});
