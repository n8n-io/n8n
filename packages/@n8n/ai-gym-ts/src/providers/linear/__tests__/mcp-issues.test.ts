import { createAiGym, type Gym, type GymResponse, type RequestHandler } from '../../../index';
import { LINEAR_NODE_QUERIES as Q } from '../node-queries';

interface Row {
	id: string;
	uuid: string;
	title: string;
	description: string | null;
}

const outputOf = (reply: GymResponse | undefined): unknown => {
	const body = reply?.body as { result?: { content?: Array<{ text: string }> } };
	const text = body.result?.content?.[0]?.text ?? '';
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
};

/** The issue tools of the Linear MCP server, on issues that the Linear node wrote. */
describe('Linear MCP issue tools', () => {
	let gym: Gym;
	let call: RequestHandler;
	let token: string;
	let teamId: string;
	let viewerId: string;

	const tool = async (name: string, args: Record<string, unknown> = {}) =>
		outputOf(
			await call({
				method: 'POST',
				url: 'https://mcp.linear.app/mcp',
				headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
				body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
			}),
		);

	const gql = async (query: string, variables: Record<string, unknown> = {}) =>
		(
			await call({
				method: 'POST',
				url: 'https://api.linear.app/graphql',
				headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
				body: { query, variables },
			})
		)?.body as { data: Record<string, Record<string, unknown>> };

	const create = async (variables: Record<string, unknown>) => {
		const reply = await gql(Q.createIssue, { teamId, ...variables });
		return reply.data.issueCreate.issue as { id: string; identifier: string };
	};

	const ids = (page: unknown) => (page as { issues: Row[] }).issues.map((issue) => issue.id);

	beforeEach(async () => {
		gym = await createAiGym({ enabledProviders: ['linear'] });
		const tenant = await gym.createTenant({ id: 'linear-issues' });
		({ token } = await tenant.mintCredential('linear'));
		call = tenant.requestHandler({ services: ['linear'] });
		teamId = ((await gql(Q.getTeams)).data.teams.nodes as Array<{ id: string }>)[0].id;
		viewerId = ((await gql(Q.getUsers)).data.users.nodes as Array<{ id: string }>)[0].id;
	});

	afterEach(() => gym.close());

	it('gets an issue by identifier or ID, with its URL, state, team and attachments', async () => {
		const issue = await create({
			title: 'Fix the login page!',
			description: 'It fails',
			priorityId: 2,
		});
		await gql(Q.addIssueLink, { issueId: issue.id, url: 'https://example.com/log' });

		const full = await tool('get_issue', { id: 'eng-1' });

		expect(full).toMatchObject({
			id: 'ENG-1',
			uuid: issue.id,
			title: 'Fix the login page!',
			description: 'It fails',
			priority: { value: 2, name: 'High' },
			url: 'https://linear.app/acme/issue/ENG-1/fix-the-login-page',
			gitBranchName: 'mia/eng-1-fix-the-login-page',
			status: 'Backlog',
			statusType: 'backlog',
			labels: [],
			team: 'Engineering',
			teamId,
			createdBy: 'Mia Ops',
			createdById: viewerId,
			attachments: [{ title: 'https://example.com/log', url: 'https://example.com/log' }],
			documents: [],
			stateHistory: [],
		});
		expect(await tool('get_issue', { id: issue.id })).toEqual(full);
		expect(await tool('get_issue', { id: issue.id.toUpperCase() })).toEqual(full);
		expect(
			await tool('get_issue', { id: 'ENG-1', fields: ['title'], includeRelations: true }),
		).toEqual(full);
		expect(await tool('get_issue', { id: 'ENG-99' })).toMatchObject({
			message: 'Could not find referenced Issue.',
		});
	});

	it('lists issues newest first, and filters by team, state, assignee, creator and priority', async () => {
		await create({ title: 'Login one', priorityId: 1 });
		const doneState = (
			(await gql(Q.getStates, { filter: { team: { id: { eq: teamId } } } })).data.workflowStates
				.nodes as Array<{ id: string; name: string }>
		).find((state) => state.name === 'Done');
		await create({ title: 'Other', assigneeId: viewerId, stateId: doneState?.id });
		await create({ title: 'Login two', description: 'about LOGIN' });

		expect(ids(await tool('list_issues'))).toEqual(['ENG-3', 'ENG-2', 'ENG-1']);
		expect(ids(await tool('list_issues', { team: 'eng', query: 'login' }))).toEqual([
			'ENG-3',
			'ENG-1',
		]);
		expect(ids(await tool('list_issues', { query: 'eng-2' }))).toEqual(['ENG-2']);
		expect(ids(await tool('list_issues', { state: 'completed' }))).toEqual(['ENG-2']);
		expect(ids(await tool('list_issues', { state: 'done' }))).toEqual(['ENG-2']);
		expect(ids(await tool('list_issues', { assignee: 'me' }))).toEqual(['ENG-2']);
		expect(ids(await tool('list_issues', { assignee: null }))).toEqual(['ENG-3', 'ENG-1']);
		expect(ids(await tool('list_issues', { creator: 'MIA@acme.test', priority: 1 }))).toEqual([
			'ENG-1',
		]);
		// A priority that is not a whole number reads as absent, as in the reference Gym.
		expect(ids(await tool('list_issues', { priority: 2.5 }))).toHaveLength(3);
		expect(await tool('list_issues', { label: 'Bug' })).toEqual({ issues: [], hasNextPage: false });
	});

	it('pages with a cursor, and starts after the cursor issue even when the filter leaves it out', async () => {
		await create({ title: 'Login one' });
		await create({ title: 'Other' });
		await create({ title: 'Login two' });

		const first = (await tool('list_issues', { limit: 1 })) as {
			issues: Row[];
			hasNextPage: boolean;
			cursor: string;
		};
		expect(first).toMatchObject({ issues: [{ id: 'ENG-3' }], hasNextPage: true });
		expect(first.cursor).toBe(first.issues[0].uuid);
		expect(ids(await tool('list_issues', { limit: 1, cursor: first.cursor }))).toEqual(['ENG-2']);
		const other = ((await tool('get_issue', { id: 'ENG-2' })) as Row).uuid;
		expect(await tool('list_issues', { query: 'login', cursor: other })).toMatchObject({
			issues: [{ id: 'ENG-1' }],
			hasNextPage: false,
		});
		expect(ids(await tool('list_issues', { cursor: 'nope' }))).toHaveLength(3);
	});

	it('cuts a long description in a list row at a character, as the reference Gym does', async () => {
		const description = `${'a'.repeat(448)}éé and more`;
		await create({ title: 'Long', description });

		const row = ((await tool('list_issues')) as { issues: Row[] }).issues[0];

		expect(row.description).toBe(
			`${'a'.repeat(448)}… (truncated, use \`get_issue\` for full description)`,
		);
		expect(((await tool('get_issue', { id: 'ENG-1' })) as Row).description).toBe(description);
	});

	it.each([
		[
			{ orderBy: 'createdAt', createdAt: '-P1D' },
			'Error: list_issues does not support the createdAt argument in this gym yet.',
		],
		[
			{ query: 'q'.repeat(129) },
			'Error: query is too long (128 bytes at most). Nothing was changed.',
		],
		[
			{ label: 'l'.repeat(97) },
			'Error: label is too long (96 bytes at most). Nothing was changed.',
		],
	])('refuses list_issues %j', async (args, text) => {
		expect(await tool('list_issues', args)).toBe(text);
	});

	it.each([
		[{ team: 'NOPE' }, 'Team'],
		[{ assignee: 'nobody' }, 'User'],
		[{ creator: 'nobody' }, 'User'],
		[{ project: 'Launch' }, 'Project'],
	])('reports a reference that this Gym does not have for list_issues %j', async (args, type) => {
		expect(await tool('list_issues', args)).toMatchObject({
			message: `Could not find referenced ${type}.`,
		});
	});
});
