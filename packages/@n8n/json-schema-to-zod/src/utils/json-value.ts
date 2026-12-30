import { z } from 'zod';

import type { Serializable } from '../types';

/** Whether two JSON values are equal. The order of object keys does not matter. */
const isEqual = (a: unknown, b: unknown): boolean => {
	if (a === b) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				Object.prototype.hasOwnProperty.call(b, key) &&
				isEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
		)
	);
};

/**
 * A schema that accepts only this JSON value. `z.literal()` takes only primitives: in zod 4 an
 * array means "any of these values". `z.any()` with a check, not `z.custom()`, because
 * `toJSONSchema` throws on a custom type unless the caller sets `unrepresentable: 'any'`.
 */
export const jsonValue = (value: Serializable): z.ZodType =>
	value !== null && typeof value === 'object'
		? z
				.any()
				.refine((input) => isEqual(input, value), 'Invalid input')
				.meta({ const: value })
		: z.literal(value);
