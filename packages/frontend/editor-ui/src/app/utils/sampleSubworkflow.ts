import { useRootStore } from '@n8n/stores/useRootStore';

import { getNewWorkflowData } from '@/app/api/workflows';
import { SAMPLE_SUBWORKFLOW_WORKFLOW } from '@/app/constants/samples';
import { DEFAULT_NEW_WORKFLOW_NAME } from '@/app/constants/workflows';
import { useWorkflowsStore } from '@/app/stores/workflows.store';

/**
 * Creates an unpublished workflow from the sample sub-workflow in the project. The server picks
 * the next free default name, the same way as for a new workflow in the editor.
 */
export async function createSampleSubworkflowInProject(projectId: string) {
	const { name } = await getNewWorkflowData(
		useRootStore().restApiContext,
		DEFAULT_NEW_WORKFLOW_NAME,
		projectId,
	);
	return await useWorkflowsStore().createNewWorkflow({
		...SAMPLE_SUBWORKFLOW_WORKFLOW,
		name,
		projectId,
	});
}
