import {
	assistantUsageDaySchema,
	assistantUsageProjectSchema,
	assistantUsageSummarySchema,
	assistantUsageUserSchema,
	type AssistantUsageProjectsResponse,
	type AssistantUsageProjectsSortBy,
	type AssistantUsageResponse,
	type AssistantUsageUsersResponse,
	type AssistantUsageUsersSortBy,
	type InsightsSourceBreakdownPage,
	type InsightsSourceReport,
} from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { DateTime } from 'luxon';

/** The Assistant is a source of Insights, so Insights serves its usage. */
const SOURCE_ENDPOINT = '/insights/sources/assistant';

export type AssistantUsageFilter = {
	startDate: Date;
	endDate: Date;
	/** Only the usage in this project. */
	projectId?: string;
};

export type AssistantUsageUsersQuery = AssistantUsageFilter & {
	skip: number;
	take: number;
	sortBy?: AssistantUsageUsersSortBy;
};

export type AssistantUsageProjectsQuery = Omit<AssistantUsageFilter, 'projectId'> & {
	skip: number;
	take: number;
	sortBy?: AssistantUsageProjectsSortBy;
};

function toRangeQuery({ startDate, endDate, projectId }: AssistantUsageFilter) {
	return {
		startDate: startDate.toISOString(),
		endDate: endDate.toISOString(),
		...(projectId ? { projectId } : {}),
	};
}

/** Totals and daily usage. The days are in the time zone of the browser. */
export async function fetchAssistantUsage(
	context: IRestApiContext,
	filter: AssistantUsageFilter,
): Promise<AssistantUsageResponse> {
	const report = await makeRestApiRequest<InsightsSourceReport>(context, 'GET', SOURCE_ENDPOINT, {
		...toRangeQuery(filter),
		timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
	});
	return {
		summary: assistantUsageSummarySchema.parse(
			Object.fromEntries(Object.entries(report.totals).map(([id, { value }]) => [id, value])),
		),
		byDay: report.series.map(({ date, values }) =>
			assistantUsageDaySchema.parse({
				date: DateTime.fromISO(date, { zone: report.timeZone }).toISODate(),
				...values,
			}),
		),
	};
}

export async function fetchAssistantUsageUsers(
	context: IRestApiContext,
	{ skip, take, sortBy, ...filter }: AssistantUsageUsersQuery,
): Promise<AssistantUsageUsersResponse> {
	const { count, data } = await makeRestApiRequest<InsightsSourceBreakdownPage>(
		context,
		'GET',
		`${SOURCE_ENDPOINT}/breakdowns/user`,
		{ ...toRangeQuery(filter), skip, take, ...(sortBy ? { sortBy } : {}) },
	);
	return {
		count,
		data: data.map(({ id, attributes, values }) =>
			assistantUsageUserSchema.parse({ userId: id, ...attributes, ...values }),
		),
	};
}

export async function fetchAssistantUsageProjects(
	context: IRestApiContext,
	{ skip, take, sortBy, ...filter }: AssistantUsageProjectsQuery,
): Promise<AssistantUsageProjectsResponse> {
	const { count, data } = await makeRestApiRequest<InsightsSourceBreakdownPage>(
		context,
		'GET',
		`${SOURCE_ENDPOINT}/breakdowns/project`,
		{ ...toRangeQuery(filter), skip, take, ...(sortBy ? { sortBy } : {}) },
	);
	return {
		count,
		data: data.map(({ id, attributes, values }) =>
			assistantUsageProjectSchema.parse({ projectId: id, ...attributes, ...values }),
		),
	};
}
