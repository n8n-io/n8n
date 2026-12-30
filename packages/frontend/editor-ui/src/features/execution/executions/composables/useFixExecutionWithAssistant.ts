import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useRootStore } from '@n8n/stores/useRootStore';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { ExecutionSummary } from 'n8n-workflow';

import { getWorkflow } from '@/app/api/workflows';
import { deriveHomeProject } from '@/app/stores/workflowDocument.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import {
	resolveWorkflowThreadProjectId,
	useInstanceAiHandoff,
} from '@/features/ai/instanceAi/composables/useInstanceAiHandoff';
import { EXECUTION_FAILED_HANDOFF_MESSAGE } from '@/features/ai/instanceAi/constants';

/** Opens the Assistant on a new conversation that asks it to fix a failed execution. */
export function useFixExecutionWithAssistant(source: 'executions_list' | 'execution_preview') {
	const telemetry = useTelemetry();
	const rootStore = useRootStore();
	const workflowsListStore = useWorkflowsListStore();
	const { startThread, showOpenFailed } = useInstanceAiHandoff();

	async function fixWithAssistant(
		execution: Pick<ExecutionSummary, 'id' | 'workflowId' | 'workflowName'>,
	) {
		const { workflowId, workflowName, id: executionId } = execution;
		telemetry.track(TELEMETRY_EVENT.INSTANCE_AI.USER_CLICKED_FIX_WITH_ASSISTANT, {
			source,
			workflow_id: workflowId,
			execution_id: executionId,
		});
		// Like the editor hand-off, the conversation belongs to a project of the workflow.
		// The list cache has no archived workflows, and it is empty until the first load ends.
		const workflow =
			workflowsListStore.getWorkflowById(workflowId) ??
			(await getWorkflow(rootStore.restApiContext, workflowId).catch(() => undefined));
		const projectId =
			workflow &&
			resolveWorkflowThreadProjectId({
				homeProject: deriveHomeProject(workflow),
				sharedWithProjects: workflow.sharedWithProjects,
			});
		if (!projectId) {
			showOpenFailed();
			return;
		}
		await startThread(
			projectId,
			EXECUTION_FAILED_HANDOFF_MESSAGE,
			{ kind: 'prefill', prefillType: 'handoff_execution_error' },
			{ source, origin: 'internal', sourceContext: { workflowId, executionId } },
			[{ type: 'workflow', id: workflowId, name: workflowName, executionId }],
		);
	}

	return { fixWithAssistant };
}
