import type { z } from 'zod';

/**
 * Replaces zod 3 `invalid_type_error`: the message applies to a value of the wrong type. A missing
 * value keeps the default message.
 */
export const invalidTypeError =
	(message: string) =>
	(issue: z.core.$ZodRawIssue): string | undefined =>
		issue.input === undefined ? undefined : message;
