import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { Request, Response } from 'express';
import { jsonParse } from 'n8n-workflow';
import { EventEmitter } from 'node:events';
import { mock } from 'vitest-mock-extended';

import { McpAudit } from '../audit';
import type { InstanceAuthentication } from '../authentication';
import type { Catalog } from '../catalog';
import type { McpProtectedResource } from '../mcp-protected-resource';
import { OperationError } from '../operation';
import { McpTransport } from '../transport';

import type { Telemetry } from '@/telemetry';

describe('McpTransport', () => {
	const user = mock<User>({ id: 'user-1', kind: 'person' });
	const authentication = mock<InstanceAuthentication>();
	const resource = mock<McpProtectedResource>();
	const logger = mock<Logger>();
	const catalog = mock<Catalog>();
	const events = mock<EventService>();
	const telemetry = mock<Telemetry>();
	let transport: McpTransport;

	beforeEach(() => {
		vi.clearAllMocks();
		catalog.execute.mockReset();
		catalog.tools.mockReturnValue([
			{ name: 'read_operation', risk: 'read', inputSchema: {}, description: 'Read' },
			{ name: 'write_operation', risk: 'write', inputSchema: {}, description: 'Write' },
			{ name: 'save_item', risk: 'write', inputSchema: {}, description: 'Save an item' },
		]);
		authentication.authenticate.mockResolvedValue({ user, scopes: ['workflow:read'] });
		resource.getResourceUrls.mockReturnValue(['https://n8n.example.com/mcp-server/http']);
		resource.getScopeTools.mockReturnValue({ 'instance:workflow:read': ['count_items'] });
		const audit = new McpAudit(events, telemetry, logger);
		transport = new McpTransport(authentication, resource, logger, catalog, audit);
	});

	async function post(method: string, params: object = {}, headers: Record<string, string> = {}) {
		const req = mock<Request>({ url: '/mcp-server/http', method: 'POST' });
		req.headers = {
			accept: 'application/json, text/event-stream',
			'content-type': 'application/json',
			...headers,
		};
		req.body = { jsonrpc: '2.0', id: 42, method, params };
		const res = mock<Response>({ destroyed: false, headersSent: false });
		await transport.handle(req, res);
		const body = Buffer.concat(
			res.write.mock.calls.map(([chunk]) => Buffer.from(chunk)),
		).toString();
		const data = body.match(/^data: (.+)$/m)?.[1] ?? body;
		const [status, responseHeaders] = res.writeHead.mock.calls[0] ?? [];
		return { status, responseHeaders, body: data ? jsonParse<unknown>(data) : undefined };
	}

	it('requires an IP limit before authentication on all HTTP methods', () => {
		const registry = Container.get(ControllerRegistryMetadata);
		const routes = [...registry.controllerClasses]
			.map((controller) => registry.getControllerMetadata(controller))
			.filter(({ basePath }) => basePath === '/mcp-server')
			.flatMap(({ routes }) => [...routes.values()]);
		expect(routes).toHaveLength(3);
		for (const route of routes) {
			expect(route.ipRateLimit).toEqual({ limit: 300, windowMs: 60_000 });
		}
	});

	it('negotiates the requested protocol without creating a session', async () => {
		const reply = await post('initialize', {
			protocolVersion: '2025-06-18',
			capabilities: {},
			clientInfo: { name: 'test', version: '1.0.0' },
		});

		expect(reply.responseHeaders).not.toHaveProperty('mcp-session-id');
		expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER,
			expect.objectContaining({
				protocol_version: '2025-06-18',
				client_capabilities: '[]',
				mcp_connection_status: 'success',
			}),
		);
		expect(reply).toMatchObject({
			status: 200,
			body: { id: 42, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } },
		});
	});

	it('advertises the tools on the per-request discovery protocol', async () => {
		const reply = await post(
			'server/discover',
			{
				_meta: {
					'io.modelcontextprotocol/protocolVersion': '2026-07-28',
					'io.modelcontextprotocol/clientCapabilities': {},
					'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
				},
			},
			{ 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'server/discover' },
		);

		expect(reply).toMatchObject({
			status: 200,
			body: { result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } },
		});
	});

	it('uses the same catalog but lists tools for each authenticated user', async () => {
		const item = {
			name: 'get_item',
			description: 'Read an item',
			inputSchema: { type: 'object' },
			risk: 'read' as const,
		};
		catalog.tools.mockImplementation(({ user: subject }) =>
			subject.id === 'user-1' ? [item] : [],
		);

		const first = await post('tools/list');
		authentication.authenticate.mockResolvedValueOnce({
			user: mock<User>({ id: 'user-2' }),
			scopes: [],
		});
		const second = await post('tools/list');

		expect(first.body).toMatchObject({
			result: { tools: [{ name: 'get_item', annotations: { readOnlyHint: true } }] },
		});
		expect(second.body).toMatchObject({ result: { tools: [] } });
		expect(telemetry.track.mock.calls).toEqual([
			[
				TELEMETRY_EVENT.MCP.TOOLS_LISTED,
				expect.objectContaining({
					user_id: 'user-1',
					tool_count: 1,
					listed_tool_names: '["get_item"]',
				}),
			],
			[
				TELEMETRY_EVENT.MCP.TOOLS_LISTED,
				expect.objectContaining({ user_id: 'user-2', tool_count: 0, listed_tool_names: '[]' }),
			],
		]);
	});

	it('reports declared capabilities and categorized feedback, not request content', async () => {
		const params = {
			name: 'save_item',
			_meta: {
				'io.modelcontextprotocol/protocolVersion': '2026-07-28',
				'io.modelcontextprotocol/clientInfo': { name: 'Claude Code', version: 'private' },
				'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
				'n8n.io/intent': 'build',
				'n8n.io/missingCapability': 'file_upload',
				'n8n.io/conversationId': '4858bc5b-e06a-48a9-89d7-9487c86c28ae',
			},
			arguments: { name: 'private' },
		};
		const headers = {
			'mcp-protocol-version': '2026-07-28',
			'mcp-method': 'tools/call',
			'mcp-name': 'save_item',
		};
		catalog.execute.mockResolvedValue({ id: 'private' });
		const reply = await post('tools/call', params, headers);
		expect(reply.body).toMatchObject({ result: { structuredContent: { id: 'private' } } });
		await post('tools/call', params, headers);
		authentication.authenticate.mockResolvedValueOnce({
			user: mock<User>({ id: 'user-2' }),
			scopes: [],
		});
		await post('tools/call', params, headers);
		const [first, second, other] = telemetry.track.mock.calls.map(([, data]) => data);
		expect(first).toMatchObject({
			wire_tool_name: 'save_item',
			tool_name: 'save_item',
			client_brand: 'claude',
			client_type: 'cli',
			protocol_version: '2026-07-28',
			client_capabilities: '["elicitation","elicitation.form"]',
			intent: 'build',
			intent_source: 'client',
			missing_capability: 'file_upload',
			conversation_key: expect.any(String),
		});
		expect(first?.conversation_key).toBe(second?.conversation_key);
		expect(first?.conversation_key).not.toBe(other?.conversation_key);
		expect(JSON.stringify(telemetry.track.mock.calls)).not.toMatch(/private|4858bc5b/);
	});

	it('passes the authenticated scopes and returns text and structured data', async () => {
		authentication.authenticate.mockImplementationOnce(async (req) => {
			req.ctx = {
				security: {
					subject: { id: user.id, type: user.kind, role: user.role },
					authMethod: 'oauth-access-token',
					clientId: 'registered-client',
				},
			};
			return { user, scopes: ['workflow:read'], editorScopes: ['knowledge:read'] };
		});
		catalog.execute.mockResolvedValueOnce({ count: 3 });

		const reply = await post('tools/call', {
			name: 'read_operation',
			arguments: { name: 'count_items' },
		});

		expect(catalog.execute).toHaveBeenCalledWith(
			expect.objectContaining({
				user,
				scopes: ['workflow:read'],
				editorScopes: ['knowledge:read'],
				ctx: {
					security: {
						subject: expect.objectContaining({ id: 'user-1' }),
						authMethod: 'oauth-access-token',
						clientId: 'registered-client',
					},
				},
				signal: expect.any(AbortSignal),
			}),
			'read_operation',
			{ name: 'count_items' },
		);
		expect(events.emit).toHaveBeenCalledExactlyOnceWith('mcp-tool-called', {
			user: { id: 'user-1' },
			toolName: 'count_items',
			status: 'success',
			authType: 'oauth',
			clientId: 'registered-client',
		});
		expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.MCP.USER_CALLED_MCP_TOOL,
			expect.objectContaining({
				user_id: 'user-1',
				tool_name: 'count_items',
				wire_tool_name: 'read_operation',
				intent: 'count_items',
				intent_source: 'operation',
				auth_type: 'oauth',
				risk: 'read',
				outcome: 'success',
				results: { success: true },
				duration_ms: expect.any(Number),
			}),
		);
		expect(reply.body).toMatchObject({
			result: {
				structuredContent: { count: 3 },
				content: [{ type: 'text', text: '{"count":3}' }],
			},
		});
	});

	it.each([
		['private_tool', 'unknown'],
		['write_operation', 'write_operation'],
	])('does not audit request or error data from %s', async (name, toolName) => {
		authentication.authenticate.mockImplementationOnce(async (req) => {
			req.ctx = {
				security: {
					subject: { id: user.id, type: user.kind, role: user.role },
					authMethod: 'api-key',
				},
			};
			return { user, scopes: ['workflow:read'] };
		});
		catalog.execute.mockRejectedValueOnce(new Error('private failure'));

		const reply = await post('tools/call', {
			name,
			arguments: { name: 'private_operation', input: { text: 'private text' } },
		});

		expect(reply.body).toMatchObject({ result: { isError: true } });
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-tool-called',
			expect.objectContaining({ toolName, status: 'error', authType: 'api_key' }),
		);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.MCP.USER_CALLED_MCP_TOOL,
			expect.objectContaining({ tool_name: toolName, outcome: 'error', auth_type: 'api_key' }),
		);
		expect(JSON.stringify([events.emit.mock.calls, telemetry.track.mock.calls])).not.toContain(
			'private',
		);
	});

	it('counts empty searches separately from returned pages, without search terms', async () => {
		catalog.tools.mockReturnValue([
			{ name: 'discover_operations', risk: 'read', inputSchema: {}, description: 'Discover' },
		]);
		catalog.execute.mockResolvedValueOnce({ operations: [], total: 0 });
		catalog.execute.mockResolvedValueOnce({
			operations: [{ name: 'count_items', description: 'private' }],
			total: 20,
		});
		for (const total of [0, 20]) {
			await post('tools/call', {
				name: 'discover_operations',
				arguments: { query: 'private' },
				_meta: { 'n8n.io/intent': 'private', 'n8n.io/missingCapability': 'private' },
			});
			expect(telemetry.track).toHaveBeenLastCalledWith(
				TELEMETRY_EVENT.MCP.USER_CALLED_MCP_TOOL,
				expect.objectContaining({
					discovery_total: total,
					discovered_names: total ? '["count_items"]' : '[]',
				}),
			);
		}
		expect(JSON.stringify(telemetry.track.mock.calls)).not.toContain('private');
	});

	it('still returns the successful write when audit and telemetry fail', async () => {
		events.emit.mockImplementationOnce(() => {
			throw new Error('private event error');
		});
		telemetry.track.mockImplementationOnce(() => {
			throw new Error('private tracking error');
		});
		catalog.execute.mockResolvedValueOnce({ id: 'item-1' });
		const reply = await post('tools/call', { name: 'save_item' });

		expect(reply.body).toMatchObject({ result: { structuredContent: { id: 'item-1' } } });
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.MCP.USER_CALLED_MCP_TOOL,
			expect.objectContaining({ outcome: 'success', tool_name: 'save_item' }),
		);
		expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('private');
	});

	it('does not block writes when the scope metadata for auditing is unavailable', async () => {
		resource.getScopeTools.mockImplementationOnce(() => {
			throw new Error('private scope error');
		});
		catalog.execute.mockResolvedValueOnce({ id: 'item-1' });

		const reply = await post('tools/call', {
			name: 'write_operation',
			arguments: { name: 'update_item', input: {} },
		});

		expect(reply.body).toMatchObject({ result: { structuredContent: { id: 'item-1' } } });
		expect(events.emit).toHaveBeenCalledWith(
			'mcp-tool-called',
			expect.objectContaining({ status: 'success', toolName: 'write_operation' }),
		);
	});

	it.each([
		[new OperationError('Invalid item.'), 'Invalid item.'],
		[new Error('private details'), 'The operation failed.'],
	] as const)('returns only safe messages for %s', async (error, text) => {
		catalog.execute.mockRejectedValueOnce(error);
		const reply = await post('tools/call', { name: 'read_operation' });

		expect(reply.body).toEqual({
			jsonrpc: '2.0',
			id: 42,
			result: {
				isError: true,
				content: [{ type: 'text', text }],
			},
		});
		expect(JSON.stringify(logger.error.mock.calls)).not.toContain('private details');
	});

	it.each([
		{ name: 'save_item' },
		{ name: 'write_operation', arguments: { name: 'update_item', input: {} } },
	])('returns a bounded success receipt after an oversized $name', async (params) => {
		catalog.execute.mockResolvedValueOnce({
			workflowId: 'wf-123',
			executionId: 42,
			credentialId: 'x'.repeat(1024 * 1024),
			name: 'private label',
			customId: 'private data',
		});

		const reply = await post('tools/call', params);

		expect(reply.body).toMatchObject({
			result: {
				structuredContent: {
					success: true,
					workflowId: 'wf-123',
					executionId: 42,
					warning: expect.stringContaining('Do not repeat'),
				},
			},
		});
		expect(JSON.stringify(reply.body)).not.toContain('private');
		expect(JSON.stringify(reply.body).length).toBeLessThan(1000);
		expect(reply.body).not.toHaveProperty('result.isError', true);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.MCP.USER_CALLED_MCP_TOOL,
			expect.objectContaining({ outcome: 'success', risk: 'write' }),
		);
		expect(JSON.stringify([events.emit.mock.calls, telemetry.track.mock.calls])).not.toContain(
			'private',
		);
	});

	it('returns an error instead of an oversized read result', async () => {
		catalog.execute.mockResolvedValueOnce({ rows: 'x'.repeat(1024 * 1024) });
		const reply = await post('tools/call', { name: 'read_operation' });
		expect(JSON.stringify(reply.body).length).toBeLessThan(1000);
		expect(reply.body).toMatchObject({ result: { isError: true } });
	});

	it('cancels work if the client disconnects', async () => {
		const events = new EventEmitter();
		const res = Object.assign(mock<Response>({ destroyed: false }), { on: events.on.bind(events) });
		const req = mock<Request>({ method: 'POST', url: '/mcp-server/http' });
		req.headers = {
			accept: 'application/json, text/event-stream',
			'content-type': 'application/json',
		};
		req.body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_operation' } };
		let cancelled = false;
		catalog.execute.mockImplementationOnce(async ({ signal }) => {
			events.emit('close');
			cancelled = signal.aborted;
		});

		await transport.handle(req, res);

		expect(cancelled).toBe(true);
		expect(telemetry.track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.MCP.USER_CALLED_MCP_TOOL,
			expect.objectContaining({ outcome: 'cancelled' }),
		);
		expect(logger.error).not.toHaveBeenCalled();
	});

	it.each(['GET', 'DELETE'])('does not create a session for %s', async (method) => {
		const req = mock<Request>({ method });
		req.headers = {};
		const res = mock<Response>({ destroyed: false });
		await transport.handle(req, res);
		expect(res.writeHead).toHaveBeenCalledWith(405, { Allow: 'POST' });
		expect(res.end).toHaveBeenCalledTimes(1);
	});

	it('rejects a request from an unrelated browser origin', async () => {
		const reply = await post('tools/list', {}, { origin: 'https://other.example.com' });
		expect(reply.status).toBe(403);
		expect(catalog.tools).not.toHaveBeenCalled();
	});

	it('does not send internal catalog errors to clients', async () => {
		catalog.tools.mockImplementationOnce(() => {
			throw new Error('private details');
		});
		const reply = await post('tools/list', {}, { origin: 'https://n8n.example.com' });
		expect(reply.body).toMatchObject({ error: { code: -32603 } });
		expect(JSON.stringify(reply.body)).not.toContain('private details');
	});

	it('does not send internal authentication errors to clients', async () => {
		authentication.authenticate.mockRejectedValueOnce(new Error('private details'));
		const reply = await post('tools/list');
		expect(reply.status).toBe(500);
		expect(catalog.tools).not.toHaveBeenCalled();
	});

	it('keeps the authentication challenge without consulting the catalog on rejection', async () => {
		const res = mock<Response>();
		authentication.authenticate.mockImplementationOnce(async (_, response) => {
			response.writeHead(401, { 'WWW-Authenticate': 'Bearer' });
			response.end();
			return undefined;
		});

		const req = mock<Request>({ method: 'POST' });
		req.headers = {};
		await transport.handle(req, res);

		expect(res.writeHead).toHaveBeenCalledExactlyOnceWith(401, { 'WWW-Authenticate': 'Bearer' });
		expect(res.end).toHaveBeenCalledTimes(1);
		expect(catalog.tools).not.toHaveBeenCalled();
	});
});
