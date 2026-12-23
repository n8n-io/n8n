import type { InstanceAiWorkflowAttachment } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useI18n } from '@n8n/i18n';
import { TELEMETRY_EVENT, type AssistantRuntime } from '@n8n/telemetry';
import { computed, ref, watch } from 'vue';

import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import type { ArtifactThread } from '@/features/ai/instanceAi/artifactThread';
import {
	getWorkflowPublishedInCurrentTurn,
	postPublishOfferKey,
} from '@/features/ai/instanceAi/postPublishOffer';
import type { InstanceAiMessageAuthorship } from '@/features/ai/instanceAi/prefills';
import { useSelfHealingEntry } from '@/features/shared/selfHealing/useSelfHealingEntry';
import { useSelfHealingStatus } from '@/features/shared/selfHealing/useSelfHealingStatus';

interface UsePostPublishOfferOptions {
	thread: ArtifactThread;
	runtime: AssistantRuntime;
	/**
	 * The composer can send: no run is active, and no limit blocks a send, for
	 * example when no credits are left. The error notifications row sends a message.
	 */
	canSend: () => boolean;
	/** The `dismissedContextKeys` of the thread metadata. */
	dismissedKeys: () => readonly string[];
	/** Hides the offer at once, and keeps the key in the thread metadata. */
	dismiss: (key: string) => Promise<void>;
	/** The composer holds text or attachments, so the card must not hide it. */
	composerHasDraft: () => boolean;
}

interface ErrorNotificationsMessage {
	text: string;
	authorship: InstanceAiMessageAuthorship;
	attachment: InstanceAiWorkflowAttachment;
}

/**
 * The "What do you want to do next?" offer that takes the place of the composer
 * after the agent publishes a workflow. Each runtime sends the error notifications
 * message and focuses its composer itself.
 */
export function usePostPublishOffer({
	thread,
	runtime,
	canSend,
	dismissedKeys,
	dismiss,
	composerHasDraft,
}: UsePostPublishOfferOptions) {
	const i18n = useI18n();
	const telemetry = useTelemetry();
	const selfHealing = useSelfHealingEntry();
	const selfHealingStatus = useSelfHealingStatus();
	const workflowsListStore = useWorkflowsListStore();

	const candidate = computed(() => {
		if (!canSend() || !selfHealing.canConfigure(thread.projectId)) return undefined;
		const workflowId = getWorkflowPublishedInCurrentTurn(thread.artifactTurns);
		if (!workflowId) return undefined;
		return dismissedKeys().includes(postPublishOfferKey(workflowId)) ? undefined : workflowId;
	});

	// The candidate whose status this offer fetched. The status cache can hold an
	// older status, for example from before the user set up self-healing.
	const checkedId = ref<string>();

	watch(
		candidate,
		async (workflowId) => {
			checkedId.value = undefined;
			if (!workflowId) return;
			// A thread that only published the workflow has no name for the attachment chip.
			// Without the name the chip says "Workflow", so a failed fetch is not an error.
			if (!thread.producedArtifacts.has(workflowId)) {
				void workflowsListStore.fetchWorkflow(workflowId).catch(() => undefined);
			}
			await selfHealingStatus.fetchWorkflowStatuses([workflowId]);
			if (candidate.value === workflowId && !composerHasDraft()) checkedId.value = workflowId;
		},
		{ immediate: true },
	);

	// A draft that arrives while the card shows, for example from Add to chat, takes
	// the composer back. The card stays closed for this publish.
	watch(composerHasDraft, (hasDraft) => {
		if (hasDraft) checkedId.value = undefined;
	});

	// Waits for the status, so the card does not flash for a workflow that self-healing already covers.
	const workflowId = computed(() => {
		const id = candidate.value;
		if (!id || checkedId.value !== id) return undefined;
		return selfHealingStatus.getWorkflowStatus(id)?.covered === false ? id : undefined;
	});

	watch(workflowId, (id) => {
		if (id) {
			telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_VIEWED_ASSISTANT_POST_PUBLISH_NEXT_STEPS, {
				thread_id: thread.id,
				workflow_id: id,
				runtime,
			});
		}
	});

	function trackSelected(
		id: string,
		option: 'self_healing' | 'error_notifications' | 'continue_chatting',
	) {
		telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_ASSISTANT_POST_PUBLISH_NEXT_STEP, {
			thread_id: thread.id,
			workflow_id: id,
			runtime,
			option,
		});
	}

	function dismissOffer(id: string) {
		// Best effort: the offer stays hidden in this session.
		dismiss(postPublishOfferKey(id)).catch((error: unknown) => {
			console.error('Failed to save the dismissed Assistant offer', error);
		});
	}

	function continueChatting(id: string) {
		trackSelected(id, 'continue_chatting');
		dismissOffer(id);
	}

	function setUpSelfHealing(id: string) {
		trackSelected(id, 'self_healing');
		dismissOffer(id);
		void selfHealing.openNewConfiguration({
			project: thread.projectId,
			source: 'assistant_post_publish',
			prefill: { scope: 'selected', workflowIds: [id] },
		});
	}

	/** The prefilled message that asks for an error workflow, with the published workflow attached. */
	function errorNotificationsMessage(id: string): ErrorNotificationsMessage {
		const name =
			thread.producedArtifacts.get(id)?.name ?? workflowsListStore.getWorkflowById(id)?.name;
		return {
			text: i18n.baseText('instanceAi.postPublish.errorNotifications.prompt'),
			authorship: { kind: 'prefill', prefillType: 'post_publish_error_notifications' },
			attachment: { type: 'workflow', id, ...(name ? { name } : {}) },
		};
	}

	/**
	 * Hides the card while the runtime sends the message. `send` returns `false` when
	 * the runtime does not take the message. Then the card shows again, so the user
	 * can select again.
	 */
	async function sendErrorNotifications(
		id: string,
		send: (message: ErrorNotificationsMessage) => Promise<boolean>,
	) {
		trackSelected(id, 'error_notifications');
		checkedId.value = undefined;
		if (await send(errorNotificationsMessage(id))) dismissOffer(id);
		else if (candidate.value === id && !composerHasDraft()) checkedId.value = id;
	}

	return { workflowId, continueChatting, setUpSelfHealing, sendErrorNotifications };
}
