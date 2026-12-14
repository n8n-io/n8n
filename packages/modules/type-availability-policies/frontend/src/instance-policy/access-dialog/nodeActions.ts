import { getNodeOperations, isINodePropertyOptions } from 'n8n-workflow';
import type { INodePropertyOptions, INodeTypeDescription } from 'n8n-workflow';

export type NodeAction = { key: string; label: string };

/** `heading` is `undefined` for a node whose operations do not belong to a resource. */
export type NodeActionGroup = { heading: string | undefined; actions: NodeAction[] };

const CUSTOM_API_CALL_KEY = '__CUSTOM_API_CALL__';

const isRealOption = (option: INodePropertyOptions) =>
	!['*', '', ' '].includes(option.name) && option.value !== CUSTOM_API_CALL_KEY;

/**
 * Lists the actions of a node, grouped by resource, from its resource and operation properties.
 * It covers the common node shapes. A node without an operation property has no actions.
 */
export function getNodeActions(node: INodeTypeDescription): NodeActionGroup[] {
	// A node with a resource property for each source can give the same action more than once.
	const seen = new Set<string>();

	return getNodeOperations(node).groups.flatMap(({ resource, operation }): NodeActionGroup[] => {
		const actions = (operation.options ?? [])
			.filter(isINodePropertyOptions)
			.filter(isRealOption)
			.map((option) =>
				resource
					? {
							key: `${String(resource.value)}:${String(option.value)}`,
							label: option.action ?? `${resource.name} ${option.name}`,
						}
					: { key: String(option.value), label: option.action ?? option.name },
			)
			.filter(({ key }) => !seen.has(key) && seen.add(key));
		return actions.length > 0 ? [{ heading: resource?.name, actions }] : [];
	});
}
