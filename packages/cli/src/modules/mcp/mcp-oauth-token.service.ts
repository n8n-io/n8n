import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types';
import { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth';
import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import { UserRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from 'n8n-workflow';
import { randomBytes, randomUUID } from 'node:crypto';

import { JwtService } from '@/services/jwt.service';

import type { RefreshToken } from './database/entities/oauth-refresh-token.entity';
import type { OAuthGrantContext } from './database/oauth-grant-context';
import { AccessTokenRepository } from './database/repositories/oauth-access-token.repository';
import { RefreshTokenRepository } from './database/repositories/oauth-refresh-token.repository';
import { AccessTokenNotFoundError, JWTVerificationError } from './mcp.errors';
import { McpOAuthConfig } from './mcp-oauth.config';
import { UserWithContext } from './mcp.types';
import { OAuthGrantService } from './oauth-grant.service';

/**
 * Manages OAuth 2.1 token lifecycle for MCP server
 * Generates, validates, rotates, and revokes access and refresh tokens
 */
@Service()
export class McpOAuthTokenService {
	private readonly MCP_AUDIENCE = 'mcp-server-api';
	private readonly ACCESS_TOKEN_EXPIRY_SECONDS = 1 * Time.hours.toSeconds;
	private readonly REFRESH_TOKEN_EXPIRY_MS = 30 * Time.days.toMilliseconds;

	constructor(
		private readonly logger: Logger,
		private readonly jwtService: JwtService,
		private readonly userRepository: UserRepository,
		private readonly accessTokenRepository: AccessTokenRepository,
		private readonly refreshTokenRepository: RefreshTokenRepository,
		private readonly grantService: OAuthGrantService,
		private readonly config: McpOAuthConfig,
	) {}

	generateTokenPair(
		userId: string,
		clientId: string,
	): { accessToken: string; refreshToken: string } {
		const accessToken = this.mintAccessToken(userId, clientId);
		const refreshToken = randomBytes(32).toString('hex');

		return { accessToken, refreshToken };
	}

	private mintAccessToken(userId: string, clientId: string): string {
		return this.jwtService.sign({
			sub: userId,
			aud: this.MCP_AUDIENCE,
			client_id: clientId,
			jti: randomUUID(),
			iat: Math.floor(Date.now() / 1000),
			exp: Math.floor(Date.now() / 1000) + this.ACCESS_TOKEN_EXPIRY_SECONDS,
			meta: {
				isOAuth: true,
			},
		});
	}

	async saveTokenPair(
		accessToken: string,
		refreshToken: string,
		clientId: string,
		userId: string,
		ctx?: OAuthGrantContext,
	): Promise<void> {
		await this.grantService.runForActiveUser(
			userId,
			async (ctx) => {
				await this.accessTokenRepository.insertToken(
					{
						token: accessToken,
						clientId,
						userId,
					},
					ctx,
				);

				await this.refreshTokenRepository.insertToken(
					{
						token: refreshToken,
						clientId,
						userId,
						expiresAt: Date.now() + this.REFRESH_TOKEN_EXPIRY_MS,
						familyId: randomUUID(),
					},
					ctx,
				);
			},
			ctx,
		);
	}

	/**
	 * Exchanges a refresh token for a new pair. A refresh token that was already
	 * exchanged gets the rule of `handleConsumedToken`.
	 */
	async validateAndRotateRefreshToken(
		refreshToken: string,
		clientId: string,
	): Promise<OAuthTokens> {
		const refreshTokenRecord = await this.refreshTokenRepository.findByToken(
			refreshToken,
			clientId,
			undefined,
		);

		if (!refreshTokenRecord) {
			throw new InvalidGrantError('Invalid refresh token');
		}

		if (refreshTokenRecord.consumedAt !== null) {
			return await this.handleConsumedToken(refreshTokenRecord, refreshTokenRecord.consumedAt);
		}

		const tokens = await this.grantService.runForActiveUser<OAuthTokens | null>(
			refreshTokenRecord.userId,
			async (ctx) => await this.rotate(refreshTokenRecord, ctx),
		);
		if (tokens) return tokens;

		// Expired, or another request consumed or deleted it after it was read. Read it
		// again so a token consumed in between gets the same rule as one consumed before.
		const current = await this.refreshTokenRepository.findByToken(
			refreshToken,
			clientId,
			undefined,
		);
		if (current && current.consumedAt !== null) {
			return await this.handleConsumedToken(current, current.consumedAt, { concurrent: true });
		}
		throw new InvalidGrantError('Invalid refresh token');
	}

	/**
	 * Consumes the refresh token and stores its successor in the same family.
	 * Returns `null` and writes nothing when the token is expired or already consumed.
	 */
	private async rotate(
		{ token, clientId, userId, familyId }: RefreshToken,
		ctx: OAuthGrantContext,
	): Promise<OAuthTokens | null> {
		const now = Date.now();
		const numAffected = await this.refreshTokenRepository.consumeValidByToken(
			token,
			clientId,
			now,
			ctx,
		);
		if (numAffected < 1) return null;

		const { accessToken, refreshToken } = this.generateTokenPair(userId, clientId);

		await this.accessTokenRepository.insertToken({ token: accessToken, clientId, userId }, ctx);

		await this.refreshTokenRepository.insertToken(
			{
				token: refreshToken,
				clientId,
				userId,
				expiresAt: now + this.REFRESH_TOKEN_EXPIRY_MS,
				familyId,
			},
			ctx,
		);

		await this.refreshTokenRepository.deleteExpiredForGrant(clientId, userId, now, ctx);

		this.logger.debug('Refresh token rotated and new access token issued', { clientId, userId });

		return this.toTokenResponse(accessToken, refreshToken);
	}

	private toTokenResponse(accessToken: string, refreshToken: string): OAuthTokens {
		return {
			access_token: accessToken,
			token_type: 'Bearer',
			expires_in: this.ACCESS_TOKEN_EXPIRY_SECONDS,
			refresh_token: refreshToken,
		};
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
			if (!current) return null;

			const accessToken = this.mintAccessToken(userId, clientId);
			await this.accessTokenRepository.insertToken({ token: accessToken, clientId, userId }, ctx);

			return this.toTokenResponse(accessToken, current.token);
		});
	}

	private async revokeFamily({ clientId, userId, familyId }: RefreshToken): Promise<void> {
		// The user lock makes this wait for a rotation in flight, so the token that
		// rotation adds is deleted too.
		await this.grantService.runWithUserLock(userId, async (ctx) => {
			await this.refreshTokenRepository.deleteFamily(clientId, familyId, ctx);
			// An access token has no family, so this deletes every access token that the
			// user holds for the client.
			await this.accessTokenRepository.deleteForGrant(clientId, userId, ctx);
		});
	}

	async verifyAccessToken(token: string): Promise<AuthInfo> {
		let decoded;

		try {
			decoded = this.jwtService.verify(token, { audience: this.MCP_AUDIENCE });
		} catch (error) {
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
			clientId: decoded.client_id,
			scopes: [],
			extra: {
				userId: decoded.sub,
			},
		};
	}

	async verifyOAuthAccessToken(token: string): Promise<UserWithContext> {
		try {
			const authInfo = await this.verifyAccessToken(token);

			const userId = authInfo.extra?.userId as string;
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

			return { user };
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
		const record = await this.refreshTokenRepository.findByToken(token, clientId, undefined);
		// A consumed token still identifies its family, so it revokes the same tokens.
		if (!record) return false;

		await this.revokeFamily(record);
		this.logger.info('Refresh token revoked', { clientId });
		return true;
	}
}
