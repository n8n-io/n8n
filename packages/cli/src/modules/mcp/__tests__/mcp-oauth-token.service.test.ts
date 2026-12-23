import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { UserRepository } from '@n8n/db';
import { mock } from 'jest-mock-extended';
import type { InstanceSettings } from 'n8n-core';

import { JwtService } from '@/services/jwt.service';

import type { AccessToken } from '../database/entities/oauth-access-token.entity';
import type { RefreshToken } from '../database/entities/oauth-refresh-token.entity';
import type { OAuthGrantContext } from '../database/oauth-grant-context';
import { AccessTokenRepository } from '../database/repositories/oauth-access-token.repository';
import { RefreshTokenRepository } from '../database/repositories/oauth-refresh-token.repository';
import { McpOAuthTokenService } from '../mcp-oauth-token.service';
import type { McpOAuthConfig } from '../mcp-oauth.config';
import type { OAuthGrantService } from '../oauth-grant.service';

const instanceSettings = mock<InstanceSettings>({ encryptionKey: 'test-key' });
const jwtService = new JwtService(instanceSettings, mock());

let logger: jest.Mocked<Logger>;
let userRepository: jest.Mocked<UserRepository>;
let accessTokenRepository: jest.Mocked<AccessTokenRepository>;
let refreshTokenRepository: jest.Mocked<RefreshTokenRepository>;
let service: McpOAuthTokenService;
const gate = mock<OAuthGrantService>();
const ctx = mock<OAuthGrantContext>();
const config = {} as McpOAuthConfig;

describe('McpOAuthTokenService', () => {
	beforeAll(() => {
		logger = mockInstance(Logger);
		userRepository = mockInstance(UserRepository);
		accessTokenRepository = mockInstance(
			AccessTokenRepository,
		) as jest.Mocked<AccessTokenRepository>;
		refreshTokenRepository = mockInstance(
			RefreshTokenRepository,
		) as jest.Mocked<RefreshTokenRepository>;

		service = new McpOAuthTokenService(
			logger,
			jwtService,
			userRepository,
			accessTokenRepository,
			refreshTokenRepository,
			gate,
			config,
		);
	});

	beforeEach(() => {
		jest.clearAllMocks();
		gate.runInTransaction.mockImplementation(async (work) => await work(ctx));
		gate.runForActiveUser.mockImplementation(async (_userId, work) => await work(ctx));
		gate.runWithUserLock.mockImplementation(async (_userId, work) => await work(ctx));
		config.refreshTokenReuseRevocationEnabled = true;
		config.refreshTokenReuseGraceSeconds = 30;
	});

	describe('generateTokenPair', () => {
		it('should generate JWT access token and opaque refresh token', () => {
			const userId = 'user-123';
			const clientId = 'client-456';

			const { accessToken, refreshToken } = service.generateTokenPair(userId, clientId);

			expect(accessToken).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/); // JWT format

			const decoded = jwtService.decode(accessToken);
			expect(decoded.sub).toBe(userId);
			expect(decoded.aud).toBe('mcp-server-api');
			expect(decoded.client_id).toBe(clientId);
			expect(decoded.meta.isOAuth).toBe(true);
			expect(decoded.jti).toBeDefined();
			expect(decoded.iat).toBeDefined();
			expect(decoded.exp).toBeDefined();

			expect(refreshToken).toHaveLength(64); // 32 bytes hex = 64 characters
			expect(refreshToken).toMatch(/^[a-f0-9]{64}$/);
		});

		it('should generate different tokens on each call', () => {
			const userId = 'user-123';
			const clientId = 'client-456';

			const pair1 = service.generateTokenPair(userId, clientId);
			const pair2 = service.generateTokenPair(userId, clientId);

			expect(pair1.accessToken).not.toBe(pair2.accessToken);
			expect(pair1.refreshToken).not.toBe(pair2.refreshToken);
		});
	});

	describe('saveTokenPair', () => {
		it('should save both tokens in a transaction', async () => {
			const accessToken = 'jwt-access-token';
			const refreshToken = 'opaque-refresh-token';
			const clientId = 'client-123';
			const userId = 'user-456';

			await service.saveTokenPair(accessToken, refreshToken, clientId, userId);

			expect(gate.runForActiveUser).toHaveBeenCalledWith(userId, expect.any(Function), undefined);
			expect(accessTokenRepository.insertToken).toHaveBeenCalledTimes(1);
			expect(refreshTokenRepository.insertToken).toHaveBeenCalledTimes(1);

			expect(accessTokenRepository.insertToken).toHaveBeenCalledWith(
				{
					token: accessToken,
					clientId,
					userId,
				},
				ctx,
			);

			expect(refreshTokenRepository.insertToken).toHaveBeenCalledWith(
				{
					token: refreshToken,
					clientId,
					userId,
					expiresAt: expect.any(Number),
					familyId: expect.stringMatching(
						/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
					),
				},
				ctx,
			);
		});

		it('starts a new token family for each sign-in', async () => {
			await service.saveTokenPair('access-1', 'refresh-1', 'client-123', 'user-456');
			await service.saveTokenPair('access-2', 'refresh-2', 'client-123', 'user-456');

			const [[first], [second]] = refreshTokenRepository.insertToken.mock.calls;
			expect(first.familyId).not.toBe(second.familyId);
		});
	});

	describe('validateAndRotateRefreshToken', () => {
		const clientId = 'client-123';
		const userId = 'user-456';
		const validRecord = (overrides: Partial<RefreshToken> = {}) =>
			({
				token: 'current-token',
				clientId,
				userId,
				expiresAt: Date.now() + 1000000,
				familyId: 'family-1',
				consumedAt: null,
				...overrides,
			}) as RefreshToken;

		it('should rotate refresh token and return new token pair in a transaction', async () => {
			refreshTokenRepository.findByToken.mockResolvedValue(validRecord());
			refreshTokenRepository.consumeValidByToken.mockResolvedValue(1);

			const result = await service.validateAndRotateRefreshToken('current-token', clientId);

			expect(result).toEqual({
				access_token: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/),
				token_type: 'Bearer',
				expires_in: 3600,
				refresh_token: expect.stringMatching(/^[a-f0-9]{64}$/),
			});

			expect(gate.runForActiveUser).toHaveBeenCalledWith(userId, expect.any(Function));

			// All writes must receive the active transaction context.
			expect(refreshTokenRepository.consumeValidByToken).toHaveBeenCalledWith(
				'current-token',
				clientId,
				expect.any(Number),
				ctx,
			);
			expect(accessTokenRepository.insertToken).toHaveBeenCalledWith(
				expect.objectContaining({ clientId, userId }),
				ctx,
			);
			expect(refreshTokenRepository.insertToken).toHaveBeenCalledWith(
				expect.objectContaining({ clientId, userId }),
				ctx,
			);
			expect(accessTokenRepository.insertToken).toHaveBeenCalledTimes(1);
			expect(refreshTokenRepository.insertToken).toHaveBeenCalledTimes(1);
		});

		it('should throw error when refresh token not found', async () => {
			refreshTokenRepository.findByToken.mockResolvedValue(null);

			await expect(
				service.validateAndRotateRefreshToken('invalid-token', clientId),
			).rejects.toThrow('Invalid refresh token');
		});

		it('should throw error when refresh token expired (atomic update fails)', async () => {
			refreshTokenRepository.findByToken.mockResolvedValue(
				validRecord({ expiresAt: Date.now() - 1000 }),
			);
			refreshTokenRepository.consumeValidByToken.mockResolvedValue(0); // Atomic update fails due to expiry

			await expect(
				service.validateAndRotateRefreshToken('current-token', clientId),
			).rejects.toThrow('Invalid refresh token');
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('requires an active token owner', async () => {
			refreshTokenRepository.findByToken.mockResolvedValue(validRecord());
			gate.runForActiveUser.mockRejectedValueOnce(
				new InvalidGrantError('Invalid authorization grant'),
			);

			await expect(
				service.validateAndRotateRefreshToken('current-token', clientId),
			).rejects.toMatchObject({ name: 'InvalidGrantError' });
			expect(refreshTokenRepository.consumeValidByToken).not.toHaveBeenCalled();
			expect(accessTokenRepository.insertToken).not.toHaveBeenCalled();
			expect(refreshTokenRepository.insertToken).not.toHaveBeenCalled();
		});

		describe('token family and consumed state', () => {
			it('carries the family onto the rotated refresh token', async () => {
				refreshTokenRepository.findByToken.mockResolvedValue(validRecord());
				refreshTokenRepository.consumeValidByToken.mockResolvedValue(1);

				await service.validateAndRotateRefreshToken('current-token', clientId);

				expect(refreshTokenRepository.insertToken).toHaveBeenCalledWith(
					expect.objectContaining({ familyId: 'family-1' }),
					ctx,
				);
			});

			it('removes expired refresh tokens of the grant on rotation', async () => {
				refreshTokenRepository.findByToken.mockResolvedValue(validRecord());
				refreshTokenRepository.consumeValidByToken.mockResolvedValue(1);

				await service.validateAndRotateRefreshToken('current-token', clientId);

				const [[, , now]] = refreshTokenRepository.consumeValidByToken.mock.calls;
				expect(refreshTokenRepository.deleteExpiredForGrant).toHaveBeenCalledWith(
					clientId,
					userId,
					now,
					ctx,
				);
			});

			const expectFamilyRevoked = () => {
				expect(gate.runWithUserLock).toHaveBeenCalledWith(userId, expect.any(Function));
				expect(refreshTokenRepository.deleteFamily).toHaveBeenCalledWith(clientId, 'family-1', ctx);
				expect(accessTokenRepository.deleteForGrant).toHaveBeenCalledWith(clientId, userId, ctx);
			};

			const expectNothingRevoked = () => {
				expect(refreshTokenRepository.deleteFamily).not.toHaveBeenCalled();
				expect(accessTokenRepository.deleteForGrant).not.toHaveBeenCalled();
			};

			const currentTokens = {
				access_token: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/),
				token_type: 'Bearer',
				expires_in: 3600,
				refresh_token: 'successor-token',
			};

			beforeEach(() => {
				refreshTokenRepository.findCurrentInFamily.mockResolvedValue(
					validRecord({ token: 'successor-token' }),
				);
			});

			it('returns the current tokens when a consumed refresh token arrives within the grace period', async () => {
				refreshTokenRepository.findByToken.mockResolvedValue(
					validRecord({ consumedAt: Date.now() - 5000 }),
				);

				const result = await service.validateAndRotateRefreshToken('current-token', clientId);

				expect(result).toEqual(currentTokens);
				expect(jwtService.decode(result.access_token)).toMatchObject({
					sub: userId,
					client_id: clientId,
				});
				expect(refreshTokenRepository.findCurrentInFamily).toHaveBeenCalledWith(
					clientId,
					'family-1',
					expect.any(Number),
					ctx,
				);
				expect(accessTokenRepository.insertToken).toHaveBeenCalledWith(
					{ token: result.access_token, clientId, userId },
					ctx,
				);
				expect(logger.warn).toHaveBeenCalledWith('Refresh token presented again after rotation', {
					clientId,
					userId,
					familyId: 'family-1',
					msSinceRotation: expect.any(Number),
					concurrent: false,
					revoked: false,
				});
				expectNothingRevoked();
				expect(refreshTokenRepository.consumeValidByToken).not.toHaveBeenCalled();
				expect(refreshTokenRepository.insertToken).not.toHaveBeenCalled();
			});

			it('refuses a consumed refresh token within the grace period when the family has no unused token', async () => {
				refreshTokenRepository.findByToken.mockResolvedValue(
					validRecord({ consumedAt: Date.now() - 5000 }),
				);
				refreshTokenRepository.findCurrentInFamily.mockResolvedValue(null);

				await expect(
					service.validateAndRotateRefreshToken('current-token', clientId),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });

				expectNothingRevoked();
				expect(accessTokenRepository.insertToken).not.toHaveBeenCalled();
			});

			it('requires an active token owner to return the current tokens', async () => {
				refreshTokenRepository.findByToken.mockResolvedValue(
					validRecord({ consumedAt: Date.now() - 5000 }),
				);
				gate.runForActiveUser.mockRejectedValueOnce(
					new InvalidGrantError('Invalid authorization grant'),
				);

				await expect(
					service.validateAndRotateRefreshToken('current-token', clientId),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });

				expect(refreshTokenRepository.findCurrentInFamily).not.toHaveBeenCalled();
				expect(accessTokenRepository.insertToken).not.toHaveBeenCalled();
			});

			describe('at the edges of the grace period', () => {
				const NOW = 1_800_000_000_000;

				let dateNow: jest.SpyInstance<number, []>;

				beforeEach(() => {
					dateNow = jest.spyOn(Date, 'now').mockReturnValue(NOW);
				});

				afterEach(() => {
					dateNow.mockRestore();
				});

				const presentTokenConsumedAt = async (consumedAt: number) => {
					refreshTokenRepository.findByToken.mockResolvedValue(validRecord({ consumedAt }));
					return await service.validateAndRotateRefreshToken('current-token', clientId);
				};

				it('returns the current tokens 1 ms before the grace period ends', async () => {
					await expect(presentTokenConsumedAt(NOW - 29_999)).resolves.toEqual(currentTokens);

					expectNothingRevoked();
				});

				it('refuses a consumed refresh token and revokes the family when the grace period ends', async () => {
					await expect(presentTokenConsumedAt(NOW - 30_000)).rejects.toMatchObject({
						name: 'InvalidGrantError',
					});

					expectFamilyRevoked();
					expect(refreshTokenRepository.findCurrentInFamily).not.toHaveBeenCalled();
				});

				it('refuses a refresh token consumed in the same millisecond and revokes the family when the grace period is 0', async () => {
					config.refreshTokenReuseGraceSeconds = 0;

					await expect(presentTokenConsumedAt(NOW)).rejects.toMatchObject({
						name: 'InvalidGrantError',
					});

					expectFamilyRevoked();
					expect(refreshTokenRepository.findCurrentInFamily).not.toHaveBeenCalled();
				});
			});

			it('revokes the family when a consumed refresh token arrives after the grace period', async () => {
				refreshTokenRepository.findByToken.mockResolvedValue(
					validRecord({ consumedAt: Date.now() - 31_000 }),
				);

				await expect(
					service.validateAndRotateRefreshToken('current-token', clientId),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });

				expectFamilyRevoked();
				expect(logger.warn).toHaveBeenCalledWith(
					'Refresh token presented again after rotation',
					expect.objectContaining({ familyId: 'family-1', revoked: true }),
				);
				expect(refreshTokenRepository.findCurrentInFamily).not.toHaveBeenCalled();
				expect(accessTokenRepository.insertToken).not.toHaveBeenCalled();
				expect(refreshTokenRepository.insertToken).not.toHaveBeenCalled();
			});

			it('revokes the family when the token owner is disabled', async () => {
				refreshTokenRepository.findByToken.mockResolvedValue(
					validRecord({ consumedAt: Date.now() - 31_000 }),
				);
				gate.runForActiveUser.mockRejectedValue(
					new InvalidGrantError('Invalid authorization grant'),
				);

				await expect(
					service.validateAndRotateRefreshToken('current-token', clientId),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });

				expectFamilyRevoked();
			});

			it('keeps the family after the grace period when revocation is turned off', async () => {
				config.refreshTokenReuseRevocationEnabled = false;
				refreshTokenRepository.findByToken.mockResolvedValue(
					validRecord({ consumedAt: Date.now() - 31_000 }),
				);

				await expect(
					service.validateAndRotateRefreshToken('current-token', clientId),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });

				expectNothingRevoked();
				expect(gate.runWithUserLock).not.toHaveBeenCalled();
				expect(logger.warn).toHaveBeenCalledWith(
					'Refresh token presented again after rotation',
					expect.objectContaining({ revoked: false }),
				);
			});

			it('returns the current tokens when another request consumed the token first', async () => {
				refreshTokenRepository.findByToken
					.mockResolvedValueOnce(validRecord())
					.mockResolvedValueOnce(validRecord({ consumedAt: Date.now() }));
				refreshTokenRepository.consumeValidByToken.mockResolvedValue(0);

				const result = await service.validateAndRotateRefreshToken('current-token', clientId);

				expect(result).toEqual(currentTokens);
				expect(logger.warn).toHaveBeenCalledWith(
					'Refresh token presented again after rotation',
					expect.objectContaining({
						clientId,
						userId,
						familyId: 'family-1',
						concurrent: true,
						revoked: false,
					}),
				);
				expectNothingRevoked();
				expect(refreshTokenRepository.insertToken).not.toHaveBeenCalled();
			});

			it('applies the grace period to a token another request consumed first', async () => {
				config.refreshTokenReuseGraceSeconds = 0;
				refreshTokenRepository.findByToken
					.mockResolvedValueOnce(validRecord())
					.mockResolvedValueOnce(validRecord({ consumedAt: Date.now() - 1000 }));
				refreshTokenRepository.consumeValidByToken.mockResolvedValue(0);

				await expect(
					service.validateAndRotateRefreshToken('current-token', clientId),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });

				expectFamilyRevoked();
			});

			it('refuses without logging when the token is gone on the second read', async () => {
				refreshTokenRepository.findByToken
					.mockResolvedValueOnce(validRecord())
					.mockResolvedValueOnce(null);
				refreshTokenRepository.consumeValidByToken.mockResolvedValue(0);

				await expect(
					service.validateAndRotateRefreshToken('current-token', clientId),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });

				expect(logger.warn).not.toHaveBeenCalled();
				expectNothingRevoked();
			});

			it('does not write a token value to the logs', async () => {
				refreshTokenRepository.consumeValidByToken.mockResolvedValue(1);
				refreshTokenRepository.findByToken
					.mockResolvedValueOnce(validRecord())
					.mockResolvedValueOnce(validRecord({ consumedAt: Date.now() - 5000 }))
					.mockResolvedValueOnce(validRecord({ consumedAt: Date.now() - 31_000 }));

				const rotated = await service.validateAndRotateRefreshToken('current-token', clientId);
				const repeated = await service.validateAndRotateRefreshToken('current-token', clientId);
				await expect(
					service.validateAndRotateRefreshToken('current-token', clientId),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });

				const logged = JSON.stringify(
					[logger.debug, logger.info, logger.warn, logger.error].flatMap(
						(method) => method.mock.calls,
					),
				);
				expect(logged).toContain('Refresh token presented again after rotation');
				for (const value of [
					'current-token',
					'successor-token',
					rotated.refresh_token,
					rotated.access_token,
					repeated.access_token,
				]) {
					expect(logged).not.toContain(value);
				}
			});
		});
	});

	describe('verifyAccessToken', () => {
		it('should verify valid access token and return auth info', async () => {
			const userId = 'user-123';
			const clientId = 'client-456';
			const { accessToken } = service.generateTokenPair(userId, clientId);

			const accessTokenRecord = mock<AccessToken>({
				token: accessToken,
				clientId,
				userId,
			});

			accessTokenRepository.findOne.mockResolvedValue(accessTokenRecord);

			const result = await service.verifyAccessToken(accessToken);

			expect(result).toEqual({
				token: accessToken,
				clientId,
				scopes: [],
				extra: {
					userId,
				},
			});
		});

		it('should throw error for invalid JWT signature', async () => {
			const invalidToken = 'invalid.jwt.token';

			await expect(service.verifyAccessToken(invalidToken)).rejects.toThrow(
				'JWT Verification Failed',
			);
		});

		it('should throw error for wrong audience', async () => {
			const wrongAudienceToken = jwtService.sign({
				sub: 'user-123',
				aud: 'wrong-audience', // Not 'mcp-server-api'
				client_id: 'client-456',
			});

			await expect(service.verifyAccessToken(wrongAudienceToken)).rejects.toThrow(
				'JWT Verification Failed',
			);
		});

		it('should throw error when token not found in database', async () => {
			const userId = 'user-123';
			const clientId = 'client-456';
			const { accessToken } = service.generateTokenPair(userId, clientId);

			accessTokenRepository.findOne.mockResolvedValue(null);

			await expect(service.verifyAccessToken(accessToken)).rejects.toThrow(
				'Access Token Not Found in Database',
			);
		});
	});

	describe('verifyOAuthAccessToken', () => {
		it('should verify token and return user', async () => {
			const userId = 'user-123';
			const clientId = 'client-456';
			const { accessToken } = service.generateTokenPair(userId, clientId);

			const accessTokenRecord = mock<AccessToken>({
				token: accessToken,
				clientId,
				userId,
			});

			const user = mock<User>({ id: userId, disabled: false });

			accessTokenRepository.findOne.mockResolvedValue(accessTokenRecord);
			userRepository.findOne.mockResolvedValue(user);

			const result = await service.verifyOAuthAccessToken(accessToken);

			expect(result).toEqual({ user });
			expect(userRepository.findOne).toHaveBeenCalledWith({
				where: { id: userId },
				relations: ['role'],
			});
		});

		it('should return null for invalid token', async () => {
			const invalidToken = 'invalid.jwt.token';

			const result = await service.verifyOAuthAccessToken(invalidToken);

			expect(result).toMatchObject({ user: null });
		});

		it('should return null when user not found', async () => {
			const userId = 'user-123';
			const clientId = 'client-456';
			const { accessToken } = service.generateTokenPair(userId, clientId);

			const accessTokenRecord = mock<AccessToken>({
				token: accessToken,
				clientId,
				userId,
			});

			accessTokenRepository.findOne.mockResolvedValue(accessTokenRecord);
			userRepository.findOne.mockResolvedValue(null);

			const result = await service.verifyOAuthAccessToken(accessToken);

			expect(result).toMatchObject({ user: null });
		});
	});

	describe('revokeAccessToken', () => {
		it('should delete access token', async () => {
			const token = 'access-token-123';
			const clientId = 'client-456';

			accessTokenRepository.delete.mockResolvedValue({ affected: 1 } as any);

			const result = await service.revokeAccessToken(token, clientId);

			expect(result).toBe(true);
			expect(accessTokenRepository.delete).toHaveBeenCalledWith({ token, clientId });
			expect(logger.info).toHaveBeenCalledWith('Access token revoked', { clientId });
		});

		it('should return false when token not found', async () => {
			accessTokenRepository.delete.mockResolvedValue({ affected: 0 } as any);

			const result = await service.revokeAccessToken('nonexistent-token', 'client-456');

			expect(result).toBe(false);
		});
	});

	describe('revokeRefreshToken', () => {
		const clientId = 'client-456';
		const storedToken = (consumedAt: number | null) =>
			({
				token: 'refresh-token-123',
				clientId,
				userId: 'user-1',
				familyId: 'family-1',
				consumedAt,
			}) as RefreshToken;

		it('should revoke every token of the refresh token family', async () => {
			refreshTokenRepository.findByToken.mockResolvedValue(storedToken(null));

			const result = await service.revokeRefreshToken('refresh-token-123', clientId);

			expect(result).toBe(true);
			expect(refreshTokenRepository.findByToken).toHaveBeenCalledWith(
				'refresh-token-123',
				clientId,
				undefined,
			);
			expect(gate.runWithUserLock).toHaveBeenCalledWith('user-1', expect.any(Function));
			expect(refreshTokenRepository.deleteFamily).toHaveBeenCalledWith(clientId, 'family-1', ctx);
			expect(accessTokenRepository.deleteForGrant).toHaveBeenCalledWith(clientId, 'user-1', ctx);
			expect(logger.info).toHaveBeenCalledWith('Refresh token revoked', { clientId });
		});

		it('should revoke the family of a consumed refresh token', async () => {
			refreshTokenRepository.findByToken.mockResolvedValue(storedToken(Date.now()));

			const result = await service.revokeRefreshToken('refresh-token-123', clientId);

			expect(result).toBe(true);
			expect(refreshTokenRepository.deleteFamily).toHaveBeenCalledWith(clientId, 'family-1', ctx);
			expect(accessTokenRepository.deleteForGrant).toHaveBeenCalledWith(clientId, 'user-1', ctx);
		});

		it('should return false when the token is not found', async () => {
			refreshTokenRepository.findByToken.mockResolvedValue(null);

			const result = await service.revokeRefreshToken('refresh-token-123', clientId);

			expect(result).toBe(false);
			expect(refreshTokenRepository.deleteFamily).not.toHaveBeenCalled();
			expect(accessTokenRepository.deleteForGrant).not.toHaveBeenCalled();
		});
	});
});
