import get from 'lodash/get';
import type {
	IDataObject,
	ILoadOptionsFunctions,
	INodeListSearchResult,
	INodePropertyOptions,
} from 'n8n-workflow';

import { linearApiRequest, linearApiRequestAllItems, sort } from '../GenericFunctions';

type Label = (node: IDataObject) => string;
interface Connection {
	nodes: IDataObject[];
	pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/**
 * Builds a resource locator search over a Linear connection. With `serverFilter`, Linear
 * filters the records. Otherwise the method filters each page of records locally.
 */
function search(
	connection: string,
	fields: string,
	label: Label,
	serverFilter?: { type: string; build: (term: string) => IDataObject },
) {
	return async function (
		this: ILoadOptionsFunctions,
		filter?: string,
		paginationToken?: string,
	): Promise<INodeListSearchResult> {
		const filterParam = serverFilter ? `, $filter: ${serverFilter.type}` : '';
		const filterArg = serverFilter ? ', filter: $filter' : '';
		const body = {
			query: `query Search($first: Int, $after: String${filterParam}) {
				${connection}(first: $first, after: $after${filterArg}) {
					nodes { ${fields} }
					pageInfo { hasNextPage endCursor }
				}
			}`,
			variables: {
				first: serverFilter ? 50 : 250,
				after: paginationToken ?? null,
				filter: serverFilter && filter ? serverFilter.build(filter) : undefined,
			},
		};
		const response = await linearApiRequest.call(this, body);
		const { nodes, pageInfo } = get(response, ['data', connection]) as Connection;
		const term = serverFilter ? undefined : filter?.toLowerCase();
		return {
			results: nodes
				.map((node) => ({ name: label(node), value: node.id as string }))
				.filter((item) => !term || item.name.toLowerCase().includes(term)),
			paginationToken: pageInfo.hasNextPage ? (pageInfo.endCursor ?? undefined) : undefined,
		};
	};
}

const byName: Label = (node) => node.name as string;
const nameFilter = (type: string) => ({
	type,
	build: (term: string) => ({ name: { containsIgnoreCase: term } }),
});
// Names such as "Todo" repeat across teams, so show the team key too
const withTeam =
	(label: Label): Label =>
	(node) => {
		const team = get(node, 'team.key') as string | undefined;
		return team ? `${team} — ${label(node)}` : label(node);
	};

// Identifiers such as "CE-123" are stored as team key and number, not in the title
const issueFilter = (term: string): IDataObject => {
	const identifier = term.match(/^([A-Za-z]+)-(\d+)$/);
	if (!identifier) return { title: { containsIgnoreCase: term } };
	return {
		and: [
			{ number: { eq: Number(identifier[2]) } },
			{ team: { key: { eqIgnoreCase: identifier[1] } } },
		],
	};
};

export const listSearch = {
	getCustomers: search('customers', 'id name', byName, nameFilter('CustomerFilter')),
	getCycles: search(
		'cycles',
		'id name number team { key }',
		withTeam((node) => (node.name as string) || `Cycle ${node.number as number}`),
	),
	getDocuments: search('documents', 'id title', (node) => node.title as string),
	getInitiatives: search('initiatives', 'id name', byName, nameFilter('InitiativeFilter')),
	getIssues: search(
		'issues',
		'id identifier title',
		(node) => `${node.identifier as string} — ${node.title as string}`,
		{ type: 'IssueFilter', build: issueFilter },
	),
	getLabels: search('issueLabels', 'id name', byName, nameFilter('IssueLabelFilter')),
	getProjects: search('projects', 'id name', byName, nameFilter('ProjectFilter')),
	getProjectStatuses: search('projectStatuses', 'id name', byName),
	getReleasePipelines: search('releasePipelines', 'id name', byName),
	getReleases: search('releases', 'id name version', (node) =>
		node.version ? `${node.name as string} (${node.version as string})` : (node.name as string),
	),
	getStates: search('workflowStates', 'id name team { key }', withTeam(byName)),
	getTeams: search('teams', 'id name', byName, nameFilter('TeamFilter')),
	getUsers: search('users', 'id name', byName, nameFilter('UserFilter')),
	getViews: search('customViews', 'id name', byName),
};

function loadAll(connection: string) {
	return async function (this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
		const body = {
			query: `query Load($first: Int, $after: String) {
				${connection}(first: $first, after: $after) {
					nodes { id name }
					pageInfo { hasNextPage endCursor }
				}
			}`,
			variables: {},
		};
		const nodes = await linearApiRequestAllItems.call(this, `data.${connection}`, body);
		return nodes
			.map((node) => ({ name: node.name as string, value: node.id as string }))
			.sort(sort);
	};
}

// Multi-select fields (labels, subscribers, teams) use these because a resource
// locator holds only one value
export const loadOptions = {
	getLabels: loadAll('issueLabels'),
	getTeams: loadAll('teams'),
	getUsers: loadAll('users'),
};
