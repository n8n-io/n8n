import { Logger } from '@n8n/backend-common';
import { ServiceAccountClientCredentialRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { Cipher } from 'n8n-core';

import { SYSTEM_TRUSTED_SOURCE_ID } from '@/modules/inbound-auth-core/constants';

import { hashClientSecret, isCredentialUsable } from './client-secret';
import { OAuthClientCredentialRepository } from './database/repositories/oauth-client-credential.repository';

export type InternalClientCredential = { clientId: string; clientSecret: string };

/**
 * Keeps a readable copy of the newest client secret that an admin created for a
 * service account, so that n8n can present it at its own OAuth server, for
 * example for an agent or a credential that acts as the account.
 *
 * Our OAuth server checks a secret against its hash in `oauth_client_credential`,
 * as for any client. The copy is encrypted in `service_account_client_credential`,
 * linked to the trusted source of our own OAuth server. That is the same place as
 * for an external authorization server, so internal and external servers work
 * the same way.
 *
 * The table holds one secret for each account and server, so a new credential
 * replaces the copy. The hash of the copy is the verifier of its credential, so
 * the two rows stay linked without an extra column.
 */
@Service()
export class InternalClientCredentialService {
	constructor(
		private readonly credentialRepository: OAuthClientCredentialRepository,
		private readonly clientCredentialRepository: ServiceAccountClientCredentialRepository,
		private readonly cipher: Cipher,
		private readonly logger: Logger,
	) {}

	/**
	 * Stores the encrypted copy of a new secret. It replaces the copy of an older
	 * secret. Call it after the credential is committed. It never throws: the copy
	 * must never stop an admin from creating a credential. Without the trusted
	 * source of our OAuth server, or on an error, it keeps no copy.
	 */
	async keep(serviceAccountId: string, clientId: string, clientSecret: string): Promise<void> {
		try {
			const kept = await this.clientCredentialRepository.upsertIfSourceExists(
				{
					serviceAccountId,
					trustedSourceId: SYSTEM_TRUSTED_SOURCE_ID,
					clientId,
					type: 'client_secret',
					secret: await this.cipher.encryptV2(clientSecret),
				},
				{},
			);
			if (!kept) {
				this.logger.warn(
					'Kept no copy of the client secret: the trusted source of the n8n OAuth server does not exist',
					{ serviceAccountId, trustedSourceId: SYSTEM_TRUSTED_SOURCE_ID },
				);
			}
		} catch (error) {
			this.logger.warn('Could not keep a copy of the client secret', {
				serviceAccountId,
				error: errorMessage(error),
			});
		}
	}

	/**
	 * Deletes the copy if it is the secret of the credential with this verifier,
	 * for example after an admin revoked that credential. A copy of another
	 * credential stays, and so does a copy that another request stored in the
	 * meantime. A copy that n8n cannot decrypt is deleted. Call it after the
	 * revoke is committed. It never throws: the copy must never stop an admin
	 * from revoking a credential. A copy that stays after an error cannot log
	 * in, because `find` refuses a copy of a revoked credential.
	 */
	async forget(serviceAccountId: string, verifier: string): Promise<void> {
		try {
			const stored = await this.clientCredentialRepository.findForSource(
				serviceAccountId,
				SYSTEM_TRUSTED_SOURCE_ID,
				{},
			);
			if (!stored) return;

			const secret = await this.decrypt(serviceAccountId, stored.secret);
			if (secret !== null && hashClientSecret(secret) !== verifier) return;

			// Only the copy that this call checked: a copy that replaced it stays.
			await this.clientCredentialRepository.deleteIfUnchanged(
				serviceAccountId,
				SYSTEM_TRUSTED_SOURCE_ID,
				stored.secret,
				{},
			);
		} catch (error) {
			this.logger.warn('Could not delete the copy of a revoked client secret', {
				serviceAccountId,
				error: errorMessage(error),
			});
		}
	}

	/**
	 * The credential that n8n can present as the service account, or `null` when
	 * there is none, when its credential can no longer log in, or when n8n
	 * cannot decrypt the copy.
	 */
	async find(serviceAccountId: string): Promise<InternalClientCredential | null> {
		const stored = await this.clientCredentialRepository.findForSource(
			serviceAccountId,
			SYSTEM_TRUSTED_SOURCE_ID,
			{},
		);
		if (!stored) return null;

		const clientSecret = await this.decrypt(serviceAccountId, stored.secret);
		if (clientSecret === null) return null;
		const credential = await this.credentialRepository.findOneByVerifier(
			stored.clientId,
			hashClientSecret(clientSecret),
			{},
		);
		if (!credential || !isCredentialUsable(credential, new Date())) return null;

		return { clientId: stored.clientId, clientSecret };
	}

	/**
	 * The secret in the copy, or `null` when n8n cannot decrypt it. The cipher
	 * returns an empty string for some invalid values instead of an error, and a
	 * real secret is never empty, so both count as a failure.
	 */
	private async decrypt(serviceAccountId: string, encrypted: string): Promise<string | null> {
		try {
			const secret = await this.cipher.decryptV2(encrypted);
			if (secret !== '') return secret;
			this.logger.warn('Cannot decrypt a copy of a client secret', { serviceAccountId });
		} catch (error) {
			this.logger.warn('Cannot decrypt a copy of a client secret', {
				serviceAccountId,
				error: errorMessage(error),
			});
		}
		return null;
	}
}

/** Only the message: an error object of the database can hold the parameters of the query. */
function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
