import type { ExecutionStatus, IRunData } from 'n8n-workflow';
import { z } from 'zod';

import { Z } from '../../zod-class';

/** The most nodes one request can ask the data of. */
const MAX_DATA_NODES = 100;

export class GetExecutionStatusQueryDto extends Z.class({
	/**
	 * The ids of the nodes to return the data of. A node id is an opaque string,
	 * so each one is its own value: `?dataFor=a&dataFor=b`.
	 */
	dataFor: z
		.union([z.string().min(1), z.array(z.string().min(1)).max(MAX_DATA_NODES)])
		.optional()
		.transform((value) => (value === undefined ? [] : [value].flat())),
}) {}

/**
 * Where an execution and its nodes stand, without the workflow and without the
 * data of the nodes that the request did not name.
 */
export type ExecutionStatusResponse = {
	id: string;
	workflowId: string;
	status: ExecutionStatus;
	/**
	 * The runs of each node that ran, by node id, in the order of the run data of
	 * the execution. A run carries its data and its error only when the request
	 * named the node in `dataFor`, the run is the last one of the node, and it
	 * has ended.
	 */
	runDataByNodeId: IRunData;
};
