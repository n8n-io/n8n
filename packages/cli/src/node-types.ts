import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { NeededNodeType } from '@n8n/task-runner';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import type { Dirent } from 'fs';
import { readdir, readFile } from 'fs/promises';
import { RoutingNode, UnrecognizedNodeTypeError } from 'n8n-core';
import type { ExecuteContext } from 'n8n-core';
import type { INodeType, INodeTypeDescription, INodeTypes, IVersionedNodeType } from 'n8n-workflow';
import { deepCopy, isHitlToolType, NodeHelpers, NodeVersionNotFoundError } from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import { join, dirname } from 'path';

import { LoadNodesAndCredentials } from './load-nodes-and-credentials';
import { NodeSoftExcludeService } from './node-soft-exclude/node-soft-exclude.service';
import type { VersionMarks } from './node-soft-exclude/node-soft-exclude.types';
import { convertNodeToAiTool, convertNodeToHitlTool } from './tool-generation';
import { satisfiesToolCapability, shouldAssignExecuteMethod, stripToolSuffix } from './utils';

function allVersions(type: INodeType | IVersionedNodeType): number[] {
	if ('nodeVersions' in type) return Object.keys(type.nodeVersions).map(Number);
	const { version } = type.description;
	return Array.isArray(version) ? [...version] : [version];
}

/**
 * Returns the node type as it is when there are no marks, else a copy whose description has the
 * marks. The loaded node type stays as it is, because several versions can share one description
 * object.
 */
function withMarks(nodeType: INodeType, marks: VersionMarks | undefined): INodeType {
	if (!marks) return nodeType;
	const { description } = nodeType;
	const marked = Object.create(Object.getPrototypeOf(description) as object, {
		...Object.getOwnPropertyDescriptors(description),
		...Object.getOwnPropertyDescriptors(marks),
	}) as INodeTypeDescription;
	return Object.create(nodeType, { description: { value: marked } }) as INodeType;
}

function resolveVersion(type: INodeType | IVersionedNodeType, version?: number): number {
	if (version) return version;
	if ('nodeVersions' in type) return type.currentVersion;
	return Math.max(...allVersions(type));
}

@Service()
export class NodeTypes implements INodeTypes {
	constructor(
		private readonly logger: Logger,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
		private readonly nodeSoftExclude: NodeSoftExcludeService,
	) {}

	/**
	 * Throws for a soft-excluded node version, as for a version that does not exist. Returns the
	 * marks that the caller sets on the description, so the deprecated-node checks freeze the
	 * version: deprecated and hidden for a version that soft exclude blocks, deprecated for a
	 * version of `N8N_DEPRECATED_NODE_VERSIONS`.
	 */
	private getVersionMarks(
		nodeTypeName: string,
		type: INodeType | IVersionedNodeType,
		version: number | undefined,
	): VersionMarks | undefined {
		const resolvedVersion = resolveVersion(type, version);
		if (this.nodeSoftExclude.isVersionExcluded(nodeTypeName, resolvedVersion)) {
			const available = allVersions(type).filter(
				(v) => !this.nodeSoftExclude.isVersionExcluded(nodeTypeName, v),
			);
			throw new NodeVersionNotFoundError(nodeTypeName, resolvedVersion, available);
		}

		if (this.nodeSoftExclude.getBlockReason(nodeTypeName, resolvedVersion) !== undefined) {
			return { deprecated: true, hidden: true };
		}

		// A given version is checked as it is, so a version that the node does not declare is
		// deprecated when the node declares a listed version. Deliberate: a node class that holds
		// several versions runs any version, so an undeclared one could slip past the list.
		// Version 0 is such a version, because a node on it does not run as the default version.
		return this.nodeSoftExclude.isVersionDeprecatedByAdmin(
			nodeTypeName,
			version ?? resolvedVersion,
			allVersions(type),
		)
			? { deprecated: true }
			: undefined;
	}

	private hasSameMarks(
		nodeTypeName: string,
		type: INodeType | IVersionedNodeType,
		version: number,
		marks: VersionMarks | undefined,
	): boolean {
		try {
			const other = this.getVersionMarks(nodeTypeName, type, version);
			return other?.deprecated === marks?.deprecated && other?.hidden === marks?.hidden;
		} catch {
			// A soft-excluded version does not exist for the editor.
			return false;
		}
	}

	/**
	 * Resolves a tool-variant name (`…Tool`/`…HitlTool`) to the base node type it
	 * is synthesized from, unless a real node with that name exists on disk.
	 *
	 * A "synthetic tool" has no implementation of its own: workflows persist
	 * names like `gmailTool`, and the registry fabricates that node on demand by
	 * converting the `gmail` base node into an agent tool.
	 *
	 * A tool name listed in `NODES_EXCLUDE` is never synthetic. It resolves to
	 * itself, so loading it fails as an unrecognized type.
	 */
	resolveBaseName(nodeTypeName: string): { baseName: string; isSyntheticTool: boolean } {
		const isSyntheticTool =
			nodeTypeName.endsWith('Tool') &&
			!this.loadNodesAndCredentials.recognizesNode(nodeTypeName) &&
			!this.loadNodesAndCredentials.excludeNodes.includes(nodeTypeName);
		return {
			baseName: isSyntheticTool ? stripToolSuffix(nodeTypeName) : nodeTypeName,
			isSyntheticTool,
		};
	}

	/**
	 * Variant of `getByNameAndVersion` that includes the node's source path, used to locate a node's translations.
	 */
	getWithSourcePath(
		nodeTypeName: string,
		version: number,
	): { description: INodeTypeDescription } & { sourcePath: string } {
		const nodeType = this.loadNodesAndCredentials.getNode(nodeTypeName);
		const { description } = NodeHelpers.getVersionedNodeType(nodeType.type, version);
		const descriptionCopy = { ...description };
		const marks = this.getVersionMarks(nodeTypeName, nodeType.type, version);
		Object.assign(descriptionCopy, marks);
		// The editor stores the description under every version it lists, so it lists only the
		// versions that have the same marks.
		if (Array.isArray(description.version)) {
			descriptionCopy.version = description.version.filter((v) =>
				this.hasSameMarks(nodeTypeName, nodeType.type, v, marks),
			);
		}

		return {
			description: descriptionCopy,
			sourcePath: this.loadNodesAndCredentials.resolveNodeSourcePath(
				nodeTypeName,
				nodeType.sourcePath,
			),
		};
	}

	/**
	 * Get a node type description with its translation loaded (if available for the locale).
	 */
	async getDescriptionWithTranslation(
		nodeTypeName: string,
		version: number,
		locale: string,
	): Promise<INodeTypeDescription> {
		const { description, sourcePath } = this.getWithSourcePath(nodeTypeName, version);

		if (locale !== 'en') {
			try {
				// The directory read in `getNodeTranslationPath` can fail too, so it
				// stays inside the guard: a missing translation must not fail the request.
				const translationPath = await this.getNodeTranslationPath({
					nodeSourcePath: sourcePath,
					longNodeType: description.name,
					locale,
				});

				const translation = await readFile(translationPath, 'utf8');
				// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
				description.translation = JSON.parse(translation);
			} catch {
				// ignore - no translation exists at path
			}
		}

		return description;
	}

	getByName(nodeType: string): INodeType | IVersionedNodeType {
		return this.loadNodesAndCredentials.getNode(nodeType).type;
	}

	getByNameAndVersion(nodeType: string, version?: number): INodeType {
		const origType = nodeType;

		const { baseName, isSyntheticTool } = this.resolveBaseName(nodeType);

		// If an existing node name ends in `Tool`, then return that node, instead of creating a fake Tool node
		if (nodeType.endsWith('Tool') && !isSyntheticTool) {
			const node = this.loadNodesAndCredentials.getNode(nodeType);
			const toolNodeType = NodeHelpers.getVersionedNodeType(node.type, version);
			return withMarks(toolNodeType, this.getVersionMarks(nodeType, node.type, version));
		}

		const node = this.loadNodesAndCredentials.getNode(baseName);
		const versionedNodeType = NodeHelpers.getVersionedNodeType(node.type, version);
		// Checked on the base node. A synthetic tool gets the mark of its base node.
		const marks = this.getVersionMarks(baseName, node.type, version);
		if (isSyntheticTool && typeof versionedNodeType.supplyData === 'function') {
			throw new UnexpectedError('Node already has a `supplyData` method', {
				extra: { nodeType: baseName },
			});
		}

		if (shouldAssignExecuteMethod(versionedNodeType)) {
			versionedNodeType.execute = async function (this: ExecuteContext) {
				const routingNode = new RoutingNode(this, versionedNodeType);
				const data = await routingNode.runNode();
				return data ?? [];
			};
		}

		if (!isSyntheticTool) return withMarks(versionedNodeType, marks);

		// Cache key must include the version: a base node can be usable as a tool
		// at several versions (e.g. Notion v2 vs v3), and they must not collide.
		// Version 0 resolves to the default version, so it shares that entry.
		const cacheKey = `${origType}?version=${version || 'default'}`;
		const { loadedNodes } = this.loadNodesAndCredentials;
		if (cacheKey in loadedNodes) {
			return withMarks(loadedNodes[cacheKey].type as INodeType, marks);
		}

		const isHitlTool = isHitlToolType(origType);

		if (!satisfiesToolCapability(origType, versionedNodeType)) {
			throw new UserError('Node cannot be used as a tool', { extra: { nodeType: baseName } });
		}

		// Instead of modifying the existing type, we extend it into a new type object
		const clonedProperties = Object.create(
			versionedNodeType.description.properties,
		) as INodeTypeDescription['properties'];
		const clonedDescription = Object.create(versionedNodeType.description, {
			properties: { value: clonedProperties, writable: isHitlTool },
		}) as INodeTypeDescription;
		const clonedNode = Object.create(versionedNodeType, {
			description: { value: clonedDescription },
		}) as INodeType;

		// For HITL tools, use convertNodeToHitlTool; for regular AI tools, use convertNodeToAiTool
		const tool = isHitlTool ? convertNodeToHitlTool(clonedNode) : convertNodeToAiTool(clonedNode);

		loadedNodes[cacheKey] = { sourcePath: '', type: tool };
		return withMarks(tool, marks);
	}

	getKnownTypes() {
		return this.loadNodesAndCredentials.knownNodes;
	}

	/**
	 * The `typeVersion`s this instance can resolve for a node type. Returns
	 * `undefined` when the type is unknown or fails to load (a warning is logged
	 * for anything but a plain unrecognized type), and `[]` when the type exists
	 * but no version satisfies the request — e.g. a synthetic tool name (`…Tool`)
	 * whose base node cannot be used as a tool (`…HitlTool` has no such
	 * requirement). Unlike `getByNameAndVersion`, never registers synthetic tools
	 * or mutates the registry, though resolving a known type may trigger its lazy
	 * module load.
	 */
	getSupportedVersions(nodeTypeName: string): number[] | undefined {
		// The whole resolution runs fail-closed: name lookups use `in`, so a
		// hostile name (e.g. `n8n-nodes-base.constructor`) can surface
		// prototype-chain values that throw at any of the reads below. Fold any
		// such failure into "unknown type" instead of failing the caller.
		try {
			const { baseName, isSyntheticTool } = this.resolveBaseName(nodeTypeName);

			const { type } = this.loadNodesAndCredentials.getNode(baseName);
			const isAvailable = (version: number) =>
				!this.nodeSoftExclude.isVersionExcluded(baseName, version);

			if ('nodeVersions' in type) {
				return Object.entries(type.nodeVersions)
					.filter(
						([, versioned]) => !isSyntheticTool || satisfiesToolCapability(nodeTypeName, versioned),
					)
					.map(([version]) => Number(version))
					.filter(isAvailable);
			}

			if (isSyntheticTool && !satisfiesToolCapability(nodeTypeName, type)) return [];

			return allVersions(type).filter(isAvailable);
		} catch (error) {
			if (!(error instanceof UnrecognizedNodeTypeError)) {
				this.logger.warn('Failed to resolve node type while listing supported versions', {
					nodeType: nodeTypeName,
					error: ensureError(error).message,
				});
			}
			return undefined;
		}
	}

	async getNodeTranslationPath({
		nodeSourcePath,
		longNodeType,
		locale,
	}: {
		nodeSourcePath: string;
		longNodeType: string;
		locale: string;
	}) {
		const nodeDir = dirname(nodeSourcePath);
		const maxVersion = await this.getMaxVersion(nodeDir);
		const nodeType = longNodeType.replace('n8n-nodes-base.', '');

		return maxVersion
			? join(nodeDir, `v${maxVersion}`, 'translations', locale, `${nodeType}.json`)
			: join(nodeDir, 'translations', locale, `${nodeType}.json`);
	}

	private async getMaxVersion(dir: string) {
		const entries = await readdir(dir, { withFileTypes: true });

		const dirnames = entries.reduce<string[]>((acc, cur) => {
			if (this.isVersionedDirname(cur)) acc.push(cur.name);
			return acc;
		}, []);

		if (!dirnames.length) return null;

		return Math.max(...dirnames.map((d) => parseInt(d.charAt(1), 10)));
	}

	private isVersionedDirname(dirent: Dirent) {
		if (!dirent.isDirectory()) return false;

		const ALLOWED_VERSIONED_DIRNAME_LENGTH = [2, 3]; // e.g. v1, v10

		return (
			ALLOWED_VERSIONED_DIRNAME_LENGTH.includes(dirent.name.length) &&
			dirent.name.toLowerCase().startsWith('v')
		);
	}

	getNodeTypeDescriptions(nodeTypes: NeededNodeType[]): INodeTypeDescription[] {
		return nodeTypes.map(({ name: nodeTypeName, version: nodeTypeVersion }) => {
			const { baseName, isSyntheticTool } = this.resolveBaseName(nodeTypeName);

			const nodeType = this.loadNodesAndCredentials.getNode(baseName);
			const { description } = NodeHelpers.getVersionedNodeType(nodeType.type, nodeTypeVersion);

			const descriptionCopy = isSyntheticTool
				? this.buildSyntheticToolDescription(nodeTypeName, description)
				: { ...description };
			Object.assign(
				descriptionCopy,
				this.getVersionMarks(baseName, nodeType.type, nodeTypeVersion),
			);

			// TODO: do we still need this?
			descriptionCopy.name = descriptionCopy.name.startsWith('n8n-nodes')
				? descriptionCopy.name
				: `n8n-nodes-base.${descriptionCopy.name}`; // nodes-base nodes are unprefixed

			return descriptionCopy;
		});
	}

	/**
	 * Rebuilds a synthetic tool's description from a plain copy of its base node.
	 * `getByNameAndVersion` returns a prototype-backed tool type whose fields are
	 * lost when the description is serialized to the task runner, so we can't reuse it.
	 */
	private buildSyntheticToolDescription(
		nodeTypeName: string,
		description: INodeTypeDescription,
	): INodeTypeDescription {
		if (isHitlToolType(nodeTypeName)) {
			return convertNodeToHitlTool({ description: deepCopy(description) }).description;
		}

		// Object-form `usableAsTool` carries replacements to apply before conversion
		const base =
			typeof description.usableAsTool === 'object'
				? { ...deepCopy(description), ...description.usableAsTool?.replacements }
				: deepCopy(description);
		return convertNodeToAiTool({ description: base }).description;
	}
}
