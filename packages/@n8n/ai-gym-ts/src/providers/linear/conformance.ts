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

function path(value: unknown, keys: Array<string | number>): unknown {
	let current = value;
	for (const key of keys) {
		if (typeof current !== 'object' || current === null) return undefined;
		current = (current as Record<string | number, unknown>)[key];
	}
	return current;
}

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
	call('list_issues (unknown label)', tool('list_issues', { label: 'Nope' })),
	call('list_issues (unknown assignee)', tool('list_issues', { assignee: 'nobody' })),
	call('list_issues (query too long)', tool('list_issues', { query: 'q'.repeat(129) })),
	call(
		'list_issues (two unsupported)',
		tool('list_issues', { orderBy: 'createdAt', createdAt: '-P1D' }),
	),
	call('list_teams (query part of the key)', tool('list_teams', { query: 'ng' })),
	call('list_teams (query too long)', tool('list_teams', { query: 'q'.repeat(129) })),
	call('list_teams (parentTeam)', tool('list_teams', { parentTeam: 'ENG' })),
	call('get_issue (missing)', tool('get_issue', { id: 'ENG-99' })),
	call('get_team (missing)', tool('get_team', { query: 'NOPE' })),
	call('list_comments (no parent)', tool('list_comments', {})),
	call('list_comments (missing issue)', tool('list_comments', { issueId: 'ENG-99' })),
	call('list_users', tool('list_users')),
	call('list_users (query)', tool('list_users', { query: 'MIA' })),
	call('list_users (query, no match)', tool('list_users', { query: 'nobody' })),
	call('list_users (team)', tool('list_users', { team: 'ENG' })),
	call('list_users (unknown team)', tool('list_users', { team: 'NOPE' })),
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
