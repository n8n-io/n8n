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
				for (const key of Object.keys(mutableData)) {
					delete mutableData[key];
				}
			},
		};
	}
}
