import type { LicenseState } from '@n8n/backend-common';
import type { AuthenticatedRequest } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { AssistantUsageController } from '../assistant-usage.controller';
import type { AssistantUsageService } from '../assistant-usage.service';

describe('AssistantUsageController', () => {
	const usageService = mock<AssistantUsageService>();
	const licenseState = mock<LicenseState>();
	const controller = new AssistantUsageController(usageService, licenseState);
	const req = mock<AuthenticatedRequest>();
	const res = mock<Response>();

	const range = {
		startDate: new Date('2026-11-01T00:00:00.000Z'),
		endDate: new Date('2026-11-30T23:59:59.999Z'),
	};

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers({ now: new Date('2026-11-30T12:00:00.000Z') });
		licenseState.getInsightsMaxHistory.mockReturnValue(-1);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('serves the routes under /assistant/usage with the instanceAi:viewUsage scope and the Insights dashboard license', () => {
		const registry = Container.get(ControllerRegistryMetadata);
		const metadata = registry.getControllerMetadata(
			AssistantUsageController as unknown as Parameters<typeof registry.getControllerMetadata>[0],
		);

		expect(metadata.basePath).toBe('/assistant/usage');
		for (const [handler, path] of Object.entries({
			getUsage: '/',
			getUsers: '/users',
			getProjects: '/projects',
		})) {
			expect(metadata.routes.get(handler)?.path).toBe(path);
			expect(metadata.routes.get(handler)?.accessScope).toEqual({
				scope: 'instanceAi:viewUsage',
				globalOnly: true,
			});
			expect(metadata.routes.get(handler)?.licenseFeature).toBe('feat:insights:viewDashboard');
		}
	});

	it('returns the usage of the range', async () => {
		const usage = {
			summary: {
				conversations: 0,
				messages: 0,
				activeUsers: 0,
				workflowsCreated: 0,
				agentsCreated: 0,
				dataTablesCreated: 0,
			},
			byDay: [],
		};
		usageService.getUsage.mockResolvedValue(usage);
		const query = { ...range, timeZone: 'Europe/Berlin' };

		await expect(controller.getUsage(req, res, query)).resolves.toBe(usage);
		expect(usageService.getUsage).toHaveBeenCalledWith(query);
	});

	it('returns one page of the users of the range', async () => {
		const users = { count: 0, data: [] };
		usageService.getUsers.mockResolvedValue(users);
		const query = { ...range, skip: 0, take: 10, sortBy: 'tokens:desc' as const };

		await expect(controller.getUsers(req, res, query)).resolves.toBe(users);
		expect(usageService.getUsers).toHaveBeenCalledWith(query);
	});

	it.each([
		[
			'a start after the end',
			{ startDate: range.endDate, endDate: range.startDate },
			'The start date must be before the end date',
		],
		[
			'a range longer than 366 days',
			{ startDate: new Date('2025-01-01T00:00:00.000Z'), endDate: range.endDate },
			'The date range must not be longer than 366 days',
		],
	])('refuses %s', async (_, query, message) => {
		await expect(controller.getUsage(req, res, query)).rejects.toThrow(BadRequestError);
		await expect(controller.getUsage(req, res, query)).rejects.toThrow(message);
		await expect(controller.getUsers(req, res, { ...query, skip: 0, take: 10 })).rejects.toThrow(
			BadRequestError,
		);
		await expect(controller.getProjects(req, res, { ...query, skip: 0, take: 10 })).rejects.toThrow(
			BadRequestError,
		);
		expect(usageService.getUsage).not.toHaveBeenCalled();
		expect(usageService.getUsers).not.toHaveBeenCalled();
		expect(usageService.getProjects).not.toHaveBeenCalled();
	});

	// Local dates, because the limit counts whole days in the time zone of the server.
	it('accepts a start at midnight as many days ago as the Insights history limit', async () => {
		vi.setSystemTime(new Date(2026, 10, 30, 12));
		licenseState.getInsightsMaxHistory.mockReturnValue(30);
		const query = { startDate: new Date(2026, 9, 31), endDate: new Date() };

		await controller.getUsage(req, res, query);

		expect(usageService.getUsage).toHaveBeenCalledWith(query);
	});

	it('refuses a range that starts before the Insights history limit', async () => {
		vi.setSystemTime(new Date(2026, 10, 30, 12));
		licenseState.getInsightsMaxHistory.mockReturnValue(30);
		const query = { startDate: new Date(2026, 9, 30, 23, 59), endDate: new Date() };

		await expect(controller.getUsage(req, res, query)).rejects.toThrow(ForbiddenError);
		await expect(controller.getUsers(req, res, { ...query, skip: 0, take: 10 })).rejects.toThrow(
			'Your license shows the usage of the last 30 days only',
		);
		await expect(controller.getProjects(req, res, { ...query, skip: 0, take: 10 })).rejects.toThrow(
			'Your license shows the usage of the last 30 days only',
		);
		expect(usageService.getUsage).not.toHaveBeenCalled();
		expect(usageService.getUsers).not.toHaveBeenCalled();
		expect(usageService.getProjects).not.toHaveBeenCalled();
	});
});
