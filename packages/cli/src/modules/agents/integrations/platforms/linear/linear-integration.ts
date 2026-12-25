import type { ResolvedEpisodicScope } from '@n8n/agents';
import type { AgentMessageIntegrationOrigin } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { Service } from '@n8n/di';

import {
	AgentChatIntegration,
	type AgentChatIntegrationContext,
	type EpisodicScopeContext,
	type PlatformActionParams,
	type PlatformContextQueryParams,
} from '../../agent-chat-integration';
import { loadLinearAdapter } from '../../esm-loader';
import {
	resolveIntegrationActionDefinitions,
	resolveIntegrationContextQueryDefinitions,
} from '../../integration-tool-definitions';
import { connectionUnavailable } from '../../integration-helpers';
import type { IntegrationActionResult } from '../../integration-tools';
import { executeLinearAction, executeLinearContextQuery } from './linear-operations';
import {
	LINEAR_ACTION_TOOL_DEFINITIONS,
	LINEAR_CONTEXT_QUERY_TOOL_DEFINITIONS,
} from './linear-tool-definitions';
import { buildLinearOriginDraft, fetchLinearOriginNames } from './linear-origin';
import type { DecodedThread, OriginInput } from '../../integration-origin-support';

/**
 * Linear platform integration.
 *
 * Linear comments have no interactive UI surface, so this integration omits
 * `supportedComponents` entirely.
 *
 * Mention detection in the Chat SDK is a literal string match on
 * `@<adapter.userName>` in the comment body. The adapter defaults `userName` to
 * `'linear-bot'`, so `createAdapter` eagerly fetches the bot user's
 * Linear display name via GraphQL and passes it in —
 * that way `@AgentName`-style mentions fire `onNewMention` as expected.
 */
@Service()
export class LinearIntegration extends AgentChatIntegration {
	readonly hitl = { supported: false } as const;
	readonly type = 'linear';

	readonly credentialTypes = ['linearOAuth2Api'];

	readonly displayLabel = 'Linear';

	readonly displayIcon = 'linear';

	readonly needsPublicWebhookUrl = true;

	readonly builderGuidance = {
		capabilities: [
			'Receive Linear issue/comment events and preserve the current Linear issue/comment context.',
			'Respond in the current Linear conversation when the agent was triggered from Linear.',
			'Read Linear users, teams, projects, labels, issue states, and issues through integration context tools.',
			'Create/update Linear issues and create comments when acting in the connected Linear context.',
		],
		useIntegrationWhen: [
			'The agent should be chatted with from Linear issues/comments or participate in Linear agent sessions.',
			'The agent needs the current Linear issue/comment subject or should reply into the same Linear conversation.',
			'The user describes Linear as the place where humans will talk to or trigger the agent.',
		],
		useNodeToolWhen: [
			'The agent only needs to search, create, or update Linear tickets as a capability while being triggered from Slack, schedule, Preview, or another source.',
			'The request is ticket management, triage, or customer-feedback filing in Linear without requiring a Linear chat/comment trigger.',
			'The user needs explicit configurable Linear node operations or approval gates for issue creation/update rather than conversation-aware Linear replies.',
		],
		setupSteps: [
			'Each Agent needs its own Linear OAuth application, because the application sends its webhook to one Agent. Setup always creates a new credential.',
			'The user needs admin access to the Linear workspace.',
			'Linear sends events to this n8n instance, so the instance must be reachable from the internet over HTTPS. An instance on localhost or a private network gets no events from Linear.',
			'Click Open Linear and create a new OAuth application. Add a name, a description and a URL. Paste the redirect URI and the webhook URL from the card, and under webhooks select Agent session events.',
			'In the card, click New credential and enter the Client ID, Client secret and Signing secret from the application. Then click Connect.',
		],
	};

	readonly contextToolDefinitions = [
		...resolveIntegrationContextQueryDefinitions([
			'get_current_message_context',
			'get_current_subject',
			'get_current_user',
			'get_user',
			'search_users',
		]),
		...LINEAR_CONTEXT_QUERY_TOOL_DEFINITIONS,
	];

	readonly actionToolDefinitions = [
		...resolveIntegrationActionDefinitions(['respond']),
		...LINEAR_ACTION_TOOL_DEFINITIONS,
	];

	constructor(
		private readonly logger: Logger,
		private readonly outboundHttp: OutboundHttp,
	) {
		super();
	}

	async executeContextQuery(params: PlatformContextQueryParams): Promise<unknown> {
		if (!params.chat) return connectionUnavailable();
		return await executeLinearContextQuery({
			chat: params.chat,
			query: params.query,
			input: params.input,
		});
	}

	async executeAction(params: PlatformActionParams): Promise<IntegrationActionResult | undefined> {
		if (!params.chat) return connectionUnavailable();
		return await executeLinearAction({
			chat: params.chat,
			descriptor: params.descriptor,
			action: params.action,
			input: params.input,
		});
	}

	buildOriginDraft(input: OriginInput, decoded: DecodedThread) {
		return buildLinearOriginDraft(input, decoded);
	}

	async fetchOriginNames(input: OriginInput, origin: AgentMessageIntegrationOrigin) {
		return await fetchLinearOriginNames(input, origin);
	}

	/**
	 * A Linear team owns its memories. Issues, projects, authors and names do not
	 * define ownership. Without the agent, credential or team, memory stays off.
	 */
	resolveEpisodicScope({
		agentId,
		credentialId,
		integrationType,
		origin,
	}: EpisodicScopeContext): ResolvedEpisodicScope | null {
		if (integrationType !== 'linear' || origin?.type !== 'linear') return null;
		if (!agentId || !credentialId || !origin.teamId) return null;

		const scopeId = ['linear', agentId, credentialId, origin.teamId]
			.map(encodeURIComponent)
			.join(':');
		return { writeScopeId: scopeId, readScopeIds: [scopeId] };
	}

	async createAdapter(ctx: AgentChatIntegrationContext): Promise<unknown> {
		const accessToken = this.extractAccessToken(ctx.credential);
		const webhookSecret = this.extractSigningSecret(ctx.credential);
		const userName = await this.fetchDisplayName(accessToken);
		const mode = this.extractMode(ctx.credential);

		const { createLinearAdapter } = await loadLinearAdapter();

		return createLinearAdapter({
			accessToken,
			webhookSecret,
			...(userName ? { userName } : {}),
			...(mode ? { mode } : {}),
		});
	}

	/**
	 * Determine which auth variant the adapter config expects.
	 *
	 * - `linearOAuth2Api` stores an OAuth access token in
	 *   `oauthTokenData.access_token` — passed as `accessToken` (adapter skips
	 *   auto-refresh and treats it as a pre-obtained token, per option B of the
	 *   @chat-adapter/linear README).
	 */
	private extractAccessToken(credential: Record<string, unknown>): string {
		const tokenData = credential.oauthTokenData as Record<string, unknown> | undefined;
		const oauthToken = tokenData?.access_token ?? tokenData?.accessToken;
		if (typeof oauthToken === 'string' && oauthToken) {
			return oauthToken;
		}

		throw new Error(
			'Could not extract an OAuth access token from the Linear credential. ' +
				'Please ensure the credential has completed the OAuth flow (linearOAuth2Api).',
		);
	}

	private extractSigningSecret(credential: Record<string, unknown>): string {
		const secret = credential.signingSecret;
		if (typeof secret === 'string' && secret) {
			return secret;
		}

		throw new Error(
			'The Linear credential is missing a signing secret, which is required for ' +
				'agent integrations. Edit the credential and add the signing secret from ' +
				'your Linear webhook configuration (Settings → API → Webhooks → Signing secret).',
		);
	}

	private extractMode(credential: Record<string, unknown>): 'agent-sessions' | undefined {
		return credential.actor === 'app' ? 'agent-sessions' : undefined;
	}

	/**
	 * OAuth access tokens need `Authorization: Bearer <token>`. Returns
	 * undefined on any failure — the adapter falls back to its default
	 * `linear-bot` name.
	 */
	private async fetchDisplayName(accessToken: string): Promise<string | undefined> {
		try {
			const response = await this.outboundHttp
				.requests({
					useDefaultSsrfPolicy: 'unsafe', // the GraphQL host is the fixed, public Linear API endpoint
				})
				.request({
					method: 'POST',
					url: 'https://api.linear.app/graphql',
					headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
					body: { query: '{ viewer { displayName } }' },
					json: true,
					returnFullResponse: true,
					ignoreHttpStatusErrors: true,
				});
			if (response.statusCode < 200 || response.statusCode >= 300) return undefined;

			const json = response.body as {
				data?: { viewer?: { displayName?: string } };
			};

			return json.data?.viewer?.displayName;
		} catch (error) {
			this.logger.debug(
				`[LinearIntegration] viewer lookup failed: ${error instanceof Error ? error.message : String(error)}`,
			);

			return undefined;
		}
	}
}
