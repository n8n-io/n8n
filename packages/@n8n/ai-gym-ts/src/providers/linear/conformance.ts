import type { ConformanceCase } from '../../conformance/conformance';
import { LINEAR_NODE_QUERIES as Q } from './node-queries';

const MCP = 'https://mcp.linear.app/mcp';
const GRAPHQL = 'https://api.linear.app/graphql';
const json = { 'content-type': 'application/json' };

type Memo = Record<string, unknown>;

const rpc = (method: string, params?: unknown, id = 1) => ({
	jsonrpc: '2.0',
	id,
	method,
	...(params ? { params } : {}),
});

const tool = (name: string, args: Record<string, unknown> = {}) =>
	rpc('tools/call', { name, arguments: args });

/** A call to the MCP server, unless `extra` names another URL. */
const call = (
	name: string,
	body: unknown,
	extra: Partial<ConformanceCase> = {},
): ConformanceCase => ({
	name,
	service: 'linear',
	method: 'POST',
	url: MCP,
	headers: json,
	...(typeof body === 'function' ? { bodyOf: body as (memo: Memo) => unknown } : { body }),
	...extra,
});

/** A GraphQL call as the n8n Linear node sends it. */
const graphql = (
	name: string,
	query: string,
	variables?: Record<string, unknown> | ((memo: Memo) => Record<string, unknown>),
	extra: Partial<ConformanceCase> = {},
): ConformanceCase =>
	call(
		name,
		(memo: Memo) => ({
			query,
			...(variables === undefined
				? {}
				: { variables: typeof variables === 'function' ? variables(memo) : variables }),
		}),
		{ url: GRAPHQL, ...extra },
	);

/** The JSON in the text of an MCP tool result. */
function toolResult(body: unknown): Record<string, unknown> | undefined {
	const text = path(body, ['result', 'content', 0, 'text']);
	if (typeof text !== 'string') return undefined;
	try {
		const parsed: unknown = JSON.parse(text);
		return typeof parsed === 'object' && parsed !== null
			? (parsed as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

function path(value: unknown, keys: Array<string | number>): unknown {
	let current = value;
	for (const key of keys) {
		if (typeof current !== 'object' || current === null) return undefined;
		current = (current as Record<string | number, unknown>)[key];
	}
	return current;
}

const issue = (memo: Memo) => (typeof memo.issue === 'string' ? memo.issue : 'ENG-1');
const labelled = (memo: Memo) => (typeof memo.labelled === 'string' ? memo.labelled : 'ENG-1');
const gqlIssue = (memo: Memo) => memo.gqlIssue;

/**
 * The Linear MCP server and the GraphQL API of the n8n Linear node, in the order of the golden
 * file.
 */
export const LINEAR_CASES: ConformanceCase[] = [
	call(
		'initialize',
		rpc('initialize', {
			protocolVersion: '2025-06-18',
			capabilities: {},
			clientInfo: { name: 'n8n', version: '1' },
		}),
	),
	call('ping', rpc('ping')),
	call('tools/list', rpc('tools/list')),
	call('list_teams', tool('list_teams')),
	call('get_team', tool('get_team', { query: 'ENG' })),
	call(
		'save_issue (create)',
		tool('save_issue', {
			team: 'ENG',
			title: 'Fix the login page',
			description: 'It does not load',
			priority: 2,
		}),
		{ keep: (body, memo) => (memo.issue = toolResult(body)?.id) },
	),
	call('get_issue', (memo: Memo) => tool('get_issue', { id: issue(memo) })),
	call('list_issues', tool('list_issues', { team: 'ENG' })),
	call('list_issues (query)', tool('list_issues', { query: 'login' })),
	call('save_issue (state)', (memo: Memo) =>
		tool('save_issue', { id: issue(memo), state: 'Done' }),
	),
	call(
		'save_issue (second issue)',
		tool('save_issue', { team: 'ENG', title: 'Second login issue' }),
	),
	call('list_issues (query, two issues: order)', tool('list_issues', { query: 'login' })),
	// The arguments of `save_issue` and the filters of `list_issues`.
	call(
		'save_issue (labels, assignee, priority, state)',
		tool('save_issue', {
			team: 'ENG',
			title: 'Labelled task',
			labels: ['Bug'],
			assignee: 'me',
			priority: 1,
			state: 'In Progress',
			dueDate: '2026-12-31',
		}),
		{ keep: (body, memo) => (memo.labelled = toolResult(body)?.id) },
	),
	call('save_issue (parent)', (memo: Memo) =>
		tool('save_issue', { id: labelled(memo), parentId: issue(memo) }),
	),
	call('save_issue (addLabels again, removeLabels)', (memo: Memo) =>
		tool('save_issue', { id: labelled(memo), addLabels: ['bug'], removeLabels: ['Bug'] }),
	),
	call('save_issue (addLabels)', (memo: Memo) =>
		tool('save_issue', { id: labelled(memo), addLabels: ['Bug'] }),
	),
	call('save_issue (unknown label)', (memo: Memo) =>
		tool('save_issue', { id: labelled(memo), labels: ['Nope'] }),
	),
	call('save_issue (unknown assignee)', (memo: Memo) =>
		tool('save_issue', { id: labelled(memo), assignee: 'nobody@acme.test' }),
	),
	call('save_issue (two unsupported)', (memo: Memo) =>
		tool('save_issue', { id: labelled(memo), template: 't', estimate: 2, cycle: 'c' }),
	),
	call(
		'save_issue (missing issue and unsupported)',
		tool('save_issue', { id: 'ENG-99', estimate: 1 }),
	),
	call('save_issue (no team and unsupported)', tool('save_issue', { estimate: 1 })),
	call('save_issue (priority not an integer, dueDate a number)', (memo: Memo) =>
		tool('save_issue', { id: labelled(memo), priority: 2.5, dueDate: 5 }),
	),
	call('save_issue (team on update, no state)', (memo: Memo) =>
		tool('save_issue', { id: labelled(memo), team: 'Engineering' }),
	),
	call('list_issues (label)', tool('list_issues', { label: 'bug' })),
	call(
		'list_issues (assignee me, query)',
		tool('list_issues', { assignee: 'me', query: 'Labelled' }),
	),
	call('list_issues (unassigned, query)', tool('list_issues', { assignee: null, query: 'login' })),
	call('list_issues (priority)', tool('list_issues', { priority: 1 })),
	call('list_issues (state type)', tool('list_issues', { state: 'started' })),
	call(
		'list_issues (team, state name)',
		tool('list_issues', { team: 'eng', state: 'in progress' }),
	),
	call(
		'list_issues (creator, query)',
		tool('list_issues', { creator: 'MIA@acme.test', query: 'labelled' }),
	),
	call('list_issues (identifier query)', (memo: Memo) =>
		tool('list_issues', { query: labelled(memo).toLowerCase() }),
	),
	call('list_issues (unknown label)', tool('list_issues', { label: 'Nope' })),
	call('list_issues (unknown assignee)', tool('list_issues', { assignee: 'nobody' })),
	call('list_issues (query too long)', tool('list_issues', { query: 'q'.repeat(129) })),
	call(
		'list_issues (two unsupported)',
		tool('list_issues', { orderBy: 'createdAt', createdAt: '-P1D' }),
	),
	call('list_issues (limit 1, query)', tool('list_issues', { query: 'login', limit: 1 }), {
		keep: (body, memo) => (memo.cursor = toolResult(body)?.cursor),
	}),
	call('list_issues (cursor, query)', (memo: Memo) =>
		tool('list_issues', { query: 'login', limit: 1, cursor: memo.cursor }),
	),
	call(
		'list_issues (priority not an integer)',
		tool('list_issues', { priority: 2.5, query: 'login' }),
	),
	call('list_teams (query part of the key)', tool('list_teams', { query: 'ng' })),
	call('list_teams (query too long)', tool('list_teams', { query: 'q'.repeat(129) })),
	call('list_teams (parentTeam)', tool('list_teams', { parentTeam: 'ENG' })),
	call('get_issue (with attachments)', (memo: Memo) => tool('get_issue', { id: labelled(memo) })),
	call('save_issue (unknown state)', (memo: Memo) =>
		tool('save_issue', { id: issue(memo), state: 'Nope' }),
	),
	call('save_issue (no team)', tool('save_issue', { title: 'x' })),
	call('get_issue (missing)', tool('get_issue', { id: 'ENG-99' })),
	call('get_team (missing)', tool('get_team', { query: 'NOPE' })),
	call('list_comments', (memo: Memo) => tool('list_comments', { issueId: issue(memo) })),
	call('list_comments (no parent)', tool('list_comments', {})),
	call('list_comments (missing issue)', tool('list_comments', { issueId: 'ENG-99' })),
	call('list_users', tool('list_users')),
	call('list_users (query)', tool('list_users', { query: 'MIA' })),
	call('list_users (query, no match)', tool('list_users', { query: 'nobody' })),
	call('list_users (team)', tool('list_users', { team: 'ENG' })),
	call('list_users (unknown team)', tool('list_users', { team: 'NOPE' })),
	// The GraphQL API with the documents of the n8n Linear node.
	graphql('GraphQL users (node)', Q.getUsers, { first: 50, after: null }),
	graphql(
		'GraphQL teams (node)',
		Q.getTeams,
		{ first: 50, after: null },
		{ keep: (body, memo) => (memo.teamId = path(body, ['data', 'teams', 'nodes', 0, 'id'])) },
	),
	graphql('GraphQL workflowStates (node, team filter)', Q.getStates, (memo) => ({
		first: 50,
		after: null,
		filter: { team: { id: { eq: memo.teamId } } },
	})),
	graphql('GraphQL issueLabels (node)', Q.getLabels, { first: 250, after: null }),
	graphql(
		'GraphQL issueCreate (node)',
		Q.createIssue,
		(memo) => ({ title: 'Fix login', teamId: memo.teamId, description: 'desc', priorityId: 2 }),
		{
			keep: (body, memo) => (memo.gqlIssue = path(body, ['data', 'issueCreate', 'issue', 'id'])),
		},
	),
	graphql('GraphQL issue (node)', Q.getIssue, (memo) => ({ issueId: gqlIssue(memo) })),
	graphql('GraphQL issue team (node)', Q.getIssueTeam, (memo) => ({ issueId: gqlIssue(memo) })),
	graphql('GraphQL issues (node, first 2)', Q.getIssues, { first: 2, after: null }),
	graphql('GraphQL issueUpdate (node)', Q.updateIssue, (memo) => ({
		issueId: gqlIssue(memo),
		title: 'New title',
		priorityId: 1,
	})),
	graphql('GraphQL commentCreate (node)', Q.addComment, (memo) => ({
		issueId: gqlIssue(memo),
		body: 'hello',
	})),
	call('list_comments (after a GraphQL comment)', (memo: Memo) =>
		tool('list_comments', { issueId: gqlIssue(memo) ?? 'ENG-1' }),
	),
	graphql('GraphQL attachmentLinkURL (node)', Q.addIssueLink, (memo) => ({
		issueId: gqlIssue(memo),
		url: 'https://example.com',
	})),
	graphql('GraphQL issueDelete (node)', Q.deleteIssue, (memo) => ({ issueId: gqlIssue(memo) })),
	graphql('GraphQL issue (deleted)', Q.getIssue, (memo) => ({ issueId: gqlIssue(memo) })),
	graphql('GraphQL issue (no id)', Q.getIssue, {}),
	graphql('GraphQL issueCreate (no team)', Q.createIssue, { title: 'x' }),
	graphql('GraphQL issueCreate (unknown team)', Q.createIssue, {
		title: 'x',
		teamId: '00000000-0000-4000-a000-000000000000',
	}),
	graphql(
		'GraphQL issues (literal filter)',
		'{ issues(first: 5, filter: { state: { type: { eq: "backlog" } } }) { nodes { identifier title } pageInfo { hasNextPage } } }',
	),
	graphql('GraphQL unknown field', '{ nope }'),
	graphql('GraphQL parse error', 'subscription { x }'),
	call('unknown tool', tool('make_coffee')),
	call('unknown method', rpc('resources/read')),
	call('notification', { jsonrpc: '2.0', method: 'notifications/initialized' }),
	call('parse error', '{not json'),
	call('no token', rpc('tools/list'), { noAuth: true }),
	graphql('GraphQL viewer', '{ viewer { id name } }'),
	call(
		'GraphQL bad token',
		{ query: '{ viewer { id } }' },
		{ url: GRAPHQL, noAuth: true, headers: { ...json, authorization: 'bad' } },
	),
];
