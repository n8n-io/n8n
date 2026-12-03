export type RedirectUriError = 'invalidUrl' | 'invalidProtocol' | 'httpsRequired';

/** Validates a single OAuth redirect URI; returns the error kind or null when valid. */
export function validateRedirectUri(uri: string): RedirectUriError | null {
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return 'invalidUrl';
	}

	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		return 'invalidProtocol';
	}

	const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
	if (!isLocalhost && url.protocol !== 'https:') {
		return 'httpsRequired';
	}

	return null;
}

export type HttpsRedirectUriError = 'invalidUrl' | 'httpsRequired';

/** Validates a redirect URI that must use HTTPS, with no exception for localhost. */
export function validateHttpsRedirectUri(uri: string): HttpsRedirectUriError | null {
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return 'invalidUrl';
	}
	return url.protocol === 'https:' ? null : 'httpsRequired';
}

/** One editable row of a URL list. The id keeps the row identity when other rows go. */
export interface UrlDraft {
	id: number;
	value: string;
}

let nextUrlDraftId = 0;

export function createUrlDraft(value = ''): UrlDraft {
	return { id: nextUrlDraftId++, value };
}
