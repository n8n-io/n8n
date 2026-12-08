import { HIDDEN_FROM_SPEC } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

const isHidden = (node: unknown): boolean =>
	isRecord(node) && (node[HIDDEN_FROM_SPEC] === true || isHidden(node.schema));

/** Removes the properties and parameters marked hidden from the spec, in place. */
export function removeHiddenFromSpec(node: unknown): void {
	if (Array.isArray(node)) {
		node.forEach(removeHiddenFromSpec);
		return;
	}

	if (!isRecord(node)) return;

	const { parameters, properties } = node;
	if (Array.isArray(parameters)) {
		const shown = parameters.filter((parameter) => !isHidden(parameter));
		if (shown.length) node.parameters = shown;
		else delete node.parameters;
	}

	if (isRecord(properties)) {
		const hidden = Object.keys(properties).filter((key) => isHidden(properties[key]));
		for (const key of hidden) delete properties[key];
		if (Array.isArray(node.required)) {
			node.required = node.required.filter((key) => !hidden.includes(key));
		}
	}

	Object.values(node).forEach(removeHiddenFromSpec);
}
