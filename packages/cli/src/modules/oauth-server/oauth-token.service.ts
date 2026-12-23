import {
	InvalidGrantError,
	InvalidTargetError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { User, UserRepository, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { JsonWebTokenError } from 'jsonwebtoken';
import type { OAuthResourceGrant } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import { randomBytes, randomUUID } from 'node:crypto';

import { authorizeAgainstGrant } from '@/modules/inbound-auth-core/grant-authorization';
import { JwtService, UrlService } from '@n8n/backend-services';
import {
	type OAuthTokenVerifier,
	type UserWithContext,
	type ProtectedResource,
	ProtectedResourceRegistry,
} from '@n8n/backend-services/auth';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { AccessTokenRepository } from './database/repositories/oauth-access-token.repository';
import type { RefreshToken } from './database/entities/oauth-refresh-token.entity';
import { RefreshTokenRepository } from './database/repositories/oauth-refresh-token.repository';
import { OAuthServerConfig } from './oauth-server.config';
import { OAUTH_ACCESS_TOKEN_TTL_SECONDS } from './oauth-signing-key.constants';
import { OAuthSigningKeyService } from './oauth-signing-key.service';
import { AccessTokenNotFoundError, JWTVerificationError } from './oauth.errors';
import { isSameProtectedResource } from './resource-identity';
import { OAuthGrantService } from './oauth-grant.service';

/**
 * Manages the OAuth 2.1 token lifecycle for the shared OAuth server.
 * Generates, validates, rotates, and revokes access and refresh tokens.
 *
 * Registered as the `OAuthTokenVerifierProxy` provider on module init, so
 * protected-resource modules can verify tokens through the core proxy
 * without importing this module.
 */
@Service()
export class OAuthTokenService implements OAuthTokenVerifier {
	private readonly ACCESS_TOKEN_EXPIRY_SECONDS = OAUTH_ACCESS_TOKEN_TTL_SECONDS;
	private readonly REFRESH_TOKEN_EXPIRY_MS = 30 * Time.days.toMilliseconds;

	constructor(
		private readonly logger: Logger,
		private readonly jwtService: JwtService,
		private readonly userRepository: UserRepository,
		private readonly accessTokenRepository: AccessTokenRepository,
		private readonly refreshTokenRepository: RefreshTokenRepository,
		private readonly resourceRegistry: ProtectedResourceRegistry,
		private readonly workflowFinderService: WorkflowFinderService,
		private readonly urlService: UrlService,
		private readonly signingKeyService: OAuthSigningKeyService,
		private readonly grantService: OAuthGrantService,
		private readonly config: OAuthServerConfig,
	) {}

	getAccessTokenExpirySeconds(): number {
		return this.ACCESS_TOKEN_EXPIRY_SECONDS;
	}

	/**
	 * Mints an access/refresh pair. Returns the `audience` it resolved, so the
	 * caller can persist the grant's resource alongside the refresh token — the
	 * resolved value, not the (optional) request one, is what the token is bound to.
	 */
	generateTokenPair(
		userId: string,
		clientId: string,
		resource: string | undefined,
		scopes: string[],
	): { accessToken: string; refreshToken: string; audience: string } {
		// Pre-RFC-8707 clients omit the resource indicator; fall back to the
		// registry's default resource (the instance MCP server).
		const audience = resource ?? this.resourceRegistry.getDefaultResource()?.getResourceUrl();
		if (!audience) {
			throw new UnexpectedError(
				'Cannot mint an OAuth access token: no resource requested and no default protected resource is registered',
			);
		}

		const { token: accessToken } = this.mintAccessToken(userId, clientId, audience, scopes);

		const refreshToken = randomBytes(32).toString('hex');

		return { accessToken, refreshToken, audience };
	}

	async saveTokenPair(
		accessToken: string,
		refreshToken: string,
		clientId: string,
		userId: string,
		scopes: string[],
		resource: string,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.grantService.runForActiveUser(
			userId,
			async (ctx) => {
				await this.accessTokenRepository.insertToken(
					{ token: accessToken, clientId, userId, resource },
					ctx,
				);
				await this.refreshTokenRepository.insertToken(
					{
						token: refreshToken,
						clientId,
						userId,
						expiresAt: Date.now() + this.REFRESH_TOKEN_EXPIRY_MS,
						scope: scopes,
						resource,
						familyId: randomUUID(),
					},
					ctx,
				);
			},
			ctx,
		);
	}

	/**
	 * Signs an access token. Each grant uses this method, so the claims are the same for all.
	 * Returns the `jti` claim with the token, so that a caller can name the token without it.
	 */
	mintAccessToken(
		userId: string,
		clientId: string,
		audience: string,
		scopes: string[],
	): { token: string; jti: string } {
		const jti = randomUUID();
		const token = this.signingKeyService.signAccessToken(
			{
				iss: this.urlService.getInstanceBaseUrl(),
				sub: userId,
				client_id: clientId,
				jti,
				iat: Math.floor(Date.now() / 1000),
				exp: Math.floor(Date.now() / 1000) + this.ACCESS_TOKEN_EXPIRY_SECONDS,
				// RFC 9068 space-delimited scope claim. Always present on new tokens
				// (empty string for scope-less grants), so an absent claim
				// unambiguously identifies a token minted before scoping shipped.
				scope: scopes.join(' '),
			},
			audience,
		);
		return { token, jti };
	}

	/**
	 * Exchanges a refresh token for a new pair with the scopes and the resource of
	 * the grant. `resource`, when the client sends one, must name the resource
	 * the grant was approved for (RFC 8707 §2.2). A refresh token that was already
	 * exchanged gets the rule of `handleConsumedToken`.
	 */
	async validateAndRotateRefreshToken(
		refreshToken: string,
		clientId: string,
		resource?: string,
		onResourceResolved?: (grantedResource: string) => void,
	): Promise<OAuthTokens> {
		const refreshTokenRecord = await this.refreshTokenRepository.findByToken(
			refreshToken,
			clientId,
			{},
		);

		// InvalidGrantError so the SDK token handler responds 400 invalid_grant (RFC 6749 §5.2)
		// instead of 500 server_error, letting clients fall back to re-authorization.
		if (!refreshTokenRecord) {
			throw new InvalidGrantError('Invalid refresh token');
		}

		// Reported for every outcome, so a refused replay is recorded against its resource too.
		onResourceResolved?.(refreshTokenRecord.resource);

		if (refreshTokenRecord.consumedAt !== null) {
			return await this.handleConsumedToken(
				refreshTokenRecord,
				refreshTokenRecord.consumedAt,
				resource,
			);
		}

		// Checked before the row is consumed, so a refused request leaves the refresh
		// token usable.
		await this.assertResourceWithinGrant(refreshTokenRecord, resource);

		const tokens = await this.grantService.runForActiveUser<OAuthTokens | null>(
			refreshTokenRecord.userId,
			async (ctx) => await this.rotate(refreshTokenRecord, ctx),
		);
		if (tokens) return tokens;

		// Expired, or another request consumed or deleted it after it was read. Read it
		// again so a token consumed in between gets the same rule as one consumed before.
		const current = await this.refreshTokenRepository.findByToken(refreshToken, clientId, {});
		if (current && current.consumedAt !== null) {
			return await this.handleConsumedToken(current, current.consumedAt, resource, {
				concurrent: true,
			});
		}
		throw new InvalidGrantError('Invalid refresh token');
	}

	/**
	 * Consumes the refresh token and stores its successor in the same family.
	 * Returns `null` and writes nothing when the token is expired or already consumed.
	 */
	private async rotate(
		{ token, clientId, userId, scope: scopes, resource, familyId }: RefreshToken,
		ctx: OperationContext,
	): Promise<OAuthTokens | null> {
		const now = Date.now();
		const numAffected = await this.refreshTokenRepository.consumeValidByToken(
			token,
			clientId,
			now,
			ctx,
		);
		if (numAffected < 1) return null;

		// Minted from the stored resource, not the requested spelling, so the binding
		// cannot drift across rotations.
		const { accessToken, refreshToken, tokenId } = this.generateTokenPair(
			userId,
			clientId,
			resource,
			scopes,
		);

		await this.accessTokenRepository.insertToken(
			{
				token: accessToken,
				clientId,
				userId,
				resource,
				expiresAt: Date.now() + Time.seconds.toMilliseconds * this.ACCESS_TOKEN_EXPIRY_SECONDS,
			},
			ctx,
		);

		await this.refreshTokenRepository.insertToken(
			{
				token: refreshToken,
				clientId,
				userId,
				expiresAt: now + this.REFRESH_TOKEN_EXPIRY_MS,
				scope: scopes,
				resource,
				familyId,
			},
			ctx,
		);

		await this.refreshTokenRepository.deleteExpiredForGrant(clientId, userId, now, ctx);

		this.logger.debug('Refresh token rotated and new access token issued', { clientId, userId });

		return this.toTokenResponse(accessToken, refreshToken, scopes, tokenId);
	}

	private toTokenResponse(
		accessToken: string,
		refreshToken: string,
		scopes: string[],
		tokenId: string,
	): OAuthTokens {
		const flow = oauthFlowContext.getStore();
		if (flow) flow.refreshedTokenId = tokenId;

		return {
			access_token: accessToken,
			token_type: 'Bearer',
			expires_in: this.ACCESS_TOKEN_EXPIRY_SECONDS,
			refresh_token: refreshToken,
			scope: scopes.join(' '),
		};
	}

	/**
	 * The resource approved at authorization bounds every later token request on
	 * the grant (RFC 8707 §2.2), so a request naming another one is refused and a
	 * request naming none reuses the grant's own — never the default resource.
	 */
	private async assertResourceWithinGrant(record: RefreshToken, resource?: string): Promise<void> {
		if (
			resource &&
			!(await isSameProtectedResource(this.resourceRegistry, resource, record.resource))
		) {
			this.logger.warn('Refresh token request denied: resource is outside the grant', {
				clientId: record.clientId,
				userId: record.userId,
			});
			throw new InvalidTargetError('Requested resource is not part of this grant');
		}
	}

	/**
	 * Answers a refresh token that was already exchanged. Within the grace period,
	 * the client gets the current tokens of the same family, so the parallel refresh
	 * requests of one client all succeed. After the grace period, the service refuses
	 * the request and, unless the setting turns it off, revokes the family.
	 */
	private async handleConsumedToken(
		record: RefreshToken,
		consumedAt: number,
		resource: string | undefined,
		{ concurrent = false } = {},
	): Promise<OAuthTokens> {
		const msSinceRotation = Date.now() - consumedAt;
		const withinGrace =
			msSinceRotation < this.config.refreshTokenReuseGraceSeconds * Time.seconds.toMilliseconds;
		const revoke = !withinGrace && this.config.refreshTokenReuseRevocationEnabled;

		this.logger.warn('Refresh token presented again after rotation', {
			clientId: record.clientId,
			userId: record.userId,
			familyId: record.familyId,
			msSinceRotation,
			concurrent,
			revoked: revoke,
		});

		if (withinGrace) {
			await this.assertResourceWithinGrant(record, resource);
			const tokens = await this.reissueCurrentTokens(record);
			if (tokens) return tokens;
		}

		// The revocation commits before the throw, so the error does not undo it.
		if (revoke) await this.revokeFamily(record);

		throw new InvalidGrantError('Invalid refresh token');
	}

	/**
	 * Returns the unused refresh token of the record's family with a new access
	 * token, or `null` when the family has no usable refresh token left.
	 */
	private async reissueCurrentTokens({
		clientId,
		userId,
		familyId,
	}: RefreshToken): Promise<OAuthTokens | null> {
		return await this.grantService.runForActiveUser<OAuthTokens | null>(userId, async (ctx) => {
			const current = await this.refreshTokenRepository.findCurrentInFamily(
				clientId,
				familyId,
				Date.now(),
				ctx,
			);
<<<<<<< HEAD
			if (numAffected < 1) {
				throw new InvalidGrantError('Invalid refresh token');
			}

			const scopes = refreshTokenRecord.scope;

			// Minted from the stored resource, not the requested spelling, so the binding
			// cannot drift across rotations.
			const { accessToken, refreshToken: newRefreshToken } = this.generateTokenPair(
				refreshTokenRecord.userId,
				clientId,
				grantedResource,
				scopes,
			);
=======
			if (!current) return null;
>>>>>>> 5f2846c6e (chore: Bundle/3.x (#48578))

			const { token: accessToken, jti: tokenId } = this.mintAccessToken(
				userId,
				clientId,
				current.resource,
				current.scope,
			);
			await this.accessTokenRepository.insertToken(
				{
					token: accessToken,
					clientId,
<<<<<<< HEAD
					userId: refreshTokenRecord.userId,
					resource: grantedResource,
=======
					userId,
					resource: current.resource,
					expiresAt: Date.now() + Time.seconds.toMilliseconds * this.ACCESS_TOKEN_EXPIRY_SECONDS,
>>>>>>> 5f2846c6e (chore: Bundle/3.x (#48578))
				},
				ctx,
			);

			return this.toTokenResponse(accessToken, current.token, current.scope, tokenId);
		});
	}

<<<<<<< HEAD
			this.logger.info('Refresh token rotated and new access token issued', {
				clientId,
				userId: refreshTokenRecord.userId,
			});

			return {
				access_token: accessToken,
				token_type: 'Bearer',
				expires_in: this.ACCESS_TOKEN_EXPIRY_SECONDS,
				refresh_token: newRefreshToken,
				scope: scopes.join(' '),
			};
=======
	private async revokeFamily({ clientId, userId, familyId }: RefreshToken): Promise<void> {
		// The user lock makes this wait for a rotation in flight, so the token that
		// rotation adds is deleted too.
		await this.grantService.runWithUserLock(userId, async (ctx) => {
			await this.refreshTokenRepository.deleteFamily(clientId, familyId, ctx);
			// An access token has no family, so this deletes every access token that the
			// user holds for the client.
			await this.accessTokenRepository.deleteByClientAndUser(clientId, userId, ctx);
>>>>>>> 5f2846c6e (chore: Bundle/3.x (#48578))
		});
	}

	async verifyAccessToken(token: string, expectedAudience?: string): Promise<AuthInfo> {
		return await this.verifyTokenWithAudiences(
			token,
			await this.getAllowedAudiences(expectedAudience),
		);
	}

	private async verifyTokenWithAudiences(
		token: string,
		allowedAudiences: string[],
	): Promise<AuthInfo> {
		let decoded: unknown;

		try {
			decoded = await this.verifyJwt(token, allowedAudiences);
		} catch (error) {
			this.logger.debug('OAuth access token failed verification', {
				error: ensureError(error).message,
			});
			throw new JWTVerificationError();
		}

		const clientId = this.getStringClaim(decoded, 'client_id');
		const userId = this.getStringClaim(decoded, 'sub');
		if (!clientId || !userId) {
			throw new JWTVerificationError();
		}

		const accessTokenRecord = await this.accessTokenRepository.findOne({
			where: { token },
		});

		if (!accessTokenRecord) {
			throw new AccessTokenNotFoundError();
		}

		return {
			token,
			clientId,
			scopes: this.parseScopeClaim(decoded),
			extra: {
				userId,
			},
		};
	}

	/**
	 * Scopes carried by an access token. Tokens always carry a `scope` claim
	 * (empty string for scope-less grants).
	 */
	private parseScopeClaim(decoded: unknown): string[] {
		const scopeClaim = this.getStringClaim(decoded, 'scope');

		// Migration 1784000000047 deleted every access token minted before
		// scoping shipped, so a claim-less token cannot legitimately occur.
		// Fail closed rather than granting anything.
		if (scopeClaim === null) {
			return [];
		}

		return scopeClaim === '' ? [] : scopeClaim.split(' ');
	}

	async verifyOAuthAccessToken(
		token: string,
		expectedAudience?: string,
		grant?: OAuthResourceGrant,
	): Promise<UserWithContext> {
		try {
			const resource = await this.getResourceByAudience(expectedAudience);

			// Fail closed: a token bearing a resource-scoped audience whose resource
			// can't be resolved (deleted, or a transient resolver failure the registry
			// swallows to `undefined`) must NOT bypass the authorize gate below.
			//
			// A sealed grant stands in for the resource rather than bypassing it — it is
			// minted by this instance only once this gate has passed, and supplies the
			// same audiences and execute check the resource would have.
			if (expectedAudience && !resource && !grant) {
				return { user: null, context: { reason: 'insufficient_scope', auth_type: 'oauth' } };
			}

			const authInfo = await this.verifyTokenWithAudiences(
				token,
				resource || !grant
					? this.audiencesForResource(resource, expectedAudience)
					: grant.audiences,
			);

			const userId =
				authInfo.extra && typeof authInfo.extra === 'object'
					? this.getStringClaim(authInfo.extra, 'userId')
					: null;
			if (!userId) {
				return { user: null, context: { reason: 'user_id_not_in_auth_info', auth_type: 'oauth' } };
			}

			const user = await this.userRepository.findOne({
				where: { id: userId },
				relations: ['role'],
			});

			if (!user) {
				return { user: null, context: { reason: 'user_not_found', auth_type: 'oauth' } };
			}

			if (user.disabled) {
				return { user: null, context: { reason: 'user_disabled', auth_type: 'oauth' } };
			}

			if (!(await this.isAuthorized(user, resource, grant))) {
				this.logger.warn('OAuth token denied: user lacks execute access', {
					userId: user.id,
					expectedAudience,
				});
				return { user: null, context: { reason: 'insufficient_scope', auth_type: 'oauth' } };
			}

			// Handed back so a caller whose work outlives this resource can seal the gate it
			// was just admitted by.
			return {
				user,
				caller: { authType: 'oauth', clientId: authInfo.clientId },
				scopes: authInfo.scopes,
				grant: resource?.getGrant?.(),
			};
		} catch (error) {
			const errorForSure = ensureError(error);
			const reason =
				errorForSure instanceof JWTVerificationError
					? 'invalid_token'
					: errorForSure instanceof AccessTokenNotFoundError
						? 'token_not_found_in_db'
						: 'unknown_error';
			return {
				user: null,
				context: {
					reason,
					auth_type: 'oauth',
					error_details: errorForSure.message,
				},
			};
		}
	}

	/** Deletes every access and refresh token a user holds for a client. */
	async revokeAllTokensForGrant(clientId: string, userId: string): Promise<void> {
<<<<<<< HEAD
		await Promise.all([
			this.accessTokenRepository.delete({ clientId, userId }),
			this.refreshTokenRepository.delete({ clientId, userId }),
		]);
=======
		// The user lock makes this wait for a rotation in flight, so the tokens that
		// rotation adds are deleted too.
		await this.grantService.runWithUserLock(userId, async (ctx) => {
			await this.accessTokenRepository.deleteByClientAndUser(clientId, userId, ctx);
			await this.refreshTokenRepository.deleteByClientAndUser(clientId, userId, ctx);
		});
>>>>>>> 5f2846c6e (chore: Bundle/3.x (#48578))
	}

	/**
	 * Deletes the refresh tokens for one protected resource: of one user when `userId` is set,
	 * otherwise of all users. Returns the count.
	 */
	async revokeRefreshTokensForResource(
		resource: string,
		userId?: string,
		ctx: OperationContext = {},
	): Promise<number> {
		const revoked = userId
			? await this.refreshTokenRepository.deleteByUserAndResource(userId, resource, ctx)
			: await this.refreshTokenRepository.deleteByResource(resource, ctx);

		this.logger.info('Refresh tokens revoked for resource', { resource, userId, count: revoked });

		return revoked;
	}

	/** Deletes the access tokens of all users for one protected resource. Returns the count. */
	async revokeAccessTokensForResource(
		resource: string,
		ctx: OperationContext = {},
	): Promise<number> {
		const revoked = await this.accessTokenRepository.deleteByResource(resource, ctx);

		this.logger.info('Access tokens revoked for resource', { resource, count: revoked });

		return revoked;
	}

	async revokeAccessToken(token: string, clientId: string): Promise<boolean> {
		const result = await this.accessTokenRepository.delete({
			token,
			clientId,
		});

		const revoked = (result.affected ?? 0) > 0;

		if (revoked) {
			this.logger.info('Access token revoked', { clientId });
		}

		return revoked;
	}

	/**
	 * Revokes a refresh token together with every token of its family (RFC 7009 §2.1).
	 */
	async revokeRefreshToken(token: string, clientId: string): Promise<boolean> {
<<<<<<< HEAD
		const result = await this.refreshTokenRepository.delete({
			token,
			clientId,
		});

		const revoked = (result.affected ?? 0) > 0;
=======
		const record = await this.refreshTokenRepository.findByToken(token, clientId, {});
		// A consumed token still identifies its family, so it revokes the same tokens.
		if (!record) return false;
>>>>>>> 5f2846c6e (chore: Bundle/3.x (#48578))

		await this.revokeFamily(record);
		this.logger.info('Refresh token revoked', { clientId });
		return true;
	}

	/**
	 * Resolve the `aud` values a token may carry for the given resource.
	 *
	 * Audiences come from the matching registered resource ONLY — never union
	 * audiences across resources, otherwise a token minted for one resource
	 * would pass another resource's gate (cross-resource token replay).
	 * Resource-specific legacy audiences (e.g. the instance MCP server's
	 * pre-RFC-8707 `mcp-server-api`) stay scoped to their own resource this way.
	 */
	private async getAllowedAudiences(expectedAudience?: string): Promise<string[]> {
		const resource = expectedAudience
			? await this.resourceRegistry.getByResourceUrl(expectedAudience)
			: undefined;
		return this.audiencesForResource(resource, expectedAudience);
	}

	/**
	 * Derive the `aud` values accepted for a (possibly pre-resolved) resource.
	 * Single source of the audience-derivation rule shared by `getAllowedAudiences`
	 * and the resolve-once path in `verifyOAuthAccessToken`.
	 */
	private audiencesForResource(
		resource: ProtectedResource | undefined,
		expectedAudience?: string,
	): string[] {
		if (expectedAudience) {
			return resource ? resource.getAudiences() : [expectedAudience];
		}

		// No expected audience: the caller cannot know which resource the token
		// targets (MCP SDK generic verification), so accept any registered
		// resource's audiences. Resource gates must pass `expectedAudience`.
		return this.resourceRegistry.getAllAudiences();
	}

	/**
	 * The resource's own gate while it resolves, otherwise the sealed grant — through the
	 * same function that gate is built from, so a grant can't allow more than it did.
	 */
	private async isAuthorized(
		user: User,
		resource: ProtectedResource | undefined,
		grant: OAuthResourceGrant | undefined,
	): Promise<boolean> {
		if (resource) return await resource.authorize(user);

		if (!grant) return true;

		return await authorizeAgainstGrant(this.workflowFinderService, grant, user);
	}

	private async getResourceByAudience(
		expectedAudience?: string,
	): Promise<ProtectedResource | undefined> {
		if (!expectedAudience) {
			return this.resourceRegistry.getDefaultResource();
		}
		return await this.resourceRegistry.getByResourceUrl(expectedAudience);
	}

	/**
	 * A token with a `kid` header is ES256 and verifies against the signing
	 * keys only. A token without one is a legacy HMAC token. The `alg` header
	 * never picks the path or the key.
	 */
	private async verifyJwt(token: string, audiences: string[]): Promise<unknown> {
		const decoded = this.jwtService.decodeUnverifiedWithHeader(token);
		if (!decoded) {
			throw new JsonWebTokenError('jwt malformed');
		}

		if (Object.hasOwn(decoded.header, 'kid')) {
			return await this.signingKeyService.verifyAccessToken(token, {
				kid: decoded.header.kid,
				audiences,
				issuer: this.urlService.getInstanceBaseUrl(),
			});
		}

		return this.verifyLegacyHmacJwt(token, audiences);
	}

	// TODO: remove once every process mints ES256 and the last HS256 tokens
	// have expired. Drops the legacy audiences and the per-audience fallback
	// for tokens minted before n8n v2.19 at the same time.
	private verifyLegacyHmacJwt(token: string, audiences: string[]): unknown {
		try {
			return this.jwtService.verifyLegacyHmacAccessToken(token, audiences as [string, ...string[]]);
		} catch (error) {
			// Some jsonwebtoken builds reject the array form for tokens signed with a single-string aud.
			for (const audience of audiences) {
				try {
					return this.jwtService.verifyLegacyHmacAccessToken(token, audience);
				} catch {
					continue;
				}
			}

			throw error;
		}
	}

	private getStringClaim(payload: unknown, claim: string): string | null {
		if (!payload || typeof payload !== 'object') return null;
		const claimValue = (payload as Record<string, unknown>)[claim];
		return typeof claimValue === 'string' ? claimValue : null;
	}
}
