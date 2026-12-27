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

describe('local $ref resolution', () => {
	const mcpSearchOrdersSchema = {
		type: 'object',
		properties: { request: { $ref: '#/$defs/SearchRequest', description: 'The search' } },
		required: ['request'],
		$defs: {
			DateRange: {
				type: 'object',
				properties: { start: { type: 'string' }, end: { type: 'string' } },
				required: ['start', 'end'],
			},
			SearchRequest: {
				type: 'object',
				properties: {
					customer_id: { type: 'string' },
					status: { type: 'string', enum: ['open', 'shipped', 'cancelled'], default: 'open' },
					period: { $ref: '#/$defs/DateRange' },
				},
				required: ['customer_id', 'period'],
			},
		},
	} as unknown as JSONSchema7Definition;

	const validRequest = {
		request: { customer_id: 'c-42', period: { start: '2026-12-01', end: '2026-12-23' } },
	};

	test('resolves #/$defs refs (MCP / FastMCP tool schema) including nested refs', () => {
		const schema = jsonSchemaToZod(mcpSearchOrdersSchema);

		expect(schema.safeParse(validRequest).success).toBe(true);
		expect(schema.safeParse({ request: {} }).success).toBe(false);
		expect(
			schema.safeParse({ request: { customer_id: 'c', period: { start: 'x' } } }).success,
		).toBe(false);
		expect(schema.safeParse({}).success).toBe(false);
	});

	test('applies keywords of the referenced definition (enum) through the ref', () => {
		const schema = jsonSchemaToZod(mcpSearchOrdersSchema);

		expect(
			schema.safeParse({ request: { ...validRequest.request, status: 'shipped' } }).success,
		).toBe(true);
		expect(
			schema.safeParse({ request: { ...validRequest.request, status: 'pending' } }).success,
		).toBe(false);
	});

	test('keeps keywords next to the $ref (description)', () => {
		const schema = jsonSchemaToZod(mcpSearchOrdersSchema) as z.ZodObject;

		expect(schema.shape.request.description).toBe('The search');
		expect(z.toJSONSchema(schema, { io: 'input' })).toMatchObject({
			properties: { request: { description: 'The search' } },
		});
	});

	test('resolves #/definitions refs (draft-07) in array items', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: { tags: { type: 'array', items: { $ref: '#/definitions/Tag' } } },
			definitions: { Tag: { type: 'string', enum: ['a', 'b'] } },
		} as unknown as JSONSchema7Definition);

		expect(schema.safeParse({ tags: ['a', 'b'] }).success).toBe(true);
		expect(schema.safeParse({ tags: ['c'] }).success).toBe(false);
		expect(schema.safeParse({ tags: [1] }).success).toBe(false);
	});

	test('resolves a $ref inside anyOf (Optional[Model])', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: {
				period: { anyOf: [{ $ref: '#/$defs/DateRange' }, { type: 'null' }], default: null },
			},
			$defs: {
				DateRange: {
					type: 'object',
					properties: { start: { type: 'string' }, end: { type: 'string' } },
					required: ['start', 'end'],
				},
			},
		} as unknown as JSONSchema7Definition);

		expect(schema.safeParse({ period: null }).success).toBe(true);
		expect(schema.safeParse({ period: { start: 'a', end: 'b' } }).success).toBe(true);
		expect(schema.safeParse({ period: { start: 'a' } }).success).toBe(false);
		expect(schema.safeParse({ period: 'x' }).success).toBe(false);
	});

	test('terminates on a recursive model and accepts nested children', () => {
		const recursive = {
			type: 'object',
			properties: { root: { $ref: '#/$defs/Node' } },
			required: ['root'],
			$defs: {
				Node: {
					type: 'object',
					properties: {
						name: { type: 'string' },
						children: { type: 'array', items: { $ref: '#/$defs/Node' } },
					},
					required: ['name'],
				},
			},
		} as unknown as JSONSchema7Definition;

		const schema = jsonSchemaToZod(recursive);

		expect(
			schema.safeParse({
				root: { name: 'a', children: [{ name: 'b', children: [{ name: 'c', children: [] }] }] },
			}).success,
		).toBe(true);
		// The top-level Node is still enforced.
		expect(schema.safeParse({ root: {} }).success).toBe(false);
		expect(schema.safeParse({ root: { name: 'a', children: 'nope' } }).success).toBe(false);
	});

	test('a $ref to a missing definition does not throw and other fields still convert', () => {
		const convert = () =>
			jsonSchemaToZod({
				type: 'object',
				properties: { a: { $ref: '#/$defs/Missing' }, b: { type: 'string' } },
				required: ['b'],
				$defs: {},
			} as unknown as JSONSchema7Definition);

		expect(convert).not.toThrow();
		const schema = convert();
		expect(schema.safeParse({ b: 'x' }).success).toBe(true);
		expect(schema.safeParse({ b: 1 }).success).toBe(false);
	});

	test('a non-local $ref does not throw', () => {
		const convert = () =>
			jsonSchemaToZod({
				type: 'object',
				properties: { a: { $ref: 'https://example.com/schema.json#/$defs/X' } },
				$defs: { X: { type: 'string' } },
			} as unknown as JSONSchema7Definition);

		expect(convert).not.toThrow();
	});

	test('decodes JSON-pointer escapes in the ref name (~1 for /)', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: { v: { $ref: '#/$defs/a~1b' } },
			required: ['v'],
			$defs: { 'a/b': { type: 'integer' } },
		} as unknown as JSONSchema7Definition);

		expect(schema.safeParse({ v: 3 }).success).toBe(true);
		expect(schema.safeParse({ v: 'x' }).success).toBe(false);
	});

	test('resolves a ref that points inside a definition', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: {
				shipping: { $ref: '#/$defs/Order/properties/address' },
				billing: { $ref: '#/definitions/Order/properties/address' },
			},
			required: ['shipping', 'billing'],
			$defs: {
				Order: {
					type: 'object',
					properties: {
						address: {
							type: 'object',
							properties: { city: { type: 'string' } },
							required: ['city'],
						},
					},
				},
			},
			definitions: {
				Order: { type: 'object', properties: { address: { type: 'integer' } } },
			},
		} as unknown as JSONSchema7Definition);

		expect(schema.safeParse({ shipping: { city: 'Pune' }, billing: 4 }).success).toBe(true);
		expect(schema.safeParse({ shipping: {}, billing: 4 }).success).toBe(false);
		expect(schema.safeParse({ shipping: { city: 'Pune' }, billing: 'x' }).success).toBe(false);
	});

	test('resolves a ref to a local pointer outside $defs/definitions', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: {
				a: { type: 'integer' },
				b: { $ref: '#/properties/a' },
			},
			required: ['b'],
		} as unknown as JSONSchema7Definition);

		expect(schema.safeParse({ b: 3 }).success).toBe(true);
		expect(schema.safeParse({ b: 'x' }).success).toBe(false);
	});

	test('decodes ~0 and escapes in a deeper pointer', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: {
				tilde: { $ref: '#/$defs/c~0d' },
				nested: { $ref: '#/$defs/a~1b/properties/x~1y' },
			},
			required: ['tilde', 'nested'],
			$defs: {
				'a/b': { type: 'object', properties: { 'x/y': { type: 'boolean' } } },
				'c~d': { type: 'integer' },
			},
		} as unknown as JSONSchema7Definition);

		expect(schema.safeParse({ tilde: 1, nested: true }).success).toBe(true);
		expect(schema.safeParse({ tilde: 'x', nested: true }).success).toBe(false);
		expect(schema.safeParse({ tilde: 1, nested: 'x' }).success).toBe(false);
	});

	test('resolves a $ref next to a $ref to the same definition', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: {
				shipping: {
					$ref: '#/$defs/Address',
					properties: { billing: { $ref: '#/$defs/Address' } },
				},
			},
			$defs: {
				Address: {
					type: 'object',
					properties: { city: { type: 'string' } },
					required: ['city'],
				},
			},
		} as unknown as JSONSchema7Definition);

		expect(schema.safeParse({ shipping: { city: 'Pune', billing: { city: 'Goa' } } }).success).toBe(
			true,
		);
		expect(schema.safeParse({ shipping: { city: 'Pune', billing: {} } }).success).toBe(false);
	});

	test('merges keywords next to the $ref with the target (properties, required, description)', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: {
				item: {
					$ref: '#/$defs/Base',
					description: 'sibling wins',
					properties: { extra: { type: 'string' } },
					required: ['extra'],
				},
			},
			required: ['item'],
			$defs: {
				Base: {
					type: 'object',
					description: 'base description',
					properties: { id: { type: 'integer' } },
					required: ['id'],
				},
			},
		} as unknown as JSONSchema7Definition) as z.ZodObject;

		expect(schema.safeParse({ item: { id: 1, extra: 'x' } }).success).toBe(true);
		expect(schema.safeParse({ item: { extra: 'x' } }).success).toBe(false);
		expect(schema.safeParse({ item: { id: 1 } }).success).toBe(false);
		expect(schema.safeParse({ item: { id: 'x', extra: 'x' } }).success).toBe(false);
		expect(schema.safeParse({ item: { id: 1, extra: 2 } }).success).toBe(false);
		expect(schema.shape.item.description).toBe('sibling wins');
	});

	test('keeps arguments named $defs or definitions but not the root sections', () => {
		const schema = jsonSchemaToZod({
			type: 'object',
			properties: {
				$defs: { type: 'string', description: 'a real argument' },
				definitions: { type: 'array', items: { type: 'integer' } },
				ref: { $ref: '#/$defs/Name' },
			},
			required: ['$defs'],
			$defs: { Name: { type: 'string' } },
			definitions: { Other: { type: 'integer' } },
		} as unknown as JSONSchema7Definition) as z.ZodObject;

		expect(Object.keys(schema.shape).sort()).toEqual(['$defs', 'definitions', 'ref']);
		expect(schema.safeParse({ $defs: 'x', definitions: [1], ref: 'y' }).success).toBe(true);
		expect(schema.safeParse({ definitions: [1] }).success).toBe(false);
		expect(schema.safeParse({ $defs: 1 }).success).toBe(false);
		expect(schema.safeParse({ $defs: 'x', definitions: ['a'] }).success).toBe(false);
		expect(schema.safeParse({ $defs: 'x', ref: 1 }).success).toBe(false);
	});

	test('a schema without $defs/definitions converts exactly as before', () => {
		expect(
			jsonSchemaToZod({
				type: 'object',
				properties: {
					customer_id: { type: 'string', description: 'id' },
					tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
				},
				required: ['customer_id'],
			}),
		).toMatchZod(
			z.object({
				customer_id: z.string().describe('id'),
				tags: z.array(z.enum(['a', 'b'])).optional(),
			}),
		);
	});
});
