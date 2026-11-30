import { Service } from '@n8n/di';
import type {
	CredentialResolutionRequest,
	ExecutionSecurityContext,
	ICredentialProvider,
	ResolvedCredentialLease,
} from 'n8n-workflow';

import { CredentialResolutionError } from '../unified-credential-resolver.service';

export type ExternalBrokerId = NonNullable<CredentialResolutionRequest['brokerId']>;

export interface ExternalBrokerAdapter {
	readonly brokerId: ExternalBrokerId;
	issueMaterial(
		securityCtx: ExecutionSecurityContext,
		request: CredentialResolutionRequest,
	): Promise<{
		data: Record<string, unknown>;
		allowedDomains?: readonly string[];
		expiresAt?: number;
	}>;
}

function scrubSecretValue(value: unknown, seen = new WeakSet<object>()): void {
	if (typeof value !== 'object' || value === null) return;
	if (seen.has(value)) return;
	seen.add(value);

	if (ArrayBuffer.isView(value)) {
		try {
			new Uint8Array(value.buffer, value.byteOffset, value.byteLength).fill(0);
		} catch {
			// Ignore non-writable or frozen buffer views during best-effort scrubbing.
		}
		return;
	}

	if (Array.isArray(value)) {
		for (const item of value) {
			scrubSecretValue(item, seen);
		}
		if (!Object.isFrozen(value) && !Object.isSealed(value)) {
			value.length = 0;
		}
		return;
	}

	const record = value as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		scrubSecretValue(record[key], seen);
		if (!Object.isFrozen(record)) {
			Reflect.deleteProperty(record, key);
		}
	}
}

/**
 * Hosts external credential brokers (SAP zero-knowledge Agent Gateway,
 * Microsoft Entra Agent ID federated/OBO, and Lighthouse MCP Gateway) behind
 * one principal-keyed {@link ICredentialProvider} seam.
 */
@Service()
export class ExternalBrokerCredentialProvider implements ICredentialProvider {
	readonly sourceKind = 'external-broker' as const;
	private readonly adapters = new Map<ExternalBrokerId, ExternalBrokerAdapter>();

	registerAdapter(adapter: ExternalBrokerAdapter): void {
		this.adapters.set(adapter.brokerId, adapter);
	}

	supports(request: CredentialResolutionRequest): boolean {
		return request.sourceKind === 'external-broker' && request.brokerId !== undefined;
	}

	async resolve(
		securityCtx: ExecutionSecurityContext,
		request: CredentialResolutionRequest,
	): Promise<ResolvedCredentialLease> {
		if (!request.brokerId) {
			throw new CredentialResolutionError('external-broker request requires brokerId');
		}
		const adapter = this.adapters.get(request.brokerId);
		if (!adapter) {
			throw new CredentialResolutionError(
				`No external broker adapter registered for brokerId=${request.brokerId}`,
			);
		}

		const material = await adapter.issueMaterial(securityCtx, request);
		const mutableData: Record<string, unknown> = { ...material.data };

		return {
			data: mutableData,
			sourceKind: 'external-broker',
			credentialId: request.credentialId,
			allowedDomains: material.allowedDomains,
			expiresAt: material.expiresAt,
			release() {
				scrubSecretValue(mutableData);
			},
		};
	}
}
