import type { IExecutionResponse } from '@n8n/db';
import type {
	ExecutionResult,
	InstanceAiSkippedFile,
	InstanceAiSkippedFiles,
	InstanceAiStoreWorkflowFile,
	InstanceAiStoredWorkflowFile,
	InstanceAiWorkflowFileSource,
} from '@n8n/instance-ai';
import {
	BINARY_MODE_COMBINED,
	isBinaryValue,
	NodeConnectionTypes,
	NodeHelpers,
	type IBinaryData,
	type IBinaryKeyData,
	type IDataObject,
	type INodeExecutionData,
	type INodeTypes,
} from 'n8n-workflow';

import { getExecutionRedaction } from '@/executions/execution-viewer-reader';

/** Most output files that one run stores, so a large batch cannot flood the conversation. */
export const MAX_RUN_OUTPUT_FILES = 10;

/** Most skipped files that one result lists. `skippedFiles.total` counts all of them. */
export const MAX_RUN_SKIPPED_FILES = 10;

/** An execution item, or the part of it that can carry files. */
export type ItemWithFiles = { json?: IDataObject; binary?: IBinaryKeyData };

/** Where the files of some execution items come from. */
export interface ItemFilesContext {
	/** The workflow run that has the items. The store accepts only its binaries. */
	source: InstanceAiWorkflowFileSource;
	/** The workflow uses the combined binary mode, so stored binaries can be in the item JSON. */
	combinedBinaryMode: boolean;
}

/**
 * The file context of the items of a saved execution. `grantedBinaryIds` are the
 * binaries that this caller granted to the run. Never pass the grant that is
 * saved on the execution: it was given to the user who started the run, and
 * any user who can read the run would get it.
 */
export function executionFilesContext(
	execution: IExecutionResponse,
	grantedBinaryIds?: string[],
): ItemFilesContext {
	return {
		source: {
			workflowId: execution.workflowId,
			...(grantedBinaryIds?.length ? { grantedBinaryIds } : {}),
		},
		combinedBinaryMode: execution.workflowData?.settings?.binaryMode === BINARY_MODE_COMBINED,
	};
}

/**
 * Each binary of the items one time, with its key. Nodes pass the same stored
 * binary on, so several items can carry one binary.
 */
function* uniqueBinaries(
	items: Iterable<ItemWithFiles>,
	combinedBinaryMode: boolean,
): Generator<[key: string, binary: IBinaryData]> {
	const seen = new Set<IBinaryData | string>();
	for (const item of items) {
		for (const [key, binary] of itemBinaries(item, combinedBinaryMode)) {
			const identity = binary.id ?? binary;
			if (seen.has(identity)) continue;
			seen.add(identity);
			yield [key, binary];
		}
	}
}

/** The number of files of the items, each binary one time, as `storeItemFiles` stores them. */
export function countItemFiles(
	items: Iterable<ItemWithFiles>,
	combinedBinaryMode: boolean,
): number {
	let count = 0;
	for (const _ of uniqueBinaries(items, combinedBinaryMode)) count++;
	return count;
}

export interface StoreItemFilesOptions extends ItemFilesContext {
	/**
	 * The binary ids of the inputs of the run. A binary with one of them is looked
	 * up even when the cap is full, because it can give its conversation file
	 * instead of a new file.
	 */
	inputBinaryIds?: readonly string[];
	/**
	 * List a conversation file that the run passed on unchanged, marked
	 * `passedOn`. By default `files` lists only new files, as with project agents.
	 */
	listPassedOn?: boolean;
	/** Called with each binary that has a conversation file, including a file passed on. */
	onStored?: (binary: IBinaryData, fileId: string) => void;
}

/**
 * Store the files of some execution items as conversation files, one time for
 * each binary and at most `MAX_RUN_OUTPUT_FILES` new files. A conversation file
 * that the run passed on is not a new file, so it does not count against the
 * cap. `limitReason` is the reason of a file over that cap.
 */
export async function storeItemFiles(
	items: Iterable<ItemWithFiles>,
	storeFile: InstanceAiStoreWorkflowFile,
	limitReason: string,
	options: StoreItemFilesOptions,
): Promise<{ files?: InstanceAiStoredWorkflowFile[]; skippedFiles?: InstanceAiSkippedFiles }> {
	const inputBinaryIds = new Set(options.inputBinaryIds);
	const files: InstanceAiStoredWorkflowFile[] = [];
	let newFiles = 0;
	const skippedFiles: InstanceAiSkippedFile[] = [];
	let skippedTotal = 0;
	const skip = (file: InstanceAiSkippedFile) => {
		skippedTotal++;
		if (skippedFiles.length < MAX_RUN_SKIPPED_FILES) skippedFiles.push(file);
	};
	for (const [key, binary] of uniqueBinaries(items, options.combinedBinaryMode)) {
		const atCap = newFiles >= MAX_RUN_OUTPUT_FILES;
		if (atCap && !(binary.id && inputBinaryIds.has(binary.id))) {
			skip({ fileName: binary.fileName ?? key, reason: limitReason });
			continue;
		}
		// At the cap, a renamed input file must not become a new file that no result names.
		const stored = atCap
			? await storeFile(binary, options.source, { passedOnOnly: true })
			: await storeFile(binary, options.source);
		if (stored && 'reason' in stored) {
			skip(stored);
			continue;
		}
		if (atCap && !stored?.passedOn) {
			skip({ fileName: binary.fileName ?? key, reason: limitReason });
			continue;
		}
		if (!stored) {
			skip({ fileName: binary.fileName ?? key, reason: 'the file could not be stored' });
			continue;
		}
		options.onStored?.(binary, stored.fileId);
		if (!stored.passedOn) {
			newFiles++;
			files.push(stored);
		} else if (options.listPassedOn) {
			files.push(stored);
		}
	}
	return {
		...(files.length > 0 ? { files } : {}),
		...(skippedTotal > 0 ? { skippedFiles: { total: skippedTotal, files: skippedFiles } } : {}),
	};
}

/**
 * Store each file that the last executed node of a finished run returned as a
 * conversation file, one time for each binary, as the workflow tools of
 * project agents do. A redacted execution stores nothing, because its data is
 * hidden from the user.
 */
export async function storeRunOutputFiles(
	execution: IExecutionResponse,
	storeOutputFile: InstanceAiStoreWorkflowFile,
	options: {
		nodeTypes: INodeTypes;
		grantedBinaryIds?: string[];
	} & Pick<StoreItemFilesOptions, 'inputBinaryIds'>,
): Promise<Pick<ExecutionResult, 'files' | 'skippedFiles'>> {
	// A run that waits or failed did not return its result.
	if (execution.status !== 'success' || getExecutionRedaction(execution)) return {};
	return await storeItemFiles(
		lastNodeOutputItems(execution, options.nodeTypes),
		storeOutputFile,
		`one run returns at most ${MAX_RUN_OUTPUT_FILES} files`,
		{
			...executionFilesContext(execution, options.grantedBinaryIds),
			inputBinaryIds: options.inputBinaryIds,
		},
	);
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
function itemBinaries(item: ItemWithFiles, combined: boolean): [string, IBinaryData][] {
	const binaries = Object.entries(item.binary ?? {});
	if (!combined || !item.json) return binaries;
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

/** The stored binary ids of the items, for `StoreItemFilesOptions.inputBinaryIds`. */
export function binaryIdsOf(items: Iterable<{ binary?: IBinaryKeyData }>): string[] {
	const ids: string[] = [];
	// Input items carry their files in `binary`, whatever the binary mode.
	for (const [, binary] of uniqueBinaries(items, false)) if (binary.id) ids.push(binary.id);
	return ids;
}
