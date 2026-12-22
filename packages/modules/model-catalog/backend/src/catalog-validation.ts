import type { ZodError } from 'zod';

import { catalogV1Schema, pointerV1Schema, type CatalogV1 } from './catalog-v1.schema';
import type { Result } from './result';

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
	try {
		return { ok: true, value: JSON.parse(text) };
	} catch {
		return { ok: false };
	}
}

const MAX_PATH_LENGTH = 200;

/**
 * Names the first problem by its code and path, for the log. Zod messages can quote values from
 * the body. The path holds IDs from the body, so it is cut short and escaped.
 */
function firstIssue(error: ZodError): string {
	const issue = error.issues[0];
	if (!issue) return 'unknown';
	return `${issue.code} at ${JSON.stringify(issue.path.join('.').slice(0, MAX_PATH_LENGTH))}`;
}

/** The revision that the pointer names. Never throws. */
export function parsePointer(text: string): Result<string> {
	const json = parseJson(text);
	if (!json.ok) return { ok: false, reason: 'The pointer is not valid JSON' };

	const result = pointerV1Schema.safeParse(json.value);
	if (!result.success) {
		return { ok: false, reason: `The pointer is not valid: ${firstIssue(result.error)}` };
	}
	return { ok: true, value: result.data.revision };
}

/**
 * `breaksContract` is true only when the JSON is valid but does not match the schema. Text that
 * is not JSON can come from a transfer problem, such as a cut body or a proxy error page.
 */
export type CatalogParseResult =
	| { ok: true; value: CatalogV1 }
	| { ok: false; reason: string; breaksContract: boolean };

/** The catalog, when it is valid. Never throws. */
export function parseCatalog(text: string): CatalogParseResult {
	const json = parseJson(text);
	if (!json.ok)
		return { ok: false, reason: 'The catalog is not valid JSON', breaksContract: false };

	const result = catalogV1Schema.safeParse(json.value);
	if (!result.success) {
		return {
			ok: false,
			reason: `The catalog is not valid: ${firstIssue(result.error)}`,
			breaksContract: true,
		};
	}
	return { ok: true, value: result.data };
}
