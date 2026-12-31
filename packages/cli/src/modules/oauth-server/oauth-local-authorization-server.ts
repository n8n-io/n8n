import { JwtService, UrlService } from '@n8n/backend-services';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { Service } from '@n8n/di';
import {
	JwkSchema,
	LocalAuthorizationServer,
	type AuthorizationServerMetadata,
	type Jwk,
} from '@n8n/inbound-auth';

import { isServiceAccountsFeatureEnabled } from '@/services/service-accounts-flag';

import { AccessTokenRepository } from './database/repositories/oauth-access-token.repository';
import { OAuthClientUsageService } from './oauth-client-usage.service';
import { OAuthSigningJwksProvider } from './oauth-signing-jwks.provider';

/**
 * The controller serves this document over HTTP. Discovery reads the same document in process,
 * so the issuer is the same in both places.
 */
@Service()
export class OAuthServerLocalAuthorizationServer extends LocalAuthorizationServer {
	constructor(
		private readonly urlService: UrlService,
		private readonly resourceRegistry: ProtectedResourceRegistry,
		private readonly jwksProvider: OAuthSigningJwksProvider,
		private readonly accessTokens: AccessTokenRepository,
		private readonly jwtService: JwtService,
		private readonly clientUsage: OAuthClientUsageService,
	) {
		super();
	}

	/**
	 * Single RFC 8414 authorization-server metadata document, shared by all
	 * protected resources: one issuer (the instance origin), one set of
	 * endpoints, one signing key.
	 *
	 * Keeps advertising the legacy `/mcp-oauth/*` endpoint paths — clients that
	 * registered via DCR persist these URLs, so changing them would strand
	 * every already-connected client.
	 */
	async getMetadata(): Promise<AuthorizationServerMetadata> {
		const baseUrl = this.urlService.getInstanceBaseUrl();
		const allScopes = await this.resourceRegistry.getAllAdvertisedScopes();
		const metadata: AuthorizationServerMetadata = {
			issuer: baseUrl,
			authorization_endpoint: `${baseUrl}/mcp-oauth/authorize`,
			token_endpoint: `${baseUrl}/mcp-oauth/token`,
			registration_endpoint: `${baseUrl}/mcp-oauth/register`,
			revocation_endpoint: `${baseUrl}/mcp-oauth/revoke`,
			// RFC 8414 §2: public keys that verify the access tokens this server signs.
			jwks_uri: this.urlService.getInstanceJwksUri(),
			response_types_supported: ['code'],
			grant_types_supported: [
				'authorization_code',
				'refresh_token',
				...(isServiceAccountsFeatureEnabled() ? ['client_credentials'] : []),
			],
			token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
			code_challenge_methods_supported: ['S256'],
			// RFC 9207: we include the `iss` parameter on authorization responses
			authorization_response_iss_parameter_supported: true,
		};

		if (allScopes.length > 0) {
			metadata.scopes_supported = allScopes;
		}

		return metadata;
	}

	/** The `sig` keys of the published JWKS: the active key and the retired keys still in grace. */
	async getJwks(): Promise<{ keys: Jwk[] }> {
		return { keys: JwkSchema.array().parse(await this.jwksProvider.getPublicJwks()) };
	}

	/**
	 * A token stops when its row is deleted or its credential is revoked.
	 * The JWT stays verifiable until `exp`.
	 */
	async isAccessTokenActive(token: string): Promise<boolean> {
		return await this.accessTokens.isActive(token, {});
	}

	/** The admission verified the token, so its claims are safe to read here. */
	recordPublicApiUse(token: string): void {
		const claims = this.jwtService.decodeUnverified<Record<string, unknown> | null>(token);
		if (claims?.iss !== this.urlService.getInstanceBaseUrl()) return;

		const { sub: userId, client_id: clientId, jti: tokenId } = claims;
		if (typeof userId !== 'string' || typeof clientId !== 'string' || typeof tokenId !== 'string') {
			return;
		}
		this.clientUsage.recordUse({
			userId,
			clientId,
			isPublicApi: true,
			tokenId,
			accessToken: token,
		});
	}
}
