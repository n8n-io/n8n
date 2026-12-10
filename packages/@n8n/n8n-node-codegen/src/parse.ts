<<<<<<< HEAD
import type { z } from 'zod';
=======
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { z } from 'zod/v4';
>>>>>>> 7e4b4d51 (refactor(core): Move the shared backend packages to zod/v4 (no-changelog) (#46740))

export function parse<T>(schema: z.ZodType<T>, value: unknown, subject: string): T {
	const result = schema.safeParse(value);
	if (result.success) return result.data;
	const issues = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
	throw new Error(`Cannot read ${subject}:\n- ${issues.join('\n- ')}`);
}
