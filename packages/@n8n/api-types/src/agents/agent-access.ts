/**
 * The resource id of a connection that covers every resource of a type in the
 * agent's project. A builder opts into it per tool.
 */
export const ANY_RESOURCE_ID = '*';

export type ServiceAccountResourceType =
	| 'credential'
	| 'workflow'
	| 'dataTable'
	| 'agent'
	| 'integration'
	| 'knowledgeCollection';

/** One resource that an account can use, and the config entries that use it. */
export interface ServiceAccountAccessEntry {
	resourceType: ServiceAccountResourceType;
	resourceId: string;
	/** Null when the resource no longer exists. */
	name: string | null;
	access: 'use' | 'change';
	/**
	 * `connection`: the account owns a connection to it, because an agent config
	 * entry uses it. `share`: it is shared with the account's personal project.
	 * `link`: an agent knowledge link.
	 */
	source: 'connection' | 'share' | 'link';
	/** Empty for shares and links. */
	usages: Array<{
		usageKey: string;
		/** `draft`: the next publish adds it. `published`: the next publish removes it. */
		usedBy: 'draft' | 'published' | 'both';
		createdById: string | null;
		createdAt: string;
	}>;
}

/** A credential or workflow that the account's personal project owns. */
export interface ServiceAccountOwnedResource {
	resourceType: 'credential' | 'workflow';
	resourceId: string;
	name: string;
}

/**
 * What a service account can use and what it owns. Agent accounts and other
 * service accounts have the same shape. Only agents have connections and links.
 */
export interface ServiceAccountAccessResponse {
	accountId: string;
	/** Set when the account belongs to an agent. */
	agentId: string | null;
	/** Run-time connection checks are on. */
	enforced: boolean;
	/** The account owns its personal project. When false it can only read and list there. */
	personalProjectFullAccess: boolean;
	canUse: ServiceAccountAccessEntry[];
	owns: ServiceAccountOwnedResource[];
}

/** A team project that a service account is a member of, or the home project of its agent. */
export interface ServiceAccountOverviewProject {
	id: string;
	name: string;
}

/** One row of the service accounts list in the users settings. */
export interface ServiceAccountOverviewItem {
	accountId: string;
	name: string;
	description: string | null;
	/** `agent`: n8n created the account for an agent. `service`: an admin created it. */
	kind: 'agent' | 'service';
	/** Slug of the global role. */
	role: string;
	disabled: boolean;
	createdAt: string;
	/** Set for the account of an agent. The project is null for an instance agent. */
	agent: { id: string; name: string; project: ServiceAccountOverviewProject | null } | null;
	/** The team projects the account is a member of. */
	projects: ServiceAccountOverviewProject[];
}

export interface ServiceAccountOverviewResponse {
	items: ServiceAccountOverviewItem[];
	count: number;
}
