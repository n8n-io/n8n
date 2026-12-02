/**
 * The agent that started an execution through its workflow tool.
 * The execution response carries it only for such executions.
 */
export type ExecutionAgentRun =
	| {
			status: 'found';
			agentId: string;
			projectId: string;
			name: string;
			/** True when the viewer can open the agent. */
			canOpen: boolean;
	  }
	| { status: 'deleted' };
