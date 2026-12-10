import type { IWorkflowBase } from 'n8n-workflow';

/**
 * A fixed `id` keeps the recording valid: the Assistant reads the workflow ID from
 * the instance context, so the recorded tool calls carry it.
 */
export function seededExecutionWorkflow(
	id: string,
	name: string,
	setNodeName: string,
): Partial<IWorkflowBase> {
	return {
		id,
		name,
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
