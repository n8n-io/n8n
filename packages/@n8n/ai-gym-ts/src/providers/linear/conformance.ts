import type { ConformanceCase } from '../../conformance/conformance';
import { LINEAR_NODE_QUERIES as Q } from './node-queries';

const GRAPHQL = 'https://api.linear.app/graphql';
const json = { 'content-type': 'application/json' };

type Memo = Record<string, unknown>;

/** A GraphQL call as the n8n Linear node sends it. */
const graphql = (
	name: string,
	query: string,
	variables?: Record<string, unknown> | ((memo: Memo) => Record<string, unknown>),
	extra: Partial<ConformanceCase> = {},
): ConformanceCase => ({
	name,
	service: 'linear',
	method: 'POST',
	url: GRAPHQL,
	headers: json,
	bodyOf: (memo: Memo) => ({
		query,
		...(variables === undefined
			? {}
			: { variables: typeof variables === 'function' ? variables(memo) : variables }),
	}),
	...extra,
});

function path(value: unknown, keys: Array<string | number>): unknown {
	let current = value;
	for (const key of keys) {
		if (typeof current !== 'object' || current === null) return undefined;
		current = (current as Record<string | number, unknown>)[key];
	}
	return current;
}

const gqlIssue = (memo: Memo) => memo.gqlIssue;

/** The GraphQL API with the documents of the n8n Linear node. */
export const LINEAR_CASES: ConformanceCase[] = [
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
	graphql('GraphQL viewer', '{ viewer { id name } }'),
	{
		name: 'GraphQL bad token',
		service: 'linear',
		method: 'POST',
		url: GRAPHQL,
		headers: { ...json, authorization: 'bad' },
		body: { query: '{ viewer { id } }' },
		noAuth: true,
	},
];
