import { UserError } from './errors';
import { NodeOperationError } from './errors/node-operation.error';
import type {
	ICredentialDataDecryptedObject,
	ICredentialType,
	INode,
	INodeProperties,
} from './interfaces';

export type DomainRestrictionMode = 'all' | 'domains' | 'none';

const DEFAULT_SURFACE = 'HTTP Request';

/** The credential field that holds the restriction mode. */
export const DOMAIN_RESTRICTION_MODE_FIELD = 'allowedHttpRequestDomains';

/** The credential field that holds the allowed domains. It is read only in the `domains` mode. */
export const DOMAIN_RESTRICTION_DOMAINS_FIELD = 'allowedDomains';

/** The one mode in which the allowed domains list applies. */
export const DOMAIN_RESTRICTION_DOMAINS_MODE: DomainRestrictionMode = 'domains';

export const DOMAIN_RESTRICTION_FIELDS: INodeProperties[] = [
	{
		displayName: 'Allowed HTTP Request Domains',
		name: DOMAIN_RESTRICTION_MODE_FIELD,
		type: 'options',
		options: [
			{
				name: 'All',
				value: 'all',
				description: 'Allow all requests when used in the HTTP Request or GraphQL node',
			},
			{
				name: 'Specific Domains',
				value: 'domains',
				description: 'Restrict requests to specific domains',
			},
			{
				name: 'None',
				value: 'none',
				description: 'Block all requests when used in the HTTP Request or GraphQL node',
			},
		],
		default: 'all',
		description:
			'Control which domains this credential can be used with in HTTP Request or GraphQL nodes',
	},
	{
		displayName: 'Allowed Domains',
		name: DOMAIN_RESTRICTION_DOMAINS_FIELD,
		type: 'string',
		default: '',
		placeholder: 'example.com, *.subdomain.com',
		description: 'Comma-separated list of allowed domains (supports wildcards with *)',
		displayOptions: {
			show: {
				[DOMAIN_RESTRICTION_MODE_FIELD]: [DOMAIN_RESTRICTION_DOMAINS_MODE],
			},
		},
	},
];

function isRestrictionMode(value: unknown): value is DomainRestrictionMode {
	return value === 'all' || value === 'domains' || value === 'none';
}

function readMode(
	credentialData: ICredentialDataDecryptedObject,
): DomainRestrictionMode | undefined {
	const value = credentialData[DOMAIN_RESTRICTION_MODE_FIELD];
	return isRestrictionMode(value) ? value : undefined;
}

function readAllowedDomainsField(
	credentialData: ICredentialDataDecryptedObject,
): string | undefined {
	const value = credentialData[DOMAIN_RESTRICTION_DOMAINS_FIELD];
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function shouldInjectDomainRestrictionFields(credentialType: ICredentialType): boolean {
	if (credentialType.hideDomainRestrictionFields) {
		return false;
	}
	return (
		credentialType.authenticate !== undefined ||
		credentialType.genericAuth === true ||
		(Array.isArray(credentialType.extends) &&
			(credentialType.extends.includes('oAuth2Api') ||
				credentialType.extends.includes('oAuth1Api') ||
				credentialType.extends.includes('googleOAuth2Api')))
	);
}

/** Idempotent — safe to call repeatedly. */
export function injectDomainRestrictionFields(credentialType: ICredentialType): INodeProperties[] {
	const properties = Array.isArray(credentialType.properties) ? credentialType.properties : [];
	if (!shouldInjectDomainRestrictionFields(credentialType)) {
		return properties;
	}
	if (properties.some((prop) => prop.name === DOMAIN_RESTRICTION_MODE_FIELD)) {
		return properties;
	}
	return [...properties, ...DOMAIN_RESTRICTION_FIELDS];
}

/**
 * Rewrites a configured domain into the ASCII form `URL#hostname` reports, so an
 * allowlist entry written in its unicode form (`münchen.de`) still matches the
 * punycode hostname the URL parser produces (`xn--mnchen-3ya.de`).
 *
 * Entries that are not a plain hostname (`example.com:8080`, `foo bar`) are kept
 * verbatim, so they keep behaving as before and never match by accident. That
 * includes a backslash or a percent sign: `URL` treats `\` as a separator, so
 * `example.com\evil.com` would otherwise collapse to `example.com` and match a
 * domain the customer never configured.
 */
function normalizeAllowedDomain(domain: string): string {
	const isWildcard = domain.startsWith('*.');
	const host = isWildcard ? domain.slice(2) : domain;
	if (host === '' || /[\s\\/:?#@%]/.test(host)) return domain;

	let asciiHost: string;
	try {
		asciiHost = new URL(`https://${host}`).hostname;
	} catch {
		return domain;
	}
	if (asciiHost === '') return domain;

	return isWildcard ? `*.${asciiHost}` : asciiHost;
}

type NormalizedAllowedDomains = {
	exact: Set<string>;
	/** Suffixes of `*.` entries, without the `*.` prefix. Never empty strings. */
	wildcards: string[];
};

/**
 * Normalising an allowlist parses every entry with `URL`, and the same allowlist
 * string is checked on every request a credential makes. Keep the parsed form of
 * the most recently used allowlists. Bounded so a stream of distinct strings
 * cannot grow memory without limit.
 */
const ALLOWED_DOMAINS_CACHE_LIMIT = 128;
const normalizedAllowedDomainsCache = new Map<string, NormalizedAllowedDomains>();

function getNormalizedAllowedDomains(allowedDomains: string): NormalizedAllowedDomains {
	const cached = normalizedAllowedDomainsCache.get(allowedDomains);
	if (cached) return cached;

	const normalized: NormalizedAllowedDomains = { exact: new Set(), wildcards: [] };
	for (const rawDomain of allowedDomains.split(',')) {
		const domain = normalizeAllowedDomain(rawDomain.trim().toLowerCase().replace(/\.$/, ''));
		if (!domain) continue;

		if (domain.startsWith('*.')) {
			const domainSuffix = domain.substring(2);
			if (domainSuffix) normalized.wildcards.push(domainSuffix);
		} else {
			normalized.exact.add(domain);
		}
	}

	if (normalizedAllowedDomainsCache.size >= ALLOWED_DOMAINS_CACHE_LIMIT) {
		const oldestKey = normalizedAllowedDomainsCache.keys().next().value;
		if (oldestKey !== undefined) normalizedAllowedDomainsCache.delete(oldestKey);
	}
	normalizedAllowedDomainsCache.set(allowedDomains, normalized);
	return normalized;
}

/** `*.example.com` matches subdomains only, never the bare domain. */
export function isDomainAllowed(options: { url: string; allowedDomains: string }): boolean {
	const { url: urlString, allowedDomains } = options;
	if (!allowedDomains || allowedDomains.trim() === '') {
		return true;
	}

	const hostname = toHostname(urlString);
	if (!hostname) return false;

	const { exact, wildcards } = getNormalizedAllowedDomains(allowedDomains);
	if (exact.has(hostname)) return true;

	for (const domainSuffix of wildcards) {
		if (hostname.endsWith('.' + domainSuffix)) return true;
	}

	return false;
}

/**
 * The host alone — it is all the allowlist decision uses, and the only part the
 * reader needs in order to act on the error. Dropping the rest keeps per-request
 * values out of a message that is persisted with the execution.
 */
function toDisplayHost(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		// No host to name. Fall back to the URL without the parts that carry
		// per-request values: cut at the first `?`/`#` and drop any `user:pass@`.
		return url.split(/[?#]/)[0].replace(/^([A-Za-z][\w+.-]*:\/\/)[^/@]*@/, '$1');
	}
}

/** Hostname of an absolute URL, normalised for matching. `undefined` when there is none. */
export function toHostname(url: string | undefined): string | undefined {
	if (!url) return undefined;
	try {
		return new URL(url).hostname.toLowerCase().replace(/\.$/, '') || undefined;
	} catch {
		return undefined;
	}
}

/** Throws `UserError` when `node` is omitted, so callers without an `INode` (axios helper) get a wrappable error. */
export function assertUrlAllowed(options: {
	url: string;
	allowedDomains?: string;
	node?: INode;
}): void {
	const { url, allowedDomains, node } = options;
	if (!allowedDomains) return;
	if (isDomainAllowed({ url, allowedDomains })) return;

	const message = `Domain not allowed: This credential is restricted from accessing ${toDisplayHost(url)}. Only the following domains are allowed: ${allowedDomains}`;
	throw node ? new NodeOperationError(node, message) : new UserError(message);
}

/**
 * Returns the allowlist for forwarding to per-hop redirect checks; `undefined` means allow-all.
 *
 * `'none'` blocks the caller outright, unless `credentialOwnedSurface` says the URL comes from
 * a node definition rather than from the user — set that only for such callers, never for a
 * URL that arrives as request input.
 *
 * On such a surface, pass `nodeEndpointUrl` and its host joins the `'domains'` allowlist, so a
 * list the user wrote with the HTTP Request node in mind does not stop the credential working in
 * the node it belongs to. A node that decides its endpoint later — in `preSend`, or in the
 * credential's own `authenticate` — has no host to offer here and stays subject to the list.
 */
export function getCredentialAllowedDomains(options: {
	node: INode;
	credentialData: ICredentialDataDecryptedObject;
	surface?: string;
	credentialOwnedSurface?: boolean;
	nodeEndpointUrl?: string;
}): string | undefined {
	const {
		node,
		credentialData,
		surface = DEFAULT_SURFACE,
		credentialOwnedSurface,
		nodeEndpointUrl,
	} = options;
	const mode = readMode(credentialData);
	// Guarded on the flag: a surface where the user picks the URL must never widen its allowlist.
	const endpointHost = credentialOwnedSurface ? toHostname(nodeEndpointUrl) : undefined;
	// A comma is a legal host character and would split into extra allowlist entries.
	const ownHost = endpointHost?.includes(',') ? undefined : endpointHost;

	if (mode === 'none') {
		if (!credentialOwnedSurface) {
			throw new NodeOperationError(
				node,
				`This credential is configured to prevent use within an ${surface} node`,
			);
		}
		return undefined;
	}

	if (mode === 'domains') {
		const allowedDomains = readAllowedDomainsField(credentialData);
		if (!allowedDomains) {
			if (ownHost) return ownHost;
			throw new NodeOperationError(
				node,
				'No allowed domains specified. Configure allowed domains or change restriction setting.',
			);
		}
		if (!ownHost || isDomainAllowed({ url: `https://${ownHost}`, allowedDomains })) {
			return allowedDomains;
		}
		return `${ownHost}, ${allowedDomains}`;
	}

	return undefined;
}

/**
 * Passing `pinnedUrl` switches `'none'` mode from "block all" to "allow only
 * the pinned URL" — for surfaces like OpenAI where the credential pins a base
 * URL but the user may override it. A falsy `pinnedUrl` makes `'none'` a no-op.
 */
export function assertCredentialAllowsUrl(options: {
	node: INode;
	credentialData: ICredentialDataDecryptedObject;
	url: string;
	pinnedUrl?: string;
	surface?: string;
}): string | undefined {
	const { node, credentialData, url, surface = DEFAULT_SURFACE } = options;
	const usePinnedUrlSemantic = 'pinnedUrl' in options;
	const mode = readMode(credentialData);

	if (mode === 'none') {
		if (!usePinnedUrlSemantic) {
			throw new NodeOperationError(
				node,
				`This credential is configured to prevent use within an ${surface} node`,
			);
		}
		if (options.pinnedUrl && url !== options.pinnedUrl) {
			throw new NodeOperationError(
				node,
				`Domain not allowed: This credential is restricted from accessing ${url}.`,
			);
		}
		return undefined;
	}

	if (mode === 'domains') {
		const allowedDomains = readAllowedDomainsField(credentialData);
		if (!allowedDomains) {
			throw new NodeOperationError(
				node,
				'No allowed domains specified. Configure allowed domains or change restriction setting.',
			);
		}
		assertUrlAllowed({ url, allowedDomains, node });
		return allowedDomains;
	}

	return undefined;
}

/**
 * Allowlist for a request the credential itself issues — its own token exchange, against a
 * host the credential declares. `undefined` means unrestricted.
 *
 * This is a credential-owned surface in the sense `getCredentialAllowedDomains` means it,
 * so `'none'` is a no-op here for the same reason it is there: the editor writes `'none'`
 * by default when it creates OAuth and quick-connect credentials, and blocking on it would
 * stop those credentials obtaining a token at all. Only an explicit `'domains'` list
 * applies. Unlike that function it takes no `INode`, because `runPreAuthentication` has
 * none to give.
 *
 * The list is never widened by the host being requested: unlike a node endpoint declared
 * in a node definition, a hook's target is read from a credential field the user typed.
 *
 * @throws {UserError} if `'domains'` is set with an empty list.
 */
export function getCredentialOwnRequestAllowedDomains(
	credentialData: ICredentialDataDecryptedObject,
): string | undefined {
	if (readMode(credentialData) !== 'domains') return undefined;

	const allowedDomains = readAllowedDomainsField(credentialData);
	if (!allowedDomains) {
		throw new UserError(
			'No allowed domains specified. Configure allowed domains or change restriction setting.',
		);
	}

	return allowedDomains;
}
