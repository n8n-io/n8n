import { getSystemPrompt } from '../system-prompt';

describe('getSystemPrompt — MCP registry search', () => {
	it('tells the agent to search the registry before it offers another way to reach a service', () => {
		const prompt = getSystemPrompt({ mcpRegistryEnabled: true });

		expect(prompt).toContain(
			'When a request needs a service and no connected MCP server covers it, call `mcp-servers` with `action: "search"` next.',
		);
		expect(prompt).toContain('so do not ask permission for it');
	});

	it.each([undefined, false])('leaves the rule out when the tool is not wired: %s', (enabled) => {
		const prompt = getSystemPrompt({ mcpRegistryEnabled: enabled });

		expect(prompt).not.toContain('`mcp-servers`');
		expect(prompt).toContain('n8n has two MCP servers');
	});
});
