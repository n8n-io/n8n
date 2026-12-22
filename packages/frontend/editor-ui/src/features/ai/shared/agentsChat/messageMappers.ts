import {
	APPROVAL_TOOL_NAME,
	N8N_CHAT_ACTION_TOOL_NAME,
	WAIT_TOOL_NAME,
	cloudBrowserApprovalSchema,
	instanceAiApprovalAskReasonSchema,
	toolCallSimulationSchema,
	type AgentBuilderOpenSuspension,
	type AgentPersistedMessageDto,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import {
	isAwaitingCard,
	n8nChatResumeValueSchema,
	parseN8nChatActionInput,
	parseWaitSuspendPayload,
} from './n8nChatInteraction';

import {
	CHAT_MESSAGE_ROLE,
	CHAT_MESSAGE_STATUS,
	INTERACTION_EXTENSION_TOOL_NAME,
	TOOL_CALL_STATE,
} from './constants';
import type { ToolCallState } from './constants';
import { isDelegateSubAgentTool, isFailedDelegateOutput } from './delegateTool';
import type { AgentsChatInteractionExtension } from './interactionRegistry';
import { summariseToolCall } from './interactiveSummary';
import { addReplyAttachments, newReplyAttachments } from './replyFiles';
import { isToolInputValidationError, settleRejectedToolInputs } from './toolInputValidation';
import { isPolicyRefusedToolOutput } from './toolPolicyRefusal';
import { resolveToolCatalogCall } from './toolCatalogCall';
import type {
	AgentsChatHostEvent,
	ApprovalInput,
	ChatMessage,
	ChatMessageAttachment,
	ChatMessageRenderPart,
	InteractivePayload,
	ThinkingSegment,
	ToolCall,
} from './types';

type MessageWithInteractives = Pick<ChatMessage, 'interactive' | 'interactives'>;

export { isRecord };

function syncLegacyInteractive(message: MessageWithInteractives): void {
	const interactives = message.interactives;
	if (!interactives?.length) {
		delete message.interactive;
		return;
	}
	message.interactive =
		interactives.find((payload) => payload.resolvedAt === undefined) ?? interactives[0];
}

export function getMessageInteractives(message: MessageWithInteractives): InteractivePayload[] {
	if (message.interactives?.length) return message.interactives;
	return message.interactive ? [message.interactive] : [];
}

export function setMessageInteractives(
	message: MessageWithInteractives,
	interactives: InteractivePayload[],
): void {
	if (interactives.length === 0) {
		delete message.interactives;
		delete message.interactive;
		return;
	}
	message.interactives = interactives;
	syncLegacyInteractive(message);
}

export function upsertMessageInteractive(
	message: MessageWithInteractives,
	interactive: InteractivePayload,
): void {
	const interactives = [...getMessageInteractives(message)];
	const index = interactives.findIndex((payload) => payload.toolCallId === interactive.toolCallId);
	if (index === -1) {
		interactives.push(interactive);
	} else {
		interactives[index] = interactive;
	}
	setMessageInteractives(message, interactives);
}

export function getMessageInteractive(
	message: MessageWithInteractives,
	toolCallId: string,
): InteractivePayload | undefined {
	return getMessageInteractives(message).find((payload) => payload.toolCallId === toolCallId);
}

export function findOpenInteractive(
	messages: MessageWithInteractives[],
): InteractivePayload | undefined {
	for (const message of messages) {
		const open = getMessageInteractives(message).find(
			(payload) => payload.resolvedAt === undefined,
		);
		if (open) return open;
	}
	return undefined;
}

/**
 * The open interactive on the last turn, which is the one that owns the chat
 * input and any steering. A parked run is always the tail of the transcript, so
 * an unresolved card further up belongs to a turn the conversation already moved
 * past — `findOpenInteractive` returns those too, and acting on them would
 * answer or cancel the wrong tool call.
 */
export function findTailOpenInteractive(
	messages: MessageWithInteractives[],
): InteractivePayload | undefined {
	const tail = messages[messages.length - 1];
	if (!tail) return undefined;
	return getMessageInteractives(tail).find((payload) => payload.resolvedAt === undefined);
}

/**
 * The open interactive on the last turn that a steering message is allowed to
 * cancel. A waiting card is never one: the workflow resumes it by itself, so
 * cancelling it because the user typed would abandon a run they never asked to
 * stop and leave the sub-workflow finishing into a checkpoint nobody reads.
 * Stopping a wait is a deliberate act — the card's own button, or Stop.
 */
export function findTailSteerableInteractive(
	messages: MessageWithInteractives[],
): InteractivePayload | undefined {
	const tail = messages[messages.length - 1];
	if (!tail) return undefined;
	return getMessageInteractives(tail).find(
		(payload) => payload.resolvedAt === undefined && payload.toolName !== WAIT_TOOL_NAME,
	);
}

/** True when a suspend payload is the approval tool's renderable input. */
export function isApprovalSuspendInput(value: unknown): boolean {
	return parseApprovalInput(value) !== undefined;
}

export function parseApprovalInput(value: unknown): ApprovalInput | undefined {
	if (!isRecord(value)) return undefined;
	if (value.type !== 'approval') return undefined;
	if (typeof value.toolName !== 'string' || value.toolName.length === 0) return undefined;
	const askReason = instanceAiApprovalAskReasonSchema.safeParse(value.askReason);
	const cloudBrowserApproval = cloudBrowserApprovalSchema.safeParse(value);
	return {
		type: 'approval',
		toolName: value.toolName,
		...(value.supportsSessionApproval === true && { supportsSessionApproval: true }),
		...(typeof value.displayName === 'string' &&
			value.displayName.length > 0 && { displayName: value.displayName }),
		...(typeof value.description === 'string' && value.description.trim()
			? { description: value.description.trim() }
			: {}),
		args: value.argumentsRedacted === true ? undefined : value.args,
		...(askReason.success && { askReason: askReason.data }),
		...(cloudBrowserApproval.success && { cloudBrowser: cloudBrowserApproval.data }),
	};
}

function isDeclinedToolOutput(value: unknown): boolean {
	return isRecord(value) && value.declined === true;
}

/**
 * Given a tool call belonging to one of the interactive tools still rendered
 * in agents chat (`approval`, `chat_action`) — or a workflow tool parked on a
 * Wait node — reconstruct an `InteractivePayload` for it. The result is:
 *
 * - **resolved**: when `output` is present.
 * - **open**: when `output` is absent — the card renders as an active
 *   awaiting-user prompt. Used when a refresh during a suspension restored the
 *   suspended assistant turn from the open checkpoint.
 *
 * Host extensions are tried after all built-in cards, so a host cannot take
 * over an approval, a Wait node or a `chat_action` call. Without extensions, no
 * extension card is mapped. Extensions without `parse` have no card, so the
 * mapper skips them.
 *
 * Returns `undefined` when the tool name isn't interactive or input parsing fails.
 */
export function rebuildInteractiveFromHistory(
	tc: ToolCall,
	extensions: readonly AgentsChatInteractionExtension[] = [],
): InteractivePayload | undefined {
	const approvalInput = parseApprovalInput(tc.suspendPayload) ?? parseApprovalInput(tc.input);
	if (approvalInput) {
		const resolved = tc.output !== undefined;
		return {
			toolCallId: tc.toolCallId,
			...(resolved && { resolvedAt: 1 }),
			...(tc.canceled === true && { cancelled: true }),
			toolName: APPROVAL_TOOL_NAME,
			input: approvalInput,
			...(resolved &&
				tc.canceled !== true &&
				!isDelegateSubAgentTool(tc.tool) && {
					resolvedValue: { approved: !isDeclinedToolOutput(tc.output) },
				}),
		};
	}

	// A workflow tool waiting on a Wait node: the tool name is per-workflow, so
	// the suspend payload's own marker is the only discriminator.
	const waitInput = parseWaitSuspendPayload(tc.suspendPayload);
	if (waitInput) {
		const resolved = tc.output !== undefined ? n8nChatResumeValueSchema.safeParse(tc.output) : null;
		return {
			toolCallId: tc.toolCallId,
			...(tc.output !== undefined && { resolvedAt: 1 }),
			...(tc.canceled === true && { cancelled: true }),
			toolName: WAIT_TOOL_NAME,
			input: waitInput,
			...(tc.canceled !== true && resolved?.success && { resolvedValue: resolved.data }),
		};
	}

	if (tc.tool === N8N_CHAT_ACTION_TOOL_NAME) {
		const input = parseN8nChatActionInput(tc.input);
		if (!input) return undefined;
		// Display-only cards never suspend: only resolved ones render a card here.
		if (tc.output === undefined && !isAwaitingCard(input.card)) return undefined;
		const resolved = tc.output !== undefined ? n8nChatResumeValueSchema.safeParse(tc.output) : null;
		return {
			toolCallId: tc.toolCallId,
			...(tc.output !== undefined && { resolvedAt: 1 }),
			...(tc.canceled === true && { cancelled: true }),
			toolName: N8N_CHAT_ACTION_TOOL_NAME,
			input,
			...(tc.canceled !== true && resolved?.success && { resolvedValue: resolved.data }),
		};
	}

	for (const extension of extensions) {
		const input = extension.parse?.(tc);
		if (input === undefined) continue;
		return {
			toolCallId: tc.toolCallId,
			...(tc.output !== undefined && { resolvedAt: 1 }),
			...(tc.canceled === true && { cancelled: true }),
			toolName: INTERACTION_EXTENSION_TOOL_NAME,
			extensionKey: extension.key,
			input,
		};
	}

	return undefined;
}

function stoppedMessageId(executionId: string): string {
	return `${executionId}:stopped`;
}

export function createStoppedMessage(executionId: string): ChatMessage {
	return {
		id: stoppedMessageId(executionId),
		role: CHAT_MESSAGE_ROLE.ASSISTANT,
		content: '',
		status: CHAT_MESSAGE_STATUS.SUCCESS,
		executionId,
	};
}

/**
 * Whether the message is the notice that `createStoppedMessage` adds after a stopped turn.
 * The notice has no text. The message list shows it as a status line.
 */
export function isStoppedMessage(message: Pick<ChatMessage, 'id' | 'executionId'>): boolean {
	return message.executionId !== undefined && message.id === stoppedMessageId(message.executionId);
}

/**
 * Convert persisted agent messages into the frontend ChatMessage format.
 *
 * Whenever a tool call is interactive, we attach a reconstructed
 * `InteractivePayload` so the UI re-renders the card in either its open
 * (awaiting user) or resolved (disabled) state. `extensions` are the card
 * types of the chat host (see `rebuildInteractiveFromHistory`).
 */
export function convertDbMessages(
	dbMessages: AgentPersistedMessageDto[],
	extensions: readonly AgentsChatInteractionExtension[] = [],
): ChatMessage[] {
	const result: ChatMessage[] = [];
	const lastMessageByExecution = new Map(
		dbMessages
			.filter(
				(message) =>
					message.executionId &&
					Array.isArray(message.content) &&
					(message.role === CHAT_MESSAGE_ROLE.USER || message.role === CHAT_MESSAGE_ROLE.ASSISTANT),
			)
			.map((message) => [message.executionId, message]),
	);

	for (const [index, msg] of dbMessages.entries()) {
		if (!msg.role || !Array.isArray(msg.content)) continue;

		const role: ChatMessage['role'] | null =
			msg.role === CHAT_MESSAGE_ROLE.USER
				? 'user'
				: msg.role === CHAT_MESSAGE_ROLE.ASSISTANT
					? 'assistant'
					: null;
		if (role === null) continue;

		// Built from data, like the ID of a stopped notice, so it stays the same on the next load.
		const messageId = msg.id ?? `${msg.executionId ?? 'message'}:${index}`;
		let text = '';
		let thinking = '';
		const thinkingSegments: ThinkingSegment[] = [];
		const toolCalls: ToolCall[] = [];
		const renderParts: ChatMessageRenderPart[] = [];
		const interactives: InteractivePayload[] = [];
		const attachments: ChatMessageAttachment[] = [];
		const hostEvents: AgentsChatHostEvent[] = [];
		let status: ChatMessage['status'];
		const failed = msg.executionStatus === 'error' || msg.executionStatus === 'interrupted';
		if (failed) status = CHAT_MESSAGE_STATUS.ERROR;
		else if (msg.executionStatus === 'running') status = CHAT_MESSAGE_STATUS.STREAMING;

		// True while the parts after the last text part are only host events.
		let continuesText = false;
		for (const [partIndex, part] of msg.content.entries()) {
			if (part.type === 'text' && part.text) {
				text += part.text;
				const previous = renderParts.at(-1);
				// The live stream joins the text deltas around a host event into one
				// text, so history keeps them as one text too, without a break.
				if (continuesText && previous?.type === 'text') {
					previous.text += part.text;
				} else {
					renderParts.push({ type: 'text', text: part.text });
				}
				continuesText = true;
				continue;
			}
			if (part.type !== 'host-event') continuesText = false;

			if (part.type === 'file' && part.fileId) {
				attachments.push({
					fileId: part.fileId,
					fileName: part.fileName ?? 'attachment',
					mimeType: part.mimeType ?? 'application/octet-stream',
					sizeBytes: part.sizeBytes,
				});
			} else if (part.type === 'host-event' && typeof part.name === 'string' && part.name) {
				hostEvents.push({
					id: `${messageId}:host-event:${partIndex}`,
					name: part.name,
					...(typeof part.key === 'string' && part.key ? { key: part.key } : {}),
					payload: part.payload ?? null,
				});
			} else if (part.type === 'reasoning' && part.text) {
				thinking += part.text;
				const segmentId = `${messageId}:reasoning:${partIndex}`;
				renderParts.push({ type: 'reasoning', segmentId });
				thinkingSegments.push({
					id: segmentId,
					content: part.text,
					...(part.startTime !== undefined && { startTime: part.startTime }),
					...(part.endTime !== undefined && { endTime: part.endTime }),
				});
			} else if (part.type === 'tool-call' && part.toolName) {
				let state: ToolCallState;
				let output: unknown;
				let inputRejected = false;
				const canceled =
					part.canceled === true ||
					(msg.executionStatus === 'cancelled' &&
						part.state !== 'resolved' &&
						part.state !== 'rejected');
				if (part.state === 'resolved') {
					output = part.output;
					if (canceled) {
						state = TOOL_CALL_STATE.CANCELLED;
					} else if (
						isFailedDelegateOutput(part.toolName, part.output) ||
						isPolicyRefusedToolOutput(part.output)
					) {
						state = TOOL_CALL_STATE.ERROR;
					} else {
						state = TOOL_CALL_STATE.DONE;
					}
				} else if (part.state === 'rejected') {
					output = part.error;
					inputRejected = isToolInputValidationError(part.toolName, part.error);
					state = inputRejected ? TOOL_CALL_STATE.DONE : TOOL_CALL_STATE.ERROR;
				} else if (canceled) {
					state = TOOL_CALL_STATE.CANCELLED;
					output = undefined;
				} else if (failed) {
					state = TOOL_CALL_STATE.ERROR;
					output = part.error;
				} else {
					state = TOOL_CALL_STATE.RUNNING;
					output = undefined;
				}

				const call = resolveToolCatalogCall(part.toolName, part.input);
				const parsedSimulation =
					part.simulation !== undefined
						? toolCallSimulationSchema.safeParse(part.simulation)
						: undefined;
				const toolCall: ToolCall = {
					tool: call.tool,
					toolCallId: part.toolCallId || `${messageId}:tool-call:${partIndex}`,
					input: call.input,
					...(output !== undefined && { output }),
					...(canceled && { canceled }),
					...(inputRejected && { inputRejected }),
					state,
					...(part.startTime !== undefined && { startTime: part.startTime }),
					...(part.endTime !== undefined && { endTime: part.endTime }),
					...(part.suspendPayload !== undefined && { suspendPayload: part.suspendPayload }),
					...(part.childTrace && { childProgress: part.childTrace }),
					...(parsedSimulation?.success && { simulation: parsedSimulation.data }),
					displaySummary: summariseToolCall(call.tool, output, call.input),
				};
				toolCalls.push(toolCall);
				renderParts.push({ type: 'tool-call', toolCallId: toolCall.toolCallId });
				attachments.push(...newReplyAttachments(attachments, toolCall));
				if (msg.executionStatus === 'cancelled') continue;

				const rebuilt = rebuildInteractiveFromHistory(toolCall, extensions);
				// A generated ID identifies a trace row. Only persisted IDs can resume a call.
				if (!rebuilt || (!part.toolCallId && rebuilt.resolvedAt === undefined)) continue;
				if (rebuilt.resolvedAt === undefined && !failed && msg.executionStatus !== 'running') {
					toolCall.state = TOOL_CALL_STATE.SUSPENDED;
					status = CHAT_MESSAGE_STATUS.AWAITING_USER;
				}
				interactives.push(rebuilt);
				renderParts.push({ type: 'interactive', toolCallId: rebuilt.toolCallId });
			}
		}

		// A malformed wire timestamp must not reach the transcript as NaN: it would
		// silence every later timestamp divider in the chat.
		const createdAt = msg.createdAt ? Date.parse(msg.createdAt) : NaN;
		const turnStartedAt = msg.turnStartedAt ? Date.parse(msg.turnStartedAt) : NaN;
		const turnStoppedAt = msg.turnStoppedAt ? Date.parse(msg.turnStoppedAt) : NaN;

		const chatMessage: ChatMessage = {
			id: messageId,
			role,
			content: text,
			...(role === CHAT_MESSAGE_ROLE.ASSISTANT && msg.stopReport ? { stopReport: true } : {}),
			...(msg.author && { author: msg.author }),
			...(renderParts.length > 0 && { renderParts }),
			thinking: thinking || undefined,
			...(thinkingSegments.length > 0 && { thinkingSegments }),
			toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
			...(attachments.length > 0 && { attachments }),
			...(role === CHAT_MESSAGE_ROLE.USER && msg.references?.length
				? { references: msg.references }
				: {}),
			...(role === CHAT_MESSAGE_ROLE.ASSISTANT && hostEvents.length > 0 && { hostEvents }),
			...(status && { status }),
			...(msg.executionId ? { executionId: msg.executionId } : {}),
			...(role === CHAT_MESSAGE_ROLE.ASSISTANT && msg.backgroundTaskSignal
				? { backgroundJobSignal: msg.backgroundTaskSignal }
				: {}),
			...(role === CHAT_MESSAGE_ROLE.ASSISTANT && msg.guardrailStopCode
				? { guardrailStopCode: msg.guardrailStopCode }
				: {}),
			...(Number.isFinite(createdAt) && { createdAt }),
			...(Number.isFinite(turnStartedAt) && { turnStartedAt }),
			...(Number.isFinite(turnStoppedAt) && { turnStoppedAt }),
		};
		setMessageInteractives(chatMessage, interactives);
		// The live stream drops a reply bubble that got nothing before its error, so
		// the error sits under the prompt. An empty bubble here would move it down.
		const emptyFailedReply =
			Boolean(msg.executionError) &&
			role === CHAT_MESSAGE_ROLE.ASSISTANT &&
			!chatMessage.stopReport &&
			!chatMessage.guardrailStopCode &&
			!chatMessage.backgroundJobSignal &&
			!text &&
			!thinking &&
			thinkingSegments.length === 0 &&
			toolCalls.length === 0 &&
			attachments.length === 0 &&
			interactives.length === 0 &&
			hostEvents.length === 0;
		if (!emptyFailedReply) result.push(chatMessage);

		// A turn that ended in an error carries the recorded run error — render
		// it as its own error bubble, mirroring what the live stream showed.
		// Without this, an errored turn reloads as partial output (or nothing at
		// all) with no explanation. Only this bubble gets the error style.
		if (msg.executionError) {
			result.push({
				id: `${chatMessage.id}:error`,
				role: 'assistant',
				content: msg.executionError,
				toolCalls: [],
				status: CHAT_MESSAGE_STATUS.ERROR,
				errorNotice: true,
				...(msg.executionId ? { executionId: msg.executionId } : {}),
			});
		}
		if (
			msg.executionStatus === 'cancelled' &&
			msg.executionId &&
			lastMessageByExecution.get(msg.executionId) === msg
		) {
			result.push(createStoppedMessage(msg.executionId));
		}
	}

	return result;
}

/**
 * Reconcile unfinished tool calls and interactive cards with the suspensions
 * still open on the backend. The sidecar comes from chat history
 * (`openSuspensions`) — raw persisted messages don't carry runIds or enough
 * information to distinguish a live suspension from an interrupted run.
 *
 * Mutates `chat` in place (history-load happens before reactivity wraps the
 * messages, so this is safe and avoids an extra deep clone) and returns it
 * for ergonomic chaining. `extensions` are the card types of the chat host.
 */
export function applyOpenSuspensions(
	chat: ChatMessage[],
	suspensions: AgentBuilderOpenSuspension[],
	extensions: readonly AgentsChatInteractionExtension[] = [],
): ChatMessage[] {
	const byToolCallId = new Map(suspensions.map((s) => [s.toolCallId, s]));
	for (const msg of chat) {
		let hasOpenToolCall = false;
		for (const toolCall of msg.toolCalls ?? []) {
			if (
				toolCall.state === TOOL_CALL_STATE.DONE ||
				toolCall.state === TOOL_CALL_STATE.ERROR ||
				toolCall.state === TOOL_CALL_STATE.CANCELLED
			) {
				continue;
			}

			const suspension = byToolCallId.get(toolCall.toolCallId);
			if (suspension) {
				toolCall.state = TOOL_CALL_STATE.SUSPENDED;
				toolCall.runId = suspension.runId;
				if (suspension.suspendPayload !== undefined) {
					toolCall.suspendPayload = suspension.suspendPayload;
				}
				addReplyAttachments(msg, toolCall);
				const rebuilt = rebuildInteractiveFromHistory(toolCall, extensions);
				if (rebuilt) {
					rebuilt.runId = suspension.runId;
					upsertMessageInteractive(msg, rebuilt);
				}
				hasOpenToolCall = true;
			} else if (msg.status === CHAT_MESSAGE_STATUS.ERROR) {
				toolCall.state = TOOL_CALL_STATE.ERROR;
			} else if (msg.status !== CHAT_MESSAGE_STATUS.STREAMING) {
				toolCall.state = TOOL_CALL_STATE.CANCELLED;
				toolCall.canceled = true;
			}
		}

		const interactives = getMessageInteractives(msg);
		const retained: InteractivePayload[] = [];
		for (const interactive of interactives) {
			if (interactive.resolvedAt !== undefined) {
				retained.push(interactive);
				continue;
			}

			const suspension = byToolCallId.get(interactive.toolCallId);
			if (suspension) {
				interactive.runId = suspension.runId;
				retained.push(interactive);
			}
		}
		setMessageInteractives(msg, retained);
		if (hasOpenToolCall) {
			msg.status = CHAT_MESSAGE_STATUS.AWAITING_USER;
		} else if (msg.status === CHAT_MESSAGE_STATUS.AWAITING_USER) {
			msg.status = msg.toolCalls?.some((tc) => tc.state === TOOL_CALL_STATE.ERROR)
				? CHAT_MESSAGE_STATUS.ERROR
				: CHAT_MESSAGE_STATUS.SUCCESS;
		}
	}
	// Last, so that a card that is no longer open on the backend does not count as a waiting run.
	settleRejectedToolInputs(chat);
	return chat;
}
