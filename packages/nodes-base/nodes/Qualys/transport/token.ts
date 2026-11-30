import type { IDataObject } from 'n8n-workflow';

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

/** Whatever the token endpoint said about the rejection, in one line. */
export function describeTokenFailure(body: unknown, statusCode: number): string {
	if (typeof body === 'string' && body.trim()) {
		return body.trim();
	}

	if (body && typeof body === 'object') {
		const message = String((body as IDataObject).message ?? '');
		if (message) {
			return message;
		}
	}

	return `HTTP ${statusCode}`;
}
