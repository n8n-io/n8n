import { createAiGym, type Gym, type GymResponse, type RequestHandler } from '../../../index';
import { LINEAR_NODE_QUERIES as Q } from '../node-queries';

interface RpcBody {
	result?: { content?: Array<{ type: string; text: string }>; isError?: boolean };
}

const rpcOf = (reply: GymResponse | undefined) => reply?.body as RpcBody;

function toolOutput(reply: GymResponse | undefined): unknown {
	const text = rpcOf(reply).result?.content?.[0]?.text ?? '';
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

describe('Linear MCP save_issue', () => {
	let gym: Gym;
	let call: RequestHandler;
	let token: string;

	beforeEach(async () => {
		gym = await createAiGym({ enabledProviders: ['linear'] });
		const tenant = await gym.createTenant({ id: 'linear-save' });
		({ token } = await tenant.mintCredential('linear'));
		call = tenant.requestHandler({ services: ['linear'] });
	});

	afterEach(() => gym.close());

	const tool = async (name: string, args: Record<string, unknown> = {}) =>
		await call({
			method: 'POST',
			url: 'https://mcp.linear.app/mcp',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
		});

	const save = async (args: Record<string, unknown>) => toolOutput(await tool('save_issue', args));

	it('creates an issue that a later read, and the Linear node, return', async () => {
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
		const node = await call({
			method: 'POST',
			url: 'https://api.linear.app/graphql',
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
			body: { query: Q.getIssue, variables: { issueId: 'ENG-1' } },
		});
		expect(node?.body).toMatchObject({
			data: { issue: { identifier: 'ENG-1', title: 'Fix the login page' } },
		});
	});

	it('updates the state of an issue, and numbers issues in order', async () => {
		await save({ team: 'ENG', title: 'Ship it' });
		await save({ team: 'ENG', title: 'Second' });

		expect(await save({ id: 'ENG-1', state: 'Done' })).toMatchObject({
			id: 'ENG-1',
			status: 'Done',
			statusType: 'completed',
		});
		expect(toolOutput(await tool('list_issues', { state: 'completed' }))).toMatchObject({
			issues: [{ id: 'ENG-1' }],
		});
		await save({ id: 'ENG-1', title: 'Ship it, edited' });
		expect(toolOutput(await tool('list_issues', { team: 'ENG' }))).toMatchObject({
			issues: [{ id: 'ENG-2' }, { id: 'ENG-1', title: 'Ship it, edited' }],
		});
	});

	it('sets, adds and removes the labels of an issue, and filters by label', async () => {
		expect(
			await save({
				team: 'ENG',
				title: 'Labelled',
				labels: ['bug'],
				assignee: 'me',
				priority: 1,
				state: 'started',
			}),
		).toMatchObject({
			id: 'ENG-1',
			labels: ['Bug'],
			assignee: 'Mia Ops',
			priority: { value: 1, name: 'Urgent' },
			status: 'In Progress',
		});
		expect(toolOutput(await tool('list_issues', { label: 'BUG' }))).toMatchObject({
			issues: [{ id: 'ENG-1' }],
		});
		expect(await save({ id: 'ENG-1', addLabels: ['Bug'], removeLabels: ['Bug'] })).toMatchObject({
			labels: [],
		});
		expect(await save({ id: 'ENG-1', addLabels: ['Bug'] })).toMatchObject({ labels: ['Bug'] });
		expect(await save({ id: 'ENG-1', labels: [] })).toMatchObject({ labels: [] });
	});

	it('refuses labels with addLabels or removeLabels, and changes nothing', async () => {
		await save({ team: 'ENG', title: 'Labelled', labels: ['Bug'] });

		for (const args of [
			{ labels: ['Bug'], removeLabels: ['Bug'] },
			{ labels: [], addLabels: ['Bug'] },
		]) {
			expect(await save({ id: 'ENG-1', ...args })).toBe(
				'Error: labels cannot be combined with addLabels or removeLabels. Nothing was changed.',
			);
		}
		expect(toolOutput(await tool('get_issue', { id: 'ENG-1' }))).toMatchObject({
			labels: ['Bug'],
		});
	});

	it('reads arguments as the reference Gym reads them', async () => {
		await save({ team: 'ENG', title: 'Typed', priority: 3, dueDate: '2026-01-01' });

		// A priority that is not a whole number, and a due date that is not a string.
		expect(await save({ id: 'ENG-1', priority: 2.5, dueDate: 5 })).toMatchObject({
			priority: { value: 3 },
			dueDate: null,
		});
		// A team on an update moves the issue; the same team needs no state.
		expect(await save({ id: 'ENG-1', team: 'Engineering' })).toMatchObject({
			team: 'Engineering',
		});
		expect(await save({ id: 'ENG-1', assignee: 'me' })).toMatchObject({ assignee: 'Mia Ops' });
		expect(await save({ id: 'ENG-1', assignee: null })).not.toHaveProperty('assignee');
	});

	it('reads back 600 characters and saves issue text at the byte limits', async () => {
		const description = 'x'.repeat(600);
		await save({ team: 'ENG', title: 'Long', description });
		expect(toolOutput(await tool('get_issue', { id: 'ENG-1' }))).toMatchObject({ description });

		const input = { title: 'é'.repeat(256), description: 'é'.repeat(8192) };
		await save({ id: 'ENG-1', ...input });
		expect(toolOutput(await tool('get_issue', { id: 'ENG-1' }))).toMatchObject(input);
	});

	it.each([
		['title', 512],
		['description', 16_384],
	] as const)('refuses an oversized %s on create and update', async (field, limit) => {
		const input = { title: 'New', description: 'New', [field]: 'é'.repeat(limit / 2) + 'x' };
		const error = `Error: ${field} is too long (${limit} bytes at most). Nothing was changed.`;
		expect(await save({ team: 'ENG', ...input })).toBe(error);
		expect(await save({ team: 'ENG', title: 'Old' })).toMatchObject({ id: 'ENG-1' });
		expect(await save({ id: 'ENG-1', ...input })).toBe(error);
		expect(toolOutput(await tool('get_issue', { id: 'ENG-1' }))).toMatchObject({
			title: 'Old',
			description: null,
		});
	});

	it.each([
		[{ team: 'ENG', estimate: 1 }, 'estimate'],
		[{ team: 'ENG', title: 'x', patch: [] }, 'patch'],
		[{ team: 'ENG', template: 't', estimate: 2, cycle: 'c' }, 'cycle'],
	])('refuses %j as the reference Gym does', async (args, key) => {
		expect(rpcOf(await tool('save_issue', args)).result).toEqual({
			content: [
				{
					type: 'text',
					text: `Error: save_issue does not support the ${key} argument in this gym yet.`,
				},
			],
			isError: true,
		});
	});

	it.each([
		[{ team: 'ENG', title: 'x', project: 'Launch' }, 'Project'],
		[{ team: 'ENG', title: 'x', labels: ['Nope'] }, 'IssueLabel'],
		[{ team: 'ENG', title: 'x', removeLabels: ['Nope'] }, 'IssueLabel'],
		[{ team: 'ENG', title: 'x', assignee: 'nobody' }, 'User'],
		[{ team: 'ENG', title: 'x', state: 'Nope' }, 'WorkflowState'],
		// The issue and the team come before the other checks, as in the reference Gym.
		[{ id: 'ENG-99', estimate: 1 }, 'Issue'],
		[{ team: 'NOPE', title: 'x', estimate: 1 }, 'Team'],
	])('reports a reference that this Gym does not have for %j', async (args, type) => {
		const reply = await tool('save_issue', args);

		expect(rpcOf(reply).result?.isError).toBe(true);
		expect(toolOutput(reply)).toMatchObject({ message: `Could not find referenced ${type}.` });
	});

	it.each([
		[{ title: 'No team' }, 'Error: team is required when creating an issue'],
		[{ team: 'ENG' }, 'Error: title is required when creating an issue'],
	])('reports a tool error for %j', async (args, text) => {
		expect(rpcOf(await tool('save_issue', args)).result).toEqual({
			content: [{ type: 'text', text }],
			isError: true,
		});
	});
});
