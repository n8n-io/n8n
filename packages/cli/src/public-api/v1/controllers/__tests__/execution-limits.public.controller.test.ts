import type { PutInstanceExecutionLimitDto } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import { ExecutionLimitsService } from '@n8n/backend-module-execution-limits';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest, User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { ServiceUnavailableError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { ExecutionLimitsPublicController } from '../execution-limits.public.controller';

describe('ExecutionLimitsPublicController route metadata', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		ExecutionLimitsPublicController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));

	it('mounts at /execution-limits with the instance limit, instance usage and project usage routes', () => {
		expect(metadata.basePath).toBe('/execution-limits');
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual([
			'getInstanceExecutionLimit',
			'getInstanceExecutionUsage',
			'getProjectExecutionUsage',
			'listProjectExecutionUsage',
			'putInstanceExecutionLimit',
		]);
	});

	it('registers the project usage list before any /projects/:projectId route that would match it', () => {
		const paths = routeCases.map(({ route }) => route.path);
		const listIndex = paths.indexOf('/projects/usage');
		const firstMatchingIndex = paths.findIndex((path) => /^\/projects\/:[^/]+$/.test(path));

		expect(listIndex).toBeGreaterThanOrEqual(0);
		expect(firstMatchingIndex === -1 || listIndex < firstMatchingIndex).toBe(true);
	});

	it('documents 404 for the usage route of one project', () => {
		const route = metadata.routes.get('getProjectExecutionUsage');

		expect(route?.errorResponses?.some((response) => response.status === 404)).toBe(true);
	});

	it.each(routeCases)(
		'$handlerName requires the matching API key scope',
		({ handlerName, route }) => {
			expect(route.apiKeyScope).toBe(
				handlerName === 'putInstanceExecutionLimit'
					? 'executionLimit:update'
					: 'executionLimit:read',
			);
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by a global-only executionLimit:* RBAC check',
		({ handlerName, route }) => {
			expect(route.accessScope?.globalOnly).toBe(true);
			expect(route.accessScope?.scope).toBe(
				handlerName === 'putInstanceExecutionLimit'
					? 'executionLimit:update'
					: 'executionLimit:read',
			);
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by the executionLimits license feature',
		({ route }) => {
			expect(route.licenseFeature).toBe(LICENSE_FEATURES.EXECUTION_LIMITS);
		},
	);

	it.each(routeCases)(
		'$handlerName starts its summary with Preview: and documents 503',
		({ route }) => {
			expect(route.summary).toMatch(/^Preview:/);
			expect(route.successStatus).toBe(200);
			expect(route.responseDto).toBeDefined();
			expect(route.errorResponses?.some((response) => response.status === 503)).toBe(true);
		},
	);
});

describe('ExecutionLimitsPublicController with the module disabled', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const controller = new ExecutionLimitsPublicController(moduleRegistry);
	const req = mock<AuthenticatedRequest>();
	const res = mock<Response>();

	beforeEach(() => {
		moduleRegistry.isActive.mockReturnValue(false);
	});

	it('answers 503 before touching the service', async () => {
		await expect(controller.getInstanceExecutionLimit()).rejects.toThrow(ServiceUnavailableError);
		await expect(controller.getInstanceExecutionUsage()).rejects.toThrow(ServiceUnavailableError);
		await expect(controller.getProjectExecutionUsage(req, res, 'p1', {})).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.listProjectExecutionUsage(req, res, { limit: 10 })).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(
			controller.putInstanceExecutionLimit(req, res, {} as PutInstanceExecutionLimitDto),
		).rejects.toThrow(ServiceUnavailableError);

		expect(moduleRegistry.isActive).toHaveBeenCalledWith('execution-limits');
	});
});

describe('ExecutionLimitsPublicController handler bodies', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const service = mock<ExecutionLimitsService>();
	const controller = new ExecutionLimitsPublicController(moduleRegistry);
	const res = mock<Response>();

	beforeEach(() => {
		vi.clearAllMocks();
		moduleRegistry.isActive.mockReturnValue(true);
		Container.set(ExecutionLimitsService, service);
	});

	afterEach(() => {
		Container.reset();
	});

	it('getInstanceExecutionLimit maps instanceMaxExecutions to maxExecutions', async () => {
		service.getSettings.mockResolvedValue({
			periodUnit: 'month',
			instanceMaxExecutions: 100_000,
			defaultProjectMaxExecutions: 10_000,
		});

		expect(await controller.getInstanceExecutionLimit()).toEqual({
			periodUnit: 'month',
			maxExecutions: 100_000,
			defaultProjectMaxExecutions: 10_000,
		});
	});

	it('getInstanceExecutionUsage maps the usage and the limit to the usage DTO', async () => {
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

		expect(await controller.getInstanceExecutionUsage()).toEqual({
			periodUnit: 'month',
			periodStart: '2026-11-01',
			resetsAt: '2026-12-01T00:00:00.000Z',
			maxExecutions: 100,
			workflowExecutions: 40,
			remaining: 60,
		});
	});

	const projectUsage = (projectId: string) => ({
		projectId,
		usage: {
			scope: { type: 'project' as const, projectId },
			period: {
				unit: 'day' as const,
				firstDay: '2026-12-04',
				lastDay: '2026-12-04',
				resetsAt: new Date('2026-12-05T00:00:00.000Z'),
			},
			executions: 3,
			lastCountedAt: null,
		},
		limits: {
			periodUnit: 'day' as const,
			maxExecutions: 10,
			policy: { id: 'policy-1', name: 'Team' },
		},
	});

	it('getProjectExecutionUsage forwards the period and maps the usage and the policy to the project usage DTO', async () => {
		service.getProjectUsage.mockResolvedValue(projectUsage('p1'));

		expect(
			await controller.getProjectExecutionUsage(mock<AuthenticatedRequest>(), res, 'p1', {
				period: 'day',
			}),
		).toEqual({
			projectId: 'p1',
			periodUnit: 'day',
			periodStart: '2026-12-04',
			resetsAt: '2026-12-05T00:00:00.000Z',
			maxExecutions: 10,
			workflowExecutions: 3,
			remaining: 7,
			policyId: 'policy-1',
			policyName: 'Team',
		});
		expect(service.getProjectUsage).toHaveBeenCalledExactlyOnceWith('p1', 'day');
	});

	it('listProjectExecutionUsage reads the page that the cursor selects and returns the next cursor', async () => {
		service.listProjectUsage.mockResolvedValue({ items: [projectUsage('p2')], count: 3 });
		const cursor = Buffer.from(JSON.stringify({ offset: 1, limit: 1 })).toString('base64');

		const result = await controller.listProjectExecutionUsage(mock<AuthenticatedRequest>(), res, {
			limit: 100,
			cursor,
		});

		expect(service.listProjectUsage).toHaveBeenCalledExactlyOnceWith({ offset: 1, limit: 1 });
		expect(result.data.map(({ projectId }) => projectId)).toEqual(['p2']);
		expect(JSON.parse(Buffer.from(result.nextCursor ?? '', 'base64').toString())).toEqual({
			offset: 2,
			limit: 1,
		});
	});

	it('putInstanceExecutionLimit forwards fields, user id and loginId', async () => {
		service.updateSettings.mockResolvedValue({
			periodUnit: 'day',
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
			periodUnit: 'day',
			maxExecutions: 500,
			defaultProjectMaxExecutions: 100,
		} as PutInstanceExecutionLimitDto;

		const result = await controller.putInstanceExecutionLimit(req, res, dto);

		expect(service.updateSettings).toHaveBeenCalledWith(
			{
				periodUnit: 'day',
				instanceMaxExecutions: 500,
				defaultProjectMaxExecutions: 100,
			},
			'user-1',
			'login-1',
		);
		expect(result).toEqual({
			periodUnit: 'day',
			maxExecutions: 500,
			defaultProjectMaxExecutions: 100,
		});
	});
});
