import {
	NodeHelpers,
	isINodeProperties,
	isINodePropertyCollection,
	isINodePropertyOptions,
	type INodeProperties,
	type INodePropertyCollection,
	type INodePropertyOptions,
	type NodeParameterValueType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import isEmpty from 'lodash/isEmpty';
import type { INodeUi } from '@/Interface';
import { MASK } from '@/app/utils/maskSecret';
import { getInactiveCredentials } from '@/app/utils/nodeTypesUtils';

/**
 * Returns the versions that the version picker lists, highest first, the version to tag as latest,
 * and the listed versions that are deprecated. Latest is never hidden or deprecated.
 * A hidden version, or a version above the latest one, is listed only when the node uses it.
 * A deprecated version above the latest one stays listed, so the picker can show why it is greyed out.
 */
export function getNodeVersionChoices(
	versions: number[],
	isHidden: (version: number) => boolean,
	isDeprecated: (version: number) => boolean,
	currentVersion: number,
	defaultVersion: number | undefined,
): { latest: number | undefined; listed: number[]; deprecated: number[] } {
	const latest = NodeHelpers.getLatestSupportedVersion(
		versions,
		(version) => !isHidden(version) && !isDeprecated(version),
		defaultVersion,
	);

	const listed = versions
		.filter(
			(version) =>
				version === currentVersion ||
				(!isHidden(version) &&
					(latest === undefined || version <= latest || isDeprecated(version))),
		)
		.sort((a, b) => b - a);

	return { latest, listed, deprecated: listed.filter(isDeprecated) };
}

type NodeVersionLookup = {
	getNodeVersions: (type: string) => number[];
	getNodeType: (type: string, version?: number) => INodeTypeDescription | null;
	isNodeDeprecated: (node: { type: string; typeVersion: number }) => boolean;
};

/** Returns the version choices of a node from the loaded node types. */
export function getLoadedNodeVersionChoices(
	nodeTypes: NodeVersionLookup,
	type: string,
	typeVersion: number,
) {
	return getNodeVersionChoices(
		nodeTypes.getNodeVersions(type),
		(version) => nodeTypes.getNodeType(type, version)?.hidden === true,
		(version) => nodeTypes.isNodeDeprecated({ type, typeVersion: version }),
		typeVersion,
		// The server reads the base description. Where the newest version leaves it out, the result is the same while the default is the highest version.
		nodeTypes.getNodeType(type)?.defaultVersion,
	);
}

/** Returns the name of every password parameter, at any depth. */
export function collectPasswordNames(
	properties: Array<INodeProperties | INodePropertyOptions | INodePropertyCollection>,
	names = new Set<string>(),
): Set<string> {
	for (const property of properties) {
		if (isINodePropertyCollection(property)) {
			collectPasswordNames(property.values, names);
		} else if (isINodeProperties(property)) {
			if (property.typeOptions?.password) names.add(property.name);
			if (property.options) collectPasswordNames(property.options, names);
		}
	}

	return names;
}

/**
 * Returns the text that the version change banner shows for a value.
 * `properties` are the parameters of the version that the value belongs to.
 */
export function formatVersionChangeValue(
	value: NodeParameterValueType,
	path: Array<string | number>,
	properties: INodeProperties[],
	passwordNames: Set<string>,
): string {
	// ponytail: masking is by name, so a parameter that shares its name with a password
	// parameter is masked too, and a nested option value renders raw. Resolve the parameter
	// by path if either becomes a problem. A caller with no description has no names to pass,
	// so the banner masks every value in that case.
	const leaf = path.findLast((segment) => typeof segment === 'string');
	if (typeof leaf === 'string' && passwordNames.has(leaf)) return MASK;

	if (path.length === 1) {
		for (const property of properties) {
			if (property.name !== path[0]) continue;
			const labelOf = (selected: unknown) =>
				property.options?.find((item) => isINodePropertyOptions(item) && item.value === selected)
					?.name;

			if (property.type === 'options') {
				const label = labelOf(value);
				if (label !== undefined) return label;
			}
			if (property.type === 'multiOptions' && Array.isArray(value) && value.length > 0) {
				const labels = value.map(labelOf);
				if (!labels.includes(undefined)) return labels.join(', ');
			}
		}
	}

	if (typeof value === 'object') {
		return JSON.stringify(value, (key, nested: unknown) =>
			passwordNames.has(key) ? MASK : nested,
		);
	}

	return String(value);
}

/**
 * Returns the first message for the assistant after a node version change.
 * Pass only the texts that the version change banner shows. It masks password parameters only,
 * so other values reach the assistant as typed.
 */
export function buildVersionChangeAssistantMessage(summary: {
	nodeName: string;
	fromVersion: number;
	toVersion: number;
	needsAttention: string[];
	setAside: Array<{ name: string; label: string; value: string }>;
	changedDefaults: Array<{ label: string; oldValue: string; newValue: string }>;
}): string {
	const ask =
		summary.needsAttention.length > 0
			? 'Help me set the parameters that still need a value.'
			: 'Help me decide what to do with the values that did not carry over.';
	// JSON.stringify escapes line breaks, so a multi-line value stays on one row.
	const sections = [
		`I updated the ${JSON.stringify(summary.nodeName)} node from version ${summary.fromVersion} to version ${summary.toVersion}. ${ask}`,
	];

	if (summary.needsAttention.length > 0) {
		sections.push(
			[
				'Fields that still need a value:',
				...summary.needsAttention.map((label) => `- ${label}`),
			].join('\n'),
		);
	}

	if (summary.setAside.length > 0) {
		sections.push(
			[
				'Values that did not carry over:',
				...summary.setAside.map(
					({ name, label, value }) =>
						`- ${name === label ? JSON.stringify(label) : `${label} (${JSON.stringify(name)})`}: ${JSON.stringify(value)}`,
				),
			].join('\n'),
		);
	}

	if (summary.changedDefaults.length > 0) {
		sections.push(
			[
				'Defaults that changed:',
				...summary.changedDefaults.map(
					({ label, oldValue, newValue }) =>
						`- ${label}: ${JSON.stringify(oldValue)} -> ${JSON.stringify(newValue)}`,
				),
			].join('\n'),
		);
	}

	return sections.join('\n\n');
}

/**
 * Returns the lookup keys of what the new version adds: a parameter path such as `options.timeout`,
 * or `path=value` for a new dropdown value.
 */
export function getNewParameterPaths(
	...args: Parameters<typeof NodeHelpers.getNodeVersionAdditions>
): string[] {
	return NodeHelpers.getNodeVersionAdditions(...args).map((addition) =>
		addition.kind === 'parameter' ? addition.path : `${addition.path}=${addition.value}`,
	);
}

/**
 * Checks a parameter path from the panel against the new paths. A repeated collection puts an
 * index in the path (`rows[0].timeout`), while the new paths have none (`rows.timeout`).
 * A dropdown value comes after the first `=`. Leave it as it is.
 */
export function isNewParameterPath(newPaths: ReadonlySet<string>, path: string): boolean {
	const eq = path.indexOf('=');
	if (eq === -1) return newPaths.has(path.replace(/\[\d+\](?=\.)/g, ''));
	// Before the `=`, the path of a repeated dropdown ends in an index (`values[0]=foo`).
	return newPaths.has(path.slice(0, eq).replace(/\[\d+\](?=\.|$)/g, '') + path.slice(eq));
}

// An empty value gives the user nothing to set again, so the banner leaves it out.
// Telemetry does not count such a value either.
const isBlank = (value: NodeParameterValueType) =>
	value === '' ||
	value === null ||
	value === undefined ||
	(typeof value === 'object' && isEmpty(value));

/** Returns the set-aside values that the version change banner lists. */
export function getVisibleSetAside<T extends { value: NodeParameterValueType }>(
	setAside: readonly T[],
): T[] {
	return setAside.filter(({ value }) => !isBlank(value));
}

/** Returns the types of the dropped credentials that the node does not use with its current values. */
export function getUnusedDroppedCredentials(
	node: INodeUi,
	nodeType: INodeTypeDescription,
	droppedCredentials: readonly string[],
): string[] {
	const inactive = getInactiveCredentials(node, nodeType);

	return droppedCredentials.filter((type) => inactive.includes(type));
}
