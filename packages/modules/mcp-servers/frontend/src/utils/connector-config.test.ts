import type {
	AgentJsonMcpServerConfig,
	McpRegistryServerResponse,
	McpServerConnectorConnection,
	McpServerToolResponse,
} from '@n8n/api-types';
import type { SlotNodeToolSettingsProps } from '@n8n/frontend-module-sdk';

import {
	connectionToNode,
	connectorName,
	exposedToolGroups,
	isConnectionComplete,
	NEW_CONNECTOR_PERMISSIONS,
	nodeToConnection,
	popularConnectorServers,
	titleFromUrl,
	toConnector,
} from './connector-config';

type INode = SlotNodeToolSettingsProps['initialNode'];

describe('connectorName', () => {
	it.each([
		['Notion', [], 'notion'],
		['Notion', ['notion'], 'notion_2'],
		['Notion', ['notion', 'notion_2'], 'notion_3'],
		['Google Drive', [], 'google_drive'],
		['List skills', [], 'list_skills_2'],
	])('names %j with %j taken as %j', (title, taken, name) => {
		expect(connectorName(title, new Set(taken))).toBe(name);
	});

	it('keeps a long name within the connector name length, also with a suffix', () => {
		const title = 'A very long name for an MCP server of a company';
		const first = connectorName(title, new Set());

		expect(first.length).toBeLessThanOrEqual(32);
		expect(connectorName(title, new Set([first])).length).toBeLessThanOrEqual(32);
	});
});

describe('toConnector', () => {
	it('keeps the connection and the permissions, and drops the fields of an agent', () => {
		const server: AgentJsonMcpServerConfig = {
			name: 'Linear',
			description: 'Issues',
			url: 'https://mcp.linear.app/mcp',
			transport: 'streamableHttp',
			authentication: 'linearMcpOAuth2Api',
			credential: 'cred-1',
			metadata: { nodeTypeName: '@n8n/mcp-registry.linear' },
			connectionTimeoutMs: 60_000,
		};

		expect(toConnector('linear', server)).toEqual({
			name: 'linear',
			url: 'https://mcp.linear.app/mcp',
			transport: 'streamableHttp',
			authentication: 'linearMcpOAuth2Api',
			credential: 'cred-1',
			metadata: { nodeTypeName: '@n8n/mcp-registry.linear', title: 'Linear' },
			toolPermissions: NEW_CONNECTOR_PERMISSIONS,
		});
	});
});

describe('titleFromUrl', () => {
	it.each([
		['https://mcp.linear.app/mcp', 'Linear'],
		['https://mcp.notion.com/mcp', 'Notion'],
		['https://www.example.com/sse', 'Example'],
		['https://api.githubcopilot.com/mcp/', 'Githubcopilot'],
		['http://localhost:7801/mcp', 'Localhost'],
		['http://127.0.0.1:7801/mcp', ''],
		['http://[::1]:7801/mcp', ''],
		['not a url', ''],
		['', ''],
	])('titles %j as %j', (url, title) => {
		expect(titleFromUrl(url)).toBe(title);
	});
});

describe('connectionToNode and nodeToConnection', () => {
	it.each<McpServerConnectorConnection>([
		{ url: 'https://mcp.linear.app/mcp', transport: 'streamableHttp', authentication: 'none' },
		{ url: 'https://example.com/sse', transport: 'sse', authentication: 'none' },
		{
			url: 'https://example.com/mcp',
			transport: 'streamableHttp',
			authentication: 'bearerAuth',
			credential: 'cred-1',
		},
		{
			url: 'https://example.com/mcp',
			transport: 'streamableHttp',
			authentication: 'mcpOAuth2Api',
			credential: 'cred-2',
		},
	])('keeps the connection %j through the form', (connection) => {
		expect(nodeToConnection(connectionToNode(connection, 'Example', 1.4))).toEqual(connection);
	});

	it('takes the credential of the selected authentication only', () => {
		// The form keeps the credential of an authentication that the user selected before.
		const node: INode = {
			...connectionToNode(
				{ url: ' https://example.com/mcp ', transport: 'streamableHttp', authentication: 'none' },
				'Example',
				1.4,
			),
			credentials: {
				httpBearerAuth: { id: 'bearer-1', name: 'Bearer' },
				httpHeaderAuth: { id: 'header-1', name: 'Header' },
			},
		};
		node.parameters.authentication = 'headerAuth';

		expect(nodeToConnection(node)).toEqual({
			url: 'https://example.com/mcp',
			transport: 'streamableHttp',
			authentication: 'headerAuth',
			credential: 'header-1',
		});
	});
});

describe('isConnectionComplete', () => {
	const base: McpServerConnectorConnection = {
		url: 'https://example.com/mcp',
		transport: 'streamableHttp',
		authentication: 'none',
	};

	it.each<[string, McpServerConnectorConnection, boolean]>([
		['a URL without sign-in', base, true],
		['no URL', { ...base, url: '' }, false],
		['a URL from an expression', { ...base, url: '={{ $json.url }}' }, false],
		['a sign-in without a credential', { ...base, authentication: 'bearerAuth' }, false],
		[
			'a sign-in with a credential',
			{ ...base, authentication: 'oAuth2Api', credential: 'cred-1' },
			true,
		],
	])('is %s complete: %j', (_name, connection, complete) => {
		expect(isConnectionComplete(connection)).toBe(complete);
	});
});

describe('exposedToolGroups counts', () => {
	const exposedToolCount = (tools: McpServerToolResponse[]) =>
		exposedToolGroups(tools).flatMap((group) => group.names).length;

	const connectorTool = (overrides: Partial<McpServerToolResponse>) =>
		({
			kind: 'connector',
			connector: {
				name: 'notion',
				url: 'https://mcp.notion.com/mcp',
				transport: 'streamableHttp',
				authentication: 'none',
				toolPermissions: {
					categories: { read: 'always_allow', write: 'blocked' },
					tools: { 'notion-create-pages': 'always_allow', 'notion-fetch': 'blocked' },
				},
			},
			connectorTools: [
				{ name: 'notion-search', description: '', category: 'read' },
				{ name: 'notion-fetch', description: '', category: 'read' },
				{ name: 'notion-create-pages', description: '', category: 'write' },
				{ name: 'notion-delete-pages', description: '', category: 'write' },
			],
			...overrides,
		}) as McpServerToolResponse;

	it('counts each tool and each allowed connector tool, and no skill', () => {
		const tools = [
			{ kind: 'workflow' },
			{ kind: 'node' },
			{ kind: 'skill' },
			connectorTool({}),
		] as McpServerToolResponse[];

		// notion-search by its category, notion-create-pages by its own permission.
		expect(exposedToolCount(tools)).toBe(4);
	});

	it('counts no tool of a connector without a saved tool list', () => {
		expect(exposedToolCount([connectorTool({ connectorTools: undefined })])).toBe(0);
	});
});

describe('popularConnectorServers', () => {
	const server = (slug: string) => ({ slug }) as McpRegistryServerResponse;

	it('offers the popular apps that the registry has, in their order, five at most', () => {
		const servers = ['stripe', 'airtable', 'click-up', 'linear', 'atlassian', 'notion', 'git-hub'];

		expect(popularConnectorServers(servers.map(server)).map(({ slug }) => slug)).toEqual([
			'notion',
			'linear',
			'git-hub',
			'atlassian',
			'airtable',
		]);
	});

	it('offers none when the registry has no popular app', () => {
		expect(popularConnectorServers([server('stripe')])).toEqual([]);
	});
});

describe('exposedToolGroups', () => {
	const connector = (name: string, tools: string[], blocked: string[] = []) =>
		({
			kind: 'connector',
			toolName: name,
			connector: {
				name,
				url: 'https://example.com/mcp',
				transport: 'streamableHttp',
				authentication: 'none',
				toolPermissions: {
					categories: { read: 'always_allow', write: 'always_allow' },
					tools: Object.fromEntries(blocked.map((tool) => [tool, 'blocked'])),
				},
			},
			connectorTools: tools.map((tool) => ({ name: tool, description: '', category: 'read' })),
		}) as McpServerToolResponse;

	it('names the tools as tools/list does: prefix, kept once, and a suffix for a taken name', () => {
		const tools = [
			{ kind: 'workflow', toolName: 'linear_list_issues' },
			{ kind: 'skill', toolName: 'style_guide' },
			connector('linear', ['list_issues', 'create_issue'], ['create_issue']),
			connector('notion', ['notion-search', 'notion-fetch']),
		] as McpServerToolResponse[];

		expect(exposedToolGroups(tools)).toEqual([
			{ names: ['linear_list_issues'] },
			{ connector: 'linear', names: ['linear_list_issues_2'] },
			{ connector: 'notion', names: ['notion_search', 'notion_fetch'] },
		]);
	});

	it('leaves out a connector whose tools are all blocked', () => {
		expect(exposedToolGroups([connector('linear', ['list_issues'], ['list_issues'])])).toEqual([]);
	});
});
