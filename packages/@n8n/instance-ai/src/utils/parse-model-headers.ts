import { validateHeaderName, validateHeaderValue } from 'node:http';

function isHttpHeader(name: string, value: unknown): value is string {
	if (typeof value !== 'string') return false;
	try {
		validateHeaderName(name);
		validateHeaderValue(name, value);
		return true;
	} catch {
		return false;
	}
}

/**
 * Parses the model headers of an environment variable: a JSON object of HTTP header names
 * and string values. An entry that is not a valid HTTP header is left out, and its name goes
 * to `onInvalidEntry`.
 */
export function parseModelHeadersJson(
	raw: string | undefined,
	onInvalidEntry?: (name: string) => void,
): Record<string, string> | undefined {
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;

	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return undefined;
	}

	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		return undefined;
	}

	const headers: Record<string, string> = {};
	for (const [key, value] of Object.entries(parsed)) {
		const name = key.trim();
		if (isHttpHeader(name, value)) headers[name] = value;
		else onInvalidEntry?.(name);
	}

	return Object.keys(headers).length > 0 ? headers : undefined;
}
