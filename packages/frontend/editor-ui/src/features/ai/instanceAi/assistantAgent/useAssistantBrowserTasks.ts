import { agentUserActionSuspendSchema, type AgentBackgroundJobDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed } from 'vue';

import {
	cancelSystemAgentBackgroundJob,
	getSystemAgentBackgroundJobLoginToSave,
	returnSystemAgentBackgroundJobBrowserControl,
	takeSystemAgentBackgroundJobBrowserControl,
} from '@/features/agents/composables/useAgentApi';

import type { CloudBrowserTask } from '@/features/ai/instanceAi/composables/useCloudBrowserTasks';
import { ASSISTANT_AGENT_ID, ASSISTANT_BROWSER_AGENT_ID } from './assistantAgentThreads';

/** The browser jobs of an Assistant thread, as the tasks of the Browsers card and the browser tabs. */
export function useAssistantBrowserTasks(
	jobs: () => AgentBackgroundJobDto[],
	threadId: () => string,
) {
	const rootStore = useRootStore();
	const toast = useToast();
	const i18n = useI18n();

	// A running job of the browser sub-agent has a cloud browser open, so it gets a browser tab.
	// A suspended job waits for an answer in the chat. Its browser stays open, so it stays in the UI.
	const activeJobs = computed(() =>
		jobs().filter(
			(job) =>
				job.subAgentId === ASSISTANT_BROWSER_AGENT_ID &&
				(job.status === 'running' || job.status === 'suspended'),
		),
	);

	const tasks = computed<CloudBrowserTask[]>(() =>
		activeJobs.value.map((job) => ({
			agentId: ASSISTANT_BROWSER_AGENT_ID,
			taskId: job.id,
			title: job.title,
			state: 'running',
			sessionKey: job.id,
			// Shows "Needs you". For an approval, the card in the chat says what the job asks for.
			...waitingOf(job),
		})),
	);

	/** Stops a task. It shows its own error, so the card does not wait for it. */
	async function stop(jobId: string) {
		try {
			await cancelSystemAgentBackgroundJob(
				rootStore.restApiContext,
				ASSISTANT_AGENT_ID,
				threadId(),
				jobId,
			);
		} catch (error) {
			toast.showError(error, i18n.baseText('instanceAi.cloudBrowser.stopError'));
		}
	}

	/** Gives the user control of the job's browser. */
	async function takeControl(jobId: string) {
		await takeSystemAgentBackgroundJobBrowserControl(
			rootStore.restApiContext,
			ASSISTANT_AGENT_ID,
			threadId(),
			jobId,
		);
	}

	/**
	 * Gives control of the job's browser back to the agent, with the user's note. When the job
	 * waits for the user, the server answers it, so the agent continues. The job list here can
	 * be older than the job, so the server decides.
	 */
	async function returnControl(
		jobId: string,
		options: { note?: string; shouldSaveLogin?: boolean },
	) {
		return await returnSystemAgentBackgroundJobBrowserControl(
			rootStore.restApiContext,
			ASSISTANT_AGENT_ID,
			threadId(),
			jobId,
			options,
		);
	}

	/** The login that the user can save before they give control back, if any. */
	async function findLoginToSave(jobId: string) {
		return await getSystemAgentBackgroundJobLoginToSave(
			rootStore.restApiContext,
			ASSISTANT_AGENT_ID,
			threadId(),
			jobId,
		);
	}

	return { activeJobs, tasks, stop, takeControl, returnControl, findLoginToSave };
}

/**
 * What a suspended job waits for: the user to do a step in the browser, or an answer in the chat.
 * The server gives the user control together with the agent's request. A job that waits after the
 * user took control without a request asks nothing of them.
 */
function waitingOf(job: AgentBackgroundJobDto): Partial<CloudBrowserTask> {
	if (job.status !== 'suspended') return {};
	if (!job.userAction) return { waitsForApproval: true };
	const payload = agentUserActionSuspendSchema.safeParse(job.userAction.suspendPayload).data;
	if (!payload || payload.requestedBy === 'user') return {};
	return {
		userAction: {
			reason: payload.reason,
			userHasControl: true,
			...(payload.isLoginRequest && { isLoginRequest: true }),
		},
	};
}
