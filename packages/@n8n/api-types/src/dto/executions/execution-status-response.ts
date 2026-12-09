import type { ExecutionStatus, IRunData } from 'n8n-workflow';

/**
 * Where an execution and its nodes stand. It holds no workflow and no data of
 * a node: no output and no error text.
 */
export type ExecutionStatusResponse = {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	/**
	 * The runs of each node that ran, by node id, in the order of the run data of
	 * the execution. A run holds its status and its timing, but no data.
	 */
	runDataByNodeId: IRunData;
};
