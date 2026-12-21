import { AiGatewayMcpServersResponse } from '../ai-gateway-mcp-servers-response.dto';

const server = {
	slug: 'read-web-page',
	name: 'com.n8n/gateway-action-read-web-page',
	title: 'Read web page',
	description: 'Read one web page as clean markdown',
	tagline: 'Read a web page',
	version: '1.0.0',
	updatedAt: '2026-11-30T10:00:00.000Z',
	icons: [],
	tools: [{ name: 'read_web_page' }],
};

describe('AiGatewayMcpServersResponse', () => {
	it('keeps the kind of an action', () => {
		const result = AiGatewayMcpServersResponse.safeParse({
			servers: [{ ...server, kind: 'action' }],
		});

		expect(result.data?.servers[0].kind).toBe('action');
	});

	it('parses a server without a kind', () => {
		const result = AiGatewayMcpServersResponse.safeParse({ servers: [server] });

		expect(result.success).toBe(true);
		expect(result.data?.servers[0].kind).toBeUndefined();
	});

	// A newer AI Gateway may add kinds. They must not fail the whole list.
	it('keeps a kind that this version does not know', () => {
		const result = AiGatewayMcpServersResponse.safeParse({
			servers: [{ ...server, kind: 'bundle' }],
		});

		expect(result.data?.servers[0].kind).toBe('bundle');
	});
});
