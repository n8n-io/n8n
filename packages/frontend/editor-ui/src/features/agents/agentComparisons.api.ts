import type {
	ModelComparisonEstimate,
	ModelComparisonReport,
	ModelComparisonSummary,
	ModelRef,
	QualityCheckSchedule,
	SaveQualityCheckScheduleDto,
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
	return await makeRestApiRequest<{ id: string }>(
		context,
		'POST',
		comparisonsPath(projectId, agentId),
		input,
	);
};

/** Runs the tried models of a finished comparison again. Without `goldCaseIds`, on every example. */
export const replayComparison = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	comparisonId: string,
	goldCaseIds?: string[],
) => {
	return await makeRestApiRequest<{ id: string }>(
		context,
		'POST',
		`${comparisonsPath(projectId, agentId)}/${comparisonId}/replay`,
		{ goldCaseIds },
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

const schedulePath = (projectId: string, agentId: string) =>
	`/projects/${projectId}/agents/v2/${agentId}/quality-check-schedule`;

export const getQualityCheckSchedule = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
) => {
	return await makeRestApiRequest<QualityCheckSchedule | null>(
		context,
		'GET',
		schedulePath(projectId, agentId),
	);
};

export const saveQualityCheckSchedule = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	body: Pick<SaveQualityCheckScheduleDto, 'cadence' | 'spendCapUsd'>,
) => {
	return await makeRestApiRequest<QualityCheckSchedule>(
		context,
		'PUT',
		schedulePath(projectId, agentId),
		body,
	);
};
