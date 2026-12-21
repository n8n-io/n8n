import type { ExecutionLimitPolicyPageQueryDto } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { ExecutionLimitPoliciesController } from '../execution-limit-policies.controller';
import type { ExecutionLimitPolicyService } from '../execution-limit-policy.service';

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

describe('ExecutionLimitPoliciesController handlers', () => {
	const policyService = mock<ExecutionLimitPolicyService>();
	const controller = new ExecutionLimitPoliciesController(policyService);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('listPolicies resolves pagination, calls the service, and encodes nextCursor when more pages exist', async () => {
		const item = {
			id: 'policy-1',
			name: 'Starter',
			description: null,
			periodUnit: 'month' as const,
			maxExecutions: 1000,
			projectCount: 2,
			scopes: [],
		};
		policyService.listPolicies.mockResolvedValue({ items: [item], count: 3 });

		const firstPage = await controller.listPolicies(mock<AuthenticatedRequest>(), undefined, {
			limit: 1,
		} as ExecutionLimitPolicyPageQueryDto);

		expect(policyService.listPolicies).toHaveBeenCalledExactlyOnceWith({ offset: 0, limit: 1 });
		expect(firstPage.data).toEqual([item]);
		expect(firstPage.nextCursor).toEqual(expect.any(String));

		policyService.listPolicies.mockResolvedValue({ items: [item], count: 2 });

		const lastPage = await controller.listPolicies(mock<AuthenticatedRequest>(), undefined, {
			limit: 1,
			cursor: firstPage.nextCursor!,
		} as ExecutionLimitPolicyPageQueryDto);

		expect(policyService.listPolicies).toHaveBeenLastCalledWith({ offset: 1, limit: 1 });
		expect(lastPage).toEqual({ data: [item], nextCursor: null });
	});

	it('listPolicies throws BadRequestError for an invalid cursor', async () => {
		await expect(
			controller.listPolicies(mock<AuthenticatedRequest>(), undefined, {
				limit: 50,
				cursor: 'not-a-valid-cursor',
			} as ExecutionLimitPolicyPageQueryDto),
		).rejects.toThrow(BadRequestError);
		expect(policyService.listPolicies).not.toHaveBeenCalled();
	});
});
