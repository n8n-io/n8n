import type { PutInstanceExecutionLimitDto } from '@n8n/api-types';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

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

	it('mounts at /execution-limits with the instance limit, instance usage and project usage routes', () => {
		expect(metadata.basePath).toBe('/execution-limits');
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual([
			'getInstanceLimit',
			'getInstanceUsage',
			'getProjectUsage',
			'listProjectUsage',
			'putInstanceLimit',
		]);
	});

	it('registers the project usage list before any /projects/:projectId route that would match it', () => {
		const paths = routeCases.map(({ route }) => route.path);
		const listIndex = paths.indexOf('/projects/usage');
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

	it.each(routeCases.filter(({ handlerName }) => handlerName !== 'getProjectUsage'))(
		'$handlerName is gated by a global-only executionLimit:* RBAC scope',
		({ handlerName, route }) => {
			expect(route.accessScope?.globalOnly).toBe(true);
			expect(route.accessScope?.scope).toBe(
				handlerName === 'putInstanceLimit' ? 'executionLimit:update' : 'executionLimit:read',
			);
		},
	);

	it('gates getProjectUsage by projectExecutionLimit:read on the project', () => {
		const route = metadata.routes.get('getProjectUsage');

		expect(route?.accessScope).toEqual({ scope: 'projectExecutionLimit:read', globalOnly: false });
	});
});

describe('ExecutionLimitsController handlers', () => {
	const service = mock<ExecutionLimitsService>();
	const controller = new ExecutionLimitsController(service);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('getInstanceLimit maps instanceMaxExecutions to maxExecutions', async () => {
		service.getSettings.mockResolvedValue({
			periodUnit: 'month',
			instanceMaxExecutions: 100_000,
			defaultProjectMaxExecutions: 10_000,
		});

		expect(await controller.getInstanceLimit()).toEqual({
			periodUnit: 'month',
			maxExecutions: 100_000,
			defaultProjectMaxExecutions: 10_000,
		});
	});

	it('getInstanceUsage maps the usage and the limit to the usage DTO', async () => {
		service.getInstanceUsage.mockResolvedValue({
			usage: {
				scope: { type: 'instance' },
				period: {
					unit: 'month',
					firstDay: '2026-11-01',
					lastDay: '2026-11-30',
					resetsAt: new Date('2026-12-01T00:00:00.000Z'),
				},
				executions: 40,
				lastCountedAt: null,
			},
			maxExecutions: 100,
		});

		expect(await controller.getInstanceUsage()).toEqual({
			periodUnit: 'month',
			periodStart: '2026-11-01',
			resetsAt: '2026-12-01T00:00:00.000Z',
			maxExecutions: 100,
			workflowExecutions: 40,
			remaining: 60,
		});
	});

	const projectUsage = (projectId: string, executions: number) => ({
		scope: { type: 'project' as const, projectId },
		period: {
			unit: 'week' as const,
			firstDay: '2026-11-30',
			lastDay: '2026-12-06',
			resetsAt: new Date('2026-12-07T00:00:00.000Z'),
		},
		executions,
		lastCountedAt: null,
	});

	it('getProjectUsage maps the usage and the policy to the project usage DTO', async () => {
		service.getProjectUsage.mockResolvedValue({
			projectId: 'p1',
			usage: projectUsage('p1', 30),
			limits: { periodUnit: 'week', maxExecutions: 50, policy: { id: 'policy-1', name: 'Team' } },
		});

		expect(await controller.getProjectUsage(mock<AuthenticatedRequest>(), undefined, 'p1')).toEqual(
			{
				projectId: 'p1',
				periodUnit: 'week',
				periodStart: '2026-11-30',
				resetsAt: '2026-12-07T00:00:00.000Z',
				maxExecutions: 50,
				workflowExecutions: 30,
				remaining: 20,
				source: 'policy',
				policyId: 'policy-1',
				policyName: 'Team',
			},
		);
		expect(service.getProjectUsage).toHaveBeenCalledExactlyOnceWith('p1');
	});

	it('listProjectUsage passes skip and take as offset and limit, and returns the count and the items', async () => {
		service.listProjectUsage.mockResolvedValue({
			items: [
				{
					projectId: 'p1',
					usage: projectUsage('p1', 30),
					limits: { periodUnit: 'week', maxExecutions: null, policy: { id: 'own', name: null } },
				},
			],
			count: 3,
		});

		const result = await controller.listProjectUsage(mock<AuthenticatedRequest>(), undefined, {
			skip: 2,
			take: 1,
		});

		expect(service.listProjectUsage).toHaveBeenCalledExactlyOnceWith({ offset: 2, limit: 1 });
		expect(result).toEqual({
			count: 3,
			data: [
				expect.objectContaining({
					projectId: 'p1',
					maxExecutions: null,
					remaining: null,
					source: 'project',
					policyId: null,
					policyName: null,
				}),
			],
		});
	});

	it('putInstanceLimit forwards fields, user id and loginId from request context', async () => {
		service.updateSettings.mockResolvedValue({
			periodUnit: 'week',
			instanceMaxExecutions: 500,
			defaultProjectMaxExecutions: 100,
		});
		const req = mock<AuthenticatedRequest>({
			user: mock<User>({ id: 'user-1' }),
			ctx: {
				security: {
					subIdentityId: 'login-1',
				} as AuthenticatedRequest['ctx'] extends { security?: infer S } ? S : never,
			},
		});
		const dto = {
			periodUnit: 'week',
			maxExecutions: 500,
			defaultProjectMaxExecutions: 100,
		} as PutInstanceExecutionLimitDto;

		const result = await controller.putInstanceLimit(req, undefined, dto);

		expect(service.updateSettings).toHaveBeenCalledWith(
			{
				periodUnit: 'week',
				instanceMaxExecutions: 500,
				defaultProjectMaxExecutions: 100,
			},
			{ userId: 'user-1', loginId: 'login-1', publicApi: false },
		);
		expect(result).toEqual({
			periodUnit: 'week',
			maxExecutions: 500,
			defaultProjectMaxExecutions: 100,
		});
	});
});
