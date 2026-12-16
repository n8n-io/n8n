/**
 * The agent that started an execution through its workflow tool.
 * The execution response carries it only for such executions.
 */
export type ExecutionAgentRun = (
	| {
			status: 'found';
			agentId: string;
			/** `null` for an instance agent, which has no project. */
			projectId: string | null;
			name: string;
			/** True when the viewer can open the agent. */
			canOpen: boolean;
	  }
	| { status: 'deleted' }
) & {
	/** The person who asked the agent, when the run knows them. */
	requestedBy?: { name: string };
};
