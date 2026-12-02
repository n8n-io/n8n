// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type {
	UnpublishedWorkflowsReminderCandidatesResponse,
	UnpublishedWorkflowsReminderShownDto,
	UnpublishedWorkflowsReminderShownResponse,
} from '@n8n/api-types';
import { makeRestApiRequest, type IRestApiContext } from '@n8n/rest-api-client';

/**
 * Unpublished workflows of the personal project with a finished test run by the user or the
 * Assistant. The server refuses any other project.
 */
export async function fetchUnpublishedWorkflowsReminderCandidates(
	context: IRestApiContext,
	projectId: string,
): Promise<UnpublishedWorkflowsReminderCandidatesResponse> {
	return await makeRestApiRequest<UnpublishedWorkflowsReminderCandidatesResponse>(
		context,
		'GET',
		`/projects/${encodeURIComponent(projectId)}/unpublished-workflows-reminder/workflows`,
	);
}

/** The current status of the workflows that the last modal showed, for the workflow cards. */
export async function fetchUnpublishedWorkflowsReminderStatuses(
	context: IRestApiContext,
	projectId: string,
): Promise<UnpublishedWorkflowsReminderShownResponse> {
	return await makeRestApiRequest<UnpublishedWorkflowsReminderShownResponse>(
		context,
		'GET',
		`/projects/${encodeURIComponent(projectId)}/unpublished-workflows-reminder/shown`,
	);
}

/**
 * Records that the modal opened now, so that no browser opens it again before the interval ends,
 * and the workflows that it showed, for the workflow cards. The server stamps the time.
 */
export async function markUnpublishedWorkflowsReminderShown(
	context: IRestApiContext,
	projectId: string,
	payload: UnpublishedWorkflowsReminderShownDto,
): Promise<void> {
	await makeRestApiRequest(
		context,
		'POST',
		`/projects/${encodeURIComponent(projectId)}/unpublished-workflows-reminder/shown`,
		payload,
	);
}
// EOF Experiment cleanup
