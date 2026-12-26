import type { ExecutionStatus, ITaskData } from 'n8n-workflow';

/** A run of a node in the progress of an execution: its status and its timing, but no data. */
type ExecutionProgressRun = Pick<
	ITaskData,
	'startTime' | 'executionTime' | 'executionIndex' | 'source' | 'executionStatus' | 'metadata'
>;

/**
 * Where an execution and its nodes stand. It holds no workflow and no data of
 * a node: no output and no error text.
 */
export type ExecutionProgressResponse = {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	/**
	 * The runs of each node that ran, by node id, in the order of the run data of
	 * the execution.
	 */
	runsByNodeId: Record<string, ExecutionProgressRun[]>;
};
