import type {
	CreateServiceAccountCredentialDto,
	ServiceAccountCredentialCreatedResponse,
	ServiceAccountCredentialResponse,
} from '@n8n/api-types';
import { EventService, loginIdOf } from '@n8n/backend-services';
import type { OperationContext, User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError, UnexpectedError } from '@n8n/errors';
import { validate as isUuid, v7 as uuidv7 } from 'uuid';

import type { OAuthClientCredential } from '@/modules/oauth-server/database/entities/oauth-client-credential.entity';
import { OAuthClientCredentialRepository } from '@/modules/oauth-server/database/repositories/oauth-client-credential.repository';
import { OAuthClientRepository } from '@/modules/oauth-server/database/repositories/oauth-client.repository';
import { generateClientSecret, hashClientSecret } from '@/modules/oauth-server/client-secret';
import { InternalClientCredentialService } from '@/modules/oauth-server/internal-client-credential.service';

import { ServiceAccountManagementService, toCreator } from './service-account-management.service';

/**
 * Enough to rotate without downtime. Revoked and expired credentials do not count.
 * Two requests at the same time can each pass the check, so the real limit is a soft one.
 */
export const MAX_ACTIVE_CREDENTIALS = 5;

/**
 * Manages the credentials with which a standalone service account logs in.
 * n8n shows a secret one time, when it creates it. The OAuth server checks
 * its hash. n8n also keeps an encrypted copy of the newest secret, to present
 * it as the account (see `InternalClientCredentialService`). A revoked
 * credential stays in the list for audit.
 */
@Service()
export class ServiceAccountCredentialsService {
	constructor(
		private readonly serviceAccounts: ServiceAccountManagementService,
		private readonly oauthClientRepository: OAuthClientRepository,
		private readonly credentialRepository: OAuthClientCredentialRepository,
		private readonly eventService: EventService,
		private readonly internalCredentials: InternalClientCredentialService,
	) {}

	/** Every credential of the account, revoked and expired ones too, newest first. */
	async list(serviceAccountId: string): Promise<ServiceAccountCredentialResponse[]> {
		const { clientId } = await this.findAccountAndClient(serviceAccountId);
		const credentials = await this.credentialRepository.findAllForAdminList(clientId, {});
		const now = new Date();
		return credentials.map((credential) => toResponse(credential, now));
	}

	/**
	 * Creates a credential and returns its secret. The response is the only
	 * place where the secret shows. The account can be disabled: the admin can
	 * prepare a credential before enabling it again.
	 */
	async create(
		actor: User,
		serviceAccountId: string,
		{ name, type, expiresAt }: CreateServiceAccountCredentialDto,
		ctx: OperationContext,
	): Promise<ServiceAccountCredentialCreatedResponse> {
		const expiry = expiresAt === undefined ? null : new Date(expiresAt);
		if (expiry && Number.isNaN(expiry.getTime())) {
			throw new BadRequestError('Give a valid expiry date');
		}
		if (expiry && expiry.getTime() <= Date.now()) {
			throw new BadRequestError('Give an expiry date in the future');
		}

		const { account, clientId } = await this.findAccountAndClient(serviceAccountId);

		if (
			(await this.credentialRepository.countActive(clientId, new Date(), ctx)) >=
			MAX_ACTIVE_CREDENTIALS
		) {
			throw new BadRequestError(
				`A service account can have at most ${MAX_ACTIVE_CREDENTIALS} active credentials. Revoke a credential before you create a new one.`,
			);
		}

		const id = uuidv7();
		const clientSecret = generateClientSecret();
		await this.credentialRepository.create(
			{
				id,
				clientId,
				name,
				type,
				verifier: hashClientSecret(clientSecret),
				expiresAt: expiry,
				createdById: actor.id,
			},
			ctx,
		);
		// After the commit: n8n keeps a readable copy of the newest secret, to present it as the
		// account. A failure here must not undo the credential, so `keep` never throws.
		await this.internalCredentials.keep(serviceAccountId, clientId, clientSecret);

		this.eventService.emit('service-account-credential-created', {
			user: actor,
			serviceAccountId,
			serviceAccountName: account.details.name,
			credentialId: id,
			credentialName: name,
			hasExpiry: expiry !== null,
			loginId: loginIdOf(ctx),
		});

		const credential = await this.credentialRepository.findOneOfClient(id, clientId, ctx);
		if (!credential) throw new UnexpectedError('The new credential could not be read');

		return { credential: toResponse(credential, new Date()), clientId, clientSecret };
	}

	/**
	 * Revokes the credential. Revocation is final. The credential stays in the
	 * list with the revocation date and the admin who revoked it. Revoking a
	 * revoked credential changes nothing and sends no event.
	 */
	async revoke(
		actor: User,
		serviceAccountId: string,
		credentialId: string,
		ctx: OperationContext,
	): Promise<ServiceAccountCredentialResponse> {
		const { account, clientId } = await this.findAccountAndClient(serviceAccountId);
		const credential = await this.findCredentialOrFail(credentialId, clientId);

		const revoked =
			credential.revokedAt === null &&
			(await this.credentialRepository.revoke(credentialId, clientId, actor.id, ctx));

		if (revoked) {
			// After the commit: delete the readable copy of this secret. `forget` never throws, so a
			// failure cannot undo the revoke, and a copy that stays cannot log in.
			await this.internalCredentials.forget(serviceAccountId, credential.verifier);
			this.eventService.emit('service-account-credential-revoked', {
				user: actor,
				serviceAccountId,
				serviceAccountName: account.details.name,
				credentialId,
				credentialName: credential.name,
				loginId: loginIdOf(ctx),
			});
		}

		return toResponse(await this.findCredentialOrFail(credentialId, clientId), new Date());
	}

	private async findAccountAndClient(serviceAccountId: string) {
		const account = await this.serviceAccounts.findStandaloneOrFail(serviceAccountId);
		const clientIds = await this.oauthClientRepository.findServiceAccountClientIds(
			[serviceAccountId],
			{},
		);
		const clientId = clientIds.get(serviceAccountId);
		// n8n creates the client with the account, in the same transaction.
		if (!clientId) throw new UnexpectedError('The service account has no OAuth client');
		return { account, clientId };
	}

	/** Throws `NotFoundError` for an unknown ID and for a credential of another account. */
	private async findCredentialOrFail(
		credentialId: string,
		clientId: string,
	): Promise<OAuthClientCredential> {
		// Credential IDs are UUIDs. Postgres rejects another value in the query, so answer it here.
		const credential = isUuid(credentialId)
			? await this.credentialRepository.findOneOfClient(credentialId, clientId, {})
			: null;
		if (!credential) throw new NotFoundError('Credential not found');
		return credential;
	}
}

function toResponse(
	credential: OAuthClientCredential,
	now: Date,
): ServiceAccountCredentialResponse {
	const { createdBy, revokedBy, expiresAt, revokedAt, lastUsedAt } = credential;
	return {
		id: credential.id,
		name: credential.name,
		type: credential.type,
		status: revokedAt ? 'revoked' : expiresAt && expiresAt <= now ? 'expired' : 'active',
		createdAt: credential.createdAt.toISOString(),
		createdBy: createdBy ? toCreator(createdBy) : null,
		lastUsedAt: lastUsedAt?.toISOString() ?? null,
		expiresAt: expiresAt?.toISOString() ?? null,
		revokedAt: revokedAt?.toISOString() ?? null,
		revokedBy: revokedBy ? toCreator(revokedBy) : null,
	};
}
