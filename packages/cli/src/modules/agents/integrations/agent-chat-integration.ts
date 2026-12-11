import type { ChannelHitlDefinition } from './channel-hitl';
import type { ChatAccessConversation } from './channel-chat-access';
import {
	AgentIntegrationConfig,
	type AgentIntegrationAccountResponse,
	type AgentIntegrationDisconnectWarning,
	type AgentMessageAuthor,
	type AgentMessageIntegrationOrigin,
	type RichCardComponentType,
} from '@n8n/api-types';
import type { ResolvedEpisodicScope } from '@n8n/agents';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import type { ActionEvent, Attachment, Thread, Author, Message } from 'chat';
import type { Logger } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import type { AgentChatAttachment } from '../entities/agent-chat-attachment.entity';
import type { ChatInstance } from './chat-integration.service';
import type { NormalizeComponentsContext, SuspendComponent } from './component-mapper';
import type { IntegrationErrorCode } from './integration-error-codes';
import { normalizePlatformId } from './integration-helpers';
import type { SlackThreadContext } from './platforms/slack/slack-bridge-behavior';
import {
	resolveIntegrationActionDefinitions,
	resolveIntegrationContextQueryDefinitions,
} from './integration-tool-definitions';
import type {
	ConversationToolName,
	IntegrationAction,
	IntegrationActionDefinition,
	IntegrationActionParams,
	IntegrationActionResult,
	IntegrationContextQuery,
	IntegrationContextQueryDefinition,
	IntegrationContextQueryParams,
	IntegrationMessageContext,
	IntegrationPlatformMessageContext,
	ReplyExpectation,
} from './integration-tools';
import type {
	DecodedThread,
	OriginDraft,
	OriginInput,
	OriginNames,
} from './integration-origin-support';

/**
 * The platform refused an attachment download for a reason the user can fix.
 * The message reaches the agent, so it can tell the user what to do.
 */
export class InboundAttachmentAccessError extends UserError {}

/**
 * Channel identity, without the decrypted credential. Enough for checks that
 * only read our own state — see {@link AgentChatIntegration.assertStartupPreconditions}.
 */
/** A sender identity that the platform guarantees, never a display name. */
export interface VerifiedSender {
	userId: string;
	userName?: string;
}

export interface AgentChannelPreconditionContext {
	agentId: string;
	projectId: string;
	credentialId: string;
}

/** Trusted source context of one incoming chat turn. */
export interface EpisodicScopeContext {
	agentId: string;
	credentialId: string;
	integrationType: string;
	/** The platform conversation of the incoming message. */
	threadId: string;
	author: AgentMessageAuthor;
	origin?: AgentMessageIntegrationOrigin;
}

/** Per-connection context handed to AgentChatIntegration hooks. */
export interface AgentChatIntegrationContext<
	Config extends AgentIntegrationConfig = AgentIntegrationConfig,
> extends AgentChannelPreconditionContext {
	integration: Config;
	credential: Record<string, unknown>;
	/** Whether this connection may receive events from the external platform. */
	ingressEnabled: boolean;
	/** Returns the inbound webhook URL this n8n instance exposes for the given platform. */
	webhookUrlFor: (platform: string) => string;
}

export interface AgentIntegrationRemovalContext {
	agentId: string;
	projectId: string;
	credentialId: string;
	user: User;
	deleteExternalResource?: boolean;
}

/** Response shape returned by `handleUnauthenticatedWebhook`. */
export interface UnauthenticatedWebhookResponse {
	status: number;
	body: unknown;
	/**
	 * Send `body` as plain text instead of JSON-encoding it. Meta's WhatsApp
	 * webhook handshake expects the raw `hub.challenge` value back verbatim —
	 * JSON-encoding a string wraps it in quotes, which Meta then treats as a
	 * mismatch. Slack's `url_verification` challenge, by contrast, is echoed
	 * back as JSON, so this defaults to JSON to keep that behavior unchanged.
	 */
	raw?: boolean;
}

/** Context handed to `handleUnauthenticatedWebhook` for a request with no live connection yet. */
export interface UnauthenticatedWebhookContext {
	agentId: string;
	method: string;
	query: Readonly<Record<string, string | string[] | undefined>>;
	headers: Readonly<Record<string, string | string[] | undefined>>;
	body: unknown;
}

export interface WebhookRequestContext {
	headers: Readonly<Record<string, string | string[] | undefined>>;
	body: unknown;
}

export type WebhookRequestResolution =
	| { type: 'reject'; response: UnauthenticatedWebhookResponse }
	| { type: 'select'; connectionSelector: string }
	| { type: 'no_match' };

export interface AgentChatIntegrationBuilderGuidance {
	capabilities: string[];
	useIntegrationWhen: string[];
	useNodeToolWhen: string[];
	/**
	 * What the user needs and does to connect this channel, in plain words, for
	 * the Agent Builder to relay. Only the Agent Builder gets these: they
	 * describe n8n's channel setup, not the MCP connect flow.
	 */
	setupSteps?: string[];
}

/** One send posts at most this many messages of files, so a runaway call cannot flood the conversation. */
export const MAX_FILE_MESSAGES_PER_SEND = 3;

export interface FileUploadLimits {
	/** Maximum number of files in one message. */
	maxFiles: number;
	/** Maximum size of one file. */
	maxFileBytes: number;
	/** Maximum length of the text that goes with files. Undefined means no limit. */
	maxCaptionLength?: number;
	/** Maximum size of an image that is sent as an image. A larger image is sent as a file. */
	maxImageBytes?: number;
}

export interface PlatformAgentContext {
	agentUserId?: string;
}

export interface BridgeStatusHandle {
	clearBeforeResponse(): Promise<void>;
	/** Keep the status active while the reply is streamed or edited. */
	keepDuringResponse?: boolean;
	/** Restore the status when tools continue after a progress message. */
	resumeAfterResponse?(): Promise<void>;
}

/**
 * Clear each active status once. Share the pending clear with cleanup callers.
 * A resumed status needs its own clear before the next response or cleanup.
 */
export function onceStatusHandle(
	handle: BridgeStatusHandle | undefined,
): BridgeStatusHandle | undefined {
	if (!handle) return undefined;
	let clearing: Promise<void> | undefined;
	const resume = handle.resumeAfterResponse?.bind(handle);
	return {
		keepDuringResponse: handle.keepDuringResponse,
		clearBeforeResponse: async () => {
			clearing ??= handle.clearBeforeResponse();
			await clearing;
		},
		...(resume
			? {
					resumeAfterResponse: async () => {
						await clearing;
						clearing = undefined;
						await resume();
					},
				}
			: {}),
	};
}

/** Narrower than `Thread.post`, which also takes an `AsyncIterable` to stream. */
type EphemeralPostable = Parameters<Thread<unknown, unknown>['postEphemeral']>[1];

/**
 * Posts to `user` alone where the platform supports it, and to the thread where
 * it does not, so the payload is never dropped. `fallbackToDM: false` because
 * the SDK's own fallback would make this an unsolicited DM on Discord and
 * Telegram.
 */
export async function postToUserOrThread(
	thread: Thread<unknown, unknown>,
	user: string | Author,
	payload: EphemeralPostable,
): Promise<void> {
	try {
		const sent = await thread.postEphemeral(user, payload, { fallbackToDM: false });
		if (sent) return;
	} catch {
		// A rejected ephemeral post — rate limit, the user having left, a
		// conversation that refuses targeting — must not cost the message.
	}
	await thread.post(payload);
}

export interface BridgeExecutionContext {
	platformAgentContext: PlatformAgentContext;
	slackThreadContext?: SlackThreadContext;
	/** Allow-listed metadata from the current platform message. */
	platformMessage?: IntegrationPlatformMessageContext;
	forceBuffered?: boolean;
	statusHandle?: BridgeStatusHandle;
	/**
	 * Platform context that the bridge prepends to the agent input message,
	 * such as prior Slack thread messages or a Teams note that the reply is
	 * optional. Undefined when the platform has none for this message.
	 */
	historyContext?: string;
}

export type BridgeResumeExecutionContext = Pick<
	BridgeExecutionContext,
	'forceBuffered' | 'statusHandle'
>;

export interface BridgeMessageContextParams<
	Config extends AgentIntegrationConfig = AgentIntegrationConfig,
> {
	/** Capture durable input without showing processing status while it waits. */
	startStatus?: boolean;
	chat: ChatInstance;
	thread: Thread<unknown, unknown>;
	message: Message<unknown>;
	integration: Config;
	logger: Logger;
	agentId: string;
	statusRetry?: AbortController;
	/**
	 * True when this is the first message that pulled the agent into the
	 * conversation (a fresh @mention / DM), false for follow-ups in an already
	 * subscribed thread. Platforms use this to decide whether to fetch prior
	 * thread context that the agent has never seen.
	 */
	isNewMention: boolean;
	/** True when the message arrived in a thread the agent already joined. */
	inSubscribedThread?: boolean;
	/**
	 * The turn's reply policy ('required' when the platform has none).
	 * Platforms use 'optional' to skip reply-signalling side effects
	 * like the thinking status and give the agent a `do_not_respond` action.
	 */
	replyExpectation: ReplyExpectation;
}

export interface ActionDecisionMessageParams {
	approved?: boolean;
	selectedLabel?: string;
	raw: unknown;
	user: Author;
}

export type ActionDecisionMessageFormatter = (
	params: ActionDecisionMessageParams,
) => string | undefined;

export interface SettleActionMessageParams {
	agentId: string;
	integration: AgentIntegrationConfig;
	threadId: string;
	messageId: string;
	content: string;
}

export type SettleActionMessage = (params: SettleActionMessageParams) => Promise<void>;

/**
 * A chat platform (Slack, Telegram, …) that an agent can be connected to.
 *
 * Encapsulates everything platform-specific in one place: adapter construction,
 * credential extraction, capability metadata used by interactive integration cards,
 * component normalization before rendering, and optional lifecycle hooks.
 *
 * The concrete subclasses live under `./platforms/`.
 */
export abstract class AgentChatIntegration {
	readonly hitl: ChannelHitlDefinition = { supported: false };

	/** Platform identifier (`'slack'`, `'telegram'`, …). */
	abstract readonly type: string;

	/** Credential types accepted by the frontend selector. */
	abstract readonly credentialTypes: string[];

	/**
	 * Credential types that this channel entry accepts. Connect and publish
	 * validation check the credential against them. Override it when the
	 * channel settings decide the type.
	 */
	acceptedCredentialTypes(_integration: AgentIntegrationConfig): string[] {
		return this.credentialTypes;
	}

	// ---------------------------------------------------------------------------
	// FE display metadata — shown in the trigger-picker and integration cards.
	// Localizable copy (help text, connected confirmation) lives in the FE i18n
	// catalog keyed by `type`; only stable, brand-level metadata lives here.
	// ---------------------------------------------------------------------------

	/** Brand-name label shown in UI (not localized — e.g. "Slack", "Linear"). */
	abstract readonly displayLabel: string;

	/** Lucide icon name (from the shared icon set) for the integration card. */
	abstract readonly displayIcon: string;

	/**
	 * Builder-facing guidance returned by `agent-context` integrations.
	 * This helps the builder choose between connecting the agent to a chat
	 * integration and adding a regular node/workflow tool for the same product.
	 */
	readonly builderGuidance?: AgentChatIntegrationBuilderGuidance;

	/**
	 * Component types this platform supports in integration action cards.
	 * Omit to signal that the platform has no rich card surface.
	 * Typed by the shared list so a new component type must be added to
	 * `RICH_CARD_COMPONENT_TYPES` in `@n8n/api-types` first — which in turn
	 * forces the wire schema and the n8n chat renderer to handle it.
	 */
	readonly supportedComponents?: readonly RichCardComponentType[];

	/** Read-only context query definitions exposed through the generated context tool. */
	readonly contextToolDefinitions: IntegrationContextQueryDefinition[] =
		resolveIntegrationContextQueryDefinitions([
			'get_current_message_context',
			'get_current_subject',
		]);

	/** Side-effecting action definitions exposed through the generated action tool. */
	readonly actionToolDefinitions: IntegrationActionDefinition[] =
		resolveIntegrationActionDefinitions(['respond']);

	/** Optional additional guidance appended to the generated context tool description. */
	readonly contextToolGuidance?: string[];

	/** Optional additional guidance appended to the generated action tool description. */
	readonly actionToolGuidance?: string[];

	/**
	 * Upload limits of the platform for files that an agent sends with a
	 * message. Undefined means that the platform cannot send agent files.
	 */
	readonly fileUploadLimits?: FileUploadLimits;

	/**
	 * Post agent files as typed `attachments` instead of `files`. The type comes
	 * from the MIME type, so the platform can send an image as a photo.
	 */
	readonly sendFilesAsAttachments: boolean = false;

	/**
	 * Split files into groups that the platform can send in one message. Keep
	 * the order that the agent gave. Undefined sends all files as one group.
	 * Groups larger than `fileUploadLimits.maxFiles` are split again.
	 */
	groupOutboundFiles?<T extends { mimeType: string; fileSizeBytes: number }>(files: T[]): T[][];

	/** Read-only context queries exposed through the generated integration context tool. */
	get contextQueries(): IntegrationContextQuery[] {
		return this.contextToolDefinitions.map((definition) => definition.name);
	}

	/** Side-effecting actions exposed through the generated integration action tool. */
	get actions(): IntegrationAction[] {
		return this.actionToolDefinitions.map((definition) => definition.name);
	}

	/**
	 * Eager conversation tools use the channel's existing action handlers.
	 * New channels declare the silence action to opt in.
	 */
	get conversationTools(): ConversationToolName[] {
		const tools: ConversationToolName[] = [];
		if (this.actions.includes('do_not_respond')) tools.push('do_not_respond');
		return tools;
	}

	/**
	 * True if this platform has a small callback_data limit (Telegram: 64 bytes).
	 * When true, buttons encode a short key that the bridge resolves via the
	 * CallbackStore instead of carrying the full payload.
	 */
	readonly needsShortCallbackData: boolean = false;

	/** Whether action messages are deleted before the agent resumes. */
	readonly deleteActionMessageBeforeResume: boolean = true;

	/**
	 * Minutes of inactivity after which this platform starts a fresh session by
	 * default, when the channel's own `sessionIdleTimeoutMinutes` setting is
	 * unset. Every platform lets the user configure that setting explicitly;
	 * this only supplies the value used before they ever touch it. `null`
	 * (default) means no idle-based rotation until the user opts in.
	 *
	 * WhatsApp overrides this because it has no native "/new" slash command
	 * equivalent that reliably reaches the bridge, so a sensible default reset
	 * threshold matters more there than on platforms with an explicit reset
	 * command.
	 */
	readonly defaultSessionIdleTimeoutMinutes: number | null = null;

	/**
	 * True to deliver a suspension card only to the user whose turn raised it,
	 * so the rest of a channel never sees it. Delivery-scoped only: nothing
	 * verifies who clicks. The card still goes to the whole conversation where
	 * the platform has no ephemeral delivery, rather than being dropped.
	 */
	readonly targetSuspensionCardAtActingUser: boolean = false;

	/**
	 * True if the bridge should buffer streaming output and post it as a single
	 * message instead of streaming text deltas via post-and-edit.
	 */
	readonly disableStreaming: boolean = false;

	/**
	 * True when the platform renders only one streamed run per inbound turn, so
	 * text following a card is posted buffered rather than streamed into the
	 * message that preceded the card.
	 */
	readonly singleStreamedRunPerTurn: boolean = false;

	/**
	 * Most characters of reply text in one platform message. Longer replies
	 * continue in a new message. `undefined` (default) means no limit.
	 */
	readonly maxMessageLength: number | undefined = undefined;

	/**
	 * How long a message from another bot must go without an edit before the
	 * agent answers it, for platforms where bots stream by post-and-edit and the
	 * first post holds only the first chunk. `undefined` (default) answers at once.
	 */
	readonly botMessageSettleMs: number | undefined = undefined;

	/**
	 * True when this integration is an internal channel (e.g. the in-app n8n
	 * chat) that must not appear in the public integrations catalog or the
	 * add-trigger UI.
	 */
	readonly internal: boolean = false;

	/**
	 * True when an agent can hold only one connection of this type, because
	 * inbound webhooks carry nothing that tells two connections apart.
	 */
	readonly singleConnectionPerAgent: boolean = false;

	/**
	 * True when the platform sends its events to this instance's webhook URL,
	 * so the channel gets no messages unless that URL is public HTTPS.
	 */
	readonly needsPublicWebhookUrl: boolean = false;

	/**
	 * True when this integration needs a platform Chat SDK instance (adapter +
	 * credential) to execute actions and context queries. Internal channels
	 * (e.g. the in-app n8n chat) set this to false — the executors then skip
	 * `getChatInstance` and delegate directly with `chat: undefined`.
	 */
	readonly requiresChatInstance: boolean = true;

	/**
	 * True if this integration must run on the leader main only.
	 *
	 * Polling-based platforms (e.g. Telegram in polling mode) require this so a
	 * single instance owns the long-poll loop — otherwise updates race between
	 * mains and either duplicate or get lost. Webhook-based platforms return
	 * false so any main can answer inbound webhooks (which the load balancer
	 * routes round-robin across all mains).
	 *
	 * `ingressEnabled` is passed because exclusivity can depend on it: an outbound
	 * connection that receives nothing may well be safe on every main even when the
	 * ingress one is not. Only the integration knows — it is the same input its
	 * `createAdapter` uses to pick a transport — so the answer belongs here rather
	 * than inferred by the caller.
	 */
	requiresLeader(_options: { ingressEnabled: boolean } = { ingressEnabled: true }): boolean {
		return false;
	}

	/** Build the Chat SDK adapter for this platform. */
	abstract createAdapter(ctx: AgentChatIntegrationContext): Promise<unknown>;

	/**
	 * Builds the typed origin fields of an inbound message from the decoded adapter
	 * thread ID and the message. Every channel must decide what it records. Return
	 * `undefined` when the channel has no platform context to store. The result is
	 * validated against `AgentMessageIntegrationOriginSchema`, so a new channel also
	 * needs a variant there.
	 */
	abstract buildOriginDraft(
		input: OriginInput,
		decoded: DecodedThread,
	): Promise<OriginDraft | undefined> | OriginDraft | undefined;

	/**
	 * Looks up the display names of a built origin. The bridge calls it after the
	 * message is enqueued, so a slow lookup never delays the turn. A failed or slow
	 * lookup may reject. Channels without names leave this undefined.
	 */
	fetchOriginNames?(
		input: OriginInput,
		origin: AgentMessageIntegrationOrigin,
	): Promise<OriginNames | undefined>;

	/**
	 * Looks up the bot name and workspaces of a credential for display labels.
	 * The caller caches the result and treats a rejection as "unknown".
	 * Channels without a mention model leave this undefined.
	 */
	describeAccount?(
		credential: Record<string, unknown>,
	): Promise<AgentIntegrationAccountResponse | undefined>;

	/**
	 * Decides who owns the episodic memories of an incoming chat turn. Every
	 * channel must decide. Build identifiers from trusted source context and
	 * namespace them by agent, platform, and workspace or account. Return `null`
	 * when the channel has no policy or the required identity is missing: the turn
	 * then runs without episodic memory. There is no shared fallback.
	 */
	abstract resolveEpisodicScope(
		context: EpisodicScopeContext,
	): Promise<ResolvedEpisodicScope | null> | ResolvedEpisodicScope | null;

	/** Validate platform settings before credentials or persistence are touched. */
	validateConfig?(integration: AgentIntegrationConfig): void;

	/**
	 * Handle a webhook request that arrives before an integration is connected
	 * (i.e. before credentials are configured). The canonical case is Slack's
	 * `url_verification` challenge — sent when the user creates a Slack app
	 * from the manifest, before they have pasted bot token / signing secret
	 * into n8n. WhatsApp's Meta app verification handshake (GET with
	 * `hub.mode`/`hub.verify_token`/`hub.challenge`) is the other: its verify
	 * token is derivable from the agent ID alone, so it needs no credential
	 * either. Without this hook, the standard handler returns 404 and the user
	 * has to connect (and, for WhatsApp, publish) the agent before Meta's
	 * "Verify and save" can succeed.
	 *
	 * Implementations inspect the request; return a response to send back, or
	 * undefined to fall through to the standard 404.
	 *
	 * Security note: this hook bypasses signature verification, so it must
	 * only echo non-sensitive data (e.g. a challenge token sent by the caller
	 * in the request itself).
	 */
	handleUnauthenticatedWebhook?(
		context: UnauthenticatedWebhookContext,
	): UnauthenticatedWebhookResponse | undefined;

	/**
	 * Resolve platform-specific routing before selecting a connected adapter.
	 * A selector is only a routing hint; the chosen adapter still authenticates
	 * the request.
	 */
	resolveWebhookRequest?(request: WebhookRequestContext): WebhookRequestResolution;

	/** Match an opaque webhook selector against one connected credential. */
	matchesWebhookConnection?(
		credential: Record<string, unknown>,
		connectionSelector: string,
	): boolean;

	/**
	 * Optional hook run BEFORE the adapter is built. Use it to reject the
	 * connect early — e.g. a webhook-based platform checking that the
	 * credential isn't already claimed elsewhere. Throwing aborts the connect.
	 */
	onBeforeConnect?(ctx: AgentChatIntegrationContext): Promise<void>;

	/**
	 * The deterministic part of {@link onBeforeConnect}: a check that reads only
	 * our own state, so it always answers the same way and never depends on the
	 * platform being reachable.
	 *
	 * Publishing runs this as a preflight, before it writes anything, so a
	 * conflict a user has to resolve fails the publish outright instead of
	 * leaving an agent published with a channel that never started. Anything
	 * that calls the platform belongs in `onBeforeConnect` only — a platform
	 * outage is transient, and must never block a publish.
	 */
	assertStartupPreconditions?(ctx: AgentChannelPreconditionContext): Promise<void>;

	/** Optional hook run AFTER `chat.initialize()`. Throwing triggers cleanup. */
	onAfterConnect?(ctx: AgentChatIntegrationContext): Promise<void>;

	/**
	 * Optional hook run BEFORE `chat.shutdown()` — use it to release any
	 * external state owned by this integration (e.g. Telegram `deleteWebhook`
	 * to free the bot for other applications). Runs only when the disconnect
	 * is user-initiated; peer mains reacting to a multi-main PubSub broadcast,
	 * graceful shutdowns, and leader-stepdown teardown all skip this hook so
	 * the cluster-wide state isn't released by every main in turn.
	 *
	 * Errors are logged by the caller and swallowed — local teardown always
	 * proceeds so a transient remote failure can't leak in-process resources.
	 */
	onBeforeDisconnect?(ctx: AgentChatIntegrationContext): Promise<void>;

	/**
	 * Cleanup performed only when a user explicitly removes a persisted
	 * integration. This is deliberately separate from runtime disconnect hooks.
	 */
	onRemove?(
		ctx: AgentIntegrationRemovalContext,
	): Promise<AgentIntegrationDisconnectWarning | undefined>;

	/**
	 * Prepare a thread created or selected by an outbound send. Slack uses this
	 * to subscribe the bot so follow-up messages reach the agent.
	 */
	prepareSentThread?(
		thread: Thread<unknown, unknown>,
		integration: AgentIntegrationConfig,
	): Promise<void>;

	/**
	 * Converts a channel ID the model passes to `send_channel_message` into a
	 * Chat SDK channel ID. By default a bare ID gets the `<platform>:` prefix.
	 */
	normalizeChannelId(channelId: string, _adapter: unknown): string {
		return normalizePlatformId(this.type, channelId);
	}

	/**
	 * Refuses a send to a recipient that the run may not message. Return the
	 * reason in words the agent can act on, or undefined to allow the send.
	 */
	checkActionRecipient?(params: {
		action: IntegrationAction;
		input: Record<string, unknown>;
		resourceId?: string;
		currentMessageContext?: IntegrationMessageContext;
	}): string | undefined;

	/**
	 * Explains a failed send in words the agent can act on, for errors where the
	 * platform message alone gives the model nothing to do next. Return
	 * undefined to keep the default error.
	 */
	describeActionError?(
		action: IntegrationAction,
		error: unknown,
	): { code: IntegrationErrorCode; message: string } | undefined;

	/**
	 * Optional hook run on EVERY main once the connection is live, regardless
	 * of `skipExternalHooks`. Unlike `onAfterConnect`, this is for local runtime
	 * state each main owns independently — e.g. Discord's leader-gated Gateway
	 * socket, which must start on the leader even when a follower served the
	 * user's connect request and the leader only sees the PubSub broadcast.
	 *
	 * Must not perform external side effects: it runs once per main, not once
	 * per cluster. Errors are logged by the caller and swallowed.
	 */
	onConnected?(ctx: AgentChatIntegrationContext): Promise<void>;

	/**
	 * Mirror of {@link onConnected}: runs on every main during teardown so each
	 * main releases the local runtime state it owns.
	 */
	onDisconnected?(ctx: AgentChatIntegrationContext): Promise<void>;

	/**
	 * Optional per-platform component normalization (applied before toCard).
	 * Convert unsupported types into close-enough equivalents — e.g. Telegram
	 * turns select options into individual buttons. A platform that folds
	 * several buttons into one native control (the opposite direction, e.g.
	 * WhatsApp's list) should use `context.wrapResumeValue` — see
	 * {@link NormalizeComponentsContext}.
	 */
	normalizeComponents?(
		components: SuspendComponent[],
		context: NormalizeComponentsContext,
	): SuspendComponent[] | Promise<SuspendComponent[]>;

	/**
	 * Optional: handle a button or list tap that is not a resume. Return `true`
	 * to claim the tap, so the bridge does not try to resume the run. WhatsApp
	 * uses this for its "More…" list row.
	 */
	claimAction?(event: ActionEvent): Promise<boolean>;

	/**
	 * Optional per-platform thread ID formatting.
	 * Used to convert between the Chat SDK thread and our format.
	 */
	formatThreadId?: {
		fromSdk: (thread: Thread<unknown, unknown>) => string;
		toSdk: (threadId: string) => string;
	};

	/**
	 * Thread id anchored at a message, for platforms where a top-level message
	 * starts its own thread (e.g. Slack). Outbound sends and inbound channel
	 * posts travel through a channel-level pseudo-thread (empty thread_ts);
	 * replies arrive in the thread anchored at the message's own id, so
	 * subscription and session context must attach there.
	 *
	 * Inbound callers pass `{ inbound: true }` and the message `raw` payload.
	 * Slack uses that to leave conversation-scoped DMs and group DMs
	 * (`slack:D123:`, `slack:G…:` with `channel_type: mpim`) un-rewritten so
	 * Agent-view chat stays one session. Private-channel inbound still
	 * re-anchors. Return undefined when the message is already in an anchored
	 * thread, or when inbound re-anchoring should not apply.
	 */
	messageThreadId?(
		message: { id: string; threadId: string; raw?: unknown },
		context?: { inbound?: boolean },
	): string | undefined;

	/**
	 * Optional per-user authorisation check called on every inbound mention,
	 * subscribed message, and action before the bridge subscribes / executes.
	 * Default (no implementation): allow. Telegram uses this to enforce the
	 * Private-mode allowlist. `sender` is the identity from {@link verifiedSender}.
	 */
	isUserAllowed?(
		author: Author,
		settings: AgentIntegrationConfig | undefined,
		sender?: VerifiedSender,
		conversation?: ChatAccessConversation,
	): boolean;

	/**
	 * Optional: the sender identity read from the raw inbound event, for
	 * {@link isUserAllowed}. Returns `undefined` when the event has no
	 * individual user as its sender.
	 */
	verifiedSender?(raw: unknown): VerifiedSender | undefined;

	/** Controls how the bridge reads and enforces the channel's chat access settings. */
	chatAccess?: {
		refreshSettings?: boolean;
		notifyOnDenial?: boolean;
		/** True only if the source thread is a one-to-one conversation with the sender. */
		isOneToOneThread?: (threadId: string) => boolean;
	};

	/**
	 * Optional platform context needed by the bridge before execution. Slack uses
	 * this to persist the bot user ID and strip self-mentions from inbound text.
	 */
	getPlatformAgentContext?(chat: ChatInstance): PlatformAgentContext;

	/** Optional text normalization before the message is handed to the agent. */
	prepareInboundText?(text: string, context: PlatformAgentContext): string;

	/**
	 * Files the webhook leaves out but the platform API has. They join the
	 * message's own attachments.
	 */
	fetchInboundAttachments?(params: {
		thread: Thread<unknown, unknown>;
		message: Message<unknown>;
	}): Promise<Attachment[]>;

	/**
	 * Puts a user ID given to `send_dm` into the form the platform uses for
	 * inbound messages, so one person always maps to one thread and session.
	 */
	normalizeUserId?(userId: string): string;

	/**
	 * Optional per-message reply policy (see `ReplyExpectation`).
	 * Default (no implementation): 'required'.
	 */
	getReplyExpectation?(params: {
		message: Message<unknown>;
		isNewMention: boolean;
		platformAgentContext: PlatformAgentContext;
	}): ReplyExpectation;

	/**
	 * For a synthetic message that reports a failed send: the platform ID of
	 * the message that failed, and the text to give a chat that sent it. The
	 * bridge sends the report to the session that sent the message.
	 */
	getFailedSendReport?(
		message: Message<unknown>,
	): { messageId: string; chatNotice: string } | undefined;

	/** Replacement text for action cards preserved after a user responds. */
	formatActionDecisionMessage?(params: ActionDecisionMessageParams): string | undefined;

	/**
	 * Optional platform-owned settlement for action cards (e.g. Discord must
	 * clear embeds/components explicitly). When absent, the bridge falls back to
	 * the adapter's `editMessage()`.
	 */
	settleActionMessage?(params: SettleActionMessageParams): Promise<void>;

	/** Filter inbound messages before attachments, session resets, or agent work. */
	shouldHandleInboundMessage?(params: {
		message: Message<unknown>;
		integration: AgentIntegrationConfig;
	}): boolean;

	/**
	 * Whether a new mention should subscribe the thread for follow-ups.
	 * Default (no implementation): true. Discord returns false when a channel
	 * mention could not open a thread and would otherwise subscribe the parent
	 * channel.
	 */
	shouldSubscribeToNewMention?(params: {
		thread: Thread<unknown, unknown>;
		message: Message<unknown>;
		integration?: AgentIntegrationConfig;
	}): boolean;

	/**
	 * Whether a message that does not mention the bot should run the agent,
	 * in a subscribed thread or not. Only platforms that deliver every message
	 * implement this (Teams with read-all permissions). Without it the bridge
	 * runs every subscribed follow-up and never listens for other messages.
	 */
	shouldHandleUnmentionedMessage?(params: {
		thread: Thread<unknown, unknown>;
		message: Message<unknown>;
		integration: AgentIntegrationConfig;
	}): boolean;

	/**
	 * Optional per-message execution policy for platform-specific bridge behavior,
	 * such as status indicators or forcing buffered output for a specific thread.
	 */
	createBridgeExecutionContext?(
		params: BridgeMessageContextParams,
	): Promise<BridgeExecutionContext>;

	/** Optional stream/status policy for responses after interactive resume actions. */
	createResumeExecutionContext?(params: {
		chat: ChatInstance;
		thread: Thread<unknown, unknown>;
		logger: Logger;
		agentId: string;
		slackThreadContext?: BridgeExecutionContext['slackThreadContext'];
		/** The channel as stored, for platforms whose status depends on a setting. */
		integration?: AgentIntegrationConfig;
	}): Promise<BridgeResumeExecutionContext>;

	/**
	 * Whether the bridge downloads and stores the files in an inbound message.
	 * Without it, every platform downloads them.
	 */
	shouldDownloadAttachments?(integration: AgentIntegrationConfig): boolean;

	/**
	 * Execute a context query that this platform owns (e.g. Linear `get_issue`,
	 * Slack `search_users`). The central executor handles only the cross-platform
	 * message-context queries before delegating here.
	 *
	 * Return shape mirrors {@link IntegrationActionResult} — `{ ok: true, ... }`
	 * on success or `{ ok: false, error: { code, message } }` on failure.
	 */
	executeContextQuery?(params: PlatformContextQueryParams): Promise<unknown>;

	/**
	 * Execute a platform-specific action (e.g. Linear `create_issue`). The
	 * central executor handles cross-platform actions before delegating here.
	 *
	 * Return `undefined` to signal the action isn't owned by this platform — the
	 * caller then returns an `UNSUPPORTED_ACTION` error.
	 */
	executeAction?(params: PlatformActionParams): Promise<IntegrationActionResult | undefined>;
}

/** Per-platform context-query execution params. */
export interface PlatformContextQueryParams
	extends Omit<IntegrationContextQueryParams, 'persistence'> {
	/** `undefined` only for integrations with `requiresChatInstance === false`. */
	chat: ChatInstance | undefined;
}

/** Per-platform action-execution params. */
export interface PlatformActionParams
	extends Omit<IntegrationActionParams, 'awaitResponse' | 'runId' | 'toolCallId'> {
	/** `undefined` only for integrations with `requiresChatInstance === false`. */
	chat: ChatInstance | undefined;
	/** The files of `input.fileIds`, after the read check. Set only for integrations with `requiresChatInstance === false`. */
	files?: AgentChatAttachment[];
}

/**
 * Singleton registry of AgentChatIntegration implementations.
 *
 * Platforms register themselves during module init (`agents.module.ts`).
 * Consumers (ChatIntegrationService, ComponentMapper,
 * AgentChatBridge) look up integrations by type.
 */
@Service()
export class ChatIntegrationRegistry {
	private readonly integrations = new Map<string, AgentChatIntegration>();

	register(integration: AgentChatIntegration): void {
		this.integrations.set(integration.type, integration);
	}

	get(type: string): AgentChatIntegration | undefined {
		return this.integrations.get(type);
	}

	require(type: string): AgentChatIntegration {
		const integration = this.integrations.get(type);
		if (!integration) throw new Error(`Unknown integration type: ${type}`);
		return integration;
	}

	list(): AgentChatIntegration[] {
		return [...this.integrations.values()];
	}

	/** Registered integrations that appear in the public catalog (excludes internal channels). */
	listPublic(): AgentChatIntegration[] {
		return this.list().filter((integration) => !integration.internal);
	}
}
