import type { ZodError } from 'zod';

/**
 * Names the offending field in a validation failure, the way the legacy validator did:
 * Ajv's `errorsText(errors, { dataVar: 'request' })` renders `request/body/active is read-only`.
 * Without the path, a message written as a fragment ("is read-only", "Required") has no subject.
 */
export function formatValidationError(
	location: 'body' | 'query' | 'params',
	error: ZodError,
	input: unknown,
): string {
	const issue = error.issues[0];
	if (!issue) return 'Invalid request';

	// A missing field is the one case where Zod and Ajv disagree on more than wording: Ajv blames
	// the containing object and names the field in the message, Zod blames the field. Two public
	// API tests already pin Ajv's form, so keep it. Zod 4 reports a missing enum or literal value as
	// `invalid_value`, not `invalid_type`.
	const isMissing =
		(issue.code === 'invalid_type' || issue.code === 'invalid_value') &&
		issue.path.length > 0 &&
		isUndefinedAt(input, issue.path);
	if (isMissing) {
		const parent = issue.path.slice(0, -1);
		const field = issue.path[issue.path.length - 1];
		const prefix = parent.length > 0 ? `/${parent.join('/')}` : '';

		return `request/${location}${prefix} must have required property '${String(field)}'`;
	}

	const path = issue.path.length > 0 ? `/${issue.path.join('/')}` : '';

	return `request/${location}${path} ${issue.message}`;
}

// Zod 4 issues do not carry the received value, so read it from the input.
function isUndefinedAt(input: unknown, path: readonly PropertyKey[]): boolean {
	let value = input;
	for (const key of path) {
		if (typeof value !== 'object' || value === null) return false;
		value = Reflect.get(value, key);
	}
	return value === undefined;
}
