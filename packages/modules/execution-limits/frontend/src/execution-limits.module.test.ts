import { setActivePinia } from 'pinia';

describe('ExecutionLimitsModule', () => {
	it('registers a guarded settings route without active Pinia', async () => {
		setActivePinia(undefined);

		const { ExecutionLimitsModule } = await import('./execution-limits.module');

		expect(ExecutionLimitsModule.id).toBe('execution-limits');
		expect(ExecutionLimitsModule.routes).toEqual([
			{
				path: 'security/execution-limits',
				name: 'ExecutionLimitsView',
				component: expect.any(Function),
				beforeEnter: expect.any(Function),
				meta: {
					layout: 'settings',
					middleware: ['authenticated', 'enterprise', 'rbac', 'custom'],
					middlewareOptions: {
						enterprise: { feature: 'executionLimits' },
						rbac: { scope: 'executionLimit:read' },
					},
					telemetry: { pageCategory: 'settings', getProperties: expect.any(Function) },
				},
			},
		]);
		expect(ExecutionLimitsModule.routes[0].meta.telemetry.getProperties()).toEqual({
			feature: 'execution-limits',
		});
		expect(ExecutionLimitsModule).not.toHaveProperty('settingsPages');
		expect(ExecutionLimitsModule).not.toHaveProperty('placeholderPage');
	});
});
