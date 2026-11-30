import type { ExecutionSecurityContext } from './security-context';

export type CredentialSourceKind =
	| 'stored'
	| 'agent-own'
	| 'caller-obo'
	| 'builder-lent'
	| 'runtime-rule'
	| 'external-broker';

export interface CredentialResolutionRequest {
	readonly credentialId?: string;
	readonly credentialType: string;
	readonly nodeType: string;
	readonly sourceKind: CredentialSourceKind;
	readonly targetHost?: string;
	readonly brokerId?: 'sap-gateway' | 'entra-agent-id' | 'lighthouse';
}

export interface ResolvedCredentialLease {
	readonly data: Readonly<Record<string, unknown>>;
	readonly sourceKind: CredentialSourceKind;
	readonly credentialId?: string;
	readonly allowedDomains?: readonly string[];
	readonly expiresAt?: number;
	/** Must run in a `finally` block to scrub transient secrets after step execution. */
	release(): void;
}

export interface ICredentialProvider {
	readonly sourceKind: CredentialSourceKind;
	supports(request: CredentialResolutionRequest): boolean;
	resolve(
		securityCtx: ExecutionSecurityContext,
		request: CredentialResolutionRequest,
	): Promise<ResolvedCredentialLease>;
}

const VALID_DNS_HOSTNAME =
	/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4_LITERAL = /^\d+(?:\.\d+)*$/;

function isValidDnsHostname(host: string): boolean {
	if (host.length === 0 || host.length > 253) return false;
	if (!VALID_DNS_HOSTNAME.test(host)) return false;
	if (IPV4_LITERAL.test(host)) return false;
	return true;
}

/**
 * Checks whether `targetHost` is permitted by an `allowedDomains` list.
 * Strictly validates DNS hostnames (rejecting URLs, userinfo, paths, queries,
 * fragments, ports, IP literals, and degenerate wildcards) and enforces exact
 * or dot-bounded subdomain matching. Fails closed when `allowedDomains` is empty.
 */
export function isHostAllowedForCredential(
	targetHost: string,
	allowedDomains: readonly string[],
): boolean {
	if (allowedDomains.length === 0) return false;
	if (typeof targetHost !== 'string') return false;
	const normalizedHost = targetHost.trim().toLowerCase();
	if (!isValidDnsHostname(normalizedHost)) return false;

	return allowedDomains.some((rawPattern) => {
		if (typeof rawPattern !== 'string') return false;
		const pattern = rawPattern.trim().toLowerCase();
		if (pattern.length === 0) return false;

		if (pattern.startsWith('*.') || pattern.startsWith('.')) {
			const baseDomain = pattern.startsWith('*.') ? pattern.slice(2) : pattern.slice(1);
			if (!isValidDnsHostname(baseDomain)) return false;
			const suffix = `.${baseDomain}`;
			return normalizedHost.endsWith(suffix) && normalizedHost.length > suffix.length;
		}

		if (!isValidDnsHostname(pattern)) return false;
		return normalizedHost === pattern;
	});
}
