import { LICENSE_FEATURES } from '@n8n/constants';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ExecutionLimitPoliciesController } from '../execution-limit-policies.controller';

describe('ExecutionLimitPoliciesController route metadata', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		ExecutionLimitPoliciesController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));

	it('mounts at /execution-limits/policies with listPolicies', () => {
		expect(metadata.basePath).toBe('/execution-limits/policies');
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual(['listPolicies']);
	});

	it.each(routeCases)(
		'$handlerName is gated by the executionLimits license feature',
		({ route }) => {
			expect(route.licenseFeature).toBe(LICENSE_FEATURES.EXECUTION_LIMITS);
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by the global-only executionLimit:read RBAC scope',
		({ route }) => {
			expect(route.accessScope).toEqual({
				scope: 'executionLimit:read',
				globalOnly: true,
			});
		},
	);
});
