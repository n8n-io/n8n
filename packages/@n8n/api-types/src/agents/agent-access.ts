export type ServiceAccountResourceType =
	| 'credential'
	| 'workflow'
	| 'dataTable'
	| 'knowledgeCollection';

/** One resource that an account can use, and the config entries that use it. */
export interface ServiceAccountAccessEntry {
	resourceType: ServiceAccountResourceType;
	resourceId: string;
	/** Null when the resource no longer exists. */
	name: string | null;
	access: 'use' | 'change';
	/**
	 * `grant`: an agent config entry uses it. `share`: it is shared with the
	 * account's personal project. `link`: an agent knowledge link.
	 */
	source: 'grant' | 'share' | 'link';
	/** Empty for shares and links. */
	usages: Array<{
		usageKey: string;
		/** `draft`: the next publish adds it. `published`: the next publish removes it. */
		usedBy: 'draft' | 'published' | 'both';
		grantedById: string | null;
		grantedAt: string;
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
 * service accounts have the same shape. Only agents have grants and links.
 */
export interface ServiceAccountAccessResponse {
	accountId: string;
	/** Set when the account belongs to an agent. */
	agentId: string | null;
	/** Run-time grant checks are on. */
	enforced: boolean;
	/** The account owns its personal project. When false it can only read and list there. */
	personalProjectFullAccess: boolean;
	canUse: ServiceAccountAccessEntry[];
	owns: ServiceAccountOwnedResource[];
}
