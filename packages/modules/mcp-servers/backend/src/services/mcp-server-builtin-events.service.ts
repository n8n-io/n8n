import type { McpServerEventPayload } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { WorkflowProjectService } from '@n8n/backend-services';
import { OnLifecycleEvent, type WorkflowExecuteAfterContext } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { jsonSizeExceeds } from '@n8n/utils/json/json-size-exceeds';
import { deepCopy } from 'n8n-workflow';

import { McpServerEventTypeRepository } from '../database/repositories/mcp-server-event-type.repository';
import { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
import { CustomMcpServersGate } from './custom-mcp-servers-gate';
import { McpServerEventSender } from './mcp-server-event-sender.service';

const ERROR_MESSAGE_MAX_LENGTH = 500;
/** The largest run output that the event carries. A larger output stays in the execution. */
const OUTPUT_MAX_BYTES = 16_384;
const OUTPUT_TOO_LARGE_NOTE =
	'The output is too large for an event. Read it in the execution, or run the tool again.';

/** The modes of a run that a person started by hand to build or test. They are not production. */
const NON_PRODUCTION_MODES = new Set(['manual', 'evaluation', 'chat']);

/** The mode of a run that a tool call of a custom MCP server started. */
const TOOL_RUN_MODE = 'integrated';

/**
 * Sends the built-in events from the end of each execution. It runs in the main process, which
 * gets the end of every execution, also in queue mode.
 */
@Service()
export class McpServerBuiltinEvents {
	constructor(
		private readonly gate: CustomMcpServersGate,
		private readonly eventTypes: McpServerEventTypeRepository,
		private readonly toolCalls: McpServerToolCallRepository,
		private readonly sender: McpServerEventSender,
		private readonly workflowProjects: WorkflowProjectService,
		private readonly logger: Logger,
	) {}

	@OnLifecycleEvent('workflowExecuteAfter')
	async handleWorkflowExecuteAfter(ctx: WorkflowExecuteAfterContext) {
		const status = ctx.runData.status;
		// A run that waits is not at its end. The hook runs again when the run goes on and ends.
		if (status === 'waiting' || status === 'running' || status === 'new') return;
		try {
			if (!(await this.gate.isEnabled())) return;
			if (ctx.mode === TOOL_RUN_MODE) await this.sendToolRunFinished(ctx);
			const failed = status === 'error' || status === 'crashed';
			if (failed && !NON_PRODUCTION_MODES.has(ctx.mode)) await this.sendWorkflowFailed(ctx);
		} catch (error) {
			// An event only informs clients. A failure here must not fail the execution.
			this.logger.warn('Could not send a built-in MCP event', {
				error: ensureError(error).message,
				executionId: ctx.executionId,
			});
		}
	}

	private async sendWorkflowFailed(ctx: WorkflowExecuteAfterContext) {
		const project = await this.workflowProjects.getWorkflowProjectCached(ctx.workflow.id);
		const types = await this.eventTypes.listBuiltinInProject(project.id, 'workflow_failed');
		if (types.length === 0) return;
		const { resultData } = ctx.runData.data;
		const data: McpServerEventPayload = {
			workflowId: ctx.workflow.id,
			workflowName: ctx.workflow.name,
			executionId: ctx.executionId,
			failedNode: resultData.lastNodeExecuted ?? null,
			errorMessage: (resultData.error?.message ?? 'The execution failed.').slice(
				0,
				ERROR_MESSAGE_MAX_LENGTH,
			),
			mode: ctx.mode,
		};
		for (const eventType of types) {
			await this.sender.send(eventType, {
				data,
				eventId: `execution-${ctx.executionId}-failed`,
				source: 'builtin',
				workflowId: ctx.workflow.id,
				executionId: ctx.executionId,
			});
		}
	}

	/**
	 * A tool call that answered before its run ended has the status `unfinished` in the log.
	 * When that run ends, the person who made the call gets the result as an event.
	 */
	private async sendToolRunFinished(ctx: WorkflowExecuteAfterContext) {
		const calls = await this.toolCalls.listUnfinishedByExecution(ctx.executionId);
		if (calls.length === 0) return;
		const types = await this.eventTypes.listBuiltinByServers(
			[...new Set(calls.map((call) => call.serverId))],
			'tool_run_finished',
		);
		const { resultData } = ctx.runData.data;
		const succeeded = ctx.runData.status === 'success';
		for (const call of calls) {
			const eventType = types.find((type) => type.serverId === call.serverId);
			// Without a user, nobody can get the event, so it must not go to every subscriber.
			if (!eventType || !call.userId) continue;
			const data: McpServerEventPayload = {
				executionId: ctx.executionId,
				toolName: call.toolName,
				status: succeeded ? 'success' : 'error',
				...(succeeded
					? { output: this.outputOf(ctx) }
					: {
							errorMessage:
								'The workflow of this tool failed. A builder of the server can see the details in its executions.',
							failedNode: resultData.lastNodeExecuted ?? null,
						}),
			};
			await this.sender.send(eventType, {
				data,
				eventId: `execution-${ctx.executionId}-finished`,
				recipientUserIds: [call.userId],
				source: 'builtin',
				workflowId: ctx.workflow.id,
				executionId: ctx.executionId,
			});
		}
	}

	/** The items of the last node of the run, as a tool call returns them. */
	private outputOf(ctx: WorkflowExecuteAfterContext): McpServerEventPayload[string] {
		const { resultData } = ctx.runData.data;
		const lastNode = resultData.lastNodeExecuted;
		const lastRun = lastNode ? resultData.runData[lastNode]?.at(-1) : undefined;
		const items = lastRun?.data?.main?.[0] ?? [];
		const output = items.map((item) => item.json);
		if (jsonSizeExceeds(output, OUTPUT_MAX_BYTES)) return OUTPUT_TOO_LARGE_NOTE;
		// The items of a run are JSON data.
		return deepCopy(output) as McpServerEventPayload[string];
	}
}
