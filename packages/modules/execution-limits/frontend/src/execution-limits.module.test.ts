import { setActivePinia } from 'pinia';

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
		// The first import of the module is slow in CI when the build cache misses.
	}, 30_000);
});
