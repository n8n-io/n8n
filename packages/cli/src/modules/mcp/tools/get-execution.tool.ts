import { type User } from '@n8n/db';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { mapRecord } from '@n8n/utils/object/map-record';
import type { IPinData, IRunData, IRunExecutionData } from 'n8n-workflow';
import { jsonStringify, replaceCircularReferences } from 'n8n-workflow';
import z from 'zod';

import { rememberToolError } from '../mcp-tool-error-reason';
import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import { WorkflowAccessError } from '../mcp.errors';
import type { ToolDefinition, UserCalledMCPToolEventPayload } from '../mcp.types';
import { findFailedNode } from './execution-failure.utils';
import { getMcpWorkflow } from './workflow-validation.utils';

import type { ExecutionRedactionServiceProxy, TelemetryProxy } from '@n8n/backend-services';
import type { ExecutionService } from '@/executions/execution.service';
import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

const inputSchema = z.object({
	workflowId: z.string().describe('The ID of the workflow the execution belongs to'),
	executionId: z.string().describe('The ID of the execution to retrieve'),
	includeData: z
		.boolean()
		.optional()
		.describe(
			'Whether to include the full execution result data. Defaults to false (metadata only, and `failedNode` for a failed execution). Set to true to include node inputs/outputs. Use `false` to quickly check execution status',
		),
	nodeNames: z
		.array(z.string())
		.optional()
		.describe(
			'When includeData is true, return data only for these node names. If omitted, data for all nodes is included.',
		),
	truncateData: z
		.number()
		.int()
		.positive()
		.optional()
		.describe(
			'When includeData is true, limit the number of data items returned per node output to this value. If omitted, all items are returned.',
		),
});

const outputSchema = {
	execution: z
		.object({
			id: z.string(),
			workflowId: z.string(),
			mode: z.string(),
			status: z.string(),
			startedAt: z.string().nullable(),
			stoppedAt: z.string().nullable(),
			retryOf: z.string().nullable().optional(),
			retrySuccessId: z.string().nullable().optional(),
			waitTill: z.string().nullable().optional(),
		})
		.loose()
		.nullable()
		.describe('Execution metadata, or null if an error occurred'),
	data: z
		.unknown()
		.optional()
		.describe('Execution result data (only present when includeData is true)'),
	failedNode: z
		.object({
			name: z
				.string()
				.optional()
				.describe('Name of the node. Not set when the error does not belong to a node'),
			type: z.string().optional().describe('Type of the node'),
			error: z
				.string()
				.describe(
					'Error of the node. Holds only the error type and the HTTP status code when n8n hides the execution data',
				),
		})
		.optional()
		.describe(
			'The node that stopped the execution, and its error. Present when the execution status is `error` or `crashed` and the execution holds an error, also when includeData is false',
		),
	dataTooLargeToDisplay: z
		.boolean()
		.optional()
		.describe(
			'True when the execution data is larger than the display size limit of the instance. The data is then not loaded: `data` is null and `failedNode` is not set',
		),
	error: z.string().optional().describe('Error message if the request failed'),
} satisfies z.ZodRawShape;

export const createGetExecutionTool = (
	user: User,
	executionService: ExecutionService,
	workflowFinderService: WorkflowFinderService,
	telemetry: TelemetryProxy,
	executionRedactionServiceProxy: ExecutionRedactionServiceProxy,
	/** `EXECUTIONS_DATA_MAX_DISPLAY_SIZE`: larger execution data is not loaded. `0` disables the limit. */
	maxDataSizeBytes: number,
): ToolDefinition<typeof inputSchema.shape> => ({
	name: 'get_workflow_execution',
	config: {
		description:
			'Get workflow execution details by execution ID and workflow ID. By default returns metadata only. Set includeData to true to include node execution data, optionally filtered by nodeNames and truncated by truncateData. To examine a failed execution (status `error` or `crashed`), read failedNode first: it holds the name, the type and the error of the node that stopped the execution, also without includeData. Then check the parameters and the credential of that node. If you need the items, set includeData to true and set nodeNames to that node and the node before it.',
		inputSchema: inputSchema.shape,
		outputSchema,
		annotations: {
			title: 'Get Workflow Execution',
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	handler: async ({
		workflowId,
		executionId,
		includeData,
		nodeNames,
		truncateData,
	}: z.infer<typeof inputSchema>) => {
		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: 'get_workflow_execution',
			parameters: { workflowId, executionId, includeData, nodeNames, truncateData },
		};

		try {
			await getMcpWorkflow(
				workflowId,
				user,
				['workflow:read', 'execution:read'],
				workflowFinderService,
			);

			// This tool defaults to metadata only, both stores to the opposite.
			const withData = includeData === true;

			// The id shape decides the store, so an engine v2 id resolves too.
			const findExecution = async (loadData: boolean) =>
				await executionService.findOneAcrossEngines(executionId, [workflowId], {
					includeData: loadData,
					includeAnnotation: false,
					...(loadData && { maxDataSizeBytes }),
				});

			const execution = await findExecution(withData);
			if (!execution) {
				throw new WorkflowAccessError(
					`Execution '${executionId}' not found for workflow '${workflowId}'`,
					'execution_not_found',
				);
			}

			// The status is known only after the first read. `failedNode` needs the
			// data, so only a failed execution gets a second read.
			const hasFailed = execution.status === 'error' || execution.status === 'crashed';
			let executionWithData: Awaited<ReturnType<typeof findExecution>>;
			if (withData) {
				executionWithData = execution;
			} else if (hasFailed) {
				try {
					executionWithData = await findExecution(true);
				} catch {
					// Keep the metadata response when the execution data cannot be loaded.
				}
			}

			// The loader skips data above `maxDataSizeBytes` and returns empty run data.
			const dataTooLargeToDisplay =
				executionWithData !== undefined &&
				'dataTooLargeToDisplay' in executionWithData &&
				executionWithData.dataTooLargeToDisplay === true;
			const loadedExecution =
				executionWithData && 'data' in executionWithData && !dataTooLargeToDisplay
					? executionWithData
					: undefined;
			// Redacts in place, modifying execution internally. This must run before
			// the tool reads the data or an error.
			if (loadedExecution) {
				await executionRedactionServiceProxy.processExecution(loadedExecution, { user });
			}

			// `undefined` omits `data` from the output; `null` reports it as empty.
			const executionData: IRunExecutionData | null | undefined = withData
				? (loadedExecution?.data ?? null)
				: undefined;

			const failedNode =
				hasFailed && loadedExecution?.data
					? findFailedNode(loadedExecution.data.resultData, loadedExecution.workflowData.nodes)
					: undefined;

			const executionMeta = {
				id: execution.id,
				workflowId: execution.workflowId,
				mode: execution.mode,
				status: execution.status,
				startedAt: execution.startedAt?.toISOString() ?? null,
				stoppedAt: execution.stoppedAt?.toISOString() ?? null,
				retryOf: execution.retryOf ?? null,
				retrySuccessId: execution.retrySuccessId ?? null,
				waitTill: execution.waitTill?.toISOString() ?? null,
			};

			const data = executionData
				? toExecutionResultData(executionData, nodeNames, truncateData)
				: executionData;

			const output = {
				execution: executionMeta,
				...(data !== undefined && { data }),
				...(failedNode && { failedNode }),
				...(dataTooLargeToDisplay && { dataTooLargeToDisplay }),
			};

			telemetryPayload.results = {
				success: true,
				data: {
					executionId,
					status: execution.status,
				},
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			// `structuredContent` is JSON-serialized by the MCP SDK transport, so
			// cycles in `output` (node output items can contain them) hang the
			// call unless replaced here.
			const safeOutput = replaceCircularReferences(output);

			return {
				content: [{ type: 'text', text: JSON.stringify(safeOutput) }],
				structuredContent: safeOutput,
			};
		} catch (er) {
			const error = ensureError(er);
			const isAccessError = error instanceof WorkflowAccessError;

			const errorInfo: Record<string, unknown> = {
				message: error.message || 'Unknown error',
				name: error.constructor.name,
			};

			if ('extra' in error && error.extra) {
				errorInfo.extra = error.extra;
			}
			if (error.cause) {
				errorInfo.cause =
					error.cause instanceof Error ? error.cause.message : jsonStringify(error.cause);
			}

			const output = {
				execution: null,
				error: error.message ?? `${error.constructor.name}: (no message)`,
			};

			telemetryPayload.results = {
				success: false,
				error: errorInfo,
				error_reason: isAccessError ? error.reason : undefined,
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);

			const safeOutput = replaceCircularReferences(output);

			return rememberToolError(
				{
					content: [{ type: 'text', text: JSON.stringify(safeOutput) }],
					structuredContent: safeOutput,
				},
				error,
			);
		}
	},
});

type ExecutionResultData = Pick<IRunExecutionData, 'redactionInfo'> & {
	resultData: Pick<
		IRunExecutionData['resultData'],
		| 'runData'
		| 'pinData'
		| 'error'
		| 'redactedError'
		| 'lastNodeExecuted'
		| 'failedBeforeStart'
		| 'metadata'
	>;
};

/**
 * Builds the `data` of the response from an allow-list of result fields. The
 * other fields of an execution are engine state, which can hold items of other
 * nodes. A new field of `IRunExecutionData` stays out of the response until it
 * is added here.
 */
function toExecutionResultData(
	{ resultData, redactionInfo }: IRunExecutionData,
	nodeNames?: string[],
	truncateData?: number,
): ExecutionResultData {
	const runData = pickNodes(resultData.runData ?? {}, nodeNames);
	const pinData = resultData.pinData && pickNodes(resultData.pinData, nodeNames);

	return {
		resultData: {
			runData: truncateData ? truncateRunData(runData, truncateData) : runData,
			pinData: pinData && truncateData ? truncatePinData(pinData, truncateData) : pinData,
			error: resultData.error,
			redactedError: resultData.redactedError,
			lastNodeExecuted: resultData.lastNodeExecuted,
			failedBeforeStart: resultData.failedBeforeStart,
			// Nodes write this custom data without a node name, so `nodeNames` cannot filter it.
			metadata: nodeNames === undefined ? resultData.metadata : undefined,
		},
		redactionInfo,
	};
}

/** Keeps the entries of the requested nodes, or all entries when `nodeNames` is not set. */
function pickNodes<T>(byNodeName: Record<string, T>, nodeNames?: string[]): Record<string, T> {
	if (nodeNames === undefined) return byNodeName;
	return Object.fromEntries(
		nodeNames
			.filter((name) => Object.hasOwn(byNodeName, name))
			.map((name) => [name, byNodeName[name]]),
	);
}

function truncateRunData(runData: IRunData, truncateData: number): IRunData {
	return mapRecord(runData, (runs) =>
		runs.map((taskData) =>
			taskData.data
				? {
						...taskData,
						data: mapRecord(taskData.data, (outputs) =>
							outputs.map((items) => (items ? items.slice(0, truncateData) : items)),
						),
					}
				: taskData,
		),
	);
}

function truncatePinData(pinData: IPinData, truncateData: number): IPinData {
	return mapRecord(pinData, (items) => items.slice(0, truncateData));
}
