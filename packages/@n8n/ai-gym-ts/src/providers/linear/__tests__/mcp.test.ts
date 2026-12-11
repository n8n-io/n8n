import { createAiGym, type Gym, type GymResponse, type RequestHandler } from '../../../index';
import { IGNORED_ARGUMENTS, UNSUPPORTED_ARGUMENTS } from '../mcp';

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

	beforeEach(async () => {
		gym = await createAiGym();
		const tenant = await gym.createTenant({ id: 'linear' });
		({ token } = await tenant.mintCredential('linear'));
		call = tenant.requestHandler({ services: ['linear'] });
	});

	afterEach(() => gym.close());

	const rpc = async (method: string, params?: unknown, id: unknown = 1) =>
		await call({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) },
		});

	const tool = async (name: string, args: Record<string, unknown> = {}) =>
		await rpc('tools/call', { name, arguments: args });

	it('answers initialize with the server info of Linear', async () => {
		const reply = await rpc('initialize', { protocolVersion: '2025-06-18' });

		expect(reply?.statusCode).toBe(200);
		expect(rpcOf(reply).result).toMatchObject({
			protocolVersion: '2025-06-18',
			serverInfo: { name: 'linear', version: '1.0.2' },
		});
	});

	it('lists the tools it implements with the definitions of the reference Gym', async () => {
		const reply = await rpc('tools/list');

		const tools = (rpcOf(reply).result?.tools ?? []) as ToolDefinition[];
		expect(tools.map((t) => t.name)).toEqual([
			'list_comments',
			'get_issue',
			'list_issues',
			'save_issue',
			'list_teams',
			'get_team',
			'list_users',
		]);
		for (const tool of tools) {
			expect(Object.keys(tool)).toEqual([
				'name',
				'title',
				'description',
				'inputSchema',
				'annotations',
				'_meta',
			]);
			expect(tool.inputSchema).toMatchObject({
				$schema: 'https://json-schema.org/draft/2020-12/schema',
				type: 'object',
				additionalProperties: false,
			});
		}
		expect(tools.find((t) => t.name === 'save_issue')?.annotations).toMatchObject({
			destructiveHint: true,
		});
	});

	it('handles, refuses or ignores each argument of each tool schema', async () => {
		const tools = (rpcOf(await rpc('tools/list')).result?.tools ?? []) as ToolDefinition[];

		for (const tool of tools) {
			const known = [
				...(IMPLEMENTED_ARGUMENTS[tool.name] ?? []),
				...(UNSUPPORTED_ARGUMENTS[tool.name] ?? []),
				...(IGNORED_ARGUMENTS[tool.name] ?? []),
			].sort();
			expect(known).toEqual(Object.keys(tool.inputSchema.properties).sort());
		}
	});

	it.each([
		['list_issues', { orderBy: 'createdAt' }, 'orderBy'],
		['list_issues', { cycle: 'x', delegate: 'x' }, 'cycle'],
		['list_issues', { orderBy: 'createdAt', createdAt: '-P1D' }, 'createdAt'],
		['list_teams', { ancestorTeam: 'x' }, 'ancestorTeam'],
		['save_issue', { team: 'ENG', estimate: 1 }, 'estimate'],
		['save_issue', { team: 'ENG', title: 'x', patch: [] }, 'patch'],
		['save_issue', { team: 'ENG', template: 't', estimate: 2, cycle: 'c' }, 'cycle'],
	])('refuses %s with %j as the reference Gym does', async (name, args, key) => {
		const reply = await tool(name, args);

		expect(rpcOf(reply).result).toEqual({
			content: [
				{
					type: 'text',
					text: `Error: ${name} does not support the ${key} argument in this gym yet.`,
				},
			],
			isError: true,
		});
	});

	it.each([
		['list_issues', { project: 'Launch' }, 'Project'],
		['save_issue', { team: 'ENG', title: 'x', project: 'Launch' }, 'Project'],
		['save_issue', { team: 'ENG', title: 'x', labels: ['Nope'] }, 'IssueLabel'],
		['save_issue', { team: 'ENG', title: 'x', removeLabels: ['Nope'] }, 'IssueLabel'],
		['list_issues', { creator: 'nobody' }, 'User'],
		// The issue and the team come before the other checks, as in the reference Gym.
		['save_issue', { id: 'ENG-99', estimate: 1 }, 'Issue'],
		['save_issue', { team: 'NOPE', title: 'x', estimate: 1 }, 'Team'],
	])('reports a reference that this Gym does not have for %s %j', async (name, args, type) => {
		const reply = await tool(name, args);

		expect(rpcOf(reply).result?.isError).toBe(true);
		expect(toolOutput(reply)).toMatchObject({ message: `Could not find referenced ${type}.` });
	});

	it('answers the label, creator, parent team and due date arguments', async () => {
		await tool('save_issue', { team: 'ENG', title: 'Dated', dueDate: '2026-01-01', labels: [] });

		expect(toolOutput(await tool('get_issue', { id: 'ENG-1' }))).toMatchObject({
			dueDate: '2026-01-01',
		});
		expect(toolOutput(await tool('save_issue', { id: 'ENG-1', dueDate: null }))).toMatchObject({
			dueDate: null,
		});
		expect(toolOutput(await tool('list_issues', { label: 'Bug' }))).toEqual({
			issues: [],
			hasNextPage: false,
		});
		expect(toolOutput(await tool('list_issues', { creator: 'me' }))).toMatchObject({
			issues: [{ id: 'ENG-1' }],
		});
		expect(toolOutput(await tool('list_teams', { parentTeam: 'ENG' }))).toEqual({
			teams: [],
			hasNextPage: false,
		});
	});

	it('sets, adds and removes the labels of an issue, and filters by label', async () => {
		const created = toolOutput(
			await tool('save_issue', {
				team: 'ENG',
				title: 'Labelled',
				labels: ['bug'],
				assignee: 'me',
				priority: 1,
				state: 'started',
			}),
		);

		expect(created).toMatchObject({
			id: 'ENG-1',
			labels: ['Bug'],
			assignee: 'Mia Ops',
			priority: { value: 1, name: 'Urgent' },
			status: 'In Progress',
		});
		expect(toolOutput(await tool('list_issues', { label: 'BUG' }))).toMatchObject({
			issues: [{ id: 'ENG-1' }],
		});
		expect(
			toolOutput(
				await tool('save_issue', { id: 'ENG-1', addLabels: ['Bug'], removeLabels: ['Bug'] }),
			),
		).toMatchObject({ labels: [] });
		expect(toolOutput(await tool('list_issues', { label: 'Bug' }))).toMatchObject({ issues: [] });
		expect(toolOutput(await tool('save_issue', { id: 'ENG-1', addLabels: ['Bug'] }))).toMatchObject(
			{ labels: ['Bug'] },
		);
		expect(toolOutput(await tool('save_issue', { id: 'ENG-1', labels: [] }))).toMatchObject({
			labels: [],
		});
	});

	it('reads arguments as the reference Gym reads them', async () => {
		await tool('save_issue', { team: 'ENG', title: 'Typed', priority: 3, dueDate: '2026-01-01' });

		// A priority that is not a whole number, and a due date that is not a string.
		expect(
			toolOutput(await tool('save_issue', { id: 'ENG-1', priority: 2.5, dueDate: 5 })),
		).toMatchObject({ priority: { value: 3 }, dueDate: null });
		expect(toolOutput(await tool('list_issues', { priority: 2.5 }))).toMatchObject({
			issues: [{ id: 'ENG-1' }],
		});
		// A team on an update moves the issue; the same team needs no state.
		expect(
			toolOutput(await tool('save_issue', { id: 'ENG-1', team: 'Engineering' })),
		).toMatchObject({ team: 'Engineering' });
		expect(toolOutput(await tool('list_issues', { query: 'q'.repeat(129) }))).toBe(
			'Error: query is too long (128 bytes at most). Nothing was changed.',
		);
		expect(toolOutput(await tool('list_teams', { query: 'ng' }))).toMatchObject({
			teams: [{ key: 'ENG' }],
		});
		expect(toolOutput(await tool('list_teams', { query: 'q'.repeat(129) }))).toBe(
			'Error: query is too long (128 bytes at most). Nothing was changed.',
		);
	});

	it('starts a page after the cursor issue even when the filter leaves that issue out', async () => {
		await tool('save_issue', { team: 'ENG', title: 'Login one' });
		await tool('save_issue', { team: 'ENG', title: 'Other' });
		await tool('save_issue', { team: 'ENG', title: 'Login two' });
		const uuidOf = async (id: string) =>
			(toolOutput(await tool('get_issue', { id })) as { uuid: string }).uuid;

		const page = toolOutput(
			await tool('list_issues', { query: 'login', cursor: await uuidOf('ENG-2') }),
		);

		expect(page).toMatchObject({ issues: [{ id: 'ENG-1' }], hasNextPage: false });
	});

	it('ignores the arguments that only shape the reply', async () => {
		await tool('save_issue', { team: 'ENG', title: 'Shaped' });

		const plain = toolOutput(await tool('get_issue', { id: 'ENG-1' }));
		const shaped = toolOutput(
			await tool('get_issue', {
				id: 'ENG-1',
				fields: ['title'],
				includeRelations: true,
				includeCustomerNeeds: true,
				includeReleases: true,
			}),
		);

		expect(shaped).toEqual(plain);
	});

	it('lists the seeded team', async () => {
		const reply = await tool('list_teams');

		expect(toolOutput(reply)).toMatchObject({
			teams: [
				{ key: 'ENG', name: 'Engineering', displayName: 'Engineering', visibility: 'public' },
			],
			hasNextPage: false,
		});
	});

	it('creates an issue that a later read returns', async () => {
		const created = await tool('save_issue', {
			team: 'ENG',
			title: 'Fix the login page',
			description: 'It does not load',
			priority: 2,
		});

		expect(rpcOf(created).result?.isError).toBeUndefined();
		expect(toolOutput(created)).toMatchObject({
			id: 'ENG-1',
			title: 'Fix the login page',
			description: 'It does not load',
			priority: { value: 2, name: 'High' },
			url: 'https://linear.app/acme/issue/ENG-1/fix-the-login-page',
			status: 'Backlog',
			statusType: 'backlog',
			team: 'Engineering',
			createdBy: 'Mia Ops',
			attachments: [],
			documents: [],
		});
		expect(toolOutput(await tool('get_issue', { id: 'ENG-1' }))).toMatchObject({
			id: 'ENG-1',
			stateHistory: [],
		});
		expect(toolOutput(await tool('list_issues', { team: 'ENG', query: 'login' }))).toMatchObject({
			issues: [{ id: 'ENG-1' }],
			hasNextPage: false,
		});
	});

	it('updates the state of an issue', async () => {
		await tool('save_issue', { team: 'ENG', title: 'Ship it' });

		const updated = await tool('save_issue', { id: 'ENG-1', state: 'Done' });

		expect(toolOutput(updated)).toMatchObject({
			id: 'ENG-1',
			status: 'Done',
			statusType: 'completed',
		});
		expect(toolOutput(await tool('list_issues', { state: 'completed' }))).toMatchObject({
			issues: [{ id: 'ENG-1' }],
		});
	});

	it.each([
		[{ title: 'No team' }, 'Error: team is required when creating an issue'],
		[{ team: 'ENG' }, 'Error: title is required when creating an issue'],
	])('reports a tool error for %j', async (args, text) => {
		const reply = await tool('save_issue', args);

		expect(rpcOf(reply).result).toEqual({ content: [{ type: 'text', text }], isError: true });
	});

	it('lists the newest issue first', async () => {
		await tool('save_issue', { team: 'ENG', title: 'First' });
		await tool('save_issue', { team: 'ENG', title: 'Second' });
		await tool('save_issue', { id: 'ENG-1', title: 'First, edited' });

		expect(toolOutput(await tool('list_issues', { team: 'ENG' }))).toMatchObject({
			issues: [{ id: 'ENG-2' }, { id: 'ENG-1' }],
		});
	});

	it('reports an issue that does not exist', async () => {
		const reply = await tool('get_issue', { id: 'ENG-99' });

		expect(rpcOf(reply).result?.isError).toBe(true);
		expect(toolOutput(reply)).toMatchObject({
			error: 'invalid_request',
			message: 'Could not find referenced Issue.',
			status: 400,
			requestId: expect.stringMatching(/^[0-9a-f]{16}$/),
		});
	});

	it('reports a workflow state that does not exist', async () => {
		await tool('save_issue', { team: 'ENG', title: 'Ship it' });

		const reply = await tool('save_issue', { id: 'ENG-1', state: 'Nope' });

		expect(toolOutput(reply)).toMatchObject({
			message: 'Could not find referenced WorkflowState.',
		});
	});

	it('answers 501 for a tool of Linear that it does not implement yet', async () => {
		const reply = await tool('save_comment', { issueId: 'ENG-1', body: 'x' });

		expect(reply?.statusCode).toBe(501);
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

	it('lists the comments of an issue, and reports a missing parent as the reference Gym does', async () => {
		await tool('save_issue', { team: 'ENG', title: 'Commented' });

		expect(toolOutput(await tool('list_comments', { issueId: 'ENG-1' }))).toEqual({
			comments: [],
			hasNextPage: false,
		});
		expect(toolOutput(await tool('list_comments', { issueId: 'ENG-9' }))).toMatchObject({
			message: 'Could not find referenced Issue.',
		});
		expect(toolOutput(await tool('list_comments', {}))).toBe(
			'Error: one of issueId, projectId, initiativeId, documentId, milestoneId or statusUpdateId is required',
		);
		expect(toolOutput(await tool('list_comments', { documentId: 'd' }))).toBe(
			'Error: comments on initiatives, documents, milestones and status updates are not available in this gym yet',
		);
	});

	it('reports an unknown tool in the tool result', async () => {
		const reply = await tool('make_coffee');

		expect(rpcOf(reply).result).toEqual({
			content: [{ type: 'text', text: 'Error: Unknown tool: make_coffee' }],
			isError: true,
		});
	});

	it('reports JSON-RPC errors', async () => {
		expect(rpcOf(await rpc('resources/read')).error).toEqual({
			code: -32601,
			message: 'Method not found',
		});
		const broken = await call({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
			headers: { authorization: `Bearer ${token}` },
			body: '{not json',
		});
		expect(rpcOf(broken).error).toEqual({ code: -32700, message: 'Parse error' });
	});

	it('accepts a notification without a reply', async () => {
		const reply = await call({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
			headers: { authorization: `Bearer ${token}` },
			body: { jsonrpc: '2.0', method: 'notifications/initialized' },
		});

		expect(reply?.statusCode).toBe(202);
	});

	it('refuses a request without a token of the tenant', async () => {
		const reply = await call({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
			body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
		});

		expect(reply?.statusCode).toBe(401);
		expect(reply?.headers['content-type']).toBe('application/json; charset=utf-8');
		expect(reply?.body).toMatchObject({
			errors: [{ extensions: { code: 'AUTHENTICATION_ERROR', statusCode: 401 } }],
		});
	});
});
