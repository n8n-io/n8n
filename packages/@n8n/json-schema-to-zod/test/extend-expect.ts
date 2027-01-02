import { expect, type MatcherState } from 'vitest';
import { z } from 'zod';

const isZodSchema = (value: unknown): value is z.ZodType =>
	typeof value === 'object' && value !== null && '_zod' in value;

const errorMessage = (error: (issue: object) => unknown) => {
	try {
		return error({});
	} catch {
		return String(error);
	}
};

/** A comparable form of a zod 4 schema: its definition, its checks with their values and messages, and its metadata. */
const describeSchema = (value: unknown, seen = new WeakSet<object>()): unknown => {
	if (typeof value === 'function') return '[function]';
	if (typeof value !== 'object' || value === null) return value;
	if (value instanceof RegExp) return value.toString();
	if (seen.has(value)) return '[circular]';
	seen.add(value);
	const description = describeChildren(value, seen);
	seen.delete(value);
	return description;
};

const describeChildren = (value: object, seen: WeakSet<object>): unknown => {
	if (Array.isArray(value)) return value.map((item) => describeSchema(item, seen));

	if (isZodSchema(value)) {
		const meta = value instanceof z.ZodType ? z.globalRegistry.get(value) : undefined;
		return { def: describeSchema(value._zod.def, seen), meta: describeSchema(meta, seen) };
	}

	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [
			key,
			key === 'error' && typeof item === 'function'
				? errorMessage(item as (issue: object) => unknown)
				: describeSchema(item, seen),
		]),
	);
};

expect.extend({
	toMatchZod(this: MatcherState, actual: z.ZodType, expected: z.ZodType) {
		const actualSerialized = JSON.stringify(describeSchema(actual), null, 2);
		const expectedSerialized = JSON.stringify(describeSchema(expected), null, 2);
		const pass = this.equals(actualSerialized, expectedSerialized);

		return {
			pass,
			message: pass
				? () => `Expected ${actualSerialized} not to match ${expectedSerialized}`
				: () => `Expected ${actualSerialized} to match ${expectedSerialized}`,
		};
	},
});

declare module 'vitest' {
	interface Matchers<R, T> {
		toMatchZod(expected: z.ZodType): R;
	}
}
