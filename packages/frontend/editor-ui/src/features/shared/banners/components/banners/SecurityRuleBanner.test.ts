import { createPinia, setActivePinia } from 'pinia';
import type { MockInstance } from 'vitest';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createRouter, createMemoryHistory } from 'vue-router';
import { VIEWS } from '@n8n/frontend-constants/views';
import * as restApiClient from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createComponentRenderer } from '@/__tests__/render';
import { useBannersStore } from '@/features/shared/banners/banners.store';
import SecurityRuleBanner from './SecurityRuleBanner.vue';

const router = createRouter({
	history: createMemoryHistory(),
	routes: [
		{ path: '/', component: { template: '<div />' } },
		{
			path: '/settings/security-center',
			name: VIEWS.SECURITY_CENTER,
			component: { template: '<div />' },
		},
	],
});

const renderComponent = createComponentRenderer(SecurityRuleBanner, {
	global: { plugins: [router] },
});

const props = { name: 'security-rule-git-node', content: 'The Git node is blocked.' };

describe('SecurityRuleBanner', () => {
	let dismissSpy: MockInstance<typeof restApiClient.dismissBannerPermanently>;

	beforeEach(async () => {
		setActivePinia(createPinia());
		const settingsStore = useSettingsStore();
		settingsStore.settings = {
			...settingsStore.settings,
			activeModules: ['security-center'],
			banners: { dismissed: [] },
		};
		settingsStore.moduleSettings = {
			'security-center': {
				banners: [
					{ ruleId: 'git-node', text: 'The Git node is blocked.', severity: 'high' },
					{ ruleId: 'ssh-node', text: 'The SSH node is blocked.', severity: 'medium' },
				],
			},
		};
		useRBACStore().setGlobalScopes(['securityCenter:list']);
		useBannersStore().loadSecurityRuleBanners();
		dismissSpy = vi.spyOn(restApiClient, 'dismissBannerPermanently').mockResolvedValue();
		await router.push('/');
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	const dismissedNames = () => dismissSpy.mock.calls.map(([, data]) => data.bannerName);

	it('should start with a bold security update prefix', () => {
		renderComponent({ props });

		const prefix = screen.getByTestId('security-rule-banner-prefix');
		expect(prefix.tagName).toBe('STRONG');
		expect(prefix).toHaveTextContent('Security update:');
	});

	it('should show the rule text', () => {
		renderComponent({ props });

		expect(screen.getByTestId('security-rule-banner-text')).toHaveTextContent(
			'The Git node is blocked.',
		);
	});

	it('should dismiss all rule banners on close', async () => {
		renderComponent({ props });

		await userEvent.click(screen.getByTestId('banner-security-rule-git-node-close'));

		await waitFor(() =>
			expect(dismissedNames()).toEqual(['security-rule-git-node', 'security-rule-ssh-node']),
		);
		expect(useBannersStore().bannerStack).toEqual([]);
	});

	it('should open the Security Center and dismiss all rule banners on View settings', async () => {
		renderComponent({ props });

		await userEvent.click(screen.getByTestId('security-rule-banner-view-settings'));

		await waitFor(() =>
			expect(router.currentRoute.value.fullPath).toBe('/settings/security-center'),
		);
		expect(dismissedNames()).toEqual(['security-rule-git-node', 'security-rule-ssh-node']);
		expect(useBannersStore().bannerStack).toEqual([]);
	});
});
