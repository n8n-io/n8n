import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { within } from '@testing-library/vue';
import type { IMenuItem } from '@n8n/design-system';
import { createComponentRenderer } from '@/__tests__/render';
import BottomMenu from './BottomMenu.vue';

const renderComponent = createComponentRenderer(BottomMenu);

describe('BottomMenu', () => {
	it.each([
		{ creditsTagVariant: 'warning' as const, color: 'warning' },
		{ creditsTagVariant: undefined, color: 'success' },
	])('shows the Gateway credits balance in $color', async ({ creditsTagVariant, color }) => {
		const settingsItem: IMenuItem = {
			id: 'settings',
			label: 'Settings',
			icon: 'settings',
			children: [
				{
					id: 'settings-n8n-connect',
					label: 'Gateway credits',
					creditsTag: '$0.20 left',
					creditsTagVariant,
				},
			],
		};
		const { getByTestId, findByText } = renderComponent({
			pinia: createTestingPinia(),
			props: { items: [settingsItem], isCollapsed: false },
		});

		await userEvent.click(within(getByTestId('main-sidebar-settings')).getByTestId('menu-item'));

		const badge = await findByText('$0.20 left');
		expect(badge.closest('.n8n-badge')?.className).toContain(color);
	});
});
