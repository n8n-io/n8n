import type { ZodSchema } from 'zod/v3';
import { zodToJsonSchema as zodToJsonSchemaLib, type Options } from 'zod-to-json-schema';

import { toDraft202012 } from './draft-2020-12';

export { JSON_SCHEMA_DRAFT_2020_12, toDraft202012 } from './draft-2020-12';
export { isZodSchema, zodSchemaToJsonSchema, zodToJsonSchema } from './zod-to-json-schema';

// The zod 4 options that match the zod 3 path below: the input side of
// transforms and defaults, and no error on a type JSON Schema cannot express.
const ZOD4_DRAFT_2020_12_PARAMS = {
	target: 'draft-2020-12',
	io: 'input',
	unrepresentable: 'any',
} as const;

/** A zod 4 schema. Zod 4 schemas have their own `toJSONSchema()`. */
interface ZodV4Schema {
	toJSONSchema: (params: typeof ZOD4_DRAFT_2020_12_PARAMS) => Record<string, unknown>;
}

function isZodV4Schema(schema: ZodSchema | ZodV4Schema): schema is ZodV4Schema {
	return 'toJSONSchema' in schema && typeof schema.toJSONSchema === 'function';
}

/**
 * Opens every object schema that does not already set `additionalProperties`.
 * This gives the zod 4 path the same result as the zod 3 path with
 * `removeAdditionalStrategy: 'strict'`: a plain object stays open, and an
 * object that is closed on purpose (`additionalProperties: false`) stays closed.
 */
function openPlainObjects(node: unknown): void {
	if (Array.isArray(node)) {
		for (const entry of node) openPlainObjects(entry);
		return;
	}
	if (typeof node !== 'object' || node === null) return;

	const record = node as Record<string, unknown>;
	if (
		record.type === 'object' &&
		typeof record.properties === 'object' &&
		record.properties !== null &&
		!('additionalProperties' in record)
	) {
		record.additionalProperties = true;
	}
	for (const value of Object.values(record)) openPlainObjects(value);
}

/**
 * Converts a zod schema to a JSON Schema 2020-12 document.
 *
 * Accepts a zod 3 schema or a zod 4 schema. The `zod-to-json-schema` package
 * reads zod 3 schemas only, so a zod 4 schema goes through its own
 * `toJSONSchema()` instead. The `name` and `definitions` options apply to the
 * zod 3 path only.
 */
export function zodToDraft202012(
	schema: ZodSchema | ZodV4Schema,
	options?: Partial<Omit<Options<'jsonSchema7'>, 'target'>>,
): Record<string, unknown> {
	if (isZodV4Schema(schema)) {
		const result = schema.toJSONSchema(ZOD4_DRAFT_2020_12_PARAMS);
		if (options?.removeAdditionalStrategy === 'strict') openPlainObjects(result);
		return result;
	}
	return toDraft202012(zodToJsonSchemaLib(schema, { ...options, target: 'jsonSchema7' }));
}
