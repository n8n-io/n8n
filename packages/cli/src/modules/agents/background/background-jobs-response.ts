import type { AgentBackgroundJobsResponse } from '@n8n/api-types';
import { redactDeep } from '@n8n/utils/redaction/redact-text';
import { scrubSecretsInText } from '@n8n/utils/scrub-secrets';

import type { AgentBackgroundJobService } from './agent-background-job.service';

/** The background jobs of a thread, as the chat routes return them. */
export function toBackgroundJobsResponse(
	jobs: Awaited<ReturnType<AgentBackgroundJobService['listCurrentGroupForThread']>>,
): AgentBackgroundJobsResponse {
	return {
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
							suspendPayload: redactDeep(job.approval.suspendPayload, {
								redactSensitiveKeys: true,
							}).value,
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
