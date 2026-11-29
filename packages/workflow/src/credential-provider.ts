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

/**
 * Checks whether `targetHost` is permitted by an `allowedDomains` list.
 * Supports exact host matches and leading-dot or `*.` subdomain wildcards.
 * Fails closed when `allowedDomains` is empty.
 */
export function isHostAllowedForCredential(
	targetHost: string,
	allowedDomains: readonly string[],
): boolean {
	if (allowedDomains.length === 0) return false;
	const normalizedHost = targetHost.trim().toLowerCase();
	if (normalizedHost.length === 0) return false;

	return allowedDomains.some((rawPattern) => {
		const pattern = rawPattern.trim().toLowerCase();
		if (pattern.length === 0) return false;
		if (pattern.startsWith('*.')) {
			const suffix = pattern.slice(1); // ".example.com"
			return normalizedHost.endsWith(suffix) && normalizedHost.length > suffix.length;
		}
		if (pattern.startsWith('.')) {
			return normalizedHost.endsWith(pattern) && normalizedHost.length > pattern.length;
		}
		return normalizedHost === pattern;
	});
}
