import { analyzeCode, type CodeAnalysis } from '@n8n/code-analyzer-js';
import type { CodeTaskRequest } from '@n8n/backend-services';
import {
	CODE_TASK_CONTRACT_VERSION,
	parseCodeTaskInput,
	type CodeTaskChunk,
	type CodeTaskInput,
} from '@n8n/code-task-contract';
import { UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import {
	createRunExecutionData,
	type IRunExecutionData,
	type ITaskDataConnections,
} from 'n8n-workflow';

import type { TaskMetrics } from './task-metrics';

/** The default max input size of the code daemon. */
export const MAX_TASK_INPUT_BYTES = 64 * 1024 * 1024;

/** Drops the execution stack and the waiting data, which the code cannot read, to keep `task.json` small. */
function toTaskRunExecutionData(runExecutionData: IRunExecutionData): IRunExecutionData {
	const { executionData } = runExecutionData;

	return createRunExecutionData({
		startData: runExecutionData.startData,
		resultData: runExecutionData.resultData,
		executionData: executionData
			? {
					contextData: executionData.contextData,
					metadata: executionData.metadata,
					nodeExecutionStack: [],
					waitingExecution: {},
					waitingExecutionSource: null,
				}
			: undefined,
		resumeToken: runExecutionData.resumeToken,
	});
}

function toChunkInputData(
	inputData: ITaskDataConnections,
	{ startIndex, count }: CodeTaskChunk,
): ITaskDataConnections {
	const items = inputData.main?.[0];
	if (!items) return inputData;

	return { ...inputData, main: [items.slice(startIndex, startIndex + count)] };
}

function toTaskData(request: CodeTaskRequest): unknown {
	const { workflow } = request;

	return {
		workflow: {
			id: workflow.id,
			name: workflow.name,
			active: workflow.active,
			nodes: Object.values(workflow.nodes),
			connections: workflow.connectionsBySourceNode,
			settings: workflow.settings,
			staticData: workflow.staticData,
			pinData: workflow.pinData,
		},
		inputData: request.inputData,
		connectionInputSource: request.executeData?.source ?? null,
		node: request.node,
		runExecutionData: toTaskRunExecutionData(request.runExecutionData),
		runIndex: request.runIndex,
		itemIndex: request.itemIndex,
		activeNodeName: request.activeNodeName,
		siblingParameters: request.siblingParameters,
		mode: request.mode,
		envProviderState: request.envProviderState,
		// -1 selects the last run of a node in `$('Node')`
		defaultReturnRunIndex: -1,
		selfData: {},
		contextNodeName: request.activeNodeName,
		additionalData: request.additionalData,
	};
}

function selectTaskData(input: CodeTaskInput, analysis: CodeAnalysis) {
	const { data, nodeMode } = input;
	if (analysis.fallbackReason) return { data, fallbackReason: analysis.fallbackReason };

	const names = new Set(analysis.neededNodeNames);
	if (analysis.needs$prevNode) {
		const previous = data.connectionInputSource?.main?.[0]?.previousNode;
		if (!previous) return { data, fallbackReason: 'missing_source' as const };
		names.add(previous);
	}
	function selectNodes<T>(entries: Record<string, T>) {
		return Object.fromEntries(Object.entries(entries).filter(([name]) => names.has(name)));
	}

	const { workflow, runExecutionData, envProviderState } = data;
	const { resultData } = runExecutionData;
	// The runtime uses the input length to count iterations for unchunked per-item tasks.
	const keepInput = analysis.needs$input || nodeMode === 'runOnceForEachItem';
	const selected: CodeTaskInput['data'] = {
		...data,
		inputData: keepInput ? data.inputData : {},
		workflow: { ...workflow, pinData: workflow.pinData && selectNodes(workflow.pinData) },
		runExecutionData: {
			...runExecutionData,
			resultData: {
				...resultData,
				runData: selectNodes(resultData.runData),
				pinData: resultData.pinData && selectNodes(resultData.pinData),
			},
		},
		envProviderState: analysis.needs$env ? envProviderState : { ...envProviderState, env: {} },
	};
	return { data: selected, fallbackReason: 'none' as const };
}

/** Build task.json with only the data the JavaScript task needs. */
export function buildTaskInput(
	taskId: string,
	request: CodeTaskRequest,
	metrics?: TaskMetrics,
): Buffer {
	if (request.taskType !== 'javascript') {
		throw new UserError(`The code sandbox cannot run ${request.taskType} code yet`);
	}

	const settings = isRecord(request.settings) ? request.settings : {};
	if (settings.code === '') throw new UserError(`The node "${request.node.name}" has no code`);

	const parsed = parseCodeTaskInput({
		version: CODE_TASK_CONTRACT_VERSION,
		taskId,
		language: 'javascript',
		code: settings.code,
		nodeMode: settings.nodeMode,
		continueOnFail: settings.continueOnFail,
		chunk: settings.chunk,
		additionalProperties: settings.additionalProperties,
		data: toTaskData(request),
	});
	if (!parsed.ok) throw parsed.error;

	const { chunk, code } = parsed.result;
	const { data, fallbackReason } = selectTaskData(parsed.result, analyzeCode(code));
	const input: CodeTaskInput = chunk
		? { ...parsed.result, data: { ...data, inputData: toChunkInputData(data.inputData, chunk) } }
		: { ...parsed.result, data };

	const tooLarge = (bytes?: number) => {
		metrics?.recordInput({ fallbackReason, bytes, rejected: true });
		const size = bytes === undefined ? '' : ' (' + bytes.toLocaleString('en-US') + ' bytes)';
		return new UserError(
			`The input for node "${request.node.name}" exceeds the ${MAX_TASK_INPUT_BYTES / 1024 / 1024} MiB sandbox limit${size}. Reduce the input data or process fewer items at a time.`,
		);
	};

	let json: string;
	try {
		json = JSON.stringify(input);
	} catch (error) {
		// JSON.stringify cannot create a string above the engine limit.
		if (error instanceof RangeError && error.message === 'Invalid string length') throw tooLarge();
		throw error;
	}
	// Do not allocate a second copy of an oversized payload.
	const bytes = Buffer.byteLength(json);
	if (bytes > MAX_TASK_INPUT_BYTES) throw tooLarge(bytes);
	metrics?.recordInput({ fallbackReason, bytes, rejected: false });
	return Buffer.from(json);
}
