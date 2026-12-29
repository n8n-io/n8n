import { toJsonSchema } from '@langchain/core/utils/json_schema';
import { schemaToGeminiParameters } from '@langchain/google-common';
import { getParametersJsonSchema } from '@n8n/ai-utilities';
import type { JSONSchema7 } from 'json-schema';
import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import { NodeOperationError } from 'n8n-workflow';
import type { INode, IExecuteFunctions } from 'n8n-workflow';
import { z } from 'zod';
import { z as z3 } from 'zod/v3';

import {
	generateSchemaFromExample,
	convertJsonSchemaToZod,
	parseJsonSchemaParameter,
	throwIfToolSchema,
	toolSchemaToJsonSchema,
} from './../schemaParsing';

const mockNode: INode = {
	id: '1',
	name: 'Mock node',
	typeVersion: 1,
	type: 'n8n-nodes-base.mock',
	position: [60, 760],
	parameters: {},
};

describe('generateSchemaFromExample', () => {
	it('should generate schema from simple object', () => {
		const example = JSON.stringify({
			name: 'John',
			age: 30,
			active: true,
		});

		const schema = generateSchemaFromExample(example);

		expect(schema).toMatchObject({
			type: 'object',
			properties: {
				name: { type: 'string' },
				age: { type: 'number' },
				active: { type: 'boolean' },
			},
		});
	});

	it('should generate schema from nested object', () => {
		const example = JSON.stringify({
			user: {
				profile: {
					name: 'Jane',
					email: 'jane@example.com',
				},
				preferences: {
					theme: 'dark',
					notifications: true,
				},
			},
		});

		const schema = generateSchemaFromExample(example);

		expect(schema).toMatchObject({
			type: 'object',
			properties: {
				user: {
					type: 'object',
					properties: {
						profile: {
							type: 'object',
							properties: {
								name: { type: 'string' },
								email: { type: 'string' },
							},
						},
						preferences: {
							type: 'object',
							properties: {
								theme: { type: 'string' },
								notifications: { type: 'boolean' },
							},
						},
					},
				},
			},
		});
	});

	it('should generate schema from array', () => {
		const example = JSON.stringify({
			items: ['apple', 'banana', 'cherry'],
			numbers: [1, 2, 3],
		});

		const schema = generateSchemaFromExample(example);

		expect(schema).toMatchObject({
			type: 'object',
			properties: {
				items: {
					type: 'array',
					items: { type: 'string' },
				},
				numbers: {
					type: 'array',
					items: { type: 'number' },
				},
			},
		});
	});

	it('should generate schema from complex nested structure', () => {
		const example = JSON.stringify({
			metadata: {
				version: '1.0.0',
				tags: ['production', 'api'],
			},
			data: [
				{
					id: 1,
					name: 'Item 1',
					properties: {
						color: 'red',
						size: 'large',
					},
				},
			],
		});

		const schema = generateSchemaFromExample(example);

		expect(schema.type).toBe('object');
		expect(schema.properties).toHaveProperty('metadata');
		expect(schema.properties).toHaveProperty('data');
		expect((schema.properties?.data as JSONSchema7).type).toBe('array');
		expect(((schema.properties?.data as JSONSchema7).items as JSONSchema7).type).toBe('object');
	});

	it('should handle null values', () => {
		const example = JSON.stringify({
			name: 'John',
			middleName: null,
			age: 30,
		});

		const schema = generateSchemaFromExample(example);

		expect(schema).toMatchObject({
			type: 'object',
			properties: {
				name: { type: 'string' },
				middleName: { type: 'null' },
				age: { type: 'number' },
			},
		});
	});

	it('should not require fields by default', () => {
		const example = JSON.stringify({
			name: 'John',
			age: 30,
		});

		const schema = generateSchemaFromExample(example);

		expect(schema.required).toBeUndefined();
	});

	it('should make all fields required when allFieldsRequired is true', () => {
		const example = JSON.stringify({
			name: 'John',
			age: 30,
			active: true,
		});

		const schema = generateSchemaFromExample(example, true);

		expect(schema.required).toEqual(['name', 'age', 'active']);
	});

	it('should make all nested fields required when allFieldsRequired is true', () => {
		const example = JSON.stringify({
			user: {
				profile: {
					name: 'Jane',
					email: 'jane@example.com',
				},
				preferences: {
					theme: 'dark',
					notifications: true,
				},
			},
		});

		const schema = generateSchemaFromExample(example, true);

		expect(schema.required).toEqual(['user']);

		const userSchema = schema.properties?.user as JSONSchema7;

		expect(userSchema.required).toEqual(['profile', 'preferences']);
		expect((userSchema.properties?.profile as JSONSchema7).required).toEqual(['name', 'email']);
		expect((userSchema.properties?.preferences as JSONSchema7).required).toEqual([
			'theme',
			'notifications',
		]);

		// Check the full structure
		expect(schema).toMatchObject({
			type: 'object',
			properties: {
				user: {
					type: 'object',
					properties: {
						profile: {
							type: 'object',
							properties: {
								name: { type: 'string' },
								email: { type: 'string' },
							},
							required: ['name', 'email'],
						},
						preferences: {
							type: 'object',
							properties: {
								theme: { type: 'string' },
								notifications: { type: 'boolean' },
							},
							required: ['theme', 'notifications'],
						},
					},
					required: ['profile', 'preferences'],
				},
			},
			required: ['user'],
		});
	});

	it('should handle empty object', () => {
		const example = JSON.stringify({});

		const schema = generateSchemaFromExample(example);

		expect(schema).toMatchObject({
			type: 'object',
			properties: {},
		});
	});

	it('should handle empty object with allFieldsRequired true', () => {
		const example = JSON.stringify({});

		const schema = generateSchemaFromExample(example, true);

		expect(schema).toMatchObject({
			type: 'object',
			properties: {},
		});
	});

	it('should throw error for invalid JSON', () => {
		const invalidJson = '{ name: "John", age: 30 }'; // Missing quotes around property names

		expect(() => generateSchemaFromExample(invalidJson)).toThrow();
	});

	it('should handle array of objects', () => {
		const example = JSON.stringify([
			{ id: 1, name: 'Item 1' },
			{ id: 2, name: 'Item 2' },
		]);

		const schema = generateSchemaFromExample(example);

		expect(schema).toMatchObject({
			type: 'array',
			items: {
				type: 'object',
				properties: {
					id: { type: 'number' },
					name: { type: 'string' },
				},
			},
		});
	});

	it('should handle array of objects with allFieldsRequired true', () => {
		const example = JSON.stringify([
			{ id: 1, name: 'Item 1', metadata: { tag: 'prod' } },
			{ id: 2, name: 'Item 2', metadata: { tag: 'dev' } },
		]);

		const schema = generateSchemaFromExample(example, true);

		expect(schema).toMatchObject({
			type: 'array',
			items: {
				type: 'object',
				properties: {
					id: { type: 'number' },
					name: { type: 'string' },
					metadata: {
						type: 'object',
						properties: {
							tag: { type: 'string' },
						},
						required: ['tag'],
					},
				},
				required: ['id', 'name', 'metadata'],
			},
		});
	});
});

describe('convertJsonSchemaToZod', () => {
	it('should convert simple object schema to zod', () => {
		const schema: JSONSchema7 = {
			type: 'object',
			properties: {
				name: { type: 'string' },
				age: { type: 'number' },
			},
			required: ['name'],
		};

		const zodSchema = convertJsonSchemaToZod(schema);

		expect(zodSchema).toBeDefined();
		expect(typeof zodSchema.parse).toBe('function');
	});

	it('should convert and validate with zod schema', () => {
		const schema: JSONSchema7 = {
			type: 'object',
			properties: {
				name: { type: 'string' },
				age: { type: 'number' },
			},
			required: ['name'],
		};

		const zodSchema = convertJsonSchemaToZod(schema);

		// Valid data should pass
		expect(() => zodSchema.parse({ name: 'John', age: 30 })).not.toThrow();
		expect(() => zodSchema.parse({ name: 'John' })).not.toThrow();

		// Invalid data should throw
		expect(() => zodSchema.parse({ age: 30 })).toThrow(); // Missing required name
		expect(() => zodSchema.parse({ name: 'John', age: 'thirty' })).toThrow(); // Wrong type for age
	});
});

describe('throwIfToolSchema', () => {
	it('should throw NodeOperationError for tool schema error', () => {
		const ctx = createMockExecuteFunction<IExecuteFunctions>({}, mockNode);
		const error = new Error('tool input did not match expected schema');

		expect(() => throwIfToolSchema(ctx, error)).toThrow(NodeOperationError);
		expect(() => throwIfToolSchema(ctx, error)).toThrow(/tool input did not match expected schema/);
		expect(() => throwIfToolSchema(ctx, error)).toThrow(
			/This is most likely because some of your tools are configured to require a specific schema/,
		);
	});

	it('should not throw for non-tool schema errors', () => {
		const ctx = createMockExecuteFunction<IExecuteFunctions>({}, mockNode);
		const error = new Error('Some other error');

		expect(() => throwIfToolSchema(ctx, error)).not.toThrow();
	});

	it('should not throw for errors without message', () => {
		const ctx = createMockExecuteFunction<IExecuteFunctions>({}, mockNode);
		const error = new Error();

		expect(() => throwIfToolSchema(ctx, error)).not.toThrow();
	});

	it('should handle errors that are not Error instances', () => {
		const ctx = createMockExecuteFunction<IExecuteFunctions>({}, mockNode);
		const error = { message: 'tool input did not match expected schema' } as Error;

		expect(() => throwIfToolSchema(ctx, error)).toThrow(NodeOperationError);
	});
});

// Generated workflows store these fields as raw objects; before this the node
// handed the object straight to JSON.parse and died with
// '"[object Object]" is not valid JSON' before the model was ever called.
describe('object-stored schema parameters', () => {
	const example = { jobs: [{ title: '', company: '' }] };

	it('generateSchemaFromExample accepts an object and matches the string form', () => {
		expect(generateSchemaFromExample(example, true)).toEqual(
			generateSchemaFromExample(JSON.stringify(example), true),
		);
	});

	it('parseJsonSchemaParameter accepts an object and matches the string form', () => {
		const schema = { type: 'object', properties: { title: { type: 'string' } } };

		expect(parseJsonSchemaParameter(schema)).toEqual(
			parseJsonSchemaParameter(JSON.stringify(schema)),
		);
	});

	it('still throws on an unset parameter', () => {
		expect(() => generateSchemaFromExample('')).toThrow();
		expect(() => parseJsonSchemaParameter(undefined)).toThrow();
	});

	// JSON.parse coerced a non-string via String() and these parsed fine, so
	// they must keep parsing fine — nothing that worked before may change.
	it.each([42, true, null])('keeps accepting the primitive %s', (value) => {
		expect(generateSchemaFromExample(value)).toEqual(generateSchemaFromExample(String(value)));
	});
});

describe('toolSchemaToJsonSchema', () => {
	const zod3Schema = z3.object({
		text: z3.string().describe('The text'),
		count: z3.number().int().optional(),
		label: z3.union([z3.string(), z3.null()]),
		nested: z3.object({ flag: z3.boolean() }),
		scores: z3.record(z3.number()),
		values: z3.array(z3.any()),
	});
	const zod4Schema = z.object({
		text: z.string().describe('The text'),
		count: z.number().int().optional(),
		label: z.union([z.string(), z.null()]),
		nested: z.object({ flag: z.boolean() }),
		scores: z.record(z.string(), z.number()),
		values: z.array(z.any()),
	});

	it.each(['jsonSchema7', 'openApi3', 'draft2020-12'] as const)(
		'writes a %s schema for a zod 4 schema that contains the schema of the same zod 3 schema',
		(target) => {
			expect(toolSchemaToJsonSchema(zod4Schema, { target })).toMatchObject(
				toolSchemaToJsonSchema(zod3Schema, { target }),
			);
		},
	);

	it('leaves additionalProperties out on allOf members, so they do not reject each other', () => {
		const schema = z
			.object({ a: z.string() })
			.describe('A')
			.and(z.object({ b: z.string() }));

		const result = toolSchemaToJsonSchema(schema) as { allOf: JSONSchema7[] };

		expect(result.allOf.map((member) => member.additionalProperties)).toEqual([
			undefined,
			undefined,
		]);
	});

	it('closes an intersection that zod merges into one object, for OpenAI strict mode', () => {
		const schema = z.object({ a: z.string() }).and(z.object({ b: z.string() }));

		expect(toolSchemaToJsonSchema(schema)).toMatchObject({
			type: 'object',
			required: ['a', 'b'],
			additionalProperties: false,
		});
	});

	it.each<[JSONSchema7, JSONSchema7]>([
		[{ const: null }, { enum: ['null'], nullable: true } as JSONSchema7],
		[{ enum: ['x', null] }, { type: 'string', enum: ['x'], nullable: true } as JSONSchema7],
	])('Gemini (OpenAPI 3) gets %j as a nullable value', (property, expected) => {
		const schema = convertJsonSchemaToZod({ type: 'object', properties: { p: property } });

		const result = toolSchemaToJsonSchema(schema, { target: 'openApi3' }) as {
			properties: Record<string, JSONSchema7>;
		};

		expect(result.properties.p).toEqual(expected);
	});

	it.each<['openApi3' | 'jsonSchema7', JSONSchema7]>([
		['openApi3', { type: ['string', 'null'] }],
		['jsonSchema7', { type: 'object', properties: { a: { type: 'string' } } }],
	])('%s writes the extra keys of an open object in its own dialect', (target, extraKeys) => {
		const toProperties = (property: JSONSchema7) =>
			(
				toolSchemaToJsonSchema(
					convertJsonSchemaToZod({ type: 'object', properties: { p: property } }),
					{ target },
				) as { properties: Record<string, JSONSchema7> }
			).properties.p;

		const openObject = toProperties({
			type: 'object',
			properties: { k: { type: 'string' } },
			additionalProperties: extraKeys,
		});

		expect(openObject.additionalProperties).toEqual(toProperties(extraKeys));
	});

	it(
		'converts a chain of 14 nested open objects in time and keeps the innermost extra keys in OpenAPI 3',
		{
			timeout: 2000,
		},
		() => {
			const depth = 14;
			let chain: JSONSchema7 = { type: ['string', 'null'] };
			for (let level = 0; level < depth; level++) {
				chain = {
					type: 'object',
					properties: { x: { type: 'string' } },
					additionalProperties: chain,
				};
			}

			let node = toolSchemaToJsonSchema(convertJsonSchemaToZod(chain), { target: 'openApi3' });
			for (let level = 1; level < depth; level++) {
				node = node.additionalProperties as JSONSchema7;
			}

			expect(node.additionalProperties).toEqual({
				anyOf: [{ type: 'string' }, { enum: ['null'], nullable: true }],
			});
		},
	);

	it('converts a recursive catchall', () => {
		const node: z.ZodType = z.lazy(() => z.object({}).catchall(node));
		const schema = z.object({ a: z.string() }).catchall(node);

		expect(() => toolSchemaToJsonSchema(schema)).not.toThrow();
	});

	it.each([[[0, 1, 2]], [[true, false]], [['a', 'b', null]]])(
		'Vertex converts a tool with the enum %j',
		(values) => {
			const schema = convertJsonSchemaToZod({
				type: 'object',
				properties: { p: { enum: values } },
			});

			expect(() => schemaToGeminiParameters(schema)).not.toThrow();
		},
	);
});

describe('the tool schema that each path sends to the model', () => {
	const toolSchema: JSONSchema7 = {
		type: 'object',
		properties: {
			limit: { type: 'number', default: 10 },
			headers: {
				type: 'object',
				properties: { accept: { type: 'string' } },
				additionalProperties: true,
			},
			tags: { type: 'object', properties: {}, additionalProperties: { type: 'string' } },
			filter: {
				type: 'object',
				properties: { field: { type: 'string' } },
				additionalProperties: false,
			},
			since: { type: 'string', format: 'date-time' },
		},
		required: ['headers', 'filter'],
	};

	// The AI Agent node (LangChain `bindTools`), the vendor nodes, the community chat models and
	// the MCP Trigger convert tool schemas in different places.
	it.each<[string, (schema: z.ZodType) => unknown]>([
		['AI Agent (LangChain)', (schema) => toJsonSchema(schema)],
		['vendor nodes (JSON Schema 7)', (schema) => toolSchemaToJsonSchema(schema)],
		['Gemini (OpenAPI 3)', (schema) => toolSchemaToJsonSchema(schema, { target: 'openApi3' })],
		['MCP Trigger', (schema) => toolSchemaToJsonSchema(schema, { target: 'draft2020-12' })],
		[
			'community chat models',
			(schema) =>
				getParametersJsonSchema({ type: 'function', name: 'tool', inputSchema: schema as never }),
		],
	])('%s keeps defaults, open objects and formats', (_, toModelSchema) => {
		const jsonSchema = toModelSchema(convertJsonSchemaToZod(toolSchema)) as JSONSchema7 & {
			properties: Record<string, JSONSchema7>;
		};

		expect(jsonSchema.required ?? []).not.toContain('limit');
		expect(jsonSchema.properties.limit).toMatchObject({ type: 'number', default: 10 });
		expect(jsonSchema.properties.headers.additionalProperties).toEqual({});
		expect(jsonSchema.properties.tags.additionalProperties).toEqual({ type: 'string' });
		expect(jsonSchema.properties.filter.additionalProperties).toBe(false);
		expect(jsonSchema.properties.since).toMatchObject({ format: 'date-time' });
	});
});
