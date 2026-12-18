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
	MANUAL_WORKFLOW_DISMISSED_TOAST_STORAGE_KEY,
	MANUAL_WORKFLOW_TOAST_CLASS,
	MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS,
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

		const dismissedToastStorage = useStorage(MANUAL_WORKFLOW_DISMISSED_TOAST_STORAGE_KEY);
		const dismissedAssistantStorage = useStorage(MANUAL_WORKFLOW_DISMISSED_ASSISTANT_STORAGE_KEY);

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

		/** `<surface>:<workflowId>` keys already exposed in this page load. */
		const exposedKeys = new Set<string>();

		/**
		 * Exposure in both arms, when the surface shows or would show in control.
		 * Once per surface and workflow in a page load.
		 */
		function trackExposed(surface: ManualWorkflowRunsOnItsOwnSurface, workflowId: string) {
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
				}),
			);
		}

		function trackClicked(
			surface: ManualWorkflowRunsOnItsOwnSurface,
			workflowId: string,
			destination: 'assistant' | 'editor',
		) {
			if (!isTreatment.value) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.USER_CLICKED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				getExperimentTelemetryPayload(
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT,
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant,
					{ surface, workflow_id: workflowId, destination },
				),
			);
		}

		function trackDismissed(surface: ManualWorkflowRunsOnItsOwnSurface, workflowId: string) {
			if (!isTreatment.value) return;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.USER_DISMISSED_MANUAL_WORKFLOW_RUNS_ON_ITS_OWN,
				getExperimentTelemetryPayload(
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT,
					MANUAL_WORKFLOW_RUNS_ON_ITS_OWN_EXPERIMENT.variant,
					{ surface, workflow_id: workflowId },
				),
			);
		}

		/*
		 * Success toast on the canvas
		 */

		/** The workflow whose success toast shows the "Make it run on its own" button. */
		const toastWorkflow = ref<ManualWorkflowRef | null>(null);
		let toastHandle: { close: () => void } | null = null;
		/**
		 * Set when the user clicks the close button (X) of the toast. Other closes are not a
		 * dismissal: a new run closes all sticky toasts, and the button click closes the toast too.
		 */
		let closeButtonClicked = false;

		function onDocumentClick(event: MouseEvent) {
			const target = event.target;
			if (
				target instanceof Element &&
				target.closest(`.${MANUAL_WORKFLOW_TOAST_CLASS} .el-notification__closeBtn`)
			) {
				closeButtonClicked = true;
			}
		}
		if (typeof window !== 'undefined') {
			window.document.addEventListener('click', onDocumentClick, true);
		}

		function isToastDismissed(workflowId: string): boolean {
			return readUserWorkflowIds(dismissedToastStorage.value, userId.value).includes(workflowId);
		}

		function clearToastOffer() {
			toastWorkflow.value = null;
			toastHandle = null;
		}

		/**
		 * Shows the success toast of a full manual run with the offer, when the workflow has
		 * only a manual trigger and is not published. Returns `false` when the caller shows the
		 * usual toast. Control counts the exposure and gets the usual toast.
		 */
		function showSuccessToastWithOffer(documentId: WorkflowDocumentId, title: string): boolean {
			if (!currentVariant.value || !assistantReady.value) return false;

			const document = useWorkflowDocumentStore(documentId);
			const workflowId = document.workflowId;
			if (!workflowId || document.active || !hasOnlyManualTrigger(document.allNodes)) {
				return false;
			}

			trackExposed('success_toast', workflowId);
			if (!isTreatment.value || isToastDismissed(workflowId)) return false;

			toastHandle?.close();
			closeButtonClicked = false;
			toastWorkflow.value = { id: workflowId, name: document.name };
			const handle = toast.showMessage({
				title,
				message: i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.toast.message'),
				type: 'success',
				// The toast carries an action, so it stays until the user acts or closes it.
				duration: 0,
				customClass: MANUAL_WORKFLOW_TOAST_CUSTOM_CLASS,
				onClose: () => {
					if (closeButtonClicked) {
						closeButtonClicked = false;
						dismissToastOffer(workflowId);
					}
					// An older toast can close after a newer one opens. Keep the newer offer.
					if (toastHandle === handle) clearToastOffer();
				},
			});
			toastHandle = handle;
			return true;
		}

		/** The user closed the toast: the offer does not come back for this workflow. */
		function dismissToastOffer(workflowId: string) {
			if (!userId.value) return;
			dismissedToastStorage.value = addUserWorkflowId(
				dismissedToastStorage.value,
				userId.value,
				workflowId,
			);
			trackDismissed('success_toast', workflowId);
		}

		/** Closes the toast after a click on its button, without counting a dismissal. */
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

		function dismissAssistantOffer(workflowId: string) {
			if (!userId.value) return;
			dismissedAssistantStorage.value = addUserWorkflowId(
				dismissedAssistantStorage.value,
				userId.value,
				workflowId,
			);
			trackDismissed('assistant', workflowId);
		}

		return {
			currentVariant,
			isTreatment,
			trackExposed,
			trackClicked,
			toastWorkflow,
			showSuccessToastWithOffer,
			closeToastAfterClick,
			isAssistantOfferDismissed,
			dismissAssistantOffer,
		};
	},
);
// EOF Experiment cleanup
