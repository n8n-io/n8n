import { Service } from '@n8n/di';
import type {
	CredentialResolutionRequest,
	CredentialSourceKind,
	ExecutionSecurityContext,
	ICredentialProvider,
	ResolvedCredentialLease,
} from 'n8n-workflow';
import { isExecutionSecurityContext, isHostAllowedForCredential } from 'n8n-workflow';

export class CredentialResolutionError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'CredentialResolutionError';
	}
}

/**
 * Single principal-keyed credential resolution seam across Engine v1, Engine v2,
 * Agents (3-source per-tool), unified runtime rules, and external brokers.
 *
 * Enforces fail-closed invariants:
 * - Every resolution requires a valid sealed {@link ExecutionSecurityContext}.
 * - `caller-obo` resolution requires `securityCtx.onBehalfOf`.
 * - `runtime-rule` resolution enforces mandatory `allowedDomains` against `targetHost`
 *   (which MUST be supplied by the trusted HTTP/transport boundary, never raw user/node params).
 * - {@link withCredentialLease} guarantees `lease.release()` runs in a `finally` block.
 */
@Service()
export class UnifiedCredentialResolverService {
	private readonly providers = new Map<CredentialSourceKind, ICredentialProvider>();

	registerProvider(provider: ICredentialProvider): void {
		this.providers.set(provider.sourceKind, provider);
	}

	async resolve(
		securityCtx: ExecutionSecurityContext,
		request: CredentialResolutionRequest,
	): Promise<ResolvedCredentialLease> {
		if (!isExecutionSecurityContext(securityCtx)) {
			throw new CredentialResolutionError('Missing or invalid ExecutionSecurityContext');
		}

		if (request.sourceKind === 'caller-obo' && !securityCtx.onBehalfOf) {
			throw new CredentialResolutionError(
				'caller-obo credential resolution requires onBehalfOf in ExecutionSecurityContext',
			);
		}

		const provider = this.providers.get(request.sourceKind);
		if (!provider || !provider.supports(request)) {
			throw new CredentialResolutionError(
				`No credential provider registered for sourceKind=${request.sourceKind}`,
			);
		}

		const lease = await provider.resolve(securityCtx, request);

		if (
			lease.expiresAt !== undefined &&
			(!Number.isFinite(lease.expiresAt) || lease.expiresAt <= Date.now())
		) {
			lease.release();
			throw new CredentialResolutionError(
				`Resolved credential lease for sourceKind=${request.sourceKind} is expired`,
			);
		}

		if (request.sourceKind === 'runtime-rule') {
			if (!lease.allowedDomains || lease.allowedDomains.length === 0) {
				lease.release();
				throw new CredentialResolutionError(
					'runtime-rule credentials require non-empty allowedDomains',
				);
			}
			if (typeof request.targetHost !== 'string' || request.targetHost.trim().length === 0) {
				lease.release();
				throw new CredentialResolutionError('runtime-rule credentials require a targetHost');
			}
			if (!isHostAllowedForCredential(request.targetHost, lease.allowedDomains)) {
				lease.release();
				throw new CredentialResolutionError(
					`Target host "${request.targetHost}" is outside allowedDomains for runtime-rule credential`,
				);
			}
		} else if (lease.allowedDomains && lease.allowedDomains.length > 0) {
			if (
				typeof request.targetHost !== 'string' ||
				request.targetHost.trim().length === 0 ||
				!isHostAllowedForCredential(request.targetHost, lease.allowedDomains)
			) {
				lease.release();
				throw new CredentialResolutionError(
					`Target host "${request.targetHost ?? ''}" is outside allowedDomains for ${request.sourceKind} credential`,
				);
			}
		}

		return lease;
	}

	/**
	 * Resolves a credential lease, runs `fn`, and always invokes `lease.release()`
	 * in a `finally` block so transient secrets are scrubbed even on throw.
	 */
	async withCredentialLease<T>(
		securityCtx: ExecutionSecurityContext,
		request: CredentialResolutionRequest,
		fn: (lease: ResolvedCredentialLease) => Promise<T>,
	): Promise<T> {
		const lease = await this.resolve(securityCtx, request);
		try {
			return await fn(lease);
		} finally {
			lease.release();
		}
	}
}
