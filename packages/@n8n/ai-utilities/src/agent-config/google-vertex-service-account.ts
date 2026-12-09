import { isRecord } from '@n8n/utils/is-record';

export interface GoogleVertexServiceAccount {
	projectId: string;
	clientEmail: string;
	privateKey: string;
	raw: Record<string, unknown>;
}

/**
 * Parse a GCP service-account JSON string.
 * Returns `null` when `raw` is empty, malformed JSON, or not a JSON object.
 * Normalizes literal `\\n` escapes in `private_key` to newlines.
 */
export function parseGoogleVertexServiceAccount(
	raw: string | undefined,
): GoogleVertexServiceAccount | null {
	if (!raw?.trim()) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!isRecord(parsed)) return null;
	const normalized: Record<string, unknown> = { ...parsed };
	if (typeof normalized.private_key === 'string') {
		normalized.private_key = normalized.private_key.replace(/\\n/g, '\n');
	}
	return {
		projectId: typeof normalized.project_id === 'string' ? normalized.project_id.trim() : '',
		clientEmail: typeof normalized.client_email === 'string' ? normalized.client_email.trim() : '',
		privateKey: typeof normalized.private_key === 'string' ? normalized.private_key.trim() : '',
		raw: normalized,
	};
}
