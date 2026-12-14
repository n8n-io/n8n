import type {
	INode,
	IRunExecutionData,
	IWorkflowExecuteAdditionalData,
	ModelUsageNodeContext,
	Workflow,
	WorkflowExecuteMode,
} from 'n8n-workflow';

/** What a node's run adds to the context of its model calls. */
export interface ModelUsageRun {
	runExecutionData?: IRunExecutionData | null;
	mode?: WorkflowExecuteMode;
}

/** The context of a model call that a node makes: its workflow, execution, node, project and user. */
export function buildModelUsageNodeContext(
	workflow: Workflow,
	node: INode,
	additionalData: IWorkflowExecuteAdditionalData,
	{ runExecutionData, mode }: ModelUsageRun = {},
): ModelUsageNodeContext {
	return {
		callerType: 'node',
		workflowId: workflow.id,
		executionId: additionalData.executionId,
		// A sub-workflow reports the mode of the run that started it.
		executionMode: additionalData.rootExecutionMode ?? mode,
		nodeName: node.name,
		nodeType: node.type,
		projectId: additionalData.projectId,
		// Workers do not get the user in additionalData; manual runs keep it in the run data.
		userId: additionalData.userId ?? runExecutionData?.manualData?.userId,
	};
}
