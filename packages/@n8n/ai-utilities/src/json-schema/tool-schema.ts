import type { JSONSchema7 } from 'json-schema';
import { isDeepStrictEqual } from 'node:util';
import { zodToJsonSchema } from 'zod-to-json-schema';

import { toDraft202012 } from './draft-2020-12';

/** The zod 4 target for each output format. */
const ZOD4_TARGETS = {
	jsonSchema7: 'draft-7',
	openApi3: 'openapi-3.0',
	'draft2020-12': 'draft-2020-12',
} as const;

type ToolSchemaTarget = keyof typeof ZOD4_TARGETS;

type Zod4OverrideContext = {
	zodSchema: { _zod: { def: { type: string; catchall?: unknown } } };
	jsonSchema: JSONSchema7;
};

type Zod4Schema = { toJSONSchema: (params: object) => JSONSchema7 };

/**
 * Changes the zod 4 output to what zod-to-json-schema writes for zod 3, where model APIs depend on it:
 * - `additionalProperties` on an object that strips unknown keys. zod 4 leaves it out on the input
 *   side. It is `false`, because OpenAI strict mode rejects a tool schema without it, except in
 *   `draft2020-12` for the MCP Trigger, which allows other keys.
 * - `null` in OpenAPI 3.0 as `{ enum: ['null'], nullable: true }`. zod 4 writes
 *   `{ type: 'string', enum: [null] }`, and Gemini accepts only string enum values.
 * - No `items: {}` on an array of any values. zod-to-json-schema leaves it out, and Gemini may reject it.
 */
function matchZodToJsonSchemaOutput(
	{ zodSchema, jsonSchema }: Zod4OverrideContext,
	target: ToolSchemaTarget,
) {
	const { type, catchall } = zodSchema._zod.def;
	if (
		type === 'object' &&
		catchall === undefined &&
		jsonSchema.additionalProperties === undefined
	) {
		jsonSchema.additionalProperties = target === 'draft2020-12';
	}
	if (target === 'openApi3' && jsonSchema.enum?.length === 1 && jsonSchema.enum[0] === null) {
		delete jsonSchema.type;
		jsonSchema.enum = ['null'];
	}
	if (isDeepStrictEqual(jsonSchema.items, {})) {
		delete jsonSchema.items;
	}
}

/**
 * Removes `additionalProperties: false` from the members of each `allOf`, like zod-to-json-schema.
 * Each member would otherwise reject the keys of the other members. zod merges an intersection of
 * plain objects into one object after the override runs, so this runs on the result.
 */
function openAllOfMembers(node: unknown) {
	if (typeof node !== 'object' || node === null) return;
	const { allOf } = node as { allOf?: unknown };
	if (Array.isArray(allOf)) {
		for (const member of allOf as Array<{ additionalProperties?: unknown }>) {
			if (member?.additionalProperties === false) delete member.additionalProperties;
		}
	}
	Object.values(node).forEach(openAllOfMembers);
}

/**
 * The JSON Schema of a tool, for a model API or an MCP client. Accepts a zod 3 or a zod 4 schema.
 * zod-to-json-schema returns an empty schema for a zod 4 schema.
 * `openApi3` writes OpenAPI 3.0 (for example `nullable: true`), which Gemini requires.
 * `draft2020-12` writes JSON Schema 2020-12 for MCP clients.
 */
export function toolSchemaToJsonSchema(
	schema: object,
	{ target = 'jsonSchema7' }: { target?: ToolSchemaTarget } = {},
): JSONSchema7 {
	if ('toJSONSchema' in schema && typeof schema.toJSONSchema === 'function') {
		const jsonSchema = (schema as Zod4Schema).toJSONSchema({
			target: ZOD4_TARGETS[target],
			io: 'input',
			unrepresentable: 'any',
			override: (context: Zod4OverrideContext) => matchZodToJsonSchemaOutput(context, target),
		});
		openAllOfMembers(jsonSchema);
		return jsonSchema;
	}
	const zod3Schema = schema as Parameters<typeof zodToJsonSchema>[0];
	if (target === 'draft2020-12') {
		return toDraft202012(
			zodToJsonSchema(zod3Schema, { target: 'jsonSchema7', removeAdditionalStrategy: 'strict' }),
		);
	}
	return zodToJsonSchema(zod3Schema, { target }) as JSONSchema7;
}
