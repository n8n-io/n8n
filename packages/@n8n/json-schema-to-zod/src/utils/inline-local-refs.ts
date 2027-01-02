import type { JsonSchema } from '../types';

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

/**
 * Replace local `$ref`s (`#/$defs/Name`, `#/definitions/Name`, any `#/...` JSON Pointer) with the
 * schema they point to.
 *
 * Pydantic-based producers (for example the MCP Python SDK and FastMCP) put every model-typed
 * field in `$defs`. Keywords next to a `$ref` apply together with the target: `properties` and
 * `required` are combined, other keywords (such as `description`) take the sibling's value. A
 * reference back into its own chain (a recursive model) becomes an empty schema, and an unresolved
 * reference is left as is. The root `$defs` and `definitions` sections are removed.
 */
export function inlineLocalRefs(schema: JsonSchema): JsonSchema {
	if (typeof schema !== 'object') return schema;

	const resolve = (ref: string): unknown => {
		if (ref === '#') return schema;
		if (!ref.startsWith('#/')) return undefined;
		let target: unknown = schema;
		for (const raw of ref.slice(2).split('/')) {
			const token = decodeURIComponent(raw).replace(/~1/g, '/').replace(/~0/g, '~');
			if (Array.isArray(target) && /^\d+$/.test(token) && Number(token) < target.length) {
				target = target[Number(token)];
			} else if (isRecord(target) && hasOwn(target, token)) {
				target = target[token];
			} else {
				return undefined;
			}
		}
		return target;
	};

	const merge = (target: Record<string, unknown>, siblings: Record<string, unknown>) => {
		const merged: Record<string, unknown> = { ...target };
		for (const [key, value] of Object.entries(siblings)) {
			const base = merged[key];
			if (key === 'required' && Array.isArray(base) && Array.isArray(value)) {
				merged[key] = [...base, ...value.filter((item) => !base.includes(item))];
			} else if (key === 'properties' && isRecord(base) && isRecord(value)) {
				merged[key] = { ...base, ...value };
			} else {
				merged[key] = value;
			}
		}
		return merged;
	};

	const inline = (node: unknown, refChain: string[]): unknown => {
		if (Array.isArray(node)) return node.map((item) => inline(item, refChain));
		if (!isRecord(node)) return node;

		if (typeof node.$ref === 'string') {
			const { $ref: ref, ...siblings } = node;
			const target = resolve(ref);
			if (isRecord(target)) {
				if (ref === '#' || refChain.includes(ref)) return inline(siblings, refChain);
				// Only the target is inside `ref`. Its siblings are inlined on the caller's chain, so one
				// that points at the same definition is not mistaken for recursion.
				return merge(
					inline(target, [...refChain, ref]) as Record<string, unknown>,
					inline(siblings, refChain) as Record<string, unknown>,
				);
			}
		}

		return Object.fromEntries(
			Object.entries(node).map(([key, value]) => [key, inline(value, refChain)]),
		);
	};

	const { $defs, definitions, ...rest } = schema;
	return inline(rest, []) as JsonSchema;
}
