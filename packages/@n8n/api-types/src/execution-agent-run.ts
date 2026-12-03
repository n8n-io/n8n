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

/**
 * Who started an execution, for the execution lists. Absent when n8n does not
 * know, for example for a trigger or for an execution that predates the record.
 */
export type ExecutionRunBy =
	| { kind: 'agent'; agent: ExecutionAgentRun }
	| { kind: 'user'; userId: string; firstName: string | null; lastName: string | null };
