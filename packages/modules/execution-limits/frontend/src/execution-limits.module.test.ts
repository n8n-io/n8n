import { setActivePinia } from 'pinia';

// The real store pulls in all of `@n8n/api-types`, which takes seconds to transform.
const useSettingsStore = vi.hoisted(() => vi.fn());
vi.mock('@n8n/stores/settings.store', () => ({ useSettingsStore }));

describe('ExecutionLimitsModule', () => {
	it('registers the guarded policies and instance policy routes without active Pinia', async () => {
		setActivePinia(undefined);

		const { ExecutionLimitsModule } = await import('./execution-limits.module');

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
				beforeEnter: expect.any(Function),
				meta,
			},
			{
				path: 'security/execution-limits/instance',
				name: 'ExecutionLimitsInstanceView',
				component: expect.any(Function),
				beforeEnter: expect.any(Function),
				meta,
			},
		]);
		for (const route of ExecutionLimitsModule.routes) {
			expect(route.meta.telemetry.getProperties()).toEqual({ feature: 'execution-limits' });
		}
		expect(ExecutionLimitsModule).not.toHaveProperty('settingsPages');
		expect(ExecutionLimitsModule).not.toHaveProperty('placeholderPage');
		expect(useSettingsStore).not.toHaveBeenCalled();
	});
});
