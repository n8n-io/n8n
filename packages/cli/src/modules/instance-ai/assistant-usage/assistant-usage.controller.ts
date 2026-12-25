import {
	AssistantUsageProjectsQueryDto,
	AssistantUsageQueryDto,
	AssistantUsageUsersQueryDto,
	type AssistantUsageProjectsResponse,
	type AssistantUsageResponse,
	type AssistantUsageUsersResponse,
} from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { AuthenticatedRequest } from '@n8n/db';
import { Get, GlobalScope, Licensed, Query, RestController } from '@n8n/decorators';
import { BadRequestError, ForbiddenError } from '@n8n/errors';
import type { Response } from 'express';
import { DateTime } from 'luxon';

import { AssistantUsageService } from './assistant-usage.service';

/** The longest date range that the usage endpoints accept: a year, leap day included. */
const MAX_RANGE_DAYS = 366;

function assertValidRange({ startDate, endDate }: { startDate: Date; endDate: Date }) {
	if (startDate > endDate) {
		throw new BadRequestError('The start date must be before the end date');
	}
	if (endDate.getTime() - startDate.getTime() > MAX_RANGE_DAYS * Time.days.toMilliseconds) {
		throw new BadRequestError(`The date range must not be longer than ${MAX_RANGE_DAYS} days`);
	}
}

/**
 * Usage of the n8n Assistant by the users of this instance, for admins. The usage
 * is a page of Insights, so it has the same license and history limit as the Insights dashboard.
 */
@RestController('/assistant/usage')
export class AssistantUsageController {
	constructor(
		private readonly usageService: AssistantUsageService,
		private readonly licenseState: LicenseState,
	) {}

	@Get('/')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	async getUsage(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantUsageQueryDto,
	): Promise<AssistantUsageResponse> {
		this.assertAllowedRange(query);
		return await this.usageService.getUsage(query);
	}

	@Get('/users')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	async getUsers(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantUsageUsersQueryDto,
	): Promise<AssistantUsageUsersResponse> {
		this.assertAllowedRange(query);
		return await this.usageService.getUsers(query);
	}

	@Get('/projects')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	async getProjects(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantUsageProjectsQueryDto,
	): Promise<AssistantUsageProjectsResponse> {
		this.assertAllowedRange(query);
		return await this.usageService.getProjects(query);
	}

	private assertAllowedRange(range: { startDate: Date; endDate: Date }) {
		assertValidRange(range);
		// `-1` means no limit.
		const maxHistoryDays = this.licenseState.getInsightsMaxHistory();
		if (maxHistoryDays === -1) return;
		// Whole days back from the start of today, as the Insights dashboard counts them.
		const oldestDay = DateTime.now().startOf('day').minus({ days: maxHistoryDays });
		if (DateTime.fromJSDate(range.startDate).startOf('day') < oldestDay) {
			throw new ForbiddenError(
				`Your license shows the usage of the last ${maxHistoryDays} days only`,
			);
		}
	}
}
