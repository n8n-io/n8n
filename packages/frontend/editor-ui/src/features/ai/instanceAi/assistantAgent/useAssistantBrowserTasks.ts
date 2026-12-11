import { agentUserActionSuspendSchema, type AgentBackgroundJobDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed } from 'vue';

import {
	cancelSystemAgentBackgroundJob,
	resumeAgentBackgroundJob,
	returnSystemAgentBackgroundJobBrowserControl,
	takeSystemAgentBackgroundJobBrowserControl,
} from '@/features/agents/composables/useAgentApi';

import type { CloudBrowserTask } from '../composables/useCloudBrowserTasks';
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
	 * waits for the user, this answers it, so the agent continues.
	 */
	async function returnControl(jobId: string, note?: string) {
		const userAction = jobs().find((job) => job.id === jobId)?.userAction;
		if (!userAction) {
			await returnSystemAgentBackgroundJobBrowserControl(
				rootStore.restApiContext,
				ASSISTANT_AGENT_ID,
				threadId(),
				jobId,
				note,
			);
			return;
		}
		await resumeAgentBackgroundJob(
			rootStore.restApiContext,
			'',
			ASSISTANT_AGENT_ID,
			threadId(),
			{
				runId: userAction.runId,
				toolCallId: userAction.toolCallId,
				resumeData: { returned: true, ...(note && { note }) },
			},
			'system',
		);
	}

	return { activeJobs, tasks, stop, takeControl, returnControl };
}

/** What a suspended job waits for: the user to do a step in the browser, or an answer in the chat. */
function waitingOf(job: AgentBackgroundJobDto): Partial<CloudBrowserTask> {
	if (job.status !== 'suspended') return {};
	const reason = agentUserActionSuspendSchema.safeParse(job.userAction?.suspendPayload).data
		?.reason;
	return reason ? { userAction: { reason } } : { waitsForApproval: true };
}
