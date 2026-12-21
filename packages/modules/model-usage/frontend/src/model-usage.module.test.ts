import type { FrontendSettings } from '@n8n/api-types';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { Scope } from '@n8n/permissions';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router';

import { MODEL_USAGE_VIEW } from './model-usage.constants';
import { ModelUsageModule } from './model-usage.module';

const stub = { render: () => null };
const settingsPage = () =>
	ModelUsageModule.settingsPages?.find((item) => item.id === 'settings-model-usage');

function setUp({ active = true, enabled = true, scopes = ['modelUsage:read'] as Scope[] } = {}) {
	const settingsStore = useSettingsStore();
	settingsStore.settings = {
		activeModules: active ? ['model-usage'] : [],
	} as unknown as FrontendSettings;
	settingsStore.moduleSettings = { 'model-usage': { enabled, retentionDays: 31 } };
	useRBACStore().setGlobalScopes(scopes);
}

function createTestRouter() {
	const route = ModelUsageModule.routes?.find((candidate) => candidate.name === MODEL_USAGE_VIEW);
	if (!route) throw new Error('No model usage route');
	return createRouter({
		history: createMemoryHistory(),
		routes: [
			{
				path: '/settings',
				name: VIEWS.SETTINGS,
				component: stub,
				children: [{ ...route, component: stub } as RouteRecordRaw],
			},
		],
	});
}

describe('ModelUsageModule', () => {
	it('has the id of the backend module', () => {
		expect(ModelUsageModule.id).toBe('model-usage');
	});

	it('registers a settings route that needs the modelUsage:read scope', () => {
		expect(ModelUsageModule.routes).toEqual([
			{
				path: 'model-usage',
				name: MODEL_USAGE_VIEW,
				component: expect.any(Function),
				beforeEnter: expect.any(Function),
				meta: {
					layout: 'settings',
					middleware: ['authenticated', 'rbac', 'custom'],
					middlewareOptions: { rbac: { scope: 'modelUsage:read' } },
					telemetry: { pageCategory: 'settings' },
				},
			},
		]);
	});

	describe('settings link', () => {
		it('is last in the AI section with a Preview badge, for a user who may read usage while it is recorded', () => {
			setUp();

			expect(settingsPage()).toMatchObject({
				section: 'ai',
				order: 80,
				label: 'AI usage',
				preview: true,
				available: true,
			});
		});

		it.each([
			['the user may not read usage', { scopes: [] }],
			['the instance does not record calls', { enabled: false }],
			['the module is not active', { active: false }],
		])('is hidden when %s', (_case, state) => {
			setUp(state);

			expect(settingsPage()?.available).toBe(false);
		});
	});

	describe('route', () => {
		it('opens while the instance records calls', async () => {
			setUp();
			const router = createTestRouter();

			await router.push({ name: MODEL_USAGE_VIEW });

			expect(router.currentRoute.value.name).toBe(MODEL_USAGE_VIEW);
		});

		it('goes back to the settings when the instance does not record calls', async () => {
			setUp({ enabled: false });
			const router = createTestRouter();

			await router.push({ name: MODEL_USAGE_VIEW });

			expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS);
		});
	});
});
