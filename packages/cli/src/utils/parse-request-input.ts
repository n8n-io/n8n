import type { z } from 'zod';

/**
 * Parses request input and stops at the first issue.
 *
 * The 400 response uses only the first issue. Without `abortEarly`, zod parses every element of an
 * invalid array and creates one issue for each, so a large invalid body costs a lot of time and
 * memory. `abortEarly` is an internal zod 4 option (zod sets it for `schema.validate()`), so it is
 * not in the public `ParseContext` type. The tests fail if a zod upgrade stops supporting it.
 */
export function parseRequestInput<T extends z.ZodType>(schema: T, input: unknown) {
	return schema.safeParse(input, { abortEarly: true } as z.core.ParseContext<z.core.$ZodIssue>);
}
