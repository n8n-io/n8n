/**
 * `excluded`: the node (or node version) does not load.
 * `blocked`: the node loads, but users cannot add it or change it.
 */
export type SoftExcludeMode = 'excluded' | 'blocked';

export interface SoftExcludeReason {
	message: string;
	/** A page that explains the entry, for example a Security Center item. */
	link?: string;
}

export interface SoftExcludeEntry {
	/** Full node type, for example `n8n-nodes-base.git`. */
	nodeType: string;
	/** Omit to target all versions. Must not be the default version of the node. */
	version?: number;
	mode: SoftExcludeMode;
	reason: SoftExcludeReason;
}

/** Gives soft exclude its entries. The source owns the data; soft exclude only applies it. */
export interface NodeSoftExcludeSource {
	readonly id: string;
	load(): Promise<SoftExcludeEntry[]>;
}

/** What a description gets so that the deprecated-node checks freeze the version. */
export type VersionMarks = { deprecated: true; hidden?: true };
