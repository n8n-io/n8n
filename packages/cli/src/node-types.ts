import { Service } from '@n8n/di';
import type { NeededNodeType } from '@n8n/task-runner';
import type { Dirent } from 'fs';
import { readdir } from 'fs/promises';
import { RoutingNode } from 'n8n-core';
import type { ExecuteContext } from 'n8n-core';
import type { INodeType, INodeTypeDescription, INodeTypes, IVersionedNodeType } from 'n8n-workflow';
<<<<<<< HEAD
import { NodeHelpers, UnexpectedError, UserError } from 'n8n-workflow';
import { join, dirname } from 'path';

import { LoadNodesAndCredentials } from './load-nodes-and-credentials';
import { shouldAssignExecuteMethod } from './utils';
=======
import { deepCopy, isHitlToolType, NodeHelpers, NodeVersionNotFoundError } from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import { join, dirname } from 'path';

import { LoadNodesAndCredentials } from './load-nodes-and-credentials';
import { NodeSoftExcludeService } from './node-soft-exclude/node-soft-exclude.service';
import { convertNodeToAiTool, convertNodeToHitlTool } from './tool-generation';
import { satisfiesToolCapability, shouldAssignExecuteMethod, stripToolSuffix } from './utils';
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))

function allVersions(type: INodeType | IVersionedNodeType): number[] {
	if ('nodeVersions' in type) return Object.keys(type.nodeVersions).map(Number);
	const { version } = type.description;
	return Array.isArray(version) ? [...version] : [version];
}

/**
 * A copy of the node type whose description is marked deprecated and hidden. The loaded node type
 * stays as it is, because several versions can share one description object.
 */
function markBlocked(nodeType: INodeType): INodeType {
	const { description } = nodeType;
	const mark = { value: true, enumerable: true, writable: true, configurable: true };
	const marked = Object.create(Object.getPrototypeOf(description) as object, {
		...Object.getOwnPropertyDescriptors(description),
		deprecated: mark,
		hidden: mark,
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
<<<<<<< HEAD
	constructor(private readonly loadNodesAndCredentials: LoadNodesAndCredentials) {}
=======
	constructor(
		private readonly logger: Logger,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
		private readonly nodeSoftExclude: NodeSoftExcludeService,
	) {}

	/**
	 * Throws for a soft-excluded node version, as for a version that does not exist. Returns
	 * whether the version is blocked. The caller then marks it as deprecated and hidden, so the
	 * deprecated-node checks freeze it.
	 */
	private applySoftExclude(
		nodeTypeName: string,
		type: INodeType | IVersionedNodeType,
		version: number | undefined,
	): boolean {
		const resolvedVersion = resolveVersion(type, version);
		if (this.nodeSoftExclude.isVersionExcluded(nodeTypeName, resolvedVersion)) {
			const available = allVersions(type).filter(
				(v) => !this.nodeSoftExclude.isVersionExcluded(nodeTypeName, v),
			);
			throw new NodeVersionNotFoundError(nodeTypeName, resolvedVersion, available);
		}

		return this.nodeSoftExclude.getBlockReason(nodeTypeName, resolvedVersion) !== undefined;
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
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))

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
		if (this.applySoftExclude(nodeTypeName, nodeType.type, version)) {
			descriptionCopy.deprecated = true;
			descriptionCopy.hidden = true;
		}

<<<<<<< HEAD
		return { description: { ...description }, sourcePath: nodeType.sourcePath };
=======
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
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
	}

	getByName(nodeType: string): INodeType | IVersionedNodeType {
		return this.loadNodesAndCredentials.getNode(nodeType).type;
	}

	getByNameAndVersion(nodeType: string, version?: number): INodeType {
		const origType = nodeType;

		const toolRequested = nodeType.endsWith('Tool');

		// If an existing node name ends in `Tool`, then return that node, instead of creating a fake Tool node
		if (toolRequested && this.loadNodesAndCredentials.recognizesNode(nodeType)) {
			const node = this.loadNodesAndCredentials.getNode(nodeType);
			const toolNodeType = NodeHelpers.getVersionedNodeType(node.type, version);
			const blocked = this.applySoftExclude(nodeType, node.type, version);
			return blocked ? markBlocked(toolNodeType) : toolNodeType;
		}

		// Make sure the nodeType to actually get from disk is the un-wrapped type
		if (toolRequested) {
			nodeType = nodeType.replace(/Tool$/, '');
		}

		const node = this.loadNodesAndCredentials.getNode(nodeType);
		const versionedNodeType = NodeHelpers.getVersionedNodeType(node.type, version);
<<<<<<< HEAD
		if (toolRequested && typeof versionedNodeType.supplyData === 'function') {
			throw new UnexpectedError('Node already has a `supplyData` method', { extra: { nodeType } });
=======
		// Checked on the base node. A synthetic tool gets the mark of its base node.
		const blocked = this.applySoftExclude(baseName, node.type, version);
		const withMark = (type: INodeType) => (blocked ? markBlocked(type) : type);
		if (isSyntheticTool && typeof versionedNodeType.supplyData === 'function') {
			throw new UnexpectedError('Node already has a `supplyData` method', {
				extra: { nodeType: baseName },
			});
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
		}

		if (shouldAssignExecuteMethod(versionedNodeType)) {
			versionedNodeType.execute = async function (this: ExecuteContext) {
				const routingNode = new RoutingNode(this, versionedNodeType);
				const data = await routingNode.runNode();
				return data ?? [];
			};
		}

<<<<<<< HEAD
		if (!toolRequested) return versionedNodeType;

		if (!versionedNodeType.description.usableAsTool)
			throw new UserError('Node cannot be used as a tool', { extra: { nodeType } });
=======
		if (!isSyntheticTool) return withMark(versionedNodeType);
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))

		const { loadedNodes } = this.loadNodesAndCredentials;
<<<<<<< HEAD
		if (origType in loadedNodes) {
			return loadedNodes[origType].type as INodeType;
=======
		if (cacheKey in loadedNodes) {
			return withMark(loadedNodes[cacheKey].type as INodeType);
		}

		const isHitlTool = isHitlToolType(origType);

		if (!satisfiesToolCapability(origType, versionedNodeType)) {
			throw new UserError('Node cannot be used as a tool', { extra: { nodeType: baseName } });
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
		}

		// Instead of modifying the existing type, we extend it into a new type object
		const clonedProperties = Object.create(
			versionedNodeType.description.properties,
		) as INodeTypeDescription['properties'];
		const clonedDescription = Object.create(versionedNodeType.description, {
			properties: { value: clonedProperties },
		}) as INodeTypeDescription;
		const clonedNode = Object.create(versionedNodeType, {
			description: { value: clonedDescription },
		}) as INodeType;
<<<<<<< HEAD
		const tool = this.loadNodesAndCredentials.convertNodeToAiTool(clonedNode);
		loadedNodes[nodeType + 'Tool'] = { sourcePath: '', type: tool };
		return tool;
=======

		// For HITL tools, use convertNodeToHitlTool; for regular AI tools, use convertNodeToAiTool
		const tool = isHitlTool ? convertNodeToHitlTool(clonedNode) : convertNodeToAiTool(clonedNode);

		loadedNodes[cacheKey] = { sourcePath: '', type: tool };
		return withMark(tool);
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
	}

	getKnownTypes() {
		return this.loadNodesAndCredentials.knownNodes;
	}

<<<<<<< HEAD
=======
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

>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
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
			const nodeType = this.loadNodesAndCredentials.getNode(nodeTypeName);
			const { description } = NodeHelpers.getVersionedNodeType(nodeType.type, nodeTypeVersion);

<<<<<<< HEAD
			const descriptionCopy = { ...description };
=======
			const descriptionCopy = isSyntheticTool
				? this.buildSyntheticToolDescription(nodeTypeName, description)
				: { ...description };
			if (this.applySoftExclude(baseName, nodeType.type, nodeTypeVersion)) {
				descriptionCopy.deprecated = true;
				descriptionCopy.hidden = true;
			}
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))

			// TODO: do we still need this?
			descriptionCopy.name = descriptionCopy.name.startsWith('n8n-nodes')
				? descriptionCopy.name
				: `n8n-nodes-base.${descriptionCopy.name}`; // nodes-base nodes are unprefixed

			return descriptionCopy;
		});
	}
}
