import {
	InvalidClientError,
	InvalidGrantError,
	InvalidScopeError,
	InvalidTargetError,
	type OAuthError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { timingSafeEqual } from 'node:crypto';

import type { ServiceAccountLoginFailureReason } from '@/events/maps/relay.event-map';
import { EventService } from '@n8n/backend-services';
import { advertisedScopesOf, ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { SYSTEM_TRUSTED_SOURCE_ID } from '@n8n/inbound-auth';

import { credentialRefusal, hashClientSecret } from './client-secret';
import type { OAuthClientCredential } from './database/entities/oauth-client-credential.entity';
import { AccessTokenRepository } from './database/repositories/oauth-access-token.repository';
import { OAuthClientCredentialRepository } from './database/repositories/oauth-client-credential.repository';
import { OAuthClientRepository } from './database/repositories/oauth-client.repository';
import { OAuthGrantRepository } from './database/repositories/oauth-grant.repository';
import { OAuthGrantService } from './oauth-grant.service';
import { OAuthTokenService } from './oauth-token.service';

export interface LoginRequest {
	clientId?: string;
	clientSecret?: string;
	resource?: string;
	scope?: string;
	clientIp: string;
}

/**
 * The client-credentials grant (RFC 6749 section 4.4) for the client of a
 * service account. Each call is one login: it issues one access token for one
 * resource, and no refresh token.
 */
@Service()
export class OAuthClientCredentialsService {
	constructor(
		private readonly clients: OAuthClientRepository,
		private readonly credentials: OAuthClientCredentialRepository,
		private readonly resourceRegistry: ProtectedResourceRegistry,
		private readonly tokens: OAuthTokenService,
		private readonly grants: OAuthGrantService,
		private readonly grantRepository: OAuthGrantRepository,
		private readonly accessTokens: AccessTokenRepository,
		private readonly eventService: EventService,
	) {}

	/** The token endpoint counts the logins of such a client apart from the other requests. */
	async isServiceAccountClient(clientId: string): Promise<boolean> {
		const client = await this.clients.findById(clientId, {});
		return Boolean(client?.serviceAccountId);
	}

	/** One error for each reason, so that the response does not tell the reasons apart. */
	private refused() {
		return new InvalidClientError('Client authentication failed');
	}

	async login({
		clientId,
		clientSecret,
		resource,
		scope,
		clientIp,
	}: LoginRequest): Promise<OAuthTokens> {
		const client = clientId ? await this.clients.findById(clientId, {}) : null;
		if (!client?.serviceAccountId) throw this.refused();

		const serviceAccountId = client.serviceAccountId;

		// Only the audit event holds the reason. The response is the same for each refusal.
		const failed = (
			reason: ServiceAccountLoginFailureReason,
			error: OAuthError = this.refused(),
		) => {
			this.eventService.emit('service-account-login-failed', {
				serviceAccountId,
				clientId: client.id,
				reason,
				clientIp,
			});
			return error;
		};

		if (!client.grantTypes.includes('client_credentials')) throw failed('grant-not-allowed');

		const presented = Buffer.from(hashClientSecret(clientSecret ?? ''), 'hex');

		// Compare with each credential, so that the time does not depend on the one that matches.
		let match: OAuthClientCredential | undefined;
		for (const credential of await this.credentials.findByClientId(client.id, {})) {
			const verifier = Buffer.from(credential.verifier, 'hex');
			if (verifier.length === presented.length && timingSafeEqual(verifier, presented)) {
				match = credential;
			}
		}

		if (!match) throw failed('wrong-secret');
		const refusal = credentialRefusal(match, new Date());
		if (refusal) throw failed(refusal);

		// Before the resource and the scopes, so that a disabled account gets no other answer.
		// The transaction below does the check again with a lock.
		if (!(await this.grantRepository.isActiveUser(serviceAccountId, {})))
			throw failed('account-disabled');

		const target = resource ? await this.resourceRegistry.getByResourceUrl(resource) : undefined;
		if (!target)
			throw failed(
				'invalid-target',
				new InvalidTargetError('The resource parameter must name a resource of this instance'),
			);

		const resourceScopes = await advertisedScopesOf(target);
		const requestedScopes = [...new Set((scope ?? '').split(' ').filter(Boolean))];
		const scopes = requestedScopes.length > 0 ? requestedScopes : resourceScopes;

		if (scopes.some((s) => !resourceScopes.includes(s)))
			throw failed(
				'invalid-scope',
				new InvalidScopeError('One or more requested scopes are not allowed for this resource'),
			);

		const audience = target.getResourceUrl();
		const { token: accessToken, jti: loginId } = this.tokens.mintAccessToken(
			serviceAccountId,
			client.id,
			audience,
			scopes,
			'client-credentials',
		);

		const credentialId = match.id;
		let used: boolean;
		try {
			used = await this.grants.runForActiveUser(serviceAccountId, async (ctx) => {
				if (!(await this.credentials.markUsed(credentialId, new Date(), ctx))) return false;
				await this.accessTokens.insertToken(
					{
						token: accessToken,
						clientId: client.id,
						userId: serviceAccountId,
						resource: audience,
						credentialId,
						expiresAt:
							Date.now() + Time.seconds.toMilliseconds * this.tokens.getAccessTokenExpirySeconds(),
					},
					ctx,
				);
				return true;
			});
		} catch (error) {
			// A disabled account must look like any other refusal.
			if (error instanceof InvalidGrantError) throw failed('account-disabled');
			throw error;
		}
		// The credential was revoked, or it expired, after the first check.
		if (!used) {
			// `match` holds the state before the update, so an expiry shows here, and a revoke does not.
			throw failed(credentialRefusal(match, new Date()) ?? 'credential-revoked');
		}

		// After the transaction, so that the event names only a login that the database holds.
		this.eventService.emit('service-account-login-succeeded', {
			serviceAccountId,
			clientId: client.id,
			credentialId,
			loginId,
			loginSourceId: SYSTEM_TRUSTED_SOURCE_ID,
			resource: audience,
			surface: target.surface,
			scopes,
			clientIp,
		});

		return {
			access_token: accessToken,
			token_type: 'Bearer',
			expires_in: this.tokens.getAccessTokenExpirySeconds(),
			scope: scopes.join(' '),
		};
	}
}
