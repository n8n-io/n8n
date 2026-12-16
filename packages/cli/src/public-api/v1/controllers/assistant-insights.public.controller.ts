import {
	AssistantProjectPagePublicDto,
	AssistantProjectQueryPublicDto,
	AssistantSummaryPublicDto,
	AssistantSummaryQueryPublicDto,
	AssistantTimePublicDto,
	AssistantTimeQueryPublicDto,
	AssistantUserPagePublicDto,
	AssistantUserQueryPublicDto,
} from '@n8n/api-types';
import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	ApiDescription,
	ApiErrorResponse,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Get,
	GlobalScope,
	Licensed,
	PublicApiController,
	Query,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { ServiceUnavailableError } from '@n8n/errors';
import type { Response } from 'express';
import { DateTime } from 'luxon';

import {
	toAssistantMetrics,
	toAssistantSummary,
} from '@/public-api/v1/shared/assistant-insights.mapper';
import {
	encodeNextCursor,
	resolveOffsetPagination,
} from '@/public-api/v1/shared/services/pagination.service';

@PublicApiController('/insights/assistant')
export class AssistantInsightsPublicController {
	constructor(
		private readonly moduleRegistry: ModuleRegistry,
		private readonly licenseState: LicenseState,
	) {}

	@Get('/summary')
	@ApiKeyScope('instanceAi:viewUsage')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	@ApiSummary('Get an Assistant usage summary')
	@ApiDescription(
		'Return Assistant activity and token totals for the selected date range. Count each active user and conversation once across the range.',
	)
	@ApiTags(['Insights'])
	@ApiResponse(200, AssistantSummaryPublicDto)
	@ApiErrorResponse(503)
	async getAssistantInsightsSummary(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantSummaryQueryPublicDto,
	): Promise<AssistantSummaryPublicDto> {
		const { service, range } = await this.report(query);
		return toAssistantSummary(await service.getSummary({ ...range, projectId: query.projectId }));
	}

	@Get('/by-time')
	@ApiKeyScope('instanceAi:viewUsage')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	@ApiSummary('Get daily Assistant usage')
	@ApiDescription(
		'Return daily totals in chronological order. Include days without activity. Count users and conversations separately for each day.',
	)
	@ApiTags(['Insights'])
	@ApiResponse(200, AssistantTimePublicDto)
	@ApiErrorResponse(503)
	async getAssistantInsightsByTime(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantTimeQueryPublicDto,
	): Promise<AssistantTimePublicDto> {
		const { service, range } = await this.report(query);
		const days = await service.getByTime({
			...range,
			projectId: query.projectId,
			timeZone: query.timeZone,
		});
		return { data: days.map((day) => ({ date: day.date, ...toAssistantSummary(day) })) };
	}

	@Get('/by-user')
	@ApiKeyScope('instanceAi:viewUsage')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	@ApiSummary('Get Assistant usage by user')
	@ApiDescription(
		'Return usage by user, with the most messages first by default. Deleted users share one row with a null user ID. The lastUsedAt field shows the last message in the range, if any.',
	)
	@ApiTags(['Insights'])
	@ApiResponse(200, AssistantUserPagePublicDto)
	@ApiErrorResponse(503)
	async getAssistantInsightsByUser(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantUserQueryPublicDto,
	): Promise<AssistantUserPagePublicDto> {
		const { service, range } = await this.report(query);
		const page = resolveOffsetPagination(query);
		const { data, count } = await service.getByUser({
			...range,
			...page,
			projectId: query.projectId,
			sortBy: query.sortBy,
		});
		return {
			data: data.map((row) => ({
				userId: row.userId,
				lastUsedAt: row.lastUsedAt,
				...toAssistantMetrics(row),
			})),
			nextCursor: encodeNextCursor({ ...page, numberOfTotalRecords: count }),
		};
	}

	@Get('/by-project')
	@ApiKeyScope('instanceAi:viewUsage')
	@GlobalScope('instanceAi:viewUsage')
	@Licensed('feat:insights:viewDashboard')
	@ApiSummary('Get Assistant usage by project')
	@ApiDescription(
		'Return usage by project, with the most tokens first by default. Deleted projects and activity without a project share one row with a null project ID.',
	)
	@ApiTags(['Insights'])
	@ApiResponse(200, AssistantProjectPagePublicDto)
	@ApiErrorResponse(503)
	async getAssistantInsightsByProject(
		_req: AuthenticatedRequest,
		_res: Response,
		@Query query: AssistantProjectQueryPublicDto,
	): Promise<AssistantProjectPagePublicDto> {
		const { service, range } = await this.report(query);
		const page = resolveOffsetPagination(query);
		const { data, count } = await service.getByProject({ ...range, ...page, sortBy: query.sortBy });
		return {
			data: data.map((row) => ({ projectId: row.projectId, ...toAssistantSummary(row) })),
			nextCursor: encodeNextCursor({ ...page, numberOfTotalRecords: count }),
		};
	}

	private async report(query: { startDate?: string; endDate?: string }) {
		if (!this.moduleRegistry.isActive('instance-ai')) {
			throw new ServiceUnavailableError('The Assistant module is not enabled');
		}
		const { AssistantUsageService, assertAssistantUsageRange } = await import(
			'@/modules/instance-ai/index.js'
		);
		const endDate = query.endDate ? new Date(query.endDate) : new Date();
		const startDate = query.startDate
			? new Date(query.startDate)
			: DateTime.fromJSDate(endDate, { zone: 'utc' }).minus({ days: 7 }).toJSDate();
		const range = { startDate, endDate };
		assertAssistantUsageRange(range, this.licenseState);
		return { service: Container.get(AssistantUsageService), range };
	}
}
