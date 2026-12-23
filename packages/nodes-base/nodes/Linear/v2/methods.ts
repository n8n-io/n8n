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
interface SearchOptions {
	/** The filter input of the connection. Without it, the search loads all records. */
	filterType?: string;
	build?: (term: string) => IDataObject;
	/** Show only the records of the team that the node uses */
	teamScoped?: boolean;
}

const contains = (field: string) => (term: string) => ({ [field]: { containsIgnoreCase: term } });

/** Reads a set, non-expression ID from the node parameters that the user edits */
function currentId(ctx: ILoadOptionsFunctions, path: string): string | undefined {
	const raw: unknown = get(ctx.getCurrentNodeParameters(), path);
	const value: unknown = typeof raw === 'object' && raw !== null ? get(raw, 'value') : raw;
	if (typeof value !== 'string' || value === '' || value.startsWith('=')) return undefined;
	try {
		const id = ctx.getCurrentNodeParameter(path, { extractValue: true });
		return typeof id === 'string' && id !== '' ? id : undefined;
	} catch {
		return undefined;
	}
}

async function currentTeamId(ctx: ILoadOptionsFunctions): Promise<string | undefined> {
	for (const path of ['teamId', 'updateFields.teamId', 'filters.teamId']) {
		const teamId = currentId(ctx, path);
		if (teamId) return teamId;
	}
	// An issue update that keeps the team uses the team of the issue
	const issueId = currentId(ctx, 'issueId');
	if (!issueId) return undefined;
	try {
		const response = await linearApiRequest.call(ctx, {
			query: 'query IssueTeam($id: String!) { issue(id: $id) { team { id } } }',
			variables: { id: issueId },
		});
		return get(response, 'data.issue.team.id') as string | undefined;
	} catch {
		return undefined;
	}
}

/** Builds a resource locator search over a Linear connection */
function search(
	connection: string,
	fields: string,
	label: Label,
	{ filterType, build = contains('name'), teamScoped = false }: SearchOptions = {},
) {
	return async function (
		this: ILoadOptionsFunctions,
		term?: string,
		paginationToken?: string,
	): Promise<INodeListSearchResult> {
		const query = (
			params: string,
			args: string,
		) => `query Search($first: Int, $after: String${params}) {
			${connection}(first: $first, after: $after${args}) {
				nodes { ${fields} }
				pageInfo { hasNextPage endCursor }
			}
		}`;
		const toItem = (node: IDataObject) => ({ name: label(node), value: node.id as string });

		if (!filterType) {
			const body = { query: query('', ''), variables: {} };
			const nodes = await linearApiRequestAllItems.call(
				this,
				`data.${connection}`,
				body,
				undefined,
				250,
			);
			const search = term?.toLowerCase();
			return {
				results: nodes
					.map(toItem)
					.filter((item) => !search || item.name.toLowerCase().includes(search)),
			};
		}

		const teamId = teamScoped ? await currentTeamId(this) : undefined;
		const filter = {
			...(term ? build(term) : {}),
			...(teamId ? { team: { id: { eq: teamId } } } : {}),
		};
		const body = {
			query: query(`, $filter: ${filterType}`, ', filter: $filter'),
			variables: { first: 50, after: paginationToken ?? null, filter },
		};
		const response = await linearApiRequest.call(this, body);
		const { nodes, pageInfo } = get(response, ['data', connection]) as Connection;
		return {
			results: nodes.map(toItem),
			paginationToken: pageInfo.hasNextPage ? (pageInfo.endCursor ?? undefined) : undefined,
		};
	};
}

const byName: Label = (node) => node.name as string;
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

// Cycles without a name show as "Cycle 3", so a number also matches the cycle number
const cycleFilter = (term: string): IDataObject => {
	const number = term.match(/^(?:cycle\s*)?(\d+)$/i);
	if (!number) return contains('name')(term);
	return { or: [{ number: { eq: Number(number[1]) } }, contains('name')(term)] };
};

export const listSearch = {
	getCustomers: search('customers', 'id name', byName, { filterType: 'CustomerFilter' }),
	getCycles: search(
		'cycles',
		'id name number team { key }',
		withTeam((node) => (node.name as string) || `Cycle ${node.number as number}`),
		{ filterType: 'CycleFilter', build: cycleFilter, teamScoped: true },
	),
	getDocuments: search('documents', 'id title', (node) => node.title as string, {
		filterType: 'DocumentFilter',
		build: contains('title'),
	}),
	getInitiatives: search('initiatives', 'id name', byName, { filterType: 'InitiativeFilter' }),
	getIssues: search(
		'issues',
		'id identifier title',
		(node) => `${node.identifier as string} — ${node.title as string}`,
		{ filterType: 'IssueFilter', build: issueFilter },
	),
	getLabels: search('issueLabels', 'id name', byName, { filterType: 'IssueLabelFilter' }),
	getProjects: search('projects', 'id name', byName, { filterType: 'ProjectFilter' }),
	// Linear has no filter for project statuses. A workspace has only a few of them.
	getProjectStatuses: search('projectStatuses', 'id name', byName),
	getReleasePipelines: search('releasePipelines', 'id name', byName, {
		filterType: 'ReleasePipelineFilter',
	}),
	getReleases: search(
		'releases',
		'id name version',
		(node) =>
			node.version ? `${node.name as string} (${node.version as string})` : (node.name as string),
		{
			filterType: 'ReleaseFilter',
			build: (term) => ({ or: [contains('name')(term), contains('version')(term)] }),
		},
	),
	getStates: search('workflowStates', 'id name team { key }', withTeam(byName), {
		filterType: 'WorkflowStateFilter',
		teamScoped: true,
	}),
	getTeams: search('teams', 'id name', byName, { filterType: 'TeamFilter' }),
	getUsers: search('users', 'id name', byName, { filterType: 'UserFilter' }),
	getViews: search('customViews', 'id name', byName, { filterType: 'CustomViewFilter' }),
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
		const nodes = await linearApiRequestAllItems.call(
			this,
			`data.${connection}`,
			body,
			undefined,
			250,
		);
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
