import { z, ZodError } from 'zod';

import { formatValidationError } from '@/public-api/public-api-validation-error';

/** Real Zod issues, so the shapes stay correct if Zod changes them. */
function format(location: 'body' | 'query' | 'params', schema: z.ZodType, data: unknown) {
	const result = schema.safeParse(data);
	if (result.success) throw new Error('Expected the schema to reject this input');
	return formatValidationError(location, result.error, data);
}

const widget = z
	.object({
		name: z.string(),
		active: z.undefined({ error: 'is read-only' }).optional(),
		nested: z.object({ label: z.string() }).optional(),
		items: z.array(z.object({ id: z.string() })).optional(),
	})
	.strict();

describe('formatValidationError', () => {
	it('prefixes the location and the field path', () => {
		const message = format('body', widget, { name: 1 });

		expect(message).toBe('request/body/name Invalid input: expected string, received number');
	});

	it('gives a fragment message its subject', () => {
		const message = format('body', widget, { name: 'w', active: false });

		expect(message).toBe('request/body/active is read-only');
	});

	it('joins a nested path with slashes', () => {
		const message = format('body', widget, { name: 'w', nested: { label: 1 } });

		expect(message).toBe(
			'request/body/nested/label Invalid input: expected string, received number',
		);
	});

	it('renders an array index as a path segment', () => {
		const message = format('body', widget, { name: 'w', items: [{ id: 1 }] });

		expect(message).toBe('request/body/items/0/id Invalid input: expected string, received number');
	});

	it('reports the location alone when the issue has no path', () => {
		const message = format('body', widget, []);

		expect(message).toBe('request/body Invalid input: expected object, received array');
	});

	it('uses the query location for a query DTO', () => {
		const limit = z.object({ limit: z.coerce.number() });

		const message = format('query', limit, { limit: 'abc' });

		expect(message).toBe('request/query/limit Invalid input: expected number, received NaN');
	});

	it('uses the params location for a path parameter', () => {
		const params = z.object({
			executionId: z.string().regex(/^\d+$/, 'must be a positive integer'),
		});

		const message = format('params', params, { executionId: 'abc' });

		expect(message).toBe('request/params/executionId must be a positive integer');
	});

	describe('a missing field keeps the legacy shape', () => {
		it('blames the containing object and names the field', () => {
			const message = format('body', widget, {});

			expect(message).toBe("request/body must have required property 'name'");
		});

		it('names the parent object for a nested field', () => {
			const message = format('body', widget, { name: 'w', nested: {} });

			expect(message).toBe("request/body/nested must have required property 'label'");
		});

		it('names a missing enum field, which zod 4 reports as invalid_value', () => {
			const message = format('body', z.object({ type: z.enum(['live', 'dry']) }), {});

			expect(message).toBe("request/body must have required property 'type'");
		});

		it('does not apply to an enum field with a wrong value', () => {
			const message = format('body', z.object({ type: z.enum(['live', 'dry']) }), { type: 'x' });

			expect(message).toBe('request/body/type Invalid option: expected one of "live"|"dry"');
		});

		it('does not apply to a field that is present but the wrong type', () => {
			const message = format('body', widget, { name: null });

			expect(message).toBe('request/body/name Invalid input: expected string, received null');
		});
	});

	it('falls back when the error carries no issues', () => {
		expect(formatValidationError('body', new ZodError([]), {})).toBe('Invalid request');
	});
});
