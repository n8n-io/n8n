import { z } from 'zod';

import { shapeToStandardSchema } from '../tool-schema.util';

<<<<<<< HEAD
=======
// Pass through to the real conversion, so the tests can count the calls.
vi.mock('zod', async (importOriginal) => {
	const actual = await importOriginal<typeof import('zod')>();
	return { ...actual, z: { ...actual.z, toJSONSchema: vi.fn(actual.z.toJSONSchema) } };
});

>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
describe('shapeToStandardSchema', () => {
	const schema = shapeToStandardSchema({
		query: z.string().optional().describe('search text'),
		limit: z.number().int().min(1),
	});

	// Claude Desktop and other strict clients reject a tool whose schema declares
	// draft-07, and MCP requires every client to support 2020-12.
	it('advertises the shape as JSON Schema 2020-12', () => {
		const json = schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' });

		expect(json.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
		expect(json).toMatchObject({
			type: 'object',
			properties: {
				query: { type: 'string', description: 'search text' },
				limit: { type: 'integer', minimum: 1 },
			},
			required: ['limit'],
		});
	});

	// zod 4.6 rejects a missing key for `z.custom()` and `z.unknown()` unless it is optional, so
	// clients must be told the key is required.
	it('requires a key exactly when validation rejects it missing', () => {
		const withCustom = shapeToStandardSchema({
			payload: z.custom<object>(() => true),
			note: z.unknown().optional(),
		});

		const json = withCustom['~standard'].jsonSchema.input({ target: 'draft-2020-12' });

		expect(json.required).toEqual(['payload']);
		expect(withCustom['~standard'].validate({})).toHaveProperty('issues');
		expect(withCustom['~standard'].validate({ payload: {} })).toEqual({ value: { payload: {} } });
	});

	it('advertises tuples with the 2020-12 keywords', () => {
		const withTuple = shapeToStandardSchema({
			range: z.tuple([z.number(), z.number()]).rest(z.number()),
		});

		const json = withTuple['~standard'].jsonSchema.input({ target: 'draft-2020-12' });

		expect(json.properties).toMatchObject({
			range: {
				type: 'array',
				prefixItems: [{ type: 'number' }, { type: 'number' }],
				items: { type: 'number' },
			},
		});
		expect(JSON.stringify(json)).not.toContain('additionalItems');
	});

	it('declares the same dialect on input and output', () => {
		const standard = schema['~standard'];

		expect(standard.jsonSchema.output({ target: 'draft-2020-12' }).$schema).toBe(
			standard.jsonSchema.input({ target: 'draft-2020-12' }).$schema,
		);
	});

	it('validates through the original zod object', async () => {
		const good = await schema['~standard'].validate({ query: 'hi', limit: 3 });
		expect(good).toEqual({ value: { query: 'hi', limit: 3 } });

		const bad = await schema['~standard'].validate({ limit: 0 });
		expect('issues' in bad && bad.issues).toEqual([
			expect.objectContaining({ path: ['limit'], message: expect.any(String) }),
		]);
	});

	it('strips unknown keys like the zod object it wraps', async () => {
		const result = await schema['~standard'].validate({ limit: 1, extra: 'x' });
		expect(result).toEqual({ value: { limit: 1 } });
	});

	// The v2 SDK validates a tool's returned value against its declared
	// outputSchema. Tools that report handled failures in structured output
	// (execute_workflow, test_workflow, get_execution, …) return an error-marker
	// shape instead of the success fields, so their output schema admits an
	// 'error' status, keeps `error` optional, and makes success-only fields
	// nullable. This locks that a handled-error payload still validates, so the
	// output check can't turn a reported failure into a protocol error.
	it('accepts a handled-error payload for a tool that reports failures in structured output', async () => {
		const output = shapeToStandardSchema({
			executionId: z.string().nullable(),
			status: z.enum(['success', 'error', 'running']),
			error: z.string().optional(),
		});

		const handledError = await output['~standard'].validate({
			executionId: null,
			status: 'error',
			error: 'workflow failed',
		});

		expect(handledError).toEqual({
			value: { executionId: null, status: 'error', error: 'workflow failed' },
		});
	});

	// A Zod instance reused across two properties must be inlined at both use
	// sites. The generator's default strategy dedupes the second occurrence into
	// a `$ref` to a `#/properties/...` path, which strict clients (e.g. Zod v4's
	// `fromJSONSchema`) refuse to resolve — they only follow refs into `$defs` —
	// leaving the tool's arguments unvalidated client-side.
	it('inlines a schema instance that is reused across the shape instead of emitting a $ref', () => {
		const sharedPosition = z.array(z.number()).length(2).describe('Canvas [x, y].');
		const reusing = shapeToStandardSchema({
			node: z.object({ position: sharedPosition.optional() }).optional(),
			position: sharedPosition.optional().describe('For setNodePosition.'),
		});

		const json = reusing['~standard'].jsonSchema.input({ target: 'draft-2020-12' });

		expect(JSON.stringify(json)).not.toContain('$ref');
		expect(json.properties).toMatchObject({
			node: {
				type: 'object',
				properties: {
					position: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 },
				},
			},
			// The second occurrence keeps its own description override.
			position: {
				type: 'array',
				items: { type: 'number' },
				minItems: 2,
				maxItems: 2,
				description: 'For setNodePosition.',
			},
		});
	});
<<<<<<< HEAD
=======

	// The MCP server is rebuilt on every request, and most tool shapes are
	// module-level constants. The conversion must run once for each shape, and
	// only when a client reads the JSON Schema.
	describe('JSON Schema conversion', () => {
		const options = { target: 'draft-2020-12' } as const;

		beforeEach(() => {
			vi.mocked(z.toJSONSchema).mockClear();
		});

		it('does not convert the shape until the JSON Schema is read', async () => {
			const bridged = shapeToStandardSchema({ limit: z.number().int().min(1) });

			expect(await bridged['~standard'].validate({ limit: 2 })).toEqual({ value: { limit: 2 } });
			expect(await bridged['~standard'].validate({ limit: 0 })).toHaveProperty('issues');
			expect(z.toJSONSchema).not.toHaveBeenCalled();

			bridged['~standard'].jsonSchema.input(options);

			expect(z.toJSONSchema).toHaveBeenCalledTimes(1);
		});

		it('converts a shape once when each request bridges it again', () => {
			const shape = { query: z.string().optional() };
			const first = shapeToStandardSchema(shape)['~standard'].jsonSchema;
			const second = shapeToStandardSchema(shape)['~standard'].jsonSchema;

			const json = first.input(options);

			expect(first.output(options)).toBe(json);
			expect(second.input(options)).toBe(json);
			expect(second.output(options)).toBe(json);
			expect(z.toJSONSchema).toHaveBeenCalledTimes(1);
		});

		it('converts different shape objects separately', () => {
			const first = shapeToStandardSchema({ query: z.string() })['~standard'].jsonSchema;
			const second = shapeToStandardSchema({ query: z.string() })['~standard'].jsonSchema;

			expect(second.input(options)).not.toBe(first.input(options));
			expect(z.toJSONSchema).toHaveBeenCalledTimes(2);
		});
	});
>>>>>>> 35507cd6b (build: Upgrade zod to 4.6.7 and keep zod 3 code on zod/v3 (no-changelog) (#47479))
});
