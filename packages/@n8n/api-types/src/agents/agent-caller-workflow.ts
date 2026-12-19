/** A workflow that calls an agent through a Message an Agent node. */
export type AgentCallerWorkflow = {
	/** Opens the workflow in a new tab and identifies it uniquely */
	workflowId: string;
	/** Shown in the "Message from {{ workflow }}" label */
	workflowName: string;
	/** Unpublished workflows show a different UI state */
	published: boolean;
};

/** The workflows that call an agent, as the user is allowed to see them. */
export type AgentCallerWorkflowsResponse = {
	/** The callers that the user can read */
	workflows: AgentCallerWorkflow[];
	/** How many other callers exist that the user cannot read. Their names are not returned */
	inaccessibleCount: number;
};
