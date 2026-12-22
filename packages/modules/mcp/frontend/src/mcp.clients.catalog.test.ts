import { getMcpClientCatalog } from './mcp.clients.catalog';

const SERVER_URL = 'https://acme.app.n8n.cloud/mcp-server/http';

describe('getMcpClientCatalog', () => {
	const catalog = getMcpClientCatalog(SERVER_URL);
	const clients = catalog.flatMap((group) => group.clients);

	it('should group the clients by category in picker order', () => {
		expect(catalog.map((group) => group.id)).toEqual(['n8n', 'cli', 'web', 'ide']);
		expect(catalog.map((group) => group.clients.map((client) => client.id))).toEqual([
			['n8n-werk', 'nod'],
			['claude-code', 'codex', 'gemini-cli'],
			['claude-ai', 'chatgpt', 'mistral-vibe'],
			['antigravity', 'cursor', 'devin', 'vscode'],
		]);
	});

	it('should give n8n Werk and Nod one-click deep links and icons', () => {
		const werk = clients.find((client) => client.id === 'n8n-werk')!;
		const nod = clients.find((client) => client.id === 'nod')!;

		expect(werk.icon).not.toBeNull();
		expect(werk.deepLink).toBe(
			'werk://mcp/install?name=n8n&url=https%3A%2F%2Facme.app.n8n.cloud%2Fmcp-server%2Fhttp',
		);
		expect(JSON.parse(werk.configSnippet!)).toEqual({
			mcpServers: { n8n: { url: SERVER_URL } },
		});

		expect(nod.icon).not.toBeNull();
		expect(nod.deepLink).toBe(
			'nod://mcp/install?name=n8n&url=https%3A%2F%2Facme.app.n8n.cloud%2Fmcp-server%2Fhttp',
		);
		expect(nod.configSnippet).toBeUndefined();
	});

	it('should give Antigravity an HTTP server entry and keep Gemini CLI available', () => {
		const antigravity = clients.find((client) => client.id === 'antigravity');
		expect(JSON.parse(antigravity!.configSnippet!)).toEqual({
			mcpServers: { n8n: { serverUrl: SERVER_URL } },
		});
		expect(clients.find((client) => client.id === 'gemini-cli')?.installCommand).toContain(
			'gemini mcp add',
		);
	});

	it('should give Devin a streamable HTTP server entry', () => {
		const devin = clients.find((client) => client.id === 'devin');
		expect(JSON.parse(devin!.configSnippet!)).toEqual({
			mcpServers: { n8n: { url: SERVER_URL, transport: 'http' } },
		});
	});

	it('should embed the server URL in every install command and config snippet', () => {
		for (const client of clients) {
			if (client.installCommand) expect(client.installCommand).toContain(SERVER_URL);
			if (client.configSnippet) expect(client.configSnippet).toContain(SERVER_URL);
		}
	});

	it('should build the Cursor deep link with a base64 config payload', () => {
		const cursor = clients.find((client) => client.id === 'cursor');
		const config = new URL(cursor!.deepLink!.replace('cursor://', 'https://cursor.test/'))
			.searchParams;
		expect(config.get('name')).toBe('n8n');
		expect(JSON.parse(atob(config.get('config')!))).toEqual({ url: SERVER_URL });
	});

	it('should build the VS Code deep link with a URL-encoded JSON payload', () => {
		const vscode = clients.find((client) => client.id === 'vscode');
		const encoded = vscode!.deepLink!.replace('vscode:mcp/install?', '');
		expect(JSON.parse(decodeURIComponent(encoded))).toEqual({
			name: 'n8n',
			type: 'http',
			url: SERVER_URL,
		});
	});

	it('should prefill the server URL in the Mistral Vibe connector template link', () => {
		const vibe = clients.find((client) => client.id === 'mistral-vibe');
		const params = new URL(vibe!.addUrl!).searchParams;
		expect(params.get('template')).toBe('n8n');
		expect(params.get('server_url')).toBe(SERVER_URL);
	});

	it('should give web connector URLs as https and every CLI an install command', () => {
		const web = catalog.find((group) => group.id === 'web')!;
		// A one-click connector URL is optional per web client, but when present it must be https.
		for (const client of web.clients) {
			if (client.addUrl) expect(client.addUrl).toMatch(/^https:\/\//);
		}

		const cli = catalog.find((group) => group.id === 'cli')!;
		for (const client of cli.clients) {
			expect(client.installCommand).toBeTruthy();
			expect(client.configSnippet).toBeTruthy();
		}
	});
});
