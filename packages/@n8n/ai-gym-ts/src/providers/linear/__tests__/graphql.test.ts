import {
	createAiGym,
	type Gym,
	type GymResponse,
	type RequestHandler,
	type Tenant,
} from '../../../index';

interface GqlBody {
	data?: Record<string, Record<string, unknown>>;
	errors?: Array<{ message: string; extensions: { code: string } }>;
}

const bodyOf = (reply: GymResponse | undefined) => reply?.body as GqlBody;

// The documents of the n8n Linear node (`nodes/Linear/Queries.ts`), in short.
const TEAMS = `query Teams ($first: Int, $after: String){
	teams (first: $first, after: $after){ nodes { id name } pageInfo { hasNextPage endCursor } }}`;
const STATES = `query States ($first: Int, $after: String, $filter: WorkflowStateFilter){
	workflowStates (first: $first, after: $after, filter: $filter){ nodes { id name } }}`;
const CREATE = `mutation IssueCreate ($title: String!, $teamId: String!, $description: String,
	$assigneeId: String, $priorityId: Int, $stateId: String){
	issueCreate(input: { title: $title description: $description teamId: $teamId
		assigneeId: $assigneeId priority: $priorityId stateId: $stateId }) {
		success issue { id, identifier, title, priority archivedAt assignee { id } state { id name }
			createdAt creator { id displayName email } team { id name } description dueDate cycle { id } }
	}}`;
const GET =
	'query Issue($issueId: String!) { issue(id: $issueId) { id, identifier, title, state { name } } }';
const UPDATE = `mutation IssueUpdate ($issueId: String!, $title: String, $stateId: String){
	issueUpdate(id: $issueId, input: { title: $title stateId: $stateId }) { success issue { id title state { name } } }}`;
const ISSUES = `query Issue ($first: Int, $after: String){
	issues (first: $first, after: $after){ nodes { identifier } pageInfo { hasNextPage endCursor } }}`;
const COMMENT = `mutation CommentCreate ($issueId: String!, $body: String!, $parentId: String) {
	commentCreate(input: {issueId: $issueId, body: $body, parentId: $parentId}) { success comment { id } } }`;
// The documents of version 2 of the node (`nodes/Linear/v2/methods.ts` and `engine.ts`), in short.
const LABELS = `query Load($first: Int, $after: String) {
	issueLabels(first: $first, after: $after) { nodes { id name } pageInfo { hasNextPage endCursor } } }`;
const LABELLED = 'success issue { title labels(first: 25) { nodes { id name color } } }';
const CREATE_V2 = `mutation Mutate($input: IssueCreateInput!) { issueCreate(input: $input) { ${LABELLED} } }`;
const UPDATE_V2 = `mutation Mutate($id: String!, $input: IssueUpdateInput!) {
	issueUpdate(id: $id, input: $input) { ${LABELLED} } }`;
const GET_V2 =
	'query Get($id: String!) { issue(id: $id) { title labels(first: 25) { nodes { id name color } } } }';
const GET_MANY_V2 = `query GetMany($first: Int, $after: String, $filter: IssueFilter) {
	issues(first: $first, after: $after, filter: $filter) {
		nodes { title labels(first: 25) { nodes { id name color } } } pageInfo { hasNextPage endCursor } } }`;
const DELETE = 'mutation IssueDelete ($issueId: String!) { issueDelete(id: $issueId) { success } }';

describe('Linear GraphQL API', () => {
	let gym: Gym;
	let call: RequestHandler;
	let token: string;
	let tenant: Tenant;

	beforeEach(async () => {
		gym = await createAiGym();
		tenant = await gym.createTenant({ id: 'linear-graphql' });
		({ token } = await tenant.mintCredential('linear'));
		call = tenant.requestHandler({ services: ['linear'] });
	});

	afterEach(() => gym.close());

	const gql = async (
		query: string,
		variables?: Record<string, unknown>,
		auth = `Bearer ${token}`,
	) =>
		await call({
			method: 'POST',
			url: 'https://api.linear.app/graphql',
			headers: { authorization: auth, 'content-type': 'application/json' },
			body: { query, ...(variables ? { variables } : {}) },
		});

	it('mints a credential with no type field, which names the sign-in type', async () => {
		const credential = await tenant.mintCredential('linear');

		expect(credential).not.toHaveProperty('type');
		expect(credential).toMatchObject({ service: 'linear', apiKey: credential.token });
	});

	const teamId = async () => {
		const teams = bodyOf(await gql(TEAMS, { first: 50, after: null })).data?.teams as {
			nodes: Array<{ id: string }>;
		};
		return teams.nodes[0].id;
	};

	it('lists the teams and the states of a team, with the fields that the node asks for', async () => {
		const teams = await gql(TEAMS, { first: 50, after: null });

		expect(teams?.statusCode).toBe(200);
		expect(teams?.headers['content-type']).toBe('application/json; charset=utf-8');
		expect(bodyOf(teams).data).toEqual({
			teams: {
				nodes: [{ id: expect.any(String), name: 'Engineering' }],
				pageInfo: { hasNextPage: false, endCursor: Buffer.from('c:1').toString('base64') },
			},
		});
		const states = await gql(STATES, { filter: { team: { id: { eq: await teamId() } } } });
		const nodes = (bodyOf(states).data?.workflowStates.nodes ?? []) as Array<{ name: string }>;
		// A state is always whole, with its team, as in the reference Gym.
		expect(nodes.map((state) => state.name)).toEqual([
			'Canceled',
			'Done',
			'In Progress',
			'Todo',
			'Backlog',
		]);
		expect(nodes[0]).toMatchObject({ type: 'canceled', position: 4, team: { key: 'ENG' } });
	});

	it('lists the labels of the workspace for the Labels setting, with the fields that the node asks for', async () => {
		const list = await gql(LABELS, { first: 250, after: null });

		expect(list?.statusCode).toBe(200);
		expect(bodyOf(list).data).toEqual({
			issueLabels: {
				nodes: [{ id: expect.any(String), name: 'Bug' }],
				pageInfo: { hasNextPage: false, endCursor: Buffer.from('c:1').toString('base64') },
			},
		});
		const whole = await gql('{ issueLabels { nodes { name color updatedAt team { id name } } } }');
		expect(bodyOf(whole).data?.issueLabels.nodes).toEqual([
			{ name: 'Bug', color: '#eb5757', updatedAt: '2026-09-30T07:00:00.000Z', team: null },
		]);
		const ofTeam = await gql(
			'query ($f: IssueLabelFilter) { issueLabels(filter: $f) { nodes { id } } }',
			{ f: { team: { id: { eq: await teamId() } } } },
		);
		expect(bodyOf(ofTeam).data?.issueLabels.nodes).toEqual([]);
	});

	it('sets the labels of an issue, keeps them on another update, and removes them', async () => {
		const labels = bodyOf(await gql(LABELS, { first: 250 })).data?.issueLabels.nodes as Array<{
			id: string;
		}>;
		const bug = { id: labels[0].id, name: 'Bug', color: '#eb5757' };
		const labelsOf = async () => bodyOf(await gql(GET_V2, { id: 'ENG-1' })).data?.issue.labels;

		const created = await gql(CREATE_V2, {
			input: { title: 'Labelled', teamId: await teamId(), labelIds: [bug.id, bug.id] },
		});
		expect(bodyOf(created).data?.issueCreate.issue).toMatchObject({
			labels: { nodes: [bug] },
		});

		const renamed = await gql(UPDATE_V2, { id: 'ENG-1', input: { title: 'Renamed' } });
		expect(bodyOf(renamed).data?.issueUpdate.issue).toMatchObject({
			title: 'Renamed',
			labels: { nodes: [bug] },
		});
		expect(await labelsOf()).toMatchObject({ nodes: [bug] });

		await gql(UPDATE_V2, { id: 'ENG-1', input: { labelIds: [] } });
		expect(await labelsOf()).toEqual({ nodes: [] });
		await gql(UPDATE_V2, { id: 'ENG-1', input: { labelIds: [bug.id] } });
		expect(await labelsOf()).toMatchObject({ nodes: [bug] });
	});

	it('refuses an unknown label, and changes nothing', async () => {
		const team = await teamId();
		const input = { title: 'Labelled', teamId: team, labelIds: ['nope'] };
		const refused = await gql(CREATE_V2, { input });
		expect(bodyOf(refused).errors?.[0]?.message).toBe('Entity not found: IssueLabel');
		expect(bodyOf(await gql(ISSUES, { first: 1 })).data?.issues.nodes).toEqual([]);

		await gql(CREATE_V2, { input: { title: 'Stays', teamId: team } });
		const update = await gql(UPDATE_V2, { id: 'ENG-1', input: { title: 'x', labelIds: ['nope'] } });
		expect(bodyOf(update).errors?.[0]?.message).toBe('Entity not found: IssueLabel');
		expect(bodyOf(await gql(GET_V2, { id: 'ENG-1' })).data?.issue).toMatchObject({
			title: 'Stays',
		});
	});

	describe('Get Many comments and attachments, as version 2 of the node lists them', () => {
		const COMMENT_FIELDS =
			'id body url createdAt updatedAt user { id displayName email } issue { id identifier title }';
		const LISTS = {
			comments: COMMENT_FIELDS,
			attachments: 'id url title subtitle createdAt updatedAt issue { id identifier title }',
		};
		const LINK = `mutation AttachmentLinkURL($url: String!, $issueId: String!) {
	attachmentLinkURL(url: $url, issueId: $issueId) { success } }`;

		const list = async (
			field: keyof typeof LISTS,
			parentId: string,
			page: { first: number; after?: unknown } = { first: 250 },
		) => {
			const reply = await gql(
				`query GetMany($first: Int, $after: String, $parentId: String!) { issue(id: $parentId) {
	${field}(first: $first, after: $after) { nodes { ${LISTS[field]} } pageInfo { hasNextPage endCursor } } } }`,
				{ after: null, ...page, parentId },
			);
			return bodyOf(reply).data?.issue[field] as {
				nodes: Array<Record<string, unknown>>;
				pageInfo: { hasNextPage: boolean; endCursor: string | null };
			};
		};

		beforeEach(async () => {
			const team = await teamId();
			for (const title of ['Talked about', 'Quiet']) {
				await gql(CREATE_V2, { input: { title, teamId: team } });
			}
		});

		it('gives the comments of the issue, the newest first, with the fields that the node asks for', async () => {
			const created = await gql(
				`mutation Mutate($input: CommentCreateInput!) {
	commentCreate(input: $input) { success comment { ${COMMENT_FIELDS} } } }`,
				{ input: { issueId: 'ENG-1', body: 'first' } },
			);
			await gql(COMMENT, { issueId: 'ENG-1', body: 'second' });
			await gql(COMMENT, { issueId: 'ENG-2', body: 'on another issue' });

			const { nodes, pageInfo } = await list('comments', 'ENG-1');

			expect(nodes.map((comment) => comment.body)).toEqual(['second', 'first']);
			const id = String(nodes[1].id);
			expect(nodes[1]).toMatchObject({
				url: `https://linear.app/acme/issue/ENG-1/talked-about#comment-${id.slice(0, 8)}`,
				user: { displayName: 'Mia Ops' },
				issue: { id: expect.any(String), identifier: 'ENG-1', title: 'Talked about' },
			});
			expect(nodes[1].updatedAt).toBe(nodes[1].createdAt);
			// The reply to the create has the same record.
			expect(bodyOf(created).data?.commentCreate.comment).toEqual(nodes[1]);
			expect(pageInfo).toEqual({ hasNextPage: false, endCursor: expect.any(String) });
		});

		it('gives the attachments of the issue, the newest first, with the fields that the node asks for', async () => {
			await gql(LINK, { issueId: 'ENG-1', url: 'https://example.com/1' });
			await gql(LINK, { issueId: 'ENG-1', url: 'https://example.com/2' });
			await gql(LINK, { issueId: 'ENG-2', url: 'https://example.com/3' });

			const { nodes } = await list('attachments', 'ENG-1');

			expect(nodes.map((attachment) => attachment.url)).toEqual([
				'https://example.com/2',
				'https://example.com/1',
			]);
			expect(nodes[0]).toMatchObject({
				title: 'https://example.com/2',
				subtitle: null,
				issue: { identifier: 'ENG-1', title: 'Talked about' },
			});
			expect(nodes[0].createdAt).toEqual(expect.stringMatching(/Z$/));
			expect(nodes[0].updatedAt).toBe(nodes[0].createdAt);
		});

		it('pages over the comments of the issue, and gives an empty page for an issue without any', async () => {
			for (const body of ['one', 'two', 'three']) {
				await gql(COMMENT, { issueId: 'ENG-1', body });
				await gql(COMMENT, { issueId: 'ENG-2', body: `not ${body}` });
			}

			const first = await list('comments', 'ENG-1', { first: 2 });
			expect(first.nodes.map((comment) => comment.body)).toEqual(['three', 'two']);
			expect(first.pageInfo.hasNextPage).toBe(true);
			const last = await list('comments', 'ENG-1', { first: 2, after: first.pageInfo.endCursor });
			expect(last.nodes.map((comment) => comment.body)).toEqual(['one']);
			expect(last.pageInfo.hasNextPage).toBe(false);

			expect(await list('attachments', 'ENG-1')).toEqual({
				nodes: [],
				pageInfo: { hasNextPage: false, endCursor: null },
			});
		});
	});

	// TRUST-1701
	it('preserves a 600-character description when it creates an issue', async () => {
		const description = 'x'.repeat(600);
		const created = await gql(CREATE, { title: 'Fix login', teamId: await teamId(), description });
		expect(bodyOf(created).data?.issueCreate.success).toBe(true);

		const read = await gql('{ issue(id: "ENG-1") { description } }');
		expect(bodyOf(read).data?.issue.description).toBe(description);
	});

	it('saves issue text at the byte limits on create and update', async () => {
		const title = 'é'.repeat(256);
		const description = 'é'.repeat(8192);
		const created = await gql(CREATE, { teamId: await teamId(), title, description });
		expect(bodyOf(created).data?.issueCreate.issue).toMatchObject({ title, description });

		const input = { title: 'a'.repeat(512), description: 'b'.repeat(16_384) };
		const updated = await gql(UPDATE_V2, { id: 'ENG-1', input });
		expect(bodyOf(updated).data?.issueUpdate.success).toBe(true);
		const read = await gql('{ issue(id: "ENG-1") { title description } }');
		expect(bodyOf(read).data?.issue).toMatchObject(input);
	});

	it.each([
		['title', 512],
		['description', 16_384],
	] as const)(
		'rejects an oversized %s without creating or changing an issue',
		async (field, limit) => {
			const input = { title: 'New', description: 'New', [field]: 'é'.repeat(limit / 2) + 'x' };
			const error = {
				message: `${field} is too long (${limit} bytes at most)`,
				extensions: { code: 'BAD_USER_INPUT' },
			};
			const team = await teamId();
			const created = await gql(CREATE, { teamId: team, ...input });
			expect(bodyOf(created).errors?.[0]).toMatchObject(error);
			expect((await tenant.state('linear')).issues).toEqual([]);

			await gql(CREATE, { teamId: team, title: 'Old', description: 'Old' });
			const updated = await gql(UPDATE_V2, { id: 'ENG-1', input });
			expect(bodyOf(updated).errors?.[0]).toMatchObject(error);
			const read = await gql('{ issue(id: "ENG-1") { title description } }');
			expect(bodyOf(read).data?.issue).toMatchObject({ title: 'Old', description: 'Old' });
		},
	);

	it('counts the decoded bytes of an inline block string on create', async () => {
		const text = 'é'.repeat(8189);
		const created = await gql(
			`mutation { issueCreate(input: {
				description: """\r\n  ${text}\r\n    \\"""\r\n  """
				title: "Discuss", teamId: "${await teamId()}"
			}) { success } }`,
		);

		expect(bodyOf(created).data?.issueCreate.success).toBe(true);
		const read = await gql('{ issue(id: "ENG-1") { description } }');
		expect(bodyOf(read).data?.issue.description).toBe(`${text}\n  """`);
	});

	it('rejects an oversized block string without replacing the saved description', async () => {
		await gql(CREATE, { teamId: await teamId(), title: 'Discuss', description: 'Original' });
		const updated = await gql(
			`mutation { issueUpdate(id: "ENG-1", input: { description: """${'x'.repeat(16_385)}""" }) { success } }`,
		);

		expect(bodyOf(updated).errors?.[0]).toMatchObject({
			message: 'description is too long (16384 bytes at most)',
			extensions: { code: 'BAD_USER_INPUT' },
		});
		const read = await gql('{ issue(id: "ENG-1") { description } }');
		expect(bodyOf(read).data?.issue.description).toBe('Original');
	});

	it('saves an inline comment at the byte limit and rejects one extra byte', async () => {
		await gql(CREATE, { teamId: await teamId(), title: 'Discuss' });
		const body = 'é'.repeat(8192);
		const created = await gql(
			`mutation { commentCreate(input: { issueId: "ENG-1", body: "${body}" }) { success } }`,
		);
		expect(bodyOf(created).data?.commentCreate.success).toBe(true);

		const refused = await gql(COMMENT, { issueId: 'ENG-1', body: body + 'x' });
		expect(bodyOf(refused).errors?.[0]).toMatchObject({
			message: 'body is too long (16384 bytes at most)',
			extensions: { code: 'BAD_USER_INPUT' },
		});
		expect((await tenant.state('linear')).comments).toMatchObject([{ body }]);
	});

	it('creates, reads, updates, lists, comments on and deletes an issue as the node does', async () => {
		const created = await gql(CREATE, {
			title: 'Fix login',
			teamId: await teamId(),
			description: 'desc',
			priorityId: 2,
		});
		const issue = bodyOf(created).data?.issueCreate.issue as Record<string, unknown>;
		expect(bodyOf(created).data?.issueCreate.success).toBe(true);
		expect(issue).toMatchObject({
			identifier: 'ENG-1',
			title: 'Fix login',
			priority: 2,
			archivedAt: null,
			assignee: null,
			state: { name: 'Backlog', type: 'backlog' },
			creator: { displayName: 'Mia Ops', email: 'mia@acme.test' },
			team: { name: 'Engineering', key: 'ENG' },
			description: 'desc',
			dueDate: null,
			cycle: null,
		});

		const read = await gql(GET, { issueId: 'ENG-1' });
		expect(bodyOf(read).data?.issue).toEqual({
			id: issue.id,
			identifier: 'ENG-1',
			title: 'Fix login',
			state: { id: expect.any(String), name: 'Backlog', type: 'backlog', color: '#bec2c8' },
		});

		const updated = await gql(UPDATE, { issueId: issue.id, title: 'Fixed login' });
		expect(bodyOf(updated).data?.issueUpdate).toMatchObject({
			success: true,
			issue: { title: 'Fixed login', state: { name: 'Backlog' } },
		});

		await gql(CREATE, { title: 'Second', teamId: await teamId() });
		const page = await gql(ISSUES, { first: 1, after: null });
		expect(bodyOf(page).data?.issues).toEqual({
			nodes: [{ identifier: 'ENG-2' }],
			pageInfo: { hasNextPage: true, endCursor: Buffer.from('c:1').toString('base64') },
		});
		const next = await gql(ISSUES, { first: 1, after: Buffer.from('c:1').toString('base64') });
		expect(bodyOf(next).data?.issues.nodes).toEqual([{ identifier: 'ENG-1' }]);

		const comment = await gql(COMMENT, { issueId: issue.id, body: 'hello' });
		expect(bodyOf(comment).data?.commentCreate).toMatchObject({
			success: true,
			comment: { body: 'hello', issueId: issue.id, user: { name: 'Mia Ops' } },
		});

		expect(bodyOf(await gql(DELETE, { issueId: issue.id })).data).toEqual({
			issueDelete: { success: true },
		});
		expect(bodyOf(await gql(GET, { issueId: issue.id })).errors?.[0]).toMatchObject({
			message: 'Entity not found: Issue',
			extensions: { code: 'ENTITY_NOT_FOUND' },
		});
	});

	it.each([
		[CREATE, { title: 'x' }, 400, 'teamId is required'],
		[CREATE, { teamId: 't' }, 400, 'title is required'],
		[CREATE, { title: 'x', teamId: 'nope' }, 200, 'Entity not found: Team'],
		[GET, {}, 400, 'Missing id'],
		['{ nope }', undefined, 400, 'Cannot query field on type Query'],
		['{ constructor { nodes { id } } }', undefined, 400, 'Cannot query field on type Query'],
		['{ toString { nodes { id } } }', undefined, 400, 'Cannot query field on type Query'],
		['mutation { nope }', undefined, 400, 'Cannot query field on type Mutation'],
		['{ attachmentCreate { success } }', undefined, 400, 'Cannot query field on type Query'],
		['mutation { document { id } }', undefined, 400, 'Cannot query field on type Mutation'],
		['subscription { x }', undefined, 400, 'Failed to parse GraphQL document'],
	])('answers %s %j with %i %s', async (query, variables, status, message) => {
		const reply = await gql(query, variables);

		expect(reply?.statusCode).toBe(status);
		expect(bodyOf(reply).errors?.[0]?.message).toBe(message);
	});

	it('updates an issue only with a known team and a state of that team', async () => {
		const MOVE = `mutation ($issueId: String!, $teamId: String, $stateId: String){
	issueUpdate(id: $issueId, input: { teamId: $teamId stateId: $stateId }) { success issue { title } }}`;
		const team = await teamId();
		await gql(CREATE, { title: 'Stays', teamId: team });
		const error = async (variables: Record<string, unknown>) =>
			bodyOf(await gql(MOVE, { issueId: 'ENG-1', ...variables })).errors?.[0]?.message;

		expect(await error({ teamId: 'nope' })).toBe('Entity not found: Team');
		expect(await error({ stateId: 'nope' })).toBe('Entity not found: WorkflowState');
		expect(await error({ teamId: team })).toBeUndefined();
		const issue = bodyOf(await gql(GET, { issueId: 'ENG-1' })).data?.issue;
		expect(issue).toMatchObject({
			identifier: 'ENG-1',
			title: 'Stays',
			state: { name: 'Backlog' },
		});
	});

	it.each([
		'{ projects { nodes { id } } }',
		'{ organization { id } }',
		'{ comments { nodes { id } } }',
		// Get Many issue relations and customer needs, as the node reads them.
		'{ issueRelations { nodes { id } } }',
		'{ customerNeeds { nodes { id } } }',
		'{ searchIssues(term: "login") { nodes { id } } }',
		'{ documents { nodes { id } } }',
		'mutation { attachmentCreate(input: {issueId: "i", title: "Link", url: "https://example.org"}) { success } }',
		'mutation { issueLabelUpdate(id: "l1", input: {name: "Bug"}) { success } }',
		// Linear uses the same field to read a project update and to update a project.
		'{ projectUpdate(id: "p1") { id } }',
		'mutation { projectUpdate(id: "p1", input: {name: "App"}) { success } }',
		'mutation { issueArchive(id: "ENG-1") { success } }',
	])('answers 501 for a field of Linear that it does not serve: %s', async (query) => {
		expect((await gql(query))?.statusCode).toBe(501);
	});

	it('filters issues by team and state, and answers 501 for another filter', async () => {
		await gql(CREATE, { title: 'In the backlog', teamId: await teamId() });
		const byState = async (type: string) =>
			await gql('query ($f: IssueFilter) { issues(filter: $f) { nodes { identifier } } }', {
				f: { team: { key: { eq: 'eng' } }, state: { type: { eq: type } } },
			});

		expect(bodyOf(await byState('backlog')).data?.issues.nodes).toEqual([{ identifier: 'ENG-1' }]);
		expect(bodyOf(await byState('started')).data?.issues.nodes).toEqual([]);

		const labels = await gql(
			'{ issues(filter: { labels: { name: { eq: "Bug" } } }) { nodes { id } } }',
		);
		expect(labels?.statusCode).toBe(501);
		expect(JSON.stringify(labels?.body)).toContain('issues filter labels.name');
	});

	describe('the filters of Get Many in version 2 of the node', () => {
		let team: string;
		let bug: string;

		const firstId = async (field: string) => {
			const list = bodyOf(await gql(`{ ${field} { nodes { id } } }`)).data?.[field];
			return ((list?.nodes ?? []) as Array<{ id: string }>)[0].id;
		};
		const titles = async (filter: Record<string, unknown>, first = 100) => {
			const reply = await gql(GET_MANY_V2, { first, after: null, filter });
			expect(reply?.statusCode).toBe(200);
			const nodes = bodyOf(reply).data?.issues.nodes as Array<{ title: string }>;
			return nodes.map((issue) => issue.title);
		};
		const anyOf = (...ids: string[]) => ({ labels: { some: { id: { in: ids } } } });

		beforeEach(async () => {
			[team, bug] = [await teamId(), await firstId('issueLabels')];
			for (const input of [{ title: 'Bug 1', labelIds: [bug] }, { title: 'Plain' }]) {
				await gql(CREATE_V2, { input: { ...input, teamId: team } });
			}
		});

		it('gives the issues with any of the labels, and no issue for a label that none has', async () => {
			expect(await titles(anyOf(bug))).toEqual(['Bug 1']);
			// Any, not all: no issue has the second label.
			expect(await titles(anyOf('other-label', bug))).toEqual(['Bug 1']);
			expect(await titles(anyOf('other-label'))).toEqual([]);
			expect(await titles(anyOf())).toEqual([]);
			expect(await titles({})).toEqual(['Plain', 'Bug 1']);
			const literal = await gql(
				'query ($id: ID!) { issues(filter: { labels: { some: { id: { in: [$id] } } } }) { nodes { title } } }',
				{ id: bug },
			);
			expect(bodyOf(literal).data?.issues.nodes).toEqual([{ title: 'Bug 1' }]);
		});

		it('needs the label and the other filters together, and pages over the matches only', async () => {
			expect(await titles({ ...anyOf(bug), team: { id: { eq: team } } })).toEqual(['Bug 1']);
			expect(await titles({ ...anyOf(bug), team: { id: { eq: 'other-team' } } })).toEqual([]);

			await gql(CREATE_V2, { input: { title: 'Bug 2', teamId: team, labelIds: [bug] } });
			await gql(CREATE_V2, { input: { title: 'Plain 2', teamId: team } });
			const page = await gql(GET_MANY_V2, { first: 1, after: null, filter: anyOf(bug) });
			const { nodes, pageInfo } = bodyOf(page).data?.issues ?? {};
			expect(nodes).toMatchObject([{ title: 'Bug 2' }]);
			const { hasNextPage, endCursor } = pageInfo as Record<string, unknown>;
			expect(hasNextPage).toBe(true);
			const next = await gql(GET_MANY_V2, { first: 1, after: endCursor, filter: anyOf(bug) });
			expect(bodyOf(next).data?.issues).toMatchObject({
				nodes: [{ title: 'Bug 1' }],
				pageInfo: { hasNextPage: false },
			});
		});

		it('gives no issue for an empty ID, also when an issue has no state or assignee', async () => {
			await gql(CREATE_V2, { input: { title: 'No state', teamId: team, stateId: '' } });

			for (const field of ['team', 'state', 'assignee']) {
				expect(await titles({ [field]: { id: { eq: '' } } })).toEqual([]);
			}
			expect(await titles(anyOf(''))).toEqual([]);
		});

		it('filters by the state and by the assignee', async () => {
			// The newest state of the list: Canceled.
			const [stateId, assigneeId] = [await firstId('workflowStates'), await firstId('users')];
			await gql(CREATE_V2, { input: { title: 'Mine', teamId: team, stateId, assigneeId } });

			expect(await titles({ state: { id: { eq: stateId } } })).toEqual(['Mine']);
			expect(await titles({ assignee: { id: { eq: assigneeId } } })).toEqual(['Mine']);
			expect(await titles({ assignee: { id: { eq: assigneeId } }, ...anyOf(bug) })).toEqual([]);
		});
	});

	it.each([
		['issues', { state: { name: { eq: 'Done' } } }, 'state.name'],
		['issues', { team: { key: { neq: 'ENG' } } }, 'team.key.neq'],
		['issues', { team: 'ENG' }, 'team'],
		['issues', { state: { type: 'started' } }, 'state.type'],
		['issues', { labels: { every: { id: { in: ['x'] } } } }, 'labels.every'],
		['issues', { labels: { some: { name: { eq: 'Bug' } } } }, 'labels.some.name'],
		['issues', { labels: { some: { id: { nin: ['x'] } } } }, 'labels.some.id.nin'],
		['issues', { labels: { some: { id: { in: ['x'], nin: ['y'] } } } }, 'labels.some.id.nin'],
		['issues', { labels: { some: {} } }, 'labels.some'],
		['issues', { labels: { some: 'x' } }, 'labels.some'],
		['issues', { and: [{ labels: { some: { id: { in: ['x'] } } } }] }, 'and'],
		['issues', { priority: { eq: 1 } }, 'priority'],
		['issues', { team: { id: { eq: 5 } } }, 'team.id.eq'],
		['issues', { team: { id: { eq: 'x'.repeat(129) } } }, 'team.id.eq'],
		['issues', 'labels', 'value'],
		['workflowStates', { team: { name: { eq: 'Engineering' } } }, 'team.name'],
		['workflowStates', { type: { eq: 'started' } }, 'type'],
		['users', { active: { eq: true } }, 'active'],
	])('answers 501 for the %s filter %j, which it does not read', async (field, filter, unread) => {
		const reply = await gql(`query ($f: Filter) { ${field}(filter: $f) { nodes { id } } }`, {
			f: filter,
		});

		expect(reply?.statusCode).toBe(501);
		expect(JSON.stringify(reply?.body)).toContain(`${field} filter ${unread} yet`);
	});

	it.each([
		{ team: null },
		{ team: { key: null }, state: null },
		{ team: { key: { eq: null } } },
		{ state: { type: null } },
		{ labels: null },
	])('reads the null branches of the issues filter %j as no filter', async (filter) => {
		await gql(CREATE, { title: 'Any', teamId: await teamId() });

		const reply = await gql('query ($f: IssueFilter) { issues(filter: $f) { nodes { id } } }', {
			f: filter,
		});

		expect(reply?.statusCode).toBe(200);
		expect(bodyOf(reply).data?.issues.nodes).toHaveLength(1);
	});

	it.each([
		{ team: { name: { eq: '' } } },
		{ team: { key: { eq: '' } } },
		{ state: { type: { eq: '' } } },
	])(
		'reads an empty value in the issues filter %j as a value that matches nothing',
		async (filter) => {
			await gql(CREATE, { title: 'Any', teamId: await teamId() });

			const reply = await gql('query ($f: IssueFilter) { issues(filter: $f) { nodes { id } } }', {
				f: filter,
			});

			expect(reply?.statusCode).toBe(200);
			expect(bodyOf(reply).data?.issues.nodes).toEqual([]);
		},
	);

	it('answers 501 for a null branch that it does not read', async () => {
		const reply = await gql('{ issues(filter: { priority: null }) { nodes { id } } }');

		expect(reply?.statusCode).toBe(501);
	});

	it('reads the team filter of a list, and a filter variable that is null', async () => {
		const states = await gql(STATES, {
			filter: { team: { id: { eqIgnoreCase: await teamId() } } },
		});
		expect(bodyOf(states).data?.workflowStates.nodes).toHaveLength(5);
		const none = await gql(STATES, { filter: { team: { id: { eq: 'nope' } } } });
		expect(bodyOf(none).data?.workflowStates.nodes).toEqual([]);
		expect(bodyOf(await gql(STATES, { filter: null })).data?.workflowStates.nodes).toHaveLength(5);
	});

	it('keeps the comment that a reply answers', async () => {
		const idOf = (reply: GymResponse | undefined, field: string, key: string) => {
			const payload = bodyOf(reply).data?.[field]?.[key];
			return (payload as { id: string } | undefined)?.id;
		};
		const created = await gql(CREATE, { title: 'Discussed', teamId: await teamId() });
		const issueId = idOf(created, 'issueCreate', 'issue');
		const first = await gql(COMMENT, { issueId, body: 'first' });
		const parentId = idOf(first, 'commentCreate', 'comment');

		await gql(COMMENT, { issueId, body: 'reply', parentId });

		const { comments } = await tenant.state('linear');
		expect(comments).toEqual([
			expect.objectContaining({ body: 'first', parentId: '' }),
			expect.objectContaining({ body: 'reply', parentId }),
		]);
	});

	it('refuses a token that the tenant did not mint, and accepts one without `Bearer`', async () => {
		expect((await gql('{ viewer { id } }', undefined, 'lin_api_made_up'))?.statusCode).toBe(401);
		expect(bodyOf(await gql('{ viewer { id name } }', undefined, token)).data).toEqual({
			viewer: { id: expect.any(String), name: 'Mia Ops' },
		});
	});
});
