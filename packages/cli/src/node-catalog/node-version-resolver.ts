import type { INodeTypeDescription } from 'n8n-workflow';

/**
 * Returns the latest version of a node type, or undefined when the type is unknown.
 * Has the shape of the `NodeVersionResolver` of `@n8n/workflow-sdk`.
 */
export type LatestNodeVersionResolver = (nodeType: string) => number | undefined;

/** A tool variant (`gmailTool`, `gmailHitlTool`) has the versions of its base node. */
const TOOL_VARIANT_SUFFIX = /(?:HitlTool|Tool)$/;

function highestVersion(description: INodeTypeDescription): number | undefined {
	const versions = Array.isArray(description.version) ? description.version : [description.version];
	let highest: number | undefined;
	for (const version of versions) {
		if (typeof version !== 'number' || !Number.isFinite(version)) continue;
		if (highest === undefined || version > highest) highest = version;
	}
	return highest;
}

/**
 * Index the latest version of each node type.
 * A versioned node has more than one description, so the highest version of all of them is used.
 */
export function indexLatestNodeVersions(
	descriptions: Iterable<INodeTypeDescription>,
): Map<string, number> {
	const latest = new Map<string, number>();
	for (const description of descriptions) {
		const version = highestVersion(description);
		if (version === undefined) continue;
		const known = latest.get(description.name);
		if (known === undefined || version > known) latest.set(description.name, version);
	}
	return latest;
}

/**
 * Create a resolver for the SDK from the loaded node type descriptions.
 * The SDK needs it when workflow code does not give a node version. The resolver
 * knows each installed node, which includes community and custom nodes.
 */
export function createNodeVersionResolver(
	latestVersions: ReadonlyMap<string, number>,
): LatestNodeVersionResolver {
	return (nodeType) => {
		const version = latestVersions.get(nodeType);
		if (version !== undefined) return version;
		const baseType = nodeType.replace(TOOL_VARIANT_SUFFIX, '');
		return baseType === nodeType ? undefined : latestVersions.get(baseType);
	};
}
