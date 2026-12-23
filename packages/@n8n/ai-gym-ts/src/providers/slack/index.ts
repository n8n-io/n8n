import type { ProviderDefinition } from '../../core/provider';

/** Slack: the Web API of the Slack node and incoming webhooks. */
export const slackProvider: ProviderDefinition = {
	id: 'slack',
	title: 'Slack',
	version: 1,
	services: [
		{
			slug: 'slack',
			hosts: ['slack.com', 'hooks.slack.com', 'files.slack.com'],
			auth: { header: 'authorization', prefix: 'Bearer ' },
		},
	],
	storeNamespaces: ['slack'],
	n8n: {
		nodeTypes: {
			'n8n-nodes-base.slack': 'slack',
			'n8n-nodes-base.slackTool': 'slack',
		},
		credentialTypes: {
			slackApi: { service: 'slack', signingSecretField: 'signatureSecret' },
			slackOAuth2Api: { service: 'slack', signingSecretField: 'signatureSecret' },
		},
	},
	async load() {
		// Loaded on the first use, so a Gym that serves no Slack call never loads the code.
		const { slack } = await import('./service.js');
		return { slack };
	},
};
