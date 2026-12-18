import type { AgentPersonalisation } from './agents/agent-personalisation';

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
			/** The icon and gradient of the agent, as the agent builder shows them. */
			personalisation: AgentPersonalisation;
	  }
	| { status: 'deleted' }
) & {
	/** The person who asked the agent, when the run knows them. */
	requestedBy?: { name: string };
};

/**
 * Who started an execution, for the execution lists. Absent when n8n does not
 * know, for example for a trigger or for an execution that predates the record.
 * `user` is a person or a service account that belongs to no agent.
 * `deleted` is an account that no longer exists, so its kind is not known.
 */
export type ExecutionRunBy =
	| { kind: 'agent'; agent: ExecutionAgentRun }
	| { kind: 'user'; firstName: string | null; lastName: string | null }
	| { kind: 'deleted' };
