import { zodToDraft202012 } from '@n8n/ai-utilities/json-schema';
import { jsonSchemaToZod } from '@n8n/json-schema-to-zod';
import type { JSONSchema7 } from 'json-schema';
import type { IExecuteFunctions } from 'n8n-workflow';
import {
	generateSchemaFromExample as generateJsonSchemaFromExample,
	NodeOperationError,
	jsonParse,
} from 'n8n-workflow';
import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

function makeAllPropertiesRequired(schema: JSONSchema7): JSONSchema7 {
	function isPropertySchema(property: unknown): property is JSONSchema7 {
		return typeof property === 'object' && property !== null && 'type' in property;
	}

	// Handle object properties
	if (schema.type === 'object' && schema.properties) {
		const properties = Object.keys(schema.properties);
		if (properties.length > 0) {
			schema.required = properties;
		}

		for (const key of properties) {
			if (isPropertySchema(schema.properties[key])) {
				makeAllPropertiesRequired(schema.properties[key]);
			}
		}
	}

	// Handle arrays
	if (schema.type === 'array' && schema.items && isPropertySchema(schema.items)) {
		schema.items = makeAllPropertiesRequired(schema.items);
	}

	return schema;
}

/**
 * The editor stores these fields as JSON strings, but generated workflows store
 * them as raw objects — the node then hands the object to `JSON.parse`, which
 * throws `'"[object Object]" is not valid JSON'` before the model is ever called.
 */
function asSchemaText(raw: unknown): string {
	if (typeof raw === 'object' && raw !== null) return JSON.stringify(raw);
	// `String()` is what `JSON.parse` already did to a non-string, so every value
	// that parsed before still parses the same way.
	return String(raw);
}

/** `schemaType: 'manual'` counterpart — the field already holds a JSON Schema. */
export function parseJsonSchemaParameter(raw: unknown): JSONSchema7 {
	return jsonParse<JSONSchema7>(asSchemaText(raw));
}

export function generateSchemaFromExample(
	exampleJson: unknown,
	allFieldsRequired = false,
): JSONSchema7 {
	const schema = generateJsonSchemaFromExample(asSchemaText(exampleJson));

	if (allFieldsRequired) {
		return makeAllPropertiesRequired(schema);
	}

	return schema;
}

export function convertJsonSchemaToZod<T extends z.ZodType = z.ZodType>(schema: JSONSchema7) {
	return jsonSchemaToZod<T>(schema);
}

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
		return zodToDraft202012(zod3Schema, { removeAdditionalStrategy: 'strict' }) as JSONSchema7;
	}
	return zodToJsonSchema(zod3Schema, { target }) as JSONSchema7;
}

export function throwIfToolSchema(ctx: IExecuteFunctions, error: Error) {
	if (error?.message?.includes('tool input did not match expected schema')) {
		throw new NodeOperationError(
			ctx.getNode(),
			`${error.message}.
			This is most likely because some of your tools are configured to require a specific schema. This is not supported by Conversational Agent. Remove the schema from the tool configuration or use Tools agent instead.`,
		);
	}
}

/**
 * The kind of a zod 3 or a zod 4 schema in lower case, for example `object` or `number`.
 * `instanceof` against zod classes matches only one of the two versions.
 */
export function zodKind(schema: unknown): string | undefined {
	if (typeof schema !== 'object' || schema === null) return undefined;
	const internals = schema as {
		_zod?: { def?: { type?: unknown } };
		_def?: { typeName?: unknown };
	};
	const kind = internals._zod?.def?.type ?? internals._def?.typeName;
	return typeof kind === 'string' ? kind.replace(/^Zod/, '').toLowerCase() : undefined;
}
