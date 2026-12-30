import { Logger } from '@n8n/backend-common';
import { NodesConfig } from '@n8n/config';
import { OnPubSubEvent } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { latestWins } from '@n8n/utils/promise/latest-wins';
import type { INodeTypeDescription } from 'n8n-workflow';

import { parseNodeTypeIdentifier } from '@/utils';

import type {
	NodeSoftExcludeSource,
	SoftExcludeEntry,
	SoftExcludeMode,
	SoftExcludeReason,
	VersionMarks,
} from './node-soft-exclude.types';

type VersionReasons = Map<number, SoftExcludeReason>;

interface SoftExcludeState {
	excluded: Map<string, SoftExcludeReason>;
	excludedVersions: Map<string, VersionReasons>;
	blocked: Map<string, SoftExcludeReason>;
	blockedVersions: Map<string, VersionReasons>;
}

const emptyState = (): SoftExcludeState => ({
	excluded: new Map(),
	excludedVersions: new Map(),
	blocked: new Map(),
	blockedVersions: new Map(),
});

function addVersion(map: Map<string, VersionReasons>, entry: SoftExcludeEntry, version: number) {
	const versions = map.get(entry.nodeType) ?? new Map<number, SoftExcludeReason>();
	if (!versions.has(version)) versions.set(version, entry.reason);
	map.set(entry.nodeType, versions);
}

/** `excluded` wins over `blocked`, and a whole-node entry wins over a version entry. */
export function mergeSoftExcludeEntries(entries: SoftExcludeEntry[]): SoftExcludeState {
	const state = emptyState();

	for (const entry of entries) {
		const target = entry.mode === 'excluded' ? state.excluded : state.blocked;
		const targetVersions =
			entry.mode === 'excluded' ? state.excludedVersions : state.blockedVersions;

		if (entry.version === undefined) {
			if (!target.has(entry.nodeType)) target.set(entry.nodeType, entry.reason);
		} else {
			addVersion(targetVersions, entry, entry.version);
		}
	}

	return state;
}

type VersionMatcher = (nodeType: string, version: number) => boolean;

/**
 * Splits a description into the versions that match and the rest. A part that holds every
 * version is the description itself, and a part that holds no version is absent.
 */
function splitByVersion(
	description: INodeTypeDescription,
	matches: VersionMatcher,
): { matched?: INodeTypeDescription; rest?: INodeTypeDescription } {
	const versions = [description.version].flat();
	const matched = versions.filter((v) => matches(description.name, v));
	if (matched.length === 0) return { rest: description };
	if (matched.length === versions.length) return { matched: description };
	return {
		matched: { ...description, version: matched },
		rest: { ...description, version: versions.filter((v) => !matched.includes(v)) },
	};
}

/** Sets the marks on the versions that match, on copies. */
function markVersions(
	descriptions: INodeTypeDescription[],
	matches: VersionMatcher,
	marks: VersionMarks,
): INodeTypeDescription[] {
	return descriptions.flatMap((description) => {
		const { matched, rest } = splitByVersion(description, matches);
		if (!matched) return [description];
		const marked = { ...matched, ...marks };
		return rest ? [rest, marked] : [marked];
	});
}

/** Generated tool variants (`gitTool`, `gitHitlTool`) follow their base node. */
function baseNodeType(nodeType: string): string[] {
	const candidates = [nodeType];
	if (nodeType.endsWith('HitlTool')) candidates.push(nodeType.slice(0, -'HitlTool'.length));
	else if (nodeType.endsWith('Tool')) candidates.push(nodeType.slice(0, -'Tool'.length));
	return candidates;
}

/**
 * Applies node entries from registered sources to the node registry, at runtime and on every
 * instance type. It knows nothing about where the entries come from. It also holds the versions
 * of `N8N_DEPRECATED_NODE_VERSIONS`, which are not source entries.
 */
@Service()
export class NodeSoftExcludeService {
	private readonly sources = new Map<string, NodeSoftExcludeSource>();

	/** The last entries that each source loaded, so a failing source keeps its previous entries. */
	private readonly entriesBySource = new Map<string, SoftExcludeEntry[]>();

	private state: SoftExcludeState = emptyState();

	/** The listed versions by exact node type name. `N8N_OVERRIDE_SOFT_EXCLUDE` has no effect on them. */
	private readonly listedVersions = new Map<string, Set<number>>();

	/**
	 * The listed versions that apply. Derived from `listedVersions` on every registry rebuild,
	 * because a package update can change which version is a node's default or newest.
	 */
	private adminDeprecated = new Map<string, Set<number>>();

	/** The entries already reported as a default or newest version, so a rebuild does not repeat the warning. */
	private readonly reportedEntries = new Set<string>();

	/** The list entries that no loaded node version matched yet. Empty after the first check. */
	private readonly unverified = new Set<string>();

	constructor(
		private readonly logger: Logger,
		private readonly nodesConfig: NodesConfig,
	) {
		// The list has an effect only while n8n refuses deprecated nodes.
		if (nodesConfig.blockDeprecated) {
			for (const rawEntry of nodesConfig.deprecatedNodeVersions) {
				const entry = rawEntry.trim();
				const parsed = parseNodeTypeIdentifier(entry);
				if (!parsed) {
					logger.warn(
						'Ignored an entry of N8N_DEPRECATED_NODE_VERSIONS. Use the format <nodeType>@<version>.',
						{ entry },
					);
					continue;
				}
				const versions = this.listedVersions.get(parsed.name) ?? new Set<number>();
				this.listedVersions.set(parsed.name, versions.add(parsed.version));
				this.unverified.add(`${parsed.name}@${parsed.version}`);
			}
		}
		this.adminDeprecated = this.copyListedVersions();
	}

	/**
	 * True for a listed version. With `declared`, a version that the node does not declare is
	 * deprecated when the node declares a listed version.
	 */
	isVersionDeprecatedByAdmin(nodeType: string, version: number, declared?: number[]): boolean {
		const listed = this.adminDeprecated.get(nodeType);
		if (!listed) return false;
		const numericVersion = Number(version);
		if (!declared || declared.includes(numericVersion)) return listed.has(numericVersion);
		return declared.some((v) => listed.has(v));
	}

	/**
	 * Marks the listed versions as deprecated, on copies. A description that covers several
	 * versions is split when only some of them are listed. Call it with all descriptions on every
	 * registry rebuild, and before the tool variants are generated, so each variant copies the
	 * mark of its base node.
	 */
	markDeprecatedVersions(descriptions: INodeTypeDescription[]): INodeTypeDescription[] {
		this.resolveListedVersions(descriptions);
		return markVersions(descriptions, (type, v) => this.isVersionDeprecatedByAdmin(type, v), {
			deprecated: true,
		});
	}

	/**
	 * Recalculates which listed versions apply, and warns about the entries that do not.
	 *
	 * A listed default or newest version does not apply while the node keeps a version that is not
	 * listed. New nodes start on the default version, and the version picker and the AI builders
	 * only move a node up, so such an entry would leave no way to a supported version. Listing
	 * every version deprecates the whole node, which stays allowed.
	 */
	private resolveListedVersions(descriptions: INodeTypeDescription[]) {
		this.adminDeprecated = this.copyListedVersions();
		const byName = new Map<string, { versions: number[]; defaultVersion?: number }>();
		for (const { name, version, defaultVersion } of descriptions) {
			if (!this.adminDeprecated.has(name)) continue;
			const node = byName.get(name) ?? { versions: [] };
			node.versions.push(...[version].flat());
			node.defaultVersion ??= defaultVersion;
			byName.set(name, node);
		}

		for (const [name, { versions, defaultVersion }] of byName) {
			const listed = this.adminDeprecated.get(name);
			if (!listed) continue;
			for (const version of versions) this.unverified.delete(`${name}@${version}`);
			if (versions.every((v) => listed.has(v))) continue;

			for (const version of new Set([
				defaultVersion ?? Math.max(...versions),
				Math.max(...versions),
			])) {
				if (!listed.delete(version)) continue;
				const entry = `${name}@${version}`;
				if (this.reportedEntries.has(entry)) continue;
				this.reportedEntries.add(entry);
				this.logger.warn(
					'Ignored an entry of N8N_DEPRECATED_NODE_VERSIONS. It is the default or newest version of a node that has other versions, so nodes on it could not move to a supported version. List every version to deprecate the whole node.',
					{ entry },
				);
			}
		}

		for (const entry of this.unverified) {
			this.logger.warn(
				'No loaded node matches an entry of N8N_DEPRECATED_NODE_VERSIONS yet. It applies when such a node loads, for example from a community package. For a tool variant, list the base node.',
				{ entry },
			);
		}
		this.unverified.clear();
	}

	private copyListedVersions() {
		return new Map([...this.listedVersions].map(([name, versions]) => [name, new Set(versions)]));
	}

	registerSource(source: NodeSoftExcludeSource) {
		this.sources.set(source.id, source);
	}

	/** Loads the entries of every source and merges them. Does not rebuild the node registry. */
	async load() {
		await this.loadInOrder();
	}

	/**
	 * One queue for the startup load and every reload. A reload can arrive while the startup load
	 * reads, and the older read must not finish last.
	 */
	private readonly loadInOrder = latestWins(async () => await this.loadEntries());

	private async loadEntries() {
		for (const source of this.sources.values()) {
			try {
				this.entriesBySource.set(source.id, await source.load());
			} catch (error) {
				this.logger.error('Failed to load soft-excluded nodes', { source: source.id, error });
			}
		}

		// An admin who lists a node in `N8N_OVERRIDE_SOFT_EXCLUDE` wants it, so no source can exclude it.
		const allEntries = [...this.entriesBySource.values()].flat();
		const entries = allEntries.filter(({ nodeType }) => !this.isSoftExcludeOverridden(nodeType));
		this.state = mergeSoftExcludeEntries(entries);

		const overridden = [...new Set(allEntries.map(({ nodeType }) => nodeType))].filter((type) =>
			this.isSoftExcludeOverridden(type),
		);
		if (overridden.length > 0) {
			this.logger.info(
				'N8N_OVERRIDE_SOFT_EXCLUDE keeps these nodes available, so they are not soft-excluded',
				{
					nodeTypes: overridden,
				},
			);
		}

		if (entries.length > 0) {
			this.logger.debug('Applied soft-excluded nodes', {
				entries: entries.map(({ nodeType, version, mode }) => ({ nodeType, version, mode })),
			});
		}
	}

	/** Loads the entries and rebuilds the node registry on this instance only. */
	readonly reload = latestWins(async () => {
		await this.loadInOrder();
		// Imported lazily: `LoadNodesAndCredentials` depends on this service.
		const { LoadNodesAndCredentials } = await import('@/load-nodes-and-credentials.js');
		const loadNodesAndCredentials = Container.get(LoadNodesAndCredentials);
		await loadNodesAndCredentials.postProcessLoaders();
		// The static types file was rewritten during the rebuild, so the registry can leave memory again.
		loadNodesAndCredentials.releaseTypes();
	});

	/** Tells the other instances to reload, after a source changed its data. */
	async publishReload() {
		const { Publisher } = await import('@n8n/backend-services');
		// Not awaited: a disconnected Redis queues the publish.
		void Container.get(Publisher)
			.publishCommand({ command: 'reload-soft-excluded-nodes' })
			.catch((error: unknown) => {
				this.logger.warn('Failed to tell other processes to reload soft-excluded nodes', {
					error,
				});
			});
	}

	@OnPubSubEvent('reload-soft-excluded-nodes')
	@OnPubSubEvent('pubsub-reconnected')
	async handleReloadRequest() {
		try {
			await this.reload();
		} catch (error) {
			this.logger.error('Failed to reload soft-excluded nodes', { error });
		}
	}

	/** Whether the admin lists the node in `N8N_OVERRIDE_SOFT_EXCLUDE`. Soft exclude never applies to it. */
	isSoftExcludeOverridden(nodeType: string): boolean {
		return this.nodesConfig.overrideSoftExclude.includes(nodeType);
	}

	isNodeExcluded(nodeType: string): boolean {
		return baseNodeType(nodeType).some((type) => this.state.excluded.has(type));
	}

	isVersionExcluded(nodeType: string, version: number): boolean {
		const numericVersion = Number(version);
		return (
			this.isNodeExcluded(nodeType) ||
			baseNodeType(nodeType).some((type) =>
				this.state.excludedVersions.get(type)?.has(numericVersion),
			)
		);
	}

	/** Why users cannot add or change this node version. `undefined` when it is not blocked. */
	getBlockReason(nodeType: string, version: number): SoftExcludeReason | undefined {
		if (this.isVersionExcluded(nodeType, version)) return undefined;

		const numericVersion = Number(version);
		for (const type of baseNodeType(nodeType)) {
			const reason =
				this.state.blocked.get(type) ?? this.state.blockedVersions.get(type)?.get(numericVersion);
			if (reason) return reason;
		}

		return undefined;
	}

	/** The mode and reason that apply to this node version. `undefined` when none applies. */
	getEntry(
		nodeType: string,
		version: number,
	): { mode: SoftExcludeMode; reason: SoftExcludeReason } | undefined {
		const numericVersion = Number(version);
		for (const type of baseNodeType(nodeType)) {
			const excluded =
				this.state.excluded.get(type) ?? this.state.excludedVersions.get(type)?.get(numericVersion);
			if (excluded) return { mode: 'excluded', reason: excluded };
		}

		const blocked = this.getBlockReason(nodeType, version);
		return blocked ? { mode: 'blocked', reason: blocked } : undefined;
	}

	/** Removes excluded nodes and versions from the descriptions. */
	removeExcludedVersions(descriptions: INodeTypeDescription[]): INodeTypeDescription[] {
		return descriptions.flatMap((description) => {
			const { rest } = splitByVersion(description, (type, v) => this.isVersionExcluded(type, v));
			return rest ? [rest] : [];
		});
	}

	/**
	 * Marks blocked versions as deprecated and hidden, on copies. A description that covers
	 * several versions is split when only some of them are blocked.
	 */
	markBlockedVersions(descriptions: INodeTypeDescription[]): INodeTypeDescription[] {
		return markVersions(descriptions, (type, v) => this.getBlockReason(type, v) !== undefined, {
			deprecated: true,
			hidden: true,
		});
	}
}
