import type { ExportCredentialsPublicDto } from '@n8n/api-types';
import { CredentialsFinderService, EventService } from '@n8n/backend-services';
import type { CredentialsEntity, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { CredentialsService } from '@/credentials/credentials.service';
import type { PublicApiCaller } from '@/public-api/public-api-client';

type RecipientPublicKey = ExportCredentialsPublicDto['recipientPublicKey'];

export interface ExportedCredential {
	id: string;
	name: string;
	type: string;
	jwe: string;
}

const KEY_MANAGEMENT_ALGORITHM = 'ECDH-ES+A256KW';
const CONTENT_ENCRYPTION_ALGORITHM = 'A256GCM';

/**
 * Exports the decrypted data of credentials, encrypted to a public key of the caller,
 * so that only the holder of the private key can read it.
 */
@Service()
export class CredentialsExportService {
	constructor(
		private readonly credentialsService: CredentialsService,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly eventService: EventService,
	) {}

	async export(
		user: User,
		ids: string[],
		recipientPublicKey: RecipientPublicKey,
		context: { publicApi: PublicApiCaller; loginId?: string },
	): Promise<ExportedCredential[]> {
		const { CompactEncrypt, importJWK } = await import('jose');

		let key: Awaited<ReturnType<typeof importJWK>>;
		try {
			key = await importJWK(recipientPublicKey, KEY_MANAGEMENT_ALGORITHM);
		} catch {
			throw new BadRequestError('recipientPublicKey is not a valid EC P-256 public key');
		}

		const credentials = await this.findAccessibleCredentials(user, [...new Set(ids)]);

		const exported: ExportedCredential[] = [];
		for (const credential of credentials) {
			const data = await this.credentialsService.decryptOrFail(credential);
			const jwe = await new CompactEncrypt(new TextEncoder().encode(JSON.stringify(data)))
				.setProtectedHeader({ alg: KEY_MANAGEMENT_ALGORITHM, enc: CONTENT_ENCRYPTION_ALGORITHM })
				.encrypt(key);
			exported.push({ id: credential.id, name: credential.name, type: credential.type, jwe });
		}

		for (const credential of credentials) {
			this.eventService.emit('credentials-exported', {
				user,
				credentialType: credential.type,
				credentialId: credential.id,
				credentialName: credential.name,
				publicApi: context.publicApi,
				loginId: context.loginId,
			});
		}

		return exported;
	}

	/**
	 * Finds every credential, or fails the whole export. The user needs the scope that shows
	 * credential data in the editor.
	 */
	private async findAccessibleCredentials(user: User, ids: string[]): Promise<CredentialsEntity[]> {
		const credentials: CredentialsEntity[] = [];
		for (const id of ids) {
			const credential = await this.credentialsFinderService.findCredentialForUser(id, user, [
				'credential:update',
			]);
			if (!credential) throw new NotFoundError(`Credential "${id}" not found`);
			if (credential.isManaged) {
				throw new BadRequestError(`Credential "${id}" is managed by n8n and cannot be exported`);
			}
			credentials.push(credential);
		}
		return credentials;
	}
}
