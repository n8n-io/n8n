// Experiment cleanup (P-GROX-1970 manual workflow runs on its own)
import type { ManualWorkflowRunsOnItsOwnEntry } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { useRouter } from 'vue-router';

import { useInstanceAiHandoffCapability } from '@/features/ai/instanceAi/composables/useInstanceAiHandoffCapability';

import {
	useManualWorkflowRunsOnItsOwnStore,
	type ManualWorkflowRef,
} from '@/experiments/manualWorkflowRunsOnItsOwn/stores/manualWorkflowRunsOnItsOwn.store';

const PREFILL_TYPE = 'handoff_manual_workflow_runs_on_its_own';

function handoffContext(workflowId: string, entry: ManualWorkflowRunsOnItsOwnEntry) {
	return { source: 'manual-workflow-runs-on-its-own' as const, workflowId, entry };
}

/**
 * Opens n8n Assistant on a manual workflow and asks it to make the workflow run on its own.
 * The server adds the instructions: replace the manual trigger, test once, and leave the
 * publish to the user.
 */
export function useManualWorkflowRunsOnItsOwnHandoff() {
	const i18n = useI18n();
	const store = useManualWorkflowRunsOnItsOwnStore();
	const { openWorkflow } = useInstanceAiHandoffCapability();
	const router = useRouter();

	function promptFor(workflow: ManualWorkflowRef) {
		return i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.prompt', {
			interpolate: { name: workflow.name },
		});
	}

	/** From the success toast on the canvas: the canvas saves and attaches the workflow. */
	async function openFromCanvas(workflow: ManualWorkflowRef): Promise<void> {
		store.trackClicked('success_toast', workflow.id, 'assistant');
		store.rememberHandoff(workflow.id, 'success_toast');
		await openWorkflow?.('manual_workflow_runs_on_its_own', {
			message: promptFor(workflow),
			prefillType: PREFILL_TYPE,
			context: handoffContext(workflow.id, 'toast'),
		});
		// The hand-off ends on the new thread. Its id binds the hand-off, so only this thread
		// shows the Publish card. Without a thread (a failed or cancelled start), no card shows.
		const threadId = router.currentRoute.value.params.threadId;
		if (typeof threadId === 'string' && threadId) store.bindHandoffThread(workflow.id, threadId);
	}

	return { openFromCanvas };
}
// EOF Experiment cleanup
