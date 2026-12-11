import {
	InvalidClientError,
	InvalidGrantError,
	InvalidScopeError,
	InvalidTargetError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { Service } from '@n8n/di';
import { createHash, timingSafeEqual } from 'node:crypto';

import { advertisedScopesOf, ProtectedResourceRegistry } from '@n8n/backend-services/auth';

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
	) {}

	/** One error for each reason, so that the response does not tell the reasons apart. */
	private refused() {
		return new InvalidClientError('Client authentication failed');
	}

	async login({ clientId, clientSecret, resource, scope }: LoginRequest): Promise<OAuthTokens> {
		const client = clientId ? await this.clients.findById(clientId, {}) : null;
		if (!client?.serviceAccountId || !client.grantTypes.includes('client_credentials'))
			throw this.refused();

		const serviceAccountId = client.serviceAccountId;
		const presented = createHash('sha256')
			.update(clientSecret ?? '')
			.digest();

		// Compare with each credential, so that the time does not depend on the one that matches.
		let match: OAuthClientCredential | undefined;
		for (const credential of await this.credentials.findByClientId(client.id, {})) {
			const verifier = Buffer.from(credential.verifier, 'hex');
			if (verifier.length === presented.length && timingSafeEqual(verifier, presented)) {
				match = credential;
			}
		}

		if (!match) throw this.refused();
		if (match.revokedAt) throw this.refused();
		if (match.expiresAt && match.expiresAt <= new Date()) throw this.refused();

		// Before the resource and the scopes, so that a disabled account gets no other answer.
		// The transaction below does the check again with a lock.
		if (!(await this.grantRepository.isActiveUser(serviceAccountId, {}))) throw this.refused();

		const target = resource ? await this.resourceRegistry.getByResourceUrl(resource) : undefined;
		if (!target)
			throw new InvalidTargetError('The resource parameter must name a resource of this instance');

		const resourceScopes = await advertisedScopesOf(target);
		const requestedScopes = [...new Set((scope ?? '').split(' ').filter(Boolean))];
		const scopes = requestedScopes.length > 0 ? requestedScopes : resourceScopes;

		if (scopes.some((s) => !resourceScopes.includes(s)))
			throw new InvalidScopeError('One or more requested scopes are not allowed for this resource');

		const audience = target.getResourceUrl();
		const accessToken = this.tokens.mintAccessToken(serviceAccountId, client.id, audience, scopes);

		const credentialId = match.id;
		try {
			await this.grants.runForActiveUser(serviceAccountId, async (ctx) => {
				if (!(await this.credentials.markUsed(credentialId, new Date(), ctx))) throw this.refused();
				await this.accessTokens.insertToken(
					{
						token: accessToken,
						clientId: client.id,
						userId: serviceAccountId,
						resource: audience,
						credentialId,
					},
					ctx,
				);
			});
		} catch (error) {
			// A disabled account must look like any other refusal.
			if (error instanceof InvalidGrantError) throw this.refused();
			throw error;
		}

		return {
			access_token: accessToken,
			token_type: 'Bearer',
			expires_in: this.tokens.getAccessTokenExpirySeconds(),
			scope: scopes.join(' '),
		};
	}
}
