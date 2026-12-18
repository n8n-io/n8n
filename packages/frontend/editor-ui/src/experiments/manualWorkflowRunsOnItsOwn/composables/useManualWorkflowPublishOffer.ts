// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import type { ManualWorkflowRunsOnItsOwnEntry } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, watch } from 'vue';

import { getWorkflow } from '@/app/api/workflows';
import { useWorkflowActivate } from '@/app/composables/useWorkflowActivate';
import type { ArtifactThread } from '@/features/ai/instanceAi/artifactThread';

import { canRunOnItsOwn } from '@/experiments/manualWorkflowRunsOnItsOwn/manualWorkflowRunsOnItsOwn.utils';
import {
	useManualWorkflowRunsOnItsOwnStore,
	type ManualWorkflowRef,
	type ManualWorkflowRunsOnItsOwnSurface,
} from '@/experiments/manualWorkflowRunsOnItsOwn/stores/manualWorkflowRunsOnItsOwn.store';

type PublishOffer = ManualWorkflowRef & { surface: ManualWorkflowRunsOnItsOwnSurface };

const SURFACE_BY_ENTRY: Record<ManualWorkflowRunsOnItsOwnEntry, ManualWorkflowRunsOnItsOwnSurface> =
	{ toast: 'success_toast', assistant: 'assistant' };

/**
 * The Publish card in an Assistant thread that the experiment started. It shows when the
 * Assistant stopped working and the workflow of the hand-off has a trigger that starts it on
 * its own, but is not published. The user publishes it with one click, on the same path as
 * the Publish button of the editor. The Assistant itself never publishes.
 */
export function useManualWorkflowPublishOffer(thread: ArtifactThread) {
	const rootStore = useRootStore();
	const store = useManualWorkflowRunsOnItsOwnStore();
	const workflowActivate = useWorkflowActivate();

	const candidate = ref<PublishOffer | null>(null);
	const isPublishing = ref(false);

	const isChatInProgress = computed(
		() => thread.isStreaming || thread.isSendingMessage || thread.isAwaitingConfirmation,
	);

	/** The workflow of the latest hand-off of the experiment in this thread. */
	const handoff = computed(() => {
		for (const turn of thread.artifactTurns.toReversed()) {
			const context = turn.context;
			if (turn.role === 'user' && context?.source === 'manual-workflow-runs-on-its-own') {
				return { workflowId: context.workflowId, surface: SURFACE_BY_ENTRY[context.entry] };
			}
		}
		return null;
	});

	async function refresh(): Promise<void> {
		const current = handoff.value;
		if (!current || !store.isTreatment) {
			candidate.value = null;
			return;
		}
		let workflow;
		try {
			workflow = await getWorkflow(rootStore.restApiContext, current.workflowId);
		} catch {
			return;
		}
		// The thread changed while the request ran.
		if (handoff.value?.workflowId !== current.workflowId || isChatInProgress.value) return;
		if (workflow.activeVersionId || !canRunOnItsOwn(workflow.nodes)) {
			candidate.value = null;
			return;
		}
		candidate.value = { id: workflow.id, name: workflow.name, surface: current.surface };
		store.trackPublishOfferShown(current.surface, workflow.id);
	}

	// Check again each time the Assistant stops working, for example after it replaced the trigger.
	watch(
		[() => handoff.value?.workflowId, isChatInProgress, () => store.isTreatment],
		([workflowId, busy]) => {
			if (!workflowId) {
				candidate.value = null;
				return;
			}
			if (!busy && !isPublishing.value) void refresh();
		},
		{ immediate: true },
	);

	/** Hidden while the Assistant works, like the other offers above the composer. */
	const offer = computed(() => (isChatInProgress.value ? null : candidate.value));

	async function publish(): Promise<void> {
		const current = candidate.value;
		if (!current || isPublishing.value) return;
		isPublishing.value = true;
		let published = false;
		try {
			// Publish the latest saved version, the one that the Assistant tested.
			const workflow = await getWorkflow(rootStore.restApiContext, current.id);
			if (workflow.activeVersionId) {
				published = true;
			} else {
				const result = await workflowActivate.publishWorkflow(current.id, workflow.versionId);
				published = result.success;
			}
		} catch {
			published = false;
		} finally {
			isPublishing.value = false;
		}
		store.trackPublishClicked(current.surface, current.id, published);
		if (published && candidate.value?.id === current.id) candidate.value = null;
	}

	return { offer, isPublishing, publish };
}
// EOF Experiment cleanup
