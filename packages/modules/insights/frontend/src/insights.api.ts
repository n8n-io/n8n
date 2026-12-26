import { getLocalTimeZone } from '@internationalized/date';
import type {
	InsightsByTime,
	InsightsByWorkflow,
	ListInsightsWorkflowQueryDto,
	InsightsDateFilterDto,
} from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import type { IRestApiContext } from '@n8n/rest-api-client';

import type { InsightsTotals, InsightsWorkflowPage } from './insights.types';

type SerializedDateFilter<T> = Omit<T, 'startDate' | 'endDate'> & {
	startDate?: string;
	endDate?: string;
};

export function serializeInsightsFilter<
	T extends InsightsDateFilterDto | ListInsightsWorkflowQueryDto,
>(filter?: T): SerializedDateFilter<T> | undefined {
	if (!filter) return undefined;

	const { startDate, endDate, ...rest } = filter;
	const serialized: SerializedDateFilter<T> = { ...rest };

	if (startDate) {
		serialized.startDate = startDate.toISOString();
	}
	if (endDate) {
		serialized.endDate = endDate.toISOString();
	}

	// Send the browser timezone so the backend floors custom ranges to the day the
	// user actually selected instead of the UTC calendar day.
	serialized.timeZone = getLocalTimeZone();

	return serialized;
}

/** The workflow executions are a source of Insights, like the usage of the Assistant. */
const SOURCE_ENDPOINT = '/insights/sources/workflows';

type WorkflowRow = InsightsByWorkflow['data'][number];

type WorkflowBreakdownPage = {
	count: number;
	data: Array<{
		id: WorkflowRow['workflowId'];
		attributes: Pick<WorkflowRow, 'workflowName' | 'hasReadAccess' | 'projectId' | 'projectName'>;
		values: InsightsByTime['values'];
	}>;
};

export const fetchInsightsSummary = async (
	context: IRestApiContext,
	filter?: InsightsDateFilterDto,
): Promise<InsightsTotals> => {
	const { totals } = await makeRestApiRequest<{ totals: InsightsTotals }>(
		context,
		'GET',
		SOURCE_ENDPOINT,
		{ ...serializeInsightsFilter(filter), part: 'totals' },
	);
	return totals;
};

export const fetchInsightsByTime = async (
	context: IRestApiContext,
	filter?: InsightsDateFilterDto,
): Promise<InsightsByTime[]> => {
	const { series } = await makeRestApiRequest<{ series: InsightsByTime[] }>(
		context,
		'GET',
		SOURCE_ENDPOINT,
		{ ...serializeInsightsFilter(filter), part: 'series' },
	);
	return series;
};

/** The only series that does not need the dashboard license. */
export const fetchInsightsTimeSaved = async (
	context: IRestApiContext,
	filter?: InsightsDateFilterDto,
): Promise<InsightsByTime[]> => {
	const { series } = await makeRestApiRequest<{ series: InsightsByTime[] }>(
		context,
		'GET',
		SOURCE_ENDPOINT,
		{ ...serializeInsightsFilter(filter), part: 'series', metrics: 'timeSaved' },
	);
	return series;
};

export const fetchInsightsByWorkflow = async (
	context: IRestApiContext,
	filter?: ListInsightsWorkflowQueryDto,
): Promise<InsightsWorkflowPage> => {
	const { count, data } = await makeRestApiRequest<WorkflowBreakdownPage>(
		context,
		'GET',
		`${SOURCE_ENDPOINT}/breakdowns/workflow`,
		serializeInsightsFilter(filter),
	);
	return {
		count,
		data: data.map(({ id, attributes, values }) => ({ workflowId: id, ...attributes, ...values })),
	};
};
