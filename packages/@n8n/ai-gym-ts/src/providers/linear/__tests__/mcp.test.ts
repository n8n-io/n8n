import { join } from 'node:path';

import { readGolden } from '../../../conformance/__tests__/conformance-suite';
import {
	createAiGym,
	type Gym,
	type GymResponse,
	type RequestHandler,
	type Tenant,
} from '../../../index';
import { IGNORED_ARGUMENTS, UNSUPPORTED_ARGUMENTS } from '../mcp';
import { LINEAR_NODE_QUERIES as Q } from '../node-queries';

interface ToolDefinition {
	name: string;
	inputSchema: { properties: Record<string, unknown> };
	annotations: Record<string, unknown>;
}

/** The arguments that the tools of this Gym read. */
const IMPLEMENTED_ARGUMENTS: Record<string, string[]> = {
	get_issue: ['id'],
	list_issues: [
		'limit',
		'cursor',
		'query',
		'team',
		'state',
		'label',
		'assignee',
		'creator',
		'project',
		'priority',
		'includeArchived',
	],
	save_issue: [
		'id',
		'title',
		'description',
		'team',
		'priority',
		'project',
		'state',
		'assignee',
		'labels',
		'addLabels',
		'removeLabels',
		'dueDate',
	],
	list_teams: ['limit', 'cursor', 'query', 'parentTeam', 'includeArchived'],
	get_team: ['query'],
	list_comments: [
		'limit',
		'cursor',
		'issueId',
		'projectId',
		'initiativeId',
		'documentId',
		'milestoneId',
		'statusUpdateId',
	],
	list_users: ['limit', 'cursor', 'query', 'team'],
};

interface RpcBody {
	jsonrpc: string;
	id: unknown;
	result?: {
		content?: Array<{ type: string; text: string }>;
		isError?: boolean;
		tools?: unknown[];
	};
	error?: { code: number; message: string };
}

const rpcOf = (reply: GymResponse | undefined) => reply?.body as RpcBody;

/** The tool result of a reply, parsed when it is JSON. */
function toolOutput(reply: GymResponse | undefined): unknown {
	const text = rpcOf(reply).result?.content?.[0]?.text ?? '';
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

describe('Linear MCP', () => {
	let gym: Gym;
	let call: RequestHandler;
	let token: string;
	let tenant: Tenant;

	beforeEach(async () => {
		gym = await createAiGym({ enabledProviders: ['linear'] });
		tenant = await gym.createTenant({ id: 'linear' });
		({ token } = await tenant.mintCredential('linear'));
		call = tenant.requestHandler({ services: ['linear'] });
	});

	afterEach(() => gym.close());

	const mcp = async (body: unknown, auth = `Bearer ${token}`) =>
		await call({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
			headers: { authorization: auth, 'content-type': 'application/json' },
			body,
		});

	const rpc = async (method: string, params?: unknown, id: unknown = 1) =>
		await mcp({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });

	const tool = async (name: string, args: Record<string, unknown> = {}) =>
		await rpc('tools/call', { name, arguments: args });

	const gql = async (query: string, variables: Record<string, unknown>) =>
		(
			await call({
				method: 'POST',
				url: 'https://api.linear.app/graphql',
				headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
				body: { query, variables },
			})
		)?.body as { data: Record<string, Record<string, unknown>> };

	it('answers initialize and ping with the server info of Linear', async () => {
		const reply = await rpc('initialize', { protocolVersion: '2025-06-18' });

		expect(reply?.statusCode).toBe(200);
		expect(rpcOf(reply).result).toMatchObject({
			protocolVersion: '2025-06-18',
			serverInfo: { name: 'linear', version: '1.0.2' },
		});
		expect(rpcOf(await rpc('ping', undefined, 'p')).result).toEqual({});
	});

	it('lists the tools it implements with the definitions of the reference Gym', async () => {
		const tools = (rpcOf(await rpc('tools/list')).result?.tools ?? []) as ToolDefinition[];

		expect(tools.map((t) => t.name)).toEqual([
			'list_comments',
			'get_issue',
			'list_issues',
			'save_issue',
			'list_teams',
			'get_team',
			'list_users',
		]);
		for (const definition of tools) {
			expect(Object.keys(definition)).toEqual([
				'name',
				'title',
				'description',
				'inputSchema',
				'annotations',
				'_meta',
			]);
			expect(definition.inputSchema).toMatchObject({
				$schema: 'https://json-schema.org/draft/2020-12/schema',
				type: 'object',
				additionalProperties: false,
			});
			expect(definition.annotations).toMatchObject({
				readOnlyHint: definition.name !== 'save_issue',
			});
		}
		expect(tools.find((t) => t.name === 'save_issue')?.annotations).toMatchObject({
			destructiveHint: true,
		});
	});

	it('classifies each argument of each tool schema as read, refused or ignored', async () => {
		const tools = (rpcOf(await rpc('tools/list')).result?.tools ?? []) as ToolDefinition[];

		for (const definition of tools) {
			const known = [
				...(IMPLEMENTED_ARGUMENTS[definition.name] ?? []),
				...(UNSUPPORTED_ARGUMENTS[definition.name] ?? []),
				...(IGNORED_ARGUMENTS[definition.name] ?? []),
			].sort();
			expect(known).toEqual(Object.keys(definition.inputSchema.properties).sort());
		}
	});

	it('lists the seeded team, by part of its key, and gets it by key or name', async () => {
		const team = {
			key: 'ENG',
			name: 'Engineering',
			displayName: 'Engineering',
			parentId: null,
			visibility: 'public',
		};

		expect(toolOutput(await tool('list_teams'))).toMatchObject({
			teams: [team],
			hasNextPage: false,
		});
		expect(toolOutput(await tool('list_teams', { query: 'ng' }))).toMatchObject({ teams: [team] });
		expect(toolOutput(await tool('list_teams', { parentTeam: 'ENG' }))).toEqual({
			teams: [],
			hasNextPage: false,
		});
		expect(toolOutput(await tool('get_team', { query: 'eng' }))).toMatchObject(team);
		expect(toolOutput(await tool('get_team', { query: 'Engineering' }))).toMatchObject(team);
		expect(toolOutput(await tool('get_team', { query: 'NOPE' }))).toMatchObject({
			message: 'Could not find referenced Team.',
		});
	});

	it('refuses an argument that the reference Gym refuses, and a query that is too long', async () => {
		expect(rpcOf(await tool('list_teams', { ancestorTeam: 'x', orderBy: 'x' })).result).toEqual({
			content: [
				{
					type: 'text',
					text: 'Error: list_teams does not support the ancestorTeam argument in this gym yet.',
				},
			],
			isError: true,
		});
		expect(toolOutput(await tool('list_teams', { query: 'q'.repeat(129) }))).toBe(
			'Error: query is too long (128 bytes at most). Nothing was changed.',
		);
	});

	it('lists the users of the workspace, with a query and a team', async () => {
		const mia = {
			name: 'Mia Ops',
			email: 'mia@acme.test',
			displayName: 'Mia Ops',
			isAdmin: true,
			isGuest: false,
			isActive: true,
			status: 'Offline',
		};

		expect(toolOutput(await tool('list_users'))).toMatchObject({
			users: [mia],
			hasNextPage: false,
		});
		expect(toolOutput(await tool('list_users', { query: 'MIA', team: 'ENG' }))).toMatchObject({
			users: [mia],
		});
		expect(toolOutput(await tool('list_users', { query: 'nobody' }))).toEqual({
			users: [],
			hasNextPage: false,
		});
		expect(toolOutput(await tool('list_users', { team: 'NOPE' }))).toMatchObject({
			message: 'Could not find referenced Team.',
		});
	});

	it('lists the comments that the Linear node wrote, newest first, a page at a time', async () => {
		const teamId = (await gql(Q.getTeams, { first: 50 })).data.teams.nodes as Array<{ id: string }>;
		const created = await gql(Q.createIssue, { title: 'Commented', teamId: teamId[0].id });
		const issueId = (created.data.issueCreate.issue as { id: string }).id;
		for (const body of ['first', 'second', 'third']) await gql(Q.addComment, { issueId, body });

		const page = toolOutput(await tool('list_comments', { issueId: 'ENG-1', limit: 2 })) as {
			comments: Array<{ body: string; author: unknown }>;
			cursor: string;
		};
		expect(page).toMatchObject({ hasNextPage: true });
		expect(page.comments.map((comment) => comment.body)).toEqual(['third', 'second']);
		expect(page.comments[0].author).toEqual({ id: expect.any(String), name: 'Mia Ops' });
		const next = toolOutput(
			await tool('list_comments', { issueId, limit: 2, cursor: page.cursor }),
		) as { comments: Array<{ body: string }>; hasNextPage: boolean };
		expect(next.comments.map((comment) => comment.body)).toEqual(['first']);
		expect(next.hasNextPage).toBe(false);
	});

	it('reports a missing parent of the comments as the reference Gym does', async () => {
		expect(toolOutput(await tool('list_comments', { issueId: 'ENG-9' }))).toMatchObject({
			error: 'invalid_request',
			message: 'Could not find referenced Issue.',
			status: 400,
			requestId: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
		expect(toolOutput(await tool('list_comments', { projectId: 'p' }))).toMatchObject({
			message: 'Could not find referenced Project.',
		});
		expect(toolOutput(await tool('list_comments', { parentId: 'c' }))).toMatchObject({
			message: 'Could not find referenced Comment.',
		});
		expect(toolOutput(await tool('list_comments', {}))).toBe(
			'Error: one of issueId, projectId, initiativeId, documentId, milestoneId or statusUpdateId is required',
		);
		expect(toolOutput(await tool('list_comments', { documentId: 'd' }))).toBe(
			'Error: comments on initiatives, documents, milestones and status updates are not available in this gym yet',
		);
	});

	it('answers 501 for each tool that the reference Gym lists and this Gym does not serve', async () => {
		const golden = readGolden(join(__dirname, 'golden.json'));
		const listed = golden.modes.plain?.find((reply) => reply.name === 'tools/list');
		const referenceTools = Object.keys(listed?.paths ?? {}).flatMap(
			(path) => /^body\.result\.tools\.([a-z_]+)\.name$/.exec(path)?.[1] ?? [],
		);
		const served = new Set(Object.keys(IMPLEMENTED_ARGUMENTS));
		expect(referenceTools.length).toBeGreaterThan(50);

		for (const name of referenceTools.filter((tool) => !served.has(tool))) {
			expect({ name, status: (await tool(name))?.statusCode }).toEqual({ name, status: 501 });
		}
	});

	it.each(['save_comment', 'list_projects'])(
		'answers 501 for the %s tool, which it does not implement yet',
		async (name) => {
			const reply = await tool(name, { id: 'ENG-1' });

			expect(reply?.statusCode).toBe(501);
		},
	);

	it('reports an unknown tool in the tool result as a failed request, and a missing tool name as an RPC error', async () => {
		for (const name of ['make_coffee', '__proto__', 'constructor', 'toString']) {
			expect(rpcOf(await tool(name)).result).toEqual({
				content: [{ type: 'text', text: `Error: Unknown tool: ${name}` }],
				isError: true,
			});
		}
		const { events } = await tenant.events();
		expect(events.map((event) => [event.type, event.outcome])).toEqual(
			Array.from({ length: 4 }, () => ['mcp.request', 'failure']),
		);
		expect(rpcOf(await rpc('tools/call', {})).error).toEqual({
			code: -32602,
			message: 'Missing tool name',
		});
		expect(rpcOf(await rpc('tools/call', { name: 3 })).error).toEqual({
			code: -32602,
			message: 'Bad tool name',
		});
	});

	it('reports JSON-RPC errors', async () => {
		expect(rpcOf(await rpc('resources/read')).error).toEqual({
			code: -32601,
			message: 'Method not found',
		});
		expect(rpcOf(await mcp('{not json')).error).toEqual({ code: -32700, message: 'Parse error' });
		for (const invalid of [
			{ jsonrpc: '2.0', id: {}, method: 'ping' },
			{ id: 1, method: 'ping' },
			{ jsonrpc: '1.0', id: 1, method: 'ping' },
		]) {
			expect(rpcOf(await mcp(invalid)).error).toEqual({
				code: -32600,
				message: 'Invalid Request',
			});
		}
	});

	it('accepts a notification without a reply', async () => {
		const reply = await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' });

		expect(reply?.statusCode).toBe(202);
	});

	it('answers the other methods and paths of the MCP endpoint', async () => {
		const at = async (method: string, url = 'https://mcp.linear.app/mcp') =>
			(await call({ method, url, headers: { authorization: `Bearer ${token}` } }))?.statusCode;

		expect(await at('GET')).toBe(405);
		expect(await at('DELETE')).toBe(204);
		expect(await at('PUT')).toBe(501);
		expect(await at('POST', 'https://mcp.linear.app/sse')).toBe(501);
	});

	it('refuses a request without a token of the tenant', async () => {
		const reply = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'Bearer lin_api_x');

		expect(reply?.statusCode).toBe(401);
		expect(reply?.headers['content-type']).toBe('application/json; charset=utf-8');
		expect(reply?.body).toMatchObject({
			errors: [{ extensions: { code: 'AUTHENTICATION_ERROR', statusCode: 401 } }],
		});
	});
});
