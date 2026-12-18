import type { GymManifest, ProviderManifest } from '@n8n/ai-gym-ts';
import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { TsAiGym } from '../gym/ts-ai-gym';

const BEARER = { header: 'authorization', prefix: 'Bearer ' };

/** Two providers. Each declares one credential type for its service. */
const providers: ProviderManifest[] = [
	{
		id: 'chat',
		title: 'Chat',
		version: 1,
		services: [{ slug: 'chat', hosts: ['chat.example.com'], auth: BEARER }],
		storeNamespaces: ['chat'],
		n8n: {
			nodeTypes: {},
			credentialTypes: { chatApi: { service: 'chat', signingSecretField: 'signatureSecret' } },
		},
	},
	{
		id: 'tickets',
		title: 'Tickets',
		version: 1,
		services: [
			{
				slug: 'tickets',
				hosts: ['*.tickets.example.com'],
				auth: { type: 'basic', username: 'gym@example.com' },
			},
		],
		storeNamespaces: ['tickets'],
		n8n: {
			nodeTypes: {},
			credentialTypes: {
				ticketsApi: {
					service: 'tickets',
					urlFields: { domain: 'https://gym.tickets.example.com' },
				},
			},
		},
	},
];

vi.mock('@n8n/ai-gym-ts', () => ({
	createAiGym: async () => ({
		manifest: async (): Promise<GymManifest> => ({ vendors: [], providers }),
		close: () => {},
	}),
}));

describe('TsAiGym', () => {
	describe('credentialFields', () => {
		const gym = new TsAiGym(mock<Logger>({ scoped: () => mock<Logger>() }));

		it('gives the fields of a credential type of any provider without a scope', async () => {
			await expect(gym.credentialFields('chatApi')).resolves.toEqual({
				vendor: 'chat',
				signingSecretField: 'signatureSecret',
			});
			await expect(gym.credentialFields('ticketsApi')).resolves.toEqual({
				vendor: 'tickets',
				urlFields: { domain: 'https://gym.tickets.example.com' },
			});
		});

		it('gives the fields only when the provider of the credential type is in scope', async () => {
			await expect(gym.credentialFields('ticketsApi', ['tickets'])).resolves.toEqual({
				vendor: 'tickets',
				urlFields: { domain: 'https://gym.tickets.example.com' },
			});
			await expect(gym.credentialFields('ticketsApi', ['chat'])).resolves.toBeUndefined();
			await expect(gym.credentialFields('chatApi', ['chat', 'tickets'])).resolves.toMatchObject({
				vendor: 'chat',
			});
		});

		it('gives no fields for an empty scope or for a credential type that no provider serves', async () => {
			await expect(gym.credentialFields('chatApi', [])).resolves.toBeUndefined();
			await expect(gym.credentialFields('otherApi')).resolves.toBeUndefined();
		});

		it('ignores an unknown provider ID in the scope, as the routing of a request does', async () => {
			// No ID is known: every built-in provider is in scope.
			await expect(gym.credentialFields('chatApi', ['chta'])).resolves.toEqual({
				vendor: 'chat',
				signingSecretField: 'signatureSecret',
			});
			await expect(gym.credentialFields('ticketsApi', ['chta'])).resolves.toEqual({
				vendor: 'tickets',
				urlFields: { domain: 'https://gym.tickets.example.com' },
			});
			// One ID is known: only its provider is in scope.
			await expect(gym.credentialFields('chatApi', ['chat', 'tikets'])).resolves.toMatchObject({
				vendor: 'chat',
			});
			await expect(gym.credentialFields('ticketsApi', ['chat', 'tikets'])).resolves.toBeUndefined();
		});
	});
});
