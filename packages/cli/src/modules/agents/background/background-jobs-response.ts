import type { AgentBackgroundJobsResponse, AgentWakeupTimerDto } from '@n8n/api-types';
import { redactDeep } from '@n8n/utils/redaction/redact-text';
import { isRecord } from '@n8n/utils/is-record';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';

import type { AgentBackgroundJobService } from './agent-background-job.service';
import { CLOUD_BROWSER_CREATE_CREDENTIAL_TOOL_NAME } from '../cloud-browser/cloud-browser.constants';

/** The background jobs of a thread, as the chat routes return them. */
export function toBackgroundJobsResponse(
	jobs: Awaited<ReturnType<AgentBackgroundJobService['listCurrentGroupForThread']>>,
	pendingWakeups?: AgentWakeupTimerDto[],
): AgentBackgroundJobsResponse {
	return {
		...(pendingWakeups?.length ? { pendingWakeups } : {}),
		pendingTaskIds: jobs
			.filter(
				(job) =>
					job.status !== 'running' &&
					job.status !== 'suspended' &&
					job.status !== 'paused' &&
					!job.notifiedAt,
			)
			.map((job) => job.id),
		tasks: jobs.map((job) => ({
			id: job.id,
			title: scrubSecretsInText(job.title),
			kind: job.kind,
			...(job.subAgentId ? { subAgentId: job.subAgentId } : {}),
			...(job.childThreadId ? { childThreadId: job.childThreadId } : {}),
			status: job.status,
			...(job.planId && job.planTaskId
				? { planTask: { planId: job.planId, planTaskId: job.planTaskId } }
				: {}),
			...(job.pauseRequestId ? { pauseRequested: true } : {}),
			...(job.approval
				? {
						approval: {
							...job.approval,
							suspendPayload: redactApprovalPayload(job.approval.suspendPayload),
						},
					}
				: {}),
			...(job.userAction
				? {
						userAction: {
							...job.userAction,
							suspendPayload: redactDeep(job.userAction.suspendPayload, {
								redactSensitiveKeys: true,
							}).value,
						},
					}
				: {}),
			startedAt: job.createdAt.toISOString(),
			...(job.settledAt ? { settledAt: job.settledAt.toISOString() } : {}),
			...(job.files?.length
				? {
						files: job.files.map((file) => ({
							...file,
							fileName: scrubSecretsInText(file.fileName),
						})),
					}
				: {}),
		})),
	};
}

/**
 * The card of a new credential uses the field names of the credential as keys, such as `apiKey`.
 * Its values are not secret: the user must see them to approve the credential. So only its
 * values are scanned for secrets.
 */
function redactApprovalPayload(payload: unknown): unknown {
	const isCredentialCard =
		isRecord(payload) && payload.toolName === CLOUD_BROWSER_CREATE_CREDENTIAL_TOOL_NAME;
	return redactDeep(payload, { redactSensitiveKeys: !isCredentialCard }).value;
}
