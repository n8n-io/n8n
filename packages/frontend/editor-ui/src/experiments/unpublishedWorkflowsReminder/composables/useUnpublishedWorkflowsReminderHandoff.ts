// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { isRecord } from '@n8n/utils/is-record';
import { useRouter } from 'vue-router';

import { VIEWS } from '@/app/constants';
import { nodeViewEventBus } from '@/app/event-bus';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import {
	ensurePersonalProjectId,
	useInstanceAiHandoff,
} from '@/features/ai/instanceAi/composables/useInstanceAiHandoff';
import { INSTANCE_AI_THREAD_VIEW } from '@/features/ai/instanceAi/constants';
import { getSystemAgentThread } from '@/features/agents/composables/useAgentApi';
import { ASSISTANT_AGENT_ID } from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';

import {
	UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION,
	UNPUBLISHED_WORKFLOWS_REMINDER_THREADS_STORAGE_KEY,
} from '@/experiments/unpublishedWorkflowsReminder/constants';
import { UNPUBLISHED_WORKFLOWS_REMINDER_PROMPT_KEYS } from '@/experiments/unpublishedWorkflowsReminder/unpublishedWorkflowsReminder.utils';
import {
	useUnpublishedWorkflowsReminderStore,
	type UnpublishedWorkflowsReminderShownWorkflow,
} from '@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store';

/**
 * Opens a ready workflow on the canvas with the publish modal open. Other statuses open
 * n8n Assistant on the workflow, or the editor when the Assistant is off.
 */
export function useUnpublishedWorkflowsReminderHandoff() {
	const i18n = useI18n();
	const router = useRouter();
	const store = useUnpublishedWorkflowsReminderStore();
	const usersStore = useUsersStore();
	const instanceAiStore = useInstanceAiStore();
	const instanceAiSettingsStore = useInstanceAiSettingsStore();
	const rootStore = useRootStore();
	const assistantReady = useInstanceAiReady();
	const { startThread } = useInstanceAiHandoff();

	/**
	 * `{ userId, threads: { <workflowId>: <threadId> } }`, read and written directly. A card button
	 * unmounts when the hand-off leaves the workflows list, and a component-bound storage ref
	 * stops writing then, before the new thread is known.
	 */
	function readThreads(): Record<string, string> {
		try {
			const parsed: unknown = JSON.parse(
				localStorage.getItem(UNPUBLISHED_WORKFLOWS_REMINDER_THREADS_STORAGE_KEY) ?? '',
			);
			if (!isRecord(parsed) || parsed.userId !== usersStore.currentUser?.id) return {};
			if (!isRecord(parsed.threads)) return {};
			return Object.fromEntries(
				Object.entries(parsed.threads).filter(
					(entry): entry is [string, string] => typeof entry[1] === 'string',
				),
			);
		} catch {
			return {};
		}
	}

	function saveThread(workflowId: string, threadId: string) {
		try {
			localStorage.setItem(
				UNPUBLISHED_WORKFLOWS_REMINDER_THREADS_STORAGE_KEY,
				JSON.stringify({
					userId: usersStore.currentUser?.id,
					threads: { ...readThreads(), [workflowId]: threadId },
				}),
			);
		} catch {
			// Without storage, a second click starts a new conversation.
		}
	}

	/**
	 * The thread of an earlier click, if the user did not delete it. A thread can live on
	 * either Assistant runtime. The thread route finds the runtime by itself.
	 */
	async function findEarlierThread(workflowId: string): Promise<string | null> {
		const threadId = readThreads()[workflowId];
		if (!threadId) return null;
		try {
			await instanceAiStore.loadThread(threadId);
			return threadId;
		} catch {
			// Not a thread of the first runtime. Try the Assistant agent runtime.
		}
		if (!instanceAiSettingsStore.isAssistantAgentEnabled) return null;
		try {
			await getSystemAgentThread(rootStore.restApiContext, ASSISTANT_AGENT_ID, threadId);
			return threadId;
		} catch {
			return null;
		}
	}

	async function openInEditor(workflowId: string) {
		await router.push({ name: VIEWS.WORKFLOW, params: { workflowId } });
	}

	/** Opens the canvas with the publish modal. The canvas reads the route action once it mounts. */
	async function openPublishModal(workflowId: string) {
		const { name, params } = router.currentRoute.value;
		// The canvas is already mounted on this workflow, so a route change would not reach it.
		if (name === VIEWS.WORKFLOW && params.workflowId === workflowId) {
			nodeViewEventBus.emit('publishWorkflow');
			return;
		}
		await router.push({
			name: VIEWS.WORKFLOW,
			params: { workflowId },
			query: { action: UNPUBLISHED_WORKFLOWS_REMINDER_ROUTE_ACTION },
		});
	}

	async function continueWorkflow(
		workflow: UnpublishedWorkflowsReminderShownWorkflow,
		source: 'modal' | 'workflows_list',
	): Promise<void> {
		if (workflow.status === 'ready') {
			store.trackWorkflowClicked(workflow, source, 'publish');
			await openPublishModal(workflow.id);
			return;
		}

		// Users without credits go to the Assistant too, where they can upgrade.
		const useAssistant = assistantReady.value;
		const earlierThreadId = useAssistant ? await findEarlierThread(workflow.id) : null;

		// A second click continues the same conversation, so the user does not start over.
		if (earlierThreadId) {
			store.trackWorkflowClicked(workflow, source, 'assistant', true);
			await router.push({ name: INSTANCE_AI_THREAD_VIEW, params: { threadId: earlierThreadId } });
			return;
		}

		// Tracked after the project check, so that the destination is where the user lands.
		const projectId = useAssistant ? await ensurePersonalProjectId() : null;
		store.trackWorkflowClicked(workflow, source, projectId ? 'assistant' : 'editor', false);
		if (!projectId) {
			await openInEditor(workflow.id);
			return;
		}

		const message = i18n.baseText(UNPUBLISHED_WORKFLOWS_REMINDER_PROMPT_KEYS[workflow.status], {
			interpolate: { name: workflow.name },
		});
		const outcome = await startThread(
			projectId,
			message,
			{ kind: 'prefill', prefillType: 'handoff_unpublished_workflows_reminder' },
			{
				source: 'unpublished_workflows_reminder',
				origin: 'internal',
				sourceContext: { workflowId: workflow.id, status: workflow.status, entry: source },
			},
			[{ type: 'workflow', id: workflow.id, name: workflow.name }],
			undefined,
			// The server adds the publish-helper instructions to the first turn from this context.
			{
				context: {
					source: 'unpublished-workflows-reminder',
					workflowId: workflow.id,
					status: workflow.status,
				},
			},
		);

		// A started hand-off lands on the new thread.
		const { name, params } = router.currentRoute.value;
		if (
			outcome === 'started' &&
			name === INSTANCE_AI_THREAD_VIEW &&
			typeof params.threadId === 'string'
		) {
			saveThread(workflow.id, params.threadId);
		}
	}

	return { continueWorkflow };
}
// EOF Experiment cleanup
