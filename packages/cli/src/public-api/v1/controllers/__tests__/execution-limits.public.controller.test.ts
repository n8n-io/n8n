import type { PutInstanceExecutionLimitDto, PutProjectExecutionLimitDto } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import {
	ExecutionLimitAssignmentService,
	ExecutionLimitsService,
} from '@n8n/backend-module-execution-limits';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { NotFoundError, ServiceUnavailableError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { PublicApiRequest } from '@/public-api/public-api-client';

import { ExecutionLimitsPublicController } from '../execution-limits.public.controller';

describe('ExecutionLimitsPublicController route metadata', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		ExecutionLimitsPublicController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));

	const isWrite = (handlerName: string) => /^(put|delete)/.test(handlerName);

	it('mounts at /execution-limits with the instance, project and scope policy routes', () => {
		expect(metadata.basePath).toBe('/execution-limits');
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual([
			'deleteExecutionLimitScopePolicy',
			'deleteProjectExecutionLimit',
			'getExecutionLimitScopePolicy',
			'getInstanceExecutionLimit',
			'getInstanceExecutionLimitStatus',
			'getInstanceExecutionUsage',
			'getProjectExecutionLimit',
			'getProjectExecutionLimitStatus',
			'getProjectExecutionUsage',
			'listProjectExecutionLimitStatus',
			'listProjectExecutionUsage',
			'putExecutionLimitScopePolicy',
			'putInstanceExecutionLimit',
			'putProjectExecutionLimit',
		]);
	});

	it('registers the project usage list before any /projects/:projectId route that would match it', () => {
		const paths = routeCases.map(({ route }) => route.path);
		const listIndex = paths.indexOf('/projects/usage');
		const firstMatchingIndex = paths.findIndex((path) => /^\/projects\/:[^/]+$/.test(path));

		expect(listIndex).toBeGreaterThanOrEqual(0);
		expect(firstMatchingIndex === -1 || listIndex < firstMatchingIndex).toBe(true);
	});

	it('registers the project status list before any /projects/:projectId route that would match it', () => {
		const paths = routeCases.map(({ route }) => route.path);
		const listIndex = paths.indexOf('/projects/status');
		const firstMatchingIndex = paths.findIndex((path) => /^\/projects\/:[^/]+$/.test(path));

		expect(listIndex).toBeGreaterThanOrEqual(0);
		expect(firstMatchingIndex === -1 || listIndex < firstMatchingIndex).toBe(true);
	});

	it('documents 404 for the usage route of one project', () => {
		const route = metadata.routes.get('getProjectExecutionUsage');

		expect(route?.errorResponses?.some((response) => response.status === 404)).toBe(true);
	});

	it('documents 404 for the status route of one project', () => {
		const route = metadata.routes.get('getProjectExecutionLimitStatus');

		expect(route?.errorResponses?.some((response) => response.status === 404)).toBe(true);
	});

	it.each(routeCases)(
		'$handlerName requires the matching API key scope',
		({ handlerName, route }) => {
			expect(route.apiKeyScope).toBe(
				isWrite(handlerName) ? 'executionLimit:update' : 'executionLimit:read',
			);
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by a global-only executionLimit:* RBAC check',
		({ handlerName, route }) => {
			expect(route.accessScope?.globalOnly).toBe(true);
			expect(route.accessScope?.scope).toBe(
				isWrite(handlerName) ? 'executionLimit:update' : 'executionLimit:read',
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
		({ handlerName, route }) => {
			const isDelete = handlerName.startsWith('delete');

			expect(route.summary).toMatch(/^Preview:/);
			expect(route.successStatus).toBe(isDelete ? 204 : 200);
			if (isDelete) expect(route.responseDto).toBeUndefined();
			else expect(route.responseDto).toBeDefined();
			expect(route.errorResponses?.some((response) => response.status === 503)).toBe(true);
		},
	);

	it.each(['putProjectExecutionLimit', 'deleteProjectExecutionLimit'])(
		'%s documents 400 for a personal project and 404 for an unknown project',
		(handlerName) => {
			const route = metadata.routes.get(handlerName);

			expect(route?.errorResponses?.some((response) => response.status === 400)).toBe(true);
			expect(route?.errorResponses?.some((response) => response.status === 404)).toBe(true);
		},
	);

	it('getProjectExecutionLimit documents 404 only, as personal projects are readable', () => {
		const route = metadata.routes.get('getProjectExecutionLimit');

		expect(route?.errorResponses?.some((response) => response.status === 404)).toBe(true);
		expect(route?.errorResponses?.some((response) => response.status === 400)).toBe(false);
	});
});

describe('ExecutionLimitsPublicController with the module disabled', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const controller = new ExecutionLimitsPublicController(moduleRegistry);
	const req = mock<PublicApiRequest>();
	const res = mock<Response>();

	beforeEach(() => {
		moduleRegistry.isActive.mockReturnValue(false);
	});

	it('answers 503 before touching the service', async () => {
		await expect(controller.getInstanceExecutionLimit()).rejects.toThrow(ServiceUnavailableError);
		await expect(controller.getInstanceExecutionUsage()).rejects.toThrow(ServiceUnavailableError);
		await expect(controller.getProjectExecutionUsage(req, res, 'p1')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.listProjectExecutionUsage(req, res, { limit: 10 })).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.getInstanceExecutionLimitStatus()).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.getProjectExecutionLimitStatus(req, res, 'p1')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(
			controller.listProjectExecutionLimitStatus(req, res, { limit: 10 }),
		).rejects.toThrow(ServiceUnavailableError);
		await expect(
			controller.putInstanceExecutionLimit(req, res, {} as PutInstanceExecutionLimitDto),
		).rejects.toThrow(ServiceUnavailableError);
		await expect(controller.getExecutionLimitScopePolicy(req, res, 'newProjects')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(
			controller.putExecutionLimitScopePolicy(req, res, 'newProjects', { policyId: 'policy-1' }),
		).rejects.toThrow(ServiceUnavailableError);

		expect(moduleRegistry.isActive).toHaveBeenCalledWith('execution-limits');
	});

	it('answers 503 for the project routes', async () => {
		await expect(controller.getProjectExecutionLimit(req, res, 'project-1')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(
			controller.putProjectExecutionLimit(req, res, 'project-1', {
				source: 'policy',
				policyId: 'policy-1',
			} as PutProjectExecutionLimitDto),
		).rejects.toThrow(ServiceUnavailableError);
		await expect(controller.deleteProjectExecutionLimit(req, res, 'project-1')).rejects.toThrow(
			ServiceUnavailableError,
		);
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

	it('getProjectExecutionUsage maps the usage and the policy to the project usage DTO', async () => {
		service.getProjectUsage.mockResolvedValue(projectUsage('p1'));

		expect(await controller.getProjectExecutionUsage(mock<PublicApiRequest>(), res, 'p1')).toEqual({
			projectId: 'p1',
			periodUnit: 'day',
			periodStart: '2026-12-04',
			resetsAt: '2026-12-05T00:00:00.000Z',
			maxExecutions: 10,
			workflowExecutions: 3,
			remaining: 7,
			source: 'policy',
			policyId: 'policy-1',
			policyName: 'Team',
		});
	});

	it('listProjectExecutionUsage reads the page that the cursor selects and returns the next cursor', async () => {
		service.listProjectUsage.mockResolvedValue({ items: [projectUsage('p2')], count: 3 });
		const cursor = Buffer.from(JSON.stringify({ offset: 1, limit: 1 })).toString('base64');

		const result = await controller.listProjectExecutionUsage(mock<PublicApiRequest>(), res, {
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

	it('getInstanceExecutionLimitStatus maps the usage and the limit to the status DTO', async () => {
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

		expect(await controller.getInstanceExecutionLimitStatus()).toEqual({
			periodUnit: 'month',
			maxExecutions: 100,
			remaining: 60,
			resetsAt: '2026-12-01T00:00:00.000Z',
		});
	});

	it('getProjectExecutionLimitStatus maps the usage and the policy to the status DTO', async () => {
		service.getProjectUsage.mockResolvedValue(projectUsage('p1'));

		expect(
			await controller.getProjectExecutionLimitStatus(mock<PublicApiRequest>(), res, 'p1'),
		).toEqual({
			projectId: 'p1',
			policy: {
				id: 'policy-1',
				name: 'Team',
				periodUnit: 'day',
				maxExecutions: 10,
				remaining: 7,
				resetsAt: '2026-12-05T00:00:00.000Z',
			},
		});
	});

	it('getProjectExecutionLimitStatus returns a null policy for a project with no policy', async () => {
		service.getProjectUsage.mockResolvedValue({ projectId: 'p1', usage: null, limits: null });

		expect(
			await controller.getProjectExecutionLimitStatus(mock<PublicApiRequest>(), res, 'p1'),
		).toEqual({ projectId: 'p1', policy: null });
	});

	it('listProjectExecutionLimitStatus reads the page that the cursor selects and returns the next cursor', async () => {
		service.listProjectUsage.mockResolvedValue({ items: [projectUsage('p2')], count: 3 });
		const cursor = Buffer.from(JSON.stringify({ offset: 1, limit: 1 })).toString('base64');

		const result = await controller.listProjectExecutionLimitStatus(mock<PublicApiRequest>(), res, {
			limit: 100,
			cursor,
		});

		expect(service.listProjectUsage).toHaveBeenCalledExactlyOnceWith({ offset: 1, limit: 1 });
		expect(result.data.map(({ projectId }) => projectId)).toEqual(['p2']);
		expect(result.data[0].policy).toMatchObject({ name: 'Team', remaining: 7 });
		expect(JSON.parse(Buffer.from(result.nextCursor ?? '', 'base64').toString())).toEqual({
			offset: 2,
			limit: 1,
		});
	});

	it('putInstanceExecutionLimit forwards fields, user id and loginId', async () => {
		service.updateInstanceLimits.mockResolvedValue({ periodUnit: 'day', maxExecutions: 500 });
		const req = mock<PublicApiRequest>({
			user: mock<User>({ id: 'user-1' }),
			publicApiClient: 'n8n_cli',
			ctx: {
				security: {
					subIdentityId: 'login-1',
				} as PublicApiRequest['ctx'] extends { security?: infer S } ? S : never,
			},
		});
		const dto = {
			periodUnit: 'day',
			maxExecutions: 500,
		} as PutInstanceExecutionLimitDto;

		const result = await controller.putInstanceExecutionLimit(req, res, dto);

		expect(service.updateInstanceLimits).toHaveBeenCalledWith(
			{ periodUnit: 'day', maxExecutions: 500 },
			{ userId: 'user-1', loginId: 'login-1', publicApi: 'n8n_cli' },
		);
		expect(result).toEqual({
			periodUnit: 'day',
			maxExecutions: 500,
		});
	});
});

describe('ExecutionLimitsPublicController project handler bodies', () => {
	const actor = { userId: 'user-1', loginId: 'login-1', publicApi: 'n8n_cli' };
	const moduleRegistry = mock<ModuleRegistry>();
	const assignments = mock<ExecutionLimitAssignmentService>();
	const controller = new ExecutionLimitsPublicController(moduleRegistry);
	const res = mock<Response>();
	const req = mock<PublicApiRequest>({
		user: mock<User>({ id: 'user-1' }),
		publicApiClient: 'n8n_cli',
		ctx: {
			security: {
				subIdentityId: 'login-1',
			} as PublicApiRequest['ctx'] extends { security?: infer S } ? S : never,
		},
	});

	beforeEach(() => {
		vi.clearAllMocks();
		moduleRegistry.isActive.mockReturnValue(true);
		Container.set(ExecutionLimitAssignmentService, assignments);
	});

	afterEach(() => {
		Container.reset();
	});

	it('getProjectExecutionLimit maps a named policy through the DTO mapper', async () => {
		assignments.getProjectLimits.mockResolvedValue({
			periodUnit: 'month',
			maxExecutions: 100,
			policy: { id: 'policy-1', name: 'Standard' },
		});

		const result = await controller.getProjectExecutionLimit(req, res, 'project-1');

		expect(assignments.getProjectLimits).toHaveBeenCalledWith('project-1');
		expect(result).toEqual({
			source: 'policy',
			policy: { id: 'policy-1', name: 'Standard', periodUnit: 'month', maxExecutions: 100 },
		});
	});

	it('getProjectExecutionLimit maps project-specific limits to source project', async () => {
		assignments.getProjectLimits.mockResolvedValue({
			periodUnit: 'week',
			maxExecutions: null,
			policy: { id: 'own-1', name: null },
		});

		expect(await controller.getProjectExecutionLimit(req, res, 'project-1')).toEqual({
			source: 'project',
			policy: { id: null, name: null, periodUnit: 'week', maxExecutions: null },
		});
	});

	it('getProjectExecutionLimit maps null to source none with no policy', async () => {
		assignments.getProjectLimits.mockResolvedValue(null);

		expect(await controller.getProjectExecutionLimit(req, res, 'project-1')).toEqual({
			source: 'none',
			policy: null,
		});
	});

	it('putProjectExecutionLimit forwards the body, user id and loginId to setProjectLimit', async () => {
		assignments.setProjectLimit.mockResolvedValue({
			periodUnit: 'week',
			maxExecutions: 5,
			policy: { id: 'own-1', name: null },
		});
		const dto: PutProjectExecutionLimitDto = {
			source: 'project',
			periodUnit: 'week',
			maxExecutions: 5,
		};

		const result = await controller.putProjectExecutionLimit(req, res, 'project-1', dto);

		expect(assignments.setProjectLimit).toHaveBeenCalledWith('project-1', dto, actor);
		expect(result).toEqual({
			source: 'project',
			policy: { id: null, name: null, periodUnit: 'week', maxExecutions: 5 },
		});
	});

	it('putProjectExecutionLimit maps a named policy result to source policy', async () => {
		assignments.setProjectLimit.mockResolvedValue({
			periodUnit: 'month',
			maxExecutions: 100,
			policy: { id: 'policy-1', name: 'Standard' },
		});
		const dto: PutProjectExecutionLimitDto = { source: 'policy', policyId: 'policy-1' };

		const result = await controller.putProjectExecutionLimit(req, res, 'project-1', dto);

		expect(assignments.setProjectLimit).toHaveBeenCalledWith('project-1', dto, actor);
		expect(result).toEqual({
			source: 'policy',
			policy: { id: 'policy-1', name: 'Standard', periodUnit: 'month', maxExecutions: 100 },
		});
	});

	it('putProjectExecutionLimit passes on the error of an unknown policy', async () => {
		assignments.setProjectLimit.mockRejectedValue(new NotFoundError('Policy not found'));
		const dto: PutProjectExecutionLimitDto = { source: 'policy', policyId: 'policy-1' };

		await expect(controller.putProjectExecutionLimit(req, res, 'project-1', dto)).rejects.toThrow(
			NotFoundError,
		);
	});

	it('deleteProjectExecutionLimit forwards the project, user id and loginId and returns nothing', async () => {
		assignments.removeProjectLimits.mockResolvedValue(undefined);

		const result = await controller.deleteProjectExecutionLimit(req, res, 'project-1');

		expect(assignments.removeProjectLimits).toHaveBeenCalledWith('project-1', actor);
		expect(result).toBeUndefined();
	});
});
