import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';

import { VIEWS } from '@n8n/frontend-constants/views';
import { SAMPLE_SUBWORKFLOW_TRIGGER_ID } from '@/app/constants/samples';
import { createSampleSubworkflowInProject } from '@/app/utils/sampleSubworkflow';

type SampleWorkflow = Awaited<ReturnType<typeof createSampleSubworkflowInProject>>;

/**
 * Creates the sample sub-workflow in a project and opens it in a new tab at the
 * trigger node. The agent forms share this flow, so a workflow created from the
 * tool picker or from a guardrail check dropdown behaves the same.
 */
export function useCreateAgentSampleWorkflow() {
	const router = useRouter();
	const i18n = useI18n();
	const toast = useToast();
	const isCreating = ref(false);

	/**
	 * Runs `onCreated` after the workflow exists and before its tab opens. Returns
	 * the workflow, or `undefined` after showing an error toast.
	 */
	async function createAndOpenWorkflow(
		projectId: string,
		onCreated?: (workflow: SampleWorkflow) => void,
	): Promise<SampleWorkflow | undefined> {
		isCreating.value = true;
		// Browsers only allow a new tab during the click. Open it now, before the
		// create request, and point it at the workflow when the request is done.
		const tab = window.open('', '_blank');
		try {
			const workflow = await createSampleSubworkflowInProject(projectId);
			onCreated?.(workflow);

			const { href } = router.resolve({
				name: VIEWS.WORKFLOW,
				params: { workflowId: workflow.id, nodeId: SAMPLE_SUBWORKFLOW_TRIGGER_ID },
			});
			if (tab) {
				tab.opener = null;
				tab.location.href = href;
			} else {
				window.open(href, '_blank');
			}
			return workflow;
		} catch (error) {
			tab?.close();
			toast.showError(error, i18n.baseText('agents.tools.workflow.createFailed.title'), {
				message: i18n.baseText('agents.tools.workflow.createFailed.message'),
			});
			return undefined;
		} finally {
			isCreating.value = false;
		}
	}

	return { isCreating, createAndOpenWorkflow };
}
