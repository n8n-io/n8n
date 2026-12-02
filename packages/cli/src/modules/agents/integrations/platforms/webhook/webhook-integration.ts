import {
	WEBHOOK_INTEGRATION_TYPE,
	webhookAuthentication,
	webhookCredentialType,
	type AgentIntegrationConfig,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { BadRequestError, UnexpectedError } from '@n8n/errors';

import { AgentChatIntegration } from '../../agent-chat-integration';
import type { IntegrationActionDefinition } from '../../integration-tool-types';

/**
 * The webhook channel: an external caller sends a message over HTTP and gets the
 * reply in the same response. It has no platform runtime, and its credential only
 * checks the caller.
 */
@Service()
export class WebhookIntegration extends AgentChatIntegration {
	readonly type = WEBHOOK_INTEGRATION_TYPE;

	readonly credentialTypes = ['httpHeaderAuth', 'jwtAuth'];

	readonly displayLabel = 'API';

	readonly displayIcon = 'plug';

	readonly requiresChatInstance = false;

	/** There is one URL for each agent, so a request cannot tell two connections apart. */
	readonly singleConnectionPerAgent = true;

	/**
	 * The reply is the agent's text in the HTTP response, so the channel has no
	 * action tool. Without actions, the channel offers no approval setting.
	 */
	readonly actionToolDefinitions: IntegrationActionDefinition[] = [];

	readonly builderGuidance = {
		capabilities: [
			'Let an external system or a backend send a message to the published agent over HTTP and get the reply in the same response.',
			'Continue a conversation when the caller sends back the conversation ID.',
			'Ask the caller to approve an action that needs approval: the reply gives a URL, and the caller sends the decision to it.',
		],
		useIntegrationWhen: [
			'The user wants to call the agent from their own backend or server-side app over HTTP. Browser apps cannot call it yet.',
		],
		useNodeToolWhen: [
			'The agent itself must call an external HTTP API. Use an HTTP Request node tool for that.',
		],
		setupSteps: [
			'Choose who can send messages: None lets anyone with the URL, Header Auth and JWT Auth need a credential. For a credential, click New credential in the card.',
			'Send POST requests to the endpoint URL from the card. The response contains the reply and a conversation ID. The Agent answers only after it is published.',
		],
	};

	acceptedCredentialTypes(integration: AgentIntegrationConfig): string[] {
		const credentialType = webhookCredentialType(
			integration.type === this.type ? integration.settings : undefined,
		);
		return credentialType ? [credentialType] : [];
	}

	validateConfig(integration: AgentIntegrationConfig): void {
		if (integration.type !== this.type) return;
		const authentication = webhookAuthentication(integration);
		if (!authentication) {
			throw new BadRequestError('Choose an authentication for the API channel');
		}
		const hasCredential = integration.credentialId.trim() !== '';
		if (authentication === 'none' && hasCredential) {
			throw new BadRequestError('An API channel without authentication takes no credential');
		}
		if (authentication !== 'none' && !hasCredential) {
			throw new BadRequestError('This API channel authentication needs a credential');
		}
	}

	/** The webhook channel has no platform context to store on a message. */
	buildOriginDraft() {
		return undefined;
	}

	/** Callers have no identity, so a webhook turn has no episodic memory. */
	resolveEpisodicScope() {
		return null;
	}

	async createAdapter(): Promise<unknown> {
		throw new UnexpectedError('The webhook integration has no platform adapter.');
	}
}
