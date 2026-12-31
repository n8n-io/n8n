// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
import { EventService } from '@n8n/backend-services';
// EOF Experiment cleanup
import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type {
	AuthenticatedRequest,
	Person,
	InvalidAuthTokenRepository,
	PersonRepository,
} from '@n8n/db';
import { GLOBAL_MEMBER_ROLE, GLOBAL_OWNER_ROLE } from '@n8n/db';
import type { NextFunction, Response } from 'express';
import jwt from 'jsonwebtoken';
import { mock } from 'vitest-mock-extended';

import { AuthService } from '@/auth/auth.service';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { AUTH_COOKIE_NAME } from '@/constants';
import type { License } from '@/license';
import type { MfaService } from '@/mfa/mfa.service';
import { JwtService, type UrlService } from '@n8n/backend-services';

describe('AuthService', () => {
	const browserId = 'test-browser-id';
	const userData = {
		id: '123',
		email: 'test@example.com',
		password: 'passwordHash',
		disabled: false,
		mfaEnabled: false,
		role: GLOBAL_OWNER_ROLE,
	};
	// Assign user data onto an empty mock instead of passing it as overrides:
	// mock(overrides) deep-wraps nested objects in proxies and mutates shared
	// constants like GLOBAL_OWNER_ROLE in place, stacking a proxy layer per
	// call and slowing the whole file down.
	const mockPerson = (overrides: Partial<Person> = {}) =>
		Object.assign(mock<Person>(), userData, overrides);
	const person = mockPerson();
	const globalConfig = mock<GlobalConfig>({
		auth: { cookie: { secure: true, samesite: 'lax' } },
		userManagement: { jwtSecret: 'random-secret' },
		endpoints: { rest: 'rest' },
	});
	const jwtService = new JwtService(mock(), globalConfig, mock());
	const urlService = mock<UrlService>();
	const personRepository = mock<PersonRepository>();
	const invalidAuthTokenRepository = mock<InvalidAuthTokenRepository>();
	const mfaService = mock<MfaService>();
	const license = mock<License>();
	const logger = mock<Logger>();
	const eventService = mock<EventService>();
	const authService = new AuthService(
		eventService,
		globalConfig,
		logger,
		license,
		jwtService,
		urlService,
		personRepository,
		invalidAuthTokenRepository,
		mfaService,
	);

	const now = new Date('2024-02-01T01:23:45.678Z');
	vi.useFakeTimers({ now });

	const validToken =
		'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjEyMyIsImhhc2giOiJtSkFZeDRXYjdrIiwiYnJvd3NlcklkIjoiOFpDVXE1YU1uSFhnMFZvcURLcm9hMHNaZ0NwdWlPQ1AzLzB2UmZKUXU0MD0iLCJ1c2VkTWZhIjpmYWxzZSwiaWF0IjoxNzA2NzUwNjI1LCJleHAiOjE3MDczNTU0MjUsImF1ZCI6Im44bjpzZXNzaW9uIn0.Non8MLCyq2HdJMu4G2EMKsooOSSZV09f3SJ0vGk3_O8'; // Generated using `authService.issueJWT(user, false, browserId)`

	const validTokenWithMfa =
		'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpZCI6IjEyMyIsImhhc2giOiJtSkFZeDRXYjdrIiwiYnJvd3NlcklkIjoiOFpDVXE1YU1uSFhnMFZvcURLcm9hMHNaZ0NwdWlPQ1AzLzB2UmZKUXU0MD0iLCJ1c2VkTWZhIjp0cnVlLCJpYXQiOjE3MDY3NTA2MjUsImV4cCI6MTcwNzM1NTQyNSwiYXVkIjoibjhuOnNlc3Npb24ifQ.54_9gexM1Y39cMkmp7Rr2cVFxSx8R0xtgEdPAbagomE'; // Generated using `authService.issueJWT(user, true, browserId)`

	beforeEach(() => {
		vi.resetAllMocks();
		vi.setSystemTime(now);
		globalConfig.userManagement.jwtSessionDurationHours = 168;
		globalConfig.userManagement.jwtRefreshTimeoutHours = 0;
		globalConfig.auth.cookie = { secure: true, samesite: 'lax' };
		license.isWithinUsersLimit.mockReturnValue(true);
	});

	describe('createJWTHash', () => {
		it('should generate unique hashes', () => {
			expect(authService.createJWTHash(person)).toEqual('mJAYx4Wb7k');
			expect(
				authService.createJWTHash(
					mock<Person>({ email: person.email, password: 'newPasswordHash', mfaEnabled: false }),
				),
			).toEqual('FVALtU7AE0');
			expect(
				authService.createJWTHash(
					mock<Person>({
						email: 'test1@example.com',
						password: person.password,
						mfaEnabled: false,
					}),
				),
			).toEqual('y8ha6X01jd');
			expect(
				authService.createJWTHash(
					mock<Person>({
						email: person.email,
						password: person.password,
						mfaEnabled: true,
						mfaSecret: 'secret',
					}),
				),
			).toEqual('WRZ6wXhLW9');
			expect(
				authService.createJWTHash(
					mock<Person>({
						email: person.email,
						password: 'newPasswordHash',
						mfaEnabled: true,
						mfaSecret: 'secret',
					}),
				),
			).toEqual('RyOQ0yF+N1');
		});

		it('should produce distinct hashes for MFA secrets that share a prefix', () => {
			const withSecret = (mfaSecret: string) =>
				authService.createJWTHash(
					mock<Person>({
						email: person.email,
						password: person.password,
						mfaEnabled: true,
						mfaSecret,
					}),
				);

			expect(withSecret('U2FsdGVkX1+first')).not.toEqual(withSecret('U2FsdGVkX1+second'));
		});

		it('should include sessionGeneration when non-zero and preserve existing hashes at generation 0', () => {
			const base = authService.createJWTHash(
				mock<Person>({
					email: person.email,
					password: person.password,
					mfaEnabled: false,
					sessionGeneration: 0,
				}),
			);
			const gen1 = authService.createJWTHash(
				mock<Person>({
					email: person.email,
					password: person.password,
					mfaEnabled: false,
					sessionGeneration: 1,
				}),
			);
			const gen2 = authService.createJWTHash(
				mock<Person>({
					email: person.email,
					password: person.password,
					mfaEnabled: false,
					sessionGeneration: 2,
				}),
			);
			const withNumericSecret = authService.createJWTHash(
				mock<Person>({
					email: person.email,
					password: person.password,
					mfaEnabled: true,
					mfaSecret: '1',
					sessionGeneration: 0,
				}),
			);

			expect(base).toEqual(authService.createJWTHash(person));
			expect(gen1).not.toEqual(base);
			expect(gen2).not.toEqual(base);
			expect(gen2).not.toEqual(gen1);
			expect(gen1).not.toEqual(withNumericSecret);
		});
	});

	describe('createAuthMiddleware', () => {
		const mockReq = () =>
			mock<AuthenticatedRequest>({
				cookies: {},
				user: undefined,
				browserId,
				method: 'GET',
				baseUrl: '/rest/workflows',
				route: { path: '/:workflowId' },
				params: {},
			});
		const res = mock<Response>();
		const next = vi.fn() as NextFunction;
		// The route pattern names the gate; the resolved path never reaches the event.
		const rejected = (
			reason: RelayEventMap['auth-request-rejected']['reason'],
			user?: { id: string },
		) => ({
			...(user && { user }),
			method: 'GET',
			endpoint: '/rest/workflows/:workflowId',
			reason,
			statusCode: 401,
		});

		beforeEach(() => {
			res.status.mockReturnThis();
		});

		it('should 401 if no cookie is set', async () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = undefined;

			const middleware = authService.createAuthMiddleware({ allowSkipMFA: true });

			await middleware(req, res, next);

			expect(invalidAuthTokenRepository.existsByToken).not.toHaveBeenCalled();
			expect(next).not.toHaveBeenCalled();
			expect(res.status).toHaveBeenCalledWith(401);
			// An anonymous request carried nothing to reject.
			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('should 401 and clear the cookie if the JWT is expired', async () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			vi.advanceTimersByTime(365 * Time.days.toMilliseconds);

			const middleware = authService.createAuthMiddleware({ allowSkipMFA: true });

			await middleware(req, res, next);

			expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
			expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
			expect(next).not.toHaveBeenCalled();
			expect(res.status).toHaveBeenCalledWith(401);
			expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			expect(eventService.emit).toHaveBeenCalledWith(
				'auth-request-rejected',
				rejected('session_expired', { id: '123' }),
			);
		});

		it('should 401 and clear the cookie if the JWT has been invalidated', async () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(true);

			const middleware = authService.createAuthMiddleware({ allowSkipMFA: true });

			await middleware(req, res, next);

			expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
			expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
			expect(next).not.toHaveBeenCalled();
			expect(res.status).toHaveBeenCalledWith(401);
			expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			expect(eventService.emit).toHaveBeenCalledWith(
				'auth-request-rejected',
				rejected('session_invalid', { id: '123' }),
			);
		});

		it('should 401 and report a cookie that is not a JWT without naming a user', async () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = 'not-a-jwt';
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);

			const middleware = authService.createAuthMiddleware({ allowSkipMFA: true });

			await middleware(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.status).toHaveBeenCalledWith(401);
			expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			expect(eventService.emit).toHaveBeenCalledWith(
				'auth-request-rejected',
				rejected('session_invalid'),
			);
		});

		it('should 401 but not clear the cookie if 2FA is enforced and not configured for the user', async () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;
			personRepository.findByIdWithRole.mockResolvedValue(person);
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			mfaService.isMFAEnforced.mockResolvedValue(true);

			const middleware = authService.createAuthMiddleware({ allowSkipMFA: false });

			await middleware(req, res, next);

			expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
			expect(personRepository.findByIdWithRole).toHaveBeenCalled();
			expect(next).not.toHaveBeenCalled();
			expect(res.status).toHaveBeenCalledWith(401);
			expect(res.clearCookie).not.toHaveBeenCalledWith();
			expect(eventService.emit).toHaveBeenCalledWith(
				'auth-request-rejected',
				rejected('mfa', { id: '123' }),
			);
		});

		it('should set the user and the session of the cookie on the request', async () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			personRepository.findByIdWithRole.mockResolvedValue(person);

			await authService.createAuthMiddleware({ allowSkipMFA: false })(req, res, next);

			expect(req.user).toBe(person);
			expect(req.authSession).toEqual({
				token: validToken,
				expiresAt: new Date('2024-02-08T01:23:45.000Z'),
			});
		});

		it('should refresh the cookie before it expires', async () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;
			vi.advanceTimersByTime(6 * Time.days.toMilliseconds);
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			personRepository.findByIdWithRole.mockResolvedValue(person);

			const middleware = authService.createAuthMiddleware({ allowSkipMFA: true });

			await middleware(req, res, next);

			expect(next).toHaveBeenCalled();
			expect(res.cookie).toHaveBeenCalledWith('n8n-auth', expect.any(String), {
				httpOnly: true,
				maxAge: 604800000,
				sameSite: 'lax',
				secure: true,
			});
			expect(eventService.emit).not.toHaveBeenCalledWith(
				'auth-request-rejected',
				expect.anything(),
			);
		});

		it('should report an expired cookie on a route open to anonymous callers and go on', async () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			vi.advanceTimersByTime(365 * Time.days.toMilliseconds);

			const middleware = authService.createAuthMiddleware({
				allowSkipMFA: true,
				allowUnauthenticated: true,
			});

			await middleware(req, res, next);

			expect(next).toHaveBeenCalled();
			expect(res.status).not.toHaveBeenCalledWith(401);
			expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			expect(eventService.emit).toHaveBeenCalledWith(
				'auth-request-rejected',
				rejected('session_expired', { id: '123' }),
			);
		});

		describe('allowSkipPreviewAuth', () => {
			let originalPreviewMode: string | undefined;

			beforeEach(() => {
				// Store original value
				originalPreviewMode = process.env.N8N_PREVIEW_MODE;
				// Reset mocks
				vi.resetAllMocks();
				res.status.mockReturnThis();
			});

			afterEach(() => {
				// Restore original value
				if (originalPreviewMode === undefined) {
					delete process.env.N8N_PREVIEW_MODE;
				} else {
					process.env.N8N_PREVIEW_MODE = originalPreviewMode;
				}
			});

			it('should skip authentication when allowSkipPreviewAuth is true and preview mode is enabled', async () => {
				process.env.N8N_PREVIEW_MODE = 'true';
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = undefined;

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: true,
					allowSkipPreviewAuth: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).not.toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(next).toHaveBeenCalled();
				expect(res.status).not.toHaveBeenCalled();
			});

			it('should NOT skip authentication when allowSkipPreviewAuth is false even in preview mode', async () => {
				process.env.N8N_PREVIEW_MODE = 'true';
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = undefined;

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: true,
					allowSkipPreviewAuth: false,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).not.toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(next).not.toHaveBeenCalled();
				expect(res.status).toHaveBeenCalledWith(401);
			});

			it('should NOT skip authentication when allowSkipPreviewAuth is true but preview mode is disabled', async () => {
				process.env.N8N_PREVIEW_MODE = 'false';
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = undefined;

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: true,
					allowSkipPreviewAuth: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).not.toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(next).not.toHaveBeenCalled();
				expect(res.status).toHaveBeenCalledWith(401);
			});

			it('should NOT skip authentication when allowSkipPreviewAuth is true but preview mode is undefined', async () => {
				delete process.env.N8N_PREVIEW_MODE;
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = undefined;

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: true,
					allowSkipPreviewAuth: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).not.toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(next).not.toHaveBeenCalled();
				expect(res.status).toHaveBeenCalledWith(401);
			});

			it('should still process valid authentication normally in preview mode with allowSkipPreviewAuth true', async () => {
				process.env.N8N_PREVIEW_MODE = 'true';
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = validToken;
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: true,
					allowSkipPreviewAuth: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).toHaveBeenCalled();
				expect(req.user).toBe(person);
				expect(next).toHaveBeenCalled();
				expect(res.status).not.toHaveBeenCalled();
			});

			it('should handle authentication errors normally in preview mode with allowSkipPreviewAuth true', async () => {
				process.env.N8N_PREVIEW_MODE = 'true';
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = 'invalid-token';
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: true,
					allowSkipPreviewAuth: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
				expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
				expect(next).toHaveBeenCalled(); // Should still call next() due to preview mode skip
				expect(res.status).not.toHaveBeenCalled();
			});
		});

		describe('allowUnauthenticated', () => {
			it('should populate the user info if the token is valid', async () => {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = validToken;
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: false,
					allowUnauthenticated: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).toHaveBeenCalled();
				expect(req.user).toBe(person);
				expect(next).toHaveBeenCalled();
				expect(res.clearCookie).not.toHaveBeenCalled();
			});

			it('should clear the cookie if the token is expired', async () => {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = validToken;
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				vi.advanceTimersByTime(365 * Time.days.toMilliseconds);

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: false,
					allowUnauthenticated: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(req.user).toBeUndefined();
				expect(next).toHaveBeenCalled();
				expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			});

			it('should clear the cookie if the token has been invalidated', async () => {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = validToken;
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(true);

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: false,
					allowUnauthenticated: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(req.user).toBeUndefined();
				expect(next).toHaveBeenCalled();
				expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			});

			it('should not populate the user info if the token is invalid', async () => {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = 'invalid-token';
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: false,
					allowUnauthenticated: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(req.user).toBeUndefined();
				expect(next).toHaveBeenCalled();
				expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			});

			it('should not populate the user info if the token is not set', async () => {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = undefined;

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: false,
					allowUnauthenticated: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).not.toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(req.user).toBeUndefined();
				expect(next).toHaveBeenCalled();
				expect(res.clearCookie).not.toHaveBeenCalled();
			});

			it('should clear cookie if MFA required and not used', async () => {
				const personWithMfa = mockPerson({ mfaEnabled: true, mfaSecret: 'secret' });

				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = validToken; // validToken has usedMfa: false

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(personWithMfa);
				mfaService.isMFAEnforced.mockResolvedValue(true);

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: false,
					allowUnauthenticated: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).toHaveBeenCalled();
				expect(req.user).toBeUndefined();
				expect(next).toHaveBeenCalled();
				expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			});

			it('should skip user when MFA enforced and user has no MFA', async () => {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = validToken; // validToken has usedMfa: false

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person); // user has mfaEnabled: false
				mfaService.isMFAEnforced.mockResolvedValue(true);

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: false,
					allowUnauthenticated: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).toHaveBeenCalled();
				expect(req.user).toBeUndefined();
				expect(next).toHaveBeenCalled();
				expect(res.status).not.toHaveBeenCalled();
				expect(res.clearCookie).not.toHaveBeenCalled();
			});

			it('should work correctly when both allowUnauthenticated and allowSkipPreviewAuth are true in preview mode', async () => {
				const originalPreviewMode = process.env.N8N_PREVIEW_MODE;
				process.env.N8N_PREVIEW_MODE = 'true';

				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = undefined;

				const middleware = authService.createAuthMiddleware({
					allowSkipMFA: false,
					allowUnauthenticated: true,
					allowSkipPreviewAuth: true,
				});

				await middleware(req, res, next);

				expect(invalidAuthTokenRepository.existsByToken).not.toHaveBeenCalled();
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
				expect(req.user).toBeUndefined();
				expect(next).toHaveBeenCalled();
				expect(res.status).not.toHaveBeenCalled();

				// Restore original value
				if (originalPreviewMode === undefined) {
					delete process.env.N8N_PREVIEW_MODE;
				} else {
					process.env.N8N_PREVIEW_MODE = originalPreviewMode;
				}
			});
		});
	});

	describe('createAssetAuthMiddleware', () => {
		const mockReq = () =>
			mock<AuthenticatedRequest>({
				cookies: {},
				user: undefined,
				browserId,
			});
		const res = mock<Response>();
		const next = vi.fn() as NextFunction;

		const tokenWithPayload = (payload: object, options: jwt.SignOptions = { expiresIn: '1h' }) =>
			jwtService.sign('session', payload, options);

		it('should 404 if no cookie is set', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = undefined;

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
			expect(res.json).not.toHaveBeenCalled();
		});

		it('should 404 if the token signature does not verify', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = `${validToken}tampered`;

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
			expect(res.clearCookie).not.toHaveBeenCalled();
		});

		it('should 404 if the token has expired', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;
			vi.advanceTimersByTime(365 * Time.days.toMilliseconds);

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
		});

		it('should 404 for a token with an empty payload', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = tokenWithPayload({});

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
		});

		it('should 404 for a token whose payload has an id but no hash', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = tokenWithPayload({ id: '123' });

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
		});

		it('should 404 for a token whose payload has a hash but no id', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = tokenWithPayload({ hash: 'mJAYx4Wb7k' });

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
		});

		it('should 404 for a token whose payload id is not a string', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = tokenWithPayload({ id: 123, hash: 'mJAYx4Wb7k' });

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
		});

		it('should 404 for a token whose payload hash is not a string', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = tokenWithPayload({ id: '123', hash: { value: 'x' } });

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
		});

		it('should 404 for a token without an expiry whose payload carries no id or hash', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = tokenWithPayload({ sub: '123', scope: 'mcp' }, {});

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).not.toHaveBeenCalled();
			expect(res.sendStatus).toHaveBeenCalledWith(404);
		});

		it('should call next for a payload carrying a string id and hash', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = tokenWithPayload({ id: '123', hash: 'mJAYx4Wb7k' });

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).toHaveBeenCalled();
			expect(res.sendStatus).not.toHaveBeenCalled();
		});

		it('should call next for a valid token without any database query', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).toHaveBeenCalled();
			expect(res.sendStatus).not.toHaveBeenCalled();
			expect(invalidAuthTokenRepository.existsByToken).not.toHaveBeenCalled();
			expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
		});

		it('should call next for a token whose user is gone or whose session was invalidated', () => {
			const req = mockReq();
			req.cookies[AUTH_COOKIE_NAME] = validToken;
			personRepository.findByIdWithRole.mockResolvedValue(null);
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(true);

			authService.createAssetAuthMiddleware()(req, res, next);

			expect(next).toHaveBeenCalled();
			expect(res.sendStatus).not.toHaveBeenCalled();
		});

		it('should call next with no cookie when preview mode is enabled', () => {
			const originalPreviewMode = process.env.N8N_PREVIEW_MODE;
			process.env.N8N_PREVIEW_MODE = 'true';

			try {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = undefined;

				authService.createAssetAuthMiddleware()(req, res, next);

				expect(next).toHaveBeenCalled();
				expect(res.sendStatus).not.toHaveBeenCalled();
			} finally {
				if (originalPreviewMode === undefined) {
					delete process.env.N8N_PREVIEW_MODE;
				} else {
					process.env.N8N_PREVIEW_MODE = originalPreviewMode;
				}
			}
		});

		it('should call next with a cookie that fails the check when preview mode is enabled', () => {
			const originalPreviewMode = process.env.N8N_PREVIEW_MODE;
			process.env.N8N_PREVIEW_MODE = 'true';

			try {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = `${validToken}tampered`;

				authService.createAssetAuthMiddleware()(req, res, next);

				expect(next).toHaveBeenCalled();
				expect(res.sendStatus).not.toHaveBeenCalled();
			} finally {
				if (originalPreviewMode === undefined) {
					delete process.env.N8N_PREVIEW_MODE;
				} else {
					process.env.N8N_PREVIEW_MODE = originalPreviewMode;
				}
			}
		});

		it('should 404 with no cookie when preview mode is unset', () => {
			const originalPreviewMode = process.env.N8N_PREVIEW_MODE;
			delete process.env.N8N_PREVIEW_MODE;

			try {
				const req = mockReq();
				req.cookies[AUTH_COOKIE_NAME] = undefined;

				authService.createAssetAuthMiddleware()(req, res, next);

				expect(next).not.toHaveBeenCalled();
				expect(res.sendStatus).toHaveBeenCalledWith(404);
			} finally {
				if (originalPreviewMode === undefined) {
					delete process.env.N8N_PREVIEW_MODE;
				} else {
					process.env.N8N_PREVIEW_MODE = originalPreviewMode;
				}
			}
		});
	});

	describe('issueCookie', () => {
		const res = mock<Response>();
		it('should issue a cookie with the correct options', () => {
			authService.issueCookie(res, person, false, browserId);

			expect(res.cookie).toHaveBeenCalledWith('n8n-auth', validToken, {
				httpOnly: true,
				maxAge: 604800000,
				sameSite: 'lax',
				secure: true,
			});
		});

		// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
		it('emits the login time after setting the cookie synchronously', () => {
			const result = authService.issueCookie(res, person, false, browserId);
			expect(result).toBeUndefined();
			expect(res.cookie).toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('experiment-user-first-login', {
				userId: person.id,
				at: now.getTime(),
			});
			expect(res.cookie.mock.invocationCallOrder[0]).toBeLessThan(
				eventService.emit.mock.invocationCallOrder[0],
			);
		});

		it('does not record a login if cookie issuance fails', () => {
			res.cookie.mockImplementationOnce(() => {
				throw new Error('Headers already sent');
			});
			expect(() => authService.issueCookie(res, person, false, browserId)).toThrow(
				'Headers already sent',
			);
			expect(eventService.emit).not.toHaveBeenCalled();
		});
		// EOF Experiment cleanup

		describe('when user limit is reached', () => {
			it('should block issuance if the user is not the global owner', async () => {
				person.role = GLOBAL_MEMBER_ROLE;
				license.isWithinUsersLimit.mockReturnValue(false);
				expect(() => {
					authService.issueCookie(res, person, false, browserId);
				}).toThrowError('Maximum number of users reached');
				// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
				expect(eventService.emit).not.toHaveBeenCalled();
				// EOF Experiment cleanup
			});

			it('should allow issuance if the user is the global owner', async () => {
				license.isWithinUsersLimit.mockReturnValue(false);
				person.role = GLOBAL_OWNER_ROLE;
				expect(() => {
					authService.issueCookie(res, person, false, browserId);
				}).not.toThrowError('Maximum number of users reached');
				expect(res.cookie).toHaveBeenCalledWith('n8n-auth', validToken, {
					httpOnly: true,
					maxAge: 604800000,
					sameSite: 'lax',
					secure: true,
				});
			});
		});

		it('should issue a cookie with the correct options, when 2FA was used', () => {
			authService.issueCookie(res, person, true, browserId);

			expect(res.cookie).toHaveBeenCalledWith('n8n-auth', validTokenWithMfa, {
				httpOnly: true,
				maxAge: 604800000,
				sameSite: 'lax',
				secure: true,
			});
		});

		it('should allow changing cookie options', () => {
			globalConfig.auth.cookie = { secure: false, samesite: 'none' };

			authService.issueCookie(res, person, false, browserId);

			expect(res.cookie).toHaveBeenCalledWith('n8n-auth', validToken, {
				httpOnly: true,
				maxAge: 604800000,
				sameSite: 'none',
				secure: false,
			});
		});
	});

	describe('issueJWT', () => {
		describe('when not setting userManagement.jwtSessionDuration', () => {
			it('should default to expire in 7 days', () => {
				const defaultInSeconds = 7 * Time.days.toSeconds;
				const token = authService.issueJWT(person, false, browserId);

				expect(authService.jwtExpiration).toBe(defaultInSeconds);
				const decodedToken = jwtService.verify('session', token);
				if (decodedToken.exp === undefined || decodedToken.iat === undefined) {
					expect.fail('Expected exp and iat to be defined');
				}

				expect(decodedToken.exp - decodedToken.iat).toBe(defaultInSeconds);
			});
		});

		describe('when setting userManagement.jwtSessionDuration', () => {
			const testDurationHours = 1;
			const testDurationSeconds = testDurationHours * Time.hours.toSeconds;

			it('should apply it to tokens', () => {
				globalConfig.userManagement.jwtSessionDurationHours = testDurationHours;
				const token = authService.issueJWT(person, false, browserId);

				const decodedToken = jwtService.verify('session', token);
				if (decodedToken.exp === undefined || decodedToken.iat === undefined) {
					expect.fail('Expected exp and iat to be defined on decodedToken');
				}
				expect(decodedToken.exp - decodedToken.iat).toBe(testDurationSeconds);
			});
		});
	});

	describe('resolveJwt', () => {
		const req = mock<AuthenticatedRequest>({
			cookies: {},
			user: undefined,
			browserId,
		});
		const res = mock<Response>();
		const authSession = { token: validToken, expiresAt: new Date('2024-02-08T01:23:45.000Z') };
		let originalSkipBrowserIdCheckEndpoints: string[];

		beforeEach(() => {
			// Save the original skipBrowserIdCheckEndpoints value
			originalSkipBrowserIdCheckEndpoints = (authService as any).skipBrowserIdCheckEndpoints;
		});

		afterEach(() => {
			// Restore the original skipBrowserIdCheckEndpoints value
			(authService as any).skipBrowserIdCheckEndpoints = originalSkipBrowserIdCheckEndpoints;
		});

		it('should throw on invalid tokens', async () => {
			await expect(authService.resolveJwt('random-string', req, res)).rejects.toThrow(
				'jwt malformed',
			);
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should throw on expired tokens', async () => {
			vi.advanceTimersByTime(365 * Time.days.toMilliseconds);

			await expect(authService.resolveJwt(validToken, req, res)).rejects.toThrow('jwt expired');
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should throw on tampered tokens', async () => {
			const [header, payload, signature] = validToken.split('.');
			const tamperedToken = [header, payload, signature + '123'].join('.');
			await expect(authService.resolveJwt(tamperedToken, req, res)).rejects.toThrow(
				'invalid signature',
			);
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it.each([
			['the user id is missing', { hash: 'mJAYx4Wb7k' }],
			['the user id is empty', { id: '', hash: 'mJAYx4Wb7k' }],
			['the hash is missing', { id: '123' }],
		])('should throw when %s', async (_name, payload) => {
			const token = jwtService.sign('session', payload, { expiresIn: '1h' });

			await expect(authService.resolveJwt(token, req, res)).rejects.toThrow('Unauthorized');
			expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should throw when the payload is missing the expiry', async () => {
			// jwt.verify treats an absent `exp` as a token that never expires.
			const token = jwtService.sign('session', { id: person.id, hash: 'mJAYx4Wb7k' });

			await expect(authService.resolveJwt(token, req, res)).rejects.toThrow('Unauthorized');
			expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
		});

		it.each([
			// `usedMfa` decides the MFA gate, and a non-empty string is truthy there.
			['usedMfa', { usedMfa: 'false' }],
			// `isEmbed` relaxes the refreshed cookie to SameSite=None.
			['isEmbed', { isEmbed: 'yes' }],
			// `browserId` binds the session to one browser.
			['browserId', { browserId: 0 }],
		])('should throw when %s is present but not its declared type', async (_name, claim) => {
			const token = jwtService.sign(
				'session',
				{ id: person.id, hash: 'mJAYx4Wb7k', ...claim },
				{ expiresIn: '1h' },
			);

			await expect(authService.resolveJwt(token, req, res)).rejects.toThrow('Unauthorized');
			expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
		});

		it('should throw on hijacked tokens', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			const req = mock<AuthenticatedRequest>({
				browserId: 'another-browser',
				method: 'POST',
				baseUrl: '/api',
				route: { path: '/some-endpoint' },
			});
			await expect(authService.resolveJwt(validToken, req, res)).rejects.toThrow('Unauthorized');
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should skip browserId check for GET requests on skip endpoints', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			const req = mock<AuthenticatedRequest>({
				browserId: 'another-browser',
				method: 'GET',
				baseUrl: '/api',
				route: { path: '/chat/sessions' },
			});

			// Mock skipBrowserIdCheckEndpoints to include this endpoint
			(authService as any).skipBrowserIdCheckEndpoints = ['/api/chat/sessions'];

			// Should not throw even though browserId is different
			const result = await authService.resolveJwt(validToken, req, res);
			expect(result).toEqual([person, { usedMfa: false }, authSession]);
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should skip browserId check for GET requests matching a RegExp skip entry', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			// Project-scoped routes resolve :projectId into req.baseUrl, so the
			// skip entry must be a pattern rather than an exact string.
			const req = mock<AuthenticatedRequest>({
				browserId: 'another-browser',
				method: 'GET',
				baseUrl: '/rest/projects/9xbqXk3hZVlVlPsN/agents/v2',
				route: { path: '/:agentId/chat/attachments/:attachmentId' },
			});

			const result = await authService.resolveJwt(validToken, req, res);
			expect(result).toEqual([person, { usedMfa: false }, authSession]);
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should skip browserId check for n8n Chat attachment GET requests', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			const req = mock<AuthenticatedRequest>({
				browserId: 'another-browser',
				method: 'GET',
				baseUrl: '/rest/projects/9xbqXk3hZVlVlPsN/agents/v2',
				route: { path: '/:agentId/n8n-chat/attachments/:attachmentId' },
			});

			const result = await authService.resolveJwt(validToken, req, res);
			expect(result).toEqual([person, { usedMfa: false }, authSession]);
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should skip browserId check for system agent chat attachment GET requests', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			const req = mock<AuthenticatedRequest>({
				browserId: 'another-browser',
				method: 'GET',
				baseUrl: '/rest/agents/system',
				route: { path: '/:agentId/chat/attachments/:attachmentId' },
			});

			const result = await authService.resolveJwt(validToken, req, res);
			expect(result).toEqual([person, { usedMfa: false }, authSession]);
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should not skip browserId check for other system agent routes', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			const req = mock<AuthenticatedRequest>({
				browserId: 'another-browser',
				method: 'GET',
				baseUrl: '/rest/agents/system',
				route: { path: '/:agentId/chat/:threadId/messages' },
			});

			await expect(authService.resolveJwt(validToken, req, res)).rejects.toThrow('Unauthorized');
		});

		it('should not skip browserId check for other project-scoped agent routes', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			const req = mock<AuthenticatedRequest>({
				browserId: 'another-browser',
				method: 'GET',
				baseUrl: '/rest/projects/9xbqXk3hZVlVlPsN/agents/v2',
				route: { path: '/:agentId/chat/:threadId/messages' },
			});

			await expect(authService.resolveJwt(validToken, req, res)).rejects.toThrow('Unauthorized');
		});

		it('should not skip browserId check for POST requests on skip endpoints', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			const req = mock<AuthenticatedRequest>({
				browserId: 'another-browser',
				method: 'POST',
				baseUrl: '/api',
				route: { path: '/chat/sessions' },
			});

			// Mock skipBrowserIdCheckEndpoints to include this endpoint
			(authService as any).skipBrowserIdCheckEndpoints = ['/api/chat/sessions'];

			// Should still throw for POST even on skip endpoint
			await expect(authService.resolveJwt(validToken, req, res)).rejects.toThrow('Unauthorized');
			expect(res.cookie).not.toHaveBeenCalled();
		});

		test.each([
			['no user is found', null],
			['the user is disabled', { ...userData, disabled: true }],
			[
				'user password does not match the one on the token',
				{ ...userData, password: 'something else' },
			],
			[
				'user email does not match the one on the token',
				{ ...userData, email: 'someone@example.com' },
			],
			[
				'user mfa secret does not match the one on the token',
				{ ...userData, mfaEnabled: true, mfaSecret: '123' },
			],
		])('should throw if %s', async (_, data) => {
			personRepository.findByIdWithRole.mockResolvedValueOnce(
				data && Object.assign(mock<Person>(), data),
			);
			await expect(authService.resolveJwt(validToken, req, res)).rejects.toThrow('Unauthorized');
			expect(res.cookie).not.toHaveBeenCalled();
		});

		it('should refresh the cookie before it expires', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			expect(await authService.resolveJwt(validToken, req, res)).toEqual([
				person,
				{ usedMfa: false },
				authSession,
			]);
			expect(res.cookie).not.toHaveBeenCalled();

			vi.advanceTimersByTime(6 * Time.days.toMilliseconds); // 6 Days
			expect(await authService.resolveJwt(validToken, req, res)).toEqual([
				person,
				{ usedMfa: false },
				authSession,
			]);
			expect(res.cookie).toHaveBeenCalledWith('n8n-auth', expect.any(String), {
				httpOnly: true,
				maxAge: 604800000,
				sameSite: 'lax',
				secure: true,
			});

			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			expect(eventService.emit).not.toHaveBeenCalled();
			// EOF Experiment cleanup
			const newToken = res.cookie.mock.calls[0].at(1);
			expect(newToken).not.toBe(validToken);
			expect(await authService.resolveJwt(newToken, req, res)).toEqual([
				person,
				{ usedMfa: false },
				{ token: newToken, expiresAt: new Date('2024-02-14T01:23:45.000Z') },
			]);
			expect((jwt.decode(newToken) as jwt.JwtPayload).browserId).toEqual(
				(jwt.decode(validToken) as jwt.JwtPayload).browserId,
			);
		});

		it('should refresh the cookie only if less than 1/4th of time is left', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			expect(await authService.resolveJwt(validToken, req, res)).toEqual([
				person,
				{ usedMfa: false },
				authSession,
			]);
			expect(res.cookie).not.toHaveBeenCalled();

			vi.advanceTimersByTime(5 * Time.days.toMilliseconds);
			expect(await authService.resolveJwt(validToken, req, res)).toEqual([
				person,
				{ usedMfa: false },
				authSession,
			]);
			expect(res.cookie).not.toHaveBeenCalled();

			vi.advanceTimersByTime(1 * Time.days.toMilliseconds);
			expect(await authService.resolveJwt(validToken, req, res)).toEqual([
				person,
				{ usedMfa: false },
				authSession,
			]);
			expect(res.cookie).toHaveBeenCalled();
		});

		it('should preserve embed cookie attributes when refreshing an embed session', async () => {
			personRepository.findByIdWithRole.mockResolvedValue(person);
			const embedToken = authService.issueJWT(person, false, browserId, true);

			vi.advanceTimersByTime(6 * Time.days.toMilliseconds);
			await authService.resolveJwt(embedToken, req, res);

			expect(res.cookie).toHaveBeenCalledWith('n8n-auth', expect.any(String), {
				httpOnly: true,
				maxAge: 604800000,
				sameSite: 'none',
				secure: true,
			});

			// Experiment cleanup (123_surface_mcp_to_claude_trial_users)
			expect(eventService.emit).not.toHaveBeenCalled();
			// EOF Experiment cleanup
			const refreshedToken = res.cookie.mock.calls[0].at(1);
			const decoded = jwt.decode(refreshedToken) as jwt.JwtPayload;
			expect(decoded.isEmbed).toBe(true);
		});

		it('should not refresh the cookie if jwtRefreshTimeoutHours is set to -1', async () => {
			globalConfig.userManagement.jwtRefreshTimeoutHours = -1;

			personRepository.findByIdWithRole.mockResolvedValue(person);
			expect(await authService.resolveJwt(validToken, req, res)).toEqual([
				person,
				{ usedMfa: false },
				authSession,
			]);
			expect(res.cookie).not.toHaveBeenCalled();

			vi.advanceTimersByTime(6 * Time.days.toMilliseconds); // 6 Days
			expect(await authService.resolveJwt(validToken, req, res)).toEqual([
				person,
				{ usedMfa: false },
				authSession,
			]);
			expect(res.cookie).not.toHaveBeenCalled();
		});
	});

	describe('generatePasswordResetUrl', () => {
		it('should generate a valid url', () => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.instance');
			const url = authService.generatePasswordResetUrl(person);
			expect(url).toEqual(
				'https://n8n.instance/change-password?token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMiLCJoYXNoIjoibUpBWXg0V2I3ayIsImlhdCI6MTcwNjc1MDYyNSwiZXhwIjoxNzA2NzUxODI1LCJhdWQiOiJuOG4tcGFzc3dvcmQtcmVzZXQifQ.zUcoIN2QmmzU0EAT0QfEosnud3Q-bDf_tmIuXCZU_CE&mfaEnabled=false',
			);
		});
	});

	describe('generatePasswordResetToken', () => {
		it('should generate valid password-reset tokens', () => {
			const token = authService.generatePasswordResetToken(person);

			const decoded = jwt.decode(token) as jwt.JwtPayload;

			if (!decoded.exp) expect.fail('Token does not contain expiry');
			if (!decoded.iat) expect.fail('Token does not contain issued-at');

			expect(decoded.sub).toEqual(person.id);
			expect(decoded.exp - decoded.iat).toEqual(1200); // Expires in 20 minutes
			expect(decoded.hash).toEqual('mJAYx4Wb7k');
		});
	});

	describe('resolvePasswordResetToken', () => {
		const expectTokenNotLogged = (token: string) => {
			const allLogCalls = [
				...logger.debug.mock.calls,
				...logger.info.mock.calls,
				...logger.warn.mock.calls,
				...logger.error.mock.calls,
			];
			for (const call of allLogCalls) {
				const serialized = JSON.stringify(call);
				expect(serialized).not.toContain(token);
			}
		};

		it('should not return a user if the token in invalid', async () => {
			const resolvedUser = await authService.resolvePasswordResetToken('invalid-token');
			expect(resolvedUser).toBeUndefined();
		});

		it('should not return a user if the token in expired', async () => {
			const token = authService.generatePasswordResetToken(person, '-1h');

			const resolvedUser = await authService.resolvePasswordResetToken(token);
			expect(resolvedUser).toBeUndefined();
		});

		it('should not return a user if the user does not exist in the DB', async () => {
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(null);
			const token = authService.generatePasswordResetToken(person);

			const resolvedUser = await authService.resolvePasswordResetToken(token);
			expect(resolvedUser).toBeUndefined();
		});

		it('should not return a user if the password sha does not match', async () => {
			const token = authService.generatePasswordResetToken(person);
			const updatedUser = Object.create(person);
			updatedUser.password = 'something-else';
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(updatedUser);

			const resolvedUser = await authService.resolvePasswordResetToken(token);
			expect(resolvedUser).toBeUndefined();
		});

		it('should not return the user if all checks pass', async () => {
			const token = authService.generatePasswordResetToken(person);
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(person);

			const resolvedUser = await authService.resolvePasswordResetToken(token);
			expect(resolvedUser).toEqual(person);
		});

		it('should not include the raw token in any log entry when the token is malformed', async () => {
			const malformedToken = 'this-is-not-a-valid-jwt';

			await authService.resolvePasswordResetToken(malformedToken);

			expectTokenNotLogged(malformedToken);
		});

		it('should not include the raw token in any log entry when the token is expired', async () => {
			const expiredToken = authService.generatePasswordResetToken(person, '-1h');

			await authService.resolvePasswordResetToken(expiredToken);

			expectTokenNotLogged(expiredToken);
		});

		it('should not include the raw token in any log entry when the referenced user is missing', async () => {
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(null);
			const validToken = authService.generatePasswordResetToken(person);

			await authService.resolvePasswordResetToken(validToken);

			expectTokenNotLogged(validToken);
		});
	});

	describe('email change token', () => {
		const newEmail = 'new@example.com';
		const tokenFromUrl = (url: string) => new URL(url).searchParams.get('token') ?? '';

		beforeEach(() => {
			urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.instance');
		});

		it('should resolve a token it generated', async () => {
			const token = tokenFromUrl(authService.generateEmailChangeUrl(person, newEmail));
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(person);

			const resolved = await authService.resolveEmailChangeToken(token);

			expect(resolved).toEqual({ person, newEmail });
		});

		it('should not resolve a password-reset token as an email change token', async () => {
			const passwordResetToken = authService.generatePasswordResetToken(person);
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(person);

			const resolved = await authService.resolveEmailChangeToken(passwordResetToken);

			expect(resolved).toBeUndefined();
		});

		it('should not resolve after the current email changed', async () => {
			const token = tokenFromUrl(authService.generateEmailChangeUrl(person, newEmail));
			const personWithChangedEmail = Object.assign(mockPerson(), {
				email: 'already-changed@example.com',
			});
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(personWithChangedEmail);

			const resolved = await authService.resolveEmailChangeToken(token);

			expect(resolved).toBeUndefined();
		});

		it('should not resolve an expired token', async () => {
			const token = tokenFromUrl(authService.generateEmailChangeUrl(person, newEmail));
			vi.setSystemTime(new Date(now.getTime() + 21 * 60 * 1000));

			const resolved = await authService.resolveEmailChangeToken(token);

			expect(resolved).toBeUndefined();
		});

		it('should not resolve when no person has the token subject', async () => {
			const token = tokenFromUrl(authService.generateEmailChangeUrl(person, newEmail));
			personRepository.findByIdWithAuthIdentities.mockResolvedValueOnce(null);

			const resolved = await authService.resolveEmailChangeToken(token);

			expect(resolved).toBeUndefined();
		});

		it('should not resolve a malformed token', async () => {
			const resolved = await authService.resolveEmailChangeToken('not-a-jwt');

			expect(resolved).toBeUndefined();
		});
	});

	describe('invalidateToken', () => {
		const req = mock<AuthenticatedRequest>({
			cookies: {
				[AUTH_COOKIE_NAME]: validToken,
			},
		});

		it('should invalidate the token', async () => {
			await authService.invalidateToken(req);

			expect(invalidAuthTokenRepository.insertToken).toHaveBeenCalledWith(
				validToken,
				new Date('2024-02-08T01:23:45.000Z'),
				{},
			);
		});
	});

	describe('clearCookie', () => {
		it('should clear the session cookie', () => {
			const res = mock<Response>();

			authService.clearCookie(res);

			expect(res.clearCookie).toHaveBeenCalledWith(AUTH_COOKIE_NAME);
			// The form page cookies are not clearable from here: their names embed the
			// workflow/execution they were minted for, unknown to this response.
			expect(res.clearCookie).toHaveBeenCalledTimes(1);
		});
	});

	describe('getCookieToken', () => {
		it('should return token from cookies', () => {
			const req = mock<AuthenticatedRequest>({
				cookies: { [AUTH_COOKIE_NAME]: 'test-token-123' },
			});

			const token = authService.getCookieToken(req);

			expect(token).toBe('test-token-123');
		});

		it('should return undefined when cookie not present', () => {
			const req = {
				cookies: {},
			} as AuthenticatedRequest;

			const token = authService.getCookieToken(req);

			expect(token).toBeUndefined();
		});
	});

	describe('getBrowserId', () => {
		it('should return browserId from request', () => {
			const req = mock<AuthenticatedRequest>({
				browserId: 'browser-123',
			});

			const browserId = authService.getBrowserId(req);

			expect(browserId).toBe('browser-123');
		});
	});

	describe('getMethod', () => {
		it('should return HTTP method from request', () => {
			const req = mock<AuthenticatedRequest>({
				method: 'POST',
			});

			const method = authService.getMethod(req);

			expect(method).toBe('POST');
		});
	});

	describe('getEndpoint', () => {
		it('should return full endpoint path when route is present', () => {
			const req = mock<AuthenticatedRequest>({
				baseUrl: '/api',
				route: { path: '/chat/message' },
			});

			const endpoint = authService.getEndpoint(req);

			expect(endpoint).toBe('/api/chat/message');
		});

		it('should return baseUrl when route is not present', () => {
			const req = mock<AuthenticatedRequest>({
				baseUrl: '/api',
				route: undefined,
			});

			const endpoint = authService.getEndpoint(req);

			expect(endpoint).toBe('/api');
		});
	});

	describe('validateCookieToken', () => {
		beforeEach(() => {
			vi.resetAllMocks();
		});

		it('should resolve with the user for a valid token', async () => {
			const token = authService.issueJWT(person, false, browserId);
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			personRepository.findByIdWithRole.mockResolvedValue(person);

			await expect(authService.validateCookieToken(token)).resolves.toBe(person);
			expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalledWith(token, {});
			expect(personRepository.findByIdWithRole).toHaveBeenCalled();
		});

		it('should throw when token has been revoked', async () => {
			const token = authService.issueJWT(person, false, browserId);
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(true);

			await expect(authService.validateCookieToken(token)).rejects.toThrow('Unauthorized');
			expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
		});

		it('should throw when token is malformed', async () => {
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);

			await expect(authService.validateCookieToken('fake-value')).rejects.toThrow('jwt malformed');
		});

		it('should throw when token is expired', async () => {
			const token = authService.issueJWT(person, false, browserId);
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			vi.advanceTimersByTime(365 * Time.days.toMilliseconds);

			await expect(authService.validateCookieToken(token)).rejects.toThrow('jwt expired');
		});

		it('should throw when user is disabled', async () => {
			const token = authService.issueJWT(person, false, browserId);
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			personRepository.findByIdWithRole.mockResolvedValue(mockPerson({ disabled: true }));

			await expect(authService.validateCookieToken(token)).rejects.toThrow('Unauthorized');
		});

		it('should throw when user no longer exists', async () => {
			const token = authService.issueJWT(person, false, browserId);
			invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
			personRepository.findByIdWithRole.mockResolvedValue(null);

			await expect(authService.validateCookieToken(token)).rejects.toThrow('Unauthorized');
		});
	});

	describe('authenticateUserBasedOnToken', () => {
		const method = 'POST';
		const endpoint = '/api/users';

		beforeEach(() => {
			vi.resetAllMocks();
		});

		describe('successful authentication', () => {
			it('should authenticate successfully when MFA was used', async () => {
				// Generate a fresh token with MFA
				const tokenWithMfa = authService.issueJWT(person, true, browserId);

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);

				const result = await authService.authenticateUserBasedOnToken(
					tokenWithMfa,
					method,
					endpoint,
					browserId,
				);

				expect(result).toEqual(person);
				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalledWith(tokenWithMfa, {});
				expect(personRepository.findByIdWithRole).toHaveBeenCalled();
			});

			it('should authenticate successfully when MFA not enforced and user has no MFA', async () => {
				// Generate a fresh token without MFA
				const tokenWithoutMfa = authService.issueJWT(person, false, browserId);

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);
				mfaService.isMFAEnforced.mockResolvedValue(false);

				const result = await authService.authenticateUserBasedOnToken(
					tokenWithoutMfa,
					method,
					endpoint,
					browserId,
				);

				expect(result).toEqual(person);
				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalledWith(tokenWithoutMfa, {});
				expect(personRepository.findByIdWithRole).toHaveBeenCalled();
				expect(mfaService.isMFAEnforced).toHaveBeenCalled();
			});

			it('should authenticate successfully without browserId on skip endpoints with GET', async () => {
				// Generate token without browserId
				const tokenNoBrowser = authService.issueJWT(person, false, undefined);

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);
				mfaService.isMFAEnforced.mockResolvedValue(false);

				const skipEndpoint = '/rest/push';
				const result = await authService.authenticateUserBasedOnToken(
					tokenNoBrowser,
					'GET',
					skipEndpoint,
					undefined,
				);

				expect(result).toEqual(person);
			});
		});

		describe('token validation failures', () => {
			it('should throw when token is in invalid token repository', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(true);

				await expect(
					authService.authenticateUserBasedOnToken(token, method, endpoint, browserId),
				).rejects.toThrow('Unauthorized');

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalledWith(token, {});
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
			});

			it('should throw when JWT is expired', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				vi.advanceTimersByTime(365 * Time.days.toMilliseconds);

				await expect(
					authService.authenticateUserBasedOnToken(token, method, endpoint, browserId),
				).rejects.toThrow('jwt expired');

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
			});

			it('should throw when JWT is malformed', async () => {
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);

				await expect(
					authService.authenticateUserBasedOnToken('invalid-token', method, endpoint, browserId),
				).rejects.toThrow('jwt malformed');

				expect(invalidAuthTokenRepository.existsByToken).toHaveBeenCalled();
			});

			it('should throw when user is not found', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(null);

				await expect(
					authService.authenticateUserBasedOnToken(token, method, endpoint, browserId),
				).rejects.toThrow('Unauthorized');

				expect(personRepository.findByIdWithRole).toHaveBeenCalled();
			});

			it('should throw when user is disabled', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(mockPerson({ disabled: true }));

				await expect(
					authService.authenticateUserBasedOnToken(token, method, endpoint, browserId),
				).rejects.toThrow('Unauthorized');
			});

			it('should throw when user password has changed', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(
					mockPerson({ password: 'newPasswordHash' }),
				);

				await expect(
					authService.authenticateUserBasedOnToken(token, method, endpoint, browserId),
				).rejects.toThrow('Unauthorized');
			});
		});

		describe('browserId validation', () => {
			it('should throw when browserId does not match', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);

				await expect(
					authService.authenticateUserBasedOnToken(token, method, endpoint, 'different-browser-id'),
				).rejects.toThrow('Unauthorized');
			});

			it('should throw when browserId is missing but required', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);

				await expect(
					authService.authenticateUserBasedOnToken(token, method, endpoint, undefined),
				).rejects.toThrow('Unauthorized');
			});

			it('should not throw when browserId check is skipped for GET on skip endpoints', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);
				mfaService.isMFAEnforced.mockResolvedValue(false);

				// Use an endpoint that's definitely in the skip list
				const skipEndpoint = '/types/nodes.json';
				const result = await authService.authenticateUserBasedOnToken(
					token,
					'GET',
					skipEndpoint,
					'different-browser-id',
				);

				expect(result).toEqual(person);
			});

			it('should throw when browserId check is not skipped for POST on skip endpoints', async () => {
				const token = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);

				const skipEndpoint = '/rest/push';
				await expect(
					authService.authenticateUserBasedOnToken(
						token,
						'POST',
						skipEndpoint,
						'different-browser-id',
					),
				).rejects.toThrow('Unauthorized');
			});
		});

		describe('MFA validation', () => {
			it('should throw when MFA is enforced and user has MFA enabled but did not use it', async () => {
				const personWithMfa = mock<Person>({
					...userData,
					mfaEnabled: true,
					mfaSecret: 'secret',
				});
				// Need to generate a token for this user to make the hash match
				const tokenForMfaUser = authService.issueJWT(personWithMfa, false, browserId);

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(personWithMfa);
				mfaService.isMFAEnforced.mockResolvedValue(true);

				await expect(
					authService.authenticateUserBasedOnToken(tokenForMfaUser, method, endpoint, browserId),
				).rejects.toThrow('Unauthorized');

				expect(mfaService.isMFAEnforced).toHaveBeenCalled();
			});

			it('should throw when MFA is enforced, user has no MFA, and token did not use MFA', async () => {
				// Generate token without MFA
				const tokenWithoutMfa = authService.issueJWT(person, false, browserId);

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person); // user has mfaEnabled: false
				mfaService.isMFAEnforced.mockResolvedValue(true);

				await expect(
					authService.authenticateUserBasedOnToken(tokenWithoutMfa, method, endpoint, browserId),
				).rejects.toThrow('Unauthorized');

				expect(mfaService.isMFAEnforced).toHaveBeenCalled();
			});

			it('should throw when MFA is not enforced but user has MFA enabled and did not use it', async () => {
				const personWithMfa = mock<Person>({
					...userData,
					mfaEnabled: true,
					mfaSecret: 'secret',
				});
				// Need to generate a token for this user to make the hash match
				const tokenForMfaUser = authService.issueJWT(personWithMfa, false, browserId);

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(personWithMfa);
				mfaService.isMFAEnforced.mockResolvedValue(false);

				await expect(
					authService.authenticateUserBasedOnToken(tokenForMfaUser, method, endpoint, browserId),
				).rejects.toThrow('Unauthorized');

				expect(mfaService.isMFAEnforced).toHaveBeenCalled();
			});

			it('should succeed when MFA is enforced, user has MFA enabled, and used it', async () => {
				const personWithMfa = mock<Person>({
					...userData,
					mfaEnabled: true,
					mfaSecret: 'secret',
				});
				// Need to generate a token with MFA for this user
				const tokenForMfaUser = authService.issueJWT(personWithMfa, true, browserId);

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(personWithMfa);
				mfaService.isMFAEnforced.mockResolvedValue(true);

				const result = await authService.authenticateUserBasedOnToken(
					tokenForMfaUser,
					method,
					endpoint,
					browserId,
				);

				expect(result).toEqual(personWithMfa);
				// MFA enforcement check is skipped when usedMfa is true
				expect(mfaService.isMFAEnforced).not.toHaveBeenCalled();
			});
		});

		describe('edge cases', () => {
			it('should handle token with missing usedMfa field as false', async () => {
				// Generate fresh token - usedMfa field defaults to false when not explicitly set
				const tokenWithoutMfa = authService.issueJWT(person, false, browserId);

				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);
				mfaService.isMFAEnforced.mockResolvedValue(false);

				const result = await authService.authenticateUserBasedOnToken(
					tokenWithoutMfa,
					method,
					endpoint,
					browserId,
				);

				expect(result).toEqual(person);
				expect(mfaService.isMFAEnforced).toHaveBeenCalled();
			});

			it('should handle token without browserId successfully', async () => {
				// Token without browserId field
				const tokenWithoutBrowserId = authService.issueJWT(person, false, undefined);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);
				mfaService.isMFAEnforced.mockResolvedValue(false);

				const result = await authService.authenticateUserBasedOnToken(
					tokenWithoutBrowserId,
					method,
					endpoint,
					undefined,
				);

				expect(result).toEqual(person);
			});
		});
	});

	describe('authenticateUserByCookie', () => {
		beforeEach(() => {
			vi.resetAllMocks();
		});

		describe('token validation failures', () => {
			it('should throw when token is blocklisted', async () => {
				const token = authService.issueJWT(person, true, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(true);

				await expect(authService.authenticateUserByCookie(token)).rejects.toThrow('Unauthorized');
				expect(personRepository.findByIdWithRole).not.toHaveBeenCalled();
			});

			it('should throw when JWT is expired', async () => {
				const token = authService.issueJWT(person, true, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				vi.advanceTimersByTime(365 * Time.days.toMilliseconds);

				await expect(authService.authenticateUserByCookie(token)).rejects.toThrow('jwt expired');
			});

			it('should throw when JWT is malformed', async () => {
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);

				await expect(authService.authenticateUserByCookie('not-a-jwt')).rejects.toThrow(
					'jwt malformed',
				);
			});

			it('should throw when user is not found', async () => {
				const token = authService.issueJWT(person, true, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(null);

				await expect(authService.authenticateUserByCookie(token)).rejects.toThrow('Unauthorized');
			});

			it('should throw when user is disabled', async () => {
				const token = authService.issueJWT(person, true, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(mockPerson({ disabled: true }));

				await expect(authService.authenticateUserByCookie(token)).rejects.toThrow('Unauthorized');
			});

			it('should throw when user password hash changed', async () => {
				const token = authService.issueJWT(person, true, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(
					mockPerson({ password: 'newPasswordHash' }),
				);

				await expect(authService.authenticateUserByCookie(token)).rejects.toThrow('Unauthorized');
			});
		});

		describe('MFA gate', () => {
			it('should throw when MFA is enforced and token was issued without MFA', async () => {
				const tokenWithoutMfa = authService.issueJWT(person, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(person);
				mfaService.isMFAEnforced.mockResolvedValue(true);

				await expect(authService.authenticateUserByCookie(tokenWithoutMfa)).rejects.toThrow(
					'Unauthorized',
				);
			});

			it('should throw when user has MFA enabled and token was issued without MFA', async () => {
				const personWithMfa = mock<Person>({
					...userData,
					mfaEnabled: true,
					mfaSecret: 'secret',
				});
				const tokenForMfaUser = authService.issueJWT(personWithMfa, false, browserId);
				invalidAuthTokenRepository.existsByToken.mockResolvedValue(false);
				personRepository.findByIdWithRole.mockResolvedValue(personWithMfa);
				mfaService.isMFAEnforced.mockResolvedValue(false);

				await expect(authService.authenticateUserByCookie(tokenForMfaUser)).rejects.toThrow(
					'Unauthorized',
				);
			});
		});
	});
});
