import type { IWorkflowBase } from 'n8n-workflow';

/**
 * The execution tests send the same edit request and differ only in the steps after it,
 * so they share one recording. The workflow ID is fixed because the Assistant reads it
 * from the instance context, and the recorded tool calls carry it.
 */
export const EXECUTION_RECORDING_ANNOTATION = {
	type: 'expectation-slug',
	description: 'should-show-run-workflow-button-in-preview',
};
export const EXECUTION_WORKFLOW_ID = 'ExecRunButton001';
export const EXECUTION_WORKFLOW_NAME = 'Run Button Visibility Workflow';
export const EXECUTION_SET_NODE_NAME = 'run button visibility test';
export const EXECUTION_EDIT_PROMPT = `Edit the existing workflow named "${EXECUTION_WORKFLOW_NAME}". Change the Set node named "${EXECUTION_SET_NODE_NAME}" so the "status" field value is exactly "ready". Do not create a new workflow. Save it only; do not run it after editing.`;

export function seededExecutionWorkflow(): Partial<IWorkflowBase> {
	const setNodeName = EXECUTION_SET_NODE_NAME;
	return {
		id: EXECUTION_WORKFLOW_ID,
		name: EXECUTION_WORKFLOW_NAME,
		active: false,
		nodes: [
			{
				id: 'manual-trigger',
				name: 'Manual Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			{
				id: 'set-node',
				name: setNodeName,
				type: 'n8n-nodes-base.set',
				typeVersion: 3.4,
				position: [240, 0],
				parameters: {
					assignments: {
						assignments: [
							{
								id: 'status-assignment',
								name: 'status',
								value: 'seeded',
								type: 'string',
							},
						],
					},
					options: {},
				},
			},
			{
				id: 'terminal-node',
				name: `${setNodeName} terminal`,
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				position: [480, 0],
				parameters: {},
			},
		],
		connections: {
			'Manual Trigger': {
				main: [[{ node: setNodeName, type: 'main', index: 0 }]],
			},
			[setNodeName]: {
				main: [[{ node: `${setNodeName} terminal`, type: 'main', index: 0 }]],
			},
		},
		settings: {},
	};
}

type WorkflowApiForExecutionAssertions = {
	getExecutions(workflowId: string, limit?: number): Promise<Array<{ status?: string }>>;
};

export async function getSuccessfulExecutionCountForWorkflow(
	workflowsApi: WorkflowApiForExecutionAssertions,
	workflowId: string,
): Promise<number> {
	const executions = await workflowsApi.getExecutions(workflowId, 20);
	return executions.filter((execution) => execution.status === 'success').length;
}
