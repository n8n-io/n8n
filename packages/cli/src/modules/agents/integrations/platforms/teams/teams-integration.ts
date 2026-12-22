import type {
	AgentIntegrationConfig,
	AgentIntegrationDisconnectWarning,
	RichCardComponentType,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { Attachment, Message, Thread } from 'chat';
import { UserError } from '@n8n/errors';

import { AgentRepository } from '../../../repositories/agent.repository';
import { createAdapterLogger } from '../../adapter-logger';
import { credentialField, requireCredentialField } from '../../credential-fields';
import {
	AgentChatIntegration,
	type AgentChannelPreconditionContext,
	type AgentChatIntegrationContext,
	type AgentIntegrationRemovalContext,
	type BridgeExecutionContext,
	type BridgeMessageContextParams,
	type BridgeResumeExecutionContext,
	type PlatformContextQueryParams,
} from '../../agent-chat-integration';
import { expandSelectsToButtons, type SuspendComponent } from '../../component-mapper';
import { assertCredentialNotClaimed } from '../../credential-claim';
import { loadTeamsAdapter } from '../../esm-loader';
import {
	resolveIntegrationActionDefinitions,
	resolveIntegrationContextQueryDefinitions,
} from '../../integration-tool-definitions';
import { INTEGRATION_ERROR_CODES } from '../../integration-error-codes';
import { connectionUnavailable } from '../../integration-helpers';
import type { IntegrationAction, ReplyExpectation } from '../../integration-tool-types';
import { startTypingIndicator } from '../typing-indicator';
import { conversationTypeOf } from './teams-activity';
import { TeamsCleanupService } from './teams-cleanup.service';
import { READ_PERMISSIONS } from './teams-manifest.service';
import { fetchTeamsMessageFiles, graphHttpOf } from './teams-message-files';
import { executeTeamsContextQuery } from './teams-operations';
import { buildTeamsOriginDraft } from './teams-origin';
import type { DecodedThread, OriginInput } from '../../integration-origin-support';

/** Pinned so a stray TEAMS_API_URL env var cannot redirect proactive sends. */
const TEAMS_API_URL = 'https://smba.trafficmanager.net/teams';

const GLOBAL_GRAPH_API_BASE_URL = 'https://graph.microsoft.com';

/**
 * The model input carries no sign of whether the bot was addressed, so a
 * message read only through read-all looks like a direct question.
 */
const ANSWER_AS_TEXT =
	'To answer, write your answer as normal text. It is posted for you. Do not use the respond action for it.';

const OPTIONAL_REPLY_NOTE = [
	'<reply_guidance>',
	'This message does not mention you. You read it because you can read every message in this conversation.',
	'Answer only if the message is meant for you or you can add something useful within your role.',
	ANSWER_AS_TEXT,
	'Otherwise, call do_not_respond once. That ends your turn.',
	'</reply_guidance>',
].join('\n');

/** A follow-up in a thread the agent joined may answer the agent itself. */
const JOINED_THREAD_REPLY_NOTE = [
	'<reply_guidance>',
	'This message does not mention you, but it is in a conversation you joined earlier.',
	'Answer if it continues your conversation or asks you something.',
	ANSWER_AS_TEXT,
	'If it is aimed at someone else, call do_not_respond once. That ends your turn.',
	'</reply_guidance>',
].join('\n');

/**
 * The adapter reports every inbound author as a person, so the activity is
 * read instead. Bot Framework gives bot accounts a `28:` id.
 */
function isFromBot(activity: unknown): boolean {
	if (!isRecord(activity) || !isRecord(activity.from)) return false;
	const { id, role } = activity.from;
	return role === 'bot' || (typeof id === 'string' && id.startsWith('28:'));
}

const SEND_DENIED: Partial<Record<IntegrationAction, string>> = {
	send_dm:
		'Teams did not allow this direct message. The person must have the app installed in Teams first. Ask them, or a Teams admin, to add the app, then try again.',
	send_channel_message:
		'Teams did not allow this post. The app must be added to the team or group chat first. Ask a team owner to add the app, then try again.',
};

function canEncodeThreadId(adapter: unknown): adapter is {
	encodeThreadId(data: { conversationId: string; serviceUrl: string }): string;
} {
	return isRecord(adapter) && typeof adapter.encodeThreadId === 'function';
}

/** Interval picked to match Discord's; Teams does not document the expiry. */
const TEAMS_TYPING_REFRESH_MS = 8000;

/**
 * A tenant ID is a GUID or a verified domain. The value reaches the Teams SDK,
 * which interpolates it into a token URL path, so the shape is checked before
 * it gets there.
 *
 * The domain form is matched per label rather than by alphabet: a value of `.`
 * or `..` passes an alphabet check, and URL normalization then drops the tenant
 * segment entirely. Two labels minimum, each starting and ending alphanumeric.
 */
const TENANT_ID_GUID = /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;
const TENANT_ID_DOMAIN =
	/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/**
 * Teams sits with Discord rather than Telegram on registration: the messaging
 * endpoint is configured once in Azure Bot Service, so there is no API call to
 * register or release it and no `onAfterConnect`/`onBeforeDisconnect` hook.
 *
 * Direct messages, team channels and group chats are all supported. Outside a
 * DM the bot must be @-mentioned, and the mention subscribes the conversation.
 * In a channel that subscription covers the one thread, because the thread id
 * carries the root message id. In a group chat it covers the whole chat.
 *
 * The manifest carries `ChannelMessage.Read.Group` and `ChatMessage.Read.Chat`
 * for each surface that is on, so files can be read through Graph. Teams grants
 * them when the app is added to a team or a chat, and they make Teams deliver
 * every message instead of mentions alone. Acting on a message without a
 * mention is a setup choice for each surface: `readAllChannelMessages` and
 * `readAllGroupMessages`. Each such message runs the agent with an optional
 * reply, so the agent decides whether to speak.
 */
@Service()
export class TeamsIntegration extends AgentChatIntegration {
	readonly type = 'teams';

	/**
	 * Deletes nothing. The app registration, the bot and the catalogued Teams app
	 * depend on each other, and colleagues may already have the app installed, so
	 * the user is told what is left rather than having it removed for them.
	 */
	async onRemove(
		ctx: AgentIntegrationRemovalContext,
	): Promise<AgentIntegrationDisconnectWarning | undefined> {
		return await Container.get(TeamsCleanupService).describeLeftovers({
			user: ctx.user,
			projectId: ctx.projectId,
			credentialId: ctx.credentialId,
		});
	}

	readonly credentialTypes = ['microsoftEntraServicePrincipalApi'];

	readonly displayLabel = 'Microsoft Teams';

	readonly displayIcon = 'teams';

	readonly needsPublicWebhookUrl = true;

	readonly internal = false;

	readonly singleConnectionPerAgent = true;

	readonly builderGuidance = {
		capabilities: [
			'Receive Microsoft Teams direct messages, team channel messages and group chat messages as agent triggers.',
			'Respond in the same Microsoft Teams conversation, and in the same channel thread.',
			'Send direct messages to people and post new messages to team channels and group chats, including from scheduled tasks with no inbound message.',
			'In a team channel or group chat, run when @-mentioned. When the setup turns on reading all messages there, run on every message and decide whether to reply, or stay silent.',
			'Add emoji reactions to messages.',
			'Render Adaptive Cards with buttons.',
		],
		useIntegrationWhen: [
			'The agent should be chatted with from Microsoft Teams or act as a Teams bot.',
			'The agent needs to reply to Teams users in the same conversation context.',
			'The agent should take part in a Microsoft Teams channel or group chat.',
			'A scheduled Agent task should proactively send a Teams direct message or channel message through the connected bot.',
		],
		useNodeToolWhen: [
			'Microsoft Teams is only a backend API step and the agent does not need to be connected as a Teams chat surface.',
			'The Teams operation is performed by a non-Agent workflow, or the exact operation is not listed in the Agent integration capabilities.',
		],
		setupSteps: [
			'Each Agent needs its own Microsoft app, so setup always creates a new credential. An app that another Agent uses, in any project, does not work here.',
			'The user needs a Microsoft work account and the Contributor role on an Azure subscription. An admin in the organization may need to approve n8n or the app once.',
			'Microsoft Teams sends messages to this n8n instance, so the instance must be reachable from the internet over HTTPS. An instance on localhost or a private network gets no messages from Teams.',
			'Recommended setup, when the card offers it: click Sign in with Microsoft, then Create app, then choose an Azure subscription and click Create Azure Bot. Choose where the Agent works: direct chats, team channels or group chats.',
			'Then install the app. Install for me downloads a package: in Teams, open Apps, then Manage your apps, then Upload an app. Publish to organization adds it to the app catalog, and a Teams admin may need to approve it.',
			'Manual setup: click Open Microsoft Entra and register a new application. Copy the Directory (tenant) ID and Application (client) ID, then add a client secret and copy its value. In the card, click New credential and enter these three values. Click Deploy to Azure, choose the subscription and resource group, choose where the Agent works, then download the app package and upload it in Teams. If the user already made an Azure Bot for this new app registration, click Use an existing Azure Bot instead of Deploy to Azure: paste the messaging endpoint from the card into the bot’s Configuration page, and turn on the Microsoft Teams channel.',
		],
	};

	readonly supportedComponents: readonly RichCardComponentType[] = [
		'section',
		'button',
		'divider',
		'fields',
		'image',
	];

	readonly contextToolDefinitions = resolveIntegrationContextQueryDefinitions([
		'get_current_message_context',
		'get_current_subject',
		'get_current_user',
		'get_user',
		'search_users',
		'search_channels',
	]);

	readonly contextToolGuidance = [
		'For search_users, pass input.email to find a person by email address. The returned userId works with send_dm.',
		'search_channels matches team and channel names, for example "Marketing General". The returned channelId works with send_channel_message.',
	];

	readonly actionToolDefinitions = resolveIntegrationActionDefinitions([
		'respond',
		'send_dm',
		'send_channel_message',
		'edit_message',
		'add_reaction',
		'do_not_respond',
	]);

	readonly actionToolGuidance = [
		'respond works only in reply to an inbound Teams message. In a scheduled task, or to reach another person or conversation, use send_dm or send_channel_message.',
		'For send_dm, userId is a Teams user ID (29:...) or the Microsoft Entra object ID of the person, never an email or a name. To reach someone by email, call search_users first.',
		'For send_channel_message, channelId is a Teams conversation ID such as 19:...@thread.tacv2 for a team channel or 19:...@thread.v2 for a group chat, a channelId from search_channels, or one from get_current_message_context. Each call starts a new post.',
		'For edit_message, pass the messageId returned by a previous Teams action or get_current_message_context. The current Teams conversation is selected automatically.',
		'For add_reaction, use one of thumbs_up, eyes, check, x, rocket, thinking or pin, or a Teams reaction type such as like, heart or laugh.',
		'A channel or group chat message that does not mention you needs no reply. Use do_not_respond unless you have something useful to add.',
		'To acknowledge a message with only a reaction, call add_reaction and then do_not_respond. Any text you write after add_reaction is posted as a reply.',
	];

	/**
	 * A channel or group chat card goes out as a Teams targeted message, so the
	 * rest of the channel never sees the approval. Delivery-scoped only: nothing
	 * verifies who clicks.
	 *
	 * Deleting the answered card relies on
	 * `patches/@chat-adapter__teams@4.39.0.patch`, because the adapter mutates a
	 * targeted activity without `?isTargetedActivity=true` and Teams answers
	 * 400. Drop the patch once upstream sends the flag (vercel/chat#950).
	 */
	readonly targetSuspensionCardAtActingUser = true;

	/**
	 * A direct message renders progressively; every other conversation posts one
	 * message. The choice is made for each conversation in
	 * `createBridgeExecutionContext` rather than here.
	 */
	readonly disableStreaming = false;

	/**
	 * Text that follows a card is posted on its own rather than folded back into
	 * the message being edited above it.
	 */
	readonly singleStreamedRunPerTurn = true;

	/**
	 * A message without a mention runs only on a surface whose read-all setting
	 * is on, and never when another bot wrote it. Two listening bots in one
	 * channel would otherwise answer each other.
	 */
	shouldHandleUnmentionedMessage({
		message,
		integration,
	}: {
		message: { raw: unknown };
		integration: AgentIntegrationConfig;
	}): boolean {
		if (isFromBot(message.raw)) return false;
		const settings = integration.type === 'teams' ? integration.settings : undefined;
		const type = conversationTypeOf(message.raw);
		const permission = READ_PERMISSIONS.find((p) => p.conversationType === type);
		return (
			permission !== undefined &&
			settings?.[permission.requires] === true &&
			settings[permission.setting] === true
		);
	}

	/** Only a direct message or a mention obliges the agent to answer. */
	getReplyExpectation({
		message,
		isNewMention,
	}: {
		message: { isMention?: boolean; raw: unknown };
		isNewMention: boolean;
	}): ReplyExpectation {
		if (isNewMention || message.isMention === true) return 'required';
		return conversationTypeOf(message.raw) === 'personal' ? 'required' : 'optional';
	}

	/**
	 * People copy a raw `19:` conversation ID out of Teams, but the adapter only
	 * reads its own encoded form, which also carries the service URL.
	 */
	normalizeChannelId(channelId: string, adapter: unknown): string {
		if (!channelId.startsWith('19:') || !canEncodeThreadId(adapter)) {
			return super.normalizeChannelId(channelId, adapter);
		}
		return adapter.encodeThreadId({ conversationId: channelId, serviceUrl: `${TEAMS_API_URL}/` });
	}

	/** Teams refuses a proactive send until the app is added where it posts. */
	describeActionError(action: IntegrationAction, error: unknown) {
		const message = SEND_DENIED[action];
		if (!message || !isRecord(error) || error.code !== 'PERMISSION_DENIED') return undefined;
		return { code: INTEGRATION_ERROR_CODES.PERMISSION_NOT_GRANTED, message };
	}

	async executeContextQuery(params: PlatformContextQueryParams): Promise<unknown> {
		if (!params.chat) return connectionUnavailable();
		return await executeTeamsContextQuery({
			chat: params.chat,
			query: params.query,
			input: params.input,
			abortSignal: params.abortSignal,
		});
	}

	async fetchInboundAttachments({
		thread,
		message,
	}: {
		thread: Thread<unknown, unknown>;
		message: Message<unknown>;
	}): Promise<Attachment[]> {
		const http = graphHttpOf(thread.adapter);
		return http ? await fetchTeamsMessageFiles(http, message.raw) : [];
	}

	constructor(
		private readonly logger: Logger,
		private readonly agentRepository: AgentRepository,
	) {
		super();
	}

	buildOriginDraft(input: OriginInput, decoded: DecodedThread) {
		return buildTeamsOriginDraft(input, decoded);
	}

	/** Episodic memory stays off until this channel defines its ownership policy. */
	resolveEpisodicScope() {
		return null;
	}

	async createAdapter(ctx: AgentChatIntegrationContext): Promise<unknown> {
		const { appId, appPassword, appTenantId } = this.extractBotCredentials(ctx.credential);
		const { createTeamsAdapter } = await loadTeamsAdapter();

		return createTeamsAdapter({
			appId,
			appPassword,
			appTenantId,
			apiUrl: TEAMS_API_URL,
			// The Entra credential always carries a tenant ID, so a bot registered as
			// multi-tenant is still driven single-tenant here. Nothing detects that
			// mismatch: it surfaces as a token-mint failure on the first message.
			appType: 'SingleTenant',
			logger: createAdapterLogger(this.logger, '[TeamsAdapter]'),
		});
	}

	async assertStartupPreconditions(ctx: AgentChannelPreconditionContext): Promise<void> {
		await assertCredentialNotClaimed(this.agentRepository, this.displayLabel, this.type, ctx);
	}

	async onBeforeConnect(ctx: AgentChatIntegrationContext): Promise<void> {
		await this.assertStartupPreconditions(ctx);

		// Surface a bad credential at connect rather than at the first message.
		this.extractBotCredentials(ctx.credential);
	}

	/**
	 * Adaptive Cards do render a select as `Input.ChoiceSet`, but the adapter
	 * submits one through a `__auto_submit` sentinel that fans every input out as
	 * its own action event. A suspended tool call expects a single action to
	 * resume it, so options become individual buttons instead.
	 */
	normalizeComponents(components: SuspendComponent[]): SuspendComponent[] {
		return expandSelectsToButtons(components);
	}

	/**
	 * Only a direct message renders progressively. Post-and-edit would work in a
	 * channel too, but a message that visibly rewrites itself is far more
	 * disruptive there, so that stays a separate decision.
	 */
	async createBridgeExecutionContext(
		params: BridgeMessageContextParams,
	): Promise<BridgeExecutionContext> {
		const streamable = params.thread.isDM;
		return {
			platformAgentContext: {},
			...(params.replyExpectation === 'optional'
				? {
						historyContext: params.inSubscribedThread
							? JOINED_THREAD_REPLY_NOTE
							: OPTIONAL_REPLY_NOTE,
					}
				: {}),
			forceBuffered: !streamable,
			// A queued message is only captured here; the turn that would clear the
			// indicator runs later, so starting one now leaves it refreshing alone.
			statusHandle:
				params.startStatus === false
					? undefined
					: this.startTyping(params.thread, params.logger, params.agentId),
		};
	}

	/** A card action arrives as an invoke activity, which carries no streamer. */
	async createResumeExecutionContext(params: {
		thread: BridgeMessageContextParams['thread'];
		logger: BridgeMessageContextParams['logger'];
		agentId: string;
	}): Promise<BridgeResumeExecutionContext> {
		return {
			forceBuffered: true,
			statusHandle: this.startTyping(params.thread, params.logger, params.agentId),
		};
	}

	private startTyping(
		thread: BridgeMessageContextParams['thread'],
		logger: BridgeMessageContextParams['logger'],
		agentId: string,
	) {
		return startTypingIndicator(thread, {
			logger,
			agentId,
			platform: 'Microsoft Teams',
			refreshMs: TEAMS_TYPING_REFRESH_MS,
		});
	}

	/**
	 * The certificate check is ours to make: that mode stores no `clientSecret`,
	 * so passing it through would build an adapter with no secret and fail later
	 * with an opaque authentication error.
	 */
	private extractBotCredentials(credential: Record<string, unknown>): {
		appId: string;
		appPassword: string;
		appTenantId: string;
	} {
		if (credentialField(credential, 'authentication') === 'certificate') {
			throw new UserError(
				'Microsoft Teams channels cannot use certificate authentication. ' +
					'Switch the credential to Client Secret, or create a credential that uses one.',
			);
		}

		const graphApiBaseUrl = credentialField(credential, 'graphApiBaseUrl');
		if (graphApiBaseUrl && graphApiBaseUrl.replace(/\/+$/, '') !== GLOBAL_GRAPH_API_BASE_URL) {
			throw new UserError(
				'Microsoft Teams channels only reach the global Microsoft cloud. ' +
					"Set the credential's Microsoft Graph API base URL back to https://graph.microsoft.com.",
			);
		}

		const appTenantId = requireCredentialField(
			credential,
			'tenantId',
			'The Microsoft Teams credential is missing a Directory (tenant) ID. Copy it from the app registration overview in the Microsoft Entra admin center.',
		);
		if (!TENANT_ID_GUID.test(appTenantId) && !TENANT_ID_DOMAIN.test(appTenantId)) {
			throw new UserError(
				'The Microsoft Teams credential has an invalid Directory (tenant) ID. ' +
					'Use the GUID from the app registration overview, or a verified domain such as contoso.onmicrosoft.com.',
			);
		}

		return {
			appId: requireCredentialField(
				credential,
				'clientId',
				'The Microsoft Teams credential is missing an Application (client) ID. Copy it from the app registration overview in the Microsoft Entra admin center.',
			),
			appPassword: requireCredentialField(
				credential,
				'clientSecret',
				'The Microsoft Teams credential is missing a Client Secret. Create one under Certificates & secrets on the app registration.',
			),
			appTenantId,
		};
	}
}
