import { checkConditions, isINodePropertyOptions } from 'n8n-workflow';
import type { INodeProperties, INodePropertyOptions, INodeTypeDescription } from 'n8n-workflow';

export type NodeAction = { key: string; label: string };

/** `heading` is `undefined` for a node whose operations do not belong to a resource. */
export type NodeActionGroup = { heading: string | undefined; actions: NodeAction[] };

const CUSTOM_API_CALL_KEY = '__CUSTOM_API_CALL__';

// Actions stand for a new node, so they use the latest version, like the node creator.
function defaultVersionOf(node: INodeTypeDescription): number {
	if (typeof node.defaultVersion === 'number') return node.defaultVersion;
	return Array.isArray(node.version) ? Math.max(...node.version) : node.version;
}

function isForVersion(property: INodeProperties, version: number): boolean {
	const { show, hide } = property.displayOptions ?? {};
	if (show?.['@version'] && !checkConditions(show['@version'], [version])) return false;
	return !hide?.['@version'] || !checkConditions(hide['@version'], [version]);
}

const isRealOption = (option: INodePropertyOptions) =>
	!['*', '', ' '].includes(option.name) && option.value !== CUSTOM_API_CALL_KEY;

/**
 * Lists the actions of a node, grouped by resource, from its resource and operation properties.
 * It covers the common node shapes. A node without an operation property has no actions.
 */
export function getNodeActions(node: INodeTypeDescription): NodeActionGroup[] {
	const version = defaultVersionOf(node);
	const properties = node.properties ?? [];

	const resource = properties.find((p) => p.name === 'resource' && isForVersion(p, version));
	const resources = (resource?.options ?? [])
		.filter(isINodePropertyOptions)
		.filter((option) => option.value !== CUSTOM_API_CALL_KEY);

	if (resources.length > 0) {
		return resources.flatMap((resourceOption): NodeActionGroup[] => {
			const operation = properties.find(
				(p) =>
					p.name === 'operation' &&
					isForVersion(p, version) &&
					(p.displayOptions?.show?.resource?.includes(resourceOption.value) ??
						resources.length === 1),
			);
			const actions = (operation?.options ?? [])
				.filter(isINodePropertyOptions)
				.filter(isRealOption)
				.map((option) => ({
					key: `${String(resourceOption.value)}:${String(option.value)}`,
					label: option.action ?? `${resourceOption.name} ${option.name}`,
				}));
			return actions.length > 0 ? [{ heading: resourceOption.name, actions }] : [];
		});
	}

	const operation =
		properties.find((p) => p.name === 'operation' && isForVersion(p, version)) ??
		properties.find((p) => p.name === 'operation');
	const actions = (operation?.options ?? [])
		.filter(isINodePropertyOptions)
		.filter(isRealOption)
		.map((option) => ({ key: String(option.value), label: option.action ?? option.name }));

	return actions.length > 0 ? [{ heading: undefined, actions }] : [];
}
