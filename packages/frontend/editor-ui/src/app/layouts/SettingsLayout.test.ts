import { createTestingPinia } from '@pinia/testing';
import { createRouter, createWebHistory } from 'vue-router';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import SettingsLayout from './SettingsLayout.vue';
import { VIEWS } from '@n8n/frontend-constants/views';
import { describe, it, expect } from 'vitest';

const component = { template: '<div />' };

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{ path: '/', name: VIEWS.HOMEPAGE, component },
		{
			path: '/settings',
			name: VIEWS.SETTINGS,
			component,
			redirect: { name: VIEWS.PERSONAL_SETTINGS },
			children: [
				{ path: 'personal', name: VIEWS.PERSONAL_SETTINGS, component },
				{ path: 'api', name: VIEWS.API_SETTINGS, component },
			],
		},
	],
});

const renderComponent = createComponentRenderer(SettingsLayout, {
	pinia: createTestingPinia(),
	global: {
		plugins: [router],
		stubs: {
			AppSidebar: { template: '<div data-test-id="app-sidebar" />' },
			SettingsSidebar: {
				template:
					'<div data-test-id="settings-sidebar"><button data-test-id="back" @click="$emit(\'return\')">Back</button></div>',
			},
			LayoutRouterView: { template: '<div>Settings Content</div>' },
		},
	},
});

describe('SettingsLayout', () => {
	it('holds the place of the app navigation in the sidebar', () => {
		const { getByTestId, container } = renderComponent();

		expect(container.querySelector('aside#sidebar')).toContainElement(getByTestId('app-sidebar'));
	});

	it('lists the settings pages in the content area, beside the open page', () => {
		const { getByTestId, getByText, container } = renderComponent();
		const content = container.querySelector('main#content');

		expect(content).toContainElement(getByTestId('settings-sidebar'));
		expect(content).toContainElement(getByText('Settings Content'));
		expect(container.querySelector('aside#sidebar')).not.toContainElement(
			getByTestId('settings-sidebar'),
		);
	});

	it('shows no header', () => {
		const { container } = renderComponent();

		expect(container.querySelector('header#header')).not.toBeInTheDocument();
	});

	it('leaves the settings when the back link is clicked', async () => {
		await router.push('/settings/api');
		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('back'));

		expect(router.currentRoute.value.path).not.toMatch(/^\/settings/);
	});
});
