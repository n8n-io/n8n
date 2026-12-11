import { shortenMcpToolNames } from '../shorten-mcp-tool-names';

describe('shortenMcpToolNames', () => {
	const tool = (name: string, sourceNodeName = 'Server') => ({
		name,
		metadata: { isMcpTool: true, sourceNodeName },
	});

	it('shortens overlong names without changing existing model tool names', () => {
		const prefix = 'example.lookup_'.padEnd(127, 'x');
		const first = tool(`${prefix}a`);
		const second = tool(`${prefix}b`);
		const otherServer = tool(`${prefix}a`, 'Other server');

		shortenMcpToolNames([first, second, otherServer]);

		expect(first.name).toMatch(/^[a-zA-Z0-9_-]{64}$/);
		expect(new Set([first.name, second.name, otherServer.name]).size).toBe(3);
		const replay = tool(`${prefix}a`);
		shortenMcpToolNames([replay]);
		expect(replay.name).toBe(first.name);

		const collidingTool = tool(first.name);
		const longTool = tool(`${prefix}a`);
		shortenMcpToolNames([longTool, collidingTool]);
		expect(collidingTool.name).toBe(first.name);
		expect(longTool.name).not.toBe(collidingTool.name);
		expect(longTool.metadata).toMatchObject({ mcpOriginalToolName: `${prefix}a` });
	});
});
