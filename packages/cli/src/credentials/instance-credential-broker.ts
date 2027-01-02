import { Logger } from '@n8n/backend-common';
import {
	CredentialsEntity,
	InstanceCredentialAssignmentRepository,
	type OperationContext,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

import { UnprocessableRequestError } from '@n8n/errors';

import type { PolicyActor } from '@/policy/policy-enforcement-backend';

import { CredentialsService } from './credentials.service';
import {
	InstanceCredentialUseRegistry,
	type InstanceCredentialUse,
} from './instance-credential-use.registry';

export type { InstanceCredentialUse } from './instance-credential-use.registry';

type InstanceCredentialSummary = Pick<CredentialsEntity, 'id' | 'name' | 'type'>;

export interface ResolvedInstanceCredential extends InstanceCredentialSummary {
	data: ICredentialDataDecryptedObject;
}

const INSTANCE_USE_ACTOR: PolicyActor = { kind: 'system', reason: 'instance-credential' };

function toResolved(
	credential: CredentialsEntity,
	data: ICredentialDataDecryptedObject,
): ResolvedInstanceCredential {
	return { id: credential.id, name: credential.name, type: credential.type, data };
}

@Service()
export class InstanceCredentialBroker {
	constructor(
		private readonly logger: Logger,
		private readonly useRegistry: InstanceCredentialUseRegistry,
		private readonly assignmentRepository: InstanceCredentialAssignmentRepository,
		private readonly credentialsService: CredentialsService,
	) {}

	registerUse(credentialUse: InstanceCredentialUse): void {
		this.useRegistry.register(credentialUse);
	}

	async listForUse(credentialUse: InstanceCredentialUse): Promise<InstanceCredentialSummary[]> {
		const registeredUse = this.useRegistry.get(credentialUse.id);
		return await this.assignmentRepository.findAvailableCredentials(registeredUse.credentialTypes);
	}

	async assignForUse(
		credentialUse: InstanceCredentialUse,
		credentialId: string,
		ctx?: OperationContext,
	): Promise<InstanceCredentialSummary> {
		const registeredUse = this.useRegistry.get(credentialUse.id);
		const credentialUseId = registeredUse.id;
		const credential = await this.assignmentRepository.assignCredential(
			credentialUseId,
			credentialId,
			registeredUse.credentialTypes,
			ctx,
		);
		if (!credential) throw this.invalidCredentialError(credentialUseId, credentialId);
		this.logger.debug('Assigned instance credential', { credentialUseId, credentialId });
		return { id: credential.id, name: credential.name, type: credential.type };
	}

	async clearForUse(credentialUse: InstanceCredentialUse, ctx?: OperationContext): Promise<void> {
		this.useRegistry.get(credentialUse.id);
		await this.assignmentRepository.clearCredential(credentialUse.id, ctx);
	}

	async getAssignedCredentialId(
		credentialUse: InstanceCredentialUse,
		ctx?: OperationContext,
	): Promise<string | null> {
		this.useRegistry.get(credentialUse.id);
		return await this.assignmentRepository.findAssignedCredentialId(credentialUse.id, ctx);
	}

	/** Reads the assigned credential to send its secret to the provider, as the system. */
	async resolveForUse(
		credentialUse: InstanceCredentialUse,
		ctx?: OperationContext,
	): Promise<ResolvedInstanceCredential | null> {
		const credential = await this.findAssigned(credentialUse, ctx);
		if (!credential) return null;

		const resolved = await this.resolveWithPolicy(credential, INSTANCE_USE_ACTOR);
		this.logger.debug('Resolved instance credential', {
			credentialUseId: credentialUse.id,
			credentialId: credential.id,
		});
		return resolved;
	}

	/** Reads the assigned credential to show, compare or rewrite it, with no credential policy. */
	async readAssigned(
		credentialUse: InstanceCredentialUse,
		ctx?: OperationContext,
	): Promise<ResolvedInstanceCredential | null> {
		const credential = await this.findAssigned(credentialUse, ctx);
		if (!credential) return null;
		return toResolved(credential, await this.credentialsService.decrypt(credential, true));
	}

	/**
	 * Reads a credential that the use accepts, whether or not it is the assigned one. The caller
	 * sends its secret to the provider, so the credential policy of `user` applies.
	 */
	async resolveAvailableForUse(
		credentialUse: InstanceCredentialUse,
		credentialId: string,
		user: User,
		ctx?: OperationContext,
	): Promise<ResolvedInstanceCredential> {
		const credential = await this.findAvailable(credentialUse, credentialId, ctx);
		return await this.resolveWithPolicy(credential, { kind: 'user', user });
	}

	/** Reads a credential that the use accepts to show, compare or rewrite it, with no credential policy. */
	async readAvailable(
		credentialUse: InstanceCredentialUse,
		credentialId: string,
		ctx?: OperationContext,
	): Promise<ResolvedInstanceCredential> {
		const credential = await this.findAvailable(credentialUse, credentialId, ctx);
		return toResolved(credential, await this.credentialsService.decrypt(credential, true));
	}

	/**
	 * Applies the credential policy of `user` to a secret that `readAssigned` or `readAvailable`
	 * gave, before the caller sends it to the provider.
	 */
	async enforceUse(credential: Pick<CredentialsEntity, 'id' | 'type'>, user: User): Promise<void> {
		await this.credentialsService.enforceCredentialUse(credential, { kind: 'user', user }, null);
	}

	private async resolveWithPolicy(
		credential: CredentialsEntity,
		actor: PolicyActor,
	): Promise<ResolvedInstanceCredential> {
		// An instance credential has no owning project
		const data = await this.credentialsService.decryptForUse(credential, actor, null);
		return toResolved(credential, data);
	}

	private async findAssigned(
		credentialUse: InstanceCredentialUse,
		ctx?: OperationContext,
	): Promise<CredentialsEntity | null> {
		const registeredUse = this.useRegistry.get(credentialUse.id);
		const assignment = await this.assignmentRepository.findAssignedCredential(
			registeredUse.id,
			registeredUse.credentialTypes,
			ctx,
		);
		if (!assignment) return null;
		const { credentialId, credential } = assignment;
		if (!credential) throw this.invalidCredentialError(registeredUse.id, credentialId);
		return credential;
	}

	private async findAvailable(
		credentialUse: InstanceCredentialUse,
		credentialId: string,
		ctx?: OperationContext,
	): Promise<CredentialsEntity> {
		const registeredUse = this.useRegistry.get(credentialUse.id);
		const credential = await this.assignmentRepository.findAvailableCredential(
			credentialId,
			registeredUse.credentialTypes,
			ctx,
		);
		if (!credential) throw this.invalidCredentialError(registeredUse.id, credentialId);
		return credential;
	}

	private invalidCredentialError(credentialUseId: string, credentialId: string) {
		return new UnprocessableRequestError(
			`Credential "${credentialId}" is not valid for instance credential use "${credentialUseId}"`,
		);
	}
}
