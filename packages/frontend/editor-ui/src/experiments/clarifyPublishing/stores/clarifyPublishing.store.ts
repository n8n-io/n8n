// Experiment cleanup (169_clarify_publishing)
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { STORES } from '@n8n/stores';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import { CLARIFY_PUBLISHING_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import { getExperimentTelemetryPayload } from '@/experiments/utils';
import { useWorkflowHistoryStore } from '@/features/workflows/workflowHistory/workflowHistory.store';

type ExperimentVariant =
	| typeof CLARIFY_PUBLISHING_EXPERIMENT.control
	| typeof CLARIFY_PUBLISHING_EXPERIMENT.variantA
	| typeof CLARIFY_PUBLISHING_EXPERIMENT.variantB;

/** Marks the success toast that can carry the "Publish workflow" button. */
export const CLARIFY_PUBLISHING_TOAST_CLASS = 'clarify-publishing-toast';

/** Names the workflow that a marked toast belongs to, so its button never acts on another one. */
export const getClarifyPublishingToastWorkflowClass = (workflowId: string) =>
	`${CLARIFY_PUBLISHING_TOAST_CLASS}-for-${workflowId}`;

export const getClarifyPublishingToastCustomClass = (workflowId: string) =>
	`content-toast ${CLARIFY_PUBLISHING_TOAST_CLASS} ${getClarifyPublishingToastWorkflowClass(workflowId)}`;

export const useClarifyPublishingStore = defineStore(STORES.EXPERIMENT_CLARIFY_PUBLISHING, () => {
	const posthogStore = usePostHog();
	const telemetry = useTelemetry();

	/** The arm of the user. `null` when the flag is off for the user or not loaded yet. */
	const experimentVariant = computed<ExperimentVariant | null>(() => {
		const variant = posthogStore.getVariant(CLARIFY_PUBLISHING_EXPERIMENT.name);
		return variant === CLARIFY_PUBLISHING_EXPERIMENT.control ||
			variant === CLARIFY_PUBLISHING_EXPERIMENT.variantA ||
			variant === CLARIFY_PUBLISHING_EXPERIMENT.variantB
			? variant
			: null;
	});

	const isVariantAEnabled = computed(() =>
		posthogStore.isVariantEnabled(
			CLARIFY_PUBLISHING_EXPERIMENT.name,
			CLARIFY_PUBLISHING_EXPERIMENT.variantA,
		),
	);

	const isVariantBEnabled = computed(() =>
		posthogStore.isVariantEnabled(
			CLARIFY_PUBLISHING_EXPERIMENT.name,
			CLARIFY_PUBLISHING_EXPERIMENT.variantB,
		),
	);

	/**
	 * Every arm needs the first-publish state of a workflow, because every arm reports its
	 * exposure at that moment. Variant A also shows its experience from it. Variant B and
	 * control only report the exposure: variant B always sees its wording.
	 */
	const needsFirstPublishState = computed(() => experimentVariant.value !== null);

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

	/**
	 * Whether the workflow was ever published: `true` or `false` once known, absent while unknown.
	 * The experience is for the first publish only, so it needs a known `false`.
	 */
	const publishedBefore = ref<Record<string, boolean>>({});

	const pendingPublishHistory = new Map<string, Promise<void>>();

	/** Called when the header sees a published version: the workflow has been published. */
	function markPublished(workflowId: string) {
		publishedBefore.value[workflowId] = true;
	}

	/**
	 * Reads the publish history. Any event, `activated` or `deactivated`, means the workflow
	 * was published before. A failed request leaves the answer unknown.
	 *
	 * "Published before" is final, so it is read once. "Never published" can go stale: the
	 * workflow can be published and unpublished outside the header, for example from the
	 * workflows list. So that answer is cleared and read again on each call, and the
	 * experience stays hidden until the new answer arrives.
	 */
	async function loadPublishHistory(workflowId: string) {
		if (publishedBefore.value[workflowId] === true) return;

		const pending = pendingPublishHistory.get(workflowId);
		if (pending) return await pending;

		delete publishedBefore.value[workflowId];

		const request = (async () => {
			try {
				const events = await useWorkflowHistoryStore().getPublishTimeline(workflowId, { take: 1 });
				// A publish seen meanwhile (`markPublished`) wins over an empty history.
				publishedBefore.value[workflowId] = publishedBefore.value[workflowId] || events.length > 0;
			} catch {
				// Unknown: the experience stays hidden for this workflow.
			} finally {
				pendingPublishHistory.delete(workflowId);
			}
		})();
		pendingPublishHistory.set(workflowId, request);
		return await request;
	}

	function hasSuccessfulManualExecution(workflowId: string) {
		return workflowsWithManualRun.value[workflowId] === true;
	}

	/**
	 * The criteria of the first-publish experience, for any arm: the workflow can be published
	 * now, was never published, and ran successfully.
	 * `canPublishNow` comes from the header: it is the same state that enables the Publish button.
	 */
	function meetsFirstPublishCriteria(workflowId: string, canPublishNow: boolean) {
		return (
			canPublishNow &&
			publishedBefore.value[workflowId] === false &&
			hasSuccessfulManualExecution(workflowId)
		);
	}

	/** Whether the header shows the styled Publish button and the message (variant A only). */
	function isNudgeActive(workflowId: string, canPublishNow: boolean) {
		return isVariantAEnabled.value && meetsFirstPublishCriteria(workflowId, canPublishNow);
	}

	/** Whether the "Publish workflow" button belongs on the success toast of this workflow. Variant A only. */
	function isToastNudgeActive(workflowId: string) {
		return (
			isVariantAEnabled.value &&
			isNudgeActive(workflowId, publishableWorkflowId.value === workflowId)
		);
	}

	/** Reports a click on the "Publish workflow" button of the success toast. Variant A only. */
	function trackToastPublishClick(workflowId: string) {
		if (!isVariantAEnabled.value) return;

		telemetry.track(
			TELEMETRY_EVENT.WORKFLOW.USER_CLICKED_SUCCESS_TOAST_PUBLISH_WORKFLOW,
			getExperimentTelemetryPayload(
				CLARIFY_PUBLISHING_EXPERIMENT,
				CLARIFY_PUBLISHING_EXPERIMENT.variantA,
				{ workflow_id: workflowId },
			),
		);
	}

	// One exposure in a page load is enough for the analysis.
	let hasReportedExposure = false;

	/** The workflow of the header, while it meets the first-publish criteria. */
	const firstPublishWorkflowId = computed(() => {
		const workflowId = publishableWorkflowId.value;
		return workflowId !== undefined && meetsFirstPublishCriteria(workflowId, true)
			? workflowId
			: undefined;
	});

	// The exposure of the experiment, the same for every arm: the first publish of a workflow
	// that meets the criteria. Variant B and control see no change at that moment, and variant B
	// sees its wording whatever the state of the workflow. The watcher also covers criteria that
	// were met before PostHog returned the variant.
	watch(
		[experimentVariant, firstPublishWorkflowId],
		([variant, workflowId]) => {
			if (variant === null || workflowId === undefined || hasReportedExposure) return;

			hasReportedExposure = true;
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.CLARIFY_PUBLISHING_EXPOSED,
				getExperimentTelemetryPayload(CLARIFY_PUBLISHING_EXPERIMENT, variant, {
					criteria: 'first_publish',
					workflow_id: workflowId,
				}),
			);
		},
		{ immediate: true },
	);

	return {
		isVariantAEnabled,
		needsFirstPublishState,
		trackToastPublishClick,
		publishedBefore,
		markPublished,
		loadPublishHistory,
		isVariantBEnabled,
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
