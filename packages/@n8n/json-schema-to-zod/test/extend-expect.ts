import { expect, type MatcherState } from 'vitest';
import type { z } from 'zod';

expect.extend({
	toMatchZod(this: MatcherState, actual: z.ZodType, expected: z.ZodType) {
		const actualSerialized = JSON.stringify(actual._def, null, 2);
		const expectedSerialized = JSON.stringify(expected._def, null, 2);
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
