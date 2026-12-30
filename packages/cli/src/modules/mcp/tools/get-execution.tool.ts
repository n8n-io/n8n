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
			'Whether to include the full execution result data. Defaults to false (metadata only). Set to true to include node inputs/outputs. Use `false` to quickly check execution status',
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
	dataTooLargeToDisplay: z
		.boolean()
		.optional()
		.describe(
			'True when the execution data is larger than the display size limit of the instance. The data is then not loaded and `data` is null',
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
			'Get workflow execution details by execution ID and workflow ID. By default returns metadata only. Set includeData to true to include node execution data, optionally filtered by nodeNames and truncated by truncateData.',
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
			const execution = await executionService.findOneAcrossEngines(executionId, [workflowId], {
				includeData: withData,
				includeAnnotation: false,
				...(withData && { maxDataSizeBytes }),
			});

			if (!execution) {
				throw new WorkflowAccessError(
					`Execution '${executionId}' not found for workflow '${workflowId}'`,
					'execution_not_found',
				);
			}

			// `undefined` omits `data` from the output; `null` reports it as empty.
			let executionData: IRunExecutionData | null | undefined;
			// The loader skips data above `maxDataSizeBytes` and returns empty run data.
			const dataTooLargeToDisplay =
				'dataTooLargeToDisplay' in execution && execution.dataTooLargeToDisplay === true;
			if (withData) {
				if ('data' in execution && !dataTooLargeToDisplay) {
					// Redacts in place, modifying execution internally
					await executionRedactionServiceProxy.processExecution(execution, { user });
					executionData = execution.data;
				} else {
					executionData = null;
				}
			}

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

			const output =
				data !== undefined
					? {
							execution: executionMeta,
							data,
							...(dataTooLargeToDisplay && { dataTooLargeToDisplay }),
						}
					: { execution: executionMeta };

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
