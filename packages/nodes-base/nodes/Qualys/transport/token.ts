import { isRecord } from '@n8n/utils/is-record';

import { redactSecrets } from './errors';

/** What the token endpoint said about the rejection, without the client secret. */
export function describeTokenFailure(body: unknown, statusCode: number, secret: string): string {
	const text = String((isRecord(body) ? body.message : body) ?? '').trim();
	return text ? redactSecrets(text, secret) : `HTTP ${statusCode}`;
}
