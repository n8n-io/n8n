import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

import type { IWorkflowDb } from '@/Interface';

/**
 * Workflows owned by other projects whose caller policy lets any project call
 * them, in the same shape the project workflow search returns. Backs the agent
 * builder workflow picker; the project search stays the source for local rows.
 */
export const getCrossProjectCallableWorkflows = async (
	context: IRestApiContext,
	projectId: string,
) => {
	return await makeRestApiRequest<IWorkflowDb[]>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/attachable-workflows`,
	);
};
