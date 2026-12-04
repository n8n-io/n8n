import type {
	ModelComparisonEstimate,
	ModelComparisonReport,
	ModelComparisonSummary,
	ModelRef,
	SkippedCase,
} from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

/** What the user picked. Without `goldCaseIds` the comparison runs all gold cases of the agent. */
export interface StartComparisonInput {
	models: ModelRef[];
	repeats?: number;
	goldCaseIds?: string[];
}

const comparisonsPath = (projectId: string, agentId: string) =>
	`/projects/${projectId}/agents/v2/${agentId}/model-comparisons`;

export const estimateComparison = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	input: StartComparisonInput,
) => {
	return await makeRestApiRequest<ModelComparisonEstimate>(
		context,
		'POST',
		`${comparisonsPath(projectId, agentId)}/estimate`,
		input,
	);
};

export const startComparison = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	input: StartComparisonInput,
) => {
	return await makeRestApiRequest<{ id: string; skipped: SkippedCase[] }>(
		context,
		'POST',
		comparisonsPath(projectId, agentId),
		input,
	);
};

export const listComparisons = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
) => {
	return await makeRestApiRequest<ModelComparisonSummary[]>(
		context,
		'GET',
		comparisonsPath(projectId, agentId),
	);
};

export const getComparison = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	comparisonId: string,
) => {
	return await makeRestApiRequest<ModelComparisonReport>(
		context,
		'GET',
		`${comparisonsPath(projectId, agentId)}/${comparisonId}`,
	);
};

export const cancelComparison = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	comparisonId: string,
) => {
	return await makeRestApiRequest<{ cancelled: boolean }>(
		context,
		'POST',
		`${comparisonsPath(projectId, agentId)}/${comparisonId}/cancel`,
	);
};

export const deleteComparison = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	comparisonId: string,
) => {
	return await makeRestApiRequest<{ success: true }>(
		context,
		'DELETE',
		`${comparisonsPath(projectId, agentId)}/${comparisonId}`,
	);
};
