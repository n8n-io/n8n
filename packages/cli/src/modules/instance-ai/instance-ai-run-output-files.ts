import type { IExecutionResponse } from '@n8n/db';
import type {
	ExecutionResult,
	InstanceAiSkippedFile,
	InstanceAiStoreWorkflowFile,
} from '@n8n/instance-ai';
import {
	BINARY_MODE_COMBINED,
	isBinaryValue,
	NodeConnectionTypes,
	NodeHelpers,
	type IBinaryData,
	type INodeExecutionData,
	type INodeTypes,
} from 'n8n-workflow';

import { getExecutionRedaction } from '@/executions/execution-viewer-reader';

/** Most output files that one run stores, so a large batch cannot flood the conversation. */
export const MAX_RUN_OUTPUT_FILES = 10;

/** Most skipped files that one run lists. `skippedFiles.total` counts all of them. */
export const MAX_RUN_SKIPPED_FILES = 10;

/**
 * Store each file that the last executed node of a finished run returned as a
 * conversation file, one time for each binary, as the workflow tools of
 * project agents do. A redacted execution stores nothing, because its data is
 * hidden from the user.
 */
export async function storeRunOutputFiles(
	execution: IExecutionResponse,
	storeOutputFile: InstanceAiStoreWorkflowFile,
	options: { nodeTypes: INodeTypes; grantedBinaryIds?: string[] },
): Promise<Pick<ExecutionResult, 'files' | 'skippedFiles'>> {
	// A run that waits or failed did not return its result.
	if (execution.status !== 'success' || getExecutionRedaction(execution)) return {};
	const source = {
		workflowId: execution.workflowId,
		...(options.grantedBinaryIds?.length ? { grantedBinaryIds: options.grantedBinaryIds } : {}),
	};
	const files: NonNullable<ExecutionResult['files']> = [];
	const skippedFiles: InstanceAiSkippedFile[] = [];
	let skippedTotal = 0;
	const skip = (file: InstanceAiSkippedFile) => {
		skippedTotal++;
		if (skippedFiles.length < MAX_RUN_SKIPPED_FILES) skippedFiles.push(file);
	};
	const seen = new Set<IBinaryData | string>();
	const combined = execution.workflowData?.settings?.binaryMode === BINARY_MODE_COMBINED;
	for (const item of lastNodeOutputItems(execution, options.nodeTypes)) {
		for (const [key, binary] of itemBinaries(item, combined)) {
			// Nodes pass the same stored binary on, so store it one time.
			const identity = binary.id ?? binary;
			if (seen.has(identity)) continue;
			seen.add(identity);
			if (files.length >= MAX_RUN_OUTPUT_FILES) {
				skip({
					fileName: binary.fileName ?? key,
					reason: `one run returns at most ${MAX_RUN_OUTPUT_FILES} files`,
				});
				continue;
			}
			const stored = await storeOutputFile(binary, source);
			if (!stored) continue;
			if ('reason' in stored) skip(stored);
			else files.push(stored);
		}
	}
	return {
		...(files.length > 0 ? { files } : {}),
		...(skippedTotal > 0 ? { skippedFiles: { total: skippedTotal, files: skippedFiles } } : {}),
	};
}

/**
 * The items of the last run of the node that ran last, from its declared main
 * outputs only. A node can record more branches than it declares, for example
 * the discarded items of a Filter. The same rules as `collectSubWorkflowOutput`.
 */
function lastNodeOutputItems(
	execution: IExecutionResponse,
	nodeTypes: INodeTypes,
): INodeExecutionData[] {
	const resultData = execution.data?.resultData;
	const nodeName = resultData?.lastNodeExecuted;
	if (!resultData?.runData || !nodeName) return [];
	const branches = resultData.runData[nodeName]?.at(-1)?.data?.main;
	if (!branches) return [];
	const outputCount = declaredMainOutputCount(execution, nodeName, branches.length, nodeTypes);
	return branches.slice(0, outputCount).flatMap((items) => items ?? []);
}

function declaredMainOutputCount(
	execution: IExecutionResponse,
	nodeName: string,
	branchCount: number,
	nodeTypes: INodeTypes,
): number {
	const node = execution.workflowData?.nodes?.find((candidate) => candidate.name === nodeName);
	// Without the node type, only the first output is surely a declared one.
	if (!node) return 1;
	try {
		const { outputs } = nodeTypes.getByNameAndVersion(node.type, node.typeVersion).description;
		// Dynamic outputs were resolved during execution. Their expressions can depend on input data.
		if (typeof outputs === 'string') return branchCount;
		const mainCount = NodeHelpers.getConnectionTypes(outputs).filter(
			(type) => type === NodeConnectionTypes.Main,
		).length;
		// The engine adds the error output after the declared main outputs, as `getNodeOutputs` does.
		return node.onError === 'continueErrorOutput' ? mainCount + 1 : mainCount;
	} catch {
		return 1;
	}
}

/**
 * The binaries of an item with their keys. In combined binary mode the engine
 * moves each stored binary into the item's JSON, so look there too.
 */
function itemBinaries(item: INodeExecutionData, combined: boolean): [string, IBinaryData][] {
	const binaries = Object.entries(item.binary ?? {});
	if (!combined) return binaries;
	const seen = new WeakSet<object>();
	const stack: [string, unknown][] = Object.entries(item.json).reverse();
	for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
		const [key, value] = entry;
		if (typeof value !== 'object' || value === null || seen.has(value)) continue;
		seen.add(value);
		// Only a stored binary is a file. An inline value can be any JSON that looks like one.
		if (isBinaryValue(value) && typeof value.id === 'string' && value.id) {
			binaries.push([key, value]);
			continue;
		}
		const children = Array.isArray(value)
			? value.map((child): [string, unknown] => [key, child])
			: Object.entries(value);
		for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
	}
	return binaries;
}
