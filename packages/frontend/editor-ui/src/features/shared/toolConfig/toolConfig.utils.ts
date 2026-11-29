import { UNSUPPORTED_AGENT_NODE_TOOL_OPERATIONS } from '@n8n/api-types';
import type { INodeTypeDescription } from 'n8n-workflow';
import { deepCopy, isINodePropertyOptions } from 'n8n-workflow';

import { CUSTOM_API_CALL_KEY } from '@/app/constants/parameters';

/** Operations hidden from standalone node tool forms (waiting operations and Custom API Call). */
export const DEFAULT_HIDDEN_NODE_TOOL_OPERATIONS = [
	...UNSUPPORTED_AGENT_NODE_TOOL_OPERATIONS,
	CUSTOM_API_CALL_KEY,
] as const;

/**
 * Returns a copy of the description with the given option values removed from
 * every `resource` or `operation` property. Defaults pointing at a removed
 * option are remapped to the first remaining option.
 */
export function omitOperationOptions(
	description: INodeTypeDescription,
	optionValues: readonly string[],
): INodeTypeDescription {
	const copy = deepCopy(description);

	for (const property of copy.properties) {
		if (
			(property.name !== 'resource' && property.name !== 'operation') ||
			!Array.isArray(property.options)
		)
			continue;

		property.options = property.options.filter(
			(option) =>
				!isINodePropertyOptions(option) ||
				typeof option.value !== 'string' ||
				!optionValues.includes(option.value),
		);

		if (typeof property.default !== 'string' || !optionValues.includes(property.default)) continue;

		const firstRemainingOption = property.options.find(isINodePropertyOptions);
		if (firstRemainingOption) property.default = firstRemainingOption.value;
	}

	return copy;
}
