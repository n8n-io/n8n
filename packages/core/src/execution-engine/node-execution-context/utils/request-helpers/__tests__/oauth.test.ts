import { LockAcquisitionTimeoutError, LockNamespace, LockService } from '@n8n/backend-common';
import type { SsrfBridge } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import FormData from 'form-data';
import type {
	IAllExecuteFunctions,
	ICredentialDataDecryptedObject,
	INode,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { MANAGED_VERSION_KEY } from 'n8n-workflow';
import { OperationalError, UserError } from '@n8n/errors';
import nock from 'nock';
import { Readable } from 'stream';
import { mockDeep } from 'vitest-mock-extended';

import { refreshOAuth2Token, requestOAuth2 } from '../oauth';

describe('refreshOAuth2Token', () => {
	const baseUrl = 'https://example.com';
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	// mockDeep auto-creates a proxy for optional keys; the OAuth2 flow tests must
	// opt out of the JWE proxy and the outbound network guard unless they wire one in.
	(mockAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
	mockAdditionalData.ssrfBridge = undefined;
	const mockCredentialData = {
		clientId: 'test-client-id',
		clientSecret: 'test-client-secret',
		grantType: 'authorizationCode',
		authUrl: 'https://example.com/auth',
		accessTokenUrl: 'https://example.com/token',
		authentication: 'body',
		scope: 'openid',
		oauthTokenData: {
			access_token: 'old-token',
			refresh_token: 'old-refresh-token',
		},
	};

	beforeEach(() => {
		nock.cleanAll();
		vi.resetAllMocks();
		// A successful refresh mutates `credentials.oauthTokenData` in place, and some
		// tests pass this shared object by reference — reset it so each test starts from
		// the same stored token.
		mockCredentialData.oauthTokenData = {
			access_token: 'old-token',
			refresh_token: 'old-refresh-token',
		};
		mockNode.name = 'test-node-name';
		mockNode.credentials = {
			'test-credentials-type': {
				id: 'test-credentials-id',
				name: 'test-credentials-name',
			},
		};
		// Recheck re-reads the credential; return the same access token so it
		// detects "unchanged" and proceeds to the real refresh.
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: { access_token: 'old-token' },
		} as unknown as ICredentialDataDecryptedObject);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('should refresh the OAuth2 token with pkce grant type', async () => {
		mockThis.getCredentials.mockResolvedValue({
			...mockCredentialData,
			clientSecret: undefined,
			grantType: 'pkce',
		});
		nock(baseUrl)
			.post('/token', {
				client_id: 'test-client-id',
				grant_type: 'refresh_token',
				refresh_token: 'old-refresh-token',
			})
			.reply(200, {
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});

		const result = await refreshOAuth2Token.call(
			mockThis,
			'test-credentials-type',
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({
			access_token: 'new-token',
			refresh_token: 'new-refresh-token',
		});
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledWith(
			mockNode.credentials!['test-credentials-type'],
			'test-credentials-type',
			expect.objectContaining({
				oauthTokenData: expect.objectContaining({
					access_token: 'new-token',
					refresh_token: 'new-refresh-token',
				}),
			}),
			mockAdditionalData,
		);
	});

	test('should keep the managed app version of the stored token on refresh', async () => {
		const oauthTokenData = {
			access_token: 'old-token',
			refresh_token: 'old-refresh-token',
			[MANAGED_VERSION_KEY]: 2,
		};
		mockThis.getCredentials.mockResolvedValue({
			...mockCredentialData,
			clientSecret: undefined,
			grantType: 'pkce',
			oauthTokenData,
		});
		nock(baseUrl).post('/token').reply(200, {
			access_token: 'new-token',
			refresh_token: 'new-refresh-token',
		});

		await refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData);

		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledWith(
			mockNode.credentials!['test-credentials-type'],
			'test-credentials-type',
			expect.objectContaining({
				oauthTokenData: expect.objectContaining({
					access_token: 'new-token',
					[MANAGED_VERSION_KEY]: 2,
				}),
			}),
			mockAdditionalData,
		);
	});

	test('should store an absolute expiry when refreshed token has expires_in', async () => {
		const now = 1_700_000_000_000;
		const dateNow = vi.spyOn(Date, 'now').mockReturnValue(now);
		mockThis.getCredentials.mockResolvedValue({
			...mockCredentialData,
			clientSecret: undefined,
			grantType: 'pkce',
		});
		nock(baseUrl)
			.post('/token', {
				client_id: 'test-client-id',
				grant_type: 'refresh_token',
				refresh_token: 'old-refresh-token',
			})
			.reply(200, {
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
				expires_in: '3600',
			});

		const result = await refreshOAuth2Token.call(
			mockThis,
			'test-credentials-type',
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({
			access_token: 'new-token',
			refresh_token: 'new-refresh-token',
			expires_in: '3600',
			n8n_expires_at: String(now + 3_600_000),
		});
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledWith(
			mockNode.credentials!['test-credentials-type'],
			'test-credentials-type',
			expect.objectContaining({
				oauthTokenData: expect.objectContaining({
					n8n_expires_at: String(now + 3_600_000),
				}),
			}),
			mockAdditionalData,
		);
		dateNow.mockRestore();
	});

	describe('outbound network policy', () => {
		const makeBridge = (validateUrl: SsrfBridge['validateUrl']): SsrfBridge => ({
			validateUrl,
			validateIp: vi.fn().mockReturnValue({ ok: true, result: undefined }),
			validateConnectionHost: vi.fn().mockReturnValue({ ok: true, result: undefined }),
			validateRedirectSync: vi.fn(),
			createSecureLookup: vi.fn().mockReturnValue(vi.fn()),
		});

		afterEach(() => {
			mockAdditionalData.ssrfBridge = undefined;
		});

		test('should apply the bridge from additionalData to the token request', async () => {
			const blocked = new Error('Address not allowed');
			const bridge = makeBridge(vi.fn().mockResolvedValue({ ok: false, error: blocked }));
			mockAdditionalData.ssrfBridge = bridge as unknown as typeof mockAdditionalData.ssrfBridge;
			mockThis.getCredentials.mockResolvedValue({ ...mockCredentialData });
			const tokenScope = nock(baseUrl).post('/token').reply(200, { access_token: 'new-token' });

			await expect(
				refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
			).rejects.toBe(blocked);

			expect(bridge.validateUrl).toHaveBeenCalledWith(new URL(`${baseUrl}/token`));
			expect(tokenScope.isDone()).toBe(false);
		});

		test('should refresh normally when additionalData carries no bridge', async () => {
			mockAdditionalData.ssrfBridge = undefined;
			mockThis.getCredentials.mockResolvedValue({ ...mockCredentialData });
			nock(baseUrl).post('/token').reply(200, {
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});

			const result = await refreshOAuth2Token.call(
				mockThis,
				'test-credentials-type',
				mockNode,
				mockAdditionalData,
			);

			expect(result).toEqual(
				expect.objectContaining({
					access_token: 'new-token',
					refresh_token: 'new-refresh-token',
				}),
			);
		});
	});

	test('should refresh the OAuth2 token with client credentials grant type', async () => {
		mockThis.getCredentials.mockResolvedValue({
			...mockCredentialData,
			grantType: 'clientCredentials',
		});
		nock(baseUrl)
			.post('/token', {
				client_id: 'test-client-id',
				client_secret: 'test-client-secret',
				grant_type: 'client_credentials',
				scope: 'openid',
			})
			.reply(200, {
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});

		const result = await refreshOAuth2Token.call(
			mockThis,
			'test-credentials-type',
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({
			access_token: 'new-token',
			refresh_token: 'new-refresh-token',
		});
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledWith(
			mockNode.credentials!['test-credentials-type'],
			'test-credentials-type',
			expect.objectContaining({
				oauthTokenData: expect.objectContaining({
					access_token: 'new-token',
					refresh_token: 'new-refresh-token',
				}),
			}),
			mockAdditionalData,
		);
	});

	test.each([undefined, {}, { access_token: '' }])(
		'should acquire and persist a client credentials token with initial token data %j',
		async (oauthTokenData) => {
			const credentials = {
				...mockCredentialData,
				grantType: 'clientCredentials',
				oauthTokenData,
			};
			mockThis.getCredentials.mockResolvedValue(credentials);
			mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue(
				oauthTokenData ? { oauthTokenData } : {},
			);
			const tokenScope = nock(baseUrl)
				.post('/token', {
					client_id: 'test-client-id',
					client_secret: 'test-client-secret',
					grant_type: 'client_credentials',
					scope: 'openid',
				})
				.reply(200, {
					access_token: 'initial-token',
					token_type: 'bearer',
				});

			const result = await refreshOAuth2Token.call(
				mockThis,
				'test-credentials-type',
				mockNode,
				mockAdditionalData,
			);

			expect(result).toEqual(expect.objectContaining({ access_token: 'initial-token' }));
			expect(tokenScope.isDone()).toBe(true);
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).toHaveBeenCalledExactlyOnceWith(
				mockNode.credentials!['test-credentials-type'],
				'test-credentials-type',
				expect.objectContaining({
					oauthTokenData: expect.objectContaining({ access_token: 'initial-token' }),
				}),
				mockAdditionalData,
			);
		},
	);

	test('should reuse a client credentials token acquired before the stored credential is re-read', async () => {
		mockThis.getCredentials.mockResolvedValue({
			...mockCredentialData,
			grantType: 'clientCredentials',
			oauthTokenData: undefined,
		});
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: { access_token: 'already-acquired-token', token_type: 'bearer' },
		});
		const tokenScope = nock(baseUrl).post('/token').reply(200, { access_token: 'unused-token' });

		const result = await refreshOAuth2Token.call(
			mockThis,
			'test-credentials-type',
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({ access_token: 'already-acquired-token', token_type: 'bearer' });
		expect(tokenScope.isDone()).toBe(false);
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
	});

	test('should include resource when fetching a client credentials token', async () => {
		mockThis.getCredentials.mockResolvedValue({
			...mockCredentialData,
			grantType: 'clientCredentials',
			oauthTokenData: {
				...mockCredentialData.oauthTokenData,
				resource: 'https://mcp.example.com/',
			},
		});
		nock(baseUrl)
			.post('/token', {
				client_id: 'test-client-id',
				client_secret: 'test-client-secret',
				grant_type: 'client_credentials',
				scope: 'openid',
				resource: 'https://mcp.example.com/',
			})
			.reply(200, {
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});

		const result = await refreshOAuth2Token.call(
			mockThis,
			'test-credentials-type',
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({
			access_token: 'new-token',
			refresh_token: 'new-refresh-token',
			resource: 'https://mcp.example.com/',
		});
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledWith(
			mockNode.credentials!['test-credentials-type'],
			'test-credentials-type',
			expect.objectContaining({
				oauthTokenData: expect.objectContaining({
					access_token: 'new-token',
					refresh_token: 'new-refresh-token',
					resource: 'https://mcp.example.com/',
				}),
			}),
			mockAdditionalData,
		);
	});

	test('should refresh the OAuth2 token with authorization code grant type', async () => {
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		nock(baseUrl)
			.post('/token', {
				client_id: 'test-client-id',
				client_secret: 'test-client-secret',
				grant_type: 'refresh_token',
				refresh_token: 'old-refresh-token',
			})
			.reply(200, {
				access_token: 'new-token',
				refresh_token: 'new-refresh-token',
			});

		const result = await refreshOAuth2Token.call(
			mockThis,
			'test-credentials-type',
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({
			access_token: 'new-token',
			refresh_token: 'new-refresh-token',
		});
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledWith(
			mockNode.credentials!['test-credentials-type'],
			'test-credentials-type',
			expect.objectContaining({
				oauthTokenData: expect.objectContaining({
					access_token: 'new-token',
					refresh_token: 'new-refresh-token',
				}),
			}),
			mockAdditionalData,
		);
	});

	// Salesforce needs the stored instance URL after each token refresh.
	test.each([
		{
			response: 'omits instance_url',
			tokenData: { access_token: 'new-token' },
			expectedInstanceUrl: 'https://example.my.salesforce.com',
		},
		{
			response: 'returns an empty instance_url',
			tokenData: { access_token: 'new-token', instance_url: '' },
			expectedInstanceUrl: 'https://example.my.salesforce.com',
		},
		{
			response: 'returns a null instance_url',
			tokenData: { access_token: 'new-token', instance_url: null },
			expectedInstanceUrl: 'https://example.my.salesforce.com',
		},
		{
			response: 'returns a new instance_url',
			tokenData: {
				access_token: 'new-token',
				instance_url: 'https://new-instance.my.salesforce.com',
			},
			expectedInstanceUrl: 'https://new-instance.my.salesforce.com',
		},
	])(
		'should use the correct Salesforce instance URL when refresh $response',
		async ({ tokenData, expectedInstanceUrl }) => {
			const instanceUrl = 'https://example.my.salesforce.com';
			const credentials = {
				...mockCredentialData,
				grantType: 'pkce',
				authentication: 'header',
				scope: 'full refresh_token',
				oauthTokenData: {
					...mockCredentialData.oauthTokenData,
					instance_url: instanceUrl,
				},
			};
			mockNode.credentials = {
				salesforceOAuth2Api: { id: 'salesforce-credential-id', name: 'Salesforce' },
			};
			mockThis.getCredentials.mockResolvedValue(credentials);
			mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue(credentials);
			const tokenScope = nock(baseUrl)
				.post('/token', {
					grant_type: 'refresh_token',
					refresh_token: 'old-refresh-token',
				})
				.basicAuth({ user: 'test-client-id', pass: 'test-client-secret' })
				.reply(200, tokenData);

			const result = await refreshOAuth2Token.call(
				mockThis,
				'salesforceOAuth2Api',
				mockNode,
				mockAdditionalData,
			);

			expect(tokenScope.isDone()).toBe(true);
			expect(result.instance_url).toBe(expectedInstanceUrl);
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).toHaveBeenCalledExactlyOnceWith(
				mockNode.credentials.salesforceOAuth2Api,
				'salesforceOAuth2Api',
				expect.objectContaining({
					oauthTokenData: expect.objectContaining({
						access_token: 'new-token',
						refresh_token: 'old-refresh-token',
						instance_url: expectedInstanceUrl,
					}),
				}),
				mockAdditionalData,
			);
		},
	);

	test('should throw an error if the OAuth2 token is not connected', async () => {
		mockThis.getCredentials.mockResolvedValue({
			...mockCredentialData,
			oauthTokenData: undefined,
		});

		await expect(
			refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
		).rejects.toThrow('OAuth credentials not connected');
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
	});

	test('should throw an error if node does not have credentials', async () => {
		mockNode.credentials!['test-credentials-type'] = undefined!;
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		nock(baseUrl).post('/token').reply(200, {
			access_token: 'new-token',
			refresh_token: 'new-refresh-token',
		});

		// Without a credential id the refresh can't be keyed/persisted, so it fails fast
		// before any network call (same error the persist path raises).
		await expect(
			refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
		).rejects.toThrow('Found credential with no ID.');
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
	});

	test('should surface an actionable reconnect message when refresh returns invalid_grant', async () => {
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		nock(baseUrl).post('/token').reply(400, {
			error: 'invalid_grant',
			error_description: 'Token has been expired or revoked.',
		});

		const promise = refreshOAuth2Token.call(
			mockThis,
			'test-credentials-type',
			mockNode,
			mockAdditionalData,
		);

		await expect(promise).rejects.toThrow(
			'The credential "test-credentials-name" needs to be reconnected.',
		);
		await expect(promise).rejects.toMatchObject({
			name: 'NodeOperationError',
			description: expect.stringContaining('reconnect'),
			level: 'warning',
			failure: { cause: 'credential-invalid' },
		});
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
	});

	test('should discard the rejected token when refresh returns invalid_grant', async () => {
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		nock(baseUrl).post('/token').reply(400, { error: 'invalid_grant' });

		await expect(
			refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
		).rejects.toThrow('needs to be reconnected');

		expect(mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData).toHaveBeenCalledWith(
			{ id: 'test-credentials-id', name: 'test-credentials-name' },
			'test-credentials-type',
			'old-refresh-token',
			mockAdditionalData,
		);
	});

	test('should still throw the reconnect error when discarding the rejected token fails', async () => {
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData = vi
			.fn()
			.mockRejectedValue(new Error('storage unavailable'));
		nock(baseUrl).post('/token').reply(400, { error: 'invalid_grant' });

		await expect(
			refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
		).rejects.toThrow('The credential "test-credentials-name" needs to be reconnected.');
	});

	test('should not discard the token when refresh fails with another error', async () => {
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		nock(baseUrl).post('/token').reply(400, { error: 'invalid_client' });

		await expect(
			refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
		).rejects.toThrow();

		expect(
			mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData,
		).not.toHaveBeenCalled();
	});

	test('should surface an actionable reconnect message when client credentials token fetch returns invalid_grant', async () => {
		mockThis.getCredentials.mockResolvedValue({
			...mockCredentialData,
			grantType: 'clientCredentials',
		});
		nock(baseUrl).post('/token').reply(400, {
			error: 'invalid_grant',
		});

		await expect(
			refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
		).rejects.toThrow('The credential "test-credentials-name" needs to be reconnected.');
		expect(
			mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData,
		).not.toHaveBeenCalled();
	});

	test('should rethrow non-invalid_grant token errors unchanged', async () => {
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		nock(baseUrl).post('/token').reply(400, {
			error: 'invalid_client',
		});

		await expect(
			refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
		).rejects.not.toThrow('needs to be reconnected');
	});

	test('should rethrow non-AuthError refresh failures unchanged', async () => {
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		nock(baseUrl).post('/token').replyWithError(new Error('network exploded'));

		const promise = refreshOAuth2Token.call(
			mockThis,
			'test-credentials-type',
			mockNode,
			mockAdditionalData,
		);

		await expect(promise).rejects.toThrow('network exploded');
		await expect(promise).rejects.not.toThrow('needs to be reconnected');
	});

	test('should fall back to credential type when no credential name is set', async () => {
		mockNode.credentials = {
			'test-credentials-type': { id: 'test-credentials-id', name: '' },
		};
		mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		nock(baseUrl).post('/token').reply(400, { error: 'invalid_grant' });

		await expect(
			refreshOAuth2Token.call(mockThis, 'test-credentials-type', mockNode, mockAdditionalData),
		).rejects.toThrow('The credential of type "test-credentials-type" needs to be reconnected.');
	});

	describe('parallel refresh of the same credential', () => {
		const storedNewCredential = {
			oauthTokenData: { access_token: 'new-token', refresh_token: 'new-refresh-token' },
		} as unknown as ICredentialDataDecryptedObject;
		const reconnectMessage = 'The credential "test-credentials-name" needs to be reconnected.';

		const refresh = async () =>
			await refreshOAuth2Token.call(
				mockThis,
				'test-credentials-type',
				mockNode,
				mockAdditionalData,
			);

		const loseLease = (duringLockWait?: () => void) =>
			vi
				.spyOn(Container.get(LockService), 'withLease')
				.mockRejectedValueOnce(new LockAcquisitionTimeoutError('Timed out waiting for lock'))
				.mockImplementationOnce(async (_ns, _key, fn) => {
					duringLockWait?.();
					return await fn(new AbortController().signal);
				});

		const storeNewToken = () =>
			mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue(storedNewCredential);

		beforeEach(() => {
			mockThis.getCredentials.mockResolvedValue(mockCredentialData);
		});

		test('should use the stored token when a parallel refresh rotated it before invalid_grant', async () => {
			const withLeaseSpy = loseLease(storeNewToken);
			nock(baseUrl).post('/token').reply(400, { error: 'invalid_grant' });

			await expect(refresh()).resolves.toEqual(storedNewCredential.oauthTokenData);

			expect(withLeaseSpy).toHaveBeenNthCalledWith(
				2,
				LockNamespace.CREDENTIALS,
				'test-credentials-id',
				expect.any(Function),
				{ waitTimeoutMs: 5_000 },
			);
			expect(
				mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData,
			).not.toHaveBeenCalled();
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).not.toHaveBeenCalled();
		});

		test('should use the stored token when a refresh without the lock fails and a parallel refresh finished', async () => {
			loseLease(storeNewToken);
			nock(baseUrl).post('/token').reply(429, { error: 'temporarily_unavailable' });

			await expect(refresh()).resolves.toEqual(storedNewCredential.oauthTokenData);

			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).not.toHaveBeenCalled();
		});

		test('should rethrow the original error when a refresh without the lock fails and the stored token did not change', async () => {
			const withLeaseSpy = loseLease();
			nock(baseUrl).post('/token').reply(429, { error: 'temporarily_unavailable' });

			await expect(refresh()).rejects.toMatchObject({
				body: { error: 'temporarily_unavailable' },
			});

			expect(withLeaseSpy).toHaveBeenCalledTimes(2);
			expect(
				mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData,
			).not.toHaveBeenCalled();
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).not.toHaveBeenCalled();
		});

		test.each([
			['timed out', async () => await Promise.reject(new LockAcquisitionTimeoutError('Timed out'))],
			['succeeded', async () => await Promise.resolve()],
		])(
			'should ask to reconnect without a discard after a lost lease when the stored token did not change (lock wait %s)',
			async (_outcome, lockWait) => {
				const withLeaseSpy = vi
					.spyOn(Container.get(LockService), 'withLease')
					.mockRejectedValueOnce(new LockAcquisitionTimeoutError('Timed out waiting for lock'))
					.mockImplementationOnce(lockWait);
				nock(baseUrl).post('/token').reply(400, { error: 'invalid_grant' });

				await expect(refresh()).rejects.toMatchObject({
					message: reconnectMessage,
					failure: { cause: 'credential-invalid' },
				});

				expect(withLeaseSpy).toHaveBeenCalledTimes(2);
				expect(mockAdditionalData.credentialsHelper.getDecrypted).toHaveBeenCalledTimes(2);
				expect(
					mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData,
				).not.toHaveBeenCalled();
			},
		);

		test('should use the stored token when it changed after invalid_grant while this run holds the lock', async () => {
			const withLeaseSpy = vi.spyOn(Container.get(LockService), 'withLease');
			mockAdditionalData.credentialsHelper.getDecrypted
				.mockResolvedValueOnce({
					oauthTokenData: { access_token: 'old-token' },
				} as unknown as ICredentialDataDecryptedObject)
				.mockResolvedValueOnce(storedNewCredential);
			nock(baseUrl).post('/token').reply(400, { error: 'invalid_grant' });

			await expect(refresh()).resolves.toEqual(storedNewCredential.oauthTokenData);

			expect(withLeaseSpy).toHaveBeenCalledTimes(1);
			expect(
				mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData,
			).not.toHaveBeenCalled();
		});

		test('should not wait for the refresh lock when no other holder was seen', async () => {
			const withLeaseSpy = vi
				.spyOn(Container.get(LockService), 'withLease')
				.mockRejectedValueOnce(
					new LockAcquisitionTimeoutError('Timed out waiting for lock', { sawContention: false }),
				);
			nock(baseUrl).post('/token').reply(400, { error: 'invalid_grant' });

			await expect(refresh()).rejects.toThrow(reconnectMessage);

			expect(withLeaseSpy).toHaveBeenCalledTimes(1);
			expect(
				mockAdditionalData.credentialsHelper.discardRejectedOauthTokenData,
			).toHaveBeenCalledWith(
				{ id: 'test-credentials-id', name: 'test-credentials-name' },
				'test-credentials-type',
				'old-refresh-token',
				mockAdditionalData,
			);
		});

		test('should keep the reconnect error when the second stored read fails', async () => {
			mockAdditionalData.credentialsHelper.getDecrypted
				.mockResolvedValueOnce({
					oauthTokenData: { access_token: 'old-token' },
				} as unknown as ICredentialDataDecryptedObject)
				.mockRejectedValueOnce(new Error('storage unavailable'));
			nock(baseUrl).post('/token').reply(400, { error: 'invalid_grant' });

			await expect(refresh()).rejects.toMatchObject({
				message: reconnectMessage,
				failure: { cause: 'credential-invalid' },
			});
			expect(mockAdditionalData.credentialsHelper.getDecrypted).toHaveBeenCalledTimes(2);
		});
	});

	describe('JWE decryption via oauth-jwe proxy', () => {
		beforeEach(() => {
			nock.cleanAll();
			vi.resetAllMocks();
			mockNode.name = 'test-node-name';
			mockNode.credentials = {
				'test-credentials-type': { id: 'test-credentials-id', name: 'test-credentials-name' },
			};
			mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
				oauthTokenData: { access_token: 'old-token' },
			} as unknown as ICredentialDataDecryptedObject);
		});

		test('decrypts the refreshed token via the proxy when present', async () => {
			const oauthJweProxyProvider = {
				decryptOAuth2TokenData: vi.fn().mockResolvedValue({
					access_token: 'decrypted-token',
					refresh_token: 'new-refresh-token',
				}),
			};
			const additionalDataWithProxy = {
				...mockAdditionalData,
				'oauth-jwe': { oauthJweProxyProvider },
			} as unknown as IWorkflowExecuteAdditionalData;

			mockThis.getCredentials.mockResolvedValue({ ...mockCredentialData, jweEnabled: true });
			nock(baseUrl).post('/token').reply(200, {
				access_token: 'jwe-blob',
				refresh_token: 'new-refresh-token',
			});

			await refreshOAuth2Token.call(
				mockThis,
				'test-credentials-type',
				mockNode,
				additionalDataWithProxy,
			);

			expect(oauthJweProxyProvider.decryptOAuth2TokenData).toHaveBeenCalledWith(
				expect.objectContaining({ access_token: 'jwe-blob' }),
			);
			expect(
				additionalDataWithProxy.credentialsHelper.updateCredentialsOauthTokenData,
			).toHaveBeenCalledWith(
				expect.anything(),
				'test-credentials-type',
				expect.objectContaining({
					oauthTokenData: expect.objectContaining({ access_token: 'decrypted-token' }),
				}),
				additionalDataWithProxy,
			);
		});

		test('passes refreshed token through unchanged when proxy is absent', async () => {
			mockThis.getCredentials.mockResolvedValue(mockCredentialData);
			nock(baseUrl).post('/token').reply(200, {
				access_token: 'plaintext-token',
				refresh_token: 'new-refresh-token',
			});

			const result = await refreshOAuth2Token.call(
				mockThis,
				'test-credentials-type',
				mockNode,
				mockAdditionalData,
			);

			expect(result.access_token).toBe('plaintext-token');
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).toHaveBeenCalled();
		});

		test('propagates plaintext rejection thrown by the proxy', async () => {
			const oauthJweProxyProvider = {
				decryptOAuth2TokenData: vi
					.fn()
					.mockRejectedValue(
						new UserError('Expected at least one JWE-encrypted token but received only plaintext'),
					),
			};
			const additionalDataWithProxy = {
				...mockAdditionalData,
				'oauth-jwe': { oauthJweProxyProvider },
			} as unknown as IWorkflowExecuteAdditionalData;

			mockThis.getCredentials.mockResolvedValue({ ...mockCredentialData, jweEnabled: true });
			nock(baseUrl).post('/token').reply(200, {
				access_token: 'plaintext',
				refresh_token: 'new-refresh-token',
			});

			await expect(
				refreshOAuth2Token.call(
					mockThis,
					'test-credentials-type',
					mockNode,
					additionalDataWithProxy,
				),
			).rejects.toThrow('Expected at least one JWE-encrypted token but received only plaintext');
			expect(
				additionalDataWithProxy.credentialsHelper.updateCredentialsOauthTokenData,
			).not.toHaveBeenCalled();
		});
	});
});

describe('requestOAuth2 - tokenExpiredStatusCode', () => {
	const baseUrl = 'https://api.example.com';
	const tokenUrl = 'https://auth.example.com';
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	(mockAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
	mockAdditionalData.ssrfBridge = undefined;

	const makeCredentialData = (overrides?: Record<string, unknown>) => ({
		clientId: 'test-client-id',
		clientSecret: 'test-client-secret',
		grantType: 'clientCredentials',
		accessTokenUrl: `${tokenUrl}/token`,
		authentication: 'body',
		scope: 'read',
		oauthTokenData: {
			access_token: 'expired-token',
			token_type: 'bearer',
		},
		...overrides,
	});

	beforeEach(() => {
		nock.cleanAll();
		vi.resetAllMocks();
		mockNode.name = 'test-node';
		mockNode.credentials = {
			testOAuth2: {
				id: 'cred-id',
				name: 'cred-name',
			},
		};
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: { access_token: 'expired-token' },
		} as unknown as ICredentialDataDecryptedObject);
	});

	test('should retry on 401 by default (isN8nRequest path)', async () => {
		mockThis.getCredentials.mockResolvedValue(makeCredentialData());

		// First call returns 401
		nock(baseUrl).get('/data').reply(401, 'Unauthorized');
		// Token re-fetch
		nock(tokenUrl).post('/token').reply(200, {
			access_token: 'new-token',
			token_type: 'bearer',
		});
		// Retry succeeds
		nock(baseUrl).get('/data').reply(200, { success: true });

		mockThis.helpers.httpRequest.mockRejectedValueOnce(
			Object.assign(new Error('401'), { response: { status: 401 } }),
		);
		mockThis.helpers.httpRequest.mockResolvedValueOnce({ success: true });

		const result = await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true, // isN8nRequest
		);

		expect(result).toEqual({ success: true });
		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(2);
	});

	test.each([403, '403'])(
		'should retry on custom tokenExpiredStatusCode %j from credentials (isN8nRequest path)',
		async (tokenExpiredStatusCode) => {
			mockThis.getCredentials.mockResolvedValue(makeCredentialData({ tokenExpiredStatusCode }));

			// Token re-fetch
			nock(tokenUrl).post('/token').reply(200, {
				access_token: 'new-token',
				token_type: 'bearer',
			});

			mockThis.helpers.httpRequest.mockRejectedValueOnce(
				Object.assign(new Error('403'), { response: { status: 403 } }),
			);
			mockThis.helpers.httpRequest.mockResolvedValueOnce({ success: true });

			const result = await requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockNode,
				mockAdditionalData,
				undefined,
				true,
			);

			expect(result).toEqual({ success: true });
			expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(2);
		},
	);

	test('should retry when credential tokenExpiredStatusCode contains numeric strings', async () => {
		mockThis.getCredentials.mockResolvedValue(
			makeCredentialData({ tokenExpiredStatusCode: ['403', '404'] }),
		);

		nock(tokenUrl).post('/token').reply(200, {
			access_token: 'new-token',
			token_type: 'bearer',
		});

		mockThis.helpers.httpRequest.mockRejectedValueOnce(
			Object.assign(new Error('403'), { response: { status: 403 } }),
		);
		mockThis.helpers.httpRequest.mockResolvedValueOnce({ success: true });

		const result = await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true,
		);

		expect(result).toEqual({ success: true });
		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(2);
	});

	test('should NOT retry on 401 when credential sets tokenExpiredStatusCode to 403 (isN8nRequest path)', async () => {
		mockThis.getCredentials.mockResolvedValue(makeCredentialData({ tokenExpiredStatusCode: 403 }));

		const error401 = Object.assign(new Error('401'), { response: { status: 401 } });
		mockThis.helpers.httpRequest.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockNode,
				mockAdditionalData,
				undefined,
				true,
			),
		).rejects.toThrow('401');

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
	});

	test('should surface a 401 without refreshing an n8n Connect credential', async () => {
		// The shape AiGatewayService builds for a gateway-managed OAuth2 credential: only the
		// gateway token, no client or token URL, and no credential ID to refresh against.
		mockNode.credentials = {
			testOAuth2: { id: null, name: 'n8n Connect', __aiGatewayManaged: true },
		} as unknown as INode['credentials'];
		mockThis.getCredentials.mockResolvedValue({
			oauthTokenData: { access_token: 'gateway-jwt', token_type: 'Bearer' },
			baseUrl: 'http://gateway.test/v1/gateway/zoominfo',
		});

		const error401 = Object.assign(new Error('401'), { response: { status: 401 } });
		mockThis.helpers.httpRequest.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockNode,
				mockAdditionalData,
				undefined,
				true,
			),
		).rejects.toBe(error401);

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
		expect(mockThis.helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer gateway-jwt' }),
			}),
		);
		expect(mockAdditionalData.credentialsHelper.getDecrypted).not.toHaveBeenCalled();
	});

	test('refreshOAuth2Token should return the token of an n8n Connect credential without refreshing it', async () => {
		mockNode.credentials = {
			testOAuth2: { id: null, name: 'n8n Connect', __aiGatewayManaged: true },
		} as unknown as INode['credentials'];
		mockThis.getCredentials.mockResolvedValue({
			oauthTokenData: { access_token: 'gateway-jwt', token_type: 'Bearer' },
		});

		await expect(
			refreshOAuth2Token.call(mockThis, 'testOAuth2', mockNode, mockAdditionalData),
		).resolves.toEqual({ access_token: 'gateway-jwt', token_type: 'Bearer' });

		expect(mockThis.helpers.httpRequest).not.toHaveBeenCalled();
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
	});

	test('credential-level tokenExpiredStatusCode should take priority over oAuth2Options', async () => {
		mockThis.getCredentials.mockResolvedValue(makeCredentialData({ tokenExpiredStatusCode: 403 }));

		// Token re-fetch
		nock(tokenUrl).post('/token').reply(200, {
			access_token: 'new-token',
			token_type: 'bearer',
		});

		// credential says 403, oAuth2Options says 429 — 403 should win
		const error403 = Object.assign(new Error('403'), { response: { status: 403 } });
		mockThis.helpers.httpRequest.mockRejectedValueOnce(error403);
		mockThis.helpers.httpRequest.mockResolvedValueOnce({ success: true });

		const result = await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			{ tokenExpiredStatusCode: 429 },
			true,
		);

		expect(result).toEqual({ success: true });
		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(2);
	});

	test.each([403, 404])(
		'should retry on %i when oAuth2Options tokenExpiredStatusCode is [403, 404] (isN8nRequest path)',
		async (status) => {
			mockThis.getCredentials.mockResolvedValue(makeCredentialData());

			nock(tokenUrl).post('/token').reply(200, {
				access_token: 'new-token',
				token_type: 'bearer',
			});

			mockThis.helpers.httpRequest.mockRejectedValueOnce(
				Object.assign(new Error(String(status)), { response: { status } }),
			);
			mockThis.helpers.httpRequest.mockResolvedValueOnce({ success: true });

			const result = await requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockNode,
				mockAdditionalData,
				{ tokenExpiredStatusCode: [403, 404] },
				true,
			);

			expect(result).toEqual({ success: true });
			expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(2);
		},
	);

	test('should NOT retry on a status outside the [403, 404] array (isN8nRequest path)', async () => {
		mockThis.getCredentials.mockResolvedValue(makeCredentialData());
		const error401 = Object.assign(new Error('401'), { response: { status: 401 } });
		mockThis.helpers.httpRequest.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockNode,
				mockAdditionalData,
				{ tokenExpiredStatusCode: [403, 404] },
				true,
			),
		).rejects.toThrow('401');

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
	});

	// ENT-408: 403/404 are ambiguous on Atlassian's gateway. They mean "expired token" or
	// "this page does not exist", so `skipRefreshWhileTokenIsFresh` makes the stored expiry the
	// tie-breaker, so a batch of genuinely missing pages costs no refreshes at all.
	describe('skipRefreshWhileTokenIsFresh', () => {
		const gatewayRetryOptions = {
			tokenExpiredStatusCode: [401, 403, 404],
			skipRefreshWhileTokenIsFresh: true,
		};
		const in10Minutes = () => String(Date.now() + 10 * 60 * 1000);
		const tenMinutesAgo = () => String(Date.now() - 10 * 60 * 1000);

		const failWith = (status: number) => {
			mockThis.helpers.httpRequest.mockRejectedValueOnce(
				Object.assign(new Error(String(status)), { response: { status } }),
			);
			mockThis.helpers.httpRequest.mockResolvedValueOnce({ success: true });
		};

		const callWithGatewayOptions = async () =>
			await requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockNode,
				mockAdditionalData,
				gatewayRetryOptions,
				true,
			);

		test.each([403, 404])(
			'should NOT refresh on %i while the stored token still has time left',
			async (status) => {
				mockThis.getCredentials.mockResolvedValue(
					makeCredentialData({
						oauthTokenData: { access_token: 'live-token', n8n_expires_at: in10Minutes() },
					}),
				);
				// No nock interceptor: a token request here would fail the test
				failWith(status);

				await expect(callWithGatewayOptions()).rejects.toThrow(String(status));

				expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
				expect(
					mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
				).not.toHaveBeenCalled();
			},
		);

		test.each([403, 404])(
			'should refresh and retry on %i once the stored token is past its expiry',
			async (status) => {
				mockThis.getCredentials.mockResolvedValue(
					makeCredentialData({
						oauthTokenData: { access_token: 'expired-token', n8n_expires_at: tenMinutesAgo() },
					}),
				);
				nock(tokenUrl).post('/token').reply(200, {
					access_token: 'new-token',
					token_type: 'bearer',
				});
				failWith(status);

				await expect(callWithGatewayOptions()).resolves.toEqual({ success: true });

				expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(2);
			},
		);

		test('should still refresh on a 401, whatever the stored expiry says', async () => {
			mockThis.getCredentials.mockResolvedValue(
				makeCredentialData({
					oauthTokenData: { access_token: 'live-token', n8n_expires_at: in10Minutes() },
				}),
			);
			nock(tokenUrl).post('/token').reply(200, {
				access_token: 'new-token',
				token_type: 'bearer',
			});
			failWith(401);

			await expect(callWithGatewayOptions()).resolves.toEqual({ success: true });

			expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(2);
		});

		test('should still refresh on a 404 when the stored expiry is unknown', async () => {
			// Tokens stored before n8n recorded an expiry, and grants whose server sends no
			// expires_in, must keep the old behaviour or the fix would not reach them
			mockThis.getCredentials.mockResolvedValue(
				makeCredentialData({ oauthTokenData: { access_token: 'unknown-expiry-token' } }),
			);
			nock(tokenUrl).post('/token').reply(200, {
				access_token: 'new-token',
				token_type: 'bearer',
			});
			failWith(404);

			await expect(callWithGatewayOptions()).resolves.toEqual({ success: true });

			expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(2);
		});

		test('should NOT refresh on a 404 right after the first clientCredentials token exchange', async () => {
			mockThis.getCredentials.mockResolvedValue(
				makeCredentialData({ oauthTokenData: { access_token: '' } }),
			);
			// Interceptor for the initial exchange only: a second one would fail the test
			nock(tokenUrl)
				.post('/token')
				.reply(200, { access_token: 'first-token', token_type: 'bearer', expires_in: 3600 });
			failWith(404);

			await expect(callWithGatewayOptions()).rejects.toThrow('404');

			expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
			expect(
				mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
			).toHaveBeenCalledTimes(1);
		});
	});

	test('should NOT retry on token-expired status when oAuth2Options.skipTokenRefresh is true (isN8nRequest path)', async () => {
		mockThis.getCredentials.mockResolvedValue(makeCredentialData());
		const error401 = Object.assign(new Error('401'), { response: { status: 401 } });
		mockThis.helpers.httpRequest.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockNode,
				mockAdditionalData,
				{ skipTokenRefresh: true },
				true,
			),
		).rejects.toThrow('401');
		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
	});

	test('should NOT retry on token-expired status when oAuth2Options.skipTokenRefresh is true (legacy request path)', async () => {
		mockThis.getCredentials.mockResolvedValue(makeCredentialData());
		const error401 = Object.assign(new Error('401'), { statusCode: 401 });
		mockThis.helpers.request.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockNode,
				mockAdditionalData,
				{ skipTokenRefresh: true },
				false,
			),
		).rejects.toThrow('401');
		expect(mockThis.helpers.request).toHaveBeenCalledTimes(1);
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
	});
});

describe('requestOAuth2 - client credentials initial token fetch', () => {
	const baseUrl = 'https://api.example.com';
	const tokenUrl = 'https://auth.example.com';
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	(mockAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
	mockAdditionalData.ssrfBridge = undefined;

	beforeEach(() => {
		nock.cleanAll();
		vi.resetAllMocks();
		mockNode.name = 'test-node';
		mockNode.credentials = {
			testOAuth2: { id: 'cred-id', name: 'cred-name' },
		};
	});

	test('should not send scope parameter when scope is empty', async () => {
		mockThis.getCredentials.mockResolvedValue({
			clientId: 'client-id',
			clientSecret: 'client-secret',
			grantType: 'clientCredentials',
			accessTokenUrl: `${tokenUrl}/token`,
			authentication: 'body',
			scope: '',
			oauthTokenData: undefined,
		});

		// Token endpoint must NOT receive scope in body
		nock(tokenUrl)
			.post('/token', (body) => !('scope' in body) || body.scope === undefined)
			.reply(
				200,
				{ access_token: 'new-token', token_type: 'bearer' },
				{ 'content-type': 'application/json' },
			);

		nock(baseUrl).get('/data').reply(200, { success: true });

		mockThis.helpers.httpRequest.mockResolvedValueOnce({ success: true });

		await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true, // isN8nRequest
		);

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer new-token' }),
			}),
		);
	});

	test('should send scope parameter when scope is set', async () => {
		mockThis.getCredentials.mockResolvedValue({
			clientId: 'client-id',
			clientSecret: 'client-secret',
			grantType: 'clientCredentials',
			accessTokenUrl: `${tokenUrl}/token`,
			authentication: 'body',
			scope: 'read write',
			oauthTokenData: undefined,
		});

		nock(tokenUrl)
			.post('/token', (body) => body.scope === 'read write')
			.reply(
				200,
				{ access_token: 'scoped-token', token_type: 'bearer' },
				{ 'content-type': 'application/json' },
			);

		mockThis.helpers.httpRequest.mockResolvedValueOnce({ data: 'ok' });

		await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true,
		);

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer scoped-token' }),
			}),
		);
	});

	test('should throw OperationalError with clear message when token acquisition fails', async () => {
		mockThis.getCredentials.mockResolvedValue({
			clientId: 'client-id',
			clientSecret: 'wrong-secret',
			grantType: 'clientCredentials',
			accessTokenUrl: `${tokenUrl}/token`,
			authentication: 'body',
			scope: '',
			oauthTokenData: undefined,
		});

		nock(tokenUrl)
			.post('/token')
			.reply(
				400,
				{ error: 'invalid_client', error_description: 'Invalid client credentials' },
				{ 'content-type': 'application/json' },
			);

		const promise = requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true,
		);

		await expect(promise).rejects.toThrow(OperationalError);
		await expect(promise).rejects.toThrow('Failed to acquire OAuth2 access token');
	});
});

describe('requestOAuth2 - preAuthentication', () => {
	const baseUrl = 'https://api.example.com';
	const tokenUrl = 'https://auth.example.com';
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	mockAdditionalData.ssrfBridge = undefined;

	const credentialData = () => ({
		clientId: 'client-id',
		clientSecret: 'client-secret',
		grantType: 'authorizationCode',
		authUrl: `${tokenUrl}/auth`,
		accessTokenUrl: `${tokenUrl}/token`,
		authentication: 'body',
		scope: 'openid',
		oauthTokenData: {
			access_token: 'raw-token',
			refresh_token: 'old-refresh',
			token_type: 'bearer',
		},
	});

	beforeEach(() => {
		nock.cleanAll();
		vi.resetAllMocks();
		mockNode.name = 'test-node';
		mockNode.credentials = {
			testOAuth2: { id: 'cred-id', name: 'cred-name' },
		};
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: { access_token: 'raw-token' },
		} as unknown as ICredentialDataDecryptedObject);
	});

	test('initial path: signs request with token transformed by preAuthentication', async () => {
		mockThis.getCredentials.mockResolvedValue(credentialData());
		mockAdditionalData.credentialsHelper.runPreAuthentication.mockResolvedValue({
			oauthTokenData: {
				access_token: 'transformed-token',
				token_type: 'bearer',
			},
		});

		mockThis.helpers.httpRequest.mockResolvedValueOnce({ ok: true });

		await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true,
		);

		expect(mockAdditionalData.credentialsHelper.runPreAuthentication).toHaveBeenCalled();
		const preAuthCall = mockAdditionalData.credentialsHelper.runPreAuthentication.mock.calls[0];
		expect(preAuthCall[2]).toBe('testOAuth2');
		// runPreAuthentication is the non-persisting variant — must not call updateCredentials
		expect(mockAdditionalData.credentialsHelper.updateCredentials).not.toHaveBeenCalled();
		expect(mockThis.helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer transformed-token' }),
			}),
		);
	});

	test('initial path: undefined preAuthentication leaves request untouched', async () => {
		mockThis.getCredentials.mockResolvedValue(credentialData());
		mockAdditionalData.credentialsHelper.runPreAuthentication.mockResolvedValue(undefined);
		mockThis.helpers.httpRequest.mockResolvedValueOnce({ ok: true });

		await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true,
		);

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer raw-token' }),
			}),
		);
	});

	test('refresh path: retry signs with preAuthentication-transformed refreshed token and persists it', async () => {
		mockThis.getCredentials.mockResolvedValue(credentialData());

		// preAuthentication is called twice (initial + refresh). Initial returns undefined
		// so the 401 fires; refresh returns a transformed token.
		mockAdditionalData.credentialsHelper.runPreAuthentication
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({
				oauthTokenData: {
					access_token: 'transformed-refreshed',
					refresh_token: 'new-refresh',
					token_type: 'bearer',
				},
			});

		nock(tokenUrl).post('/token').reply(200, {
			access_token: 'raw-refreshed',
			refresh_token: 'new-refresh',
			token_type: 'bearer',
		});

		mockThis.helpers.httpRequest.mockRejectedValueOnce(
			Object.assign(new Error('401'), { response: { status: 401 } }),
		);
		mockThis.helpers.httpRequest.mockResolvedValueOnce({ ok: true });

		const result = await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true,
		);

		expect(result).toEqual({ ok: true });
		expect(mockThis.helpers.httpRequest).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: 'Bearer transformed-refreshed',
				}),
			}),
		);
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledWith(
			mockNode.credentials!.testOAuth2,
			'testOAuth2',
			expect.objectContaining({
				oauthTokenData: expect.objectContaining({ access_token: 'transformed-refreshed' }),
			}),
			mockAdditionalData,
		);
	});

	test('refresh path: undefined preAuthentication signs retry with raw refreshed token', async () => {
		mockThis.getCredentials.mockResolvedValue(credentialData());
		mockAdditionalData.credentialsHelper.runPreAuthentication.mockResolvedValue(undefined);

		nock(tokenUrl).post('/token').reply(200, {
			access_token: 'raw-refreshed',
			token_type: 'bearer',
		});

		mockThis.helpers.httpRequest.mockRejectedValueOnce(
			Object.assign(new Error('401'), { response: { status: 401 } }),
		);
		mockThis.helpers.httpRequest.mockResolvedValueOnce({ ok: true });

		await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true,
		);

		expect(mockThis.helpers.httpRequest).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer raw-refreshed' }),
			}),
		);
	});

	test('refreshOAuth2Token: returns transformed data after preAuthentication', async () => {
		mockThis.getCredentials.mockResolvedValue(credentialData());
		mockAdditionalData.credentialsHelper.runPreAuthentication.mockResolvedValue({
			oauthTokenData: {
				access_token: 'transformed-refreshed',
				refresh_token: 'new-refresh',
				token_type: 'bearer',
			},
		});

		nock(tokenUrl).post('/token').reply(200, {
			access_token: 'raw-refreshed',
			refresh_token: 'new-refresh',
			token_type: 'bearer',
		});

		const result = await refreshOAuth2Token.call(
			mockThis,
			'testOAuth2',
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual(expect.objectContaining({ access_token: 'transformed-refreshed' }));
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledWith(
			mockNode.credentials!.testOAuth2,
			'testOAuth2',
			expect.objectContaining({
				oauthTokenData: expect.objectContaining({ access_token: 'transformed-refreshed' }),
			}),
			mockAdditionalData,
		);
	});
});

describe('requestOAuth2 - concurrent refresh serialization', () => {
	const baseUrl = 'https://api.example.com';
	const tokenUrl = 'https://auth.example.com';
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	(mockAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
	mockAdditionalData.ssrfBridge = undefined;

	const credentialData = () => ({
		clientId: 'test-client-id',
		clientSecret: 'test-client-secret',
		grantType: 'clientCredentials',
		accessTokenUrl: `${tokenUrl}/token`,
		authentication: 'body',
		scope: 'read',
		oauthTokenData: { access_token: 'expired-token', token_type: 'bearer' },
	});

	const error401 = () => Object.assign(new Error('401'), { response: { status: 401 } });

	const call = async () =>
		await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			undefined,
			true,
		);

	beforeEach(() => {
		nock.cleanAll();
		vi.resetAllMocks();
		mockNode.name = 'test-node';
		mockNode.credentials = { testOAuth2: { id: 'cred-id', name: 'cred-name' } };
		mockThis.getCredentials.mockResolvedValue(credentialData());
		// Recheck reads the stored token; unchanged by default so the refresh proceeds.
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: { access_token: 'expired-token', token_type: 'bearer' },
		} as unknown as ICredentialDataDecryptedObject);
	});

	test('coalesces concurrent refreshes of the same credential into one network call', async () => {
		// Single interceptor IS the assertion: a second refresh finds none and rejects.
		const tokenScope = nock(tokenUrl)
			.post('/token')
			.reply(200, { access_token: 'new-token', token_type: 'bearer' });

		mockThis.helpers.httpRequest
			.mockRejectedValueOnce(error401())
			.mockRejectedValueOnce(error401())
			.mockResolvedValue({ success: true });

		const [r1, r2] = await Promise.all([call(), call()]);

		expect(r1).toEqual({ success: true });
		expect(r2).toEqual({ success: true });
		expect(tokenScope.isDone()).toBe(true);
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledTimes(1);
	});

	test('adopts the stored token without a network refresh when it already rotated', async () => {
		// No /token interceptor: a network refresh would throw on an unmatched request.
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: { access_token: 'rotated-elsewhere', token_type: 'bearer' },
		} as unknown as ICredentialDataDecryptedObject);

		mockThis.helpers.httpRequest
			.mockRejectedValueOnce(error401())
			.mockResolvedValue({ success: true });

		const result = await call();

		expect(result).toEqual({ success: true });
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
		expect(mockThis.helpers.httpRequest).toHaveBeenLastCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer rotated-elsewhere' }),
			}),
		);
	});

	test('refreshes when oAuth2Options.property resolves to an unchanged nested token', async () => {
		// Slack-style credential: the signing token comes from a nested path, not the
		// top-level access_token. The fencing check must compare the same nested value,
		// otherwise it always reports "rotated elsewhere" and never refreshes.
		const property = 'authed_user.access_token';
		const storedTokenData = {
			access_token: 'bot-token',
			authed_user: { access_token: 'user-token' },
			token_type: 'bearer',
		};
		mockThis.getCredentials.mockResolvedValue({
			...credentialData(),
			oauthTokenData: storedTokenData,
		});
		// Post-lease re-read returns the same nested token: no concurrent refresh happened.
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: storedTokenData,
		} as unknown as ICredentialDataDecryptedObject);

		const tokenScope = nock(tokenUrl)
			.post('/token')
			.reply(200, { access_token: 'new-token', token_type: 'bearer' });
		mockThis.helpers.httpRequest
			.mockRejectedValueOnce(error401())
			.mockResolvedValue({ success: true });

		const result = await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			{ tokenType: 'Bearer', property },
			true,
		);

		expect(result).toEqual({ success: true });
		expect(tokenScope.isDone()).toBe(true);
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledTimes(1);
	});

	test('adopts the stored token when oAuth2Options.property nested token already rotated', async () => {
		// Same Slack-style credential, but the nested token changed between reads → another
		// process refreshed it. No /token interceptor: a network refresh would throw.
		const property = 'authed_user.access_token';
		mockThis.getCredentials.mockResolvedValue({
			...credentialData(),
			oauthTokenData: {
				access_token: 'bot-token',
				authed_user: { access_token: 'user-token' },
				token_type: 'bearer',
			},
		});
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: {
				access_token: 'bot-token',
				authed_user: { access_token: 'user-token-rotated' },
				token_type: 'bearer',
			},
		} as unknown as ICredentialDataDecryptedObject);

		mockThis.helpers.httpRequest
			.mockRejectedValueOnce(error401())
			.mockResolvedValue({ success: true });

		const result = await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{ method: 'GET', url: `${baseUrl}/data` },
			mockNode,
			mockAdditionalData,
			{ tokenType: 'Bearer', property },
			true,
		);

		expect(result).toEqual({ success: true });
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).not.toHaveBeenCalled();
		expect(mockThis.helpers.httpRequest).toHaveBeenLastCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer user-token-rotated' }),
			}),
		);
	});

	test('rejects all waiters on a failed refresh and clears the map for a later retry', async () => {
		const failScope = nock(tokenUrl).post('/token').reply(500, { error: 'server_error' });
		mockThis.helpers.httpRequest
			.mockRejectedValueOnce(error401())
			.mockRejectedValueOnce(error401());

		const results = await Promise.allSettled([call(), call()]);

		expect(results[0].status).toBe('rejected');
		expect(results[1].status).toBe('rejected');
		expect(failScope.isDone()).toBe(true);

		// Map cleared on settle → a fresh attempt re-refreshes and succeeds.
		nock(tokenUrl).post('/token').reply(200, { access_token: 'new-token', token_type: 'bearer' });
		mockThis.helpers.httpRequest.mockReset();
		mockThis.helpers.httpRequest
			.mockRejectedValueOnce(error401())
			.mockResolvedValue({ success: true });

		await expect(call()).resolves.toEqual({ success: true });
	});

	test('refreshes without a lease when lease acquisition times out', async () => {
		const withLeaseSpy = vi
			.spyOn(Container.get(LockService), 'withLease')
			.mockRejectedValueOnce(new LockAcquisitionTimeoutError('Timed out waiting for lock'));
		const tokenScope = nock(tokenUrl)
			.post('/token')
			.reply(200, { access_token: 'new-token', token_type: 'bearer' });
		mockThis.helpers.httpRequest
			.mockRejectedValueOnce(error401())
			.mockResolvedValue({ success: true });

		await expect(call()).resolves.toEqual({ success: true });
		expect(tokenScope.isDone()).toBe(true);
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledTimes(1);
		withLeaseSpy.mockRestore();
	});

	test('wraps the refresh in LockService.withLease keyed by the credential id', async () => {
		// In-process the coalescing map masks the lock, so this is the only proof the
		// (cross-process) lock path is actually wired.
		const withLeaseSpy = vi.spyOn(Container.get(LockService), 'withLease');
		nock(tokenUrl).post('/token').reply(200, { access_token: 'new-token', token_type: 'bearer' });
		mockThis.helpers.httpRequest
			.mockRejectedValueOnce(error401())
			.mockResolvedValue({ success: true });

		await call();

		expect(withLeaseSpy).toHaveBeenCalledWith(
			LockNamespace.CREDENTIALS,
			'cred-id',
			expect.any(Function),
			expect.objectContaining({
				waitTimeoutMs: expect.any(Number),
				leaseTtlMs: expect.any(Number),
			}),
		);
		withLeaseSpy.mockRestore();
	});
});

describe('requestOAuth2 - single-use request bodies', () => {
	const baseUrl = 'https://api.example.com';
	const tokenUrl = 'https://auth.example.com';
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	(mockAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
	mockAdditionalData.ssrfBridge = undefined;

	const mockTokenRefresh = () =>
		nock(tokenUrl).post('/token').reply(200, { access_token: 'new-token', token_type: 'bearer' });

	const buildFormData = () => {
		const formData = new FormData();
		formData.append('file', Buffer.from('content'), { filename: 'file.txt' });
		return formData;
	};

	beforeEach(() => {
		nock.cleanAll();
		vi.resetAllMocks();
		mockNode.name = 'test-node';
		mockNode.credentials = { testOAuth2: { id: 'cred-id', name: 'cred-name' } };
		mockAdditionalData.credentialsHelper.getDecrypted.mockResolvedValue({
			oauthTokenData: { access_token: 'expired-token' },
		} as unknown as ICredentialDataDecryptedObject);
		mockThis.getCredentials.mockResolvedValue({
			clientId: 'test-client-id',
			clientSecret: 'test-client-secret',
			grantType: 'clientCredentials',
			accessTokenUrl: `${tokenUrl}/token`,
			authentication: 'body',
			scope: 'read',
			oauthTokenData: { access_token: 'expired-token', token_type: 'bearer' },
		});
	});

	test('surfaces the original 401 instead of replaying a FormData body (httpRequest path)', async () => {
		mockTokenRefresh();
		const error401 = Object.assign(new Error('401 - scope does not match'), {
			response: { status: 401 },
		});
		mockThis.helpers.httpRequest.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'POST', url: `${baseUrl}/upload`, body: buildFormData() },
				mockNode,
				mockAdditionalData,
				undefined,
				true,
			),
		).rejects.toBe(error401);

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
		// The refresh still ran and persisted, so the next execution starts with a valid token
		expect(
			mockAdditionalData.credentialsHelper.updateCredentialsOauthTokenData,
		).toHaveBeenCalledTimes(1);
	});

	test('surfaces the original 401 instead of replaying a stream body (httpRequest path)', async () => {
		mockTokenRefresh();
		const error401 = Object.assign(new Error('401'), { response: { status: 401 } });
		mockThis.helpers.httpRequest.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'POST', url: `${baseUrl}/upload`, body: Readable.from(['content']) },
				mockNode,
				mockAdditionalData,
				undefined,
				true,
			),
		).rejects.toBe(error401);

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
	});

	test('surfaces the original 401 when a formData descriptor field is a stream (legacy path)', async () => {
		mockTokenRefresh();
		const error401 = Object.assign(new Error('401'), { statusCode: 401 });
		mockThis.helpers.request.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{
					method: 'POST',
					uri: `${baseUrl}/upload`,
					formData: {
						minorEdit: 'true',
						file: { value: Readable.from(['content']), options: { filename: 'file.txt' } },
					},
				},
				mockNode,
				mockAdditionalData,
			),
		).rejects.toBe(error401);

		expect(mockThis.helpers.request).toHaveBeenCalledTimes(1);
	});

	test('surfaces the original 401 when a multipart body field is a stream (legacy path)', async () => {
		mockTokenRefresh();
		const error401 = Object.assign(new Error('401'), { statusCode: 401 });
		mockThis.helpers.request.mockRejectedValueOnce(error401);

		// The legacy transport merges body fields into the form payload under an
		// explicit multipart content-type, so their streams are single-use too
		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{
					method: 'POST',
					uri: `${baseUrl}/upload`,
					headers: { 'Content-Type': 'multipart/form-data' },
					body: { file: { value: Readable.from(['content']), options: { filename: 'file.txt' } } },
				},
				mockNode,
				mockAdditionalData,
			),
		).rejects.toBe(error401);

		expect(mockThis.helpers.request).toHaveBeenCalledTimes(1);
	});

	test('surfaces the original 401 when formData is a FormData instance (legacy path)', async () => {
		mockTokenRefresh();
		const error401 = Object.assign(new Error('401'), { statusCode: 401 });
		mockThis.helpers.request.mockRejectedValueOnce(error401);

		await expect(
			requestOAuth2.call(
				mockThis,
				'testOAuth2',
				{ method: 'POST', uri: `${baseUrl}/upload`, formData: buildFormData() },
				mockNode,
				mockAdditionalData,
			),
		).rejects.toBe(error401);

		expect(mockThis.helpers.request).toHaveBeenCalledTimes(1);
	});

	test('still retries when the formData descriptor holds only replayable values (legacy path)', async () => {
		mockTokenRefresh();
		const error401 = Object.assign(new Error('401'), { statusCode: 401 });
		mockThis.helpers.request.mockRejectedValueOnce(error401).mockResolvedValueOnce({ ok: true });

		const result = await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{
				method: 'POST',
				uri: `${baseUrl}/upload`,
				formData: {
					minorEdit: 'true',
					file: { value: Buffer.from('content'), options: { filename: 'file.txt' } },
					tags: ['a', 'b'],
				},
			},
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({ ok: true });
		expect(mockThis.helpers.request).toHaveBeenCalledTimes(2);
	});

	test('resolves with the original 401 response for a single-use body under simple:false + resolveWithFullResponse (legacy path)', async () => {
		mockTokenRefresh();
		const response = { statusCode: 401, body: 'Unauthorized' };
		mockThis.helpers.request.mockResolvedValueOnce(response);

		const result = await requestOAuth2.call(
			mockThis,
			'testOAuth2',
			{
				method: 'POST',
				uri: `${baseUrl}/upload`,
				simple: false,
				resolveWithFullResponse: true,
				formData: { file: { value: Readable.from(['x']), options: { filename: 'f' } } },
			},
			mockNode,
			mockAdditionalData,
		);

		expect(result).toBe(response);
		expect(mockThis.helpers.request).toHaveBeenCalledTimes(1);
	});
});
