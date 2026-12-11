import {
	APPROVAL_RESUME_SCHEMA,
	type InterruptibleToolContext,
	type ToolContext,
} from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { z } from 'zod';

import { isTaskRunMemoryResourceId } from '../utils/agent-memory-scope';
import {
	actionNeedsApproval,
	messageSchema,
	type IntegrationCardComponent,
} from './integration-tool-definitions';
import { checkIntegrationCapability } from './integration-capability-access';
import { INTEGRATION_ERROR_CODES } from './integration-error-codes';
import {
	isIntegrationMessageContext,
	readIntegrationMessageContext,
	replaceIntegrationMessageContext,
} from './integration-message-context';
import type {
	IntegrationAction,
	IntegrationActionExecutor,
	IntegrationMessageContext,
	IntegrationMessageContextStore,
	IntegrationMessageTarget,
	IntegrationContextQuery,
	IntegrationContextQueryExecutor,
	IntegrationToolConnectionDescriptor,
} from './integration-tool-types';
import type { RawActionToolOperation, RawContextToolOperation } from './integration-tool-schema';

/** Resume shape for the action tool, including a follow-up interactive card. */
export const INTEGRATION_ACTION_RESUME_SCHEMA = z.record(z.string(), z.unknown());

/**
 * True when an action tool result reports that no reply will be sent
 * (`do_not_respond`), on its own or inside a batch.
 */
export function isSilentActionOutput(output: unknown): boolean {
	if (!isRecord(output)) return false;
	if (output.silent === true) return true;
	// Batched action calls nest per-operation results under `results`.
	return (
		Array.isArray(output.results) &&
		output.results.some(
			(entry) =>
				isRecord(entry) &&
				entry.action === 'do_not_respond' &&
				isRecord(entry.result) &&
				entry.result.ok === true &&
				entry.result.silent === true,
		)
	);
}

/** File IDs that a respond queued for the final reply, on its own or inside a batch. */
export function readQueuedFileIds(output: unknown): string[] {
	if (!isRecord(output) || output.ok !== true) return [];
	if (Array.isArray(output.queuedFileIds)) {
		return output.queuedFileIds.filter((fileId): fileId is string => typeof fileId === 'string');
	}
	if (!Array.isArray(output.results)) return [];
	return output.results.flatMap((entry) =>
		isRecord(entry) ? readQueuedFileIds(entry.result) : [],
	);
}

export function integrationActionApprovalKey(connectionId: string, action: string): string {
	return JSON.stringify(['integration_action', connectionId, action]);
}

export async function executeContextToolOperation(params: {
	operation: RawContextToolOperation;
	descriptor: IntegrationToolConnectionDescriptor;
	queryExecutor: IntegrationContextQueryExecutor;
	persistence: ToolContext['persistence'];
	abortSignal?: AbortSignal;
	hostContext?: unknown;
}): Promise<unknown> {
	const { operation, descriptor, queryExecutor, persistence, abortSignal, hostContext } = params;
	abortSignal?.throwIfAborted();

	// A current-context read stays in the thread the agent already sits in, so it
	// is not a capability a builder withholds. Every other query reaches the
	// platform and goes through the connection check.
	if (!isCurrentContextQuery(operation.query)) {
		const refused = await checkIntegrationCapability({
			descriptor,
			capability: operation.query,
			hostContext,
		});
		if (refused) return refused;
	}

	if (isCurrentContextQuery(operation.query)) {
		if (!persistence) {
			return {
				ok: false,
				error: {
					code: INTEGRATION_ERROR_CODES.NO_THREAD_CONTEXT,
					message: 'There is no current agent thread context.',
				},
			};
		}
		const context = readIntegrationMessageContext(persistence);
		if (!context || context.integrationConnectionId !== descriptor.integrationConnectionId) {
			if (operation.query === 'get_current_message_context') {
				return { ok: true, context: null };
			}
			if (operation.query === 'get_current_subject') {
				return { ok: true, subject: null };
			}
			return {
				ok: false,
				error: {
					code: INTEGRATION_ERROR_CODES.NO_MESSAGE_CONTEXT,
					message: 'There is no current message context for this integration connection.',
				},
			};
		}
		if (operation.query === 'get_current_message_context') {
			return { ok: true, context };
		}
		if (operation.query === 'get_current_subject') {
			return { ok: true, subject: context.subject ?? null };
		}
		if (operation.query === 'get_current_user') {
			if (!context.interactingUserId) {
				return {
					ok: false,
					error: {
						code: INTEGRATION_ERROR_CODES.NO_INTERACTING_USER_CONTEXT,
						message: 'The latest message context does not include an interacting user ID.',
					},
				};
			}
			return await queryExecutor.execute({
				descriptor,
				query: 'get_user',
				input: { userId: context.interactingUserId },
				persistence,
				abortSignal,
			});
		}

		const channelId = getTargetChannelId(context.target);
		if (!channelId) {
			return {
				ok: false,
				error: {
					code: INTEGRATION_ERROR_CODES.NO_CHANNEL_CONTEXT,
					message: 'The latest message context does not include a channel ID.',
				},
			};
		}
		return await queryExecutor.execute({
			descriptor,
			query: 'get_channel_info',
			input: { channelId },
			persistence,
			abortSignal,
		});
	}

	return await queryExecutor.execute({
		descriptor,
		query: operation.query,
		input: operation.input,
		persistence,
		abortSignal,
	});
}

export async function executeActionToolBatch(params: {
	operations: RawActionToolOperation[];
	descriptor: IntegrationToolConnectionDescriptor;
	messageContextStore: IntegrationMessageContextStore;
	actionExecutor: IntegrationActionExecutor;
	ctx: ToolContext;
	projectId?: string;
}): Promise<unknown> {
	const { operations, descriptor, messageContextStore, actionExecutor, ctx, projectId } = params;
	let currentMessageContext = getOptionalCurrentContext({
		descriptor,
		persistence: ctx.persistence,
	});

	const results: Array<{ action: IntegrationAction; result: unknown }> = [];
	for (const operation of operations) {
		const result = await executeActionToolOperation({
			operation,
			descriptor,
			messageContextStore,
			actionExecutor,
			ctx,
			projectId,
			currentMessageContext,
			allowSuspend: false,
		});

		const nextMessageContext = extractSuccessfulMessageContext(result);
		if (nextMessageContext) currentMessageContext = nextMessageContext;

		results.push({ action: operation.action, result });
	}

	return { ok: true, results };
}

export async function executeActionToolOperation(params: {
	operation: RawActionToolOperation;
	descriptor: IntegrationToolConnectionDescriptor;
	messageContextStore: IntegrationMessageContextStore;
	actionExecutor: IntegrationActionExecutor;
	ctx: ToolContext;
	interruptCtx?: InterruptibleToolContext;
	/** Project of the agent. `input.fileIds` resolve in this project only. */
	projectId?: string;
	currentMessageContext?: IntegrationMessageContext;
	allowSuspend: boolean;
	/** Action the user just approved, so the gate below lets it through once. */
	approvedAction?: string;
}): Promise<unknown> {
	const {
		operation,
		descriptor,
		messageContextStore,
		actionExecutor,
		ctx,
		interruptCtx,
		allowSuspend,
		approvedAction,
		projectId,
	} = params;

	const refused = await checkIntegrationCapability({
		descriptor,
		capability: operation.action,
		hostContext: ctx.hostContext,
	});
	if (refused) return refused;

	const persistence = ctx.persistence;
	const message = parseMessage(operation.input.message);
	const actionInput = message === undefined ? operation.input : { ...operation.input, message };
	const awaitsResponse = shouldAwaitResponse(message);

	if (awaitsResponse && !allowSuspend) {
		return {
			ok: false,
			error: {
				code: INTEGRATION_ERROR_CODES.ACTION_FAILED,
				message:
					'Batch actions cannot include cards that wait for a user response. Send that action separately.',
			},
		};
	}

	// Refuse before the approval gate, so nobody approves a send that cannot go out.
	const recipientRefusal = actionExecutor.checkRecipient?.({
		descriptor,
		action: operation.action,
		input: actionInput,
		resourceId: persistence?.resourceId,
		currentMessageContext:
			params.currentMessageContext ??
			(persistence ? getOptionalCurrentContext({ descriptor, persistence }) : undefined),
	});
	if (recipientRefusal) {
		return {
			ok: false,
			error: { code: INTEGRATION_ERROR_CODES.ACTION_DECLINED, message: recipientRefusal },
		};
	}

	const needsApproval =
		operation.action !== approvedAction &&
		actionNeedsApproval(descriptor.approval, operation.action) &&
		!ctx.approvalContext?.approvedKeys.has(
			integrationActionApprovalKey(descriptor.integrationConnectionId, operation.action),
		);

	if (needsApproval) {
		// A batch cannot suspend, so a gated action inside one has to be refused
		// rather than run — otherwise batching would be a way around the gate.
		if (!allowSuspend || !interruptCtx) {
			return {
				ok: false,
				error: {
					code: INTEGRATION_ERROR_CODES.ACTION_NEEDS_APPROVAL,
					message: `The action "${operation.action}" needs approval, which cannot be asked for here. Send that action on its own.`,
				},
			};
		}

		return await interruptCtx.suspend(
			{
				type: 'approval',
				toolName: operation.action,
				...(ctx.approvalDescription ? { description: ctx.approvalDescription } : {}),
				...(ctx.approvalContext ? { supportsSessionApproval: true } : {}),
				displayName: describeActionForApproval(operation),
				args: ctx.approvalContext?.getDisplayArgs
					? ctx.approvalContext.getDisplayArgs(descriptor.actionToolName, actionInput)
					: actionInput,
			},
			// The card's buttons are shaped from this schema, so the decision comes
			// back as `{ approved }` rather than the tool's own resume shape.
			{ resumeSchema: APPROVAL_RESUME_SCHEMA },
		);
	}

	let currentMessageContext = params.currentMessageContext;
	if (operation.action === 'respond') {
		if (!currentMessageContext) {
			const contextResult = getRespondContext({ descriptor, persistence });
			if (!contextResult.ok) {
				return contextResult;
			}
			currentMessageContext = contextResult.context;
		}
	} else if (!currentMessageContext && persistence) {
		currentMessageContext = getOptionalCurrentContext({ descriptor, persistence });
	}

	const result = await actionExecutor.execute({
		descriptor,
		action: operation.action,
		input: actionInput,
		awaitResponse: awaitsResponse,
		runId: ctx.runId,
		toolCallId: ctx.toolCallId,
		currentMessageContext,
		resourceId: persistence?.resourceId,
		...(projectId && persistence
			? { fileScope: { projectId, threadId: persistence.threadId } }
			: {}),
	});

	if (!result.ok) return result;

	let actionResult = result;
	if (result.messageContext && persistence) {
		const messageContext = withPreviousSubject(result.messageContext, currentMessageContext);
		await messageContextStore.setLatest(
			persistence.threadId,
			persistence.resourceId,
			messageContext,
		);
		replaceIntegrationMessageContext(persistence, messageContext);
		// Task-run sends bind the outbound thread so inbound replies continue
		// that task session. Chat mentions stay on their own thread.
		// respond/edit/reaction operate on existing threads and do not bind.
		if (
			(operation.action === 'send_dm' ||
				operation.action === 'send_channel_message' ||
				operation.action === 'send_template') &&
			descriptor.agentId &&
			messageContext.target.threadId &&
			isTaskRunMemoryResourceId(persistence.resourceId)
		) {
			// The send already worked. An error here must not tell the agent the send
			// failed, or it can send the message again.
			await logSessionWriteFailure(
				'bind task session',
				async () =>
					await messageContextStore.bindSession(
						`${descriptor.agentId}:${messageContext.target.threadId}`,
						{ threadId: persistence.threadId, resourceId: persistence.resourceId },
						{
							recipientId: getRecipientId(descriptor, messageContext.target),
							outboundText:
								getOutboundText(message) ??
								(operation.action === 'send_template'
									? getTemplateText(operation.input)
									: undefined),
						},
					),
			);
		}
		// A delivery failure arrives later and names only the message. This lets
		// it reach the session that sent the message.
		if (
			descriptor.integration.type === 'whatsapp' &&
			(operation.action === 'send_dm' ||
				operation.action === 'send_channel_message' ||
				operation.action === 'send_template') &&
			descriptor.agentId &&
			messageContext.messageId &&
			messageContext.target.threadId
		) {
			const { messageId } = messageContext;
			// Without the record, a delivery failure goes to the bound session.
			await logSessionWriteFailure('record sent message', async () => {
				await messageContextStore.recordSentMessage(
					`${descriptor.agentId}:${messageContext.target.threadId}`,
					messageId,
					{ threadId: persistence.threadId, resourceId: persistence.resourceId },
				);
			});
		}
		actionResult = { ...result, messageContext };
	}

	if (!awaitsResponse) return actionResult;

	return await interruptCtx?.suspend(
		{
			type: 'integration_action',
			action: operation.action,
			integrationConnectionId: descriptor.integrationConnectionId,
			messageContext: actionResult.messageContext,
			// The resume returns only the user's answer. The chat reads the files of the card from here.
			...(actionResult.files !== undefined ? { files: actionResult.files } : {}),
		},
		// An approval resume leaves APPROVAL_RESUME_SCHEMA on this tool call. Name
		// the action-tool schema here so a follow-up card is not still expecting
		// `{ approved }`.
		{ resumeSchema: INTEGRATION_ACTION_RESUME_SCHEMA },
	);
}

/** Runs a session write that follows a successful send, and logs its error. */
async function logSessionWriteFailure(step: string, write: () => Promise<void>): Promise<void> {
	try {
		await write();
	} catch (error) {
		Container.get(Logger).warn(`Failed to ${step} after an integration send`, {
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

/**
 * Label for the approval card. The card only shows this line, so it has to name
 * the destination — approving a bare `send_channel_message` tells the user
 * nothing about where the message goes.
 */
function describeActionForApproval(operation: RawActionToolOperation): string {
	const { channelId, userId, messageId, issueId } = operation.input;
	const target = [channelId, userId, messageId, issueId].find(
		(value) => typeof value === 'string' && value.length > 0,
	);
	return target ? `${operation.action} → ${String(target)}` : operation.action;
}

function isCurrentContextQuery(query: IntegrationContextQuery): boolean {
	return (
		query === 'get_current_message_context' ||
		query === 'get_current_subject' ||
		query === 'get_current_user' ||
		query === 'get_current_channel_info'
	);
}

/**
 * The person or channel a message went to, whatever thread it started. The
 * connection is part of the key, as two connections can share platform IDs.
 */
function getRecipientId(
	descriptor: IntegrationToolConnectionDescriptor,
	target: IntegrationMessageTarget,
): string | undefined {
	const scope = descriptor.integrationConnectionId;
	if (target.type === 'channel') return `${scope}:channel:${target.channelId}`;
	if (target.userId) return `${scope}:user:${target.userId}`;
	return target.type === 'thread' && target.channelId
		? `${scope}:channel:${target.channelId}`
		: undefined;
}

/** A template send has no message body, so the reply session gets a summary of the payload. */
function getTemplateText(input: Record<string, unknown>): string | undefined {
	const { templateName, parameters } = input;
	if (typeof templateName !== 'string' || templateName.length === 0) return undefined;
	const values = isRecord(parameters)
		? Object.entries(parameters).map(([key, value]) => `${key}: ${String(value)}`)
		: [];
	return [`Template message: ${templateName}`, ...values].join('\n');
}

/**
 * Plain-text copy of a sent message, stored so a split reply session can see
 * what the recipient received. A card carries its content in `components`, so
 * every component is rendered, not only the title and message.
 */
function getOutboundText(message: z.infer<typeof messageSchema> | undefined): string | undefined {
	const card = message?.card;
	const lines = [
		message?.text,
		card?.title,
		card?.message,
		...(card?.components.flatMap(describeCardComponent) ?? []),
	].filter((line): line is string => typeof line === 'string' && line.length > 0);
	return lines.length > 0 ? lines.join('\n') : undefined;
}

function describeCardComponent(component: IntegrationCardComponent): string[] {
	switch (component.type) {
		case 'section':
			return [component.text, ...(component.button ? [describeButton(component.button)] : [])];
		case 'fields':
			return (component.fields ?? component.items ?? []).map(
				({ label, value }) => `${label}: ${value}`,
			);
		case 'image':
			return [component.alt ?? component.altText ?? ''];
		case 'button':
			return [describeButton(component)];
		case 'select':
		case 'radio_select':
			return [
				component.label ?? '',
				...component.options.map((option) =>
					option.description ? `- ${option.label}: ${option.description}` : `- ${option.label}`,
				),
			];
		default:
			return [];
	}
}

function describeButton(button: { label?: string; text?: string; value: string }): string {
	return `[${button.label ?? button.text ?? button.value}]`;
}

function parseMessage(value: unknown): z.infer<typeof messageSchema> | undefined {
	const result = messageSchema.safeParse(value);
	return result.success ? result.data : undefined;
}

function shouldAwaitResponse(message: z.infer<typeof messageSchema> | undefined): boolean {
	const card = message?.card;
	if (card?.awaitResponse === true) return true;
	return card?.components.some(isInteractiveCardComponent) ?? false;
}

function isInteractiveCardComponent(component: IntegrationCardComponent): boolean {
	switch (component.type) {
		case 'button':
		case 'select':
		case 'radio_select':
			return true;
		case 'section':
			return component.button !== undefined;
		default:
			return false;
	}
}

function withPreviousSubject(
	context: IntegrationMessageContext,
	previousContext: IntegrationMessageContext | undefined,
): IntegrationMessageContext {
	if (!previousContext) return context;
	if (context.integrationConnectionId !== previousContext.integrationConnectionId) return context;
	const replyExpectation = context.replyExpectation ?? previousContext.replyExpectation;
	const replyTarget =
		context.replyTarget ??
		previousContext.replyTarget ??
		(replyExpectation ? previousContext.target : undefined);
	const replyMessageId =
		context.replyMessageId ??
		previousContext.replyMessageId ??
		(replyExpectation ? previousContext.messageId : undefined);

	return {
		...context,
		...(!context.subject && previousContext.subject ? { subject: previousContext.subject } : {}),
		...(!context.agentUserId && previousContext.agentUserId
			? { agentUserId: previousContext.agentUserId }
			: {}),
		// A reply in the same thread keeps the user who started the run. A send to
		// another thread does not, because that thread belongs to another user.
		...(!context.interactingUserId &&
		previousContext.interactingUserId &&
		context.target.threadId !== undefined &&
		context.target.threadId === previousContext.target.threadId
			? { interactingUserId: previousContext.interactingUserId }
			: {}),
		...(replyExpectation ? { replyExpectation } : {}),
		...(replyTarget ? { replyTarget } : {}),
		...(replyMessageId ? { replyMessageId } : {}),
	};
}

function extractSuccessfulMessageContext(result: unknown): IntegrationMessageContext | undefined {
	if (!isRecord(result) || result.ok !== true) return undefined;
	const messageContext = result.messageContext;
	return isIntegrationMessageContext(messageContext) ? messageContext : undefined;
}

function getOptionalCurrentContext(params: {
	descriptor: IntegrationToolConnectionDescriptor;
	persistence: ToolContext['persistence'];
}): IntegrationMessageContext | undefined {
	const context = readIntegrationMessageContext(params.persistence);
	return context?.integrationConnectionId === params.descriptor.integrationConnectionId
		? context
		: undefined;
}

function getRespondContext(params: {
	descriptor: IntegrationToolConnectionDescriptor;
	persistence: ToolContext['persistence'];
}):
	| { ok: true; context: IntegrationMessageContext }
	| { ok: false; error: { code: string; message: string } } {
	const { descriptor, persistence } = params;
	if (!persistence) {
		return {
			ok: false,
			error: {
				code: INTEGRATION_ERROR_CODES.NO_MESSAGE_CONTEXT,
				message: 'There is no current message context. Use an explicit send action.',
			},
		};
	}

	const context = readIntegrationMessageContext(persistence);
	if (!context) {
		return {
			ok: false,
			error: {
				code: INTEGRATION_ERROR_CODES.NO_MESSAGE_CONTEXT,
				message: 'There is no current message context. Use an explicit send action.',
			},
		};
	}

	if (context.integrationConnectionId !== descriptor.integrationConnectionId) {
		return {
			ok: false,
			error: {
				code: INTEGRATION_ERROR_CODES.NO_MESSAGE_CONTEXT_FOR_INTEGRATION,
				message: 'The latest message context belongs to another integration connection.',
			},
		};
	}

	return { ok: true, context };
}

function getTargetChannelId(target: IntegrationMessageTarget): string | undefined {
	if (target.type === 'thread' || target.type === 'channel') {
		return target.channelId;
	}
	return undefined;
}
