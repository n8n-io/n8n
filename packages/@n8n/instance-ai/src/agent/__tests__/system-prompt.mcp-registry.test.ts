import { getSystemPrompt } from '../system-prompt';

describe('getSystemPrompt — MCP registry search', () => {
	it('requires registry search for direct service access, not for builds', () => {
		const prompt = getSystemPrompt({ mcpRegistryEnabled: true });

		expect(prompt).toContain(
			'If no connected MCP server covers the service, call `mcp-servers` with `action: "search"` next.',
		);
		expect(prompt).toContain('read or act on service data yourself in this conversation');
		expect(prompt).toContain(
			'Do not search or connect just because a workflow or Agent you build will use the service.',
		);
		expect(prompt).toContain('so do not ask permission for it');
	});

	it.each([undefined, false])('leaves the rule out when the tool is not wired: %s', (enabled) => {
		const prompt = getSystemPrompt({ mcpRegistryEnabled: enabled });

		expect(prompt).not.toContain('`mcp-servers`');
		expect(prompt).toContain('n8n has two MCP servers');
	});
});
