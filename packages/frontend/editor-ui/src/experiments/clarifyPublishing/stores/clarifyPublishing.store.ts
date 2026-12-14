// Experiment cleanup (169_clarify_publishing)
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { STORES } from '@n8n/stores';

import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';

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

	/** The "Enable" wording arm. It styles the Publish button like variant A, without the message. */
	const isVariantBEnabled = computed(() =>
		posthogStore.isVariantEnabled(
			CLARIFY_PUBLISHING_EXPERIMENT.name,
			CLARIFY_PUBLISHING_EXPERIMENT.variantB,
		),
	);

	/** Both arms get the styled Publish button, under the same conditions. */
	const isStylingEnabled = computed(() => isVariantAEnabled.value || isVariantBEnabled.value);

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

	/**
	 * Workflows with a successful, user-started manual run, made while the workflow was
	 * publishable. Not persisted. A page reload resets it.
	 */
	const workflowsWithManualRun = ref<Record<string, true>>({});

	/**
	 * Records a successful manual run. It counts only if the header shows the workflow as
	 * publishable at that moment. A run of a workflow that could not be published yet (for
	 * example, with a single node) never counts, whatever the user changes afterwards:
	 * the state needs a new run. The header is the only source of the eligibility rules.
	 */
	function recordSuccessfulManualExecution(workflowId: string) {
		if (publishableWorkflowId.value !== workflowId) return;

		workflowsWithManualRun.value[workflowId] = true;
	}

	function hasSuccessfulManualExecution(workflowId: string) {
		return workflowsWithManualRun.value[workflowId] === true;
	}

	/**
	 * Whether the header shows the styled Publish button (both arms). Variant A adds the message.
	 * `canPublishNow` comes from the header: it is the same state that enables the Publish button.
	 */
	function isNudgeActive(workflowId: string, canPublishNow: boolean) {
		return isStylingEnabled.value && canPublishNow && hasSuccessfulManualExecution(workflowId);
	}

	/** Whether the "Publish workflow" button belongs on the success toast of this workflow. Variant A only. */
	function isToastNudgeActive(workflowId: string) {
		return (
			isVariantAEnabled.value &&
			isNudgeActive(workflowId, publishableWorkflowId.value === workflowId)
		);
	}

	return {
		isVariantAEnabled,
		isVariantBEnabled,
		isStylingEnabled,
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
