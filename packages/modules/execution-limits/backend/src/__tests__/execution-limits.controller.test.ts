import type { PutInstanceExecutionLimitDto } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { ServerResponse } from 'node:http';
import { mock } from 'vitest-mock-extended';

import type { ExecutionLimitAssignmentService } from '../execution-limit-assignment.service';
import { ExecutionLimitsController } from '../execution-limits.controller';
import type { ExecutionLimitsService } from '../execution-limits.service';

describe('ExecutionLimitsController route metadata', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		ExecutionLimitsController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));

	it('mounts the limit, status and scope policy routes at /execution-limits', () => {
		expect(metadata.basePath).toBe('/execution-limits');
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual([
			'deleteScopePolicy',
			'getInstanceLimit',
			'getInstanceStatus',
			'getProjectStatus',
			'getScopePolicy',
			'listProjectStatus',
			'putInstanceLimit',
			'putScopePolicy',
		]);
	});

	it('registers the project status list before any /projects/:projectId route that would match it', () => {
		const paths = routeCases.map(({ route }) => route.path);
		const listIndex = paths.indexOf('/projects/status');
		const firstMatchingIndex = paths.findIndex((path) => /^\/projects\/:[^/]+$/.test(path));

		expect(listIndex).toBeGreaterThanOrEqual(0);
		expect(firstMatchingIndex === -1 || listIndex < firstMatchingIndex).toBe(true);
	});

	it.each(routeCases)(
		'$handlerName is gated by the executionLimits license feature',
		({ route }) => {
			expect(route.licenseFeature).toBe(LICENSE_FEATURES.EXECUTION_LIMITS);
		},
	);

	it.each(routeCases.filter(({ handlerName }) => handlerName !== 'getProjectStatus'))(
		'$handlerName is gated by a global-only executionLimit:* RBAC scope',
		({ route }) => {
			expect(route.accessScope?.globalOnly).toBe(true);
			expect(route.accessScope?.scope).toBe(
				route.method === 'get' ? 'executionLimit:read' : 'executionLimit:update',
			);
		},
	);

	it('gates getProjectStatus by projectExecutionLimit:read on the project', () => {
		const route = metadata.routes.get('getProjectStatus');

		expect(route?.accessScope).toEqual({ scope: 'projectExecutionLimit:read', globalOnly: false });
	});
});

describe('ExecutionLimitsController handlers', () => {
	const service = mock<ExecutionLimitsService>();
	const assignmentService = mock<ExecutionLimitAssignmentService>();
	const controller = new ExecutionLimitsController(service, assignmentService);
	const req = mock<AuthenticatedRequest>({
		user: mock<User>({ id: 'user-1' }),
		ctx: { security: mock({ subIdentityId: 'login-1' }) },
	});

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('getScopePolicy returns a null policy for an empty scope', async () => {
		assignmentService.getScopePolicy.mockResolvedValue(null);

		const result = await controller.getScopePolicy(req, undefined, 'personalProjects');

		expect(assignmentService.getScopePolicy).toHaveBeenCalledExactlyOnceWith('personalProjects');
		expect(result).toEqual({ policy: null });
	});

	it('putScopePolicy assigns the policy as the signed-in user and returns it', async () => {
		const policy = {
			id: 'policy-1',
			name: 'Standard',
			description: 'Monthly limit',
			periodUnit: 'month',
			maxExecutions: 1000,
		} as const;
		assignmentService.assignPolicyToScope.mockResolvedValue(policy);

		const result = await controller.putScopePolicy(req, undefined, 'newProjects', {
			policyId: policy.id,
		});

		expect(assignmentService.assignPolicyToScope).toHaveBeenCalledExactlyOnceWith(
			'policy-1',
			'newProjects',
			{ userId: 'user-1', loginId: 'login-1', publicApi: false },
		);
		expect(result).toEqual({ policy });
	});

	it('deleteScopePolicy removes the policy as the signed-in user and returns 204', async () => {
		const res = mock<ServerResponse>();

		await controller.deleteScopePolicy(req, res, 'personalProjects');

		expect(assignmentService.unassignPolicyFromScope).toHaveBeenCalledExactlyOnceWith(
			'personalProjects',
			{ userId: 'user-1', loginId: 'login-1', publicApi: false },
		);
		expect(res.statusCode).toBe(204);
		expect(res.end).toHaveBeenCalledExactlyOnceWith();
	});

	it('putInstanceLimit forwards fields, user id and loginId from request context', async () => {
		service.updateInstanceLimits.mockResolvedValue({ periodUnit: 'week', maxExecutions: 500 });
		const dto = {
			periodUnit: 'week',
			maxExecutions: 500,
		} as PutInstanceExecutionLimitDto;

		const result = await controller.putInstanceLimit(req, undefined, dto);

		expect(service.updateInstanceLimits).toHaveBeenCalledWith(
			{ periodUnit: 'week', maxExecutions: 500 },
			{ userId: 'user-1', loginId: 'login-1', publicApi: false },
		);
		expect(result).toEqual({
			periodUnit: 'week',
			maxExecutions: 500,
		});
	});
});
