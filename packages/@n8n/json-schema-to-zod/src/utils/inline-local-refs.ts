import type { JsonSchema } from '../types';

const LOCAL_REF_PATTERN = /^#\/(\$defs|definitions)\/([^/]+)$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Replace local `$ref`s (`#/$defs/Name`, `#/definitions/Name`) with the schema they point to.
 *
 * Pydantic-based producers (for example the MCP Python SDK and FastMCP) put every model-typed
 * field in `$defs`. Keywords next to a `$ref` are kept. A reference back into its own chain
 * (a recursive model) becomes an empty schema, and an unresolved reference is left as is.
 * Schemas without `$defs` or `definitions` are returned unchanged.
 */
export function inlineLocalRefs(schema: JsonSchema): JsonSchema {
	if (typeof schema !== 'object') return schema;

	const { $defs, definitions, ...rest } = schema;
	if ($defs === undefined && definitions === undefined) return schema;

	const sections: Record<string, unknown> = { $defs, definitions };

	const resolve = (ref: string): unknown => {
		const match = LOCAL_REF_PATTERN.exec(ref);
		if (!match) return undefined;
		const section = sections[match[1]];
		if (!isRecord(section)) return undefined;
		const name = decodeURIComponent(match[2]).replace(/~1/g, '/').replace(/~0/g, '~');
		return Object.prototype.hasOwnProperty.call(section, name) ? section[name] : undefined;
	};

	const inline = (node: unknown, refChain: string[]): unknown => {
		if (Array.isArray(node)) return node.map((item) => inline(item, refChain));
		if (!isRecord(node)) return node;

		if (typeof node.$ref === 'string') {
			const { $ref: ref, ...siblings } = node;
			const target = resolve(ref);
			if (isRecord(target)) {
				if (refChain.includes(ref)) return inline(siblings, refChain);
				return inline({ ...target, ...siblings }, [...refChain, ref]);
			}
		}

		return Object.fromEntries(
			Object.entries(node).map(([key, value]) => [key, inline(value, refChain)]),
		);
	};

	return inline(rest, []) as JsonSchema;
}
