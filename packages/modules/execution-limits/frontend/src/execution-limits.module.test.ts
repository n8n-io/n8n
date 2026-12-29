import { defaultSettings } from '@n8n/frontend-test-utils';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import {
	EXECUTION_LIMITS_MODULE_ID,
	EXECUTION_LIMITS_PROJECT_POLICIES_ENV_FLAG,
	EXECUTION_LIMITS_READ_SCOPE,
} from './execution-limits.constants';

setActivePinia(undefined);
const { ExecutionLimitsModule } = await import('./execution-limits.module');

function createExecutionLimitsRouter() {
	const children = ExecutionLimitsModule.routes.map((route) => ({
		...route,
		component: { template: '<div />' },
	}));
	return createRouter({
		history: createMemoryHistory(),
		routes: [{ path: '/settings', component: { template: '<router-view />' }, children }],
	});
}

function openExecutionLimits({ isProjectPoliciesFlagOn }: { isProjectPoliciesFlagOn: boolean }) {
	setActivePinia(createPinia());
	const settingsStore = useSettingsStore();
	settingsStore.settings.activeModules = [EXECUTION_LIMITS_MODULE_ID];
	settingsStore.settings.enterprise = { ...defaultSettings.enterprise, executionLimits: true };
	settingsStore.settings.envFeatureFlags = isProjectPoliciesFlagOn
		? { [EXECUTION_LIMITS_PROJECT_POLICIES_ENV_FLAG]: 'true' }
		: {};
	useRBACStore().setGlobalScopes([EXECUTION_LIMITS_READ_SCOPE]);
}

describe('ExecutionLimitsModule', () => {
	it('registers the policies, instance policy and policy routes without active Pinia', () => {
		expect(ExecutionLimitsModule.id).toBe('execution-limits');
		const meta = {
			layout: 'settings',
			middleware: ['authenticated', 'enterprise', 'rbac', 'custom'],
			middlewareOptions: {
				enterprise: { feature: 'executionLimits' },
				rbac: { scope: 'executionLimit:read' },
			},
			telemetry: { pageCategory: 'settings', getProperties: expect.any(Function) },
		};
		expect(ExecutionLimitsModule.routes).toEqual([
			{
				path: 'security/execution-limits',
				name: 'ExecutionLimitsView',
				component: expect.any(Function),
				meta,
			},
			{
				path: 'security/execution-limits/instance',
				name: 'ExecutionLimitsInstanceView',
				component: expect.any(Function),
				meta,
			},
			{
				path: 'security/execution-limits/policies/:policyId',
				name: 'ExecutionLimitsPolicyView',
				component: expect.any(Function),
				meta,
				beforeEnter: expect.any(Function),
			},
		]);
		for (const route of ExecutionLimitsModule.routes) {
			expect(route.meta.telemetry.getProperties()).toEqual({ feature: 'execution-limits' });
		}
		expect(ExecutionLimitsModule).not.toHaveProperty('settingsPages');
		expect(ExecutionLimitsModule).not.toHaveProperty('placeholderPage');
	});

	it.each([
		{ isProjectPoliciesFlagOn: true, routeName: 'ExecutionLimitsPolicyView' },
		{ isProjectPoliciesFlagOn: false, routeName: 'ExecutionLimitsView' },
	])(
		'opens $routeName for a direct link to a policy when the project policies flag is on: $isProjectPoliciesFlagOn',
		async ({ isProjectPoliciesFlagOn, routeName }) => {
			openExecutionLimits({ isProjectPoliciesFlagOn });
			const router = createExecutionLimitsRouter();

			await router.push('/settings/security/execution-limits/policies/p1');

			expect(router.currentRoute.value.name).toBe(routeName);
		},
	);
});
