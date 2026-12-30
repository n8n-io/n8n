import {
	WorkflowConfigurationError,
	type ICredentialDataDecryptedObject,
	type INode,
	type IWebhookFunctions,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ChatTriggerAuthorizationError } from '../error';
import {
	establishChatSessionIdentity,
	handleChatTokenRefresh,
	resolveInnerFrameIdentity,
	validateAuth,
} from '../GenericFunctions';

describe('validateAuth', () => {
	const mockContext = mock<IWebhookFunctions>();
	/** The n8n user every successful `n8nUserAuth` leg below resolves to. */
	const authedUser = {
		id: 'user-1',
		email: 'user@example.com',
		firstName: 'Test',
		lastName: 'User',
	};

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('authentication = none', () => {
		it('should pass without error, and identify nobody', async () => {
			mockContext.getNodeParameter.calledWith('authentication').mockReturnValue('none');

			await expect(validateAuth(mockContext)).resolves.toBeUndefined();
		});
	});

	describe('authentication = basicAuth', () => {
		beforeEach(() => {
			mockContext.getNodeParameter.calledWith('authentication').mockReturnValue('basicAuth');
		});

		it('should throw 500 when credentials are not defined', async () => {
			mockContext.getCredentials.mockRejectedValue(new Error('No credentials'));

			await expect(validateAuth(mockContext)).rejects.toThrow(ChatTriggerAuthorizationError);
			await expect(validateAuth(mockContext)).rejects.toMatchObject({
				responseCode: 500,
			});
		});

		it('should throw 401 when no auth header is provided', async () => {
			mockContext.getCredentials.mockResolvedValue({
				user: 'admin',
				password: 'secret',
			} as ICredentialDataDecryptedObject);
			mockContext.getRequestObject.mockReturnValue({
				headers: {},
			} as never);

			await expect(validateAuth(mockContext)).rejects.toThrow(ChatTriggerAuthorizationError);
			await expect(validateAuth(mockContext)).rejects.toMatchObject({
				responseCode: 401,
			});
		});

		it('should throw 403 when credentials are wrong', async () => {
			mockContext.getCredentials.mockResolvedValue({
				user: 'admin',
				password: 'secret',
			} as ICredentialDataDecryptedObject);
			mockContext.getRequestObject.mockReturnValue({
				headers: {
					authorization: 'Basic ' + Buffer.from('admin:wrong').toString('base64'),
				},
			} as never);

			await expect(validateAuth(mockContext)).rejects.toThrow(ChatTriggerAuthorizationError);
			await expect(validateAuth(mockContext)).rejects.toMatchObject({
				responseCode: 403,
			});
		});

		it('should pass with correct credentials, and identify nobody', async () => {
			mockContext.getCredentials.mockResolvedValue({
				user: 'admin',
				password: 'secret',
			} as ICredentialDataDecryptedObject);
			mockContext.getRequestObject.mockReturnValue({
				headers: {
					authorization: 'Basic ' + Buffer.from('admin:secret').toString('base64'),
				},
			} as never);

			await expect(validateAuth(mockContext)).resolves.toBeUndefined();
		});
	});

	describe('authentication = n8nUserAuth', () => {
		beforeEach(() => {
			mockContext.getNodeParameter.calledWith('authentication').mockReturnValue('n8nUserAuth');
		});

		it('should skip validation for the setup webhook in hostedChat mode, and identify nobody', async () => {
			mockContext.getNodeParameter.calledWith('mode', 'hostedChat').mockReturnValue('hostedChat');
			mockContext.getWebhookName.mockReturnValue('setup');
			mockContext.getHeaderData.mockReturnValue({});

			await expect(validateAuth(mockContext)).resolves.toBeUndefined();
		});

		it('should require the n8n-auth cookie for the setup webhook in webhook mode', async () => {
			mockContext.getNodeParameter.calledWith('mode', 'hostedChat').mockReturnValue('webhook');
			mockContext.getWebhookName.mockReturnValue('setup');
			mockContext.getHeaderData.mockReturnValue({});

			await expect(validateAuth(mockContext)).rejects.toMatchObject({
				responseCode: 401,
				message: 'User not authenticated!',
			});
		});

		it('should throw 401 when no n8n-auth cookie is present', async () => {
			mockContext.getWebhookName.mockReturnValue('default');
			mockContext.getHeaderData.mockReturnValue({});

			await expect(validateAuth(mockContext)).rejects.toThrow(ChatTriggerAuthorizationError);
			await expect(validateAuth(mockContext)).rejects.toMatchObject({
				responseCode: 401,
				message: 'User not authenticated!',
			});
		});

		it('should throw 401 when cookie has a fake/invalid token', async () => {
			mockContext.getWebhookName.mockReturnValue('default');
			mockContext.getHeaderData.mockReturnValue({
				cookie: 'n8n-auth=anything',
			});
			mockContext.validateCookieAuth.mockRejectedValue(new Error('Unauthorized'));

			await expect(validateAuth(mockContext)).rejects.toThrow(ChatTriggerAuthorizationError);
			await expect(validateAuth(mockContext)).rejects.toMatchObject({
				responseCode: 401,
				message: 'Invalid authentication token',
			});
		});

		it('should throw 401 when validateCookieAuth rejects (revoked token)', async () => {
			mockContext.getWebhookName.mockReturnValue('default');
			mockContext.getHeaderData.mockReturnValue({
				cookie: 'n8n-auth=some.revoked.token',
			});
			mockContext.validateCookieAuth.mockRejectedValue(new Error('Unauthorized'));

			await expect(validateAuth(mockContext)).rejects.toThrow(ChatTriggerAuthorizationError);
			await expect(validateAuth(mockContext)).rejects.toMatchObject({
				responseCode: 401,
				message: 'Invalid authentication token',
			});
		});

		it('should pass with a valid token', async () => {
			mockContext.getWebhookName.mockReturnValue('default');
			mockContext.getHeaderData.mockReturnValue({
				cookie: 'n8n-auth=valid.jwt.token',
			});
			mockContext.validateCookieAuth.mockResolvedValue(authedUser);

			await expect(validateAuth(mockContext)).resolves.toEqual(authedUser);
			expect(mockContext.validateCookieAuth).toHaveBeenCalledWith('valid.jwt.token');
		});

		it('should pass when cookie has other cookies alongside n8n-auth', async () => {
			mockContext.getWebhookName.mockReturnValue('default');
			mockContext.getHeaderData.mockReturnValue({
				cookie: 'other=value; n8n-auth=valid.jwt.token; another=thing',
			});
			mockContext.validateCookieAuth.mockResolvedValue(authedUser);

			await expect(validateAuth(mockContext)).resolves.toEqual(authedUser);
			expect(mockContext.validateCookieAuth).toHaveBeenCalledWith('valid.jwt.token');
		});

		// Messages sent from the sandboxed chat frame can't carry the session cookie:
		// the document has no origin, so `SameSite=Lax` never sends it. The frame
		// carries an AS-issued token instead, verified — and used to seed the run's
		// identity — through the shared trigger-identity pipeline.
		describe('x-auth-token from the sandboxed frame', () => {
			const resourceUrl = 'http://localhost:5678/webhook/abc/chat';

			beforeEach(() => {
				mockContext.getWebhookName.mockReturnValue('default');
				mockContext.getNodeParameter.calledWith('mode', 'hostedChat').mockReturnValue('hostedChat');
				mockContext.getWebhookResourceUrl.mockReturnValue(resourceUrl);
			});

			it('establishes the trigger identity and passes for a valid token', async () => {
				mockContext.getHeaderData.mockReturnValue({ 'x-auth-token': 'as-token' });
				mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user: authedUser });

				await expect(validateAuth(mockContext)).resolves.toEqual(authedUser);

				expect(mockContext.validateN8nOAuth2Token).toHaveBeenCalledWith('as-token', resourceUrl);
				expect(mockContext.establishTriggerIdentity).toHaveBeenCalledWith(
					'as-token',
					resourceUrl,
					authedUser.id,
				);
				expect(mockContext.validateCookieAuth).not.toHaveBeenCalled();
			});

			it('should throw 401 for a token the AS rejects', async () => {
				mockContext.getHeaderData.mockReturnValue({ 'x-auth-token': 'not-a-token' });
				mockContext.validateN8nOAuth2Token.mockResolvedValue({
					valid: false,
					reason: 'invalid_token',
				});

				await expect(validateAuth(mockContext)).rejects.toMatchObject({
					responseCode: 401,
					message: 'Invalid authentication token',
				});
				expect(mockContext.establishTriggerIdentity).not.toHaveBeenCalled();
			});

			it('carries the challenge that names the resource metadata on the 401', async () => {
				mockContext.getHeaderData.mockReturnValue({ 'x-auth-token': 'not-a-token' });
				mockContext.validateN8nOAuth2Token.mockResolvedValue({
					valid: false,
					reason: 'invalid_token',
					challenge: 'Bearer resource_metadata="https://n8n.example/.well-known/x"',
				});

				await expect(validateAuth(mockContext)).rejects.toMatchObject({
					responseCode: 401,
					challenge: 'Bearer resource_metadata="https://n8n.example/.well-known/x"',
				});
			});

			it('names the resource metadata on the 401 when the frame sends no token and no session cookie', async () => {
				mockContext.getHeaderData.mockReturnValue({});
				mockContext.validateN8nOAuth2Token.mockResolvedValue({
					valid: false,
					reason: 'invalid_token',
					challenge: 'Bearer resource_metadata="https://n8n.example/.well-known/x"',
				});

				await expect(validateAuth(mockContext)).rejects.toMatchObject({
					responseCode: 401,
					message: 'User not authenticated!',
					challenge: 'Bearer resource_metadata="https://n8n.example/.well-known/x"',
				});
				expect(mockContext.validateN8nOAuth2Token).toHaveBeenCalledWith('', resourceUrl);
			});

			it('names the resource metadata on the 401 when the frame sends no token and the session cookie is rejected', async () => {
				mockContext.getHeaderData.mockReturnValue({ cookie: 'n8n-auth=anything' });
				mockContext.validateCookieAuth.mockRejectedValue(new Error('Unauthorized'));
				mockContext.validateN8nOAuth2Token.mockResolvedValue({
					valid: false,
					reason: 'invalid_token',
					challenge: 'Bearer resource_metadata="https://n8n.example/.well-known/x"',
				});

				await expect(validateAuth(mockContext)).rejects.toMatchObject({
					responseCode: 401,
					message: 'Invalid authentication token',
					challenge: 'Bearer resource_metadata="https://n8n.example/.well-known/x"',
				});
			});

			it('keeps the 401 without a challenge when the challenge lookup fails', async () => {
				mockContext.getHeaderData.mockReturnValue({});
				mockContext.validateN8nOAuth2Token.mockRejectedValue(new Error('no sources'));

				await expect(validateAuth(mockContext)).rejects.toMatchObject({
					responseCode: 401,
					message: 'User not authenticated!',
					challenge: undefined,
				});
			});

			it('should throw 401 when the resource URL cannot be resolved', async () => {
				mockContext.getHeaderData.mockReturnValue({ 'x-auth-token': 'as-token' });
				mockContext.getWebhookResourceUrl.mockReturnValue(undefined);

				await expect(validateAuth(mockContext)).rejects.toMatchObject({
					responseCode: 401,
					message: 'Invalid authentication token',
				});
				expect(mockContext.validateN8nOAuth2Token).not.toHaveBeenCalled();
			});

			// Embedded (`webhook`) mode has no page to mint or carry this token, so a
			// call to it must keep working the same way it always has (the plain
			// session-cookie check) even if a hostedChat-minted token is replayed —
			// e.g. after switching a node's mode from hostedChat to webhook.
			it('falls back to the cookie check when mode is webhook, even with a valid token', async () => {
				mockContext.getNodeParameter.calledWith('mode', 'hostedChat').mockReturnValue('webhook');
				mockContext.getHeaderData.mockReturnValue({
					'x-auth-token': 'as-token',
				});

				await expect(validateAuth(mockContext)).rejects.toMatchObject({
					responseCode: 401,
					message: 'User not authenticated!',
				});
				expect(mockContext.validateN8nOAuth2Token).not.toHaveBeenCalled();
			});

			it('still passes via the cookie check in webhook mode when a valid token is also present', async () => {
				mockContext.getNodeParameter.calledWith('mode', 'hostedChat').mockReturnValue('webhook');
				mockContext.getHeaderData.mockReturnValue({
					'x-auth-token': 'as-token',
					cookie: 'n8n-auth=valid.jwt.token',
				});
				mockContext.validateCookieAuth.mockResolvedValue(authedUser);

				await expect(validateAuth(mockContext)).resolves.toEqual(authedUser);
				expect(mockContext.validateCookieAuth).toHaveBeenCalledWith('valid.jwt.token');
			});
		});
	});

	describe('unsupported authentication modes', () => {
		it.each(['unsupportedMode', 'BasicAuth'])(
			'should throw 500 for unsupported authentication mode "%s"',
			async (authentication) => {
				mockContext.getNodeParameter.calledWith('authentication').mockReturnValue(authentication);
				mockContext.getCredentials.mockResolvedValue({
					user: 'admin',
					password: 'secret',
				} as ICredentialDataDecryptedObject);
				mockContext.getRequestObject.mockReturnValue({
					headers: {},
				} as never);
				mockContext.getHeaderData.mockReturnValue({});

				const authCheck = validateAuth(mockContext);

				await expect(authCheck).rejects.toThrow(ChatTriggerAuthorizationError);
				await expect(authCheck).rejects.toMatchObject({
					responseCode: 500,
					message: 'Unsupported authentication method!',
				});
			},
		);

		it.each([
			['empty string', ''],
			['null', null],
			['undefined', undefined],
		])('should throw 500 for non-matching authentication value (%s)', async (_label, value) => {
			mockContext.getNodeParameter.calledWith('authentication').mockReturnValue(value as never);
			mockContext.getRequestObject.mockReturnValue({
				headers: {},
			} as never);
			mockContext.getHeaderData.mockReturnValue({});

			const authCheck = validateAuth(mockContext);

			await expect(authCheck).rejects.toThrow(ChatTriggerAuthorizationError);
			await expect(authCheck).rejects.toMatchObject({
				responseCode: 500,
				message: 'Unsupported authentication method!',
			});
		});
	});
});

describe('establishChatSessionIdentity', () => {
	const mockContext = mock<IWebhookFunctions>();
	const resourceUrl = 'http://localhost:5678/webhook/abc/chat';
	const user = {
		id: 'user-1',
		email: 'visitor@example.com',
		firstName: 'Vi',
		lastName: 'Sitor',
	};

	const mockRes = () => {
		const res = {
			status: vi.fn().mockReturnThis(),
			send: vi.fn().mockReturnThis(),
			json: vi.fn().mockReturnThis(),
			end: vi.fn().mockReturnThis(),
			writeHead: vi.fn().mockReturnThis(),
			setHeader: vi.fn().mockReturnThis(),
			cookie: vi.fn().mockReturnThis(),
			clearCookie: vi.fn().mockReturnThis(),
		};
		return res as never;
	};

	/** The payload the one-hop cookie carries, percent-encoded as a browser sends it. */
	const oauthCookie = (token: string, expiresAt: number) =>
		`n8n-chat-oauth=${encodeURIComponent(JSON.stringify({ t: token, e: expiresAt }))}`;

	beforeEach(() => {
		vi.clearAllMocks();
		mockContext.getResponseObject.mockReturnValue(mockRes());
		mockContext.logger = { warn: vi.fn() } as never;
		// Default: no current n8n session to compare a cached grant against, so tests
		// that don't care about the session-mismatch check keep their prior behaviour
		// regardless of what an earlier test left on this mock.
		mockContext.getHeaderData.mockReturnValue({});
	});

	it('starts the AS flow on a fresh request with no cookie', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: {},
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.beginN8nOAuth2Flow.mockResolvedValue('https://as.example.com/authorize');

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.beginN8nOAuth2Flow).toHaveBeenCalledWith(resourceUrl);
		expect(mockContext.getResponseObject().writeHead).toHaveBeenCalledWith(302, {
			Location: 'https://as.example.com/authorize',
		});
	});

	it('passes a configuration error of the flow start to the visitor, and hides other errors', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: {},
			originalUrl: '/webhook/abc/chat',
		} as never);
		const shown = new WorkflowConfigurationError(mock<INode>(), 'SSO is not available');
		mockContext.beginN8nOAuth2Flow.mockRejectedValueOnce(shown);

		await expect(establishChatSessionIdentity(mockContext, resourceUrl)).rejects.toBe(shown);

		mockContext.beginN8nOAuth2Flow.mockRejectedValueOnce(new Error('Unknown trusted source: x'));

		await expect(establishChatSessionIdentity(mockContext, resourceUrl)).rejects.toThrow(
			'Chat OAuth2 flow failed',
		);
	});

	it('completes the AS callback, hands both cookies off, and redirects to the clean shell URL', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: { code: 'auth-code', state: 'flow-state' },
			headers: {},
			originalUrl: '/webhook/abc/chat?code=auth-code&state=flow-state',
		} as never);
		mockContext.completeN8nOAuth2Flow.mockResolvedValue({
			valid: true,
			token: 'as-token',
			refreshToken: 'refresh-token',
			expiresIn: 3600,
			user,
		});

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.completeN8nOAuth2Flow).toHaveBeenCalledWith('auth-code', 'flow-state');
		expect(mockContext.getResponseObject().cookie).toHaveBeenCalledWith(
			'n8n-chat-oauth',
			expect.stringContaining('as-token'),
			expect.objectContaining({ httpOnly: true }),
		);
		// The refresh token gets its own long-lived httpOnly cookie; nothing else
		// carries it, so it never reaches a document.
		expect(mockContext.getResponseObject().cookie).toHaveBeenCalledWith(
			'n8n-chat-oauth-refresh',
			'refresh-token',
			expect.objectContaining({ httpOnly: true, maxAge: 30 * 24 * 60 * 60 * 1000 }),
		);
		// Redirects to the plain top-level URL — never to the inner-frame URL, which
		// would render editor-ui/the AS callback inside the sandboxed frame.
		expect(mockContext.getResponseObject().writeHead).toHaveBeenCalledWith(302, {
			Location: '/webhook/abc/chat',
		});
	});

	it('keeps the page query across the AS redirect', async () => {
		mockContext.getRequestObject.mockReturnValueOnce({
			query: { ticketID: '1234' },
			headers: {},
			originalUrl: '/webhook/abc/chat?ticketID=1234',
		} as never);
		mockContext.beginN8nOAuth2Flow.mockResolvedValue('https://as.example.com/authorize');

		await establishChatSessionIdentity(mockContext, resourceUrl);

		const metadata = { query: 'ticketID=1234' };
		expect(mockContext.beginN8nOAuth2Flow).toHaveBeenCalledWith(resourceUrl, metadata);

		mockContext.getRequestObject.mockReturnValue({
			query: { code: 'auth-code', state: 'flow-state' },
			headers: {},
			originalUrl: '/webhook/abc/chat?code=auth-code&state=flow-state',
		} as never);
		mockContext.completeN8nOAuth2Flow.mockResolvedValue({
			valid: true,
			token: 'as-token',
			expiresIn: 3600,
			user,
			metadata,
		});

		await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(mockContext.getResponseObject().writeHead).toHaveBeenLastCalledWith(302, {
			Location: '/webhook/abc/chat?ticketID=1234',
		});
	});

	it('sets no refresh cookie when the issuer granted no refresh token', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: { code: 'auth-code', state: 'flow-state' },
			headers: {},
			originalUrl: '/webhook/abc/chat?code=auth-code&state=flow-state',
		} as never);
		mockContext.completeN8nOAuth2Flow.mockResolvedValue({
			valid: true,
			token: 'as-token',
			expiresIn: 3600,
			user,
		});

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.getResponseObject().cookie).toHaveBeenCalledWith(
			'n8n-chat-oauth',
			expect.stringContaining('as-token'),
			expect.anything(),
		);
		expect(mockContext.getResponseObject().cookie).not.toHaveBeenCalledWith(
			'n8n-chat-oauth-refresh',
			expect.anything(),
			expect.anything(),
		);
		expect(mockContext.getResponseObject().writeHead).toHaveBeenCalledWith(302, {
			Location: '/webhook/abc/chat',
		});
	});

	it('restarts the flow when the callback is invalid', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: { code: 'auth-code', state: 'stale-state' },
			headers: {},
			originalUrl: '/webhook/abc/chat?code=auth-code&state=stale-state',
		} as never);
		mockContext.completeN8nOAuth2Flow.mockResolvedValue({ valid: false, reason: 'expired' });
		mockContext.beginN8nOAuth2Flow.mockResolvedValue('https://as.example.com/authorize');

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.beginN8nOAuth2Flow).toHaveBeenCalledWith(resourceUrl);
	});

	it('confirms readiness from the one-hop cookie without clearing it, leaving it for the frame', async () => {
		const expiresAt = Date.now() + 3_600_000;
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: { cookie: oauthCookie('as-token', expiresAt) },
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user });

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toMatchObject({ visitor: user, authToken: 'as-token' });
		// Converted from the cookie's absolute expiry here, on the clock that wrote it,
		// so no server timestamp reaches the shell.
		expect(result?.expiresIn).toBeGreaterThan(3590);
		expect(result?.expiresIn).toBeLessThanOrEqual(3600);
		expect(mockContext.validateN8nOAuth2Token).toHaveBeenCalledWith('as-token', resourceUrl);
		expect(mockContext.establishTriggerIdentity).toHaveBeenCalledWith(
			'as-token',
			resourceUrl,
			user.id,
		);
		expect(mockContext.getResponseObject().clearCookie).not.toHaveBeenCalled();
		expect(mockContext.refreshN8nOAuth2Flow).not.toHaveBeenCalled();
	});

	// A grant issued to test@n8n.io must not keep authenticating this page after the
	// browser's own n8n session has since logged in as someone else in another tab.
	it('restarts the flow and discards the grant when the one-hop cookie belongs to a different user than the current n8n session', async () => {
		const expiresAt = Date.now() + 3_600_000;
		const cookie = `${oauthCookie('as-token', expiresAt)}; n8n-auth=session.jwt`;
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: { cookie },
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.getHeaderData.mockReturnValue({ cookie });
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user });
		mockContext.validateCookieAuth.mockResolvedValue({ ...user, id: 'user-2' });
		mockContext.beginN8nOAuth2Flow.mockResolvedValue('https://as.example.com/authorize');

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.establishTriggerIdentity).not.toHaveBeenCalled();
		expect(mockContext.getResponseObject().clearCookie).toHaveBeenCalledWith(
			'n8n-chat-oauth',
			expect.any(Object),
		);
		expect(mockContext.getResponseObject().clearCookie).toHaveBeenCalledWith(
			'n8n-chat-oauth-refresh',
			expect.any(Object),
		);
		expect(mockContext.beginN8nOAuth2Flow).toHaveBeenCalledWith(resourceUrl);
	});

	// No current session to contradict the grant (it's a normal expired-independently
	// case, not a different-user case), so the cached grant is trusted as before.
	it('trusts the one-hop cookie when the current n8n-auth cookie fails to validate', async () => {
		const expiresAt = Date.now() + 3_600_000;
		const cookie = `${oauthCookie('as-token', expiresAt)}; n8n-auth=expired.jwt`;
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: { cookie },
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.getHeaderData.mockReturnValue({ cookie });
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user });
		mockContext.validateCookieAuth.mockRejectedValue(new Error('expired'));

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toMatchObject({ visitor: user, authToken: 'as-token' });
		expect(mockContext.getResponseObject().clearCookie).not.toHaveBeenCalled();
	});

	it('restarts the flow when the one-hop cookie fails to validate', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: { cookie: oauthCookie('stale-token', Date.now() + 3_600_000) },
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: false, reason: 'invalid_token' });
		mockContext.beginN8nOAuth2Flow.mockResolvedValue('https://as.example.com/authorize');

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.beginN8nOAuth2Flow).toHaveBeenCalledWith(resourceUrl);
		expect(mockContext.getResponseObject().cookie).toHaveBeenCalledWith(
			'n8n-chat-oauth-retry',
			'1',
			expect.objectContaining({ httpOnly: true, path: '/webhook/abc/chat' }),
		);
	});

	// The provider gives the same kind of token on each attempt, so a second restart would
	// send the visitor between n8n and the provider without end.
	it('stops with 403 when the token of the provider is refused again after a restart', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: {
				cookie: `${oauthCookie('refused-token', Date.now() + 3_600_000)}; n8n-chat-oauth-retry=1`,
			},
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: false, reason: 'invalid_token' });

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		const res = mockContext.getResponseObject();
		expect(result).toBeNull();
		expect(mockContext.beginN8nOAuth2Flow).not.toHaveBeenCalled();
		expect(res.status).toHaveBeenCalledWith(403);
		expect(res.send).toHaveBeenCalledWith('Sign-in failed');
		expect(res.clearCookie).toHaveBeenCalledWith('n8n-chat-oauth-retry', expect.any(Object));
	});

	it('stops with 403 when the callback fails again after a restart', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: { code: 'auth-code', state: 'the-state' },
			headers: { cookie: 'n8n-chat-oauth-retry=1' },
			originalUrl: '/webhook/abc/chat?code=auth-code&state=the-state',
		} as never);
		mockContext.completeN8nOAuth2Flow.mockResolvedValue({ valid: false, reason: 'invalid_grant' });

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.beginN8nOAuth2Flow).not.toHaveBeenCalled();
		expect(mockContext.getResponseObject().status).toHaveBeenCalledWith(403);
	});

	it('removes the restart mark when the sign-in succeeds', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: {
				cookie: `${oauthCookie('as-token', Date.now() + 3_600_000)}; n8n-chat-oauth-retry=1`,
			},
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user });

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toMatchObject({ visitor: user, authToken: 'as-token' });
		expect(mockContext.getResponseObject().clearCookie).toHaveBeenCalledWith(
			'n8n-chat-oauth-retry',
			expect.any(Object),
		);
	});

	// A reload mid-conversation: the 60-second one-hop cookie is long gone, but the
	// grant behind the refresh cookie is still live, so rotating beats a full round
	// trip back through the AS.
	it('refreshes from the refresh cookie when the one-hop cookie has expired', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: { cookie: 'n8n-chat-oauth-refresh=refresh-token' },
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.refreshN8nOAuth2Flow.mockResolvedValue({
			valid: true,
			token: 'fresh-token',
			refreshToken: 'rotated-token',
			expiresIn: 3600,
		});
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user });

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(mockContext.refreshN8nOAuth2Flow).toHaveBeenCalledWith('refresh-token', resourceUrl);
		// The AS's own duration, handed on untouched — the shell schedules off its own clock.
		expect(result).toEqual({ visitor: user, authToken: 'fresh-token', expiresIn: 3600 });
		expect(mockContext.beginN8nOAuth2Flow).not.toHaveBeenCalled();
		// A refresh result names no user, so the fresh token is validated to recover the
		// visitor the connect panel is rendered for.
		expect(mockContext.establishTriggerIdentity).toHaveBeenCalledWith(
			'fresh-token',
			resourceUrl,
			user.id,
		);
		// Both cookies are rewritten: the frame's next GET needs the new access token,
		// and the rotated refresh token replaces the one just consumed.
		expect(mockContext.getResponseObject().cookie).toHaveBeenCalledWith(
			'n8n-chat-oauth',
			expect.stringContaining('fresh-token'),
			expect.objectContaining({ httpOnly: true }),
		);
		expect(mockContext.getResponseObject().cookie).toHaveBeenCalledWith(
			'n8n-chat-oauth-refresh',
			'rotated-token',
			expect.objectContaining({ httpOnly: true }),
		);
	});

	// Same identity-binding check on the refresh path: rotating the grant still
	// resolves to test@n8n.io, but the browser is now logged in as someone else.
	it('restarts the flow and discards the grant when the refreshed token belongs to a different user than the current n8n session', async () => {
		const cookie = 'n8n-chat-oauth-refresh=refresh-token; n8n-auth=session.jwt';
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: { cookie },
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.getHeaderData.mockReturnValue({ cookie });
		mockContext.refreshN8nOAuth2Flow.mockResolvedValue({
			valid: true,
			token: 'fresh-token',
			refreshToken: 'rotated-token',
			expiresIn: 3600,
		});
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user });
		mockContext.validateCookieAuth.mockResolvedValue({ ...user, id: 'user-2' });
		mockContext.beginN8nOAuth2Flow.mockResolvedValue('https://as.example.com/authorize');

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.establishTriggerIdentity).not.toHaveBeenCalled();
		expect(mockContext.getResponseObject().clearCookie).toHaveBeenCalledWith(
			'n8n-chat-oauth',
			expect.any(Object),
		);
		expect(mockContext.getResponseObject().clearCookie).toHaveBeenCalledWith(
			'n8n-chat-oauth-refresh',
			expect.any(Object),
		);
		expect(mockContext.beginN8nOAuth2Flow).toHaveBeenCalledWith(resourceUrl);
	});

	it('restarts the flow when the refresh cookie is refused', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: { cookie: 'n8n-chat-oauth-refresh=consumed-token' },
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.refreshN8nOAuth2Flow.mockResolvedValue({
			valid: false,
			reason: 'invalid_grant',
		});
		mockContext.beginN8nOAuth2Flow.mockResolvedValue('https://as.example.com/authorize');

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.beginN8nOAuth2Flow).toHaveBeenCalledWith(resourceUrl);
	});

	// Nothing ever clears the refresh cookie, so a cookie the AS has finished with has
	// to heal itself. It does: the refresh fails, the visitor is sent through the AS,
	// and the callback writes a live token over the dead one.
	it('overwrites a stale refresh cookie rather than needing it cleared', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: {},
			headers: { cookie: 'n8n-chat-oauth-refresh=long-dead-token' },
			originalUrl: '/webhook/abc/chat',
		} as never);
		mockContext.refreshN8nOAuth2Flow.mockResolvedValue({ valid: false, reason: 'invalid_grant' });
		mockContext.beginN8nOAuth2Flow.mockResolvedValue('https://as.example.com/authorize');

		expect(await establishChatSessionIdentity(mockContext, resourceUrl)).toBeNull();
		expect(mockContext.getResponseObject().clearCookie).not.toHaveBeenCalled();
		expect(mockContext.getResponseObject().writeHead).toHaveBeenCalledWith(302, {
			Location: 'https://as.example.com/authorize',
		});

		// The AS auto-approves against the visitor's existing consent, so this leg is
		// silent, and its callback replaces the dead cookie.
		mockContext.getResponseObject.mockReturnValue(mockRes());
		mockContext.getRequestObject.mockReturnValue({
			query: { code: 'auth-code', state: 'flow-state' },
			headers: { cookie: 'n8n-chat-oauth-refresh=long-dead-token' },
			originalUrl: '/webhook/abc/chat?code=auth-code&state=flow-state',
		} as never);
		mockContext.completeN8nOAuth2Flow.mockResolvedValue({
			valid: true,
			token: 'as-token',
			refreshToken: 'brand-new-refresh-token',
			expiresIn: 3600,
			user,
		});

		expect(await establishChatSessionIdentity(mockContext, resourceUrl)).toBeNull();
		expect(mockContext.getResponseObject().cookie).toHaveBeenCalledWith(
			'n8n-chat-oauth-refresh',
			'brand-new-refresh-token',
			expect.objectContaining({ httpOnly: true }),
		);
		expect(mockContext.getResponseObject().clearCookie).not.toHaveBeenCalled();
	});

	it('reports denial without restarting the flow', async () => {
		mockContext.getRequestObject.mockReturnValue({
			query: { error: 'access_denied' },
			headers: {},
			originalUrl: '/webhook/abc/chat?error=access_denied',
		} as never);

		const result = await establishChatSessionIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.getResponseObject().status).toHaveBeenCalledWith(403);
		expect(mockContext.beginN8nOAuth2Flow).not.toHaveBeenCalled();
	});
});

describe('handleChatTokenRefresh', () => {
	const mockContext = mock<IWebhookFunctions>();
	const resourceUrl = 'http://localhost:5678/webhook/abc/chat';

	const mockRes = () => {
		const res = {
			status: vi.fn().mockReturnThis(),
			json: vi.fn().mockReturnThis(),
			end: vi.fn().mockReturnThis(),
			setHeader: vi.fn().mockReturnThis(),
			cookie: vi.fn().mockReturnThis(),
			clearCookie: vi.fn().mockReturnThis(),
		};
		return res as never;
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockContext.getResponseObject.mockReturnValue(mockRes());
		mockContext.logger = { warn: vi.fn() } as never;
		// Default: no current n8n session to compare the rotated grant against, so
		// tests that don't care about the session-mismatch check keep their prior
		// behaviour regardless of what an earlier test left on this mock.
		mockContext.getHeaderData.mockReturnValue({});
	});

	it('rotates the grant and returns only the access token and its lifetime', async () => {
		mockContext.getRequestObject.mockReturnValue({
			headers: { cookie: 'n8n-chat-oauth-refresh=refresh-token' },
		} as never);
		mockContext.refreshN8nOAuth2Flow.mockResolvedValue({
			valid: true,
			token: 'fresh-token',
			refreshToken: 'rotated-token',
			expiresIn: 3600,
		});

		await handleChatTokenRefresh(mockContext, resourceUrl);

		const res = mockContext.getResponseObject();
		expect(mockContext.refreshN8nOAuth2Flow).toHaveBeenCalledWith('refresh-token', resourceUrl);
		expect(res.status).toHaveBeenCalledWith(200);
		expect(res.json).toHaveBeenCalledWith({ token: 'fresh-token', expiresIn: 3600 });
		// The rotated refresh token stays in its httpOnly cookie and never reaches the page.
		expect(res.json).not.toHaveBeenCalledWith(
			expect.objectContaining({ refreshToken: expect.anything() }),
		);
		expect(res.cookie).toHaveBeenCalledWith(
			'n8n-chat-oauth-refresh',
			'rotated-token',
			expect.objectContaining({ httpOnly: true }),
		);
		expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
	});

	// Mid-conversation background refresh must not keep minting tokens for a visitor
	// who is no longer the one logged into this browser's n8n session.
	it('discards the grant and answers 401 when the rotated token belongs to a different user than the current n8n session', async () => {
		const cookie = 'n8n-chat-oauth-refresh=refresh-token; n8n-auth=session.jwt';
		mockContext.getRequestObject.mockReturnValue({ headers: { cookie } } as never);
		mockContext.getHeaderData.mockReturnValue({ cookie });
		mockContext.refreshN8nOAuth2Flow.mockResolvedValue({
			valid: true,
			token: 'fresh-token',
			refreshToken: 'rotated-token',
			expiresIn: 3600,
		});
		mockContext.validateN8nOAuth2Token.mockResolvedValue({
			valid: true,
			user: { id: 'user-1', email: 'visitor@example.com', firstName: 'Vi', lastName: 'Sitor' },
		});
		mockContext.validateCookieAuth.mockResolvedValue({
			id: 'user-2',
			email: 'other@example.com',
			firstName: 'Other',
			lastName: 'User',
		});

		await handleChatTokenRefresh(mockContext, resourceUrl);

		const res = mockContext.getResponseObject();
		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.json).toHaveBeenCalledWith({ error: 'invalid_grant' });
		expect(res.clearCookie).toHaveBeenCalledWith('n8n-chat-oauth', expect.any(Object));
		expect(res.clearCookie).toHaveBeenCalledWith('n8n-chat-oauth-refresh', expect.any(Object));
	});

	it('answers 401 without calling the AS when there is no refresh cookie', async () => {
		mockContext.getRequestObject.mockReturnValue({ headers: {} } as never);

		await handleChatTokenRefresh(mockContext, resourceUrl);

		expect(mockContext.refreshN8nOAuth2Flow).not.toHaveBeenCalled();
		expect(mockContext.getResponseObject().status).toHaveBeenCalledWith(401);
		expect(mockContext.getResponseObject().json).toHaveBeenCalledWith({ error: 'invalid_grant' });
	});

	// The AS can refuse the token while another tab holds a live grant in the same
	// cookie. The page must be told to stop, but clearing the cookie would erase
	// that grant.
	it('answers 401 without touching the refresh cookie when the AS refuses the token', async () => {
		mockContext.getRequestObject.mockReturnValue({
			headers: { cookie: 'n8n-chat-oauth-refresh=consumed-token' },
		} as never);
		mockContext.refreshN8nOAuth2Flow.mockResolvedValue({
			valid: false,
			reason: 'invalid_grant',
		});

		await handleChatTokenRefresh(mockContext, resourceUrl);

		const res = mockContext.getResponseObject();
		expect(res.clearCookie).not.toHaveBeenCalled();
		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.json).toHaveBeenCalledWith({ error: 'invalid_grant' });
	});

	// Two tabs on one chat page share the single cookie slot on that path. A refused
	// request must leave the token the other tab rotated alone: it is the only copy
	// of the grant.
	it('leaves a cookie a concurrent shell just rotated intact', async () => {
		mockContext.getRequestObject.mockReturnValue({
			headers: { cookie: 'n8n-chat-oauth-refresh=rotated-by-the-winner' },
		} as never);
		mockContext.refreshN8nOAuth2Flow.mockResolvedValueOnce({
			valid: false,
			reason: 'invalid_grant',
		});

		await handleChatTokenRefresh(mockContext, resourceUrl);

		const loserRes = mockContext.getResponseObject();
		expect(loserRes.status).toHaveBeenCalledWith(401);
		expect(loserRes.clearCookie).not.toHaveBeenCalled();

		// The loser's 5s retry now presents the same cookie, which the winner rotated.
		mockContext.getResponseObject.mockReturnValue(mockRes());
		mockContext.refreshN8nOAuth2Flow.mockResolvedValueOnce({
			valid: true,
			token: 'fresh-token',
			refreshToken: 'rotated-again',
			expiresIn: 3600,
		});

		await handleChatTokenRefresh(mockContext, resourceUrl);

		const retryRes = mockContext.getResponseObject();
		expect(retryRes.status).toHaveBeenCalledWith(200);
		expect(retryRes.json).toHaveBeenCalledWith({ token: 'fresh-token', expiresIn: 3600 });
		expect(retryRes.clearCookie).not.toHaveBeenCalled();
	});

	it('answers 401 rather than throwing when the AS call itself fails', async () => {
		mockContext.getRequestObject.mockReturnValue({
			headers: { cookie: 'n8n-chat-oauth-refresh=refresh-token' },
		} as never);
		mockContext.refreshN8nOAuth2Flow.mockRejectedValue(new Error('AS unreachable'));

		await expect(handleChatTokenRefresh(mockContext, resourceUrl)).resolves.toBeUndefined();

		const res = mockContext.getResponseObject();
		expect(res.status).toHaveBeenCalledWith(401);
		// A transient AS failure says nothing about the grant, so the cookie stays.
		expect(res.clearCookie).not.toHaveBeenCalled();
	});
});

describe('resolveInnerFrameIdentity', () => {
	const mockContext = mock<IWebhookFunctions>();
	const resourceUrl = 'http://localhost:5678/webhook/abc/chat';
	const user = {
		id: 'user-1',
		email: 'visitor@example.com',
		firstName: 'Vi',
		lastName: 'Sitor',
	};

	const mockRes = () => {
		const res = {
			clearCookie: vi.fn().mockReturnThis(),
		};
		return res as never;
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockContext.getResponseObject.mockReturnValue(mockRes());
	});

	/** The payload the one-hop cookie carries, percent-encoded as a browser sends it. */
	const oauthCookie = (token: string) =>
		`n8n-chat-oauth=${encodeURIComponent(JSON.stringify({ t: token, e: Date.now() + 3_600_000 }))}`;

	it('resolves the visitor from the one-hop cookie and clears it', async () => {
		mockContext.getRequestObject.mockReturnValue({
			headers: { cookie: oauthCookie('as-token') },
		} as never);
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user });

		const result = await resolveInnerFrameIdentity(mockContext, resourceUrl);

		expect(result).toEqual({ visitor: user, authToken: 'as-token' });
		expect(mockContext.validateN8nOAuth2Token).toHaveBeenCalledWith('as-token', resourceUrl);
		expect(mockContext.getResponseObject().clearCookie).toHaveBeenCalledWith(
			'n8n-chat-oauth',
			expect.objectContaining({ httpOnly: true }),
		);
	});

	// Every later refresh the shell asks for is authenticated by the refresh cookie,
	// so this render must leave it alone.
	it('leaves the refresh cookie in place', async () => {
		mockContext.getRequestObject.mockReturnValue({
			headers: { cookie: `${oauthCookie('as-token')}; n8n-chat-oauth-refresh=refresh-token` },
		} as never);
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: true, user });

		await resolveInnerFrameIdentity(mockContext, resourceUrl);

		expect(mockContext.getResponseObject().clearCookie).not.toHaveBeenCalledWith(
			'n8n-chat-oauth-refresh',
			expect.anything(),
		);
	});

	it('returns null, without starting a new flow, when there is no cookie', async () => {
		mockContext.getRequestObject.mockReturnValue({ headers: {} } as never);

		const result = await resolveInnerFrameIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.beginN8nOAuth2Flow).not.toHaveBeenCalled();
	});

	it('returns null, without starting a new flow, when the cookie fails to validate', async () => {
		mockContext.getRequestObject.mockReturnValue({
			headers: { cookie: oauthCookie('stale-token') },
		} as never);
		mockContext.validateN8nOAuth2Token.mockResolvedValue({ valid: false, reason: 'invalid_token' });

		const result = await resolveInnerFrameIdentity(mockContext, resourceUrl);

		expect(result).toBeNull();
		expect(mockContext.beginN8nOAuth2Flow).not.toHaveBeenCalled();
	});
});
