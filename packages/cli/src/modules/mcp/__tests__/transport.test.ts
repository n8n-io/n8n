import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import type { Request, Response } from 'express';
import { jsonParse } from 'n8n-workflow';
import { EventEmitter } from 'node:events';
import { mock } from 'vitest-mock-extended';

import type { InstanceAuthentication } from '../authentication';
import type { Catalog } from '../catalog';
import type { McpProtectedResource } from '../mcp-protected-resource';
import { OperationError } from '../operation';
import { McpTransport } from '../transport';

describe('McpTransport', () => {
	const user = mock<User>({ id: 'user-1', kind: 'person' });
	const authentication = mock<InstanceAuthentication>();
	const resource = mock<McpProtectedResource>();
	const logger = mock<Logger>();
	const catalog = mock<Catalog>();
	const createCatalog = vi.fn(() => catalog);
	let transport: McpTransport;

	beforeEach(() => {
		vi.clearAllMocks();
		authentication.authenticate.mockResolvedValue({ user, scopes: ['workflow:read'] });
		resource.getResourceUrls.mockReturnValue(['https://n8n.example.com/mcp-server/http']);
		transport = new McpTransport(authentication, resource, logger, createCatalog);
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

	it('negotiates the requested protocol without creating a session', async () => {
		const reply = await post('initialize', {
			protocolVersion: '2025-06-18',
			capabilities: {},
			clientInfo: { name: 'test', version: '1.0.0' },
		});

		expect(reply.responseHeaders).not.toHaveProperty('mcp-session-id');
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
		expect(createCatalog).toHaveBeenCalledTimes(1);
	});

	it('passes the authenticated scopes and returns text and structured data', async () => {
		authentication.authenticate.mockImplementationOnce(async (req) => {
			req.ctx = {
				security: {
					subject: { id: user.id, type: user.kind, role: user.role },
					authMethod: 'oauth-access-token',
				},
			};
			return { user, scopes: ['workflow:read'] };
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
				ctx: {
					security: {
						subject: expect.objectContaining({ id: 'user-1' }),
						authMethod: 'oauth-access-token',
					},
				},
				signal: expect.any(AbortSignal),
			}),
			'read_operation',
			{ name: 'count_items' },
		);
		expect(reply.body).toMatchObject({
			result: {
				structuredContent: { count: 3 },
				content: [{ type: 'text', text: '{"count":3}' }],
			},
		});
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

	it('returns an error instead of an oversized result', async () => {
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
		expect(createCatalog).not.toHaveBeenCalled();
	});

	it('keeps the authentication challenge and does not create the catalog on rejection', async () => {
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
		expect(createCatalog).not.toHaveBeenCalled();
	});
});
