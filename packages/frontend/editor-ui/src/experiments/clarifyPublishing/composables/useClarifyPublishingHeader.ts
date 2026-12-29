// Experiment cleanup (169_clarify_publishing)
import { computed, onBeforeUnmount, toValue, watch, type MaybeRefOrGetter } from 'vue';

import { STICKY_NODE_TYPE } from '@/app/constants';
import { useClarifyPublishingStore } from '@/experiments/clarifyPublishing/stores/clarifyPublishing.store';

interface ClarifyPublishingHeaderOptions {
	workflowId: MaybeRefOrGetter<string>;
	isNewWorkflow: MaybeRefOrGetter<boolean>;
	/** The workflow has a published version. */
	isPublished: MaybeRefOrGetter<boolean>;
	nodes: MaybeRefOrGetter<ReadonlyArray<{ type: string }>>;
	/**
	 * The header shows an enabled Publish button for a workflow that is not published.
	 * The header owns this rule, so the experiment and the button cannot disagree.
	 */
	canPublishFirstTime: MaybeRefOrGetter<boolean>;
}

/**
 * The part of the experiment that lives in the workflow header. Call it in the setup of the
 * header. It reports the state of the workflow to the store, and returns whether the header
 * shows the first-publish experience of variant A.
 */
export function useClarifyPublishingHeader(options: ClarifyPublishingHeaderOptions) {
	const clarifyPublishingStore = useClarifyPublishingStore();

	/** Sticky notes are nodes in the document, but they do nothing: a workflow needs two real nodes. */
	const hasEnoughNodesForPublishNudge = computed(
		() => toValue(options.nodes).filter((node) => node.type !== STICKY_NODE_TYPE).length >= 2,
	);

	/** The workflow can be published for the first time right now. */
	const canPublishNow = computed(
		() => hasEnoughNodesForPublishNudge.value && toValue(options.canPublishFirstTime),
	);

	// Styling of the Publish button and the message, variant A only.
	const showPublishNudge = computed(() =>
		clarifyPublishingStore.isNudgeActive(toValue(options.workflowId), canPublishNow.value),
	);

	// The success toast uses the same state to decide whether it gets a "Publish workflow" button.
	watch(
		[() => toValue(options.workflowId), canPublishNow],
		([id, canPublish], previous) => {
			const [previousId] = previous ?? [];
			if (previousId !== undefined && previousId !== id) {
				clarifyPublishingStore.setWorkflowPublishable(previousId, false);
			}
			clarifyPublishingStore.setWorkflowPublishable(id, canPublish);
		},
		{ immediate: true },
	);
	onBeforeUnmount(() =>
		clarifyPublishingStore.setWorkflowPublishable(toValue(options.workflowId), false),
	);

	// The experience is for the first publish only. A published version proves a past publish. For
	// an unpublished workflow, the publish history tells it. The prefetch has the answer ready
	// before the first run. Control needs the answer too, to report its exposure.
	watch(
		[
			() => toValue(options.workflowId),
			() => toValue(options.isNewWorkflow),
			() => toValue(options.isPublished),
			() => clarifyPublishingStore.needsFirstPublishState,
		],
		([id, isNew, isPublished, needsState]) => {
			if (!needsState || isNew || !id) return;

			if (isPublished) clarifyPublishingStore.markPublished(id);
			else void clarifyPublishingStore.loadPublishHistory(id);
		},
		{ immediate: true },
	);

	return { showPublishNudge };
}
// EOF Experiment cleanup
