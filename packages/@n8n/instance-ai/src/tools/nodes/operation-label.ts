import type { NodeDescription } from '../../types';

type NodeProperty = NodeDescription['properties'][number];

export interface ResolvedParameter {
	value: string;
	label: string;
}

function isShownForResource(property: NodeProperty, resource: string | undefined): boolean {
	const shownFor = property.displayOptions?.show?.resource;
	if (!Array.isArray(shownFor)) return true;
	return resource !== undefined && shownFor.includes(resource);
}

/**
 * Resolves a parameter of a node to its value and its option label.
 *
 * A split node declares one `operation` property for each resource, so the same operation
 * value can carry a different label under another resource. Only the properties shown for
 * the resolved resource may name it. An omitted parameter falls back to the node default.
 * With `nullIsSet`, a stored `null` stays `null` and names no option.
 */
export function createParameterResolver(
	properties: NodeDescription['properties'],
	parameters: Record<string, unknown>,
	options: { nullIsSet?: boolean } = {},
) {
	return (name: string, resource?: string): ResolvedParameter | undefined => {
		const declaredBy = properties.filter(
			(property) => property.name === name && isShownForResource(property, resource),
		);
		const stored = parameters[name];
		const value =
			stored === undefined || (stored === null && !options.nullIsSet)
				? declaredBy[0]?.default
				: stored;
		if (typeof value !== 'string' || value.length === 0) return undefined;
		const option = declaredBy
			.flatMap((property) => property.options ?? [])
			.find((candidate) => candidate.value === value);
		return { value, label: option?.name ?? value };
	};
}

/** The "Resource > Operation" label of a node, or an empty string when it has neither. */
export function resourceOperationLabel(
	resolveParameter: ReturnType<typeof createParameterResolver>,
): string {
	const resource = resolveParameter('resource');
	const operation = resolveParameter('operation', resource?.value);
	return [resource?.label, operation?.label].filter(Boolean).join(' > ');
}
