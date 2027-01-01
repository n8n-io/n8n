import { LICENSE_FEATURES } from '@n8n/constants';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';

import { ExecutionLimitPoliciesController } from '../execution-limit-policies.controller';

const scopeByHandler: Record<string, string> = {
	listPolicies: 'executionLimit:read',
	getPolicy: 'executionLimit:read',
	createPolicy: 'executionLimit:update',
	updatePolicy: 'executionLimit:update',
	deletePolicy: 'executionLimit:update',
	duplicatePolicy: 'executionLimit:update',
	listProjectsOfPolicy: 'executionLimit:read',
	assignPolicyToProjects: 'executionLimit:update',
	unassignPolicyFromProjects: 'executionLimit:update',
};

describe('ExecutionLimitPoliciesController route metadata', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		ExecutionLimitPoliciesController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));

	it('mounts at /execution-limits/policies with the policy routes', () => {
		expect(metadata.basePath).toBe('/execution-limits/policies');
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual(
			Object.keys(scopeByHandler).sort(),
		);
	});

	it.each(routeCases)(
		'$handlerName is gated by the executionLimits license feature',
		({ route }) => {
			expect(route.licenseFeature).toBe(LICENSE_FEATURES.EXECUTION_LIMITS);
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by its global-only RBAC scope',
		({ handlerName, route }) => {
			expect(route.accessScope).toEqual({
				scope: scopeByHandler[handlerName],
				globalOnly: true,
			});
		},
	);
});
