import { ALLOWED_DOMAINS } from '@n8n/api-types';

/**
 * Turn an admin-entered domain into the bare hostname that `isAllowedDomain()` matches.
 * Accepts `example.com`, `*.example.com`, `.example.com` and pasted URLs such as
 * `https://example.com/docs`. Returns `undefined` for an entry that is not a hostname.
 */
export function normalizeTrustedDomain(entry: string): string | undefined {
	const trimmed = entry.trim();
	if (!trimmed) return undefined;

	let hostname: string;
	try {
		hostname = new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`).hostname;
	} catch {
		return undefined;
	}

	// Strip the prefix after parsing, so `https://*.example.com` works like `*.example.com`.
	// The URL parser lowercases only http(s) and other special schemes, so lowercase here too.
	const host = hostname
		.replace(/^\*?\./, '')
		.replace(/\.$/, '')
		.toLowerCase();
	// A wildcard or an empty label left in the host can never match a real hostname.
	if (!host || host.includes('*') || host.split('.').includes('')) return undefined;
	return host;
}

export interface TrustedDomains {
	domains: ReadonlySet<string>;
	/** Non-empty custom entries that are not a hostname, as the admin entered them. */
	invalidEntries: string[];
}

/**
 * Build the set of trusted domains from the built-in list and the admin's own entries.
 * Without the built-in list and without entries, the set is empty, so no domain is trusted.
 */
export function buildTrustedDomains(options: {
	includeDefaults: boolean;
	customDomains: readonly string[];
}): TrustedDomains {
	const domains = new Set<string>(options.includeDefaults ? ALLOWED_DOMAINS : []);
	const invalidEntries: string[] = [];
	for (const entry of options.customDomains) {
		if (!entry.trim()) continue;
		const host = normalizeTrustedDomain(entry);
		if (host) domains.add(host);
		else invalidEntries.push(entry);
	}
	return { domains, invalidEntries };
}
