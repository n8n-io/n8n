import {
	ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS,
	ASSISTANT_USAGE_USERS_SORT_OPTIONS,
	type InsightsGranularity,
	type InsightsSourceBreakdownPage,
	type InsightsSourceMetric,
} from '@n8n/api-types';
import type {
	InsightsSource,
	InsightsSourceBreakdownQuery,
	InsightsSourceReportQuery,
} from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import { DateTime } from 'luxon';

import { AssistantUsageService } from './assistant-usage.service';

const METRICS: InsightsSourceMetric[] = [
	// A conversation counts on each day that has a message of it.
	{ id: 'conversations', unit: 'count', additive: false, inSeries: true },
	{ id: 'messages', unit: 'count', additive: true, inSeries: true },
	{ id: 'activeUsers', unit: 'count', additive: false, inSeries: false },
	{ id: 'workflowsCreated', unit: 'count', additive: true, inSeries: true },
	{ id: 'agentsCreated', unit: 'count', additive: true, inSeries: true },
	{ id: 'dataTablesCreated', unit: 'count', additive: true, inSeries: true },
	{ id: 'inputTokens', unit: 'token', additive: true, inSeries: true },
	{ id: 'outputTokens', unit: 'token', additive: true, inSeries: true },
];

const ROW_METRICS = METRICS.filter(({ id }) => id !== 'activeUsers').map(({ id }) => id);

/** Usage of the n8n Assistant by all users of this instance, for admins. */
@Service()
export class AssistantInsightsSource implements InsightsSource {
	readonly id = 'assistant';

	readonly readScope = 'instanceAi:viewUsage';

	/** A year, leap day included: the service returns a value for each day of the range. */
	readonly maxRangeDays = 366;

	readonly granularities: InsightsGranularity[] = ['day'];

	readonly metrics = METRICS;

	readonly breakdowns = [
		{
			dimension: 'user',
			metrics: ROW_METRICS,
			sortOptions: [...ASSISTANT_USAGE_USERS_SORT_OPTIONS],
		},
		{
			dimension: 'project',
			metrics: ROW_METRICS,
			sortOptions: [...ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS],
		},
	];

	constructor(private readonly usageService: AssistantUsageService) {}

	async getReport({ startDate, endDate, projectId, timeZone }: InsightsSourceReportQuery) {
		const { summary, byDay } = await this.usageService.getUsage({
			startDate,
			endDate,
			projectId,
			timeZone,
		});
		const totals = {
			...summary,
			inputTokens: byDay.reduce((sum, day) => sum + day.inputTokens, 0),
			outputTokens: byDay.reduce((sum, day) => sum + day.outputTokens, 0),
		};
		return {
			totals: Object.fromEntries(
				Object.entries(totals).map(([id, value]) => [id, { value, deviation: null }]),
			),
			series: byDay.map(({ date, ...values }) => ({
				date: DateTime.fromISO(date, { zone: timeZone }).toJSDate().toISOString(),
				values,
			})),
		};
	}

	async getBreakdown(query: InsightsSourceBreakdownQuery): Promise<InsightsSourceBreakdownPage> {
		return query.dimension === 'user' ? await this.getUsers(query) : await this.getProjects(query);
	}

	private async getUsers({
		startDate,
		endDate,
		projectId,
		skip,
		take,
		sortBy,
	}: InsightsSourceBreakdownQuery) {
		const { count, data } = await this.usageService.getUsers({
			startDate,
			endDate,
			projectId,
			skip,
			take,
			sortBy: ASSISTANT_USAGE_USERS_SORT_OPTIONS.find((option) => option === sortBy),
		});
		return {
			count,
			data: data.map(({ userId, firstName, lastName, email, lastUsedAt, ...values }) => ({
				id: userId,
				attributes: { firstName, lastName, email, lastUsedAt },
				values,
			})),
		};
	}

	private async getProjects({
		startDate,
		endDate,
		projectId,
		skip,
		take,
		sortBy,
	}: InsightsSourceBreakdownQuery) {
		if (projectId) {
			throw new BadRequestError('The project breakdown does not accept a project filter');
		}
		const { count, data } = await this.usageService.getProjects({
			startDate,
			endDate,
			skip,
			take,
			sortBy: ASSISTANT_USAGE_PROJECTS_SORT_OPTIONS.find((option) => option === sortBy),
		});
		return {
			count,
			data: data.map(({ projectId: id, name, type, ...values }) => ({
				id,
				attributes: { name, type },
				values,
			})),
		};
	}
}
