import { isRecord } from '@n8n/utils/is-record';

import type {
	AgentPendingApproval,
	AgentTurnExecution,
	AgentTurnSnapshot,
	AgentTurnTimelineEvent,
} from '../ports/agent-tool.port';

export const TASKS_EXTENSION_ID = 'io.modelcontextprotocol/tasks';

export const LIVENESS_GRACE_MS = 90_000;
export const RESUME_GRACE_MS = 60_000;
export const START_GRACE_MS = 60_000;

const TASK_ID_SEPARATOR = '~';
const ERROR_TEXT_MAX_LENGTH = 500;

export type TaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

export type TaskToolResult = {
	content: Array<{ type: 'text'; text: string }>;
	isError?: boolean;
};

export type ElicitationRequest = {
	method: 'elicitation/create';
	params: {
		mode: 'form';
		message: string;
		requestedSchema: {
			type: 'object';
			properties: Record<
				string,
				{ type: 'boolean' | 'string'; title: string; description?: string }
			>;
			required: string[];
		};
	};
};

export type TaskState = {
	status: TaskStatus;
	statusMessage?: string;
	inputRequests?: Record<string, ElicitationRequest>;
	result?: TaskToolResult;
};

export interface TaskContext {
	sessionId: string;
	url: string;
	answeredToolCallIds: ReadonlySet<string>;
	answeredAt?: number;
	sessionNote?: string;
	queuedMessages: number;
	failure?: { at: number; message: string };
	startedAt: number;
	now: number;
}

type ToolCallEvent = Extract<AgentTurnTimelineEvent, { type: 'tool-call' }>;

export function toTaskId(sessionId: string, startedAt: number): string {
	return `${sessionId}${TASK_ID_SEPARATOR}${startedAt.toString(36)}`;
}

export function parseTaskId(taskId: string): { sessionId: string; startedAt: number } | null {
	const separator = taskId.lastIndexOf(TASK_ID_SEPARATOR);
	if (separator <= 0) return null;
	const startedAt = Number.parseInt(taskId.slice(separator + 1), 36);
	if (!Number.isSafeInteger(startedAt) || startedAt <= 0) return null;
	return { sessionId: taskId.slice(0, separator), startedAt };
}

export function declaresTasksExtension(envelope: unknown): boolean {
	if (!isRecord(envelope)) return false;
	const capabilities = envelope['io.modelcontextprotocol/clientCapabilities'];
	if (!isRecord(capabilities) || !isRecord(capabilities.extensions)) return false;
	return TASKS_EXTENSION_ID in capabilities.extensions;
}

export function humanizeToolName(name: string): string {
	const words = name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/[_\-.]+/g, ' ')
		.trim()
		.toLowerCase();
	return words.length > 0 ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

function toolLabel(call: { name: string; displayName: string | null }): string {
	return call.displayName?.trim() || humanizeToolName(call.name);
}

function toolCalls(executions: AgentTurnExecution[]): ToolCallEvent[] {
	const calls = new Map<string, ToolCallEvent>();
	for (const execution of executions) {
		for (const event of execution.timeline) {
			if (event.type !== 'tool-call') continue;
			calls.delete(event.toolCallId);
			calls.set(event.toolCallId, event);
		}
	}
	return [...calls.values()];
}

function replies(executions: AgentTurnExecution[]): string[] {
	const texts: string[] = [];
	for (const execution of executions) {
		let reply = '';
		for (const event of execution.timeline) {
			if (event.type === 'text') reply += event.content;
			else if (event.type === 'tool-call' || event.type === 'suspension') reply = '';
			else if (event.type === 'input') {
				if (reply.trim()) texts.push(reply.trim());
				reply = '';
			}
		}
		if (reply.trim()) texts.push(reply.trim());
	}
	return texts;
}

function runningMessage(executions: AgentTurnExecution[], current: AgentTurnExecution): string {
	const calls = toolCalls(executions);
	const open = calls.findLast((call) => call.endTime === 0);
	if (open) return `Step ${calls.indexOf(open) + 1}: ${toolLabel(open)}`;
	const last = current.timeline.at(-1);
	if (last?.type === 'text') return `Step ${calls.length + 1}: Writing the answer`;
	return `Step ${calls.length + 1}: Thinking`;
}

function approvalsGiven(executions: AgentTurnExecution[]) {
	const toolNames = new Map<string, string>();
	for (const call of toolCalls(executions)) toolNames.set(call.toolCallId, toolLabel(call));
	return executions.flatMap((execution) =>
		execution.timeline.flatMap((event) => {
			if (event.type === 'suspension' && !toolNames.has(event.toolCallId)) {
				toolNames.set(event.toolCallId, humanizeToolName(event.toolName));
			}
			if (event.type !== 'hitl-response') return [];
			const approved = isRecord(event.response) && event.response.approved === true;
			return [
				{
					tool: toolNames.get(event.toolCallId) ?? event.toolCallId,
					decision: approved ? 'approved' : 'declined',
				},
			];
		}),
	);
}

function activitySummary(executions: AgentTurnExecution[]) {
	const calls = toolCalls(executions);
	const counts = new Map<string, number>();
	for (const call of calls) counts.set(toolLabel(call), (counts.get(toolLabel(call)) ?? 0) + 1);
	const first = executions[0];
	const last = executions.at(-1);
	const end = last ? (last.stoppedAt ?? last.updatedAt) : 0;
	return {
		replies: replies(executions).length,
		toolCalls: calls.length,
		tools: [...counts].map(([tool, calls]) => ({ tool, calls })),
		failedToolCalls: calls.filter((call) => call.endTime !== 0 && !call.success).length,
		approvals: approvalsGiven(executions),
		durationSeconds: first ? Math.max(0, Math.round((end - first.createdAt) / 1000)) : 0,
	};
}

function stoppedMessage(execution: AgentTurnExecution): string {
	if (execution.status === 'interrupted') {
		return 'The run was interrupted before it finished, for example because n8n restarted. Send the message again to retry.';
	}
	switch (execution.finishReason) {
		case 'guardrail':
			return 'The agent stopped at a limit that its builder set, for example its budget.';
		case 'max-iterations':
			return 'The agent reached its step limit before it finished.';
		default:
			return 'The agent failed. A builder of the server can see the details in the session.';
	}
}

function resultOf(
	snapshot: AgentTurnSnapshot,
	executions: AgentTurnExecution[],
	context: TaskContext,
	outcome: { status: 'completed' | 'failed'; answer?: string; error?: string },
): TaskToolResult {
	const body = {
		status: outcome.status,
		agent: snapshot.agentName,
		sessionId: context.sessionId,
		...(snapshot.sessionTitle && { title: snapshot.sessionTitle }),
		...(context.sessionNote && { sessionNote: context.sessionNote }),
		...(outcome.answer !== undefined && { answer: outcome.answer }),
		...(outcome.error !== undefined && { error: outcome.error }),
		activity: activitySummary(executions),
		url: context.url,
		next: 'Send a follow-up with send_message and this sessionId. Read the full transcript with get_session.',
	};
	return {
		content: [{ type: 'text', text: JSON.stringify(body) }],
		...(outcome.status === 'failed' && { isError: true }),
	};
}

function failureResult(
	snapshot: AgentTurnSnapshot | null,
	executions: AgentTurnExecution[],
	context: TaskContext,
	error: string,
): TaskState {
	const truncated = error.slice(0, ERROR_TEXT_MAX_LENGTH);
	if (!snapshot) {
		return {
			status: 'completed',
			result: {
				isError: true,
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							status: 'failed',
							sessionId: context.sessionId,
							error: truncated,
							url: context.url,
						}),
					},
				],
			},
		};
	}
	return {
		status: 'completed',
		result: resultOf(snapshot, executions, context, { status: 'failed', error: truncated }),
	};
}

const APPROVAL_VALUE_MAX_LENGTH = 1_500;

function shortenValue(text: string): string {
	return text.length > APPROVAL_VALUE_MAX_LENGTH
		? `${text.slice(0, APPROVAL_VALUE_MAX_LENGTH - 3)}...`
		: text;
}

function approvalInputLines(args: unknown): string[] {
	if (args === undefined || args === null) return [];
	const source = isRecord(args) && isRecord(args.input) ? args.input : args;
	if (!isRecord(source)) {
		return [shortenValue(typeof source === 'string' ? source : JSON.stringify(source))];
	}
	return Object.entries(source).flatMap(([key, value]) => {
		if (key.startsWith('__') || value === undefined || value === null || value === '') return [];
		const text = shortenValue(typeof value === 'string' ? value : JSON.stringify(value));
		const label = humanizeToolName(key);
		return text.includes('\n') ? [`${label}:`, text] : [`${label}: ${text}`];
	});
}

export function approvalRequest(
	snapshot: AgentTurnSnapshot,
	approval: AgentPendingApproval,
): ElicitationRequest {
	const session = snapshot.sessionTitle ? ` (session "${snapshot.sessionTitle}")` : '';
	const tool = approval.displayName?.trim() || humanizeToolName(approval.toolName);
	const description = approval.description?.trim();
	const input = approvalInputLines(approval.args);
	return {
		method: 'elicitation/create',
		params: {
			mode: 'form',
			message: [
				`${snapshot.agentName}${session} wants to run "${tool}".`,
				...(description ? ['', description] : []),
				...(input.length > 0 ? ['', ...input] : []),
				'',
				'Accept to approve, or Decline.',
			].join('\n'),
			requestedSchema: {
				type: 'object',
				properties: {
					note: {
						type: 'string',
						title: 'Note to the specialist (optional)',
						description: 'The specialist reads it, for example to explain a decline.',
					},
				},
				required: [],
			},
		},
	};
}

export function toTaskState(snapshot: AgentTurnSnapshot | null, context: TaskContext): TaskState {
	const executions = (snapshot?.executions ?? []).filter(
		(execution) => execution.createdAt >= context.startedAt - 1_000,
	);
	const latest = executions.at(-1);

	const failureCounts =
		context.failure &&
		(!latest ||
			(latest.hitlStatus === 'suspended' &&
				latest.status !== 'running' &&
				context.failure.at >= latest.updatedAt));
	if (context.failure && failureCounts) {
		return failureResult(snapshot, executions, context, context.failure.message);
	}

	if (!snapshot || !latest) {
		if (context.now - context.startedAt > START_GRACE_MS) {
			return failureResult(snapshot, executions, context, 'The agent run did not start.');
		}
		return { status: 'working', statusMessage: 'Starting the agent' };
	}

	if (snapshot.pendingApprovals.length > 0) {
		const open = snapshot.pendingApprovals.filter(
			(approval) => !context.answeredToolCallIds.has(approval.toolCallId),
		);
		if (open.length === 0 && context.now - (context.answeredAt ?? 0) > RESUME_GRACE_MS) {
			return failureResult(
				snapshot,
				executions,
				context,
				'Your answer to the approval did not reach the agent. Answer it in the session in n8n, or stop the session and send the message again.',
			);
		}
		if (open.length === 0)
			return { status: 'working', statusMessage: 'Resuming after your answer' };
		return {
			status: 'input_required',
			statusMessage: `Waiting for your approval: ${open
				.map((approval) => approval.displayName?.trim() || humanizeToolName(approval.toolName))
				.join(', ')}`,
			inputRequests: Object.fromEntries(
				open.map((approval) => [approval.toolCallId, approvalRequest(snapshot, approval)]),
			),
		};
	}

	if (snapshot.waitsForOtherInput) {
		return failureResult(
			snapshot,
			executions,
			context,
			'The agent waits for an input that an AI client cannot give. Answer it in the session in n8n.',
		);
	}

	switch (latest.status) {
		case 'running':
			if (context.now - latest.updatedAt > LIVENESS_GRACE_MS) {
				return failureResult(
					snapshot,
					executions,
					context,
					'The run stopped responding, for example because n8n restarted. Send the message again to retry.',
				);
			}
			return { status: 'working', statusMessage: runningMessage(executions, latest) };
		case 'awaiting':
		case 'success': {
			if (latest.hitlStatus === 'suspended' || latest.status === 'awaiting') {
				const suspensions = latest.timeline.filter((event) => event.type === 'suspension');
				const answered = suspensions.some((event) =>
					context.answeredToolCallIds.has(event.toolCallId),
				);
				if (answered && context.now - (context.answeredAt ?? 0) <= RESUME_GRACE_MS) {
					return { status: 'working', statusMessage: 'Resuming after your answer' };
				}
				return failureResult(
					snapshot,
					executions,
					context,
					'The approval that the agent waited for was cancelled or expired.',
				);
			}
			if (context.queuedMessages > 0) {
				return { status: 'working', statusMessage: 'Reading your new message' };
			}
			return {
				status: 'completed',
				result: resultOf(snapshot, executions, context, {
					status: 'completed',
					answer: replies(executions).join('\n\n'),
				}),
			};
		}
		case 'cancelled':
			return { status: 'cancelled', statusMessage: 'The session was stopped.' };
		default:
			return {
				status: 'completed',
				result: resultOf(snapshot, executions, context, {
					status: 'failed',
					error: stoppedMessage(latest),
				}),
			};
	}
}
