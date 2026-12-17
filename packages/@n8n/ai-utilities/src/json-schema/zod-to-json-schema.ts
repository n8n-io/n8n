import type { JSONSchema7 } from 'json-schema';
import type { ZodType } from 'zod/v3';
import { zodToJsonSchema as zodToJsonSchemaLib } from 'zod-to-json-schema';

export function isZodSchema(schema: unknown): schema is ZodType {
	return (
		typeof schema === 'object' &&
		schema !== null &&
		typeof (schema as { safeParse?: unknown }).safeParse === 'function'
	);
}

// The zod 4 options that match what zod-to-json-schema writes for zod 3: draft-07, the input side
// of transforms and defaults, and no error on a type JSON Schema cannot express.
const ZOD4_JSON_SCHEMA_PARAMS = { target: 'draft-7', io: 'input', unrepresentable: 'any' } as const;

/** Accepts a zod 3 schema or a zod 4 schema. zod 4 schemas have their own `toJSONSchema()`. */
export function zodSchemaToJsonSchema(schema: object): JSONSchema7 {
	if ('toJSONSchema' in schema && typeof schema.toJSONSchema === 'function') {
		return (
			schema as { toJSONSchema: (params: typeof ZOD4_JSON_SCHEMA_PARAMS) => JSONSchema7 }
		).toJSONSchema(ZOD4_JSON_SCHEMA_PARAMS);
	}
	return zodToJsonSchemaLib(schema as ZodType) as JSONSchema7;
}

export function zodToJsonSchema(schema?: unknown): JSONSchema7 | null {
	if (!schema) return null;
	try {
		if (isZodSchema(schema)) return zodSchemaToJsonSchema(schema);
		if (typeof schema === 'object' && !Array.isArray(schema)) return schema;
		return null;
	} catch {
		return null;
	}
}
