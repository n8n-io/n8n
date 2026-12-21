import type { AgentPersistedMessageContentPart, AgentPersistedMessageDto } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import type { AgentExecution } from '../entities/agent-execution.entity';
import type { TimelineEvent } from '../execution-recorder';
import { isFatalSessionOutcomeError } from './fatal-session-outcome';

type ExecutionTranscript = Pick<
	AgentExecution,
	| 'id'
	| 'userMessage'
	| 'author'
	| 'timeline'
	| 'attachments'
	| 'status'
	| 'error'
	| 'createdAt'
	| 'inputMessages'
	| 'stopReport'
> &
	Partial<Pick<AgentExecution, 'startedAt' | 'stoppedAt'>>;

type ToolCallTimelineEvent = Extract<TimelineEvent, { type: 'tool-call' }>;
type ToolCallContentPart = AgentPersistedMessageContentPart & {
	type: 'tool-call';
	toolCallId: string;
};

/** A model-call stop code. Budget codes (`budget.*`) do not match. */
const MODEL_GUARDRAIL_STOP_CODE = /^guardrail\.[a-zA-Z]+\.[A-Za-z0-9_-]+$/;

/** The model-guardrail stop code on this turn, when the timeline recorded one. */
function modelGuardrailStopCode(timeline: TimelineEvent[] | null | undefined): string | undefined {
	for (const event of timeline ?? []) {
		if (event.type !== 'guardrail') continue;
		if (MODEL_GUARDRAIL_STOP_CODE.test(event.code)) return event.code;
	}
	return undefined;
}

function textPart(text: string): AgentPersistedMessageContentPart | null {
	if (!text.trim()) return null;
	return { type: 'text', text };
}

function toolCallState(event: ToolCallTimelineEvent): 'resolved' | 'rejected' | undefined {
	if (typeof event.endTime !== 'number' || event.endTime <= 0) return undefined;
	return event.success ? 'resolved' : 'rejected';
}

function isToolCallWithId(part: AgentPersistedMessageContentPart): part is ToolCallContentPart {
	return part.type === 'tool-call' && typeof part.toolCallId === 'string' && part.toolCallId !== '';
}

function isTerminalToolCallPart(part: ToolCallContentPart): boolean {
	return (
		part.state === 'resolved' ||
		part.state === 'rejected' ||
		part.canceled === true ||
		part.output !== undefined ||
		part.error !== undefined
	);
}

function mergeTerminalToolCallPart(
	previous: ToolCallContentPart,
	terminal: ToolCallContentPart,
): ToolCallContentPart {
	return {
		...previous,
		...terminal,
		input: previous.input ?? terminal.input,
		suspendPayload: previous.suspendPayload ?? terminal.suspendPayload,
		startTime: previous.startTime ?? terminal.startTime,
		endTime: terminal.endTime ?? previous.endTime,
		canceled: terminal.canceled ?? previous.canceled,
		simulation: terminal.simulation ?? previous.simulation,
	};
}

function toolErrorMessage(output: unknown): string | undefined {
	if (typeof output === 'string' && output.trim()) return output;

	if (isRecord(output)) {
		const message = output.message;
		if (typeof message === 'string' && message.trim()) return message;

		const error = output.error;
		if (typeof error === 'string' && error.trim()) return error;
	}

	if (output === undefined || output === null) return undefined;

	try {
		return JSON.stringify(output);
	} catch {
		return String(output);
	}
}

function timelineToolCallToPart(event: ToolCallTimelineEvent): AgentPersistedMessageContentPart {
	const state = toolCallState(event);
	const base: AgentPersistedMessageContentPart = {
		type: 'tool-call',
		toolName: event.name,
		toolCallId: event.toolCallId,
		input: event.input,
		...(event.canceled ? { canceled: true } : {}),
		...(event.startTime > 0 ? { startTime: event.startTime } : {}),
		...(event.endTime > 0 ? { endTime: event.endTime } : {}),
		...(event.childTrace ? { childTrace: event.childTrace } : {}),
		...(event.simulation ? { simulation: event.simulation } : {}),
	};

	if (state === undefined) return base;
	if (state === 'resolved') {
		return {
			...base,
			state,
			output: event.output,
		};
	}

	return {
		...base,
		state,
		error: toolErrorMessage(event.output) ?? `Tool "${event.name}" failed`,
	};
}

function assistantContentFromExecution(
	execution: ExecutionTranscript,
): AgentPersistedMessageContentPart[] {
	const content: AgentPersistedMessageContentPart[] = [];

	for (const event of execution.timeline ?? []) {
		if (event.type === 'text') {
			const part = textPart(event.content);
			if (!part) continue;

			content.push(part);
		} else if (event.type === 'reasoning') {
			if (!event.content.trim()) continue;
			content.push({
				type: 'reasoning',
				text: event.content,
				startTime: event.timestamp,
				...(event.endTime !== undefined && { endTime: event.endTime }),
			});
		} else if (event.type === 'tool-call') {
			content.push(timelineToolCallToPart(event));
		} else if (event.type === 'host-event') {
			content.push({
				type: 'host-event',
				name: event.name,
				...(event.key !== undefined ? { key: event.key } : {}),
				payload: event.payload,
			});
		} else if (event.type === 'suspension') {
			const suspendedToolCall = [...content]
				.reverse()
				.find(
					(part): part is ToolCallContentPart =>
						isToolCallWithId(part) && part.toolCallId === event.toolCallId,
				);
			if (suspendedToolCall) {
				suspendedToolCall.suspendPayload = event.suspendPayload ?? event.input;
			}
		}
	}

	return content;
}

export function executionToMessagesDto(execution: ExecutionTranscript): AgentPersistedMessageDto[] {
	if (!execution.timeline?.some((event) => event.type === 'input')) {
		return executionSegmentToMessagesDto(execution);
	}
	const messages: AgentPersistedMessageDto[] = [];
	const steeredIds = new Set(
		execution.timeline.filter((event) => event.type === 'input').map((event) => event.messageId),
	);
	let segment: ExecutionTranscript = {
		...execution,
		inputMessages: execution.inputMessages?.filter(({ id }) => !steeredIds.has(id)),
		timeline: [],
	};
	let suffix = '';
	const appendSegment = (value: ExecutionTranscript) => {
		for (const message of executionSegmentToMessagesDto(value)) {
			if (message.role === 'assistant') message.id += suffix;
			messages.push(message);
		}
	};
	for (const event of execution.timeline) {
		if (event.type !== 'input') {
			segment.timeline?.push(event);
			continue;
		}
		appendSegment({
			...segment,
			status: 'success',
			error: null,
			stoppedAt: new Date(event.timestamp),
		});
		const input = execution.inputMessages?.find(({ id }) => id === event.messageId);
		if (input) messages.push({ ...input, executionId: execution.id });
		suffix = `:${event.messageId}`;
		segment = {
			...execution,
			userMessage: null,
			attachments: null,
			author: null,
			inputMessages: [],
			timeline: [],
			createdAt: new Date(event.timestamp),
			startedAt: new Date(event.timestamp),
		};
	}
	appendSegment(segment);
	return messages;
}

function executionSegmentToMessagesDto(execution: ExecutionTranscript): AgentPersistedMessageDto[] {
	const messages: AgentPersistedMessageDto[] = [];

	// Canonical inputs keep their message IDs. Trace messages and legacy inputs
	// keep execution-based IDs. Use executionId to identify the turn.
	const userContent: AgentPersistedMessageContentPart[] = [];
	const userText = execution.userMessage === null ? null : textPart(execution.userMessage);
	// Trace messages and legacy inputs use the execution timestamp.
	const createdAt = execution.createdAt.toISOString();

	if (userText) userContent.push(userText);
	for (const attachment of execution.attachments ?? []) {
		userContent.push({
			type: 'file',
			fileId: attachment.id,
			fileName: attachment.fileName,
			mimeType: attachment.mimeType,
			sizeBytes: attachment.sizeBytes,
		});
	}
	if (execution.inputMessages !== undefined) {
		messages.push(...execution.inputMessages);
	} else if (userContent.length > 0) {
		messages.push({
			id: `${execution.id}:user`,
			role: 'user',
			content: userContent,
			...(execution.author ? { author: execution.author } : {}),
			executionId: execution.id,
			createdAt,
		});
	}

	const backgroundJobSignal = execution.timeline?.find(
		(event) => event.type === 'background-task-signal',
	)?.signal;
	const assistantContent = assistantContentFromExecution(execution);
	// The recorded run error travels with the transcript so history renders the
	// same error bubble the live stream showed — also when the turn failed
	// before producing any output at all (otherwise the run fails invisibly).
	// It stays a separate field, not a text part, so the client does not show it
	// as model output.
	const executionError =
		(execution.status === 'error' || execution.status === 'interrupted') &&
		execution.error &&
		!isFatalSessionOutcomeError(execution.error, execution.timeline)
			? execution.error
			: undefined;
	// A model guardrail stop persists as success with no assistant text.
	// Keep an assistant message so history can show the callout.
	const guardrailStopCode = modelGuardrailStopCode(execution.timeline);

	if (
		execution.stopReport ||
		backgroundJobSignal ||
		assistantContent.length > 0 ||
		executionError !== undefined ||
		execution.status === 'cancelled' ||
		guardrailStopCode !== undefined
	) {
		messages.push({
			id: `${execution.id}:assistant`,
			role: 'assistant',
			content: assistantContent,
			...(execution.stopReport ? { stopReport: true } : {}),
			...(backgroundJobSignal ? { backgroundTaskSignal: backgroundJobSignal } : {}),
			executionId: execution.id,
			...(execution.status ? { executionStatus: execution.status } : {}),
			...(executionError !== undefined ? { executionError } : {}),
			...(guardrailStopCode !== undefined ? { guardrailStopCode } : {}),
			createdAt,
			...(execution.startedAt ? { turnStartedAt: execution.startedAt.toISOString() } : {}),
			...(execution.stoppedAt ? { turnStoppedAt: execution.stoppedAt.toISOString() } : {}),
		});
	}

	return messages;
}

export function executionsToMessagesDto(
	executions: ExecutionTranscript[],
): AgentPersistedMessageDto[] {
	const messages = executions.flatMap(executionToMessagesDto);
	const firstToolCallById = new Map<
		string,
		{ message: AgentPersistedMessageDto; partIndex: number }
	>();
	const duplicatePartIndexesByMessage = new Map<AgentPersistedMessageDto, Set<number>>();

	for (const message of messages) {
		for (const [partIndex, part] of message.content.entries()) {
			if (!isToolCallWithId(part)) continue;
			const first = firstToolCallById.get(part.toolCallId);
			if (!first) {
				firstToolCallById.set(part.toolCallId, { message, partIndex });
				continue;
			}

			const firstPart = first.message.content[first.partIndex];
			if (!isToolCallWithId(firstPart)) continue;

			if (isTerminalToolCallPart(part)) {
				first.message.content[first.partIndex] = mergeTerminalToolCallPart(firstPart, part);
				const indexes = duplicatePartIndexesByMessage.get(message) ?? new Set<number>();
				indexes.add(partIndex);
				duplicatePartIndexesByMessage.set(message, indexes);
			} else if (isTerminalToolCallPart(firstPart)) {
				const indexes = duplicatePartIndexesByMessage.get(message) ?? new Set<number>();
				indexes.add(partIndex);
				duplicatePartIndexesByMessage.set(message, indexes);
			}
		}
	}

	for (const [message, duplicateIndexes] of duplicatePartIndexesByMessage) {
		message.content = message.content.filter((_, index) => !duplicateIndexes.has(index));
	}

	return messages.filter(
		(message) =>
			message.stopReport ||
			message.backgroundTaskSignal ||
			message.content.length > 0 ||
			message.executionError !== undefined ||
			message.executionStatus === 'cancelled' ||
			message.guardrailStopCode !== undefined,
	);
}
