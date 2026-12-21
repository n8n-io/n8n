import { checkConditions } from './node-helpers';
import type { INodeProperties, INodePropertyOptions, INodeTypeDescription } from './interfaces';
import { CUSTOM_API_CALL_KEY } from './special-node-parameters';
import { isINodePropertyOptions } from './type-guards';

export interface INodeOperationGroup {
	/** The resource that the operations belong to. It is `undefined` for a node without resources. */
	resource?: INodePropertyOptions;
	/** `true` when the node has one resource. Its operation property can then omit `show.resource`. */
	isSingleResource: boolean;
	/** The `operation` property. Its `options` are the operations of the group. */
	operation: INodeProperties;
}

export interface INodeOperations {
	/** `true` when the node has a `resource` property for its default version. */
	usesResources: boolean;
	groups: INodeOperationGroup[];
}

// A new node gets the default version, so the operations follow this version too.
function getNewNodeVersion(node: INodeTypeDescription): number {
	if (typeof node.defaultVersion === 'number') return node.defaultVersion;
	return Array.isArray(node.version) ? Math.max(...node.version) : node.version;
}

// Only `@version` conditions count. The resource conditions are matched apart from this.
function isPropertyForVersion(property: INodeProperties, version: number): boolean {
	const { show, hide } = property.displayOptions ?? {};
	if (show?.['@version'] && !checkConditions(show['@version'], [version])) return false;
	return !hide?.['@version'] || !checkConditions(hide['@version'], [version]);
}

/**
 * Finds the `operation` properties of a node for the version that a new node gets,
 * grouped by resource. The caller maps the options of each property to its own shape.
 *
 * A node can have a `resource` property for a past version and a flat `operation` property
 * for the default version. For this reason `usesResources` tells which of the two applies.
 */
export function getNodeOperations(node: INodeTypeDescription): INodeOperations {
	const version = getNewNodeVersion(node);
	const properties = node.properties ?? [];

	const resourceProperties = properties.filter(
		(property) => property.name === 'resource' && isPropertyForVersion(property, version),
	);
	if (resourceProperties.length === 0) {
		const isOperation = (property: INodeProperties) => property.name?.toLowerCase() === 'operation';
		const operation =
			properties.find(
				(property) => isOperation(property) && isPropertyForVersion(property, version),
			) ?? properties.find(isOperation);
		return {
			usesResources: false,
			groups: operation ? [{ isSingleResource: false, operation }] : [],
		};
	}

	const groups = resourceProperties.flatMap((resourceProperty) => {
		const resources = (resourceProperty.options ?? [])
			.filter(isINodePropertyOptions)
			.filter((option) => option.value !== CUSTOM_API_CALL_KEY);
		const isSingleResource = resources.length === 1;

		return resources.flatMap((resource): INodeOperationGroup[] => {
			const operation = properties.find(
				(property) =>
					property.name === 'operation' &&
					(property.displayOptions?.show?.resource?.includes(resource.value) ?? isSingleResource) &&
					isPropertyForVersion(property, version),
			);
			return operation?.options ? [{ resource, isSingleResource, operation }] : [];
		});
	});

	return { usesResources: true, groups };
}
