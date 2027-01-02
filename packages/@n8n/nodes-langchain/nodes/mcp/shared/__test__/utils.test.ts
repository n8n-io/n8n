import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { proxyFetch } from '@n8n/ai-utilities';
import { createResultError, createResultOk } from '@n8n/utils/result';
import type {
	ICredentialDataDecryptedObject,
	IExecuteFunctions,
	INode,
	LiteralMcpRegistryConnection,
	NodeEgressFilter,
	PrepareMcpRegistryConnectionInput,
} from 'n8n-workflow';
import type { Mock, MockedClass, MockedFunction } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { expect } from 'vitest';

import type { McpAuthenticationOption } from '../types';
import {
	connectMcpClient,
	connectMcpClientForCredential,
	getAuthHeaders,
	isMcpContentArray,
	mapToNodeOperationError,
	tryRefreshAiGatewayToken,
	tryRefreshOAuth2Token,
} from '../utils';

vi.mock('@modelcontextprotocol/sdk/client/index.js');
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js');
vi.mock('@modelcontextprotocol/sdk/client/sse.js');
vi.mock('@n8n/ai-utilities', async () => {
	const actual = await vi.importActual('@n8n/ai-utilities');
	return {
		...(actual as Record<string, unknown>),
		proxyFetch: vi.fn(),
	};
});

const MockedClient = Client as MockedClass<typeof Client>;
const MockedStreamableHTTPClientTransport = StreamableHTTPClientTransport as MockedClass<
	typeof StreamableHTTPClientTransport
>;
const MockedSSEClientTransport = SSEClientTransport as MockedClass<typeof SSEClientTransport>;

const createTestEgressFilter = (): NodeEgressFilter => ({
	validateUrl: vi.fn().mockResolvedValue(createResultOk(undefined)),
	validateConnectionHost: vi.fn().mockReturnValue(createResultOk(undefined)),
	createSecureLookup: vi.fn(),
	validateRedirectSync: vi.fn(),
});

/** Every credential type that drives the OAuth2 bearer flow. */
const oauth2AuthOptions = ['mcpOAuth2Api', 'oAuth2Api'] as McpAuthenticationOption[];

describe('utils', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('isMcpContentArray', () => {
		it('should reject sparse arrays', () => {
			expect(isMcpContentArray(new Array(1))).toBe(false);
		});
	});

	describe('tryRefreshAiGatewayToken', () => {
		const aiGatewayType = 'n8nConnectFirecrawlMcpAiGatewayApi';

		it('should replace the expired token and keep the other headers', async () => {
			const ctx = mockDeep<IExecuteFunctions>();
			ctx.getCredentials.mockResolvedValue({ token: 'fresh' });

			const headers = await tryRefreshAiGatewayToken(ctx, aiGatewayType, {
				Foo: 'bar',
				authorization: 'Bearer expired',
			});

			expect(ctx.getCredentials).toHaveBeenCalledWith(aiGatewayType);
			expect(headers).toEqual({ Foo: 'bar', Authorization: 'Bearer fresh' });
		});

		it('should return null when the credential has no token', async () => {
			const ctx = mockDeep<IExecuteFunctions>();
			ctx.getCredentials.mockResolvedValue({});

			expect(await tryRefreshAiGatewayToken(ctx, aiGatewayType)).toBeNull();
		});

		it('should throw the mint error instead of returning null', async () => {
			const ctx = mockDeep<IExecuteFunctions>();
			ctx.getCredentials.mockRejectedValue(new Error('No Gateway credits left'));

			await expect(tryRefreshAiGatewayToken(ctx, aiGatewayType)).rejects.toThrow(
				'No Gateway credits left',
			);
		});
	});

	describe('tryRefreshOAuth2Token', () => {
		it.each(oauth2AuthOptions)(
			'should refresh an OAuth2 token without headers for %s',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				ctx.helpers.refreshOAuth2Token.mockResolvedValue({
					access_token: 'new-access-token',
				});

				const headers = await tryRefreshOAuth2Token(ctx, authentication);

				expect(headers).toEqual({ Authorization: 'Bearer new-access-token' });
				expect(ctx.helpers.refreshOAuth2Token).toHaveBeenCalledWith(authentication);
			},
		);

		it.each(oauth2AuthOptions)(
			'should refresh an OAuth2 token with headers for %s',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				ctx.helpers.refreshOAuth2Token.mockResolvedValue({
					access_token: 'new-access-token',
				});

				const headers = await tryRefreshOAuth2Token(ctx, authentication, {
					Foo: 'bar',
					authorization: 'Bearer old-access-token',
				});

				expect(headers).toEqual({
					Foo: 'bar',
					Authorization: 'Bearer new-access-token',
				});
			},
		);

		it('should return null if the authentication method is not an OAuth2 credential', async () => {
			const ctx = mockDeep<IExecuteFunctions>();

			const headers = await tryRefreshOAuth2Token(ctx, 'headerAuth');

			expect(headers).toBeNull();
		});

		it.each(oauth2AuthOptions)(
			'should return null for %s if the refreshOAuth2Token returns no access_token',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				ctx.helpers.refreshOAuth2Token.mockResolvedValue({
					access_token: null,
				});

				const headers = await tryRefreshOAuth2Token(ctx, authentication);

				expect(headers).toBeNull();
			},
		);

		it.each(oauth2AuthOptions)(
			'should return null for %s if the refreshOAuth2Token throws an error',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				ctx.helpers.refreshOAuth2Token.mockRejectedValue(
					new Error('Failed to refresh OAuth2 token'),
				);

				const headers = await tryRefreshOAuth2Token(ctx, authentication);

				expect(headers).toBeNull();
			},
		);
	});

	describe('getAuthHeaders', () => {
		it.each(oauth2AuthOptions)(
			'should return the headers and credentials for %s',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				const credentials = {
					oauthTokenData: {
						access_token: 'access-token',
					},
				};
				ctx.getCredentials.mockResolvedValue(credentials);

				const result = await getAuthHeaders(ctx, authentication);

				expect(ctx.getCredentials).toHaveBeenCalledWith(authentication);
				expect(result).toEqual({
					headers: { Authorization: 'Bearer access-token' },
					credentials,
				});
				expect(ctx.helpers.refreshOAuth2Token).not.toHaveBeenCalled();
			},
		);

		it.each(oauth2AuthOptions)(
			'should not send an undefined bearer token when %s token data is empty',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				const credentials = {
					clientId: 'client-id',
					clientSecret: 'client-secret',
					accessTokenUrl: 'https://auth.example.com/token',
					grantType: 'clientCredentials',
					authentication: 'header',
					useDynamicClientRegistration: false,
					oauthTokenData: {},
				};
				ctx.getCredentials.mockResolvedValue(credentials);

				const result = await getAuthHeaders(ctx, authentication);

				expect(ctx.helpers.refreshOAuth2Token).not.toHaveBeenCalled();
				expect(result).toEqual({ credentials });
				expect(result.headers?.Authorization).not.toBe('Bearer undefined');
			},
		);

		it.each(oauth2AuthOptions)(
			'should not set headers when %s token data is undefined',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				const credentials = {
					clientId: 'client-id',
					clientSecret: 'client-secret',
					accessTokenUrl: 'https://auth.example.com/token',
					grantType: 'clientCredentials',
					authentication: 'header',
					useDynamicClientRegistration: false,
					oauthTokenData: undefined,
				};
				ctx.getCredentials.mockResolvedValue(credentials);

				const result = await getAuthHeaders(ctx, authentication);

				expect(ctx.helpers.refreshOAuth2Token).not.toHaveBeenCalled();
				expect(result).toEqual({ credentials });
				expect(result.headers).toBeUndefined();
			},
		);

		it.each(oauth2AuthOptions)(
			'should ignore a provider expiry field for %s when the internal expiry is unknown',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				const credentials = {
					oauthTokenData: {
						access_token: 'access-token',
						refresh_token: 'refresh-token',
						expires_at: '1700000060',
					},
				};
				ctx.getCredentials.mockResolvedValue(credentials);

				const result = await getAuthHeaders(ctx, authentication);

				expect(result).toEqual({
					headers: { Authorization: 'Bearer access-token' },
					credentials,
				});
				expect(ctx.helpers.refreshOAuth2Token).not.toHaveBeenCalled();
			},
		);

		it.each(oauth2AuthOptions)(
			'should not proactively refresh legacy %s credentials without an absolute expiry',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				const credentials = {
					oauthTokenData: {
						access_token: 'access-token',
						refresh_token: 'refresh-token',
						expires_in: '3600',
					},
				};
				ctx.getCredentials.mockResolvedValue(credentials);

				const result = await getAuthHeaders(ctx, authentication);

				expect(result.headers).toEqual({ Authorization: 'Bearer access-token' });
				expect(ctx.helpers.refreshOAuth2Token).not.toHaveBeenCalled();
			},
		);

		it.each(oauth2AuthOptions)(
			'should refresh %s credentials before the access token expires',
			async (authentication) => {
				const now = 1_700_000_000_000;
				vi.spyOn(Date, 'now').mockReturnValue(now);
				const ctx = mockDeep<IExecuteFunctions>();
				const credentials = {
					oauthTokenData: {
						access_token: 'access-token',
						refresh_token: 'refresh-token',
						n8n_expires_at: String(now + 60_000),
					},
				};
				ctx.getCredentials.mockResolvedValue(credentials);
				ctx.helpers.refreshOAuth2Token.mockResolvedValue({
					access_token: 'new-access-token',
				});

				const result = await getAuthHeaders(ctx, authentication);

				expect(result.headers).toEqual({ Authorization: 'Bearer new-access-token' });
				expect(ctx.helpers.refreshOAuth2Token).toHaveBeenCalledWith(authentication);
			},
		);

		it('should refresh an expiring client credentials token without a refresh token', async () => {
			const now = 1_700_000_000_000;
			vi.spyOn(Date, 'now').mockReturnValue(now);
			const ctx = mockDeep<IExecuteFunctions>();
			ctx.getCredentials.mockResolvedValue({
				grantType: 'clientCredentials',
				oauthTokenData: {
					access_token: 'access-token',
					expires_in: 3600,
					n8n_expires_at: String(now + 60_000),
				},
			});
			ctx.helpers.refreshOAuth2Token.mockResolvedValue({ access_token: 'new-access-token' });

			const result = await getAuthHeaders(ctx, 'mcpOAuth2Api');

			expect(result.headers).toEqual({ Authorization: 'Bearer new-access-token' });
			expect(ctx.helpers.refreshOAuth2Token).toHaveBeenCalledWith('mcpOAuth2Api');
		});

		it.each(oauth2AuthOptions)(
			'should not refresh %s credentials when the access token is still valid',
			async (authentication) => {
				const now = 1_700_000_000_000;
				vi.spyOn(Date, 'now').mockReturnValue(now);
				const ctx = mockDeep<IExecuteFunctions>();
				const credentials = {
					oauthTokenData: {
						access_token: 'access-token',
						refresh_token: 'refresh-token',
						n8n_expires_at: String(now + 10 * 60_000),
					},
				};
				ctx.getCredentials.mockResolvedValue(credentials);

				const result = await getAuthHeaders(ctx, authentication);

				expect(result.headers).toEqual({ Authorization: 'Bearer access-token' });
				expect(ctx.helpers.refreshOAuth2Token).not.toHaveBeenCalled();
			},
		);

		it.each(oauth2AuthOptions)(
			'should not immediately refresh a short-lived %s token',
			async (authentication) => {
				const now = 1_700_000_000_000;
				vi.spyOn(Date, 'now').mockReturnValue(now);
				const ctx = mockDeep<IExecuteFunctions>();
				const credentials = {
					oauthTokenData: {
						access_token: 'access-token',
						refresh_token: 'refresh-token',
						expires_in: '60',
						n8n_expires_at: String(now + 60_000),
					},
				};
				ctx.getCredentials.mockResolvedValue(credentials);

				const result = await getAuthHeaders(ctx, authentication);

				expect(result.headers).toEqual({ Authorization: 'Bearer access-token' });
				expect(ctx.helpers.refreshOAuth2Token).not.toHaveBeenCalled();
			},
		);

		it('should return the headers and credentials for headerAuth', async () => {
			const ctx = mockDeep<IExecuteFunctions>();
			const credentials = {
				name: 'Foo',
				value: 'bar',
			};
			ctx.getCredentials.mockResolvedValue(credentials);

			const result = await getAuthHeaders(ctx, 'headerAuth');

			expect(result).toEqual({ headers: { Foo: 'bar' }, credentials });
		});

		it('should return the headers and credentials for bearerAuth', async () => {
			const ctx = mockDeep<IExecuteFunctions>();
			const credentials = {
				token: 'access-token',
			};
			ctx.getCredentials.mockResolvedValue(credentials);

			const result = await getAuthHeaders(ctx, 'bearerAuth');

			expect(result).toEqual({
				headers: { Authorization: 'Bearer access-token' },
				credentials,
			});
		});

		it.each<{
			case: string;
			credentials: ICredentialDataDecryptedObject;
			headers?: Record<string, string>;
		}>([
			{
				case: 'the minted token',
				credentials: { token: 'minted' },
				headers: { Authorization: 'Bearer minted' },
			},
			{ case: 'no headers without a token', credentials: {}, headers: undefined },
		])('should return $case for a Gateway credits credential', async ({ credentials, headers }) => {
			const ctx = mockDeep<IExecuteFunctions>();
			ctx.getCredentials.mockResolvedValue(credentials);

			const result = await getAuthHeaders(ctx, 'n8nConnectFirecrawlMcpAiGatewayApi');

			expect(ctx.getCredentials).toHaveBeenCalledWith('n8nConnectFirecrawlMcpAiGatewayApi');
			expect(result).toEqual(headers ? { headers, credentials } : { credentials });
		});

		it('should return the headers and credentials for multipleHeadersAuth', async () => {
			const ctx = mockDeep<IExecuteFunctions>();
			const credentials = {
				headers: {
					values: [
						{ name: 'Foo', value: 'bar' },
						{ name: 'Test', value: '123' },
					],
				},
			};
			ctx.getCredentials.mockResolvedValue(credentials);

			const result = await getAuthHeaders(ctx, 'multipleHeadersAuth');

			expect(result).toEqual({
				headers: { Foo: 'bar', Test: '123' },
				credentials,
			});
		});

		it('should return an empty object for none', async () => {
			const ctx = mockDeep<IExecuteFunctions>();

			const result = await getAuthHeaders(ctx, 'none');

			expect(result).toEqual({});
		});

		it('should return an empty object for an unknown authentication method', async () => {
			const ctx = mockDeep<IExecuteFunctions>();

			const result = await getAuthHeaders(ctx, 'unknown' as McpAuthenticationOption);

			expect(result).toEqual({});
		});

		it('should apply a native OAuth2 credential', async () => {
			const ctx = mockDeep<IExecuteFunctions>();
			const credentials = { oauthTokenData: { access_token: 'github-token' } };
			ctx.getCredentials.mockResolvedValue(credentials);

			const result = await getAuthHeaders(ctx, 'githubOAuth2Api');

			expect(result).toEqual({
				headers: { Authorization: 'Bearer github-token' },
				credentials,
			});
		});

		it.each([
			'headerAuth',
			'bearerAuth',
			'mcpOAuth2Api',
			'oAuth2Api',
			'multipleHeadersAuth',
		] as McpAuthenticationOption[])(
			'should return an empty object for %s when it fails',
			async (authentication) => {
				const ctx = mockDeep<IExecuteFunctions>();
				ctx.getCredentials.mockRejectedValue(new Error('Failed to get credentials'));

				const result = await getAuthHeaders(ctx, authentication);

				expect(result).toEqual({});
			},
		);
	});
	describe('connectMcpClient', () => {
		const mockClient = {
			connect: vi.fn(),
			close: vi.fn(),
		};

		const mockedProxyFetch = proxyFetch as MockedFunction<typeof proxyFetch>;

		beforeEach(() => {
			vi.clearAllMocks();
			vi.restoreAllMocks();
			mockClient.close = vi.fn();
			mockClient.close.mockResolvedValue(undefined);

			MockedClient.mockImplementation(function () {
				return mockClient as unknown as Client;
			});
		});

		describe.each([
			['httpStreamable', StreamableHTTPClientTransport],
			['sse', SSEClientTransport],
		] as const)('%s transport', (transport, TransportClass) => {
			it('should return cancelled without creating a transport when signal is already aborted', async () => {
				const abort = new AbortController();
				abort.abort();
				const addEventListener = vi.spyOn(abort.signal, 'addEventListener');

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal: abort.signal,
				});

				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.error.type).toBe('cancelled');
					expect(result.error.error.message).toBe('Execution was cancelled');
				}
				expect(TransportClass).not.toHaveBeenCalled();
				expect(mockClient.connect).not.toHaveBeenCalled();
				expect(addEventListener).toHaveBeenCalledWith('abort', expect.any(Function), {
					once: true,
				});
			});

			it('should connect successfully and pass a custom fetch', async () => {
				mockClient.connect.mockResolvedValue(undefined);

				await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer token' },
					name: 'test-client',
					version: 1,
				});

				expect(TransportClass).toHaveBeenCalledTimes(1);

				const [, opts] = (TransportClass as Mock).mock.calls[0];
				expect(opts.fetch).toBeTypeOf('function');
			});

			it('should connect successfully without a signal and not pass requestInit', async () => {
				mockClient.connect.mockResolvedValue(undefined);

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
				});

				expect(result.ok).toBe(true);
				const [, opts] = (TransportClass as Mock).mock.calls[0];
				expect(opts).not.toHaveProperty('requestInit');
			});

			it('should pass the abort signal in requestInit when a signal is provided', async () => {
				mockClient.connect.mockResolvedValue(undefined);
				const abort = new AbortController();

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal: abort.signal,
				});

				expect(result.ok).toBe(true);
				const [, opts] = (TransportClass as Mock).mock.calls[0];
				expect(opts.requestInit).toEqual({ signal: abort.signal });
			});

			it('should attach a once abort listener that closes the client and swallows close rejection', async () => {
				mockClient.connect.mockResolvedValue(undefined);
				mockClient.close.mockRejectedValueOnce(new Error('close failed'));
				const abort = new AbortController();
				const addEventListener = vi.spyOn(abort.signal, 'addEventListener');

				// Save a reference to the original close mock before it gets wrapped
				const closeSpy = mockClient.close;

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal: abort.signal,
				});

				expect(result.ok).toBe(true);
				expect(addEventListener).toHaveBeenCalledWith('abort', expect.any(Function), {
					once: true,
				});

				// Trigger the abort; the listener will call client.close (the wrapper)
				expect(() => abort.abort()).not.toThrow();

				// The original close function should have been called exactly once
				await vi.waitFor(() => expect(closeSpy).toHaveBeenCalledTimes(1));
			});

			it('should remove the abort listener on normal close, preventing double-close on later abort', async () => {
				mockClient.connect.mockResolvedValue(undefined);
				const abort = new AbortController();

				// Save a reference to the original close mock before it gets wrapped
				const closeSpy = mockClient.close;

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal: abort.signal,
				});

				expect(result.ok).toBe(true);
				if (result.ok) {
					// Normal close – triggers the wrapper, which removes the listener and calls originalClose
					await result.result.close();
				}
				abort.abort(); // listener already removed, should not call close again
				await Promise.resolve();

				// Original close called exactly once (not twice)
				expect(closeSpy).toHaveBeenCalledTimes(1);
			});

			it('should return auth error on 401 during connect', async () => {
				mockClient.connect.mockRejectedValueOnce(new Error('Request failed with status 401'));

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer token' },
					name: 'test-client',
					version: 1,
				});

				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.error.type).toBe('auth');
				}
			});

			it('should return connection error on non-auth failure', async () => {
				mockClient.connect.mockRejectedValueOnce(new Error('Connection refused'));

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
				});

				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.error.type).toBe('connection');
				}
			});

			if (transport === 'sse') {
				it('should close the SSE transport when connect fails so EventSource does not reconnect', async () => {
					const closeMock = vi.fn().mockResolvedValue(undefined);
					MockedSSEClientTransport.mockImplementationOnce(function () {
						return { close: closeMock } as unknown as SSEClientTransport;
					});
					mockClient.connect.mockRejectedValueOnce(new Error('Connection refused'));

					const result = await connectMcpClient({
						serverTransport: 'sse',
						secureEgressFilter: createTestEgressFilter(),
						endpointUrl: 'https://example.com/sse',
						name: 'test-client',
						version: 1,
					});

					expect(closeMock).toHaveBeenCalledTimes(1);
					expect(result.ok).toBe(false);
					if (!result.ok) {
						expect(result.error.type).toBe('connection');
						expect(result.error.error.message).toBe('Connection refused');
					}
				});

				it('should swallow SSE transport close rejections and preserve the original connect error', async () => {
					const closeMock = vi.fn().mockRejectedValue(new Error('close failed'));
					MockedSSEClientTransport.mockImplementationOnce(function () {
						return { close: closeMock } as unknown as SSEClientTransport;
					});
					mockClient.connect.mockRejectedValueOnce(new Error('Request failed with status 401'));

					const result = await connectMcpClient({
						serverTransport: 'sse',
						secureEgressFilter: createTestEgressFilter(),
						endpointUrl: 'https://example.com/sse',
						name: 'test-client',
						version: 1,
					});

					expect(closeMock).toHaveBeenCalledTimes(1);
					expect(result.ok).toBe(false);
					if (!result.ok) {
						expect(result.error.type).toBe('auth');
						expect(result.error.error.message).toBe('Request failed with status 401');
					}
				});
			}

			it('should remove the abort listener when connect fails with an auth error', async () => {
				mockClient.connect.mockRejectedValueOnce(new Error('Request failed with status 401'));
				const abort = new AbortController();
				const removeEventListener = vi.spyOn(abort.signal, 'removeEventListener');

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal: abort.signal,
				});

				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.error.type).toBe('auth');
				}
				expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
			});

			it('should remove the abort listener when connect fails with a connection error', async () => {
				mockClient.connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));
				const abort = new AbortController();
				const removeEventListener = vi.spyOn(abort.signal, 'removeEventListener');

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal: abort.signal,
				});

				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.error.type).toBe('connection');
				}
				expect(removeEventListener).toHaveBeenCalledWith('abort', expect.any(Function));
			});

			it('should return cancelled when connect throws AbortError with a signal', async () => {
				const abortError = new Error('The operation was aborted');
				abortError.name = 'AbortError';
				mockClient.connect.mockRejectedValueOnce(abortError);
				const abort = new AbortController();

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal: abort.signal,
				});

				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.error.type).toBe('cancelled');
					expect(result.error.error).toBe(abortError);
				}
			});

			it('should return cancelled when the signal is aborted while connect fails', async () => {
				const abort = new AbortController();
				mockClient.connect.mockImplementationOnce(async () => {
					abort.abort();
					throw new Error('connect failed after cancellation');
				});

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal: abort.signal,
				});

				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.error.type).toBe('cancelled');
				}
			});

			it('should return connection when connect throws AbortError without a signal', async () => {
				const abortError = new Error('The operation was aborted');
				abortError.name = 'AbortError';
				mockClient.connect.mockRejectedValueOnce(abortError);

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
				});

				expect(result.ok).toBe(false);
				if (!result.ok) {
					expect(result.error.type).toBe('connection');
				}
			});

			it('should inject auth headers into fetch requests', async () => {
				mockClient.connect.mockResolvedValue(undefined);
				mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

				await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer my-token' },
					name: 'test-client',
					version: 1,
				});

				// The authFetch function is passed to the transport constructor but never called
				// by the mocked transport. Extract it and invoke directly to test its behavior.
				const [, opts] = (TransportClass as Mock).mock.calls[0];
				await opts.fetch('https://example.com/mcp', {});

				expect(mockedProxyFetch).toHaveBeenCalled();

				const [options] = mockedProxyFetch.mock.calls[0];

				expect(options.input).toBe('https://example.com/mcp');
				expect(new Headers(options.init?.headers).get('authorization')).toBe('Bearer my-token');
			});

			it('should not send auth headers to a cross-origin redirect target', async () => {
				mockClient.connect.mockResolvedValue(undefined);
				mockedProxyFetch
					.mockResolvedValueOnce(
						new Response(null, {
							status: 307,
							headers: { location: 'https://other.example.com/moved' },
						}),
					)
					.mockResolvedValueOnce(new Response('ok', { status: 200 }));

				await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer my-token' },
					name: 'test-client',
					version: 1,
				});

				const [, opts] = (TransportClass as Mock).mock.calls[0];
				await opts.fetch('https://example.com/mcp', {});

				expect(mockedProxyFetch).toHaveBeenCalledTimes(2);
				const [secondCallOptions] = mockedProxyFetch.mock.calls[1];
				expect(secondCallOptions.input.toString()).toBe('https://other.example.com/moved');
				expect(new Headers(secondCallOptions.init?.headers).get('authorization')).toBeNull();
			});

			it('should preserve SDK headers passed as Headers instance', async () => {
				mockClient.connect.mockResolvedValue(undefined);

				const sdkHeaders = new Headers({
					Accept: 'text/event-stream',
					'mcp-protocol-version': '2025-03-26',
				});

				mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

				await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer my-token' },
					name: 'test-client',
					version: 1,
				});

				// Simulate the transport calling authFetch with a Headers instance as init.headers.
				// Headers entries() normalises keys to lowercase, so Accept becomes 'accept'.
				const [, opts] = (TransportClass as Mock).mock.calls[0];
				await opts.fetch('https://example.com', { headers: sdkHeaders });

				const [{ init: callOpts }] = mockedProxyFetch.mock.calls[0];

				expect(new Headers(callOpts?.headers).get('accept')).toBe('text/event-stream');
			});

			it('should retry on 401 response with refreshed headers', async () => {
				mockClient.connect.mockResolvedValue(undefined);

				const onUnauthorized = vi.fn().mockResolvedValue({
					Authorization: 'Bearer refreshed-token',
				});

				mockedProxyFetch
					.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
					.mockResolvedValueOnce(new Response('ok', { status: 200 }));

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer old-token' },
					name: 'test-client',
					version: 1,
					onUnauthorized,
				});

				const [, opts] = (TransportClass as Mock).mock.calls[0];
				await opts.fetch('https://example.com', {});

				expect(result.ok).toBe(true);
				expect(onUnauthorized).toHaveBeenCalledTimes(1);
				expect(mockedProxyFetch).toHaveBeenCalledTimes(2);
			});

			it('should use refreshed headers for subsequent requests', async () => {
				mockClient.connect.mockResolvedValue(undefined);

				const onUnauthorized = vi.fn().mockResolvedValue({
					Authorization: 'Bearer refreshed-token',
				});

				mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

				await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer old-token' },
					name: 'test-client',
					version: 1,
					onUnauthorized,
				});

				const [, opts] = (TransportClass as Mock).mock.calls[0];
				await opts.fetch('https://example.com', {});

				expect(mockedProxyFetch).toHaveBeenCalledTimes(1);
			});

			it('should not retry on 401 when onUnauthorized returns null', async () => {
				mockClient.connect.mockResolvedValue(undefined);

				const onUnauthorized = vi.fn().mockResolvedValue(null);

				mockedProxyFetch.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer token' },
					name: 'test-client',
					version: 1,
					onUnauthorized,
				});

				const [, opts] = (TransportClass as Mock).mock.calls[0];
				await opts.fetch('https://example.com', {});

				expect(result.ok).toBe(true);
				expect(onUnauthorized).toHaveBeenCalledTimes(1);
				expect(mockedProxyFetch).toHaveBeenCalledTimes(1);
			});

			it('should not retry on 401 when onUnauthorized is not provided', async () => {
				mockClient.connect.mockResolvedValue(undefined);

				mockedProxyFetch.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));

				const result = await connectMcpClient({
					serverTransport: transport,
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					headers: { Authorization: 'Bearer token' },
					name: 'test-client',
					version: 1,
				});

				const [, opts] = (TransportClass as Mock).mock.calls[0];
				await opts.fetch('https://example.com', {});

				expect(result.ok).toBe(true);
				expect(mockedProxyFetch).toHaveBeenCalledTimes(1);
			});

			it('should prepare registry connections with proactively refreshed headers', async () => {
				mockClient.connect.mockResolvedValue(undefined);
				const ctx = mockDeep<IExecuteFunctions>();
				ctx.getNode.mockReturnValue({ type: 'test-client', typeVersion: 1 } as unknown as INode);
				ctx.getCredentials.mockResolvedValue({
					oauthTokenData: {
						access_token: 'old-token',
						refresh_token: 'refresh-token',
						n8n_expires_at: '0',
					},
				});
				ctx.helpers.refreshOAuth2Token.mockResolvedValue({
					access_token: 'refreshed-token',
				});
				const credentialType = 'testMcpOAuth2Api' as const;
				ctx.helpers.getSecureEgressFilter.mockReturnValue(createTestEgressFilter());
				const connection: LiteralMcpRegistryConnection = {
					nodeTypeName: '@n8n/mcp-registry.test',
					endpointUrl: 'https://example.com/mcp',
					endpointHostname: 'example.com',
					transport: 'httpStreamable',
					credentialBindings: [{ credentialType, selector: 'oAuth2' }],
					isTemplated: false,
				};
				const prepareConnection = vi.fn((input: PrepareMcpRegistryConnectionInput) => ({
					ok: true as const,
					value: {
						nodeTypeName: connection.nodeTypeName,
						credentialType,
						transport: connection.transport,
						endpointUrl: connection.endpointUrl,
						headers: input.headers ?? {},
						allowedDomains: connection.endpointHostname,
					},
				}));

				await connectMcpClientForCredential(ctx, {
					authentication: credentialType,
					serverTransport: transport,
					endpointUrl: connection.endpointUrl,
					registryCredential: { connection, credentialType, prepareConnection },
					surface: 'MCP Client Tool',
				});

				expect(prepareConnection).toHaveBeenCalledWith(
					expect.objectContaining({
						headers: { Authorization: 'Bearer refreshed-token' },
					}),
				);
			});

			it('should block requests to a target rejected by the instance egress filter', async () => {
				mockClient.connect.mockResolvedValue(undefined);
				mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

				const secureLookup = vi.fn();
				const egressFilter: NodeEgressFilter = {
					validateUrl: vi.fn().mockResolvedValue(createResultError(new Error('Egress blocked'))),
					validateRedirectSync: vi.fn(),
					validateConnectionHost: vi.fn().mockReturnValue(createResultOk(undefined)),
					createSecureLookup: vi.fn().mockReturnValue(secureLookup),
				};

				const ctx = mockDeep<IExecuteFunctions>();
				ctx.getNode.mockReturnValue({ type: 'test-client', typeVersion: 1 } as unknown as INode);
				ctx.helpers.getSecureEgressFilter.mockReturnValue(egressFilter);

				const result = await connectMcpClientForCredential(ctx, {
					authentication: 'none',
					serverTransport: transport,
					endpointUrl: 'https://blocked.example.com/',
					surface: 'MCP Client Tool',
				});

				expect(result.ok).toBe(true);

				const [, opts] = (TransportClass as Mock).mock.calls[0];

				// The egress filter must reject the target before any request is sent.
				await expect(opts.fetch('https://blocked.example.com/', {})).rejects.toThrow(
					'Egress blocked',
				);
				expect(egressFilter.validateUrl).toHaveBeenCalledWith('https://blocked.example.com/');
				expect(mockedProxyFetch).not.toHaveBeenCalled();
			});

			it('should allow requests to a target accepted by the instance egress filter', async () => {
				mockClient.connect.mockResolvedValue(undefined);
				mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

				const secureLookup = vi.fn();
				const egressFilter: NodeEgressFilter = {
					validateUrl: vi.fn().mockResolvedValue(createResultOk(undefined)),
					validateRedirectSync: vi.fn(),
					validateConnectionHost: vi.fn().mockReturnValue(createResultOk(undefined)),
					createSecureLookup: vi.fn().mockReturnValue(secureLookup),
				};

				const ctx = mockDeep<IExecuteFunctions>();
				ctx.getNode.mockReturnValue({ type: 'test-client', typeVersion: 1 } as unknown as INode);
				ctx.helpers.getSecureEgressFilter.mockReturnValue(egressFilter);

				const result = await connectMcpClientForCredential(ctx, {
					authentication: 'none',
					serverTransport: transport,
					endpointUrl: 'https://mcp.example.com/',
					surface: 'MCP Client Tool',
				});

				expect(result.ok).toBe(true);

				const [, opts] = (TransportClass as Mock).mock.calls[0];
				await opts.fetch('https://mcp.example.com/', {});

				expect(egressFilter.validateUrl).toHaveBeenCalledWith('https://mcp.example.com/');
				expect(mockedProxyFetch).toHaveBeenCalledTimes(1);
			});

			describe('trace context', () => {
				const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

				const connectTraced = async (getTraceHeaders: () => Record<string, string>) => {
					mockClient.connect.mockResolvedValue(undefined);
					mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

					await connectMcpClient({
						serverTransport: transport,
						secureEgressFilter: createTestEgressFilter(),
						endpointUrl: 'https://example.com',
						name: 'test-client',
						version: 1,
						getTraceHeaders,
						logger,
					});

					const [, opts] = (TransportClass as Mock).mock.calls[0];
					return opts;
				};

				const sentHeaders = (callIndex: number) =>
					new Headers(mockedProxyFetch.mock.calls[callIndex][0].init?.headers);

				it('should read the trace context for each request, not once at connect', async () => {
					const getTraceHeaders = vi
						.fn()
						.mockReturnValueOnce({ traceparent: 'span-a', tracestate: 'vendor=opaque' })
						.mockReturnValueOnce({ traceparent: 'span-b', tracestate: 'vendor=opaque' });

					const opts = await connectTraced(getTraceHeaders);
					expect(getTraceHeaders).not.toHaveBeenCalled();

					await opts.fetch('https://example.com/mcp', {});
					await opts.fetch('https://example.com/mcp', {});

					expect(sentHeaders(0).get('traceparent')).toBe('span-a');
					expect(sentHeaders(0).get('tracestate')).toBe('vendor=opaque');
					expect(sentHeaders(1).get('traceparent')).toBe('span-b');
				});

				it('should keep the auth header next to the trace context', async () => {
					mockClient.connect.mockResolvedValue(undefined);
					mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));

					await connectMcpClient({
						serverTransport: transport,
						secureEgressFilter: createTestEgressFilter(),
						endpointUrl: 'https://example.com',
						headers: { Authorization: 'Bearer my-token' },
						name: 'test-client',
						version: 1,
						getTraceHeaders: () => ({ traceparent: 'span-a' }),
					});

					const [, opts] = (TransportClass as Mock).mock.calls[0];
					await opts.fetch('https://example.com/mcp', {});

					expect(sentHeaders(0).get('authorization')).toBe('Bearer my-token');
					expect(sentHeaders(0).get('traceparent')).toBe('span-a');
				});

				it('should send the trace context to a cross-origin redirect target', async () => {
					mockClient.connect.mockResolvedValue(undefined);
					mockedProxyFetch
						.mockResolvedValueOnce(
							new Response(null, {
								status: 307,
								headers: { location: 'https://other.example.com/moved' },
							}),
						)
						.mockResolvedValueOnce(new Response('ok', { status: 200 }));

					await connectMcpClient({
						serverTransport: transport,
						secureEgressFilter: createTestEgressFilter(),
						endpointUrl: 'https://example.com',
						headers: { Authorization: 'Bearer my-token' },
						name: 'test-client',
						version: 1,
						getTraceHeaders: () => ({ traceparent: 'span-a' }),
					});

					const [, opts] = (TransportClass as Mock).mock.calls[0];
					await opts.fetch('https://example.com/mcp', {});

					expect(mockedProxyFetch).toHaveBeenCalledTimes(2);
					expect(sentHeaders(1).get('traceparent')).toBe('span-a');
					expect(sentHeaders(1).get('authorization')).toBeNull();
				});

				it('should add no header when there is no trace context', async () => {
					const opts = await connectTraced(() => ({}));

					await opts.fetch('https://example.com/mcp', { method: 'POST' });

					expect(sentHeaders(0).get('traceparent')).toBeNull();
					expect(sentHeaders(0).get('tracestate')).toBeNull();
				});

				it('should send the request and log when the trace helper throws', async () => {
					const opts = await connectTraced(() => {
						throw new Error('tracer failed');
					});

					await opts.fetch('https://example.com/mcp', { method: 'POST' });

					expect(mockedProxyFetch).toHaveBeenCalledTimes(1);
					expect(sentHeaders(0).get('traceparent')).toBeNull();
					expect(logger.warn).toHaveBeenCalledWith(
						'Failed to add the trace context to an MCP request',
						{ error: 'tracer failed' },
					);
				});
			});
		});

		describe('trace context, as reached through connectMcpClientForCredential', () => {
			beforeEach(() => {
				mockClient.connect.mockResolvedValue(undefined);
				mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));
			});

			it('should trace the sse stream request, not only the posted messages', async () => {
				await connectMcpClient({
					serverTransport: 'sse',
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					getTraceHeaders: () => ({ traceparent: 'span-a' }),
				});

				const [, opts] = (SSEClientTransport as unknown as Mock).mock.calls[0];
				await opts.eventSourceInit.fetch('https://example.com/sse', {});

				const headers = new Headers(mockedProxyFetch.mock.calls[0][0].init?.headers);
				expect(headers.get('traceparent')).toBe('span-a');
				expect(headers.get('accept')).toBe('text/event-stream');
			});

			it('should take the trace context from the execution context', async () => {
				const ctx = mockDeep<IExecuteFunctions>();
				ctx.getNode.mockReturnValue({
					type: 'mcpClientTool',
					typeVersion: 1.4,
				} as unknown as INode);
				ctx.helpers.getSecureEgressFilter.mockReturnValue(createTestEgressFilter());
				ctx.helpers.getTraceHeaders.mockReturnValue({ traceparent: 'span-from-ctx' });

				const result = await connectMcpClientForCredential(ctx, {
					authentication: 'none',
					serverTransport: 'httpStreamable',
					endpointUrl: 'https://example.com/mcp',
					surface: 'MCP Client Tool',
				});
				expect(result.ok).toBe(true);

				const [, opts] = (MockedStreamableHTTPClientTransport as unknown as Mock).mock.calls[0];
				await opts.fetch('https://example.com/mcp', {});

				const headers = new Headers(mockedProxyFetch.mock.calls[0][0].init?.headers);
				expect(headers.get('traceparent')).toBe('span-from-ctx');
			});
		});

		describe('httpStreamable session cleanup', () => {
			const connectHttpClient = async (signal?: AbortSignal) => {
				const result = await connectMcpClient({
					serverTransport: 'httpStreamable',
					secureEgressFilter: createTestEgressFilter(),
					endpointUrl: 'https://example.com',
					name: 'test-client',
					version: 1,
					signal,
				});

				expect(result.ok).toBe(true);
				if (!result.ok) throw result.error.error;

				const transport = MockedStreamableHTTPClientTransport.mock.instances.at(-1);
				if (!transport) throw new Error('Expected Streamable HTTP transport');

				return { client: result.result, transport };
			};

			it('should terminate the session before closing the client', async () => {
				const originalClose = mockClient.close;
				const { client, transport } = await connectHttpClient();
				const terminateSession = vi.mocked(transport.terminateSession);
				terminateSession.mockResolvedValue(undefined);

				await client.close();

				expect(terminateSession).toHaveBeenCalledTimes(1);
				expect(originalClose).toHaveBeenCalledTimes(1);
				expect(terminateSession.mock.invocationCallOrder[0]).toBeLessThan(
					originalClose.mock.invocationCallOrder[0],
				);
			});

			it('should close the client when session termination fails', async () => {
				const originalClose = mockClient.close;
				const { client, transport } = await connectHttpClient();
				vi.mocked(transport.terminateSession).mockRejectedValue(new Error('DELETE failed'));

				await expect(client.close()).resolves.toBeUndefined();
				expect(originalClose).toHaveBeenCalledTimes(1);
			});

			it('should close the client when session termination times out', async () => {
				vi.useFakeTimers();
				try {
					const originalClose = mockClient.close;
					const { client, transport } = await connectHttpClient();
					vi.mocked(transport.terminateSession).mockReturnValue(new Promise(() => {}));

					const closePromise = client.close();
					await vi.runAllTimersAsync();
					await closePromise;

					expect(originalClose).toHaveBeenCalledTimes(1);
				} finally {
					vi.useRealTimers();
				}
			});

			it('should terminate the session when execution is aborted', async () => {
				const abort = new AbortController();
				const originalClose = mockClient.close;
				const { transport } = await connectHttpClient(abort.signal);
				const terminateSession = vi.mocked(transport.terminateSession);
				terminateSession.mockResolvedValue(undefined);

				abort.abort();

				await vi.waitFor(() => expect(originalClose).toHaveBeenCalledTimes(1));
				expect(terminateSession).toHaveBeenCalledTimes(1);
				expect(terminateSession.mock.invocationCallOrder[0]).toBeLessThan(
					originalClose.mock.invocationCallOrder[0],
				);
			});

			it('should terminate and close only once', async () => {
				const originalClose = mockClient.close;
				const { client, transport } = await connectHttpClient();
				const terminateSession = vi.mocked(transport.terminateSession);
				terminateSession.mockResolvedValue(undefined);

				await Promise.all([client.close(), client.close()]);

				expect(terminateSession).toHaveBeenCalledTimes(1);
				expect(originalClose).toHaveBeenCalledTimes(1);
			});
		});
	});

	describe('connectMcpClientForCredential', () => {
		const mockClient = {
			connect: vi.fn(),
			close: vi.fn(),
		};

		const mockedProxyFetch = proxyFetch as MockedFunction<typeof proxyFetch>;

		beforeEach(() => {
			vi.clearAllMocks();
			vi.restoreAllMocks();
			mockClient.connect.mockResolvedValue(undefined);
			mockClient.close = vi.fn();
			mockClient.close.mockResolvedValue(undefined);

			MockedClient.mockImplementation(function () {
				return mockClient as unknown as Client;
			});
		});

		function createCtx() {
			const ctx = mockDeep<IExecuteFunctions>();
			ctx.getNode.mockReturnValue({ type: 'test-client', typeVersion: 1 } as unknown as INode);
			ctx.helpers.getSecureEgressFilter.mockReturnValue(createTestEgressFilter());
			ctx.getCredentials.mockResolvedValue({
				oauthTokenData: { access_token: 'access-token' },
			});
			return ctx;
		}

		it.each(oauth2AuthOptions)(
			'should send the %s access token as a bearer header',
			async (authentication) => {
				mockedProxyFetch.mockResolvedValue(new Response('ok', { status: 200 }));
				const ctx = createCtx();

				const result = await connectMcpClientForCredential(ctx, {
					authentication,
					serverTransport: 'httpStreamable',
					endpointUrl: 'https://mcp.example.com/',
					surface: 'MCP Client Tool',
				});

				expect(result.ok).toBe(true);
				expect(ctx.getCredentials).toHaveBeenCalledWith(authentication);

				const [, opts] = (MockedStreamableHTTPClientTransport as unknown as Mock).mock.calls[0];
				await opts.fetch('https://mcp.example.com/', {});

				const headers = new Headers(mockedProxyFetch.mock.calls[0][0].init?.headers);
				expect(headers.get('authorization')).toBe('Bearer access-token');
			},
		);

		it.each(oauth2AuthOptions)(
			'should refresh the %s token and retry when the server responds with 401',
			async (authentication) => {
				mockedProxyFetch
					.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }))
					.mockResolvedValueOnce(new Response('ok', { status: 200 }));
				const ctx = createCtx();
				ctx.helpers.refreshOAuth2Token.mockResolvedValue({ access_token: 'new-access-token' });

				const result = await connectMcpClientForCredential(ctx, {
					authentication,
					serverTransport: 'httpStreamable',
					endpointUrl: 'https://mcp.example.com/',
					surface: 'MCP Client Tool',
				});

				expect(result.ok).toBe(true);

				const [, opts] = (MockedStreamableHTTPClientTransport as unknown as Mock).mock.calls[0];
				const response = await opts.fetch('https://mcp.example.com/', {});

				expect(response.status).toBe(200);
				expect(ctx.helpers.refreshOAuth2Token).toHaveBeenCalledWith(authentication);

				const retryHeaders = new Headers(mockedProxyFetch.mock.calls[1][0].init?.headers);
				expect(retryHeaders.get('authorization')).toBe('Bearer new-access-token');
			},
		);
	});

	describe('mapToNodeOperationError', () => {
		it('should map cancelled connection errors to an execution cancellation message', () => {
			const node = mockDeep<INode>();
			const error = new Error('abort');

			const result = mapToNodeOperationError(node, { type: 'cancelled', error });

			expect(result.message).toBe('Execution was cancelled');
		});
	});
});
