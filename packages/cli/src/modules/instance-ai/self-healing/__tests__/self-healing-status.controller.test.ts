import { getRouteCases } from '@test/controller-route-metadata';

import { SelfHealingStatusController } from '../self-healing-status.controller';

/**
 * Cross-project status and batch lookup routes do not carry a `:projectId` or `:workflowId`
 * path parameter, so no `@ProjectScope` can bind. Each handler filters per user, workflow,
 * and reviewer inside `SelfHealingConfigurationService` and `SelfHealingResultService`.
 */
describe('SelfHealingStatusController route access', () => {
	const routes = getRouteCases(SelfHealingStatusController);

	it('registers status and batch status routes', () => {
		expect(routes.map(({ route }) => `${route.method.toUpperCase()} ${route.path}`).sort()).toEqual(
			['GET /status', 'POST /executions/status', 'POST /workflows/status'],
		);
	});

	it.each(routes)(
		'$handlerName requires authentication and uses service filtering',
		({ route }) => {
			expect(route.skipAuth).toBe(false);
			expect(route.accessScope).toBeUndefined();
		},
	);
});
