import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { z } from 'zod';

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
<<<<<<< HEAD
	// `$refStrategy: 'none'` inlines schema instances that are reused across the
	// shape. The default strategy dedupes a reused instance into a `$ref` to an
	// arbitrary `#/properties/...` path, which common client-side validators
	// (e.g. Zod v4's `fromJSONSchema`) refuse to resolve — they only follow refs
	// into `$defs`/`definitions`. Inlining also matches Zod v4's `toJSONSchema`
	// default (`reused: 'inline'`), the migration target for this bridge.
	const jsonSchema = zodToDraft202012(schema, { $refStrategy: 'none' });
=======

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
			},
		});
		jsonSchemaCache.set(shape, jsonSchema);
		return jsonSchema;
	};
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))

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
				input: () => jsonSchema,
				output: () => jsonSchema,
			},
		},
	};
}
