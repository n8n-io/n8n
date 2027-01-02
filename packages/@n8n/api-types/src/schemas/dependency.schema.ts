export type DependencyType =
	| 'agentUsage'
	| 'credentialId'
	| 'dataTableId'
	| 'errorWorkflow'
	| 'errorWorkflowParent'
	| 'mcpServerUsage'
	| 'workflowCall'
	| 'workflowParent';

/** The resources whose dependencies the API can list. */
export const DEPENDENCY_RESOURCE_TYPES = [
	'workflow',
	'credential',
	'dataTable',
	'agent',
	'skill',
] as const;

export type DependencyResourceType = (typeof DEPENDENCY_RESOURCE_TYPES)[number];

/** The workflow version that holds a dependency link: the draft or the published version. */
export type DependencyVersion = 'draft' | 'published';

export interface ResolvedDependency {
	type: DependencyType;
	id: string;
	name: string;
	/** Project ID — included for agents, custom MCP servers and data tables so the frontend can build a direct link */
	projectId?: string;
	unavailable?: boolean;
	/**
	 * The workflow versions that hold the link. Set only when the caller asks for it, and only on
	 * links read from the workflow dependency index (not on agent usage). On a custom MCP server
	 * item it is always set: the server versions that have a tool for the resource. An unpublish
	 * affects only a server whose published version has the tool.
	 */
	versions?: DependencyVersion[];
	/** Set only on a workflow item whose workflow is archived. */
	archived?: true;
	/**
	 * Set on a custom MCP server item when the workflow, agent or project skill is no longer in the
	 * project of the server. The server refuses to use it, so an unpublish, an archive or a delete
	 * does not affect the server.
	 */
	moved?: true;
}

export interface ResolvedDependenciesResult {
	dependencies: ResolvedDependency[];
	/** Number of dependencies the user does not have access to view */
	inaccessibleCount: number;
	/** Unique inaccessible workflow parents, agents and custom MCP servers affected by unpublishing */
	inaccessibleAffectedCount?: number;
	/**
	 * `inaccessibleCount` per dependency type. A hidden custom MCP server that can no longer use the
	 * resource (see `moved`) counts only in `inaccessibleCount`. Set only when the map has a count.
	 */
	inaccessibleCountByType?: Partial<Record<DependencyType, number>>;
}

export type DependenciesBatchResponse = Record<string, ResolvedDependenciesResult>;
