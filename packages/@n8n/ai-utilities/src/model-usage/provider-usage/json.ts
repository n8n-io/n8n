import { isRecord } from '@n8n/utils/is-record';

/** Parses JSON text. A byte order mark at the start, which `JSON.parse` rejects, is skipped. */
export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	} catch {
		return undefined;
	}
}

export function parseRecord(text: string) {
	const value = parseJson(text);
	return isRecord(value) ? value : undefined;
}
