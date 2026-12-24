import type { GoldCaseRecord, GoldCaseState } from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

// Both routes are gated per user on `165_agents_model_comparison` server-side, like the eval routes.
const agentPath = (projectId: string, agentId: string) =>
	`/projects/${projectId}/agents/v2/${agentId}`;

export const listGoldCases = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
) => {
	return await makeRestApiRequest<GoldCaseRecord[]>(
		context,
		'GET',
		`${agentPath(projectId, agentId)}/gold-cases`,
	);
};

/** `empty` removes the gold case of the session. `rejected` is the state after the user removed it. */
export const setGoldCaseState = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	state: GoldCaseState | 'empty',
) => {
	return await makeRestApiRequest<{ state: GoldCaseState | 'empty' }>(
		context,
		'PUT',
		`${agentPath(projectId, agentId)}/threads/${threadId}/gold-case`,
		{ state },
	);
};

/**
 * Asks the server to save the user messages of the session again. Only a gold case changes, and the
 * state never changes. `refreshed` is `false` when the session has no gold case.
 */
export const refreshGoldCaseMessages = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
) => {
	return await makeRestApiRequest<{ refreshed: boolean }>(
		context,
		'POST',
		`${agentPath(projectId, agentId)}/threads/${threadId}/gold-case/refresh`,
	);
};

/** Changes the goal of the session. The server keeps what it returns. */
export const updateGoal = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	goal: string,
) => {
	return await makeRestApiRequest<{ goal: string }>(
		context,
		'PATCH',
		`${agentPath(projectId, agentId)}/threads/${threadId}/gold-case/goal`,
		{ goal },
	);
};
