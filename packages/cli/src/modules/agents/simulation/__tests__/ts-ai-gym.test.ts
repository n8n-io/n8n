import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';

import { TsAiGym } from '../gym/ts-ai-gym';

/** A provider of one service that declares MCP servers. */
const provider = (id: string, mcpServers: Record<string, string>) => ({
	id,
	title: id,
	version: 1,
	services: [{ slug: id, hosts: ['mcp.example.com'], auth: { header: 'x', prefix: '' } }],
	storeNamespaces: [id],
	n8n: { nodeTypes: {}, credentialTypes: {}, mcpServers },
});

const providers = vi.hoisted(() => ({ list: [] as unknown[] }));

vi.mock('@n8n/ai-gym-ts', () => ({
	createAiGym: async () => ({
		manifest: async () => ({ vendors: [], providers: providers.list }),
		close: () => {},
	}),
}));

function gym() {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	return new TsAiGym(logger);
}

describe('TsAiGym.mcpServerForHost', () => {
	it('finds the MCP server that a provider declares on a host, with or without a port', async () => {
		providers.list = [provider('one', { 'https://mcp.example.com/mcp': 'one' })];
		const ai = gym();

		const server = { vendor: 'one', url: 'https://mcp.example.com/mcp' };
		await expect(ai.mcpServerForHost('mcp.example.com')).resolves.toEqual(server);
		await expect(ai.mcpServerForHost('MCP.example.com:443')).resolves.toEqual(server);
		await expect(ai.mcpServerForHost('other.example.com')).resolves.toBeUndefined();
	});

	it('finds no server when two providers declare one on the same host, unless the scope picks one', async () => {
		providers.list = [
			provider('one', { 'https://mcp.example.com/one': 'one' }),
			provider('two', { 'https://mcp.example.com/two': 'two' }),
		];
		const ai = gym();

		await expect(ai.mcpServerForHost('mcp.example.com')).resolves.toBeUndefined();
		await expect(ai.mcpServerForHost('mcp.example.com', ['two'])).resolves.toEqual({
			vendor: 'two',
			url: 'https://mcp.example.com/two',
		});
	});
});
