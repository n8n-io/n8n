// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref } from 'vue';

import { getWorkflow } from '@/app/api/workflows';
import type {
	ArtifactSendMessageOptions,
	ArtifactThread,
} from '@/features/ai/instanceAi/artifactThread';

import { hasOnlyManualTrigger } from '@/experiments/manualWorkflowRunsOnItsOwn/manualWorkflowRunsOnItsOwn.utils';
import {
	useManualWorkflowRunsOnItsOwnStore,
	type ManualWorkflowRef,
} from '@/experiments/manualWorkflowRunsOnItsOwn/stores/manualWorkflowRunsOnItsOwn.store';

/**
 * The Assistant offer to put a workflow on a schedule. It shows after the user ran a workflow
 * that the Assistant built in this thread, when the run passed and the workflow has only a
 * manual trigger. The host passes the `workflow-succeeded` event of the workflow preview.
 */
/** Sends the schedule prompt. Resolves `false` when the message did not go out. */
type SendSchedulePrompt = (text: string, options: ArtifactSendMessageOptions) => Promise<boolean>;

export function useManualWorkflowScheduleOffer(
	thread: ArtifactThread,
	options: {
		/**
		 * A host can send past its composer, so the user's draft and staged files stay.
		 * Without it, the prompt goes through `thread.sendMessage`.
		 */
		send?: SendSchedulePrompt;
	} = {},
) {
	const send: SendSchedulePrompt =
		options.send ?? (async (text, sendOptions) => await thread.sendMessage(text, sendOptions));

	const i18n = useI18n();
	const rootStore = useRootStore();
	const store = useManualWorkflowRunsOnItsOwnStore();

	const offeredWorkflow = ref<ManualWorkflowRef | null>(null);

	const isChatInProgress = computed(
		() => thread.isStreaming || thread.isSendingMessage || thread.isAwaitingConfirmation,
	);

	/** Hidden while the Assistant works, like the other offers above the composer. */
	const offer = computed(() => (isChatInProgress.value ? null : offeredWorkflow.value));

	async function onWorkflowSucceeded(workflowId: string, byUser: boolean): Promise<void> {
		if (!byUser || !store.currentVariant) return;
		if (thread.producedArtifactOrigins?.get(workflowId) !== 'built') return;

		let workflow;
		try {
			workflow = await getWorkflow(rootStore.restApiContext, workflowId);
		} catch {
			return;
		}
		if (workflow.activeVersionId || !hasOnlyManualTrigger(workflow.nodes)) return;

		store.trackExposed('assistant', workflowId, thread.id);
		if (!store.isTreatment || store.isAssistantOfferDismissed(workflowId)) return;
		offeredWorkflow.value = { id: workflowId, name: workflow.name };
	}

	async function accept(): Promise<void> {
		const workflow = offeredWorkflow.value;
		if (!workflow) return;
		// Hidden before the send settles, so a second click cannot send it twice.
		offeredWorkflow.value = null;
		const sent = await send(
			i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.assistant.prompt', {
				interpolate: { name: workflow.name },
			}),
			{
				authorship: { kind: 'prefill', prefillType: 'handoff_manual_workflow_runs_on_its_own' },
				pushRef: rootStore.pushRef,
				// The server adds the instructions: a schedule, one test, and no publish.
				handoffContext: {
					source: 'manual-workflow-runs-on-its-own',
					workflowId: workflow.id,
					entry: 'assistant',
				},
			},
		);
		// A send that did not go out leaves the user nothing to retry with, so offer it again.
		if (!sent) {
			if (!offeredWorkflow.value) offeredWorkflow.value = workflow;
			return;
		}
		store.trackClicked('assistant', workflow.id, 'assistant', thread.id);
		store.rememberHandoff(workflow.id, 'assistant', thread.id);
	}

	/** A failed run of the offered workflow hides the offer: "Fix with AI" takes its place. */
	function onWorkflowFailed(workflowId: string) {
		if (offeredWorkflow.value?.id === workflowId) offeredWorkflow.value = null;
	}

	function dismiss() {
		const workflow = offeredWorkflow.value;
		if (!workflow) return;
		offeredWorkflow.value = null;
		store.dismissAssistantOffer(workflow.id, thread.id);
	}

	return { offer, onWorkflowSucceeded, onWorkflowFailed, accept, dismiss };
}
// EOF Experiment cleanup
