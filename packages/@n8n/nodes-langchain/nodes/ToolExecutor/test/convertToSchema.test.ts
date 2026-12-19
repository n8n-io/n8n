import { z as z4 } from 'zod';
import { z } from 'zod/v3';

import { convertValueBySchema, convertObjectBySchema } from '../utils/convertToSchema';

describe('convertToSchema', () => {
	describe('convertValueBySchema', () => {
		it('converts string input for a zod 4 schema too', () => {
			const schema = z4.object({ count: z4.number(), active: z4.boolean() });

			expect(convertValueBySchema('{"count":"5","active":"true"}', schema)).toEqual({
				count: 5,
				active: true,
			});
		});

		it('should convert string to number when schema is ZodNumber', () => {
			const result = convertValueBySchema('42', z.number());
			expect(result).toBe(42);
		});

		it('should convert string to boolean when schema is ZodBoolean', () => {
			expect(convertValueBySchema('true', z.boolean())).toBe(true);
			expect(convertValueBySchema('false', z.boolean())).toBe(false);
			expect(convertValueBySchema('TRUE', z.boolean())).toBe(true);
			expect(convertValueBySchema('FALSE', z.boolean())).toBe(false);
		});

		it('should parse JSON string when schema is ZodObject', () => {
			const result = convertValueBySchema(
				'{"key": "value", "other_key": 1, "booleanValue": false }',
				z.object({}),
			);
			expect(result).toEqual({ key: 'value', other_key: 1, booleanValue: false });
		});

		it('should return original value if JSON parsing fails', () => {
			const result = convertValueBySchema('invalid json', z.object({}));
			expect(result).toEqual('invalid json');
		});

		it('should return original value for non-string inputs', () => {
			const input = { key: 'value' };
			const result = convertValueBySchema(input, z.object({}));
			expect(result).toEqual(input);
		});
	});

	describe('convertObjectBySchema', () => {
		it('should convert object values according to schema', () => {
			const schema = z.object({
				numberValue: z.number(),
				booleanValue: z.boolean(),
				object: z.object({}),
				unchanged: z.string(),
			});

			const input = {
				numberValue: '42',
				booleanValue: 'true',
				object: '{"nested": "value"}',
				unchanged: 'string value',
			};

			const result = convertObjectBySchema(input, schema);

			expect(result).toEqual({
				numberValue: 42,
				booleanValue: true,
				object: { nested: 'value' },
				unchanged: 'string value',
			});
		});

		it('should return original object if schema has no shape', () => {
			const input = { key: 'value' };
			const result = convertObjectBySchema(input, {});
			expect(result).toBe(input);
		});

		it('should return original object if input is null', () => {
			const result = convertObjectBySchema(null, z.object({}));
			expect(result).toBeNull();
		});

		it('should handle nested objects', () => {
			const schema = z.object({
				nested: z.object({
					numberValue: z.number(),
					booleanValue: z.boolean(),
				}),
			});

			const input = {
				nested: {
					numberValue: '42',
					booleanValue: 'true',
				},
			};

			const result = convertObjectBySchema(input, schema);

			expect(result).toEqual({
				nested: {
					numberValue: 42,
					booleanValue: true,
				},
			});
		});

		it('should preserve fields not in schema', () => {
			const schema = z.object({
				number: z.number(),
			});

			const input = {
				number: '42',
				extra: 'value',
			};

			const result = convertObjectBySchema(input, schema);

			expect(result).toEqual({
				number: 42,
				extra: 'value',
			});
		});

		it('should keep __proto__ and constructor fields as own properties', () => {
			const schema = z.object({ number: z.number() });
			const input: unknown = JSON.parse(
				'{"number":"42","__proto__":{"number":"7"},"constructor":{"name":"x"}}',
			);

			const result = convertObjectBySchema(input, schema);

			expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
			expect(JSON.stringify(result)).toBe(
				'{"number":42,"__proto__":{"number":"7"},"constructor":{"name":"x"}}',
			);
		});
	});
});
