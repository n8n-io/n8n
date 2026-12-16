import {
	APPROVAL_RESUME_SCHEMA,
	isAttachmentValidationError,
	type AgentMessage,
	type StreamChunk,
} from '@n8n/agents';
import {
	MAX_AGENT_CHAT_ATTACHMENT_FILENAME_LENGTH,
	MAX_AGENT_CHAT_ATTACHMENT_SIZE_BYTES,
	MAX_AGENT_CHAT_ATTACHMENT_SIZE_MB,
	MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE,
	type AgentIntegrationConfig,
	type AgentMessageAuthor,
	type AgentMessageIntegrationOrigin,
} from '@n8n/api-types';
import { LockNamespace, LockService } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { Attachment, Author, CardElement, Chat, Message, Thread } from 'chat';
import { HITL_CALLBACK_PREFIX } from 'n8n-core';
import type { Logger } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import { CacheService } from '@n8n/backend-services';

import { AgentChatAttachmentService, AgentFileLimitError } from '../agent-chat-attachment.service';
import { AgentExecutionInterruptedError } from '../agent-execution-interrupted.error';
import { AgentMessageQueueService } from '../agent-message-queue.service';
import {
	queuedAccessSender,
	type AgentExecutionAdmission,
	type QueuedIntegrationMessage,
} from '../types/agent-queued-message';
import type { StoredAttachmentRef } from '../types/agent-chat-attachment';
import type { AgentExecutionStreamChunk } from '../types/agent-steering';
import { AgentConversationStateService } from '../agent-conversation-state.service';
import type {
	AgentExecutionOrchestratorService,
	ExecuteForChatPublishedConfig,
} from '../agent-execution-orchestrator.service';
import { hashAgentSandboxPrincipal } from '../agent-sandbox-principal';
import { AgentMessageRepository } from '../repositories/agent-message.repository';
import { AgentMessageQueueRepository } from '../repositories/agent-message-queue.repository';
import { AgentResourceRepository } from '../repositories/agent-resource.repository';
import {
	integrationMemoryResourceId,
	isTaskRunMemoryResourceId,
	userIdFromDraftChatMemoryResourceId,
	userIdFromProductionChatMemoryResourceId,
} from '../utils/agent-memory-scope';
import { N8N_CHAT_PRODUCTION_SOURCE, type AgentSessionMode } from '../utils/agent-thread-access';
import { resolveInboundMimeType } from '../utils/inbound-attachments';
import type {
	AgentChatIntegration,
	BridgeExecutionContext,
	BridgeMessageContextParams,
	PlatformAgentContext,
} from './agent-chat-integration';
import {
	ChatIntegrationRegistry,
	InboundAttachmentAccessError,
	onceStatusHandle,
	postToUserOrThread,
} from './agent-chat-integration';
import { AgentChatHitlResumeHandler } from './agent-chat-hitl-resume-handler';
import { AgentChatMessageContextBridge } from './agent-chat-message-context';
import {
	AgentChatStreamConsumer,
	ReplyDeliveryError,
	type EarlierToolResult,
	type SuspensionHandlingResult,
} from './agent-chat-stream-consumer';
import { AgentOutboundFiles } from './agent-outbound-files.service';
import { BotMessageSettler, withEditedContent } from './bot-message-settler';
import { buildSuspendCardPayload } from './agent-chat-suspension-cards';
import { CallbackStore, type CallbackMetadata } from './callback-store';
import type { ComponentMapper, ShortenCallback } from './component-mapper';
import { loadChatSdk } from './esm-loader';
import { getInboundMessageText } from './inbound-message-text';
import { IntegrationMessageContextService } from './integration-message-context.service';
import { resolveEpisodicScopeDecision } from './episodic-scope-resolver';
import { buildIntegrationOrigin, recordIntegrationOriginNames } from './integration-origin';
import type { OriginInput } from './integration-origin-support';
import type {
	IntegrationMessageContext,
	IntegrationPlatformMessageContext,
	SessionBinding,
} from './integration-tools';
import { SLACK_STREAMING_OPTIONS } from './platforms/slack/slack-bridge-behavior';

import { type InternalThread, toInternalThreadId } from './types';

import { CHAT_ACCESS_DENIED_NOTICE } from './channel-chat-access';
import { rateLimitMessageFromError } from './channel-rate-limit';

const RESET_SESSION_COMMAND = '/new';

/** Lock key prefix for the per-conversation session state, shared across mains. */
const SESSION_LOCK_KEY_PREFIX = 'agents:chat-session-generation';
/** Matches the rotation suffix appended to a rotated thread id, e.g. "#3". */
const SESSION_GENERATION_SUFFIX_RE = /#\d+$/;

function toMessageAuthor(author: Author): AgentMessageAuthor {
	const name = (author.userName || author.fullName || author.userId).replace(/[\[\]\r\n]/g, '');
	return { id: author.userId, name: name || author.userId };
}

function formatPlatformMessageContext(context: IntegrationPlatformMessageContext): string {
	return [
		'Telegram metadata for this message follows.',
		'<telegram_message_context>',
		JSON.stringify(context),
		'</telegram_message_context>',
		'Use these values when a tool needs Telegram identifiers.',
	].join('\n');
}

interface InboundMessage {
	/** Prepared, trimmed text. It can be empty when the message has attachments. */
	text: string;
	attachments: Attachment[];
}

interface TurnSession {
	/** The active platform session, with the `/new` or idle generation applied. */
	activeThreadId: InternalThread;
	/** The session that the turn runs in. A task-session binding can redirect it. */
	memory: { threadId: InternalThread; resourceId: string };
	sessionMode: AgentSessionMode;
	/** Task messages this recipient has not answered yet. The turn carries them, then they clear. */
	priorOutboundMessages?: string[];
}

/**
 * Detects `/new` for adapters that deliver it as plain text rather than a
 * slash command (i.e. everything but Telegram — see the `onSlashCommand`
 * registration). Only treated as the reset command alone: a `/new`
 * sent together with an attachment falls through to a normal turn instead
 * of silently dropping the attachment along with the reset. Returns
 * whether the caller must reset the session instead of running a turn.
 */
function isResetCommand(inbound: InboundMessage): boolean {
	return inbound.text.toLowerCase() === RESET_SESSION_COMMAND && inbound.attachments.length === 0;
}

interface InboundOptions {
	isNewMention: boolean;
	inSubscribedThread?: boolean;
	/** False when `/new` must not reset the session from this message. */
	allowReset?: boolean;
}

function buildModelMessage(
	labelledText: string,
	bridgeExecutionContext: BridgeExecutionContext,
	priorOutboundMessages: string[] = [],
): string {
	const modelContext: string[] = [];
	if (priorOutboundMessages.length > 0) {
		modelContext.push(
			`A task sent this user the following message(s) before they replied:\n${priorOutboundMessages.join('\n---\n')}`,
		);
	}
	if (bridgeExecutionContext.historyContext) {
		modelContext.push(bridgeExecutionContext.historyContext);
	}
	if (bridgeExecutionContext.platformMessage) {
		modelContext.push(formatPlatformMessageContext(bridgeExecutionContext.platformMessage));
	}
	modelContext.push(
		bridgeExecutionContext.platformMessage
			? `The actual user message follows.\n${labelledText}`
			: labelledText,
	);
	return modelContext.join('\n\n');
}

interface AgentExecutor extends Pick<AgentExecutionOrchestratorService, 'resumeForChat'> {
	getSessionMode?(threadId: string): Promise<AgentSessionMode>;

	executeForChatPublished(
		config: Omit<ExecuteForChatPublishedConfig, 'memory'> & {
			memory: { threadId: InternalThread; resourceId: string };
		},
	): AsyncGenerator<AgentExecutionStreamChunk>;

	/** An open approval prevents automatic session rotation. */
	findOpenSuspension?(config: {
		agentId: string;
		threadId: string;
	}): Promise<OpenSuspension | null>;

	/** Optional: a caller that cannot look checkpoints up simply skips the gate. */
	isResumable?(config: { agentId: string; runId: string }): Promise<boolean>;

	/** The agent thread and earlier tool results of a suspended run. */
	getSuspendedRun?(config: {
		agentId: string;
		runId: string;
	}): Promise<{
		threadId: string;
		toolResults: EarlierToolResult[];
		backgroundApproval?: true;
	} | null>;
}

/** An open checkpoint prevents automatic session rotation. */
interface OpenSuspension {
	suspendPayload?: unknown;
}

/** The stop can arrive wrapped by the agent runtime, so follow the causes. */
function isInterruptedError(error: unknown): boolean {
	for (let current = error, depth = 0; current && depth < 5; depth++) {
		if (current instanceof AgentExecutionInterruptedError) return true;
		current = current instanceof Error ? current.cause : undefined;
	}
	return false;
}

export const INTERRUPTED_REPLY_TEXT =
	'⚠️ Your request stopped before the agent could reply. Please send it again.';

function errorText(error: unknown): string {
	if (isInterruptedError(error)) return INTERRUPTED_REPLY_TEXT;
	const rateLimitMessage = rateLimitMessageFromError(error);
	if (rateLimitMessage !== undefined) return `⚠️ ${rateLimitMessage}`;
	if (isAttachmentValidationError(error)) {
		return '⚠️ The model rejected an attachment. Resend your message without attachments, or try a different file.';
	}
	if (
		isRecord(error) &&
		typeof error.message === 'string' &&
		error.message.includes('Output blocked by content filtering policy')
	) {
		return `⚠️ ${error.message}`;
	}
	if (error instanceof UserError) {
		return `⚠️ This agent is misconfigured: ${error.message} An agent owner has to fix this in n8n.`;
	}
	if (error instanceof ReplyDeliveryError) {
		return "⚠️ The agent's reply couldn't be posted here in full. Please try again.";
	}
	return '⚠️ Something went wrong while processing your request. Please try again.';
}

/**
 * Bridges Chat SDK events to the agent execution pipeline.
 *
 * Registers these handlers on a Chat SDK `Bot` instance:
 * 1. `onNewMention` — new @mentions and DMs → subscribe + enqueue
 * 2. `onSubscribedMessage` — follow-up messages in subscribed threads
 * 3. `onNewMessage` — every other message, only for platforms that implement
 *    `shouldHandleUnmentionedMessage`
 * 4. `onAction` — button clicks for HITL resume flow
 * 5. `onSlashCommand` — /new session reset for adapters that never deliver a
 *    leading "/" as a plain message (e.g. Telegram)
 * 6. `onMessageUpdated` — only for platforms that set `botMessageSettleMs`:
 *    edits to another bot's held message, so the agent answers the finished
 *    reply rather than its first streamed chunk
 *
 * Stream consumption has two strategies, selected per integration via the
 * `disableStreaming` flag on `AgentChatIntegration`:
 *   • streaming (default, e.g. Slack): text deltas are piped as an
 *     AsyncIterable<string> into `thread.post()` so Chat SDK can render
 *     incrementally (post-and-edit).
 *   • buffered (Telegram): deltas accumulate into a string and are posted as
 *     a single message per flush event, so the platform adapter only ever
 *     sees well-formed Markdown (streaming edits ship half-formed markup).
 *
 * In both strategies, non-text chunks (`tool-call-suspended`, `message`,
 * `error`) flush any pending text before being handled, preserving ordering.
 */
export class AgentChatBridge {
	/** Store for shortening callback data on platforms with size limits (Telegram) */
	private readonly callbackStore?: CallbackStore;

	/** Resolved integration for this platform (may be undefined for unknown types). */
	private readonly integrationImpl: AgentChatIntegration | undefined;

	private readonly messageContextBridge: AgentChatMessageContextBridge;

	private readonly streamConsumer: AgentChatStreamConsumer;

	private readonly hitlResumeHandler: AgentChatHitlResumeHandler;

	/** Holds other bots' streamed messages until their edits stop (platform opt-in). */
	private readonly botMessageSettler?: BotMessageSettler;

	constructor(
		private readonly chat: Chat,
		private readonly agentId: string,
		private readonly agentService: AgentExecutor,
		private readonly componentMapper: ComponentMapper,
		private readonly logger: Logger,
		private readonly n8nProjectId: string,
		private readonly integration: AgentIntegrationConfig,
		messageContextStore?: IntegrationMessageContextService,
		private readonly attachmentService?: AgentChatAttachmentService,
		private readonly messageQueue: AgentMessageQueueService = Container.get(
			AgentMessageQueueService,
		),
		private readonly loadCurrentConnection?: () => Promise<AgentIntegrationConfig | undefined>,
	) {
		this.integrationImpl = Container.get(ChatIntegrationRegistry).get(integration.type);
		this.messageContextBridge = new AgentChatMessageContextBridge(
			messageContextStore,
			integration,
			agentId,
			logger,
		);
		if (this.integrationImpl?.needsShortCallbackData) {
			this.callbackStore = new CallbackStore(
				Container.get(CacheService),
				Container.get(LockService),
				`${agentId}:${integration.type}:${integration.credentialId}`,
			);
		}
		const disableStreaming = this.integrationImpl?.disableStreaming ?? false;
		// Matches this platform's action tool names as generated by
		// getIntegrationToolConnectionDescriptors: `${type}_action`,
		// `${type}_2_action`, … for additional connections of the same type.
		const actionToolNamePattern = new RegExp(`^${integration.type}(_\\d+)?_action$`);
		this.streamConsumer = new AgentChatStreamConsumer({
			disableStreaming,
			singleStreamedRunPerTurn: this.integrationImpl?.singleStreamedRunPerTurn,
			maxMessageLength: this.integrationImpl?.maxMessageLength,
			logger: this.logger,
			postErrorToThread: this.postErrorToThread.bind(this),
			handleSuspension: this.handleSuspension.bind(this),
			handleMessage: this.handleMessage.bind(this),
			isIntegrationActionTool: (toolName) =>
				actionToolNamePattern.test(toolName) ||
				(this.integrationImpl?.conversationTools.some((name) => name === toolName) ?? false),
			postReplyFiles: async (thread, { fileIds, caption, agentThreadId, onPosted }) =>
				await Container.get(AgentOutboundFiles).postReplyFiles(thread, integration.type, {
					fileIds,
					caption,
					onPosted,
					scope: { projectId: n8nProjectId, threadId: agentThreadId },
				}),
		});
		this.hitlResumeHandler = new AgentChatHitlResumeHandler({
			agentId,
			projectId: n8nProjectId,
			integration,
			agentService,
			logger,
			callbackStore: this.callbackStore,
			claimAction: this.integrationImpl?.claimAction?.bind(this.integrationImpl),
			deleteActionMessageBeforeResume:
				this.integrationImpl?.deleteActionMessageBeforeResume ?? true,
			formatActionDecisionMessage: (params) =>
				this.integrationImpl?.formatActionDecisionMessage?.(params),
			settleActionMessage: this.integrationImpl?.settleActionMessage?.bind(this.integrationImpl),
			resolvePlatformThreadId: this.resolvePlatformThreadId.bind(this),
			toAgentThreadId: this.toAgentThreadId.bind(this),
			getPlatformAgentContext: this.getPlatformAgentContext.bind(this),
			messageContextBridge: this.messageContextBridge,
			streamConsumer: this.streamConsumer,
			createResumeExecutionContext: async (thread) => {
				const params = {
					chat: this.chat,
					thread,
					logger: this.logger,
					agentId: this.agentId,
					integration: this.integration,
				};
				const resumeExecutionContext =
					await this.integrationImpl?.createResumeExecutionContext?.(params);
				if (resumeExecutionContext) return resumeExecutionContext;
				return {};
			},
		});
		const botMessageSettleMs = this.integrationImpl?.botMessageSettleMs;
		if (botMessageSettleMs !== undefined) {
			this.botMessageSettler = new BotMessageSettler(botMessageSettleMs);
		}
		this.registerHandlers();
	}

	// ---------------------------------------------------------------------------
	// Static factory
	// ---------------------------------------------------------------------------

	static create(
		chat: Chat,
		agentId: string,
		agentService: AgentExecutionOrchestratorService,
		componentMapper: ComponentMapper,
		logger: Logger,
		n8nProjectId: string,
		integration: AgentIntegrationConfig,
	): AgentChatBridge {
		const agentExecutor: AgentExecutor = {
			getSessionMode: async (threadId) => await agentService.getSessionMode(threadId),
			async *executeForChatPublished({
				memory,
				agentId: aid,
				message,
				modelMessage,
				author,
				attachments,
				integrationType,
				sandboxPrincipalHash,
				messageContext,
				contextConversation,
				episodicScope,
				sessionMode,
				admittedExecution,
				abortSignal,
			}) {
				yield* agentService.executeForChatPublished({
					agentId: aid,
					projectId: n8nProjectId,
					message,
					modelMessage,
					author,
					attachments,
					memory: {
						threadId: memory.threadId.id,
						resourceId: memory.resourceId,
						...(memory.resourceId !== undefined && {
							resourceId: memory.resourceId,
						}),
					},
					integrationType,
					sandboxPrincipalHash,
					messageContext,
					contextConversation,
					episodicScope,
					sessionMode,
					admittedExecution,
					abortSignal,
				});
			},
			async *resumeForChat(config) {
				yield* agentService.resumeForChat(config);
			},
			async findOpenSuspension({ agentId: aid, threadId }) {
				const { suspendedCheckpoint } = await Container.get(AgentConversationStateService).inspect(
					aid,
					threadId,
				);
				if (!suspendedCheckpoint) return null;
				const suspended = Object.values(suspendedCheckpoint.pendingToolCalls ?? {}).find(
					(toolCall) => toolCall.suspended,
				);
				return suspended ? { suspendPayload: suspended.suspendPayload } : null;
			},
			async isResumable({ agentId: aid, runId }) {
				return await Container.get(AgentConversationStateService).isResumable(aid, runId);
			},
			async getSuspendedRun({ agentId: aid, runId }) {
				return await Container.get(AgentConversationStateService).getSuspendedRun(aid, runId);
			},
		};
		return new AgentChatBridge(
			chat,
			agentId,
			agentExecutor,
			componentMapper,
			logger,
			n8nProjectId,
			integration,
			Container.get(IntegrationMessageContextService),
			Container.get(AgentChatAttachmentService),
			undefined,
			async () =>
				await Container.get(AgentMessageQueueRepository).findPublishedConnection(
					agentId,
					n8nProjectId,
					integration.type,
					integration.credentialId,
				),
		);
	}

	// ---------------------------------------------------------------------------
	// Handler registration
	// ---------------------------------------------------------------------------

	private registerHandlers(): void {
		this.chat.onNewMention(async (thread, inbound) => {
			try {
				// Track bot edits before fetching access settings so early edits are not lost.
				const message = await this.settleBotMessage(inbound);
				if (!message) return;
				const settings = await this.loadAccessSettings();
				if (!settings) return;
				if (
					!(await this.canUserAccess(message.author, message.raw, thread.id, thread, { settings }))
				)
					return;
				const anchoredThread = this.anchorInboundThread(thread, message);
				const shouldSubscribe =
					this.integrationImpl?.shouldSubscribeToNewMention?.({
						thread,
						message,
						integration: settings,
					}) ?? true;
				if (shouldSubscribe) {
					await anchoredThread.subscribe();
				}
				await this.handleInboundMessage(anchoredThread, message, { isNewMention: true });
			} catch (error) {
				await this.postErrorToThread(thread, error);
			}
		});

		this.chat.onSubscribedMessage(async (thread, message) => {
			await this.handleFollowUp(thread, message, { inSubscribedThread: true });
		});

		if (this.integrationImpl?.shouldHandleUnmentionedMessage) {
			// No subscribe: a later message is routed here again, so the platform
			// decides each time, and turning read-all off takes effect at once.
			this.chat.onNewMessage(/[\s\S]*/, async (thread, message) => {
				await this.handleFollowUp(thread, message, { inSubscribedThread: false });
			});
		}

		if (this.botMessageSettler) {
			const settler = this.botMessageSettler;
			// Edits reach a held message here. They never start a turn of their own.
			this.chat.onMessageUpdated(async (_thread, message) => {
				settler.update(message);
			});
		}

		this.chat.onAction(async (event) => {
			try {
				// Reviewers need not be on the chat allowlist. `respond` verifies the signed
				// callback and the configured recipient.
				if (event.actionId.startsWith(HITL_CALLBACK_PREFIX)) {
					const { AgentChannelHitlService } = await import(
						'../approval/agent-channel-hitl.service.js'
					);
					const decision = await Container.get(AgentChannelHitlService).respond(
						this.agentId,
						this.n8nProjectId,
						this.integration,
						event,
					);
					if (decision === 'unavailable') {
						if (event.thread)
							await postToUserOrThread(
								event.thread,
								event.user,
								'This approval request is no longer available or has already been handled',
							);
					} else await this.hitlResumeHandler.settleApprovalAction(event, decision);
					return;
				}
				if (!(await this.canUserAccess(event.user, event.raw, event.threadId, event.thread)))
					return;
				await this.hitlResumeHandler.handleAction(event);
			} catch (error) {
				await this.postErrorToThread(event.thread, error);
			}
		});

		// Some adapters (e.g. Telegram) parse a leading "/" as a native slash
		// command and never deliver it to onNewMention/onSubscribedMessage —
		// intercept it here so /new still resets the session on those platforms.
		// Unlike the plain-text path, this resolves the thread straight from the
		// event's channel id, bypassing anchorInboundThread's re-anchoring — a
		// no-op today since Telegram (the only adapter that fires this) has no
		// messageThreadId override, but worth revisiting for a future adapter
		// that has both.
		this.chat.onSlashCommand(RESET_SESSION_COMMAND, async (event) => {
			const thread = this.chat.thread(event.channel.id);
			try {
				if (!(await this.canUserAccess(event.user, event.raw, thread.id, thread))) return;
				await this.resetSession(thread);
			} catch (error) {
				await this.postErrorToThread(thread, error);
			}
		});
	}

	/**
	 * A message that is not a new mention. Without a mention the platform's hook
	 * decides; platforms without one accept every message they deliver.
	 */
	private async handleFollowUp(
		thread: Thread,
		inbound: Message,
		{ inSubscribedThread }: { inSubscribedThread: boolean },
	): Promise<void> {
		const unaddressed =
			!inbound.isMention && this.integrationImpl?.shouldHandleUnmentionedMessage !== undefined;
		try {
			// Track bot edits before fetching access settings so early edits are not lost.
			const message = await this.settleBotMessage(inbound);
			if (!message) return;
			const settings = await this.loadAccessSettings();
			if (!settings) return;
			if (
				unaddressed &&
				!this.integrationImpl?.shouldHandleUnmentionedMessage?.({
					thread,
					message,
					integration: settings,
				})
			) {
				return;
			}
			const wouldRespond =
				this.integrationImpl?.shouldHandleInboundMessage?.({
					message,
					integration: settings,
				}) !== false;
			if (!wouldRespond) return;
			const addressed =
				message.isMention === true ||
				this.integrationImpl?.getReplyExpectation?.({
					message,
					isNewMention: false,
					platformAgentContext: this.getPlatformAgentContext(),
				}) === 'required';
			const allowed = await this.canUserAccess(message.author, message.raw, thread.id, thread, {
				settings,
				notify: addressed,
			});
			if (!allowed) {
				if (
					inSubscribedThread &&
					this.integrationImpl?.shouldSubscribeToNewMention?.({
						thread,
						message,
						integration: settings,
					}) === false
				) {
					await thread.unsubscribe?.();
				}
				return;
			}
			const anchoredThread = this.anchorInboundThread(thread, message);
			await this.handleInboundMessage(anchoredThread, message, {
				isNewMention: false,
				inSubscribedThread,
				// Anyone in a read-all conversation could otherwise reset its session.
				allowReset: !unaddressed,
			});
		} catch (error) {
			if (!unaddressed) {
				await this.postErrorToThread(thread, error);
				return;
			}
			// Nobody asked the agent here, so an error post would be noise.
			this.logger.warn('Failed to handle an un-mentioned message', {
				agentId: this.agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * Another bot's message, once the bot stops editing it. Other messages pass
	 * through at once. `undefined` when the connection closed while it was held.
	 */
	private async settleBotMessage(message: Message): Promise<Message | undefined> {
		if (!this.botMessageSettler || message.author.isBot !== true || message.author.isMe) {
			return message;
		}
		const latest = await this.botMessageSettler.settle(message);
		// The edit event lacks fields the first post carried (workspace id,
		// mention detection), so only its content is taken.
		return latest && withEditedContent(message, latest);
	}

	/** Releases what this bridge holds in memory. Called when the connection closes. */
	dispose(): void {
		this.botMessageSettler?.dispose();
	}

	private async loadAccessSettings(): Promise<AgentIntegrationConfig | undefined> {
		try {
			return this.integrationImpl?.chatAccess?.refreshSettings && this.loadCurrentConnection
				? await this.loadCurrentConnection()
				: this.integration;
		} catch (error) {
			this.logger.warn('Failed to load agent chat access settings', {
				agentId: this.agentId,
				error,
			});
			return undefined;
		}
	}

	private async canUserAccess(
		author: Author,
		raw: unknown,
		threadId: string,
		thread: Thread<unknown, unknown> | null,
		options?: { settings?: AgentIntegrationConfig; notify?: boolean },
	): Promise<boolean> {
		const settings = options?.settings ?? (await this.loadAccessSettings());
		if (!settings) return false;
		const allowed =
			this.integrationImpl?.isUserAllowed?.(
				author,
				settings,
				this.integrationImpl.verifiedSender?.(raw),
				{ threadId, raw },
			) ?? true;
		if (!allowed && thread && options?.notify !== false)
			await this.postAccessDenied(thread, author);
		return allowed;
	}

	private async postAccessDenied(thread: Thread<unknown, unknown>, author: Author): Promise<void> {
		const access = this.integrationImpl?.chatAccess;
		if (!access?.notifyOnDenial) return;
		const isOneToOne = access.isOneToOneThread?.(thread.id) === true;
		if (!isOneToOne) {
			try {
				if (await thread.postEphemeral(author, CHAT_ACCESS_DENIED_NOTICE, { fallbackToDM: false }))
					return;
			} catch {
				// If the channel rejects the ephemeral reply, try a direct message instead.
			}
		}
		try {
			const dm = isOneToOne ? thread : await this.chat.openDM(author);
			await dm.post(CHAT_ACCESS_DENIED_NOTICE);
		} catch (error) {
			this.logger.warn('Failed to send a private chat access notice', {
				agentId: this.agentId,
				error,
			});
		}
	}

	/**
	 * Re-anchor an inbound conversation at the message's own thread on platforms
	 * where a top-level post arrives through the channel-level pseudo-thread
	 * (e.g. a Slack channel message). Conversation-scoped DMs and group DMs stay
	 * on their inbound thread so Agent-view chat remains one session.
	 */
	private anchorInboundThread(thread: Thread, message: Message): Thread {
		const anchored = this.integrationImpl?.messageThreadId?.(
			{ id: message.id, threadId: thread.id, raw: message.raw },
			{ inbound: true },
		);
		return anchored ? this.chat.thread(anchored) : thread;
	}

	// ---------------------------------------------------------------------------
	// Thread ID resolution — single place to apply per-platform formatting
	// ---------------------------------------------------------------------------

	/**
	 * Resume a server-side trigger in the checkpoint's reply destination.
	 * Older checkpoints can fall back to the stored agent thread ID.
	 */
	async resumeInAgentThread(
		agentThreadId: string,
		runId: string,
		toolCallId: string,
		resumeData: unknown,
		context?: { messageContext: IntegrationMessageContext | null; allowLegacyThreadId: boolean },
	): Promise<void> {
		const target = context?.messageContext?.replyTarget ?? context?.messageContext?.target;
		if (context && !target?.threadId && !context.allowLegacyThreadId) {
			this.logger.warn('Agent resume has no reply destination', { agentId: this.agentId, runId });
			return;
		}
		const prefix = `${this.agentId}:`;
		const withoutAgentPrefix = agentThreadId.startsWith(prefix)
			? agentThreadId.slice(prefix.length)
			: agentThreadId;
		// A rotated session appends "#<generation>" to the agent thread id (see
		// resolveActiveSessionId); that bookkeeping is bridge-only and was never
		// part of the platform's own thread id, so strip it before reconstructing
		// the SDK thread — every formatThreadId.toSdk (or its identity fallback)
		// expects the real platform id only.
		const platformThreadId = withoutAgentPrefix.replace(SESSION_GENERATION_SUFFIX_RE, '');
		const sdkThreadId =
			target?.threadId ??
			this.integrationImpl?.formatThreadId?.toSdk(platformThreadId) ??
			platformThreadId;

		await this.hitlResumeHandler.executeResume(
			this.chat.thread(sdkThreadId),
			runId,
			toolCallId,
			resumeData,
			{
				...(context ? { messageContext: context.messageContext } : {}),
				// Nobody clicked, so this must not speak to them. It only keeps a
				// card the resumed turn raises addressed to the person whose
				// conversation it belongs to.
				...(context?.messageContext?.interactingUserId
					? { cardRecipientId: context.messageContext.interactingUserId }
					: {}),
			},
		);
	}

	async deliverWakeResponse(
		threadId: string,
		chunks: AgentExecutionStreamChunk[],
		cardRecipientId?: string,
		agentThreadId?: string,
	): Promise<void> {
		await this.streamConsumer.consume(
			(async function* () {
				yield* chunks;
			})(),
			this.chat.thread(threadId),
			{
				throwOnDeliveryError: true,
				...(cardRecipientId ? { actingUserId: cardRecipientId } : {}),
				...(agentThreadId ? { agentThreadId } : {}),
			},
		);
	}

	/** Tell the platform user that a turn stopped and its reply will not come. */
	async deliverInterruptedNotice(threadId: string): Promise<void> {
		await this.chat.thread(threadId).post(INTERRUPTED_REPLY_TEXT);
	}

	async deliverBackgroundApproval(
		threadId: string,
		{
			jobId,
			title,
			token,
			toolCall,
		}: {
			jobId: string;
			title: string;
			token: string;
			toolCall: Extract<StreamChunk, { type: 'tool-call-suspended' }>;
		},
	): Promise<void> {
		const payload = buildSuspendCardPayload(toolCall.suspendPayload);
		if (!payload) throw new UserError('This background approval cannot be displayed');
		const card = await this.componentMapper.toCard(
			{ ...payload, title: `${title}: Approval required` },
			toolCall.runId,
			toolCall.toolCallId,
			toolCall.resumeSchema,
			async (_actionId, value) => {
				const response = APPROVAL_RESUME_SCHEMA.safeParse(JSON.parse(value));
				if (!response.success) {
					throw new UserError('Invalid background approval response');
				}
				let decision = response.data.approved ? '1' : '0';
				if (response.data.approved && response.data.scope === 'session') decision = 's';
				// The durable checkpoint resolves this 64-byte callback after a restart.
				return { id: `bg:${jobId}:${token}:${decision}`, value: '' };
			},
			this.integration.type,
		);
		await this.chat.thread(threadId).post({ card });
	}

	private resolvePlatformThreadId(thread: Thread<unknown, unknown>) {
		return this.integrationImpl?.formatThreadId?.fromSdk(thread) ?? thread.id;
	}

	private toAgentThreadId(platformThreadId: string) {
		return toInternalThreadId(`${this.agentId}:${platformThreadId}`);
	}

	/** The agent-prefixed thread id `thread` resolves to, before any session rotation. */
	private baseThreadId(thread: Thread): string {
		return this.toAgentThreadId(this.resolvePlatformThreadId(thread)).id;
	}

	/**
	 * Resolves the thread to run this message in, applying the channel's
	 * configured idle-timeout session rotation (`/new` is handled separately —
	 * see {@link resetSession} — before this is ever called).
	 */
	private async resolveActiveThreadId(thread: Thread): Promise<InternalThread> {
		const baseId = this.baseThreadId(thread);
		// `null` is a documented, explicit opt-out distinct from `undefined`
		// (unset) — only fall back to the integration's default when the setting
		// was never configured at all, not when it was deliberately disabled.
		// Some integration types (see `AgentIntegrationConfig`) carry no
		// `settings` field at all, or settings without an idle timeout, hence
		// the `in` checks before reading it.
		const configuredIdleTimeoutMinutes =
			'settings' in this.integration &&
			this.integration.settings &&
			'sessionIdleTimeoutMinutes' in this.integration.settings
				? this.integration.settings.sessionIdleTimeoutMinutes
				: undefined;
		const idleTimeoutMinutes =
			configuredIdleTimeoutMinutes !== undefined
				? configuredIdleTimeoutMinutes
				: (this.integrationImpl?.defaultSessionIdleTimeoutMinutes ?? null);
		const id = await this.withSessionLock(
			baseId,
			async () => await this.computeGeneration(baseId, false, idleTimeoutMinutes),
		);
		return toInternalThreadId(id);
	}

	/**
	 * Rotates to a brand-new session for `thread` and confirms it there.
	 * Unbinding a task-run session (see {@link resolveSession} in
	 * `resolveTurnSession`) and rotating the generation happen inside the same
	 * critical section, in that order, as one unit:
	 * - Same critical section: splitting them would let a concurrent message
	 *   land in between and read the just-rotated generation while the old
	 *   binding is still in place (or the reverse), running against the
	 *   task's old memory either way.
	 * - Unbind first: nothing here swallows its error, so a failed unbind
	 *   aborts before the generation is touched, and propagates to the caller's
	 *   existing catch instead of confirming success. The two stores are not
	 *   atomic, so the opposite failure — a rotation that fails after the
	 *   unbind landed — leaves the thread unbound but unrotated: a normal turn
	 *   on the base session (the state `clearSessionBindings` also produces),
	 *   never a redirect into the task's memory, and the error reply asks for a
	 *   retry, which is idempotent. The reverse order fails worse, still
	 *   redirecting into the task's old memory after reporting the error.
	 */
	private async resetSession(thread: Thread): Promise<void> {
		const baseId = this.baseThreadId(thread);
		await this.withSessionLock(baseId, async () => {
			await this.messageContextBridge.unbindSession(baseId);
			await this.computeGeneration(baseId, true, null);
		});
		await thread.post('🔄 Started a new session.');
	}

	/**
	 * Runs `fn` while holding the per-thread session lock for `baseId`. Every
	 * read and write of that thread's rotation/binding state must happen
	 * inside this — the lock is what makes an explicit `/new` and a
	 * concurrent idle-triggered rotation (or unbind) mutually exclusive
	 * instead of racing on stale reads.
	 */
	private async withSessionLock<T>(baseId: string, fn: () => Promise<T>): Promise<T> {
		return await Container.get(LockService).withLease(
			LockNamespace.KNOWN_LOCKS,
			this.sessionLockKey(baseId),
			fn,
		);
	}

	/**
	 * Resolves the currently active generation for `baseId`, rotating to a new
	 * one when `forceRotate` is set (an explicit `/new`) or the channel's
	 * configured idle timeout has elapsed since the last message on it. The
	 * generation pointer lives in the database, keyed by `baseId` and not by a
	 * session's thread row, so it survives restarts and session deletion, and a
	 * `/new` reset — which never runs an agent turn — still takes effect on the
	 * very next unrelated message. Must be called from inside
	 * {@link withSessionLock} for `baseId` — see there for why.
	 *
	 * An idle-elapsed thread that still has a run parked on it is never
	 * rotated: the suspension is keyed on the exact thread id, so rotating
	 * away would silently orphan it (never resumed) instead of letting the
	 * user's reply resolve it. `/new` overrides this — abandoning a pending
	 * suspension is the user's own explicit call there.
	 */
	private async computeGeneration(
		baseId: string,
		forceRotate: boolean,
		idleTimeoutMinutes: number | null,
	): Promise<string> {
		const resources = Container.get(AgentResourceRepository);
		const state = await resources.findChatSessionGeneration(baseId);
		if (!forceRotate && !state && !idleTimeoutMinutes) return baseId;

		const now = Date.now();
		const currentGeneration = state?.generation ?? 0;
		const idleExpired =
			!forceRotate &&
			idleTimeoutMinutes !== null &&
			state !== null &&
			now - state.lastActivityAt > idleTimeoutMinutes * 60_000;
		const currentId = currentGeneration === 0 ? baseId : `${baseId}#${currentGeneration}`;
		const rotate = forceRotate || (idleExpired && !(await this.hasOpenSuspension(currentId)));
		const generation = rotate ? currentGeneration + 1 : currentGeneration;

		// Only persist when it matters: a rotation just happened (so the next
		// call sees it), or the idle timeout is actively configured (so
		// lastActivityAt keeps sliding forward for the *next* expiry check).
		// Otherwise this thread has never been touched by either mechanism, or
		// the timeout was turned off after an earlier reset — nothing to track.
		if (rotate || idleTimeoutMinutes !== null) {
			await resources.saveChatSessionGeneration(baseId, { generation, lastActivityAt: now });
		}
		return generation === 0 ? baseId : `${baseId}#${generation}`;
	}

	private async hasOpenSuspension(threadId: string): Promise<boolean> {
		const open = await this.agentService.findOpenSuspension?.({ agentId: this.agentId, threadId });
		return open !== null && open !== undefined;
	}

	private sessionLockKey(baseId: string): string {
		return `${SESSION_LOCK_KEY_PREFIX}:${baseId}`;
	}

	/**
	 * Returns a callback shortener function for platforms with short callback
	 * data limits (Telegram). Returns undefined for other platforms.
	 */
	getShortenCallback(metadata?: CallbackMetadata): ShortenCallback | undefined {
		if (!this.callbackStore) return undefined;
		const store = this.callbackStore;
		return async (actionId: string, value: string, label?: string) => {
			const key = await store.store(actionId, value, {
				...metadata,
				...(label !== undefined ? { label } : {}),
			});
			return { id: key, value: '' };
		};
	}

	// ---------------------------------------------------------------------------
	// Core execution pipeline
	// ---------------------------------------------------------------------------

	private async handleInboundMessage(
		thread: Thread,
		message: Message,
		options: InboundOptions,
	): Promise<void> {
		if (
			this.integrationImpl?.shouldHandleInboundMessage?.({
				message,
				integration: this.integration,
			}) === false
		) {
			return;
		}
		const inbound = await this.readInboundMessage(thread, message);
		if (!inbound) return;
		if (isResetCommand(inbound)) {
			if (options.allowReset !== false) await this.resetSession(thread);
			return;
		}
		await this.runTurn(thread, message, inbound, options);
	}

	private async readInboundMessage(
		thread: Thread,
		message: Message,
	): Promise<InboundMessage | null> {
		const platformAgentContext = this.getPlatformAgentContext();
		const text = this.prepareInboundText(
			await getInboundMessageText(message, { preserveCode: this.integration.type === 'slack' }),
			platformAgentContext,
		).trim();
		// `?? []` guards rehydrated/serialized messages that predate the field.
		const attachments = [
			...(message.attachments ?? []),
			...(await this.fetchInboundAttachments(thread, message)),
		];
		if (!text && attachments.length === 0) return null;
		return { text, attachments };
	}

	/**
	 * A failed lookup drops only the extra files: a message with text is still answered.
	 * It is only logged: the activity does not say whether the message has files
	 * (a Teams channel message carries no sign of them), so a note to the agent
	 * would appear on every message, not only on one whose files were lost.
	 */
	private async fetchInboundAttachments(thread: Thread, message: Message): Promise<Attachment[]> {
		try {
			return (await this.integrationImpl?.fetchInboundAttachments?.({ thread, message })) ?? [];
		} catch (error) {
			this.logger.warn('[AgentChatBridge] Failed to look up message attachments', {
				agentId: this.agentId,
				error: error instanceof Error ? error.message : String(error),
			});
			return [];
		}
	}

	private async runTurn(
		thread: Thread,
		message: Message,
		inbound: InboundMessage,
		options: InboundOptions,
	): Promise<void> {
		const platformAgentContext = this.getPlatformAgentContext();
		const failedSendOrigin = await this.resolveFailedSendOrigin(thread, message);
		const failedSendReport = this.integrationImpl?.getFailedSendReport?.(message);
		// Only a task run can take the report as its next turn. A chat gets it as
		// a queued chat message instead.
		if (
			failedSendOrigin &&
			failedSendReport &&
			!isTaskRunMemoryResourceId(failedSendOrigin.resourceId)
		) {
			await this.enqueueChatFailureReport(failedSendOrigin, failedSendReport);
			return;
		}
		const session = await this.resolveTurnSession(thread, message);
		const { attachments, attachmentNotes } = await this.storeInboundAttachments(
			inbound.attachments,
			session.memory.threadId.id,
			session.memory.resourceId,
		);
		await this.enqueueTurn({
			thread,
			message,
			text: inbound.text,
			session,
			attachments,
			attachmentNotes,
			isNewMention: options.isNewMention,
			inSubscribedThread: options.inSubscribedThread === true,
			platformAgentContext,
		});
	}

	/** The session that sent the message a failed-send report is about. */
	private async resolveFailedSendOrigin(thread: Thread, message: Message) {
		const report = this.integrationImpl?.getFailedSendReport?.(message);
		if (!report) return null;
		return await this.messageContextBridge.resolveSentMessage(
			this.baseThreadId(thread),
			report.messageId,
		);
	}

	/**
	 * A chat shows only its own turns. The report goes into the chat as a queued
	 * message, so the agent tells the person and can send a template.
	 */
	private async enqueueChatFailureReport(
		origin: SessionBinding,
		report: { messageId: string; chatNotice: string },
	): Promise<void> {
		const draftUserId = userIdFromDraftChatMemoryResourceId(origin.resourceId);
		const userId = draftUserId ?? userIdFromProductionChatMemoryResourceId(origin.resourceId);
		if (!userId) {
			this.logger.warn('[AgentChatBridge] A failed-send report has no chat to go to', {
				agentId: this.agentId,
				threadId: origin.threadId,
			});
			return;
		}
		try {
			await this.messageQueue.enqueue({
				agentId: this.agentId,
				projectId: this.n8nProjectId,
				threadId: origin.threadId,
				sessionMode: 'existing',
				source: draftUserId ? 'chat' : N8N_CHAT_PRODUCTION_SOURCE,
				payload: {
					kind: draftUserId ? 'preview' : 'n8n_chat',
					message: report.chatNotice,
					messageId: `delivery-failed:${report.messageId}`,
					userId,
					resourceId: origin.resourceId,
				},
			});
		} catch (error) {
			// The customer thread cannot take an error post, so a failure stays in the log.
			this.logger.warn('[AgentChatBridge] Failed to queue a failed-send report for a chat', {
				agentId: this.agentId,
				threadId: origin.threadId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	private async resolveTurnSession(thread: Thread, message: Message): Promise<TurnSession> {
		const activeThreadId = await this.resolveActiveThreadId(thread);
		const resourceId = integrationMemoryResourceId(this.integration.type, message.author.userId);
		// If this thread was established by an outbound task send, continue that
		// task's session instead of starting a fresh one. Attachments are stored
		// on the execution thread so file-store hydration (scoped to
		// persistence.threadId) can load them. The Slack reply thread is unchanged.
		// The binding is always keyed by the base (pre-rotation) thread id — it's
		// written by an outbound send that has no notion of session rotation —
		// so it has to be looked up the same way, not by whatever generation is
		// currently active.
		// A failed-send report goes to the session that sent the message, which
		// is not always the one the thread is bound to.
		const failedSendOrigin = await this.resolveFailedSendOrigin(thread, message);
		if (failedSendOrigin) {
			return {
				activeThreadId,
				memory: {
					threadId: toInternalThreadId(failedSendOrigin.threadId),
					resourceId: failedSendOrigin.resourceId,
				},
				sessionMode: 'existing',
			};
		}
		const replyScope = await this.messageContextBridge.resolveSessionReplyScope(
			this.baseThreadId(thread),
		);
		// A task that messaged several recipients keeps one memory for all of them.
		// A reply then runs in its own session, so it cannot see what the task sent
		// to the others. Only the messages sent to this recipient are carried over.
		if (replyScope && !replyScope.sharedWithOtherRecipients) {
			return {
				activeThreadId,
				memory: {
					threadId: toInternalThreadId(replyScope.binding.threadId),
					resourceId: replyScope.binding.resourceId,
				},
				sessionMode: 'existing',
				priorOutboundMessages: replyScope.outboundMessages,
			};
		}
		const sessionMode = (await this.agentService.getSessionMode?.(activeThreadId.id)) ?? 'new';
		if (replyScope) {
			return {
				activeThreadId,
				memory: { threadId: activeThreadId, resourceId },
				sessionMode,
				priorOutboundMessages: replyScope.outboundMessages,
			};
		}
		return {
			activeThreadId,
			memory: { threadId: activeThreadId, resourceId },
			sessionMode,
		};
	}

	private async enqueueTurn({
		thread,
		message,
		text,
		session,
		attachments,
		attachmentNotes,
		isNewMention,
		inSubscribedThread,
		platformAgentContext,
	}: {
		thread: Thread;
		message: Message;
		text: string;
		session: TurnSession;
		attachments: StoredAttachmentRef[];
		attachmentNotes: string[];
		isNewMention: boolean;
		inSubscribedThread: boolean;
		platformAgentContext: PlatformAgentContext;
	}): Promise<void> {
		const replyExpectation =
			this.integrationImpl?.getReplyExpectation?.({
				message,
				isNewMention,
				platformAgentContext,
			}) ?? 'required';
		let accepted = false;
		try {
			const subjectPromise = this.messageContextBridge.resolveSubject(message);
			const [context, subject, integrationOrigin] = await Promise.all([
				this.resolveBridgeExecutionContext(thread, message, platformAgentContext, {
					isNewMention,
					inSubscribedThread,
					replyExpectation,
				}),
				subjectPromise,
				// The origin needs the subject. Names are looked up after enqueue.
				subjectPromise.then(
					async (subject) =>
						this.integrationImpl &&
						(await buildIntegrationOrigin(
							this.integrationImpl,
							{ thread, message, subject },
							this.logger,
						)),
				),
			]);
			const messageContext = this.messageContextBridge.capture(thread, {
				messageId: message.id,
				interactingUserId: message.author.userId,
				...context.platformAgentContext,
				...(context.platformMessage ? { platformMessage: context.platformMessage } : {}),
				subject,
				replyExpectation,
			});
			const author = toMessageAuthor(message.author);
			const episodicScope = await resolveEpisodicScopeDecision(
				this.integrationImpl,
				{
					agentId: this.agentId,
					credentialId: this.integration.credentialId,
					integrationType: this.integration.type,
					threadId: this.resolvePlatformThreadId(thread),
					author,
					origin: integrationOrigin,
				},
				this.logger,
			);
			const textWithNotes = [text, ...attachmentNotes].filter(Boolean).join('\n');
			const { userId, userName, fullName, isBot, isMe } = message.author;
			const result = await this.messageQueue.enqueue({
				agentId: this.agentId,
				projectId: this.n8nProjectId,
				threadId: session.memory.threadId.id,
				sessionMode: session.sessionMode,
				source: this.integration.type,
				payload: {
					kind: 'integration',
					message: textWithNotes,
					modelMessage: buildModelMessage(
						`[${author.name} (${author.id})]: ${textWithNotes}`,
						context,
						session.priorOutboundMessages,
					),
					author,
					integrationOrigin,
					episodicScope,
					sender: { userId, userName, fullName, isBot, isMe },
					...(this.integrationImpl?.verifiedSender
						? { verifiedSender: this.integrationImpl.verifiedSender(message.raw) ?? null }
						: {}),
					attachments: attachments.length ? attachments : undefined,
					resourceId: session.memory.resourceId,
					credentialId: this.integration.credentialId,
					platformThreadId: thread.id,
					messageContext,
					contextConversation: { threadId: session.activeThreadId.id, resourceId: userId },
					forceBuffered: context.forceBuffered,
					slackThreadContext: context.slackThreadContext,
				},
			});
			accepted = result.status === 'accepted';
			if (accepted && session.priorOutboundMessages?.length) {
				await this.messageContextBridge.consumeOutboundMessages(
					this.baseThreadId(thread),
					session.priorOutboundMessages,
				);
			}
			if (result.status === 'accepted' && integrationOrigin) {
				this.recordOriginNames(
					{ thread, message, subject },
					integrationOrigin,
					result.item.messageId,
				);
			}
		} finally {
			if (!accepted) {
				await this.attachmentService?.deleteByIds(attachments.map((ref) => ref.id)).catch(() => {});
			}
		}
	}

	/** Runs in the background so a slow name lookup never delays the turn. */
	private recordOriginNames(
		input: OriginInput,
		origin: AgentMessageIntegrationOrigin,
		messageId: string,
	): void {
		if (!this.integrationImpl) return;
		void recordIntegrationOriginNames(
			this.integrationImpl,
			input,
			origin,
			async (named) =>
				await Container.get(AgentMessageRepository).updateIntegrationOrigin(messageId, named),
			this.logger,
		);
	}

	async consumeQueuedMessage(
		payload: QueuedIntegrationMessage,
		threadId: string,
		admittedExecution: AgentExecutionAdmission,
		abortSignal: AbortSignal,
		integration: AgentIntegrationConfig,
	): Promise<void> {
		const thread = await this.restoreQueuedReplyThread(payload);
		const replyOptional = payload.messageContext.replyExpectation === 'optional';
		if (
			this.integrationImpl?.isUserAllowed?.(
				payload.sender,
				integration,
				queuedAccessSender(payload),
				{ threadId: payload.platformThreadId, origin: payload.integrationOrigin },
			) === false
		) {
			const error = new UserError('You can no longer use this integration');
			if (!replyOptional) {
				if (this.integrationImpl?.chatAccess?.notifyOnDenial) {
					await this.postAccessDenied(thread, payload.sender);
				} else {
					await this.postErrorToThread(thread, error);
				}
			}
			throw error;
		}
		let statusHandle: ReturnType<typeof onceStatusHandle>;
		try {
			abortSignal.throwIfAborted();
			if (!replyOptional) {
				const context = await this.integrationImpl?.createResumeExecutionContext?.({
					chat: this.chat,
					thread,
					logger: this.logger,
					agentId: this.agentId,
					slackThreadContext: payload.slackThreadContext,
					integration,
				});
				statusHandle = onceStatusHandle(context?.statusHandle);
			}
			const stream = this.agentService.executeForChatPublished({
				agentId: this.agentId,
				projectId: this.n8nProjectId,
				message: payload.message,
				modelMessage: payload.modelMessage,
				author: payload.author,
				attachments: payload.attachments,
				messageContext: payload.messageContext,
				contextConversation: payload.contextConversation,
				episodicScope: payload.episodicScope,
				memory: { threadId: toInternalThreadId(threadId), resourceId: payload.resourceId },
				sessionMode: 'existing',
				integrationType: this.integration.type,
				admittedExecution,
				abortSignal,
				sandboxPrincipalHash: hashAgentSandboxPrincipal({
					type: 'integration-thread',
					connectionId: payload.credentialId,
					platform: this.integration.type,
					platformThreadId: this.resolvePlatformThreadId(thread),
				}),
			});
			await this.streamConsumer.consume(stream, thread, {
				forceBuffered: payload.forceBuffered,
				statusHandle,
				actingUserId: payload.sender.userId,
				quietErrors: replyOptional,
				agentThreadId: threadId,
			});
		} catch (error) {
			if (replyOptional) {
				this.logger.warn('[AgentChatBridge] Failed a turn whose reply was optional', {
					agentId: this.agentId,
					threadId: thread.id,
					error: error instanceof Error ? error.message : String(error),
				});
			} else {
				await this.postErrorToThread(thread, error);
			}
			throw error;
		} finally {
			await statusHandle?.clearBeforeResponse();
		}
	}

	private async restoreQueuedReplyThread(payload: QueuedIntegrationMessage): Promise<Thread> {
		const thread = this.chat.thread(payload.platformThreadId);
		const recipientTeamId = payload.slackThreadContext?.recipientTeamId;
		if (payload.forceBuffered || !recipientTeamId) return thread;

		// The SDK reads the Slack stream recipient from the current message.
		const { Message, ThreadImpl } = await loadChatSdk();
		return new ThreadImpl({
			id: thread.id,
			channelId: thread.channelId,
			channelVisibility: thread.channelVisibility,
			isDM: thread.isDM,
			adapter: thread.adapter,
			stateAdapter: this.chat.getState(),
			...SLACK_STREAMING_OPTIONS,
			currentMessage: new Message({
				id: payload.messageContext.messageId ?? '',
				threadId: thread.id,
				text: payload.message,
				formatted: { type: 'root', children: [] },
				author: payload.sender,
				metadata: { dateSent: new Date(payload.messageContext.updatedAt), edited: false },
				attachments: [],
				raw: { team_id: recipientTeamId },
			}),
		});
	}

	/**
	 * Download and persist inbound platform attachments. Oversize or failed
	 * downloads degrade to a text note on the user turn so an attachment problem
	 * never aborts the run. Returns stored refs plus the notes to append.
	 */
	private async storeInboundAttachments(
		inboundAttachments: Attachment[],
		threadId: string,
		resourceId: string,
	): Promise<{ attachments: StoredAttachmentRef[]; attachmentNotes: string[] }> {
		const attachments: StoredAttachmentRef[] = [];
		const attachmentNotes: string[] = [];
		if (!this.attachmentService || inboundAttachments.length === 0) {
			return { attachments, attachmentNotes };
		}

		if (this.integrationImpl?.shouldDownloadAttachments?.(this.integration) === false) {
			// The agent still learns that a file arrived, so it can ask for text instead.
			for (const attachment of inboundAttachments) {
				attachmentNotes.push(
					`[Attachment "${attachment.name ?? 'file'}" was not downloaded: media downloads are turned off for this channel]`,
				);
			}
			return { attachments, attachmentNotes };
		}

		const skipped = inboundAttachments.slice(MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE);
		for (const attachment of skipped) {
			attachmentNotes.push(
				`[Attachment "${attachment.name ?? 'file'}" was not processed: too many attachments in one message]`,
			);
		}

		for (const attachment of inboundAttachments.slice(0, MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE)) {
			// Platform attachments bypass DTO validation, so cap the name to the
			// fileName column width here.
			const name = (attachment.name ?? 'attachment').slice(
				0,
				MAX_AGENT_CHAT_ATTACHMENT_FILENAME_LENGTH,
			);
			try {
				if (
					attachment.size !== undefined &&
					attachment.size > MAX_AGENT_CHAT_ATTACHMENT_SIZE_BYTES
				) {
					attachmentNotes.push(
						`[Attachment "${name}" was skipped: larger than ${MAX_AGENT_CHAT_ATTACHMENT_SIZE_MB} MB]`,
					);
					continue;
				}

				const data = await this.fetchAttachmentData(attachment);
				if (!data || data.byteLength === 0) {
					attachmentNotes.push(`[Attachment "${name}" could not be downloaded]`);
					continue;
				}
				if (data.byteLength > MAX_AGENT_CHAT_ATTACHMENT_SIZE_BYTES) {
					attachmentNotes.push(
						`[Attachment "${name}" was skipped: larger than ${MAX_AGENT_CHAT_ATTACHMENT_SIZE_MB} MB]`,
					);
					continue;
				}

				const mimeType = await resolveInboundMimeType(attachment.mimeType, data);
				const stored = await this.attachmentService.storeInbound({
					agentId: this.agentId,
					projectId: this.n8nProjectId,
					threadId,
					resourceId,
					source: this.integration.type,
					fileName: name,
					mimeType,
					data,
				});
				attachments.push({
					id: stored.id,
					fileName: stored.fileName,
					mimeType: stored.mimeType,
					sizeBytes: stored.fileSizeBytes,
				});
			} catch (error) {
				this.logger.warn('[AgentChatBridge] Failed to ingest attachment', {
					agentId: this.agentId,
					threadId,
					error: error instanceof Error ? error.message : String(error),
				});
				attachmentNotes.push(
					error instanceof InboundAttachmentAccessError
						? `[Attachment "${name}" could not be read: ${error.message}]`
						: error instanceof AgentFileLimitError
							? `[Attachment "${name}" was skipped: ${error.message}]`
							: `[Attachment "${name}" could not be processed]`,
				);
			}
		}

		return { attachments, attachmentNotes };
	}

	private async fetchAttachmentData(attachment: Attachment): Promise<Buffer | null> {
		if (attachment.fetchData) {
			const fetched = await attachment.fetchData();
			return Buffer.isBuffer(fetched) ? fetched : Buffer.from(fetched);
		}
		if (Buffer.isBuffer(attachment.data)) return attachment.data;
		if (attachment.data) return Buffer.from(await attachment.data.arrayBuffer());
		return null;
	}

	private async resolveBridgeExecutionContext(
		thread: Thread<unknown, unknown>,
		message: Message<unknown>,
		platformAgentContext: PlatformAgentContext,
		route: Pick<
			BridgeMessageContextParams,
			'isNewMention' | 'inSubscribedThread' | 'replyExpectation'
		>,
	): Promise<BridgeExecutionContext> {
		return (
			(await this.integrationImpl?.createBridgeExecutionContext?.({
				chat: this.chat,
				thread,
				message,
				integration: this.integration,
				logger: this.logger,
				agentId: this.agentId,
				startStatus: false,
				...route,
			})) ?? { platformAgentContext }
		);
	}

	// ---------------------------------------------------------------------------
	// Suspension handling (HITL tool cards)
	// ---------------------------------------------------------------------------

	private async handleSuspension(
		chunk: Extract<StreamChunk, { type: 'tool-call-suspended' }>,
		thread: Thread,
		actingUserId?: string,
	): Promise<SuspensionHandlingResult> {
		const { runId, toolCallId, suspendPayload } = chunk;

		if (!runId || !toolCallId) {
			this.logger.warn('[AgentChatBridge] Suspended chunk missing runId or toolCallId');
			return 'failed';
		}

		let cardPayload = buildSuspendCardPayload(suspendPayload);
		if (
			cardPayload &&
			isRecord(suspendPayload) &&
			suspendPayload.backgroundApproval === true &&
			(await this.isBackgroundApproval(runId))
		) {
			cardPayload = {
				...cardPayload,
				components: [
					...(cardPayload.components ?? []).slice(0, -1),
					{
						type: 'section',
						text: 'You can keep chatting while you wait. To cancel this action, ask the agent to cancel the pending approval.',
					},
				],
			};
		}
		if (!cardPayload) return 'skipped';
		const callbackMetadata: CallbackMetadata = {
			groupId: JSON.stringify([runId, toolCallId]),
		};

		try {
			const card = await this.componentMapper.toCard(
				cardPayload,
				runId,
				toolCallId,
				chunk.resumeSchema,
				this.getShortenCallback(callbackMetadata),
				this.integration.type,
			);
			await this.deliverSuspensionCard(thread, card, actingUserId);
			return 'posted';
		} catch (error) {
			this.logger.error('[AgentChatBridge] Failed to post suspension card', {
				agentId: this.agentId,
				runId,
				toolCallId,
				error: error instanceof Error ? error.message : String(error),
			});
			return 'failed';
		}
	}

	private async isBackgroundApproval(runId: string): Promise<boolean> {
		try {
			const suspension = await this.agentService.getSuspendedRun?.({
				agentId: this.agentId,
				runId,
			});
			return suspension?.backgroundApproval === true;
		} catch {
			this.logger.warn(
				'[AgentChatBridge] Could not check whether approval runs in the background',
				{
					agentId: this.agentId,
					runId,
				},
			);
			return false;
		}
	}

	/**
	 * Where the platform can address one user, the card goes to them alone, so
	 * the rest of the conversation never sees it. Everything else falls back to
	 * the thread: a card nobody receives leaves the run parked with nothing to
	 * click.
	 */
	private async deliverSuspensionCard(
		thread: Thread,
		card: CardElement,
		actingUserId?: string,
	): Promise<void> {
		if (this.integrationImpl?.targetSuspensionCardAtActingUser && actingUserId) {
			await postToUserOrThread(thread, actingUserId, { card });
			return;
		}
		await thread.post({ card });
	}

	// ---------------------------------------------------------------------------
	// Custom message handling (tool toMessage output)
	// ---------------------------------------------------------------------------

	private async handleMessage(
		chunk: Extract<StreamChunk, { type: 'message' }>,
		thread: Thread,
		throwOnDeliveryError = false,
	): Promise<boolean> {
		const agentMessage: AgentMessage = chunk.message;

		// AgentMessage is a union. LLM messages (Message) have a `content` array
		// of typed content parts. Extract only text parts for display.
		if (!('content' in agentMessage) || !Array.isArray(agentMessage.content)) return false;

		const textParts = agentMessage.content
			.filter(
				(part): part is { type: 'text'; text: string } => part.type === 'text' && 'text' in part,
			)
			.map((part) => part.text);

		const textToPost = textParts.join('');

		// Skip messages with no displayable text (e.g. tool-call-only messages)
		if (!textToPost.trim()) return false;

		try {
			await thread.post(textToPost);
			return true;
		} catch (error) {
			this.logger.error('[AgentChatBridge] Failed to post message chunk', {
				agentId: this.agentId,
				threadId: thread.id,
				error: error instanceof Error ? error.message : String(error),
			});
			if (throwOnDeliveryError) throw error;
			return false;
		}
	}

	private getPlatformAgentContext(): PlatformAgentContext {
		return this.integrationImpl?.getPlatformAgentContext?.(this.chat) ?? {};
	}

	private prepareInboundText(text: string | undefined, context: PlatformAgentContext): string {
		const trimmed = text?.trim() ?? '';
		return this.integrationImpl?.prepareInboundText?.(trimmed, context) ?? trimmed;
	}

	// ---------------------------------------------------------------------------
	// Error posting
	// ---------------------------------------------------------------------------

	private async postErrorToThread(
		thread: Thread<unknown, unknown> | null,
		error: unknown,
		throwOnDeliveryError = false,
	): Promise<void> {
		const message = error instanceof Error ? error.message : 'An unexpected error occurred';
		this.logger.error('[AgentChatBridge] Error in handler', {
			agentId: this.agentId,
			threadId: thread?.id,
			error: message,
		});

		try {
			if (!thread) {
				this.logger.warn(
					"[AgentChatBridge] Couldn't post error message because thread is not set",
					{
						agentId: this.agentId,
						error: message,
					},
				);
				return;
			}
			await thread.post(errorText(error));
		} catch (postError) {
			this.logger.error('[AgentChatBridge] Failed to post error message', {
				agentId: this.agentId,
				error: postError instanceof Error ? postError.message : String(postError),
			});
			if (throwOnDeliveryError) throw postError;
		}
	}
}
