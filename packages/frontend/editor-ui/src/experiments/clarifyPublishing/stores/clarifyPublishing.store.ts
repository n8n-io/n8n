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

/**
 * The criteria of the two treatments:
 * - `first_publish`: the moment at which variant A shows its experience.
 * - `wording`: a surface shows the publish wording, which variant B replaces.
 */
type ExposureCriteria = 'first_publish' | 'wording';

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
	 * Variant A and control need the first-publish state of a workflow: variant A to show the
	 * experience, control to report its exposure at the same moment. Control shows no change.
	 */
	const needsFirstPublishState = computed(
		() =>
			experimentVariant.value === CLARIFY_PUBLISHING_EXPERIMENT.variantA ||
			experimentVariant.value === CLARIFY_PUBLISHING_EXPERIMENT.control,
	);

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

	// One exposure for each criteria in a page load is enough for the analysis.
	const exposedCriteria = new Set<ExposureCriteria>();

	/** The workflow of the header, while it meets the criteria of the first-publish experience. */
	const firstPublishWorkflowId = computed(() => {
		const workflowId = publishableWorkflowId.value;
		return workflowId !== undefined && meetsFirstPublishCriteria(workflowId, true)
			? workflowId
			: undefined;
	});

	const wordingShown = ref(false);

	/** Called by each surface that shows the publish wording, in every arm. */
	function reportWordingShown() {
		wordingShown.value = true;
	}

	// The exposure of variant A. Control is the baseline: it reports the same moment.
	// The watcher also covers criteria that were met before PostHog returned the variant.
	watch(
		[experimentVariant, firstPublishWorkflowId],
		([variant, workflowId]) => {
			if (workflowId === undefined || exposedCriteria.has('first_publish')) return;
			if (
				variant !== CLARIFY_PUBLISHING_EXPERIMENT.variantA &&
				variant !== CLARIFY_PUBLISHING_EXPERIMENT.control
			) {
				return;
			}

			exposedCriteria.add('first_publish');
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

	// The exposure of variant B. Control is the baseline: it reports the same moment.
	watch(
		[experimentVariant, wordingShown],
		([variant, shown]) => {
			if (!shown || exposedCriteria.has('wording')) return;
			if (
				variant !== CLARIFY_PUBLISHING_EXPERIMENT.variantB &&
				variant !== CLARIFY_PUBLISHING_EXPERIMENT.control
			) {
				return;
			}

			exposedCriteria.add('wording');
			telemetry.track(
				TELEMETRY_EVENT.WORKFLOW.CLARIFY_PUBLISHING_EXPOSED,
				getExperimentTelemetryPayload(CLARIFY_PUBLISHING_EXPERIMENT, variant, {
					criteria: 'wording',
				}),
			);
		},
		{ immediate: true },
	);

	return {
		isVariantAEnabled,
		needsFirstPublishState,
		reportWordingShown,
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
