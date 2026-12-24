import type { JSONSchema4, JSONSchema6Definition, JSONSchema7Definition } from 'json-schema';
import { z } from 'zod';

import { jsonSchemaToZod } from '../src';

describe('jsonSchemaToZod', () => {
	test('should accept json schema 7 and 4', () => {
		const schema = { type: 'string' } as unknown;

		expect(jsonSchemaToZod(schema as JSONSchema4));
		expect(jsonSchemaToZod(schema as JSONSchema6Definition));
		expect(jsonSchemaToZod(schema as JSONSchema7Definition));
	});

	test('can exclude defaults', () => {
		expect(
			jsonSchemaToZod(
				{
					type: 'string',
					default: 'foo',
				},
				{ withoutDefaults: true },
			),
		).toMatchZod(z.string());
	});

	test('should include describes', () => {
		expect(
			jsonSchemaToZod({
				type: 'string',
				description: 'foo',
			}),
		).toMatchZod(z.string().describe('foo'));
	});

	test('can exclude describes', () => {
		expect(
			jsonSchemaToZod(
				{
					type: 'string',
					description: 'foo',
				},
				{
					withoutDescribes: true,
				},
			),
		).toMatchZod(z.string());
	});

	test('will remove optionality if default is present', () => {
		expect(
			jsonSchemaToZod({
				type: 'object',
				properties: {
					prop: {
						type: 'string',
						default: 'def',
					},
				},
			}),
		).toMatchZod(
			z.object({ prop: z.string().prefault('def').meta({ default: 'def' }).optional() }),
		);
	});

	test('will handle falsy defaults', () => {
		expect(
			jsonSchemaToZod({
				type: 'boolean',
				default: false,
			}),
		).toMatchZod(z.boolean().prefault(false).meta({ default: false }).optional());
	});

	test('will ignore undefined as default', () => {
		expect(
			jsonSchemaToZod({
				type: 'null',
				default: undefined,
			}),
		).toMatchZod(z.null());
	});

	test('should be possible to define a custom parser', () => {
		expect(
			jsonSchemaToZod(
				{
					allOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean', description: 'foo' }],
				},
				{
					parserOverride: (schema, refs) => {
						if (
							refs.path.length === 2 &&
							refs.path[0] === 'allOf' &&
							refs.path[1] === 2 &&
							schema.type === 'boolean' &&
							schema.description === 'foo'
						) {
							return z.null();
						}

						return undefined;
					},
				},
			),
		).toMatchZod(z.intersection(z.string(), z.intersection(z.number(), z.null())));
	});
});

describe('jsonSchemaToZod validates like zod 3', () => {
	const parse = (schema: object, input: unknown) =>
		jsonSchemaToZod(schema as JSONSchema7Definition).safeParse(input);

	test('parses a default through its schema, so nested defaults apply', () => {
		const schema = {
			type: 'object',
			properties: {
				opts: {
					type: 'object',
					default: {},
					properties: { level: { type: 'number', default: 1 } },
				},
			},
		};

		expect(parse(schema, {}).data).toEqual({ opts: { level: 1 } });
	});

	test('keeps a uri value as it is, so pattern checks it and allOf does not throw', () => {
		const uri = { type: 'string', format: 'uri' };

		expect(parse({ ...uri, pattern: '^https://' }, ' https://a.com').success).toBe(false);
		expect(parse(uri, 'not a url').success).toBe(false);
		expect(
			parse(
				{
					allOf: [
						{ type: 'object', properties: { u: uri } },
						{ type: 'object', properties: { u: { type: 'string' } } },
					],
				},
				{ u: 'https://a.com' },
			).data,
		).toEqual({ u: 'https://a.com' });
	});

	test('rejects unknown keys with additionalProperties: false when anyOf is present', () => {
		const schema = {
			type: 'object',
			additionalProperties: false,
			properties: { x: { type: 'string' } },
			anyOf: [{ required: ['x'] }, { required: ['y'] }],
		};

		expect(parse(schema, { x: '1' }).success).toBe(true);
		expect(parse(schema, { x: '1', c: 1 }).success).toBe(false);
	});

	test('accepts an integer above the safe integer range', () => {
		expect(parse({ type: 'integer' }, 1234567890123456789).success).toBe(true);
		expect(parse({ type: 'integer' }, 1.5).success).toBe(false);
	});

	test('compares array and object values of const and enum as one value', () => {
		expect(parse({ const: ['a', 'b'] }, ['a', 'b']).success).toBe(true);
		expect(parse({ const: ['a', 'b'] }, 'a').success).toBe(false);
		expect(parse({ enum: [{ a: 1, b: 2 }, 'x'] }, { b: 2, a: 1 }).success).toBe(true);
	});

	test('rejects a __proto__ key in a closed object', () => {
		const schema = {
			type: 'object',
			properties: { a: { type: 'string' } },
			additionalProperties: false,
		};

		expect(parse(schema, JSON.parse('{"a":"x","__proto__":{"b":1}}')).success).toBe(false);
	});

	test('reports an unknown key of a closed object next to a failed property', () => {
		const schema = {
			type: 'object',
			properties: { a: { type: 'string' } },
			additionalProperties: false,
		};

		expect(parse(schema, { a: 5, other: 1 }).error?.issues).toHaveLength(2);
	});

	const limit = (value: number) => ({
		type: 'object',
		properties: { limit: { type: 'number', default: value } },
	});
	const otherLimit = { properties: { limit: { type: 'number', default: 50 } } };

	test.each([
		['allOf', { allOf: [limit(10), limit(50)] }],
		['nested allOf', { allOf: [limit(10), { allOf: [limit(20), limit(50)] }] }],
		['properties and allOf', { ...limit(10), allOf: [otherLimit] }],
		['properties and anyOf', { ...limit(10), anyOf: [otherLimit] }],
		['properties and oneOf', { ...limit(10), oneOf: [otherLimit] }],
	])('rejects an %s with two defaults for one key and does not throw', (_, schema) => {
		expect(parse(schema, {}).error?.issues).toMatchObject([
			{ message: 'Intersection results could not be merged' },
		]);
	});

	test('builds an allOf with two defaults for one key that has a default', () => {
		const schema = {
			type: 'object',
			properties: { p: { allOf: [limit(10), limit(50)], default: {} } },
		};

		expect(parse(schema, { p: { limit: 1 } }).success).toBe(true);
	});

	test('rejects a short array when a tuple item has a default', () => {
		const schema = { type: 'array', items: [{ type: 'number' }, { type: 'string', default: 'x' }] };

		expect(parse(schema, [1]).success).toBe(false);
		expect(parse(schema, [1, 'y']).success).toBe(true);
	});

	test.each([
		[{ type: 'integer', multipleOf: 3 }, 9007199254740992, false],
		[{ type: 'number', multipleOf: 0.1 }, 0.30000000000000004, false],
		[{ type: 'number', multipleOf: 3 }, 1e21, false],
		[{ type: 'number', multipleOf: 3 }, 1e-7, true],
		[{ type: 'number', multipleOf: 0.1 }, 0.3, true],
		[{ type: 'number', multipleOf: 0.01 }, 1.23, true],
	])('checks multipleOf like zod 3: %j with %d', (schema, value, success) => {
		expect(parse(schema, value).success).toBe(success);
	});
});

describe('jsonSchemaToZod JSON Schema output', () => {
	test('converts an array const to JSON Schema without unrepresentable: any', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: { c: { const: [1, 2] } },
			required: ['c'],
		} as JSONSchema7Definition);

		expect(z.toJSONSchema(schema)).toMatchObject({ properties: { c: { const: [1, 2] } } });
		expect(schema.safeParse({}).success).toBe(false);
	});

	test('lists a field with an invalid default as required', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: { a: { type: 'string', default: 5 } },
		});

		expect(z.toJSONSchema(schema, { io: 'input' }).required).toEqual(['a']);
	});

	test('writes the allOf of an intersection', () => {
		const schema = jsonSchemaToZod({ allOf: [{ type: 'string' }, { type: 'number' }] });

		expect(z.toJSONSchema(schema)).toMatchObject({
			allOf: [{ type: 'string' }, { type: 'number' }],
		});
	});

	test('writes minItems for a tuple item with a default', () => {
		const schema = jsonSchemaToZod({
			type: 'array',
			items: [{ type: 'number' }, { type: 'string', default: 'x' }],
		});

		expect(z.toJSONSchema(schema, { io: 'input' })).toMatchObject({ minItems: 2 });
	});

	test('writes multipleOf', () => {
		const schema = jsonSchemaToZod({ type: 'number', multipleOf: 3 });

		expect(z.toJSONSchema(schema)).toMatchObject({ type: 'number', multipleOf: 3 });
	});
});

test('rejects a missing value when the default is invalid, like zod 3', () => {
	const schema = jsonSchemaToZod({
		type: 'object',
		required: ['name'],
		properties: { name: { type: 'string', default: 5 } },
	});

	expect(schema.safeParse({}).success).toBe(false);
});

test('keeps the pattern property schema in JSON Schema', () => {
	const schema = jsonSchemaToZod({
		type: 'object',
		properties: {},
		patternProperties: { '^x-': { type: 'string' } },
	});

	expect(schema.safeParse({ 'x-id': 'a' }).success).toBe(true);
	expect(z.toJSONSchema(schema, { io: 'input' })).toMatchObject({
		additionalProperties: { type: 'string' },
	});
});

test('does not copy an unresolved $ref of an open object into JSON Schema', () => {
	const schema = jsonSchemaToZod({
		type: 'object',
		properties: { a: { type: 'string' } },
		additionalProperties: { $ref: '#/$defs/X' } as JSONSchema7Definition,
	});

	expect(JSON.stringify(z.toJSONSchema(schema, { io: 'input' }))).not.toContain('$ref');
});
