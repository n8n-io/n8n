import { isIP } from 'node:net';

/**
 * The registrable domain of a hostname, for example "linkedin.com" for "accounts.linkedin.com".
 * A login is saved for this domain. Nothing for an IP address or a hostname without one, such
 * as "localhost".
 */
export async function registrableDomainOf(hostname: string): Promise<string | undefined> {
	if (!hostname || isIP(hostname)) return undefined;
	const { get: getRegistrableDomain } = await import('psl');
	return getRegistrableDomain(hostname) ?? undefined;
}

/** The hostname of a page URL, or nothing when the URL has none. */
export function hostnameOf(pageUrl: string | undefined): string | undefined {
	if (!pageUrl || !URL.canParse(pageUrl)) return undefined;
	return new URL(pageUrl).hostname || undefined;
}
