import type { IDataObject } from 'n8n-workflow';

import { REDACTED, redactSecretsInText } from './errors';

const MAX_FAILURE_LENGTH = 500;

/**
 * Read the token from a Qualys token endpoint response. `POST /auth` and
 * `POST /auth/oidc` answer with the bare JWT as text. A JSON body is also
 * accepted, in case a platform wraps the token.
 */
export function extractToken(body: unknown): string {
	if (typeof body === 'string') {
		return body.trim();
	}

	if (body && typeof body === 'object') {
		const data = body as IDataObject;
		for (const candidate of [data.access_token, data.accessToken, data.token, data.jwt]) {
			if (typeof candidate === 'string' && candidate.trim()) {
				return candidate.trim();
			}
		}
	}

	return '';
}

/**
 * What the token endpoint said about the rejection, in one line. The text is
 * shown in the UI and stored with the execution, so the secret and any token
 * are masked and the length is limited.
 */
export function describeTokenFailure(body: unknown, statusCode: number, secret = ''): string {
	let text = '';

	if (typeof body === 'string') {
		text = body.trim();
	} else if (body && typeof body === 'object') {
		text = String((body as IDataObject).message ?? '').trim();
	}

	if (!text) {
		return `HTTP ${statusCode}`;
	}

	if (secret) {
		text = text.split(secret).join(REDACTED);
	}

	text = redactSecretsInText(text);
	return text.length > MAX_FAILURE_LENGTH ? `${text.slice(0, MAX_FAILURE_LENGTH)}…` : text;
}
