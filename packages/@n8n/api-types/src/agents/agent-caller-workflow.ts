/** A workflow that calls an agent through a Message an Agent node. */
export type AgentCallerWorkflow = {
	/** Opens the workflow in a new tab and identifies it uniquely */
	workflowId: string;
	/** Shown in the "Message from {{ workflow }}" label */
	workflowName: string;
	/** Unpublished workflows show a different UI state */
	published: boolean;
};
