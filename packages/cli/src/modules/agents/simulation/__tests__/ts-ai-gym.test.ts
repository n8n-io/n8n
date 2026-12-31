import type { GymManifest, ProviderManifest } from '@n8n/ai-gym-ts';
import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { TsAiGym } from '../gym/ts-ai-gym';

const BEARER = { header: 'authorization', prefix: 'Bearer ' };

/** Two providers. Each declares one credential type for its service. */
const credentialProviders: ProviderManifest[] = [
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

/** A provider of one service that declares MCP servers. */
const mcpProvider = (id: string, mcpServers: Record<string, string>): ProviderManifest => ({
	id,
	title: id,
	version: 1,
	services: [{ slug: id, hosts: ['mcp.example.com'], auth: { header: 'x', prefix: '' } }],
	storeNamespaces: [id],
	n8n: { nodeTypes: {}, credentialTypes: {}, mcpServers },
});

/** The providers that the mocked Gym declares. Each test sets them before its Gym loads. */
const manifest = vi.hoisted(() => ({ providers: [] as ProviderManifest[] }));

vi.mock('@n8n/ai-gym-ts', () => ({
	createAiGym: async () => ({
		manifest: async (): Promise<GymManifest> => ({ vendors: [], providers: manifest.providers }),
		close: () => {},
	}),
}));

function newGym() {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	return new TsAiGym(logger);
}

describe('TsAiGym', () => {
	describe('credentialFields', () => {
		const gym = new TsAiGym(mock<Logger>({ scoped: () => mock<Logger>() }));

		beforeEach(() => {
			manifest.providers = credentialProviders;
		});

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

	describe('mcpServerForHost', () => {
		it('finds the MCP server that a provider declares on a host, with or without a port', async () => {
			manifest.providers = [mcpProvider('one', { 'https://mcp.example.com/mcp': 'one' })];
			const ai = newGym();

			const server = { vendor: 'one', url: 'https://mcp.example.com/mcp' };
			await expect(ai.mcpServerForHost('mcp.example.com')).resolves.toEqual(server);
			await expect(ai.mcpServerForHost('MCP.example.com:443')).resolves.toEqual(server);
			await expect(ai.mcpServerForHost('other.example.com')).resolves.toBeUndefined();
		});

		it('finds no server when two providers declare one on the same host, unless the scope picks one', async () => {
			manifest.providers = [
				mcpProvider('one', { 'https://mcp.example.com/one': 'one' }),
				mcpProvider('two', { 'https://mcp.example.com/two': 'two' }),
			];
			const ai = newGym();

			await expect(ai.mcpServerForHost('mcp.example.com')).resolves.toBeUndefined();
			await expect(ai.mcpServerForHost('mcp.example.com', ['two'])).resolves.toEqual({
				vendor: 'two',
				url: 'https://mcp.example.com/two',
			});
		});

		it('ignores an unknown provider ID in the scope, as the routing of a request does', async () => {
			manifest.providers = [mcpProvider('one', { 'https://mcp.example.com/mcp': 'one' })];
			const ai = newGym();

			const server = { vendor: 'one', url: 'https://mcp.example.com/mcp' };
			// One ID is known: only its provider is in scope.
			await expect(ai.mcpServerForHost('mcp.example.com', ['one', 'onee'])).resolves.toEqual(
				server,
			);
			// No ID is known: every built-in provider is in scope.
			await expect(ai.mcpServerForHost('mcp.example.com', ['onee'])).resolves.toEqual(server);
		});
	});
});
