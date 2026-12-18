import type {
	ModelUsageCallsQueryDto,
	ModelUsageCallsResponse,
	ModelUsageRangeQueryDto,
	ModelUsageSummaryResponse,
} from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

/** The totals, the daily series and the top spenders of a time range. */
export async function getModelUsageSummary(
	context: IRestApiContext,
	range: ModelUsageRangeQueryDto,
): Promise<ModelUsageSummaryResponse> {
	return await makeRestApiRequest(context, 'GET', '/model-usage/summary', range);
}

/** One page of the calls of a time range. */
export async function getModelUsageCalls(
	context: IRestApiContext,
	query: ModelUsageCallsQueryDto,
): Promise<ModelUsageCallsResponse> {
	return await makeRestApiRequest(context, 'GET', '/model-usage/calls', query);
}
