import type { QualityDecisions } from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

// The routes are gated per user on `165_agents_model_comparison` server-side, like the eval routes.
const decisionsPath = (projectId: string, agentId: string) =>
	`/projects/${projectId}/agents/v2/${agentId}/quality-decisions`;

export const getQualityDecisions = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
) => {
	return await makeRestApiRequest<QualityDecisions>(
		context,
		'GET',
		decisionsPath(projectId, agentId),
	);
};

/** Dismisses a model that a comparison showed as better than the baseline. */
export const dismissModel = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	body: { comparisonId: string; modelKey: string },
) => {
	await makeRestApiRequest(context, 'PUT', `${decisionsPath(projectId, agentId)}/dismissals`, body);
};

/** The keys go as query params: `makeRestApiRequest` sends the data of a DELETE as the query. */
export const undoModelDismissal = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	query: { baselineKey: string; modelKey: string },
) => {
	await makeRestApiRequest(
		context,
		'DELETE',
		`${decisionsPath(projectId, agentId)}/dismissals`,
		query,
	);
};
