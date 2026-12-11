import { slackHitl } from './slack-hitl';
import type { ResolvedEpisodicScope } from '@n8n/agents';
import type {
	AgentIntegrationDisconnectWarning,
	AgentMessageIntegrationOrigin,
	RichCardComponentType,
} from '@n8n/api-types';
import { Container, Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { Author, Thread } from 'chat';

import { AgentRepository } from '../../../repositories/agent.repository';
import type {
	AgentChannelPreconditionContext,
	AgentChatIntegrationContext,
	AgentIntegrationRemovalContext,
	BridgeExecutionContext,
	BridgeMessageContextParams,
	BridgeResumeExecutionContext,
	EpisodicScopeContext,
	PlatformAgentContext,
	PlatformContextQueryParams,
	UnauthenticatedWebhookContext,
	UnauthenticatedWebhookResponse,
	VerifiedSender,
} from '../../agent-chat-integration';
import { matchesChatAllowlist, type ChatAccessConversation } from '../../channel-chat-access';
import type { ChatInstance } from '../../chat-integration.service';
import {
	ConfiguredAgentChatIntegration,
	type IntegrationConfigFor,
} from '../../configured-agent-chat-integration';
import { assertCredentialNotClaimed } from '../../credential-claim';
import { connectionUnavailable } from '../../integration-helpers';
import {
	resolveIntegrationActionDefinitions,
	resolveIntegrationContextQueryDefinitions,
} from '../../integration-tool-definitions';
import type { ReplyExpectation } from '../../integration-tools';
import { createSlackSourceAdapter } from './slack-adapter';
import {
	createSlackBridgeExecutionContext,
	createSlackResumeExecutionContext,
	getSlackPlatformAgentContext,
	getSlackReplyExpectation,
	isSlackDirectMessage,
	prepareSlackInboundText,
	type SlackThreadContext,
} from './slack-bridge-behavior';
import { canSubscribeToSlackThread, getSlackChatAccessConversationId } from './slack-chat-access';
import { SlackManagedSetupService } from './slack-managed-setup.service';
import { SlackMethodsService } from './slack-methods.service';
import { executeSlackContextQuery, subscribeSlackThread } from './slack-operations';
import { buildSlackOriginDraft, fetchSlackOriginNames } from './slack-origin';
import type { DecodedThread, OriginInput } from '../../integration-origin-support';

type SlackConfig = IntegrationConfigFor<'slack'>;

/**
 * Slack platform integration.
 *
 * Slack callback_data has no small limit, so callback shortening is not required.
 */
@Service()
export class SlackIntegration extends ConfiguredAgentChatIntegration<'slack'> {
	readonly hitl = slackHitl;

	constructor(
		private readonly agentRepository: AgentRepository,
		private readonly slackMethodsService: SlackMethodsService,
	) {
		super();
	}

	readonly type = 'slack';

	readonly credentialTypes = ['slackApi'];

	readonly displayLabel = 'Slack';

	readonly displayIcon = 'slack';

	readonly needsPublicWebhookUrl = true;

	// Slack rejects `markdown_text` over 12,000 characters. The margin covers
	// mentions that the adapter expands to user IDs.
	readonly maxMessageLength = 11_000;

	// Agents stream into Slack by posting the first chunk and editing it every
	// `SLACK_STREAMING_OPTIONS.streamingUpdateIntervalMs`. Wait out a few edit
	// intervals so another agent answers the whole reply, not its first word.
	readonly botMessageSettleMs = 4_000;

	readonly builderGuidance = {
		capabilities: [
			'Receive Slack mentions and messages as agent triggers.',
			'Respond in the latest Slack thread, DM, or channel conversation context.',
			'Send DMs and channel messages, search users/channels, and add emoji reactions.',
			'Render rich cards and feedback requests in Slack messages.',
		],
		useIntegrationWhen: [
			'The agent should be chatted with from Slack, invoked with @mentions, or keep conversing in Slack threads.',
			'The agent needs Slack message context, user/channel lookup, DMs, channel messages, emoji reactions, or rich UI in Slack.',
			'The agent should communicate as the connected Slack bot rather than merely call Slack as a backend API.',
			'A scheduled Agent task should proactively send a DM or channel message through the connected Slack bot.',
		],
		useNodeToolWhen: [
			'Slack is only a backend API step in a broader task and the agent does not need Slack conversation context.',
			'The Slack operation is performed by a non-Agent workflow, or the exact operation is not listed in the Agent integration capabilities.',
		],
		setupSteps: [
			'Each Agent needs its own Slack app, so setup always creates a new one. A Slack app or credential made for a workflow, a Slack Trigger or another Agent does not work here, even when its name matches.',
			'The user needs permission to install apps in the Slack workspace, or a Slack admin who approves the install.',
			'Slack sends messages to this n8n instance, so the instance must be reachable from the internet over HTTPS. An instance on localhost or a private network gets no messages from Slack.',
			'Recommended setup, when the card offers it: click Connect to Slack and sign in, choose the workspace, then click Install app. n8n creates the Slack app and installs it.',
			'Manual setup: click Open Slack dashboard, which opens https://api.slack.com/apps, and sign in. Below the list of apps, under "Your App Configuration Tokens", click Generate Token, choose the workspace and click Generate. Copy the Access Token, which starts with xoxe.xoxp-, not the Refresh Token. Slack explains these tokens at https://docs.slack.dev/authentication/tokens/#config.',
			'Then paste the token into the card and click Install app. In the Slack window that opens, click Allow. n8n creates the Slack app from the token and connects it to this Agent. The token expires 12 hours after Slack issues it: generate a new one if it is older.',
		],
	};

	readonly supportedComponents: readonly RichCardComponentType[] = [
		'section',
		'button',
		'select',
		'radio_select',
		'divider',
		'image',
		'fields',
	];

	readonly contextToolDefinitions = resolveIntegrationContextQueryDefinitions([
		'get_current_message_context',
		'get_current_subject',
		'get_current_user',
		'get_current_channel_info',
		'get_user',
		'get_channel_info',
		'search_users',
		'search_channels',
	]);

	readonly contextToolGuidance = [
		'Prefer get_channel_info when the channel ID is known.',
		'For search_users and search_channels, CONTEXT_SEARCH_INCOMPLETE means that the bounded scan found no matches but more pages remain. Use the returned nextQuery to continue, or explain that the search is incomplete.',
	];

	readonly actionToolDefinitions = resolveIntegrationActionDefinitions([
		'respond',
		'send_dm',
		'send_channel_message',
		'add_reaction',
		'do_not_respond',
	]);

	// Slack accepts files up to 1 GB. The Slack UI shows up to 10 files on one message.
	readonly fileUploadLimits = { maxFiles: 10, maxFileBytes: 1024 * 1024 * 1024 };

	async assertStartupPreconditions(ctx: AgentChannelPreconditionContext): Promise<void> {
		await assertCredentialNotClaimed(this.agentRepository, this.displayLabel, this.type, ctx);
	}

	async onBeforeConnect(ctx: AgentChatIntegrationContext): Promise<void> {
		await this.assertStartupPreconditions(ctx);
	}

	async onRemove(
		ctx: AgentIntegrationRemovalContext,
	): Promise<AgentIntegrationDisconnectWarning | undefined> {
		return await Container.get(SlackManagedSetupService).deleteAppForCredential(ctx);
	}

	protected async prepareSentThreadForConfig(
		thread: Thread<unknown, unknown>,
		integration: SlackConfig,
	): Promise<void> {
		if (this.usesAgentMessagingExperience(integration) && this.isConversationScopedDm(thread.id)) {
			return;
		}
		if (!canSubscribeToSlackThread(integration.settings?.chatAllowlist, { threadId: thread.id }))
			return;
		await subscribeSlackThread(thread);
	}

	messageThreadId(
		message: { id: string; threadId: string; raw?: unknown },
		context?: { inbound?: boolean },
	): string | undefined {
		// 1:1 DMs and group DMs (MPIMs) are conversation-scoped. Re-anchoring
		// each inbound top-level message at its own ts would split that into a
		// new session per message. Private-channel G ids still re-anchor below.
		// Outbound still re-anchors so threaded replies bind at the sent
		// message ts. Threaded inbound already has thread_ts and is not
		// rewritten below.
		if (context?.inbound && this.isConversationScopedInbound(message)) return undefined;
		// Only Slack thread ids are `slack:{channel}:{threadTs}`. A top-level
		// post or DM arrives on the channel-level pseudo-thread (empty threadTs);
		// anchor it at the message's own id so replies correlate. Already-threaded
		// messages keep their id.
		const match = /^slack:([CDG][^:]*):(.*)$/.exec(message.threadId);
		if (!match) return undefined;
		const [, channel, threadTs] = match;
		if (threadTs) return undefined;
		return `slack:${channel}:${message.id}`;
	}

	getPlatformAgentContext(chat: ChatInstance): PlatformAgentContext {
		return getSlackPlatformAgentContext(chat);
	}

	prepareInboundText(text: string, context: PlatformAgentContext): string {
		return prepareSlackInboundText(text, context);
	}

	readonly chatAccess = {
		refreshSettings: true,
		notifyOnDenial: true,
		isOneToOneThread: (threadId: string) => threadId.startsWith('slack:D'),
	};

	protected isUserAllowedForConfig(
		author: Author,
		integration: SlackConfig,
		_sender?: VerifiedSender,
		conversation?: ChatAccessConversation,
	): boolean {
		return matchesChatAllowlist(integration.settings?.chatAllowlist, {
			conversation: getSlackChatAccessConversationId(conversation),
			identity: author.isBot ? undefined : author.userId,
		});
	}

	protected shouldSubscribeToNewMentionForConfig({
		thread,
		message,
		integration,
	}: {
		thread: Thread<unknown, unknown>;
		message: BridgeMessageContextParams['message'];
		integration: SlackConfig;
	}): boolean {
		return canSubscribeToSlackThread(integration.settings?.chatAllowlist, {
			threadId: thread.id,
			raw: message.raw,
			isOneToOneDm: isSlackDirectMessage(message.raw),
		});
	}

	protected shouldHandleInboundMessageForConfig({
		message,
		integration,
	}: {
		message: BridgeMessageContextParams['message'];
		integration: SlackConfig;
	}): boolean {
		// The SDK can route DMs through the mention handler. Check the message itself.
		return (
			integration.settings?.onlyRespondWhenMentioned !== true ||
			message.isMention === true ||
			isSlackDirectMessage(message.raw)
		);
	}

	getReplyExpectation(params: {
		message: BridgeMessageContextParams['message'];
		isNewMention: boolean;
		platformAgentContext: PlatformAgentContext;
	}): ReplyExpectation {
		return getSlackReplyExpectation(params);
	}

	protected async createBridgeExecutionContextForConfig(
		params: BridgeMessageContextParams<SlackConfig>,
	): Promise<BridgeExecutionContext> {
		return await createSlackBridgeExecutionContext(params);
	}

	async createResumeExecutionContext(params: {
		chat: ChatInstance;
		thread: BridgeMessageContextParams['thread'];
		logger: BridgeMessageContextParams['logger'];
		agentId: string;
		slackThreadContext?: SlackThreadContext;
	}): Promise<BridgeResumeExecutionContext> {
		return await createSlackResumeExecutionContext(params);
	}

	async executeContextQuery(params: PlatformContextQueryParams): Promise<unknown> {
		if (!params.chat) return connectionUnavailable();
		return await executeSlackContextQuery({
			chat: params.chat,
			query: params.query,
			input: params.input,
			abortSignal: params.abortSignal,
		});
	}

	buildOriginDraft(input: OriginInput, decoded: DecodedThread) {
		return buildSlackOriginDraft(input, decoded);
	}

	async fetchOriginNames(input: OriginInput, origin: AgentMessageIntegrationOrigin) {
		return await fetchSlackOriginNames(input, origin);
	}

	/** One install belongs to one workspace, and `auth.test` names both. */
	async describeAccount(credential: Record<string, unknown>) {
		const response = await this.slackMethodsService.callSlackApi<{
			user?: unknown;
			team?: unknown;
		}>('auth.test', {}, { authorization: `Bearer ${this.extractBotToken(credential)}` });
		if (!response.ok) return undefined;
		return {
			botName: typeof response.user === 'string' ? response.user : undefined,
			workspaceNames: typeof response.team === 'string' ? [response.team] : undefined,
		};
	}

	resolveEpisodicScope({
		agentId,
		integrationType,
		author,
		origin,
	}: EpisodicScopeContext): ResolvedEpisodicScope | null {
		if (integrationType !== 'slack' || origin?.type !== 'slack') return null;
		if (!agentId || !origin.workspaceId || !origin.channelId) return null;

		let ownerId: string;
		switch (origin.conversationKind) {
			case 'channel':
			case 'group':
				ownerId = origin.channelId;
				break;
			case 'dm':
				ownerId = author.id;
				break;
			default:
				return null;
		}
		if (!ownerId || ownerId === 'unknown') return null;

		const scopeId = ['slack', agentId, origin.workspaceId, origin.conversationKind, ownerId]
			.map(encodeURIComponent)
			.join(':');
		return { writeScopeId: scopeId, readScopeIds: [scopeId] };
	}

	protected async createAdapterForConfig(
		ctx: AgentChatIntegrationContext<SlackConfig>,
	): Promise<unknown> {
		const botToken = this.extractBotToken(ctx.credential);
		const signingSecret = this.extractSigningSecret(ctx.credential);
		return await createSlackSourceAdapter({
			botToken,
			signingSecret,
			// Post-and-edit delivers short updates without a native stream buffer.
			nativeStreaming: false,
			agentView: this.usesAgentMessagingExperience(ctx.integration),
		});
	}

	/**
	 * Echo Slack's `url_verification` challenge so the webhook URL can be
	 * verified during manifest install — before the user has configured the
	 * bot token + signing secret in n8n. Slack's docs:
	 * https://api.slack.com/events/url_verification
	 */
	handleUnauthenticatedWebhook(
		context: UnauthenticatedWebhookContext,
	): UnauthenticatedWebhookResponse | undefined {
		const { body } = context;
		if (!body || typeof body !== 'object') return undefined;
		const evt = body as { type?: unknown; challenge?: unknown };
		if (evt.type === 'url_verification' && typeof evt.challenge === 'string') {
			return { status: 200, body: { challenge: evt.challenge } };
		}
		return undefined;
	}

	/**
	 * Extract the bot token from a decrypted Slack bot-token credential.
	 */
	private extractBotToken(credential: Record<string, unknown>): string {
		const token =
			typeof credential.accessToken === 'string' && credential.accessToken
				? credential.accessToken
				: undefined;

		if (!token) {
			throw new Error(
				'Could not extract a bot token from the Slack credential. ' +
					'Please ensure the credential has a valid access token.',
			);
		}

		if (!token.startsWith('xoxb-')) {
			const prefix = token.split('-')[0] ?? 'unknown';
			throw new Error(
				`The Slack credential contains a "${prefix}-" token, but agent integrations require a Bot User OAuth Token ("xoxb-"). ` +
					'You can find this in your Slack app under OAuth & Permissions → Bot User OAuth Token.',
			);
		}

		return token;
	}

	private extractSigningSecret(credential: Record<string, unknown>): string {
		const secret = credential.signatureSecret;
		if (typeof secret === 'string' && secret) {
			return secret;
		}

		throw new Error(
			'The Slack credential is missing a signing secret, which is required for agent integrations. ' +
				'Edit the credential and add your Slack app\'s "Signing Secret" (found under Basic Information in the Slack API dashboard).',
		);
	}

	private usesAgentMessagingExperience(integration: SlackConfig): boolean {
		return integration.settings?.messagingExperience === 'agent';
	}

	private isConversationScopedDm(threadId: string): boolean {
		return /^slack:D[^:]+:$/.test(threadId);
	}

	private isConversationScopedInbound(message: { threadId: string; raw?: unknown }): boolean {
		if (this.isConversationScopedDm(message.threadId)) return true;
		// G is shared by MPIMs and legacy private channels; only MPIMs are
		// one conversation. Missing channel_type is treated as a channel.
		return (
			/^slack:G[^:]+:$/.test(message.threadId) &&
			isRecord(message.raw) &&
			message.raw.channel_type === 'mpim'
		);
	}
}
