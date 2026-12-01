import { isRecord } from '@n8n/utils/is-record';
import type { CookieOptions, Request } from 'express';

export function appCookieName(baseUrl: URL, suffix: string): string {
	return `${baseUrl.protocol === 'https:' ? '__Host-' : ''}n8n-app-${suffix}`;
}

export function appCookieOptions(baseUrl: URL): CookieOptions {
	return {
		httpOnly: true,
		secure: baseUrl.protocol === 'https:',
		sameSite: 'lax',
		path: '/',
	};
}

export function embeddedAppCookieOptions(baseUrl: URL): CookieOptions {
	// Browsers treat localhost as secure, so an embedded preview also works in local development.
	const isLocalhost = baseUrl.hostname === 'localhost' || baseUrl.hostname.endsWith('.localhost');
	if (baseUrl.protocol !== 'https:' && !isLocalhost) return appCookieOptions(baseUrl);
	return { httpOnly: true, secure: true, sameSite: 'none', partitioned: true, path: '/' };
}

/** The editor embeds the preview host in a frame on another site. */
export function hostCookieOptions(baseUrl: URL, kind: 'published' | 'preview'): CookieOptions {
	return kind === 'preview' ? embeddedAppCookieOptions(baseUrl) : appCookieOptions(baseUrl);
}

export function readCookie(req: Request, name: string): string | undefined {
	const value: unknown = isRecord(req.cookies) ? req.cookies[name] : undefined;
	return typeof value === 'string' ? value : undefined;
}
