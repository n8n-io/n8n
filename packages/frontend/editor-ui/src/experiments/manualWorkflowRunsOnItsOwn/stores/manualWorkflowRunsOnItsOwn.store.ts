// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import { useStorage } from '@n8n/composables/useStorage';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { STORES } from '@n8n/stores';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import { MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import {
	useWorkflowDocumentStore,
	type WorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';

import {
	MANUAL_WORKFLOW_DISMISSED_ASSISTANT_STORAGE_KEY,
	MANUAL_WORKFLOW_HANDOFF_STORAGE_KEY,
	MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS,
	MANUAL_WORKFLOW_TOAST_DURATION_MS,
} from '@/experiments/manualWorkflowRunsOnItsOwn/constants';
import {
	addUserWorkflowId,
	hasOnlyManualTrigger,
	readUserWorkflowIds,
} from '@/experiments/manualWorkflowRunsOnItsOwn/manualWorkflowRunsOnItsOwn.utils';

type ManualWorkflowRunsOnItsOwnVariant =
	| typeof MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.control
	| typeof MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant;

export type ManualWorkflowRunsOnItsOwnSurface = 'success_toast' | 'assistant';

/** The workflow that a surface offers to make run on its own. */
export type ManualWorkflowRef = { id: string; name: string };

export const useManualWorkflowRunsOnItsOwnStore = defineStore(
	STORES.EXPERIMENT_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
	() => {
		const posthogStore = usePostHog();
		const telemetry = useTelemetry();
		const toast = useToast();
		const i18n = useI18n();
		const usersStore = useUsersStore();
		const assistantReady = useInstanceAiReady();

		const dismissedAssistantStorage = useStorage(MANUAL_WORKFLOW_DISMISSED_ASSISTANT_STORAGE_KEY);
		const handoffStorage = useStorage(MANUAL_WORKFLOW_HANDOFF_STORAGE_KEY);

		const currentVariant = computed<ManualWorkflowRunsOnItsOwnVariant | null>(() => {
			const variant = posthogStore.getVariant(MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.name);
			return variant === MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.control ||
				variant === MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant
				? variant
				: null;
		});
		const isTreatment = computed(
			() => currentVariant.value === MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant,
		);

		const userId = computed(() => usersStore.currentUser?.id);

		/*
		 * Telemetry
		 */

		/** The Assistant thread of an event, so the analysis can join the Assistant events. */
		function threadProperty(threadId: string | undefined): { thread_id?: string } {
			return threadId ? { thread_id: threadId } : {};
		}

		/** `<surface>:<workflowId>` keys already exposed in this page load. */
		const exposedKeys = new Set<string>();

		/**
		 * Exposure in both arms, when the surface shows or would show in control.
		 * Once per surface and workflow in a page load.
		 */
		function trackExposed(
			surface: ManualWorkflowRunsOnItsOwnSurface,
			workflowId: string,
			threadId?: string,
		) {
			const variant = currentVariant.value;
			if (!variant) return;
			const key = `${surface}:${workflowId}`;
			if (exposedKeys.has(key)) return;
			exposedKeys.add(key);
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPOSED,
				getExperimentTelemetryPayload(MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT, variant, {
					surface,
					workflow_id: workflowId,
					user_activated: usersStore.userActivated,
					...threadProperty(threadId),
				}),
			);
		}

		function trackClicked(
			surface: ManualWorkflowRunsOnItsOwnSurface,
			workflowId: string,
			destination: 'assistant' | 'editor',
			threadId?: string,
		) {
			if (!isTreatment.value) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.USER_CLICKED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				getExperimentTelemetryPayload(
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT,
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant,
					{ surface, workflow_id: workflowId, destination, ...threadProperty(threadId) },
				),
			);
		}

		/** Only the Assistant offer can be dismissed. The toast has no close button. */
		function trackDismissed(surface: 'assistant', workflowId: string, threadId: string) {
			if (!isTreatment.value) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.USER_DISMISSED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				getExperimentTelemetryPayload(
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT,
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant,
					{ surface, workflow_id: workflowId, thread_id: threadId },
				),
			);
		}

		/** Workflows whose Publish card already showed in this page load. */
		const publishOfferShownIds = new Set<string>();

		/** The Publish card in the Assistant thread showed. Once per workflow in a page load. */
		function trackPublishOfferShown(
			surface: ManualWorkflowRunsOnItsOwnSurface,
			workflowId: string,
			threadId: string,
		) {
			if (!isTreatment.value || publishOfferShownIds.has(workflowId)) return;
			publishOfferShownIds.add(workflowId);
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_PUBLISH_OFFER_SHOWN,
				getExperimentTelemetryPayload(
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT,
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant,
					{ surface, workflow_id: workflowId, thread_id: threadId },
				),
			);
		}

		function trackPublishClicked(
			surface: ManualWorkflowRunsOnItsOwnSurface,
			workflowId: string,
			published: boolean,
			threadId: string,
		) {
			if (!isTreatment.value) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.USER_CLICKED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_PUBLISH,
				getExperimentTelemetryPayload(
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT,
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant,
					{ surface, workflow_id: workflowId, published, thread_id: threadId },
				),
			);
		}

		/*
		 * Success toast on the canvas
		 */

		/** The workflow whose success toast shows the "Run it automatically" button. */
		const toastWorkflow = ref<ManualWorkflowRef | null>(null);
		let toastHandle: { close: () => void } | null = null;

		function clearToastOffer() {
			toastWorkflow.value = null;
			toastHandle = null;
		}

		/**
		 * Shows the success toast of a full manual run with the offer, when the workflow has
		 * only a manual trigger and is not published. The offer shows after every such run:
		 * the toast has no close button and goes away by itself. Returns `false` when the
		 * caller shows the usual toast. Control counts the exposure and gets the usual toast.
		 */
		function showSuccessToastWithOffer(documentId: WorkflowDocumentId, title: string): boolean {
			if (!currentVariant.value || !assistantReady.value) return false;

			const document = useWorkflowDocumentStore(documentId);
			const workflowId = document.workflowId;
			if (!workflowId || document.active || !hasOnlyManualTrigger(document.allNodes)) {
				return false;
			}

			trackExposed('success_toast', workflowId);
			if (!isTreatment.value) return false;

			toastHandle?.close();
			toastWorkflow.value = { id: workflowId, name: document.name };
			const handle = toast.showMessage({
				title,
				message: i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.toast.message'),
				type: 'success',
				duration: MANUAL_WORKFLOW_TOAST_DURATION_MS,
				showClose: false,
				customClass: MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS,
				onClose: () => {
					// An older toast can close after a newer one opens. Keep the newer offer.
					if (toastHandle === handle) clearToastOffer();
				},
			});
			toastHandle = handle;
			return true;
		}

		/** Closes the toast after a click on its button. */
		function closeToastAfterClick() {
			const handle = toastHandle;
			clearToastOffer();
			handle?.close();
		}

		/*
		 * Assistant offer
		 */

		function isAssistantOfferDismissed(workflowId: string): boolean {
			return readUserWorkflowIds(dismissedAssistantStorage.value, userId.value).includes(
				workflowId,
			);
		}

		function dismissAssistantOffer(workflowId: string, threadId: string) {
			if (!userId.value) return;
			dismissedAssistantStorage.value = addUserWorkflowId(
				dismissedAssistantStorage.value,
				userId.value,
				workflowId,
			);
			trackDismissed('assistant', workflowId, threadId);
		}

		/*
		 * Hand-offs to the Assistant, for the Publish card in the thread
		 */

		const SURFACES: readonly ManualWorkflowRunsOnItsOwnSurface[] = ['success_toast', 'assistant'];

		/** A hand-off of a workflow to the Assistant, and its thread once it is known. */
		type Handoff = {
			workflowId: string;
			surface: ManualWorkflowRunsOnItsOwnSurface;
			threadId?: string;
		};

		/** `<workflowId>:<surface>[:<threadId>]` entries of the current user. */
		function handoffEntries(): Handoff[] {
			return readUserWorkflowIds(handoffStorage.value, userId.value).flatMap((entry) => {
				const [workflowId, surface, threadId] = entry.split(':');
				if (!workflowId || !SURFACES.includes(surface as ManualWorkflowRunsOnItsOwnSurface)) {
					return [];
				}
				return [
					{
						workflowId,
						surface: surface as ManualWorkflowRunsOnItsOwnSurface,
						...(threadId ? { threadId } : {}),
					},
				];
			});
		}

		/** The hand-off of the workflow, or `undefined` when the user did not hand it off. */
		function handoffFor(workflowId: string): Handoff | undefined {
			return handoffEntries().find((entry) => entry.workflowId === workflowId);
		}

		/**
		 * Remembers a hand-off. The thread is known for the Assistant offer. A hand-off from the
		 * canvas opens a new thread, which `bindHandoffThread` adds when the thread shows it.
		 * A new hand-off of the same workflow replaces the old one.
		 */
		function rememberHandoff(
			workflowId: string,
			surface: ManualWorkflowRunsOnItsOwnSurface,
			threadId?: string,
		) {
			if (!userId.value) return;
			forgetHandoff(workflowId);
			handoffStorage.value = addUserWorkflowId(
				handoffStorage.value,
				userId.value,
				[workflowId, surface, threadId].filter(Boolean).join(':'),
			);
		}

		function bindHandoffThread(workflowId: string, threadId: string) {
			const handoff = handoffFor(workflowId);
			if (!handoff || handoff.threadId) return;
			rememberHandoff(workflowId, handoff.surface, threadId);
		}

		/** After the publish: the workflow needs no Publish card anymore. */
		function forgetHandoff(workflowId: string) {
			const prefix = `${userId.value}:${workflowId}:`;
			handoffStorage.value = (handoffStorage.value ?? '')
				.split(',')
				.filter((entry) => entry && !entry.startsWith(prefix))
				.join(',');
		}

		return {
			currentVariant,
			isTreatment,
			trackExposed,
			trackClicked,
			trackPublishOfferShown,
			trackPublishClicked,
			handoffFor,
			rememberHandoff,
			bindHandoffThread,
			forgetHandoff,
			toastWorkflow,
			showSuccessToastWithOffer,
			closeToastAfterClick,
			isAssistantOfferDismissed,
			dismissAssistantOffer,
		};
	},
);
// EOF Experiment cleanup
