import type { McpNodeRun } from '@n8n/backend-services/observability';
import { isRecord } from '@n8n/utils/is-record';
import type { INode, INodeExecutionData, IRunData, ITaskData } from 'n8n-workflow';

/** Map an execution's raw status into the simplified status of a callable run. */
export function normaliseExecutionStatus(status: string | undefined): string {
	if (status === 'error' || status === 'crashed') return 'error';
	if (status === 'canceled') return 'canceled';
	if (status === 'running' || status === 'new') return 'running';
	if (status === 'waiting') return 'waiting';
	if (status === 'unknown') return 'unknown';
	return 'success';
}

/** Extract the items produced by the last run of a node. */
function outputItemsFromNodeRuns(nodeRuns: ITaskData[]): INodeExecutionData[] {
	const lastRun = nodeRuns[nodeRuns.length - 1];
	if (!lastRun?.data?.main) return [];
	return lastRun.data.main.flatMap((items) => items ?? []);
}

/** Build a map from node name to output items. Items keep their binary data. */
export function collectResultItems(
	runData: IRunData,
	allOutputs: boolean,
): Record<string, INodeExecutionData[]> {
	const nodeNames = allOutputs ? Object.keys(runData) : Object.keys(runData).slice(-1);
	const resultItems: Record<string, INodeExecutionData[]> = {};
	for (const nodeName of nodeNames) {
		const outputItems = outputItemsFromNodeRuns(runData[nodeName]);
		if (outputItems.length > 0) resultItems[nodeName] = outputItems;
	}
	return resultItems;
}

/** Map each node's output items to their JSON. */
export function toResultData(
	resultItems: Record<string, INodeExecutionData[]>,
): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(resultItems).map(([nodeName, items]) => [
			nodeName,
			items.map((item) => item.json),
		]),
	);
}

const ERROR_ITEM_KEYS = ['error', 'message', 'details'];

/**
 * A node that continues on error can return its error as an item, and then its run has no error.
 * An item is an error under the same rule that the engine uses to fill the error output.
 */
function findReturnedError(node: INode | undefined, { data }: ITaskData): unknown {
	const hasErrorOutput = node?.onError === 'continueErrorOutput';
	const continues =
		hasErrorOutput || node?.onError === 'continueRegularOutput' || node?.continueOnFail === true;
	if (!continues) return undefined;

	const outputs = data?.main ?? [];
	for (const [index, items] of outputs.entries()) {
		const isErrorOutput = hasErrorOutput && outputs.length > 1 && index === outputs.length - 1;
		for (const { error, json } of items ?? []) {
			if (error) return error;
			if (!json?.error) continue;
			// The engine adds the input data to the items of the error output.
			if (isErrorOutput || Object.keys(json).every((key) => ERROR_ITEM_KEYS.includes(key))) {
				return json.error;
			}
		}
	}
	return undefined;
}

function toNodeRunError(node: INode | undefined, taskRun: ITaskData): McpNodeRun['error'] {
	const { error } = taskRun;
	if (error) return { type: error.name ?? 'Error', message: error.message ?? '' };

	const returned = findReturnedError(node, taskRun);
	if (!returned) return undefined;
	const message = isRecord(returned) ? returned.message : returned;
	// The name in a returned error is output data, so it must not become the type.
	return { type: 'Error', message: typeof message === 'string' ? message : '' };
}

/** Lists each run of each node, without the input and output data. */
export function collectNodeRuns(runData: IRunData, nodes: INode[]): McpNodeRun[] {
	const nodesByName = new Map(nodes.map((node) => [node.name, node]));
	return Object.entries(runData).flatMap(([nodeName, taskRuns]) => {
		const node = nodesByName.get(nodeName);
		return taskRuns.map((taskRun, runIndex) => {
			const error = toNodeRunError(node, taskRun);
			return {
				nodeName,
				nodeType: node?.type ?? 'unknown',
				runIndex,
				startedAt: taskRun.startTime,
				durationMs: taskRun.executionTime,
				...(error && { error }),
			};
		});
	});
}

/** Build the resultData map from an execution's runData. */
export function collectResultData(runData: IRunData, allOutputs: boolean): Record<string, unknown> {
	return toResultData(collectResultItems(runData, allOutputs));
}
