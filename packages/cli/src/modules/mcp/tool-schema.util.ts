import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { z } from 'zod';

// The MCP server is rebuilt on every request, but most tool shapes are
// module-level constants. A cache keyed on the shape object converts each shape
// once per process. The `WeakMap` frees an entry with its shape.
const jsonSchemaCache = new WeakMap<z.ZodRawShape, Record<string, unknown>>();

/**
 * Bridges a zod raw shape to the Standard Schema interface the v2 MCP SDK
 * requires. The SDK only uses `~standard.validate` (argument checking) and
 * `~standard.jsonSchema` (the shape advertised in tools/list); validation stays
 * on the exact zod object we validate with, so tool semantics don't change.
 */
export function shapeToStandardSchema<Shape extends z.ZodRawShape>(
	shape: Shape,
): StandardSchemaWithJSON<z.input<z.ZodObject<Shape>>, z.output<z.ZodObject<Shape>>> {
	const schema = z.object(shape);

	// The SDK reads the JSON Schema only for `tools/list` and for the tool that a
	// `tools/call` names. Convert on the first read, so that other requests skip it.
	const toJsonSchema = () => {
		const cached = jsonSchemaCache.get(shape);
		if (cached) return cached;

		// `io: 'input'` describes what a client sends: fields with a default stay
		// optional, and a transform shows its input type.
		// The default `reused: 'inline'` inlines a schema instance that is reused across
		// the shape. Common client-side validators (e.g. Zod v4's `fromJSONSchema`) only
		// follow refs into `$defs`.
		const jsonSchema = z.toJSONSchema(schema, {
			target: 'draft-2020-12',
			io: 'input',
			unrepresentable: 'any',
			override: ({ zodSchema, jsonSchema: json }) => {
				if (!(zodSchema instanceof z.ZodObject)) return;
				// The parser drops unknown keys, so tell clients not to send them.
				if (zodSchema.def.catchall === undefined) json.additionalProperties = false;
				// zod 4 lists a key that accepts `undefined` (e.g. `z.custom()`) as required.
				// The parser accepts the key when it is missing, so do not require it.
				const shape: Record<string, z.ZodType> = zodSchema.shape;
				const required = json.required?.filter((key) => !shape[key]?.safeParse(undefined).success);
				if (required?.length) json.required = required;
				else delete json.required;
			},
		});
		jsonSchemaCache.set(shape, jsonSchema);
		return jsonSchema;
	};

	return {
		'~standard': {
			version: 1,
			vendor: 'n8n-zod',
			validate: (value) => {
				const result = schema.safeParse(value);
				return result.success
					? { value: result.data }
					: {
							issues: result.error.issues.map((issue) => ({
								message: issue.message,
								path: issue.path,
							})),
						};
			},
			jsonSchema: {
				input: toJsonSchema,
				output: toJsonSchema,
			},
		},
	};
}
