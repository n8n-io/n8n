import type { AgentBackgroundJobDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed } from 'vue';

import { cancelSystemAgentBackgroundJob } from '@/features/agents/composables/useAgentApi';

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
			// Shows "Needs you". The card in the chat says what the job asks for.
			...(job.status === 'suspended' ? { waitsForApproval: true } : {}),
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

	return { activeJobs, tasks, stop };
}
