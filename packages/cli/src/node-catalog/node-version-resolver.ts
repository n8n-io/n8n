import {
	getDefaultNodeVersion,
	selectDefaultNodeDescription,
} from '@n8n/ai-utilities/node-catalog';
import type { INodeTypeDescription } from 'n8n-workflow';

/**
 * Returns the default version of a node type, or undefined when the type is unknown.
 * Has the shape of the `NodeVersionResolver` of `@n8n/workflow-sdk`.
 */
export type DefaultNodeVersionResolver = (nodeType: string) => number | undefined;

/** A tool variant (`gmailTool`, `gmailHitlTool`) has the versions of its base node. */
const TOOL_VARIANT_SUFFIX = /(?:HitlTool|Tool)$/;

const isVersionNumber = (version: unknown): version is number =>
	typeof version === 'number' && Number.isFinite(version);

/** A community node can give a version that is not a number. Such a description has no default. */
function hasVersionNumber(description: INodeTypeDescription): boolean {
	const versions: unknown[] = Array.isArray(description.version)
		? description.version
		: [description.version];
	return versions.some(isVersionNumber);
}

/**
 * Index the default version of each node type. This is the version that a new node gets,
 * and it is not always the latest: a newer version can be opt-in.
 * A versioned node has more than one description, so all of them are read together.
 * `get_node_types` uses the same rule, so the SDK and the type definitions agree.
 */
export function indexDefaultNodeVersions(
	descriptions: Iterable<INodeTypeDescription>,
): Map<string, number> {
	const byName = new Map<string, INodeTypeDescription[]>();
	for (const description of descriptions) {
		if (!hasVersionNumber(description)) continue;
		const group = byName.get(description.name);
		if (group) group.push(description);
		else byName.set(description.name, [description]);
	}

	const defaults = new Map<string, number>();
	for (const [name, group] of byName) {
		const description = selectDefaultNodeDescription(group);
		if (!description) continue;
		const version = getDefaultNodeVersion(description);
		if (isVersionNumber(version)) defaults.set(name, version);
	}
	return defaults;
}

/**
 * Create a resolver for the SDK from the loaded node type descriptions.
 * The SDK needs it when workflow code does not give a node version. The resolver
 * knows each installed node, which includes community and custom nodes.
 */
export function createNodeVersionResolver(
	defaultVersions: ReadonlyMap<string, number>,
): DefaultNodeVersionResolver {
	return (nodeType) => {
		const version = defaultVersions.get(nodeType);
		if (version !== undefined) return version;
		const baseType = nodeType.replace(TOOL_VARIANT_SUFFIX, '');
		return baseType === nodeType ? undefined : defaultVersions.get(baseType);
	};
}
