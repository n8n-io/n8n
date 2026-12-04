import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
	CallToolRequestSchema,
	type CallToolResult,
	ListToolsRequestSchema,
	type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { isRecord } from '@n8n/utils/is-record';
import type { Request, Response } from 'express';

import type { RegistryService } from '../registry/registry.service';
import type { ConnectLinkService } from '../services/connect-link.service';
import type { ToolService } from '../services/tool.service';

const INSTRUCTIONS = `n8n Connectors gives you tools for the services in its catalog, for example GitHub.
1. Call search_tools to find a tool. By default it searches every service, also services that the user has not connected yet.
2. If the tool's service is not connected, call connect and give the link to the user. Wait until the user says they are done.
   Some services show their tools only after they are connected. search_tools lists them under "services".
   If the user turned the service off, tell them. Call connect only if the user asks for a new connection.
3. Call call_tool with the tool name and arguments that match its input schema.
Never ask the user for passwords, API keys or tokens in the chat. The connect page is the only place for them.`;

const META_TOOLS: Tool[] = [
	{
		name: 'search_tools',
		title: 'Search tools',
		description:
			'Search the tools of the services in n8n Connectors. Start here, because every service tool runs through call_tool. ' +
			'scope "all" (the default) searches every service in the catalog, also services that the user has not connected. ' +
			'scope "connected" searches only tools that can run now. ' +
			'Each result has the tool name, its input schema and whether its service is connected. ' +
			'"turnedOff": true means that the user turned the service off. Do not use its tools. ' +
			'"services" lists matching services whose tools are known only after the user connects them.',
		inputSchema: {
			type: 'object',
			required: ['query'],
			properties: {
				query: {
					type: 'string',
					description: 'Words that describe the task or the service, for example "github issues"',
				},
				scope: { type: 'string', enum: ['all', 'connected'], default: 'all' },
				integration: {
					type: 'string',
					description: 'Search only this service, by its slug, for example "github"',
				},
				limit: { type: 'integer', default: 10, description: 'Maximum number of results, up to 25' },
			},
		},
		annotations: { title: 'Search tools', readOnlyHint: true },
	},
	{
		name: 'connect',
		title: 'Connect a service',
		description:
			'Get a link where the user connects a service, for example GitHub, in the browser. ' +
			'Use it when a service is not connected. Give the link to the user and wait until they confirm. ' +
			'Never ask the user to paste passwords, API keys or tokens in the chat.',
		inputSchema: {
			type: 'object',
			required: ['integration'],
			properties: {
				integration: {
					type: 'string',
					description: 'The slug of the service, as search_tools returns it, for example "github"',
				},
			},
		},
		annotations: { title: 'Connect a service', readOnlyHint: true },
	},
	{
		name: 'call_tool',
		title: 'Call a tool',
		description:
			'Run a tool that search_tools found. Pass the tool name and arguments that match its input schema. ' +
			'If the service is not connected, the result contains a link for the user.',
		inputSchema: {
			type: 'object',
			required: ['name'],
			properties: {
				name: { type: 'string', description: 'The tool name, for example "github__list_issues"' },
				arguments: { type: 'object', description: 'The arguments of the tool' },
			},
		},
		annotations: { title: 'Call a tool', readOnlyHint: false, openWorldHint: true },
	},
	{
		name: 'list_connections',
		title: 'List connected services',
		description:
			'List the services that the user has connected, with the number of enabled tools. ' +
			'A service with "active": false is turned off, and its tools do not run.',
		inputSchema: { type: 'object', properties: {} },
		annotations: { title: 'List connected services', readOnlyHint: true },
	},
];

function json(value: unknown, isError = false): CallToolResult {
	return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], isError };
}

function stringArg(args: Record<string, unknown>, name: string): string | undefined {
	const value = args[name];
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export interface McpHandlerDeps {
	tools: ToolService;
	connectLinks: ConnectLinkService;
	registry: RegistryService;
}

/**
 * Serves the personal endpoint `/mcp` in stateless Streamable HTTP mode. The
 * bearer middleware has already resolved the user and the agent name.
 */
export function createMcpHandler({ tools, connectLinks, registry }: McpHandlerDeps) {
	async function runMetaTool(
		userId: string,
		agentName: string,
		name: string,
		args: Record<string, unknown>,
	): Promise<CallToolResult> {
		switch (name) {
			case 'search_tools': {
				const scope = args.scope === 'connected' ? 'connected' : 'all';
				const limit =
					typeof args.limit === 'number' && args.limit > 0 ? Math.floor(args.limit) : 10;
				const { results, services } = await tools.search(userId, {
					query: stringArg(args, 'query') ?? '',
					scope,
					integration: stringArg(args, 'integration'),
					limit,
				});
				const extra = services.length > 0 ? { services } : {};
				if (results.length === 0 && services.length === 0) {
					return json({
						results: [],
						hint:
							scope === 'connected'
								? 'No connected tool matches. Try scope "all" to search services that are not connected.'
								: 'No tool matches. Try other words.',
					});
				}
				return json({ results, ...extra });
			}
			case 'connect': {
				const slug = stringArg(args, 'integration');
				const integration = slug ? registry.getIntegration(slug) : undefined;
				if (!slug || !integration) {
					return json(
						{ error: `Unknown service "${slug ?? ''}". Use search_tools to find service slugs.` },
						true,
					);
				}
				const connected = tools
					.listConnected(userId)
					.find((c) => c.integration === integration.manifest.slug);
				if (connected?.active) return json({ connected: true, connection: connected.connection });
				// A service that the user turned off still gets a link. The user decides on the connect page.
				const link = connectLinks.create(userId, integration.manifest.slug);
				return json({
					connected: false,
					url: link.url,
					expiresAt: link.expiresAt,
					instruction: `Ask the user to open the link and connect ${integration.manifest.title}. The link works once and expires in 15 minutes.`,
				});
			}
			case 'call_tool': {
				const toolName = stringArg(args, 'name');
				if (!toolName) return json({ error: 'Pass the tool name in "name".' }, true);
				const toolArgs = isRecord(args.arguments) ? args.arguments : {};
				return await tools.call(userId, agentName, toolName, toolArgs);
			}
			case 'list_connections':
				return json({ connections: tools.listConnected(userId) });
			default:
				return json({ error: `Unknown tool "${name}".` }, true);
		}
	}

	return async (req: Request, res: Response) => {
		const extra = req.auth?.extra;
		const userId = typeof extra?.userId === 'string' ? extra.userId : undefined;
		const agentName = typeof extra?.agentName === 'string' ? extra.agentName : 'Unknown agent';
		if (!userId) {
			res
				.status(401)
				.json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null });
			return;
		}
		if (req.method !== 'POST') {
			// Stateless mode has no server-initiated stream and no session to delete.
			res.setHeader('Allow', 'POST');
			res
				.status(405)
				.json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
			return;
		}

		// The tools are fixed, but the low-level server keeps the JSON schemas as they are.
		const mcp = new McpServer(
			{ name: 'n8n-connectors', title: 'n8n Connectors', version: '0.2.0' },
			{ capabilities: { tools: {} }, instructions: INSTRUCTIONS },
		);
		mcp.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: META_TOOLS }));
		mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
			const args = isRecord(request.params.arguments) ? request.params.arguments : {};
			return await runMetaTool(userId, agentName, request.params.name, args);
		});

		const transport = new StreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});
		res.on('close', () => {
			void transport.close();
			void mcp.close();
		});
		await mcp.connect(transport);
		await transport.handleRequest(req, res, req.body);
	};
}
