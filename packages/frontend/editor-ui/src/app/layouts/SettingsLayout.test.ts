import { createTestingPinia } from '@pinia/testing';
import { createRouter, createWebHistory } from 'vue-router';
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
			LayoutRouterView: { template: '<div>Settings Content</div>' },
		},
	},
});

describe('SettingsLayout', () => {
	it('holds the place of the app navigation in the sidebar', () => {
		const { getByTestId, container } = renderComponent();

		expect(container.querySelector('aside#sidebar')).toContainElement(getByTestId('app-sidebar'));
	});

	it('shows the open settings page in the content area', () => {
		const { getByText, container } = renderComponent();

		expect(container.querySelector('main#content')).toContainElement(getByText('Settings Content'));
	});

	it('shows no header', () => {
		const { container } = renderComponent();

		expect(container.querySelector('header#header')).not.toBeInTheDocument();
	});
});
