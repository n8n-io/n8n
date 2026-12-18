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

	/** Workflows attached to a message of the user in this thread, as the canvas hand-off does. */
	const attachedWorkflowIds = computed(
		() =>
			new Set(
				thread.artifactTurns.flatMap((turn) =>
					turn.role === 'user'
						? (turn.attachments ?? []).flatMap((attachment) =>
								attachment.type === 'workflow' ? [attachment.id] : [],
							)
						: [],
				),
			),
	);

	/**
	 * The workflow of the experiment hand-off in this thread. The hand-off context of a message
	 * is read first. The Assistant agent runtime does not keep it on stored messages, so the
	 * hand-offs that the browser remembers are matched too: a hand-off of this thread, or a
	 * canvas hand-off without a thread yet whose workflow a message of this thread attaches.
	 */
	const handoff = computed(() => {
		for (const turn of thread.artifactTurns.toReversed()) {
			const context = turn.context;
			if (turn.role === 'user' && context?.source === 'manual-workflow-runs-on-its-own') {
				return { workflowId: context.workflowId, surface: SURFACE_BY_ENTRY[context.entry] };
			}
		}
		const workflowIds = [
			thread.activeArtifactId,
			...[...thread.producedArtifacts.values()]
				.filter((artifact) => artifact.type === 'workflow')
				.map((artifact) => artifact.id),
		];
		for (const workflowId of workflowIds) {
			const remembered = workflowId ? store.handoffFor(workflowId) : undefined;
			if (!workflowId || !remembered) continue;
			if (remembered.threadId === thread.id) return { workflowId, surface: remembered.surface };
			if (!remembered.threadId && attachedWorkflowIds.value.has(workflowId)) {
				return { workflowId, surface: remembered.surface, bindThread: true };
			}
		}
		return null;
	});

	// The first thread that shows a canvas hand-off is its thread. Other threads with the same
	// workflow then get no card.
	watch(
		handoff,
		(current) => {
			if (current && 'bindThread' in current)
				store.bindHandoffThread(current.workflowId, thread.id);
		},
		{ immediate: true },
	);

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
		store.trackPublishOfferShown(current.surface, workflow.id, thread.id);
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
		store.trackPublishClicked(current.surface, current.id, published, thread.id);
		if (!published) return;
		store.forgetHandoff(current.id);
		if (candidate.value?.id === current.id) candidate.value = null;
	}

	return { offer, isPublishing, publish };
}
// EOF Experiment cleanup
