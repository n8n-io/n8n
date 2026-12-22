import type { ProviderDefinition } from '../../core/provider';

/**
 * Gmail as the n8n Gmail node calls it, and the OAuth2 refresh of its credential. Each tenant has
 * one mailbox, `person@gmail.test`, with no messages.
 */
export const gmailProvider: ProviderDefinition = {
	id: 'gmail',
	title: 'Gmail',
	version: 1,
	services: [
		{
			slug: 'gmail',
			hosts: [
				'gmail.googleapis.com',
				'www.googleapis.com',
				'oauth2.googleapis.com',
				'accounts.google.com',
			],
			auth: { header: 'authorization', prefix: 'Bearer ' },
		},
	],
	storeNamespaces: ['gmail'],
	n8n: {
		nodeTypes: { 'n8n-nodes-base.gmail': 'gmail', 'n8n-nodes-base.gmailTool': 'gmail' },
		credentialTypes: { gmailOAuth2: { service: 'gmail' } },
	},
	async load() {
		// Loaded on the first use, so a Gym that serves no Gmail call never loads the code.
		const { gmail } = await import('./service.js');
		return { gmail };
	},
};
