// Experiment cleanup (169_clarify_publishing)
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { STORES } from '@n8n/stores';

import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

/** How long after a successful run the "publish your workflow" state appears. */
export const CLARIFY_PUBLISHING_DELAY_MS = 1000;

/** Marks the success toast that can carry the "Publish workflow" button. */
export const CLARIFY_PUBLISHING_TOAST_CLASS = 'clarify-publishing-toast';
export const CLARIFY_PUBLISHING_TOAST_CUSTOM_CLASS = `content-toast ${CLARIFY_PUBLISHING_TOAST_CLASS}`;

export const useClarifyPublishingStore = defineStore(STORES.EXPERIMENT_CLARIFY_PUBLISHING, () => {
	const posthogStore = usePostHog();

	/** Enrollment only. Local display conditions are separate, see `isNudgeActive`. */
	const isVariantAEnabled = computed(() =>
		posthogStore.isVariantEnabled(
			CLARIFY_PUBLISHING_EXPERIMENT.name,
			CLARIFY_PUBLISHING_EXPERIMENT.variantA,
		),
	);

	/**
	 * Workflows whose successful, user-started manual run is older than the delay.
	 * Not persisted. A page reload resets it.
	 */
	const workflowsWithManualRun = ref<Record<string, true>>({});

	/** Pending reveals. A repeated finish event of the same run must not restart the delay. */
	const pendingReveals = new Map<string, ReturnType<typeof setTimeout>>();

	function recordSuccessfulManualExecution(workflowId: string) {
		if (workflowsWithManualRun.value[workflowId] || pendingReveals.has(workflowId)) return;

		pendingReveals.set(
			workflowId,
			setTimeout(() => {
				pendingReveals.delete(workflowId);
				workflowsWithManualRun.value[workflowId] = true;
			}, CLARIFY_PUBLISHING_DELAY_MS),
		);
	}

	function hasSuccessfulManualExecution(workflowId: string) {
		return workflowsWithManualRun.value[workflowId] === true;
	}

	/**
	 * Whether the header shows the "publish your workflow" state.
	 * `canPublishNow` comes from the header: it is the same state that enables the Publish button.
	 */
	function isNudgeActive(workflowId: string, canPublishNow: boolean) {
		return isVariantAEnabled.value && canPublishNow && hasSuccessfulManualExecution(workflowId);
	}

	/**
	 * The workflow that the header shows as ready to publish right now (the same state that
	 * enables the Publish button). The header reports it, so that code outside the header,
	 * such as the success toast, applies the same rules.
	 */
	const publishableWorkflowId = ref<string | undefined>();

	function setWorkflowPublishable(workflowId: string, canPublishNow: boolean) {
		if (canPublishNow) {
			publishableWorkflowId.value = workflowId;
		} else if (publishableWorkflowId.value === workflowId) {
			publishableWorkflowId.value = undefined;
		}
	}

	/** Whether the "Publish workflow" button belongs on the success toast of this workflow. */
	function isToastNudgeActive(workflowId: string) {
		return isNudgeActive(workflowId, publishableWorkflowId.value === workflowId);
	}

	return {
		isVariantAEnabled,
		publishableWorkflowId,
		setWorkflowPublishable,
		isToastNudgeActive,
		workflowsWithManualRun,
		recordSuccessfulManualExecution,
		hasSuccessfulManualExecution,
		isNudgeActive,
	};
});
// EOF Experiment cleanup
