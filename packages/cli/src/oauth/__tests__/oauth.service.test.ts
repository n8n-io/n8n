import { OAUTH2_ERROR_CODES } from '@n8n/api-types';
import { LockAcquisitionTimeoutError, LockService, Logger } from '@n8n/backend-common';
import { OutboundHttp, SsrfProtectionService, type HttpRequestClient } from '@n8n/backend-network';
import {
	CacheService,
	EventService,
	UrlService,
	CredentialsFinderService,
} from '@n8n/backend-services';
import { OAuthJweServiceProxy } from '@n8n/backend-services/auth';
import { mockInstance } from '@n8n/backend-test-utils';
import type { OAuth2CredentialData } from '@n8n/client-oauth2';
import { AuthError as OAuth2AuthError, ERROR_RESPONSES } from '@n8n/client-oauth2';
import { GlobalConfig, SsrfProtectionConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import type { AuthenticatedRequest, CredentialsEntity, ICredentialsDb, User } from '@n8n/db';
import { CredentialsRepository } from '@n8n/db';
import Csrf from 'csrf';
import type { Request, Response } from 'express';
import { Credentials } from 'n8n-core';
import type {
	IHttpRequestOptions,
	INodeProperties,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import type { Mock, MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { AuthService } from '@/auth/auth.service';
import { DynamicCredentialsProxy } from '@/credentials/dynamic-credentials-proxy';
import { CredentialsHelper } from '@/credentials-helper';
import { AuthError, BadRequestError, NotFoundError, UnexpectedError, UserError } from '@n8n/errors';
import { ExternalHooks } from '@/external-hooks';
import { OAuthBrowserBindingService } from '@/oauth/oauth-browser-binding.service';
import {
	InvalidTargetError,
	InvalidOAuthUrlError,
	isAuthorizationResponseIssuerValid,
	OauthService,
	OauthVersion,
	shouldSkipAuthOnOAuthCallback,
	type CreateCsrfStateData,
	type OAuth1CredentialData,
} from '@/oauth/oauth.service';
import type { OAuthRequest } from '@/requests';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';

vi.mock('@/workflow-execute-additional-data');
vi.mock('@n8n/client-oauth2', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/client-oauth2')>();
	return { ...actual, ClientOAuth2: vi.fn() };
});
vi.mock('pkce-challenge');

/**
 * The service issues every outbound call through a single
 * `OutboundHttp.requests().request(options)`. These per-verb mocks let each test
 * stub responses the way tests used to with `httpClientMock.get/post/request`; the adapter
 * below routes the single `request(...)` to the matching one and re-shapes the
 * result to what each callsite expects.
 */
const httpClientMock = {
	// GET = OAuth2 discovery (calls 1 & 2). Resolve `{ data }` for a 200, or
	// `{ data, statusCode }` to simulate a resolved non-200 the discovery loop
	// should skip; reject to simulate a blocked/throwing URL it should also skip.
	get: vi.fn(),
	// POST + JSON = dynamic client registration (call 3). Resolve `{ data }`.
	post: vi.fn(),
	// POST + text = OAuth1 token exchanges (calls 4 & 5). Resolve `{ data: string }`.
	request: vi.fn(),
};

const requestMock = vi.fn(async (options: IHttpRequestOptions) => {
	if (options.method === 'GET') {
		const { data, statusCode } = await httpClientMock.get(options.url, options);
		return { statusCode: statusCode ?? 200, body: data, headers: {} };
	}
	if (options.method === 'POST' && options.encoding === 'text') {
		const { data } = await httpClientMock.request(options);
		return data;
	}
	const { data } = await httpClientMock.post(options.url, options.body);
	return data;
});

describe('OauthService', () => {
	const logger = mockInstance(Logger);
	const lockService = mockInstance(LockService);
	const credentialsHelper = mockInstance(CredentialsHelper);
	const credentialsRepository = mockInstance(CredentialsRepository);
	const credentialsFinderService = mockInstance(CredentialsFinderService);
	const urlService = mockInstance(UrlService);
	const globalConfig = mockInstance(GlobalConfig);
	const externalHooks = mockInstance(ExternalHooks);
	const dynamicCredentialsProxy = mockInstance(DynamicCredentialsProxy);
	const authService = mockInstance(AuthService);
	const oauthJweServiceProxy = mockInstance(OAuthJweServiceProxy);
	const browserBindingService = mockInstance(OAuthBrowserBindingService);
	const eventService = mockInstance(EventService);
	const cacheService = mockInstance(CacheService);
	const outboundHttp = mockInstance(OutboundHttp);
	const ssrfProtectionService = mockInstance(SsrfProtectionService);
	const ssrfProtectionConfig = mockInstance(SsrfProtectionConfig);

	let service: OauthService;

	const timestamp = 1706750625678;
	vi.useFakeTimers({ shouldAdvanceTime: true });

	beforeEach(() => {
		vi.setSystemTime(new Date(timestamp));
		vi.clearAllMocks();
		// clearAllMocks() does not reset implementations set via mockResolvedValue, so
		// pin the per-flow cache to "empty" by default. Tests that exercise the cache
		// path opt in explicitly; the rest fall back to the legacy URL-encoded state.
		cacheService.get.mockResolvedValue(undefined);
		credentialsHelper.getCredentialsProperties.mockReturnValue([]);
		lockService.withLease.mockImplementation(
			async (_namespace, _key, operation) => await operation(new AbortController().signal),
		);

		globalConfig.endpoints = { rest: 'rest' } as any;
		globalConfig.auth = { oauthCimdEnabled: false, oauthClientMetadataUrl: '' } as any;
		urlService.getInstanceBaseUrl.mockReturnValue('http://localhost:5678');
		vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);
		externalHooks.run.mockResolvedValue(undefined);

		// Reset the per-verb HTTP mocks (impl + return values) so nothing leaks
		// between tests, then wire the single request() entry point of the client.
		httpClientMock.get.mockReset();
		httpClientMock.post.mockReset();
		httpClientMock.request.mockReset();
		outboundHttp.requests.mockReturnValue(
			mock<HttpRequestClient>({ request: requestMock as unknown as HttpRequestClient['request'] }),
		);

		service = new OauthService(
			logger,
			lockService,
			credentialsHelper,
			credentialsRepository,
			credentialsFinderService,
			urlService,
			globalConfig,
			externalHooks,
			dynamicCredentialsProxy,
			authService,
			oauthJweServiceProxy,
			browserBindingService,
			eventService,
			cacheService,
			outboundHttp,
			ssrfProtectionService,
			ssrfProtectionConfig,
		);
	});

	describe('constructor', () => {
		it('builds its HTTP client with the default safe mode and a default timeout', () => {
			// Guards the intent that outbound OAuth calls run through the default safe
			// client, and that the shared request timeout is applied once on the
			// client instead of being repeated per call.
			expect(outboundHttp.requests).toHaveBeenCalledWith({
				timeout: expect.any(Number),
			});
		});
	});

	describe('shouldSkipAuthOnOAuthCallback', () => {
		it('should return false when env var is not set', () => {
			delete process.env.N8N_SKIP_AUTH_ON_OAUTH_CALLBACK;
			expect(shouldSkipAuthOnOAuthCallback()).toBe(false);
		});

		it('should return false when env var is "false"', () => {
			process.env.N8N_SKIP_AUTH_ON_OAUTH_CALLBACK = 'false';
			expect(shouldSkipAuthOnOAuthCallback()).toBe(false);
		});

		it('should return true when env var is "true"', () => {
			process.env.N8N_SKIP_AUTH_ON_OAUTH_CALLBACK = 'true';
			expect(shouldSkipAuthOnOAuthCallback()).toBe(true);
		});

		it('should return true when env var is "TRUE" (case insensitive)', () => {
			process.env.N8N_SKIP_AUTH_ON_OAUTH_CALLBACK = 'TRUE';
			expect(shouldSkipAuthOnOAuthCallback()).toBe(true);
		});
	});

	describe('getBaseUrl', () => {
		it('should return correct URL for OAuth1', () => {
			const url = service.getBaseUrl(OauthVersion.V1);
			expect(url).toBe('http://localhost:5678/rest/oauth1-credential');
			expect(urlService.getInstanceBaseUrl).toHaveBeenCalled();
		});

		it('should return correct URL for OAuth2', () => {
			const url = service.getBaseUrl(OauthVersion.V2);
			expect(url).toBe('http://localhost:5678/rest/oauth2-credential');
		});
	});

	describe('getSsrfBridge', () => {
		afterEach(() => {
			ssrfProtectionConfig.enabled = false;
		});

		it('should return the protection service when the guard is enabled', () => {
			ssrfProtectionConfig.enabled = true;

			expect(service.getSsrfBridge()).toBe(ssrfProtectionService);
		});

		it('should return undefined when the guard is disabled', () => {
			ssrfProtectionConfig.enabled = false;

			expect(service.getSsrfBridge()).toBeUndefined();
		});
	});

	describe('extractOAuthErrorDetails', () => {
		it('should extract error code and description from an AuthError body', () => {
			const error = new OAuth2AuthError('Client authentication failed', {
				error: 'invalid_client',
				error_description: 'The OAuth client was not found.',
			});

			expect(service.extractOAuthErrorDetails(error)).toEqual({
				errorCode: 'invalid_client',
				errorDescription: 'The OAuth client was not found.',
			});
		});

		it('should omit empty or non-string fields on an AuthError body', () => {
			const error = new OAuth2AuthError('request failed', {
				error: '',
				error_description: 123,
			});

			expect(service.extractOAuthErrorDetails(error)).toEqual({});
		});

		it('should return an empty object for non-AuthError instances or non-record bodies', () => {
			expect(service.extractOAuthErrorDetails(new Error('boom'))).toEqual({});
			expect(service.extractOAuthErrorDetails(new OAuth2AuthError('boom', 'not-a-record'))).toEqual(
				{},
			);
		});
	});

	describe('extractCallbackErrorReason', () => {
		it('should return only the error code for an OAuth2 error response', () => {
			const error = new OAuth2AuthError('request failed', {
				error: 'invalid_grant',
				error_description: 'some free-form detail from the authorization server',
			});

			expect(service.extractCallbackErrorReason(error)).toBe('invalid_grant');
		});

		it('should return undefined for an OAuth2 error response without an error code', () => {
			const error = new OAuth2AuthError('request failed', { error_description: 'detail' });

			expect(service.extractCallbackErrorReason(error)).toBeUndefined();
		});

		it('should ignore the body of a non-OAuth2 error response', () => {
			const error = Object.assign(new Error('HTTP status 400'), {
				body: '{"internalField":"detail"}',
			});

			expect(service.extractCallbackErrorReason(error)).toBeUndefined();
		});

		it('should surface the wrapped cause chain when there is no body', () => {
			const inner = new Error('Unauthorized');
			const root = new Error('resolver rejected the identity', { cause: inner });
			const wrapper = new Error('Failed to store dynamic credentials data for "Google Drive"', {
				cause: root,
			});

			// The wrapper message is rendered as the heading; the reason surfaces the cause chain.
			expect(service.extractCallbackErrorReason(wrapper)).toBe(
				'resolver rejected the identity: Unauthorized',
			);
		});

		it('should return undefined when there is neither a body nor a cause', () => {
			expect(service.extractCallbackErrorReason(new Error('boom'))).toBeUndefined();
		});
	});

	describe('extractCallbackErrorMessage', () => {
		const fixedMessage = 'The OAuth2 server rejected the token request';
		const serverTextError = () =>
			new OAuth2AuthError(
				'Server text',
				{ error: { message: 'Server text', code: 191 } },
				undefined,
				true,
			);
		const withTokenUrlProperty = (property: Partial<INodeProperties>) =>
			credentialsHelper.getCredentialsProperties.mockReturnValue([
				{ displayName: 'Access Token URL', name: 'accessTokenUrl', ...property } as INodeProperties,
			]);

		it('should return the server text when the credential type sets a static token URL', () => {
			withTokenUrlProperty({ type: 'hidden', default: 'https://provider.example.com/token' });

			expect(service.extractCallbackErrorMessage(serverTextError(), 'providerOAuth2Api')).toBe(
				'Server text',
			);
			expect(credentialsHelper.getCredentialsProperties).toHaveBeenCalledWith('providerOAuth2Api');
		});

		it.each<[string, Partial<INodeProperties>]>([
			[
				'built from credential fields',
				{ type: 'hidden', default: '=https://{{$self.host}}/token' },
			],
			['editable', { type: 'string', default: '' }],
		])('should return a fixed message when the token URL is %s', (_, property) => {
			withTokenUrlProperty(property);

			expect(service.extractCallbackErrorMessage(serverTextError(), 'providerOAuth2Api')).toBe(
				fixedMessage,
			);
		});

		it('should return a fixed message when the credential type is unknown or missing', () => {
			credentialsHelper.getCredentialsProperties.mockImplementation(() => {
				throw new UnexpectedError('Unknown credential type');
			});

			expect(service.extractCallbackErrorMessage(serverTextError(), 'unknownType')).toBe(
				fixedMessage,
			);
			expect(service.extractCallbackErrorMessage(serverTextError())).toBe(fixedMessage);
		});

		it.each([
			['an OAuth2 error code', new OAuth2AuthError('Readable', { error: 'invalid_grant' })],
			[
				'an OAuth2 error whose message is not from an error object',
				new OAuth2AuthError('Readable', { error: { message: 'Readable' } }),
			],
			['a non-OAuth2 error', new Error('Readable')],
		])('should return the error message for %s', (_, error) => {
			withTokenUrlProperty({ type: 'string', default: '' });

			expect(service.extractCallbackErrorMessage(error, 'oAuth2Api')).toBe('Readable');
		});
	});

	describe('getCredentialForAuthFlow', () => {
		it('should throw BadRequestError when credential ID is missing', async () => {
			const req = {
				query: {},
				user: mock<User>({ id: '123' }),
			} as unknown as OAuthRequest.OAuth2Credential.Auth;

			Object.defineProperty(req.query, 'id', {
				value: undefined,
				writable: true,
				enumerable: true,
			});

			const promise = service.getCredentialForAuthFlow(req);
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow('Required credential ID is missing');
		});

		it('should throw NotFoundError when credential is not found', async () => {
			const req = mock<OAuthRequest.OAuth2Credential.Auth>({
				query: { id: 'credential-id' },
				user: mock<User>({ id: '123' }),
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(null);

			await expect(service.getCredentialForAuthFlow(req)).rejects.toThrow(NotFoundError);
			expect(logger.error).toHaveBeenCalledWith(
				'OAuth credential authorization failed because the current user does not have the correct permissions',
				{ userId: '123', credentialId: 'credential-id' },
			);
		});

		it('should require credential:update scope for shared/static credentials', async () => {
			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			const req = mock<OAuthRequest.OAuth2Credential.Auth>({
				query: { id: 'credential-id' },
				user: mock<User>({ id: '123' }),
			});

			credentialsFinderService.findById.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'credential-id', isResolvable: false }),
			);
			credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);

			const result = await service.getCredentialForAuthFlow(req);

			expect(result).toBe(mockCredential);
			expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith(
				'credential-id',
				req.user,
				['credential:update'],
				{ includeInstanceCredentials: true },
			);
		});

		it('should require credential:connect scope for private (resolvable) credentials', async () => {
			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id', isResolvable: true });
			const req = mock<OAuthRequest.OAuth2Credential.Auth>({
				query: { id: 'credential-id' },
				user: mock<User>({ id: '123' }),
			});

			credentialsFinderService.findById.mockResolvedValue(mockCredential);
			credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);

			const result = await service.getCredentialForAuthFlow(req);

			expect(result).toBe(mockCredential);
			expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith(
				'credential-id',
				req.user,
				['credential:connect'],
				{ includeInstanceCredentials: true },
			);
		});
	});

	describe('getAdditionalData', () => {
		it('should return workflow execute additional data', async () => {
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);

			const result = await (service as any).getAdditionalData();

			expect(result).toBe(mockAdditionalData);
			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalled();
		});
	});

	describe('getDecryptedDataForAuthUri', () => {
		it('should call getDecryptedData with raw=false', async () => {
			const credential = mock<ICredentialsDb>({ id: '1', type: 'test' });
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			const mockDecryptedData = { clientId: 'test' };

			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);

			const result = await (service as any).getDecryptedDataForAuthUri(credential, additionalData);

			expect(result).toBe(mockDecryptedData);
			expect(credentialsHelper.getDecrypted).toHaveBeenCalledWith(
				additionalData,
				credential,
				credential.type,
				'internal',
				undefined,
				false,
				undefined,
				{ managedVersion: undefined },
			);
		});
	});

	describe('getDecryptedDataForCallback', () => {
		it('should call getDecryptedData with raw=true', async () => {
			const credential = mock<ICredentialsDb>({ id: '1', type: 'test' });
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			const mockDecryptedData = { csrfSecret: 'secret' };

			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);

			const result = await (service as any).getDecryptedDataForCallback(credential, additionalData);

			expect(result).toBe(mockDecryptedData);
			expect(credentialsHelper.getDecrypted).toHaveBeenCalledWith(
				additionalData,
				credential,
				credential.type,
				'internal',
				undefined,
				true,
				undefined,
				{ managedVersion: undefined },
			);
		});
	});

	describe('applyDefaultsAndOverwrites', () => {
		it('should apply defaults and overwrites', async () => {
			const credential = mock<ICredentialsDb>({ id: '1', type: 'test' });
			const decryptedData = { clientId: 'test' };
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			const mockResult = { clientId: 'test', clientSecret: 'secret' };

			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockResult);

			const result = await (service as any).applyDefaultsAndOverwrites(
				credential,
				decryptedData,
				additionalData,
			);

			expect(result).toBe(mockResult);
			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				additionalData,
				decryptedData,
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});
	});

	describe('encryptAndSaveData', () => {
		beforeEach(() => {
			vi.spyOn(Credentials.prototype, 'getData').mockResolvedValue({});
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('should encrypt and save data to repository', async () => {
			const credential = mock<ICredentialsDb>({
				id: '1',
				type: 'test',
				data: 'encrypted-data',
			});
			const toUpdate = { clientId: 'new-id' };
			const toDelete = ['oldField'];

			await service.encryptAndSaveData(credential, toUpdate, toDelete);

			expect(credentialsRepository.update).toHaveBeenCalledWith('1', {
				data: expect.any(String),
				updatedAt: expect.any(Date),
			});
		});

		it('should use empty array for toDelete when not provided', async () => {
			const credential = mock<ICredentialsDb>({
				id: '1',
				type: 'test',
				data: 'encrypted-data',
			});
			const toUpdate = { clientId: 'new-id' };

			await service.encryptAndSaveData(credential, toUpdate);

			expect(credentialsRepository.update).toHaveBeenCalledWith('1', {
				data: expect.any(String),
				updatedAt: expect.any(Date),
			});
		});
	});

	describe('getCredentialWithoutUser', () => {
		it('should return credential from repository', async () => {
			const mockCredential = mock<ICredentialsDb>({ id: '1' });
			credentialsRepository.findOneBy.mockResolvedValue(mockCredential as any);

			const result = await (service as any).getCredentialWithoutUser('1');

			expect(result).toBe(mockCredential);
			expect(credentialsRepository.findOneBy).toHaveBeenCalledWith({ id: '1' });
		});

		it('should return null when credential not found', async () => {
			credentialsRepository.findOneBy.mockResolvedValue(null);

			const result = await (service as any).getCredentialWithoutUser('1');

			expect(result).toBeNull();
		});

		it('should restrict the lookup to project credentials when requested', async () => {
			credentialsRepository.findOneBy.mockResolvedValue(null);

			const result = await (service as any).getCredentialWithoutUser('1', {
				onlyProjectCredentials: true,
			});

			expect(result).toBeNull();
			expect(credentialsRepository.findOneBy).toHaveBeenCalledWith({
				id: '1',
				usageScope: 'project',
			});
		});
	});

	describe('createCsrfState', () => {
		it('should create CSRF state with only the signed token and timestamp', async () => {
			vi.setSystemTime(new Date(timestamp));

			const [csrfSecret, base64State, stateToken] = await service.createCsrfState();

			expect(typeof csrfSecret).toBe('string');
			expect(csrfSecret.length).toBeGreaterThan(0);
			expect(typeof stateToken).toBe('string');
			expect(stateToken.length).toBeGreaterThan(0);

			// Verify base64State is a valid base64 string
			expect(typeof base64State).toBe('string');
			const base64Decoded = JSON.parse(Buffer.from(base64State, 'base64').toString());
			expect(base64Decoded.token).toBe(stateToken);
			expect(base64Decoded.createdAt).toBe(timestamp);
		});

		it('does not embed the CSRF payload in the URL state', async () => {
			const [, base64State] = await service.createCsrfState();

			// The payload lives server-side in the per-flow cache.
			const base64Decoded = JSON.parse(Buffer.from(base64State, 'base64').toString());
			expect(base64Decoded.data).toBeUndefined();
		});
	});

	describe('decodeCsrfState', () => {
		// Auth logic: dynamic credentials (origin === 'dynamic-credential') require req.user.id to
		// match decryptedState.userId whenever the state names a user; a state with no userId
		// (external-subject resolver) stays unauthenticated. The skip flag does not relax this.
		// Static credentials: skip user validation only when N8N_SKIP_AUTH_ON_OAUTH_CALLBACK is true
		// (e.g. embed/iframe); otherwise req.user.id must match decryptedState.userId (BOLA prevention).
		// skipAuthOnOAuthCallback is read at module load, so the "skip for static" path is not tested here.

		it('should decode valid CSRF state', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			const [decodedState, credential] = await (service as any).decodeCsrfState(encodedState, req);

			expect(cacheService.get).toHaveBeenCalledWith('oauth:flow:token');
			expect(decodedState).toMatchObject({
				token: 'token',
				createdAt: timestamp,
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential',
			});
			expect(credential).toBe(mockCredential);
			expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith(
				'credential-id',
				req.user,
				['credential:update'],
				{ includeInstanceCredentials: true },
			);
		});

		it('should read the state payload only from the server-side flow state', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
				data: 'client-supplied-data',
				cid: 'other-credential-id',
				origin: 'dynamic-credential',
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			const [decodedState] = await (service as any).decodeCsrfState(encodedState, req);

			expect(decodedState).toEqual({
				token: 'token',
				createdAt: timestamp,
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential',
			});
			expect(credentialsFinderService.findCredentialForUser).toHaveBeenCalledWith(
				'credential-id',
				req.user,
				['credential:update'],
				{ includeInstanceCredentials: true },
			);
		});

		it('should reject a state with no server-side flow state even when it carries extra data', async () => {
			const state = { token: 'token', createdAt: timestamp, data: 'client-supplied-data' };
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue(undefined);
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			const decoding = (service as any).decodeCsrfState(encodedState, req);
			await expect(decoding).rejects.toThrow(BadRequestError);
			await expect(decoding).rejects.toThrow('The OAuth callback state is invalid!');
		});

		it.each([
			['is not base64 JSON', 'not-base64-json', undefined],
			[
				'is an object',
				{ token: 'token' },
				{ csrfSecret: 'csrf-secret', stateData: { cid: 'credential-id' } },
			],
			[
				'is an array',
				[Buffer.from(JSON.stringify({ token: 'token', createdAt: timestamp })).toString('base64')],
				{ csrfSecret: 'csrf-secret', stateData: { cid: 'credential-id' } },
			],
			[
				'is a JSON value that is not an object',
				Buffer.from('"token"').toString('base64'),
				undefined,
			],
			[
				'has no token',
				Buffer.from(JSON.stringify({ createdAt: timestamp })).toString('base64'),
				{ csrfSecret: 'csrf-secret', stateData: { cid: 'credential-id' } },
			],
			[
				'has no server-side flow state',
				Buffer.from(JSON.stringify({ token: 'token', createdAt: timestamp })).toString('base64'),
				undefined,
			],
			[
				'has a server-side flow state without a payload',
				Buffer.from(JSON.stringify({ token: 'token', createdAt: timestamp })).toString('base64'),
				{ csrfSecret: 'csrf-secret' },
			],
			[
				'has a server-side payload without a credential id',
				Buffer.from(JSON.stringify({ token: 'token', createdAt: timestamp })).toString('base64'),
				{ csrfSecret: 'csrf-secret', stateData: { userId: 'user-id' } },
			],
		])('should return the same error when the state %s', async (_, encodedState, flowState) => {
			cacheService.get.mockResolvedValue(flowState);
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			const decoding = (service as any).decodeCsrfState(encodedState, req);
			await expect(decoding).rejects.toThrow(BadRequestError);
			await expect(decoding).rejects.toThrow('The OAuth callback state is invalid!');
		});

		it('should throw BadRequestError when cid is missing', async () => {
			const csrfData = {
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
				BadRequestError,
			);
		});

		it('should throw BadRequestError when token is missing', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
				BadRequestError,
			);
		});

		it('should throw AuthError when userId does not match', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'different-user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(AuthError);
			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
				'Unauthorized',
			);
		});

		it('should throw AuthError when req.user is undefined', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: undefined,
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(AuthError);
		});

		it('should succeed for dynamic-credential origin when userId matches req.user.id', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'dynamic-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			credentialsRepository.findOneBy.mockResolvedValue(mockCredential as any);
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			const [decodedState, credential] = await (service as any).decodeCsrfState(encodedState, req);

			expect(decodedState).toMatchObject({
				token: 'token',
				createdAt: timestamp,
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'dynamic-credential',
			});
			expect(credential).toBe(mockCredential);
			expect(credentialsFinderService.findCredentialForUser).not.toHaveBeenCalled();
		});

		it('should throw AuthError for dynamic-credential origin when userId does not match req.user.id', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'different-user-id',
				origin: 'dynamic-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(AuthError);
			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
				'Unauthorized',
			);
		});

		it('should reject a dynamic-credential callback with no session when the state names a user', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'dynamic-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: undefined,
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(AuthError);
			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
				'Unauthorized',
			);
		});

		it('should bypass user validation for dynamic-credential origin when state has no userId (external flow)', async () => {
			const csrfData = {
				cid: 'credential-id',
				origin: 'dynamic-credential' as const,
				// no userId — state created by dynamic-credentials.controller (external/Keycloak flow)
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			credentialsRepository.findOneBy.mockResolvedValue(mockCredential as any);
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			const [decodedState, credential] = await (service as any).decodeCsrfState(encodedState, req);

			expect(decodedState).toMatchObject({
				cid: 'credential-id',
				origin: 'dynamic-credential',
			});
			expect(credential).toBe(mockCredential);
			expect(credentialsFinderService.findCredentialForUser).not.toHaveBeenCalled();
		});

		it('should require user validation for static-credential origin', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'different-user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(AuthError);
			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
				'Unauthorized',
			);
		});

		it('should require user validation when origin is undefined', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'different-user-id',
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(AuthError);
			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
				'Unauthorized',
			);
		});

		it('should require user validation for invalid origin values', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'different-user-id',
				origin: 'invalid-origin' as any,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			const req = mock<AuthenticatedRequest>({
				user: mock<User>({ id: 'user-id' }),
			});

			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(AuthError);
			await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
				'Unauthorized',
			);
		});

		describe('browser binding', () => {
			const buildEncodedState = (csrfData: object) => {
				const state = { token: 'token', createdAt: timestamp };
				cacheService.get.mockResolvedValueOnce({ csrfSecret: 'csrf-secret', stateData: csrfData });
				return Buffer.from(JSON.stringify(state)).toString('base64');
			};

			it('calls verifyBinding when state carries a bindingHash', async () => {
				const encodedState = buildEncodedState({
					cid: 'credential-id',
					userId: 'user-id',
					origin: 'static-credential',
					bindingHash: 'hash-from-initiate',
				});
				browserBindingService.verifyBinding.mockReturnValueOnce({ ok: true });
				const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
				credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);
				const req = mock<AuthenticatedRequest>({ user: mock<User>({ id: 'user-id' }) });

				await (service as any).decodeCsrfState(encodedState, req);

				expect(browserBindingService.verifyBinding).toHaveBeenCalledWith(req, 'hash-from-initiate');
				expect(eventService.emit).not.toHaveBeenCalled();
			});

			it('skips verification when state has no bindingHash (pre-feature flow)', async () => {
				const encodedState = buildEncodedState({
					cid: 'credential-id',
					userId: 'user-id',
					origin: 'static-credential',
				});
				const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
				credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);
				const req = mock<AuthenticatedRequest>({ user: mock<User>({ id: 'user-id' }) });

				await (service as any).decodeCsrfState(encodedState, req);

				expect(browserBindingService.verifyBinding).not.toHaveBeenCalled();
			});

			it('verifies binding before any origin-specific branch (dynamic-credential)', async () => {
				const encodedState = buildEncodedState({
					cid: 'credential-id',
					origin: 'dynamic-credential',
					bindingHash: 'dynamic-hash',
				});
				browserBindingService.verifyBinding.mockReturnValueOnce({ ok: true });
				credentialsRepository.findOneBy.mockResolvedValueOnce(
					mock<CredentialsEntity>({ id: 'credential-id' }),
				);
				const req = mock<AuthenticatedRequest>({ user: undefined as any });

				await (service as any).decodeCsrfState(encodedState, req);

				expect(browserBindingService.verifyBinding).toHaveBeenCalledWith(req, 'dynamic-hash');
			});

			it('throws AuthError and emits rejection event on hash mismatch', async () => {
				const encodedState = buildEncodedState({
					cid: 'credential-id',
					userId: 'user-id',
					origin: 'static-credential',
					bindingHash: 'expected-hash',
				});
				browserBindingService.verifyBinding.mockReturnValueOnce({
					ok: false,
					reason: 'hash-mismatch',
				});
				const req = mock<AuthenticatedRequest>({ user: mock<User>({ id: 'user-id' }) });

				await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
					AuthError,
				);
				expect(eventService.emit).toHaveBeenCalledWith('oauth-callback-binding-rejected', {
					reason: 'hash-mismatch',
					credentialId: 'credential-id',
					origin: 'static-credential',
				});
			});

			it('emits rejection event with cookie-missing reason for dynamic-credential', async () => {
				const encodedState = buildEncodedState({
					cid: 'credential-id',
					origin: 'dynamic-credential',
					bindingHash: 'expected-hash',
				});
				browserBindingService.verifyBinding.mockReturnValueOnce({
					ok: false,
					reason: 'cookie-missing',
				});
				const req = mock<AuthenticatedRequest>({ user: undefined as any });

				await expect((service as any).decodeCsrfState(encodedState, req)).rejects.toThrow(
					AuthError,
				);
				expect(eventService.emit).toHaveBeenCalledWith('oauth-callback-binding-rejected', {
					reason: 'cookie-missing',
					credentialId: 'credential-id',
					origin: 'dynamic-credential',
				});
			});
		});
	});

	describe('buildCsrfStateData', () => {
		it('returns static-credential data when credential is not resolvable', async () => {
			const credential = mock<CredentialsEntity>({ id: 'cred-1', isResolvable: false });
			const req = mock<OAuthRequest.OAuth1Credential.Auth>({ user: mock<User>({ id: 'user-1' }) });

			const result = await service.buildCsrfStateData(credential, req);

			expect(result).toEqual({ cid: 'cred-1', origin: 'static-credential', userId: 'user-1' });
			expect(dynamicCredentialsProxy.getSystemResolverId).not.toHaveBeenCalled();
		});

		it('returns static-credential data when credential is resolvable but no system resolver is configured', async () => {
			const credential = mock<CredentialsEntity>({ id: 'cred-1', isResolvable: true });
			const req = mock<OAuthRequest.OAuth1Credential.Auth>({ user: mock<User>({ id: 'user-1' }) });
			dynamicCredentialsProxy.getSystemResolverId.mockReturnValueOnce(null);

			const result = await service.buildCsrfStateData(credential, req);

			expect(result).toEqual({ cid: 'cred-1', origin: 'static-credential', userId: 'user-1' });
		});

		it('returns static-credential data when credential is resolvable, resolver exists, but cookie token is missing', async () => {
			const credential = mock<CredentialsEntity>({ id: 'cred-1', isResolvable: true });
			const req = mock<OAuthRequest.OAuth1Credential.Auth>({ user: mock<User>({ id: 'user-1' }) });
			dynamicCredentialsProxy.getSystemResolverId.mockReturnValueOnce('system-resolver');
			authService.getCookieToken.mockReturnValueOnce(undefined);

			const result = await service.buildCsrfStateData(credential, req);

			expect(result).toEqual({ cid: 'cred-1', origin: 'static-credential', userId: 'user-1' });
		});

		it('returns dynamic-credential data when credential is resolvable, resolver exists, and cookie token is present', async () => {
			const credential = mock<CredentialsEntity>({ id: 'cred-1', isResolvable: true });
			const req = mock<OAuthRequest.OAuth1Credential.Auth>({ user: mock<User>({ id: 'user-1' }) });
			dynamicCredentialsProxy.getSystemResolverId.mockReturnValueOnce('system-resolver');
			authService.getCookieToken.mockReturnValueOnce('jwt-token');

			const result = await service.buildCsrfStateData(credential, req);

			expect(result).toEqual({
				cid: 'cred-1',
				origin: 'dynamic-credential',
				userId: 'user-1',
				credentialResolverId: 'system-resolver',
				authorizationHeader: 'Bearer jwt-token',
				authMetadata: { source: 'manual-execution' },
			});
		});
	});

	describe('verifyCsrfState', () => {
		it('should return true for valid CSRF state', () => {
			const csrfSecret = 'csrf-secret';
			const token = new (require('csrf'))();
			const stateToken = token.create(csrfSecret);

			const state = {
				token: stateToken,
				cid: 'credential-id',
				origin: 'static-credential',
				createdAt: Date.now(),
			};
			const flowState = { csrfSecret };

			const result = (service as any).verifyCsrfState(flowState, state);

			expect(result).toBe(true);
		});

		it('should return true for valid CSRF state with dynamic credential origin', () => {
			const csrfSecret = 'csrf-secret';
			const token = new (require('csrf'))();
			const stateToken = token.create(csrfSecret);

			const state = {
				token: stateToken,
				cid: 'credential-id',
				origin: 'dynamic-credential',
				createdAt: Date.now(),
			};
			const flowState = { csrfSecret };

			const result = (service as any).verifyCsrfState(flowState, state);

			expect(result).toBe(true);
		});

		it('does not gate on createdAt — expiry is enforced by the cache TTL, not here', () => {
			// Expiry now lives at the cache layer (TTL = MAX_CSRF_AGE): an expired flow is
			// evicted and reaches verifyCsrfState as `undefined`. So given a present flowState,
			// a stale createdAt is no longer a rejection reason at this layer. The real expiry
			// path is covered by the cache-miss test below + the storeOauthFlowState TTL test.
			const csrfSecret = 'csrf-secret';
			const token = new (require('csrf'))();
			const stateToken = token.create(csrfSecret);

			const expiredTime = Date.now() - 6 * Time.minutes.toMilliseconds;
			const state = {
				token: stateToken,
				cid: 'credential-id',
				origin: 'static-credential',
				createdAt: expiredTime,
			};
			const flowState = { csrfSecret };

			const result = (service as any).verifyCsrfState(flowState, state);

			expect(result).toBe(true);
		});

		it('should return false when flowState is undefined (cache miss / replay)', () => {
			const token = new (require('csrf'))();
			const csrfSecret = 'csrf-secret';
			const stateToken = token.create(csrfSecret);

			const state = {
				token: stateToken,
				cid: 'credential-id',
				origin: 'static-credential',
				createdAt: Date.now(),
			};

			const result = (service as any).verifyCsrfState(undefined, state);

			expect(result).toBe(false);
		});

		it('should return false when token verification fails', () => {
			const state = {
				token: 'invalid-token',
				cid: 'credential-id',
				origin: 'static-credential',
				createdAt: Date.now(),
			};
			const flowState = { csrfSecret: 'csrf-secret' };

			const result = (service as any).verifyCsrfState(flowState, state);

			expect(result).toBe(false);
		});
	});

	describe('storeOauthFlowState / consumeOauthFlowState', () => {
		it('stores the flow state in the cache under the token key with MAX_CSRF_AGE TTL', async () => {
			await service.storeOauthFlowState('the-token', {
				csrfSecret: 'csrf-secret',
				codeVerifier: 'code-verifier',
			});

			expect(cacheService.set).toHaveBeenCalledWith(
				'oauth:flow:the-token',
				{ csrfSecret: 'csrf-secret', codeVerifier: 'code-verifier' },
				5 * Time.minutes.toMilliseconds,
			);
		});

		it('reads then deletes the flow state on consume (replay protection)', async () => {
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret' });

			const result = await service.consumeOauthFlowState('the-token');

			expect(cacheService.get).toHaveBeenCalledWith('oauth:flow:the-token');
			expect(cacheService.delete).toHaveBeenCalledWith('oauth:flow:the-token');
			expect(result).toEqual({ csrfSecret: 'csrf-secret' });
		});

		it('returns undefined and does not delete when cache misses', async () => {
			cacheService.get.mockResolvedValue(undefined);

			const result = await service.consumeOauthFlowState('the-token');

			expect(result).toBeUndefined();
			expect(cacheService.delete).not.toHaveBeenCalled();
		});
	});

	describe('peekCallbackFlowState', () => {
		it('reads the flow state of the state token without deleting it', async () => {
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret' });
			const state = Buffer.from(JSON.stringify({ token: 'the-token' })).toString('base64');

			await expect(service.peekCallbackFlowState(state)).resolves.toEqual({
				csrfSecret: 'csrf-secret',
			});
			expect(cacheService.get).toHaveBeenCalledWith('oauth:flow:the-token');
			expect(cacheService.delete).not.toHaveBeenCalled();
		});

		it.each([undefined, 'not-base64-json', Buffer.from('null').toString('base64')])(
			'returns undefined for the state %s',
			async (state) => {
				await expect(service.peekCallbackFlowState(state)).resolves.toBeUndefined();
				expect(cacheService.get).not.toHaveBeenCalled();
			},
		);
	});

	describe('isAuthorizationResponseIssuerValid', () => {
		const issuer = 'https://auth.example.com';

		it.each([
			['iss matches', { issuer }, issuer, true],
			['iss differs by a trailing slash', { issuer }, `${issuer}/`, false],
			['iss differs', { issuer }, 'https://attacker.example', false],
			['iss is absent and not required', { issuer }, undefined, true],
			['iss is absent but required', { issuer, isIssuerParameterRequired: true }, undefined, false],
			['iss is present but no issuer is recorded', {}, issuer, false],
			['iss is absent and there is no flow state', undefined, undefined, false],
		])('returns the correct result when %s', (_, flowState, iss, expected) => {
			expect(
				isAuthorizationResponseIssuerValid(
					flowState && { csrfSecret: 'csrf-secret', ...flowState },
					iss,
				),
			).toBe(expected);
		});
	});

	describe('getCarriedOverTokenData', () => {
		const tokens = { access_token: 'old', refresh_token: 'old-refresh' };

		it('should keep the stored tokens when the app does not change', () => {
			credentialsHelper.getBoundVersion.mockReturnValue(2);

			expect(
				service.getCarriedOverTokenData('notionOAuth2Api', { oauthTokenData: tokens }, 2),
			).toEqual(tokens);
		});

		it('should not carry the stored version over', () => {
			credentialsHelper.getBoundVersion.mockReturnValue(2);

			expect(
				service.getCarriedOverTokenData(
					'notionOAuth2Api',
					{ oauthTokenData: { ...tokens, n8n_managed_version: 2 } },
					2,
				),
			).toEqual(tokens);
		});

		it('should start fresh when the managed version changes', () => {
			credentialsHelper.getBoundVersion.mockReturnValue(1);

			expect(
				service.getCarriedOverTokenData('notionOAuth2Api', { oauthTokenData: tokens }, 2),
			).toEqual({});
		});

		it('should start fresh when a managed credential moves to its own client', () => {
			credentialsHelper.getBoundVersion.mockReturnValue(2);

			expect(
				service.getCarriedOverTokenData('notionOAuth2Api', { oauthTokenData: tokens }, undefined),
			).toEqual({});
		});

		it('should start fresh when a credential with its own client moves to the managed app', () => {
			credentialsHelper.getBoundVersion.mockReturnValue(undefined);

			expect(
				service.getCarriedOverTokenData('notionOAuth2Api', { oauthTokenData: tokens }, 1),
			).toEqual({});
		});

		it('should keep the stored tokens of a credential with its own client', () => {
			credentialsHelper.getBoundVersion.mockReturnValue(undefined);

			expect(
				service.getCarriedOverTokenData('notionOAuth2Api', { oauthTokenData: tokens }, undefined),
			).toEqual(tokens);
		});

		it('should return nothing when the credential has no token data', () => {
			credentialsHelper.getBoundVersion.mockReturnValue(undefined);

			expect(service.getCarriedOverTokenData('notionOAuth2Api', {}, 1)).toEqual({});
		});
	});

	describe('resolveCredential', () => {
		it('should resolve credential successfully', async () => {
			const token = new (require('csrf'))();
			const stateToken = token.create('csrf-secret');

			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: stateToken,
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');

			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			const mockDecryptedData = { someField: 'value' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: encodedState },
				user: mock<User>({ id: 'user-id' }),
			});

			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);
			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);
			cacheService.get.mockResolvedValue({
				csrfSecret: 'csrf-secret',
				stateData: csrfData,
				codeVerifier: 'code-verifier',
			});

			vi.spyOn(service as any, 'verifyCsrfState').mockReturnValue(true);

			const result = await service.resolveCredential(req);

			expect(result[0]).toEqual(mockCredential);
			expect(result[1]).toEqual(mockDecryptedData);
			expect(result[2]).toEqual(mockOAuthCredentials);
			expect(result[3]).toMatchObject({
				token: stateToken,
				createdAt: timestamp,
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential',
			});
			// Flow state read from cache and consumed (replay protection)
			expect(result[4]).toEqual({
				csrfSecret: 'csrf-secret',
				stateData: csrfData,
				codeVerifier: 'code-verifier',
			});
			expect(cacheService.delete).toHaveBeenCalledWith(`oauth:flow:${stateToken}`);
			// Names the user on a policy block while the credential is decrypted.
			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith({ userId: 'user-id' });
		});

		it('should reject the callback when the flow state is missing (replay / unknown state)', async () => {
			const token = new (require('csrf'))();
			const stateToken = token.create('csrf-secret');

			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: stateToken,
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');

			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			const mockDecryptedData = {};
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: encodedState },
				user: mock<User>({ id: 'user-id' }),
			});

			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);
			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);
			cacheService.get.mockResolvedValue(undefined);

			await expect(service.resolveCredential(req)).rejects.toThrow(
				'The OAuth callback state is invalid!',
			);
		});

		it('should resolve the callback data with only the secret providers of the credential project', async () => {
			const csrfSecret = new Csrf().secretSync();
			const state = { token: new Csrf().create(csrfSecret), createdAt: timestamp };
			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: Buffer.from(JSON.stringify(state)).toString('base64') },
				user: mock<User>({ id: 'user-id' }),
			});
			cacheService.get.mockResolvedValue({
				csrfSecret,
				stateData: { cid: 'credential-id', userId: 'user-id', origin: 'static-credential' },
			});
			credentialsFinderService.findCredentialForUser.mockResolvedValue(
				mock<CredentialsEntity>({ id: 'credential-id' }),
			);
			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(
				{} as IWorkflowExecuteAdditionalData,
			);
			credentialsHelper.getDecrypted.mockResolvedValue({ clientSecret: 'stored' });
			credentialsHelper.limitExternalSecretProvidersToCredentialProject.mockImplementationOnce(
				async (additionalData, credentialId) => {
					additionalData.externalSecretProviderKeysAccessibleByCredential = new Set([
						`${credentialId}-vault`,
					]);
				},
			);
			const providersSeenOnResolve: Array<Set<string> | undefined> = [];
			credentialsHelper.applyDefaultsAndOverwrites.mockImplementationOnce(async (base, data) => {
				providersSeenOnResolve.push(base.externalSecretProviderKeysAccessibleByCredential);
				return data;
			});

			await service.resolveCredential(req);

			expect(providersSeenOnResolve).toEqual([new Set(['credential-id-vault'])]);
		});

		describe('managed app version', () => {
			const makeRequest = () => {
				const token = new (require('csrf'))();
				const stateToken = token.create('csrf-secret');
				const state = { token: stateToken, createdAt: timestamp };
				const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
				const req = mock<OAuthRequest.OAuth2Credential.Callback>({
					query: { state: encodedState },
					user: mock<User>({ id: 'user-id' }),
				});
				const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
				const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

				credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);
				vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
				credentialsHelper.getDecrypted.mockResolvedValue({ clientId: '' });
				credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue({ clientId: 'client-id' });

				return { req, mockAdditionalData };
			};
			const stateData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential',
			};

			it('should apply the managed version pinned in the flow state', async () => {
				const { req, mockAdditionalData } = makeRequest();
				cacheService.get.mockResolvedValue({
					csrfSecret: 'csrf-secret',
					stateData,
					managedVersion: 2,
				});
				vi.spyOn(service as any, 'verifyCsrfState').mockReturnValue(true);

				const result = await service.resolveCredential(req);

				expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
					mockAdditionalData,
					{ clientId: '' },
					expect.anything(),
					'internal',
					undefined,
					undefined,
					2,
				);
				expect(result[4].managedVersion).toBe(2);
			});

			it('should check the flow state before it reads the credential data', async () => {
				const { req } = makeRequest();
				cacheService.get.mockResolvedValue(undefined);

				await expect(service.resolveCredential(req)).rejects.toThrow(
					'The OAuth callback state is invalid!',
				);

				expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
				expect(credentialsHelper.applyDefaultsAndOverwrites).not.toHaveBeenCalled();
			});
		});

		it('should throw NotFoundError when credential is not found', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });

			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: encodedState },
				user: mock<User>({ id: 'user-id' }),
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(null);

			await expect(service.resolveCredential(req)).rejects.toThrow(NotFoundError);
			await expect(service.resolveCredential(req)).rejects.toThrow('Credential not found');
		});

		it('should throw BadRequestError when CSRF state is invalid', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'static-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');
			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });

			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			const mockDecryptedData = { csrfSecret: 'csrf-secret' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: encodedState },
				user: mock<User>({ id: 'user-id' }),
			});

			credentialsFinderService.findCredentialForUser.mockResolvedValue(mockCredential);
			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			vi.spyOn(service as any, 'verifyCsrfState').mockReturnValue(false);

			await expect(service.resolveCredential(req)).rejects.toThrow(BadRequestError);
			await expect(service.resolveCredential(req)).rejects.toThrow(
				'The OAuth callback state is invalid!',
			);
		});

		it('should resolve dynamic credential and verify CSRF when userId matches', async () => {
			const token = new (require('csrf'))();
			const stateToken = token.create('csrf-secret');

			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'dynamic-credential' as const,
			};
			const state = {
				token: stateToken,
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');

			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			const mockDecryptedData = { csrfSecret: 'csrf-secret' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: encodedState },
				user: mock<User>({ id: 'user-id' }),
			});

			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			credentialsRepository.findOneBy.mockResolvedValue(mockCredential);
			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			const verifySpy = vi.spyOn(service as any, 'verifyCsrfState').mockReturnValue(true);

			const result = await service.resolveCredential(req);

			expect(result[0]).toEqual(mockCredential);
			expect(result[1]).toEqual(mockDecryptedData);
			expect(result[2]).toEqual(mockOAuthCredentials);
			expect(result[3]).toMatchObject({
				token: stateToken,
				createdAt: timestamp,
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'dynamic-credential',
			});
			expect(verifySpy).toHaveBeenCalled();
		});

		it('should reject dynamic credential callback when userId does not match req.user.id', async () => {
			const csrfData = {
				cid: 'credential-id',
				userId: 'different-user-id',
				origin: 'dynamic-credential' as const,
			};
			const state = {
				token: 'token',
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');

			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: encodedState },
				user: mock<User>({ id: 'user-id' }),
			});

			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });

			await expect(service.resolveCredential(req)).rejects.toThrow(AuthError);
		});

		it('should resolve and verify CSRF for an external dynamic-credential callback with no user', async () => {
			const token = new (require('csrf'))();
			const stateToken = token.create('csrf-secret');

			const csrfData = {
				cid: 'credential-id',
				origin: 'dynamic-credential' as const,
				// no userId — external flow (e.g. via dynamic-credentials.controller)
			};
			const state = {
				token: stateToken,
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');

			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });
			const mockDecryptedData = { csrfSecret: 'csrf-secret' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: encodedState },
				user: undefined, // External flow carries no n8n user
			});

			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			credentialsRepository.findOneBy.mockResolvedValue(mockCredential);
			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			const verifySpy = vi.spyOn(service as any, 'verifyCsrfState').mockReturnValue(true);

			const result = await service.resolveCredential(req);

			// Succeeds with no user because the external flow's state names no user.
			expect(result[0]).toEqual(mockCredential);
			// No starter in the state, so the policy block runs without a user.
			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith({ userId: undefined });
			expect(result[1]).toEqual(mockDecryptedData);
			expect(result[2]).toEqual(mockOAuthCredentials);
			expect(result[3]).toMatchObject({
				token: stateToken,
				createdAt: timestamp,
				cid: 'credential-id',
				origin: 'dynamic-credential',
			});
			// CSRF validation should still be called
			expect(verifySpy).toHaveBeenCalled();
		});

		it('should reject a dynamic-credential callback with no user when the state names a user', async () => {
			const token = new (require('csrf'))();
			const stateToken = token.create('csrf-secret');

			const csrfData = {
				cid: 'credential-id',
				userId: 'user-id',
				origin: 'dynamic-credential' as const,
			};
			const state = {
				token: stateToken,
				createdAt: timestamp,
			};
			const encodedState = Buffer.from(JSON.stringify(state)).toString('base64');

			const mockCredential = mock<CredentialsEntity>({ id: 'credential-id' });

			const req = mock<OAuthRequest.OAuth2Credential.Callback>({
				query: { state: encodedState },
				user: undefined,
			});

			cacheService.get.mockResolvedValue({ csrfSecret: 'csrf-secret', stateData: csrfData });
			credentialsRepository.findOneBy.mockResolvedValue(mockCredential);

			await expect(service.resolveCredential(req)).rejects.toThrow('Unauthorized');
		});
	});

	describe('saveDynamicCredential', () => {
		beforeEach(() => {
			// Mock Credentials.getData to return empty object to avoid decryption issues
			vi.spyOn(Credentials.prototype, 'getData').mockResolvedValue({});
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('should save dynamic credential with correct parameters', async () => {
			const credential = mock<CredentialsEntity>({
				id: 'credential-id',
				name: 'Test Credential',
				type: 'googleOAuth2Api',
				data: 'encrypted-data',
				isResolvable: true,
				resolverId: 'resolver-id',
			});
			const oauthTokenData = {
				access_token: 'access-token',
				refresh_token: 'refresh-token',
			};
			const authToken = 'token123'; // Controller splits 'Bearer token123' and passes just 'token123'
			const credentialResolverId = 'resolver-id';

			dynamicCredentialsProxy.storeIfNeeded.mockResolvedValue(undefined);

			await service.saveDynamicCredential(
				credential,
				oauthTokenData,
				authToken,
				credentialResolverId,
			);

			expect(dynamicCredentialsProxy.storeIfNeeded).toHaveBeenCalledWith(
				{
					id: 'credential-id',
					name: 'Test Credential',
					type: 'googleOAuth2Api',
					isResolvable: true,
					resolverId: 'resolver-id',
				},
				oauthTokenData,
				{ version: 1, identity: authToken, metadata: {} },
				expect.any(Object),
				{ credentialResolverId: 'resolver-id' },
			);
		});

		it('should not persist csrfSecret on the credential when given oauth token data', async () => {
			const credential = mock<CredentialsEntity>({
				id: 'credential-id',
				name: 'Test Credential',
				type: 'googleOAuth2Api',
				data: 'encrypted-data',
			});
			// csrfSecret no longer lives on credential.data — the only path that used to
			// strip it on save is gone. This test guards that we still never persist it
			// even if some caller mistakenly includes it.
			const oauthTokenData = {
				access_token: 'access-token',
			};
			const authToken = 'token123'; // Controller splits 'Bearer token123' and passes just 'token123'
			const credentialResolverId = 'resolver-id';

			dynamicCredentialsProxy.storeIfNeeded.mockResolvedValue(undefined);

			await service.saveDynamicCredential(
				credential,
				oauthTokenData,
				authToken,
				credentialResolverId,
			);

			const callArgs = dynamicCredentialsProxy.storeIfNeeded.mock.calls[0];
			const staticData = callArgs[3] as any;
			expect(staticData).not.toHaveProperty('csrfSecret');
		});

		it('should handle errors from dynamicCredentialsProxy', async () => {
			const credential = mock<CredentialsEntity>({
				id: 'credential-id',
				name: 'Test Credential',
				type: 'googleOAuth2Api',
				data: 'encrypted-data',
			});
			const oauthTokenData = {
				access_token: 'access-token',
			};
			const authToken = 'token123'; // Controller splits 'Bearer token123' and passes just 'token123'
			const credentialResolverId = 'resolver-id';

			const error = new Error('Storage failed');
			dynamicCredentialsProxy.storeIfNeeded.mockRejectedValue(error);

			await expect(
				service.saveDynamicCredential(credential, oauthTokenData, authToken, credentialResolverId),
			).rejects.toThrow('Storage failed');
		});
	});

	describe('renderCallbackError', () => {
		it('should render error page with message', () => {
			const res = mock<Response>();
			const message = 'Test error message';

			service.renderCallbackError(res, message);

			expect(res.render).toHaveBeenCalledWith('oauth-error-callback', {
				error: { message },
			});
		});

		it('should render error page with message and reason', () => {
			const res = mock<Response>();
			const message = 'Test error message';
			const reason = 'Test reason';

			service.renderCallbackError(res, message, reason);

			expect(res.render).toHaveBeenCalledWith('oauth-error-callback', {
				error: { message, reason },
			});
		});

		it('should include safe OAuth2 error code when passed explicitly', () => {
			const res = mock<Response>();
			const message = 'Client authentication failed';
			const reason = 'Custom display reason';

			service.renderCallbackError(res, message, reason, 'invalid_client');

			expect(res.render).toHaveBeenCalledWith('oauth-error-callback', {
				error: { message, reason, code: 'invalid_client' },
			});
		});

		it('should not extract code from reason when code is not passed explicitly', () => {
			const res = mock<Response>();
			const message = 'Storage failed';
			const reason = 'invalid_client: internal cause message';

			service.renderCallbackError(res, message, reason);

			expect(res.render).toHaveBeenCalledWith('oauth-error-callback', {
				error: { message, reason },
			});
		});

		it.each(['constructor', 'toString', 'unknown_code', 'invalid_client: suffix'])(
			'should omit code when explicit code %s is not a known RFC 6749 error code',
			(code) => {
				const res = mock<Response>();
				const message = 'Test error message';
				const reason = 'Test reason';

				service.renderCallbackError(res, message, reason, code);

				expect(res.render).toHaveBeenCalledWith('oauth-error-callback', {
					error: { message, reason },
				});
			},
		);

		it('should keep shared OAUTH2_ERROR_CODES aligned with client-oauth2 ERROR_RESPONSES', () => {
			expect([...OAUTH2_ERROR_CODES].sort()).toEqual(Object.keys(ERROR_RESPONSES).sort());
		});
	});

	describe('getOAuthCredentials', () => {
		it('should return OAuth credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'testOAuth2Api',
			});
			const mockDecryptedData = { clientId: 'client-id' };
			const mockOAuthCredentials = { clientId: 'client-id', clientSecret: 'secret' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			const result = await service.getOAuthCredentials(credential);

			expect(result).toBe(mockOAuthCredentials);
		});

		describe('managed app version', () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'testOAuth2Api' });
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			beforeEach(() => {
				vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
				credentialsHelper.getDecrypted.mockResolvedValue({ clientId: '' });
				credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue({ clientId: 'client-id' });
			});

			it('should use the version of a new connection and return it', async () => {
				credentialsHelper.getNewConnectionVersion.mockReturnValue(2);

				const result = await service.getNewConnectionCredentials(credential, 'user-id');

				expect(result).toEqual({ oauthCredentials: { clientId: 'client-id' }, managedVersion: 2 });
				expect(credentialsHelper.getNewConnectionVersion).toHaveBeenCalledWith(credential.type, {
					clientId: '',
				});
				expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
					mockAdditionalData,
					{ clientId: '' },
					credential.type,
					'internal',
					undefined,
					undefined,
					2,
				);
			});

			it('should return no version for a user-owned app', async () => {
				credentialsHelper.getNewConnectionVersion.mockReturnValue(undefined);

				const result = await service.getNewConnectionCredentials(credential, 'user-id');

				expect(result.managedVersion).toBeUndefined();
			});

			it('should leave the version to the credential for an existing connection', async () => {
				await service.getOAuthCredentials(credential);

				expect(credentialsHelper.getNewConnectionVersion).not.toHaveBeenCalled();
				expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
					mockAdditionalData,
					{ clientId: '' },
					credential.type,
					'internal',
					undefined,
					undefined,
					undefined,
				);
			});
		});

		it('should delete scope for non-generic OAuth2 credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'testOAuth2Api',
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'old-scope' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should not delete scope for generic OAuth2 credentials with editable scope', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'oAuth2Api',
				isManaged: false,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'old-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'old-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'old-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it.each(['facebookGraphApiOAuth2Api', 'facebookGraphAppOAuth2Api'])(
			'should not delete scope for %s credentials',
			async (credentialType) => {
				const credential = mock<CredentialsEntity>({
					id: '1',
					type: credentialType,
					isManaged: false,
				});
				const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
				const mockOAuthCredentials = { clientId: 'client-id', scope: 'custom-scope' };
				const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

				vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
				credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
				credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

				await service.getOAuthCredentials(credential);

				expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
					mockAdditionalData,
					{ clientId: 'client-id', scope: 'custom-scope' },
					credentialType,
					'internal',
					undefined,
					undefined,
					undefined,
				);
			},
		);
		it('should not delete scope for wordpressOAuth2Api credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'wordpressOAuth2Api',
				isManaged: false,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'custom-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'custom-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should not delete scope for googleSheetsOAuth2Api credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'googleSheetsOAuth2Api',
				isManaged: false,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'custom-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'custom-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should not delete scope for googleCalendarOAuth2Api credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'googleCalendarOAuth2Api',
				isManaged: false,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'custom-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'custom-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should not delete scope for googleCloudStorageOAuth2Api credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'googleCloudStorageOAuth2Api',
				isManaged: false,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'custom-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'custom-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should not delete scope for zendeskOAuth2Api credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'zendeskOAuth2Api',
				isManaged: false,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'custom-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'custom-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should not delete scope for typeformOAuth2Api credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'typeformOAuth2Api',
				isManaged: false,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'custom-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'custom-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should not delete scope for non-OAuth2 credentials', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'testApi',
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'old-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'old-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'old-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should not delete scope when the credential inherits an editable scope property', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'customOAuth2Api',
				isManaged: false,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id', scope: 'custom-scope' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);
			credentialsHelper.getCredentialsProperties.mockReturnValue([
				{ displayName: 'Scope', name: 'scope', type: 'string', default: '' },
			]);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id', scope: 'custom-scope' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should delete scope when the credential overrides the inherited scope as hidden', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'gmailOAuth2',
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'stale-scope' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);
			credentialsHelper.getCredentialsProperties.mockReturnValue([
				{ displayName: 'Scope', name: 'scope', type: 'hidden', default: 'default-scope' },
			]);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should delete scope when getCredentialsProperties throws', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'unknownOAuth2Api',
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'stale-scope' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);
			credentialsHelper.getCredentialsProperties.mockImplementation(() => {
				throw new Error('Unknown credential type');
			});

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should delete scope for managed credentials of a generic editable-scope type', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'googleOAuth2Api',
				isManaged: true,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});

		it('should delete scope for managed credentials that inherit an editable scope property', async () => {
			const credential = mock<CredentialsEntity>({
				id: '1',
				type: 'customOAuth2Api',
				isManaged: true,
			});
			const mockDecryptedData = { clientId: 'client-id', scope: 'custom-scope' };
			const mockOAuthCredentials = { clientId: 'client-id' };
			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>();

			vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(mockAdditionalData);
			credentialsHelper.getDecrypted.mockResolvedValue(mockDecryptedData);
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(mockOAuthCredentials);
			credentialsHelper.getCredentialsProperties.mockReturnValue([
				{ displayName: 'Scope', name: 'scope', type: 'string', default: '' },
			]);

			await service.getOAuthCredentials(credential);

			expect(credentialsHelper.applyDefaultsAndOverwrites).toHaveBeenCalledWith(
				mockAdditionalData,
				{ clientId: 'client-id' },
				credential.type,
				'internal',
				undefined,
				undefined,
				undefined,
			);
		});
	});

	describe('generateAOauth2AuthUri', () => {
		it('should log only the credential ID and origin', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: vi.fn().mockReturnValue({ toString: () => 'https://example.domain/auth' }),
					},
				} as any;
			});
			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials: {
					clientId: 'client_id',
					clientSecret: 'client_secret',
					authUrl: 'https://example.domain/oauth2/auth',
					accessTokenUrl: 'https://example.domain/oauth2/token',
					scope: 'openid',
					grantType: 'authorizationCode',
					authentication: 'header',
				},
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
				authorizationHeader: 'Bearer test-value',
			});

			expect(logger.debug).toHaveBeenCalledWith('OAuth2 authorization url created for credential', {
				credentialId: '1',
				origin: 'static-credential',
			});
		});

		it('should generate auth URI without dynamic client registration', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () =>
					'https://example.domain/oauth2/auth?client_id=client_id&redirect_uri=http://localhost:5678/rest/oauth2-credential/callback&response_type=code&state=state&scope=openid',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials: OAuth2CredentialData = {
				clientId: 'client_id',
				clientSecret: 'client_secret',
				authUrl: 'https://example.domain/oauth2/auth',
				accessTokenUrl: 'https://example.domain/oauth2/token',
				scope: 'openid',
				grantType: 'authorizationCode',
				authentication: 'header',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const generateAOuth2AuthUriBound = service.generateAOauth2AuthUri.bind(service);
			const authUri = await generateAOuth2AuthUriBound(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(authUri).toContain('https://example.domain/oauth2/auth');
			expect(service.getNewConnectionCredentials).toHaveBeenCalledWith(credential, 'user-id');
			// CSRF/PKCE state must not be persisted to the credential; it lives in the cache.
			expect(service.encryptAndSaveData).not.toHaveBeenCalled();
			expect(cacheService.set).toHaveBeenCalledWith(
				expect.stringMatching(/^oauth:flow:/),
				expect.objectContaining({ csrfSecret: expect.any(String) }),
				expect.any(Number),
			);
			expect(externalHooks.run).toHaveBeenCalledWith('oauth2.authenticate', [
				expect.objectContaining({
					state: expect.any(String), // base64State
				}),
			]);

			// Reject javascript: and data: protocols in OAuth2 URLs (XSS)
			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials: {
					...oauthCredentials,
					authUrl: "javascript:alert('Hacked')//",
				},
			});
			const promiseJs = generateAOuth2AuthUriBound(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});
			await expect(promiseJs).rejects.toThrow(BadRequestError);
			await expect(promiseJs).rejects.toThrow(/OAuth url must use HTTP or HTTPS protocol/);

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials: {
					...oauthCredentials,
					accessTokenUrl: 'data:text/html,<script>alert(1)</script>',
				},
			});
			const promiseData = generateAOuth2AuthUriBound(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});
			await expect(promiseData).rejects.toThrow(BadRequestError);
			await expect(promiseData).rejects.toThrow(/OAuth url must use HTTP or HTTPS protocol/);
		});

		it('should generate auth URI with PKCE flow', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const pkceChallenge = await import('pkce-challenge');
			vi.mocked(pkceChallenge.default).mockResolvedValue({
				code_verifier: 'code_verifier',
				code_challenge: 'code_challenge',
			});

			const mockGetUri = vi.fn().mockReturnValue({
				toString: () =>
					'https://example.domain/oauth2/auth?client_id=client_id&redirect_uri=http://localhost:5678/rest/oauth2-credential/callback&response_type=code&state=state&scope=openid&code_challenge=code_challenge&code_challenge_method=S256',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials: OAuth2CredentialData = {
				clientId: 'client_id',
				clientSecret: 'client_secret',
				authUrl: 'https://example.domain/oauth2/auth',
				accessTokenUrl: 'https://example.domain/oauth2/token',
				scope: 'openid',
				grantType: 'pkce',
				authentication: 'header',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const authUri = await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(authUri).toContain('code_challenge=code_challenge');
			// CSRF + PKCE state both go to the cache, not to the credential
			expect(service.encryptAndSaveData).not.toHaveBeenCalled();
			expect(cacheService.set).toHaveBeenCalledWith(
				expect.stringMatching(/^oauth:flow:/),
				expect.objectContaining({
					csrfSecret: expect.any(String),
					codeVerifier: 'code_verifier',
				}),
				expect.any(Number),
			);
		});

		it('should generate auth URI with auth query parameters', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () =>
					'https://example.domain/oauth2/auth?client_id=client_id&redirect_uri=http://localhost:5678/rest/oauth2-credential/callback&response_type=code&state=state&scope=openid&custom_param=value',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials: OAuth2CredentialData = {
				clientId: 'client_id',
				clientSecret: 'client_secret',
				authUrl: 'https://example.domain/oauth2/auth',
				accessTokenUrl: 'https://example.domain/oauth2/token',
				scope: 'openid',
				grantType: 'authorizationCode',
				authentication: 'header',
				authQueryParameters: 'custom_param=value',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const authUri = await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(authUri).toContain('https://example.domain/oauth2/auth');
			expect(mockGetUri).toHaveBeenCalled();
		});

		it('should merge authQueryParameters into the authorize URL query', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');

			// Capture the options passed into the ClientOAuth2 constructor to prove the service
			// parses authQueryParameters and sets oAuthOptions.query from it.
			let capturedOptions: { query?: Record<string, string> } | undefined;
			vi.mocked(ClientOAuth2).mockImplementation(function (options) {
				capturedOptions = options as { query?: Record<string, string> };
				return {
					code: {
						getUri: () => ({
							toString: () => 'https://example.domain/oauth2/auth?response_type=code',
						}),
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'microsoftOutlookOAuth2Api' });
			const oauthCredentials: OAuth2CredentialData = {
				clientId: 'client_id',
				clientSecret: 'client_secret',
				authUrl: 'https://example.domain/oauth2/auth',
				accessTokenUrl: 'https://example.domain/oauth2/token',
				scope: 'openid',
				grantType: 'authorizationCode',
				authentication: 'header',
				authQueryParameters: 'response_mode=query&prompt=select_account',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(capturedOptions?.query).toEqual({
				response_mode: 'query',
				prompt: 'select_account',
			});
		});

		it('should not set query when credentials have no authQueryParameters', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');

			let capturedOptions: { query?: Record<string, string> } | undefined;
			vi.mocked(ClientOAuth2).mockImplementation(function (options) {
				capturedOptions = options as { query?: Record<string, string> };
				return {
					code: {
						getUri: () => ({
							toString: () => 'https://example.domain/oauth2/auth?response_type=code',
						}),
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'microsoftOutlookOAuth2Api' });
			const oauthCredentials: OAuth2CredentialData = {
				clientId: 'client_id',
				clientSecret: 'client_secret',
				authUrl: 'https://example.domain/oauth2/auth',
				accessTokenUrl: 'https://example.domain/oauth2/token',
				scope: 'openid',
				grantType: 'authorizationCode',
				authentication: 'header',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(capturedOptions?.query).toBeUndefined();
		});

		it('should handle dynamic client registration with root-level server URL', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () =>
					'https://example.domain/oauth2/auth?client_id=registered_client_id&redirect_uri=http://localhost:5678/rest/oauth2-credential/callback&response_type=code&state=state&scope=openid profile',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://example.domain',
					authorization_endpoint: 'https://example.domain/oauth2/auth',
					token_endpoint: 'https://example.domain/oauth2/token',
					registration_endpoint: 'https://example.domain/oauth2/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
					code_challenge_methods_supported: ['S256'],
					scopes_supported: ['openid', 'profile'],
					authorization_response_iss_parameter_supported: true,
				},
			} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: {
					client_id: 'registered_client_id',
					client_secret: 'registered_client_secret',
				},
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const authUri = await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(authUri).toContain('https://example.domain/oauth2/auth');
			expect(httpClientMock.get).toHaveBeenCalledWith(
				'https://example.domain/.well-known/oauth-authorization-server',
				expect.any(Object),
			);
			expect(httpClientMock.post).toHaveBeenCalledWith(
				'https://example.domain/oauth2/register',
				expect.objectContaining({
					// The test instance runs on localhost.
					application_type: 'native',
					client_name: 'n8n',
					grant_types: ['authorization_code', 'refresh_token'],
				}),
			);
			// JWE fields are only added when the oauth-jwe handler is set and jweEnabled is true.
			const dcrPayload = httpClientMock.post.mock.calls[0][1];
			expect(dcrPayload).not.toHaveProperty('jwks_uri');
			expect(dcrPayload).not.toHaveProperty('id_token_encrypted_response_alg');
			expect(dcrPayload).not.toHaveProperty('id_token_encrypted_response_enc');
			expect(externalHooks.run).toHaveBeenCalledWith(
				'oauth2.dynamicClientRegistration',
				expect.any(Array),
			);
			// DCR-driven fields still get persisted to the credential, but CSRF/PKCE do not.
			expect(service.encryptAndSaveData).toHaveBeenCalled();
			const callArgs = (service.encryptAndSaveData as Mock).mock.calls[0];
			expect(callArgs[0]).toBe(credential);
			expect(callArgs[1]).toHaveProperty('authUrl', 'https://example.domain/oauth2/auth');
			expect(callArgs[1]).toHaveProperty('accessTokenUrl', 'https://example.domain/oauth2/token');
			expect(callArgs[1]).toHaveProperty('clientId', 'registered_client_id');
			expect(callArgs[1]).not.toHaveProperty('clientSecret');
			expect(callArgs[1]).toHaveProperty('scope', 'openid profile');
			expect(callArgs[1]).toHaveProperty('grantType', 'pkce');
			expect(callArgs[1]).not.toHaveProperty('csrfSecret');
			expect(callArgs[1]).not.toHaveProperty('codeVerifier');
			expect(callArgs[2]).toEqual(expect.arrayContaining(['authentication', 'clientSecret']));
			expect(cacheService.set).toHaveBeenCalledWith(
				expect.stringMatching(/^oauth:flow:/),
				expect.objectContaining({
					csrfSecret: expect.any(String),
					codeVerifier: 'code_verifier',
					issuer: 'https://example.domain',
					isIssuerParameterRequired: true,
				}),
				expect.any(Number),
			);
		});

		it.each([
			['omit the scope when the server advertises none', true, undefined],
			['default the scope to openid without automatic registration', false, ['openid']],
		])('should %s', async (_, useDynamicClientRegistration, expectedScopes) => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			let capturedOptions: { scopes?: string[] } | undefined;
			vi.mocked(ClientOAuth2).mockImplementation(function (options) {
				capturedOptions = options as { scopes?: string[] };
				return { code: { getUri: () => ({ toString: () => '' }) } } as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'mcpOAuth2Api' });
			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials: useDynamicClientRegistration
					? ({
							serverUrl: 'https://example.domain',
							useDynamicClientRegistration,
						} as OAuth2CredentialData)
					: ({
							clientId: 'client_id',
							authUrl: 'https://example.domain/oauth2/auth',
							accessTokenUrl: 'https://example.domain/oauth2/token',
							grantType: 'authorizationCode',
						} as OAuth2CredentialData),
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://example.domain',
					authorization_endpoint: 'https://example.domain/oauth2/auth',
					token_endpoint: 'https://example.domain/oauth2/token',
					registration_endpoint: 'https://example.domain/oauth2/register',
					token_endpoint_auth_methods_supported: ['none'],
					code_challenge_methods_supported: ['S256'],
				},
			} as any);
			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'registered_client_id' },
			} as any);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(capturedOptions?.scopes).toEqual(expectedScopes);
		});

		it('should throw BadRequestError when OAuth2 server metadata is invalid', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: { issuer: 'https://example.domain', invalid: 'metadata' },
			} as any);

			await expect(
				service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				}),
			).rejects.toThrow(BadRequestError);
			await expect(
				service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				}),
			).rejects.toThrow('Invalid OAuth2 server metadata');
		});

		it('should throw BadRequestError when client registration response is invalid', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://example.domain',
					authorization_endpoint: 'https://example.domain/oauth2/auth',
					token_endpoint: 'https://example.domain/oauth2/token',
					registration_endpoint: 'https://example.domain/oauth2/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['client_secret_basic'],
					code_challenge_methods_supported: ['S256'],
				},
			} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { invalid: 'response' },
			} as any);

			await expect(
				service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				}),
			).rejects.toThrow(BadRequestError);
			await expect(
				service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				}),
			).rejects.toThrow('Invalid client registration response');
		});

		it('should handle dynamic client registration with client_secret_post authentication', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () =>
					'https://example.domain/oauth2/auth?client_id=registered_client_id&redirect_uri=http://localhost:5678/rest/oauth2-credential/callback&response_type=code&state=state&scope=openid',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://example.domain',
					authorization_endpoint: 'https://example.domain/oauth2/auth',
					token_endpoint: 'https://example.domain/oauth2/token',
					registration_endpoint: 'https://example.domain/oauth2/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['client_secret_post'],
					code_challenge_methods_supported: ['S256'],
				},
			} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: {
					client_id: 'registered_client_id',
					client_secret: 'registered_client_secret',
				},
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const authUri = await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(authUri).toContain('https://example.domain/oauth2/auth');
			expect(oauthCredentials.authentication).toBe('body');
			expect(oauthCredentials.grantType).toBe('authorizationCode');
		});

		it('should skip userId in CSRF state when skipAuthOnOAuthCallback is true', async () => {
			// This test verifies the behavior when skipAuthOnOAuthCallback is true
			// Since the skipAuthOnOAuthCallback is evaluated at module load time,
			// we need to check the actual behavior by verifying the CSRF state doesn't include userId
			// when the env var is set. However, since it's evaluated at module load, we'll test
			// that the function works correctly with or without userId
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () =>
					'https://example.domain/oauth2/auth?client_id=client_id&redirect_uri=http://localhost:5678/rest/oauth2-credential/callback&response_type=code&state=state&scope=openid',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials: OAuth2CredentialData = {
				clientId: 'client_id',
				clientSecret: 'client_secret',
				authUrl: 'https://example.domain/oauth2/auth',
				accessTokenUrl: 'https://example.domain/oauth2/token',
				scope: 'openid',
				grantType: 'authorizationCode',
				authentication: 'header',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);
			vi.spyOn(service, 'createCsrfState').mockResolvedValue([
				'csrf-secret',
				'base64-state',
				'state-token',
			]);
			const storeOauthFlowState = vi
				.spyOn(service, 'storeOauthFlowState')
				.mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// The CSRF payload (incl. cid) is stashed server-side in the per-flow
			// cache instead of being encrypted into the state URL parameter.
			expect(storeOauthFlowState).toHaveBeenCalledWith(
				'state-token',
				expect.objectContaining({
					stateData: expect.objectContaining({ cid: '1' }),
				}),
			);
		});

		it('should store the managed app version in the flow state', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const credential = mock<CredentialsEntity>({ id: '1', type: 'googleOAuth2Api' });
			const oauthCredentials: OAuth2CredentialData = {
				clientId: 'client_id',
				clientSecret: 'client_secret',
				authUrl: 'https://example.domain/oauth2/auth',
				accessTokenUrl: 'https://example.domain/oauth2/token',
				scope: 'openid',
				grantType: 'authorizationCode',
				authentication: 'header',
			};
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { code: { getUri: vi.fn().mockReturnValue({ toString: () => 'uri' }) } } as any;
			});
			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
				managedVersion: 2,
			});
			vi.spyOn(service, 'createCsrfState').mockResolvedValue([
				'csrf-secret',
				'base64-state',
				'state-token',
			]);
			const storeOauthFlowState = vi
				.spyOn(service, 'storeOauthFlowState')
				.mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(storeOauthFlowState).toHaveBeenCalledWith(
				'state-token',
				expect.objectContaining({ managedVersion: 2 }),
			);
		});

		describe('browser binding', () => {
			it('does not apply binding when called without req/res', async () => {
				const credential = mock<CredentialsEntity>({ id: '1', type: 'genericOAuth2Api' });
				const oauthCredentials: OAuth2CredentialData = {
					clientId: 'client-id',
					authUrl: 'https://example.domain/oauth/authorize',
					accessTokenUrl: 'https://example.domain/oauth/token',
				} as OAuth2CredentialData;

				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials,
				});
				vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);
				vi.spyOn(service, 'createCsrfState').mockResolvedValue([
					'csrf-secret',
					'base64-state',
					'state-token',
				]);
				browserBindingService.isEnabled.mockReturnValue(true);

				const csrfData: CreateCsrfStateData = {
					cid: credential.id,
					origin: 'static-credential',
				};
				await service.generateAOauth2AuthUri(credential, csrfData);

				expect(browserBindingService.ensureBindingCookie).not.toHaveBeenCalled();
				expect(csrfData.bindingHash).toBeUndefined();
			});

			it('does not apply binding when the feature flag is off', async () => {
				const credential = mock<CredentialsEntity>({ id: '1', type: 'genericOAuth2Api' });
				const oauthCredentials: OAuth2CredentialData = {
					clientId: 'client-id',
					authUrl: 'https://example.domain/oauth/authorize',
					accessTokenUrl: 'https://example.domain/oauth/token',
				} as OAuth2CredentialData;

				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials,
				});
				vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);
				vi.spyOn(service, 'createCsrfState').mockResolvedValue([
					'csrf-secret',
					'base64-state',
					'state-token',
				]);
				browserBindingService.isEnabled.mockReturnValue(false);

				const csrfData: CreateCsrfStateData = {
					cid: credential.id,
					origin: 'static-credential',
				};
				const req = mock<Request>();
				const res = mock<Response>();
				await service.generateAOauth2AuthUri(credential, csrfData, req, res);

				expect(browserBindingService.ensureBindingCookie).not.toHaveBeenCalled();
				expect(csrfData.bindingHash).toBeUndefined();
			});

			it('applies bindingHash when flag is on and req/res are provided', async () => {
				const credential = mock<CredentialsEntity>({ id: '1', type: 'genericOAuth2Api' });
				const oauthCredentials: OAuth2CredentialData = {
					clientId: 'client-id',
					authUrl: 'https://example.domain/oauth/authorize',
					accessTokenUrl: 'https://example.domain/oauth/token',
				} as OAuth2CredentialData;

				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials,
				});
				vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);
				vi.spyOn(service, 'createCsrfState').mockResolvedValue([
					'csrf-secret',
					'base64-state',
					'state-token',
				]);
				browserBindingService.isEnabled.mockReturnValue(true);
				browserBindingService.ensureBindingCookie.mockReturnValue('nonce-value');
				browserBindingService.computeHash.mockReturnValue('hash-value');

				const csrfData: CreateCsrfStateData = {
					cid: credential.id,
					origin: 'static-credential',
				};
				const req = mock<Request>();
				const res = mock<Response>();
				await service.generateAOauth2AuthUri(credential, csrfData, req, res);

				expect(browserBindingService.ensureBindingCookie).toHaveBeenCalledWith(req, res);
				expect(browserBindingService.computeHash).toHaveBeenCalledWith('nonce-value');
				expect(csrfData.bindingHash).toBe('hash-value');
			});
		});
	});

	describe('generateAOauth2AuthUri with DCR scopes', () => {
		const registerWithScopes = async ({
			supportsDynamicClientRegistration,
		}: {
			supportsDynamicClientRegistration: boolean;
		}) => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: vi.fn().mockReturnValue({ toString: () => 'https://todoist.com/auth' }) },
				} as any;
			});
			const pkceChallenge = await import('pkce-challenge');
			vi.mocked(pkceChallenge.default).mockResolvedValue({
				code_verifier: 'code_verifier',
				code_challenge: 'code_challenge',
			});
			credentialsHelper.supportsDynamicClientRegistration.mockReturnValue(
				supportsDynamicClientRegistration,
			);
			credentialsHelper.getCredentialsProperties.mockReturnValue([
				{
					displayName: 'Scope',
					name: 'scope',
					type: 'hidden',
					default: 'data:read_write,data:delete',
				},
			]);

			const credential = mock<CredentialsEntity>({ id: '1', type: 'todoistOAuth2Api' });
			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials: {
					serverUrl: 'https://todoist.com',
					useDynamicClientRegistration: true,
				} as OAuth2CredentialData,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://todoist.com',
					authorization_endpoint: 'https://todoist.com/oauth/authorize',
					token_endpoint: 'https://todoist.com/oauth/access_token',
					registration_endpoint: 'https://todoist.com/oauth/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['none'],
					code_challenge_methods_supported: ['S256'],
					scopes_supported: ['data:read', 'data:read_write', 'data:delete', 'project:delete'],
				},
			} as any);
			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'registered-client-id' },
			} as any);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});
		};

		it('requests the scope that a credential type with Automatic mode declares', async () => {
			await registerWithScopes({ supportsDynamicClientRegistration: true });

			expect(httpClientMock.post).toHaveBeenCalledWith(
				'https://todoist.com/oauth/register',
				expect.objectContaining({ scope: 'data:read_write data:delete' }),
			);
			expect(service.encryptAndSaveData).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ scope: 'data:read_write,data:delete' }),
				expect.anything(),
			);
		});

		it('requests the advertised scopes for other credential types, such as MCP', async () => {
			await registerWithScopes({ supportsDynamicClientRegistration: false });

			expect(httpClientMock.post).toHaveBeenCalledWith(
				'https://todoist.com/oauth/register',
				expect.objectContaining({
					scope: 'data:read data:read_write data:delete project:delete',
				}),
			);
		});
	});

	describe('generateAOauth2AuthUri with DCR and RFC 8414 compliance', () => {
		it('should insert .well-known between host and path per RFC 8414', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () =>
					'https://example.domain/authorize?client_id=registered_client_id&redirect_uri=http://localhost:5678/rest/oauth2-credential/callback&response_type=code&state=state',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain/issuer1',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://example.domain/issuer1',
					authorization_endpoint: 'https://example.domain/issuer1/authorize',
					token_endpoint: 'https://example.domain/issuer1/token',
					registration_endpoint: 'https://example.domain/issuer1/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['client_secret_basic'],
					code_challenge_methods_supported: ['S256'],
					scopes_supported: ['openid', 'profile'],
				},
			} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: {
					client_id: 'registered_client_id',
					client_secret: 'registered_client_secret',
				},
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify RFC 8414: .well-known inserted between host and path
			expect(httpClientMock.get).toHaveBeenCalledWith(
				'https://example.domain/.well-known/oauth-authorization-server/issuer1',
				expect.any(Object),
			);
		});

		it('should handle root-level issuer URLs (no path)', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () =>
					'https://example.domain/authorize?client_id=test_id&redirect_uri=http://localhost:5678/rest/oauth2-credential/callback&response_type=code&state=state',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://example.domain',
					authorization_endpoint: 'https://example.domain/authorize',
					token_endpoint: 'https://example.domain/token',
					registration_endpoint: 'https://example.domain/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['client_secret_basic'],
					code_challenge_methods_supported: ['S256'],
				},
			} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: {
					client_id: 'test_id',
					client_secret: 'test_secret',
				},
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Root-level issuer: .well-known directly after origin
			expect(httpClientMock.get).toHaveBeenCalledWith(
				'https://example.domain/.well-known/oauth-authorization-server',
				expect.any(Object),
			);
		});

		it('should handle issuer URLs with trailing slashes', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://example.domain/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain/issuer1/',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://example.domain/issuer1',
					authorization_endpoint: 'https://example.domain/authorize',
					token_endpoint: 'https://example.domain/token',
					registration_endpoint: 'https://example.domain/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['client_secret_basic'],
					code_challenge_methods_supported: ['S256'],
				},
			} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Should strip trailing slash: /issuer1/ becomes /issuer1
			expect(httpClientMock.get).toHaveBeenCalledWith(
				'https://example.domain/.well-known/oauth-authorization-server/issuer1',
				expect.any(Object),
			);
		});

		it('should handle multi-segment paths correctly', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://oauth.example.com/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://oauth.example.com/tenant/auth/provider',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://oauth.example.com/tenant/auth/provider',
					authorization_endpoint: 'https://oauth.example.com/tenant/auth/provider/authorize',
					token_endpoint: 'https://oauth.example.com/tenant/auth/provider/token',
					registration_endpoint: 'https://oauth.example.com/tenant/auth/provider/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['client_secret_basic'],
					code_challenge_methods_supported: ['S256'],
				},
			} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Multi-segment path per RFC 8414
			expect(httpClientMock.get).toHaveBeenCalledWith(
				'https://oauth.example.com/.well-known/oauth-authorization-server/tenant/auth/provider',
				expect.any(Object),
			);
		});

		it('should fall back to OpenID Connect path insertion when RFC 8414 fails', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://example.domain/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain/issuer1',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Protected resource discovery fails (both calls)
			// Then RFC 8414 fails, OpenID Connect succeeds
			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404 Not Found')) // protected resource path-specific
				.mockRejectedValueOnce(new Error('404 Not Found')) // protected resource root
				.mockRejectedValueOnce(new Error('404 Not Found')) // RFC 8414
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://example.domain/issuer1',
						authorization_endpoint: 'https://example.domain/issuer1/authorize',
						token_endpoint: 'https://example.domain/issuer1/token',
						registration_endpoint: 'https://example.domain/issuer1/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify it tried protected resource discovery, then fell back to auth server discovery
			expect(httpClientMock.get).toHaveBeenCalledTimes(4);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				3, // After 2 protected resource calls
				'https://example.domain/.well-known/oauth-authorization-server/issuer1',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				4, // OpenID Connect path insertion succeeds
				'https://example.domain/.well-known/openid-configuration/issuer1',
				expect.any(Object),
			);
		});

		it('should fall back to OpenID Connect path appending when first two fail', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://example.domain/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: mockGetUri,
					},
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain/issuer1',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Protected resource discovery fails, then RFC 8414 and OpenID Connect path insertion fail, path appending succeeds
			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404 Not Found')) // protected resource path-specific
				.mockRejectedValueOnce(new Error('404 Not Found')) // protected resource root
				.mockRejectedValueOnce(new Error('404 Not Found')) // RFC 8414
				.mockRejectedValueOnce(new Error('404 Not Found')) // OpenID Connect path insertion
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://example.domain/issuer1',
						authorization_endpoint: 'https://example.domain/issuer1/authorize',
						token_endpoint: 'https://example.domain/issuer1/token',
						registration_endpoint: 'https://example.domain/issuer1/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify all endpoints were tried (2 protected resource + 3 auth server)
			expect(httpClientMock.get).toHaveBeenCalledTimes(5);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				3, // After 2 protected resource calls
				'https://example.domain/.well-known/oauth-authorization-server/issuer1',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				4,
				'https://example.domain/.well-known/openid-configuration/issuer1',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				5, // OpenID Connect path appending succeeds
				'https://example.domain/issuer1/.well-known/openid-configuration',
				expect.any(Object),
			);
		});

		it('should fall back to origin-only discovery when path-aware variants fail (Atlassian MCP)', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://mcp.atlassian.com/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'mcpOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://mcp.atlassian.com/v1/mcp',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404')) // protected resource path-specific
				.mockRejectedValueOnce(new Error('404')) // protected resource root
				.mockRejectedValueOnce(new Error('404')) // RFC 8414 path insertion
				.mockRejectedValueOnce(new Error('404')) // OpenID Connect path insertion
				.mockRejectedValueOnce(new Error('401')) // OpenID Connect path appending
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://mcp.atlassian.com',
						authorization_endpoint: 'https://mcp.atlassian.com/authorize',
						token_endpoint: 'https://mcp.atlassian.com/token',
						registration_endpoint: 'https://mcp.atlassian.com/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any); // origin-only fallback succeeds

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(httpClientMock.get).toHaveBeenCalledTimes(6);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				3,
				'https://mcp.atlassian.com/.well-known/oauth-authorization-server/v1/mcp',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				4,
				'https://mcp.atlassian.com/.well-known/openid-configuration/v1/mcp',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				5,
				'https://mcp.atlassian.com/v1/mcp/.well-known/openid-configuration',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				6,
				'https://mcp.atlassian.com/.well-known/oauth-authorization-server',
				expect.any(Object),
			);
		});

		it('should throw error when all discovery endpoints fail', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain/issuer1',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// All three endpoints fail
			vi.mocked(httpClientMock.get).mockRejectedValue(new Error('404 Not Found'));

			await expect(
				service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				}),
			).rejects.toThrow(BadRequestError);

			await expect(
				service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				}),
			).rejects.toThrow('Failed to discover OAuth2 authorization server metadata');

			// Should have tried all endpoints (2 protected resource + 4 auth server per invocation)
			expect(httpClientMock.get).toHaveBeenCalledTimes(12); // 6 calls per invocation × 2 invocations
		});

		it('should discover authorization server via protected resource metadata (MCP flow)', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://auth.example.com/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://mcp.notion.com/mcp',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Protected resource discovery (path-specific fails, root succeeds)
			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404')) // path-specific protected resource
				.mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
					},
				} as any) // root protected resource ✅
				// Authorization server metadata discovery
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://auth.example.com',
						authorization_endpoint: 'https://auth.example.com/authorize',
						token_endpoint: 'https://auth.example.com/token',
						registration_endpoint: 'https://auth.example.com/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify protected resource discovery was attempted
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				1,
				'https://mcp.notion.com/.well-known/oauth-protected-resource/mcp',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				2,
				'https://mcp.notion.com/.well-known/oauth-protected-resource',
				expect.any(Object),
			);

			// Verify authorization server discovery used the extracted URL
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				3,
				'https://auth.example.com/.well-known/oauth-authorization-server',
				expect.any(Object),
			);
		});

		it('should fall back to direct authorization server discovery when protected resource fails', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://example.domain/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain/issuer1',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Protected resource discovery fails (both path-specific and root)
			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404')) // path-specific protected resource
				.mockRejectedValueOnce(new Error('404')) // root protected resource
				// Fall back to direct authorization server discovery
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://example.domain/issuer1',
						authorization_endpoint: 'https://example.domain/issuer1/authorize',
						token_endpoint: 'https://example.domain/issuer1/token',
						registration_endpoint: 'https://example.domain/issuer1/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify protected resource discovery was attempted (and failed)
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				1,
				'https://example.domain/.well-known/oauth-protected-resource/issuer1',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				2,
				'https://example.domain/.well-known/oauth-protected-resource',
				expect.any(Object),
			);

			// Verify fallback to direct authorization server discovery
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				3,
				'https://example.domain/.well-known/oauth-authorization-server/issuer1',
				expect.any(Object),
			);
		});

		it('should skip discovery URLs that resolve with a non-200 status', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const pkceChallenge = await import('pkce-challenge');
			vi.mocked(pkceChallenge.default).mockResolvedValue({
				code_verifier: 'code_verifier',
				code_challenge: 'code_challenge',
			});
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://example.domain/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://example.domain/issuer1',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Protected resource discovery resolves with non-200 responses (e.g. a 204
			// or 404 body that didn't throw) - the loop must treat these as misses and
			// fall through, exactly like the rejected case.
			vi.mocked(httpClientMock.get)
				.mockResolvedValueOnce({ statusCode: 204, data: { ignored: true } } as any) // path-specific protected resource
				.mockResolvedValueOnce({ statusCode: 404, data: { ignored: true } } as any) // root protected resource
				// Fall back to direct authorization server discovery (200 succeeds)
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://example.domain/issuer1',
						authorization_endpoint: 'https://example.domain/issuer1/authorize',
						token_endpoint: 'https://example.domain/issuer1/token',
						registration_endpoint: 'https://example.domain/issuer1/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// The two non-200 protected resource responses were skipped, and discovery
			// continued to the direct authorization server URL.
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				1,
				'https://example.domain/.well-known/oauth-protected-resource/issuer1',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				2,
				'https://example.domain/.well-known/oauth-protected-resource',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				3,
				'https://example.domain/.well-known/oauth-authorization-server/issuer1',
				expect.any(Object),
			);
		});

		it('should handle Smithery MCP server with path-specific protected resource discovery', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://auth.smithery.ai/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'mcpOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://server.smithery.ai/@AnkitDigitalsherpa/weather_mcp',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Path-specific protected resource discovery succeeds
			vi.mocked(httpClientMock.get)
				.mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.smithery.ai/AnkitDigitalsherpa/weather_mcp'],
						resource: 'https://server.smithery.ai/@AnkitDigitalsherpa/weather_mcp',
					},
				} as any)
				// Authorization server metadata discovery
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://auth.smithery.ai/AnkitDigitalsherpa/weather_mcp',
						authorization_endpoint:
							'https://auth.smithery.ai/AnkitDigitalsherpa/weather_mcp/authorize',
						token_endpoint: 'https://auth.smithery.ai/AnkitDigitalsherpa/weather_mcp/token',
						registration_endpoint:
							'https://auth.smithery.ai/AnkitDigitalsherpa/weather_mcp/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify protected resource discovery (path-specific succeeded)
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				1,
				'https://server.smithery.ai/.well-known/oauth-protected-resource/@AnkitDigitalsherpa/weather_mcp',
				expect.any(Object),
			);

			// Verify authorization server discovery used extracted URL
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				2,
				'https://auth.smithery.ai/.well-known/oauth-authorization-server/AnkitDigitalsherpa/weather_mcp',
				expect.any(Object),
			);
		});

		it('should handle Notion MCP server with root protected resource discovery', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://mcp.notion.com/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'mcpOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://mcp.notion.com/mcp',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Path-specific fails, root protected resource discovery succeeds
			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404')) // path-specific
				.mockResolvedValueOnce({
					data: {
						resource: 'https://mcp.notion.com',
						resource_name: 'Notion MCP (Beta)',
						resource_documentation: 'https://developers.notion.com/docs/mcp',
						authorization_servers: ['https://mcp.notion.com'],
						bearer_methods_supported: ['header'],
					},
				} as any)
				// Authorization server metadata discovery (root-level)
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://mcp.notion.com',
						authorization_endpoint: 'https://mcp.notion.com/authorize',
						token_endpoint: 'https://mcp.notion.com/token',
						registration_endpoint: 'https://mcp.notion.com/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify protected resource discovery
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				1,
				'https://mcp.notion.com/.well-known/oauth-protected-resource/mcp',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				2,
				'https://mcp.notion.com/.well-known/oauth-protected-resource',
				expect.any(Object),
			);

			// Verify authorization server discovery (root-level issuer)
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				3,
				'https://mcp.notion.com/.well-known/oauth-authorization-server',
				expect.any(Object),
			);
		});

		it('should handle VEED.io with fallback to authorization server discovery', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://www.veed.io/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://www.veed.io/api/v1/oauth2',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Protected resource discovery fails (not an MCP server)
			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404')) // path-specific protected resource
				.mockRejectedValueOnce(new Error('404')) // root protected resource
				// Fallback to authorization server discovery (RFC 8414 succeeds)
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://www.veed.io/api/v1/oauth2',
						authorization_endpoint: 'https://www.veed.io/api/v1/oauth2/authorize',
						token_endpoint: 'https://www.veed.io/api/v1/oauth2/token',
						registration_endpoint: 'https://www.veed.io/api/v1/oauth2/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify protected resource discovery was attempted
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				1,
				'https://www.veed.io/.well-known/oauth-protected-resource/api/v1/oauth2',
				expect.any(Object),
			);
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				2,
				'https://www.veed.io/.well-known/oauth-protected-resource',
				expect.any(Object),
			);

			// Verify fallback to RFC 8414 authorization server discovery
			expect(httpClientMock.get).toHaveBeenNthCalledWith(
				3,
				'https://www.veed.io/.well-known/oauth-authorization-server/api/v1/oauth2',
				expect.any(Object),
			);
		});

		it('should reject malicious authorization server URL from protected resource (SSRF protection)', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'mcpOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://malicious-mcp.example.com/mcp',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Malicious protected resource returns javascript: protocol URL
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					authorization_servers: ['javascript:alert(1)'],
					resource: 'https://malicious-mcp.example.com/mcp',
				},
			} as any);

			try {
				await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});
				// Should not reach here
				expect(true).toBe(false);
			} catch (error) {
				expect(error).toBeInstanceOf(BadRequestError);
				expect((error as Error).message).toContain('OAuth url must use HTTP or HTTPS protocol');
			}
		});

		it('should succeed when server advertises only authorization_code without refresh_token', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://login.commonroom.io/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'https://login.commonroom.io',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			// Server metadata omits refresh_token from grant_types_supported (Common Room pattern)
			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404')) // protected resource path-specific
				.mockRejectedValueOnce(new Error('404')) // protected resource root
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://login.commonroom.io',
						authorization_endpoint: 'https://login.commonroom.io/authorize',
						token_endpoint: 'https://login.commonroom.io/token',
						registration_endpoint: 'https://login.commonroom.io/register',
						grant_types_supported: ['authorization_code'], // no refresh_token
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			// Should not throw "No supported grant type and authentication method found"
			await expect(
				service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				}),
			).resolves.toBeDefined();

			// The server advertises S256 but only client_secret_basic (no 'none'), so a
			// confidential authorization_code flow is selected rather than public-client PKCE.
			const callArgs = (service.encryptAndSaveData as Mock).mock.calls[0];
			expect(callArgs[1]).toHaveProperty('grantType', 'authorizationCode');
			expect(callArgs[1]).toHaveProperty('authentication', 'header');
		});

		it('should not produce double /.well-known/ paths when authorization server URL already contains /.well-known/', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockGetUri = vi.fn().mockReturnValue({
				toString: () => 'https://example.domain/authorize?client_id=test_id',
			});
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: { getUri: mockGetUri },
				} as any;
			});

			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			// Simulate the fallback path where serverUrl itself is the MCP server URL,
			// protected resource discovery fails, and authorizationServerUrl ends up being
			// a .well-known URL (or the server URL resolves to one with a .well-known path).
			// We test by providing a serverUrl whose path starts with /.well-known/ directly.
			const oauthCredentials = {
				serverUrl: 'https://example.domain/.well-known/openid-configuration',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			// Protected resource discovery fails (both)
			vi.mocked(httpClientMock.get)
				.mockRejectedValueOnce(new Error('404')) // protected resource path-specific
				.mockRejectedValueOnce(new Error('404')) // protected resource root
				.mockResolvedValueOnce({
					data: {
						issuer: 'https://example.domain',
						authorization_endpoint: 'https://example.domain/authorize',
						token_endpoint: 'https://example.domain/token',
						registration_endpoint: 'https://example.domain/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				} as any);

			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'test_id', client_secret: 'test_secret' },
			} as any);

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			// Verify the discovery URL used is the root-level one (no double /.well-known/)
			const authServerDiscoveryCall = httpClientMock.get.mock.calls[2]; // after 2 protected resource calls
			expect(authServerDiscoveryCall[0]).not.toContain(
				'/.well-known/openid-configuration/.well-known/',
			);
			expect(authServerDiscoveryCall[0]).toBe(
				'https://example.domain/.well-known/oauth-authorization-server',
			);
		});

		it('should reject malicious serverUrl before making any requests (SSRF protection)', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'mcpOAuth2Api' });
			const oauthCredentials = {
				serverUrl: 'file:///etc/passwd',
				useDynamicClientRegistration: true,
			} as OAuth2CredentialData;

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			try {
				await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});
				// Should not reach here
				expect(true).toBe(false);
			} catch (error) {
				expect(error).toBeInstanceOf(BadRequestError);
				expect((error as Error).message).toContain('OAuth url must use HTTP or HTTPS protocol');
			}
		});
	});

	describe('generateAOauth2AuthUri with DCR and JWE fields', () => {
		beforeEach(async () => {
			vi.mocked(httpClientMock.get).mockResolvedValue({
				data: {
					issuer: 'https://example.domain',
					authorization_endpoint: 'https://example.domain/oauth2/auth',
					token_endpoint: 'https://example.domain/oauth2/token',
					registration_endpoint: 'https://example.domain/oauth2/register',
					grant_types_supported: ['authorization_code', 'refresh_token'],
					token_endpoint_auth_methods_supported: ['client_secret_basic'],
					code_challenge_methods_supported: ['S256'],
					scopes_supported: ['openid'],
				},
			} as any);
			vi.mocked(httpClientMock.post).mockResolvedValue({
				data: { client_id: 'rid', client_secret: 'rs' },
			} as any);

			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return {
					code: {
						getUri: vi.fn().mockReturnValue({
							toString: () => 'https://example.domain/oauth2/auth?state=state',
						}),
					},
				} as any;
			});

			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);
		});

		async function runDcr(
			jweEnabled: boolean | undefined,
			inlineJwks: boolean | undefined = undefined,
		) {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'oAuth2Api' });
			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials: {
					serverUrl: 'https://example.domain',
					useDynamicClientRegistration: true,
					jweEnabled,
					inlineJwks,
				} as OAuth2CredentialData,
			});

			await service.generateAOauth2AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			return httpClientMock.post.mock.calls[0][1];
		}

		it.each([
			['jweEnabled=false, inlineJwks=undefined', false, undefined],
			['jweEnabled=false, inlineJwks=true', false, true],
			['jweEnabled=undefined, inlineJwks=true', undefined, true],
		])(
			'skips the proxy entirely when the credential has not opted into JWE (%s)',
			async (_label, jweEnabled, inlineJwks) => {
				const payload = await runDcr(jweEnabled, inlineJwks);

				expect(oauthJweServiceProxy.getDcrJweFields).not.toHaveBeenCalled();
				expect(payload).not.toHaveProperty('jwks_uri');
				expect(payload).not.toHaveProperty('jwks');
				expect(payload).not.toHaveProperty('id_token_encrypted_response_alg');
				expect(payload).not.toHaveProperty('id_token_encrypted_response_enc');
			},
		);

		it('forwards inlineJwks to the proxy when the credential has opted in', async () => {
			oauthJweServiceProxy.getDcrJweFields.mockResolvedValue({});

			await runDcr(true, true);

			expect(oauthJweServiceProxy.getDcrJweFields).toHaveBeenCalledWith(true);
		});

		it('defaults inlineJwks to false when the credential leaves it unset', async () => {
			oauthJweServiceProxy.getDcrJweFields.mockResolvedValue({});

			await runDcr(true, undefined);

			expect(oauthJweServiceProxy.getDcrJweFields).toHaveBeenCalledWith(false);
		});

		it('includes jwks_uri (not jwks) when the proxy returns the URI shape', async () => {
			const fields = {
				jwks_uri: 'http://localhost:5678/rest/.well-known/jwks.json',
				id_token_encrypted_response_alg: 'RSA-OAEP-256',
			};
			oauthJweServiceProxy.getDcrJweFields.mockResolvedValue(fields);

			const payload = await runDcr(true, false);

			expect(payload).toMatchObject(fields);
			expect(payload).not.toHaveProperty('jwks');
			// We deliberately leave `enc` for the IdP to choose.
			expect(payload).not.toHaveProperty('id_token_encrypted_response_enc');
		});

		it('includes jwks (not jwks_uri) when the proxy returns the inline shape', async () => {
			const fields = {
				jwks: { keys: [{ kty: 'RSA', alg: 'RSA-OAEP-256', kid: 'kid-1', n: 'n', e: 'AQAB' }] },
				id_token_encrypted_response_alg: 'RSA-OAEP-256',
			};
			oauthJweServiceProxy.getDcrJweFields.mockResolvedValue(fields);

			const payload = await runDcr(true, true);

			expect(payload).toMatchObject(fields);
			expect(payload).not.toHaveProperty('jwks_uri');
		});

		it('propagates errors thrown by the proxy', async () => {
			oauthJweServiceProxy.getDcrJweFields.mockRejectedValue(
				new Error('OAuth JWE public key is missing an "alg" field'),
			);

			await expect(runDcr(true)).rejects.toThrow('OAuth JWE public key is missing an "alg" field');
		});
	});

	describe('RFC 8707 resource parameter support', () => {
		const credential = mock<CredentialsEntity>({ id: '1', type: 'mcpOAuth2Api' });

		const makeDcrCredentials = (
			overrides: Partial<OAuth2CredentialData> = {},
		): OAuth2CredentialData =>
			({
				clientId: '',
				clientSecret: '',
				authUrl: '',
				accessTokenUrl: '',
				scope: 'openid',
				grantType: 'authorizationCode',
				authentication: 'header',
				useDynamicClientRegistration: true,
				serverUrl: 'https://mcp.example.com/mcp',
				...overrides,
			}) as OAuth2CredentialData;

		const mockClientOAuth2UriFromOptions = async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			vi.mocked(ClientOAuth2).mockImplementation(function (options) {
				return {
					code: {
						getUri: () => ({
							toString: () => {
								const url = new URL(options.authorizationUri ?? '');
								if (options.resource) url.searchParams.set('resource', options.resource);
								if (options.state) url.searchParams.set('state', options.state);
								for (const [key, value] of Object.entries(options.query ?? {})) {
									if (typeof value === 'string') url.searchParams.set(key, value);
								}
								return url.toString();
							},
						}),
					},
				} as any;
			});
		};

		const mockSuccessfulAuthorizationServerDiscovery = () => {
			vi.mocked(httpClientMock.get).mockResolvedValueOnce({
				data: {
					issuer: 'https://auth.example.com',
					authorization_endpoint: 'https://auth.example.com/oauth2/auth',
					token_endpoint: 'https://auth.example.com/oauth2/token',
					registration_endpoint: 'https://auth.example.com/oauth2/register',
					grant_types_supported: ['authorization_code'],
					token_endpoint_auth_methods_supported: ['client_secret_basic'],
					code_challenge_methods_supported: ['S256'],
					scopes_supported: ['openid'],
				},
			});
			vi.mocked(httpClientMock.post).mockResolvedValueOnce({
				data: {
					client_id: 'registered-client-id',
					client_secret: 'registered-client-secret',
				},
			});
		};

		describe('discoverAndResolveResource', () => {
			it('should throw InvalidOAuthUrlError when discovered authorization server URL is empty', async () => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: [''],
						resource: 'https://mcp.example.com',
					},
				});

				await expect(
					(service as any).discoverAndResolveResource(
						makeDcrCredentials(),
						{ cid: '1', origin: 'static-credential' } as any,
						'https://mcp.example.com',
					),
				).rejects.toThrow(InvalidOAuthUrlError);
			});

			it('should throw InvalidOAuthUrlError when discovered authorization server URL is rejected by OAuth URL validation', async () => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['ftp://127.0.0.1'],
						resource: 'https://mcp.example.com',
					},
				});

				await expect(
					(service as any).discoverAndResolveResource(
						makeDcrCredentials(),
						{ cid: '1', origin: 'static-credential' } as any,
						'https://mcp.example.com',
					),
				).rejects.toThrow(InvalidOAuthUrlError);
			});

			it('should keep the supplied authorization server when discovery fails and DCR is disabled', async () => {
				const oauthCredentials = makeDcrCredentials({
					useDynamicClientRegistration: false,
					resourceUrl: undefined,
				});
				const csrfData = { cid: '1', origin: 'static-credential' } as CreateCsrfStateData;
				const discoverSpy = vi
					.spyOn(service as any, 'discoverProtectedResourceMetadata')
					.mockRejectedValueOnce(new Error('not available'));

				const result = await (service as any).discoverAndResolveResource(
					oauthCredentials,
					csrfData,
					'https://auth.example.com',
				);

				expect(result).toEqual({
					authorizationServerUrl: 'https://auth.example.com',
					discoveredResource: undefined,
				});
				expect(oauthCredentials.resource).toBeUndefined();
				expect(csrfData.resource).toBeUndefined();
				discoverSpy.mockRestore();
			});

			it('should fall back to serverUrl as the authorization server when discovery fails and DCR is enabled', async () => {
				const oauthCredentials = makeDcrCredentials({
					serverUrl: 'https://auth.example.com/issuer',
					resourceUrl: undefined,
				});
				const csrfData = { cid: '1', origin: 'static-credential' } as CreateCsrfStateData;
				const discoverSpy = vi
					.spyOn(service as any, 'discoverProtectedResourceMetadata')
					.mockRejectedValueOnce(new Error('not available'));

				const result = await (service as any).discoverAndResolveResource(
					oauthCredentials,
					csrfData,
					'https://placeholder.example.com',
				);

				expect(result).toEqual({
					authorizationServerUrl: 'https://auth.example.com/issuer',
					discoveredResource: undefined,
				});
				expect(oauthCredentials.resource).toBeUndefined();
				expect(csrfData.resource).toBeUndefined();
				discoverSpy.mockRestore();
			});

			it('should store the resolved resource on the credential and CSRF state', async () => {
				const oauthCredentials = makeDcrCredentials({ resourceUrl: undefined });
				const csrfData = { cid: '1', origin: 'static-credential' } as CreateCsrfStateData;
				const discoverSpy = vi
					.spyOn(service as any, 'discoverProtectedResourceMetadata')
					.mockResolvedValueOnce({
						authorization_servers: ['https://auth.example.com'],
						resource: 'https://mcp.example.com/mcp',
					});

				await (service as any).discoverAndResolveResource(
					oauthCredentials,
					csrfData,
					'https://placeholder.example.com',
				);

				expect(oauthCredentials.resource).toBe('https://mcp.example.com/mcp');
				expect(csrfData.resource).toBe('https://mcp.example.com/mcp');
				discoverSpy.mockRestore();
			});
		});

		describe('registerClient', () => {
			const makeMetadata = (overrides: Record<string, unknown> = {}) => ({
				issuer: 'https://auth.example.com',
				authorization_endpoint: 'https://auth.example.com/oauth2/auth',
				token_endpoint: 'https://auth.example.com/oauth2/token',
				registration_endpoint: 'https://auth.example.com/oauth2/register',
				grant_types_supported: ['authorization_code'],
				token_endpoint_auth_methods_supported: ['client_secret_basic'],
				code_challenge_methods_supported: ['S256'],
				...overrides,
			});

			describe('with client ID metadata documents (CIMD)', () => {
				const cimdMetadata = (overrides: Record<string, unknown> = {}) =>
					makeMetadata({
						client_id_metadata_document_supported: true,
						token_endpoint_auth_methods_supported: ['none'],
						code_challenge_methods_supported: ['S256'],
						...overrides,
					});

				beforeEach(() => {
					globalConfig.auth.oauthCimdEnabled = true;
					urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');
				});

				it('should use the instance metadata document URL as the client ID without registering', async () => {
					const oauthCredentials = makeDcrCredentials({ clientSecret: 'stale-secret' });
					const toUpdate = {};
					const toDelete: string[] = [];
					vi.mocked(httpClientMock.get).mockResolvedValueOnce({ data: cimdMetadata() });

					await (service as any).registerClient(
						oauthCredentials,
						'https://auth.example.com',
						toUpdate,
						toDelete,
					);

					expect(httpClientMock.post).not.toHaveBeenCalled();
					expect(externalHooks.run).not.toHaveBeenCalledWith(
						'oauth2.dynamicClientRegistration',
						expect.anything(),
					);
					expect(toUpdate).toEqual({
						authUrl: 'https://auth.example.com/oauth2/auth',
						accessTokenUrl: 'https://auth.example.com/oauth2/token',
						grantType: 'pkce',
						usePkce: true,
						clientId: 'https://n8n.example.com/rest/oauth2-credential/client-metadata.json',
					});
					expect(toDelete).toEqual(['authentication', 'clientSecret']);
				});

				it('should use the configured metadata document URL', async () => {
					globalConfig.auth.oauthClientMetadataUrl =
						'https://oauth.example.com/client-metadata.json';
					const toUpdate: Record<string, unknown> = {};
					vi.mocked(httpClientMock.get).mockResolvedValueOnce({ data: cimdMetadata() });

					await (service as any).registerClient(
						makeDcrCredentials(),
						'https://auth.example.com',
						toUpdate,
						[],
					);

					expect(toUpdate.clientId).toBe('https://oauth.example.com/client-metadata.json');
					expect(httpClientMock.post).not.toHaveBeenCalled();
				});

				it.each([
					['the flag is off', {}, () => (globalConfig.auth.oauthCimdEnabled = false)],
					['the server does not support CIMD', { client_id_metadata_document_supported: false }],
					[
						'the server does not support public clients',
						{ token_endpoint_auth_methods_supported: ['client_secret_basic'] },
					],
					['the credential uses JWE', {}, undefined, { jweEnabled: true, inlineJwks: true }],
					[
						'the instance is not served over HTTPS',
						{},
						() => urlService.getInstanceBaseUrl.mockReturnValue('http://localhost:5678'),
					],
				] as Array<[string, Record<string, unknown>, (() => unknown)?, Record<string, unknown>?]>)(
					'should use DCR when %s',
					async (_, metadataOverrides, setup, credentialOverrides = {}) => {
						setup?.();
						oauthJweServiceProxy.getDcrJweFields.mockResolvedValue({ jwks: { keys: [] } });
						const toUpdate: Record<string, unknown> = {};
						vi.mocked(httpClientMock.get).mockResolvedValueOnce({
							data: cimdMetadata(metadataOverrides),
						});
						vi.mocked(httpClientMock.post).mockResolvedValueOnce({
							data: { client_id: 'registered-client-id', client_secret: 'secret' },
						});

						await (service as any).registerClient(
							makeDcrCredentials(credentialOverrides),
							'https://auth.example.com',
							toUpdate,
							[],
						);

						expect(httpClientMock.post).toHaveBeenCalledWith(
							'https://auth.example.com/oauth2/register',
							expect.any(Object),
						);
						expect(toUpdate.clientId).toBe('registered-client-id');
					},
				);

				it('should throw a clear error when the server supports neither CIMD nor DCR', async () => {
					vi.mocked(httpClientMock.get).mockResolvedValueOnce({
						data: cimdMetadata({
							client_id_metadata_document_supported: undefined,
							registration_endpoint: undefined,
						}),
					});

					await expect(
						(service as any).registerClient(
							makeDcrCredentials(),
							'https://auth.example.com',
							{},
							[],
						),
					).rejects.toThrow('The OAuth2 server does not support automatic client registration.');
					expect(httpClientMock.post).not.toHaveBeenCalled();
				});
			});

			describe('getClientMetadataDocument', () => {
				it('should throw NotFoundError when CIMD is off', () => {
					expect(() => service.getClientMetadataDocument()).toThrow(NotFoundError);
				});

				it('should list the instance callback as the redirect URI', () => {
					globalConfig.auth.oauthCimdEnabled = true;
					urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');

					expect(service.getClientMetadataDocument()).toEqual({
						client_id: 'https://n8n.example.com/rest/oauth2-credential/client-metadata.json',
						client_name: 'n8n',
						client_uri: 'https://n8n.io/',
						redirect_uris: ['https://n8n.example.com/rest/oauth2-credential/callback'],
						grant_types: ['authorization_code', 'refresh_token'],
						response_types: ['code'],
						token_endpoint_auth_method: 'none',
					});
				});
			});

			it('should register with the second discovery URL when the first one fails', async () => {
				const oauthCredentials = makeDcrCredentials();
				const toUpdate = {};

				vi.mocked(httpClientMock.get)
					.mockRejectedValueOnce(new Error('404'))
					.mockResolvedValueOnce({
						data: makeMetadata({ issuer: 'https://auth.example.com/issuer' }),
					});
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id' },
				});

				await (service as any).registerClient(
					oauthCredentials,
					'https://auth.example.com/issuer',
					toUpdate,
					[],
				);

				expect(httpClientMock.get).toHaveBeenNthCalledWith(
					1,
					'https://auth.example.com/.well-known/oauth-authorization-server/issuer',
					expect.any(Object),
				);
				expect(httpClientMock.get).toHaveBeenNthCalledWith(
					2,
					'https://auth.example.com/.well-known/openid-configuration/issuer',
					expect.any(Object),
				);
				expect(httpClientMock.post).toHaveBeenCalledWith(
					'https://auth.example.com/oauth2/register',
					expect.objectContaining({
						grant_types: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_method: 'client_secret_basic',
					}),
				);
				expect(toUpdate).toEqual(
					expect.objectContaining({
						authUrl: 'https://auth.example.com/oauth2/auth',
						accessTokenUrl: 'https://auth.example.com/oauth2/token',
						clientId: 'registered-client-id',
						grantType: 'authorizationCode',
						authentication: 'header',
					}),
				);
				expect(toUpdate).not.toHaveProperty('clientSecret');
				expect(toUpdate).not.toHaveProperty('scope');
			});

			it('should skip metadata whose issuer does not match the authorization server', async () => {
				vi.mocked(httpClientMock.get)
					.mockResolvedValueOnce({ data: makeMetadata({ issuer: 'https://attacker.example' }) })
					.mockResolvedValueOnce({ data: makeMetadata({ issuer: 'https://auth.example.com/' }) });
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id' },
				});

				const metadata = await (service as any).registerClient(
					makeDcrCredentials(),
					'https://auth.example.com',
					{},
					[],
				);

				expect(httpClientMock.get).toHaveBeenNthCalledWith(
					2,
					'https://auth.example.com/.well-known/openid-configuration',
					expect.any(Object),
				);
				// A terminating "/" does not change the well-known URL, so the issuer matches.
				expect(metadata.issuer).toBe('https://auth.example.com/');
			});

			it.each(['https://attacker.example', 'https://auth.example.com/tenant', undefined])(
				'should reject the metadata when the issuer is %s',
				async (issuer) => {
					vi.mocked(httpClientMock.get).mockResolvedValue({ data: makeMetadata({ issuer }) });

					await expect(
						(service as any).registerClient(
							makeDcrCredentials(),
							'https://auth.example.com',
							{},
							[],
						),
					).rejects.toThrow('does not match expected issuer https://auth.example.com');
					expect(httpClientMock.post).not.toHaveBeenCalled();
				},
			);

			it.each([
				['https://n8n.example.com', 'web'],
				['http://localhost:5678', 'native'],
				['http://127.0.0.1:5678', 'native'],
				['http://[::1]:5678', 'native'],
			])('should register an instance on %s as a %s application', async (baseUrl, type) => {
				urlService.getInstanceBaseUrl.mockReturnValue(baseUrl);
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({ data: makeMetadata() });
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id' },
				});

				await (service as any).registerClient(
					makeDcrCredentials(),
					'https://auth.example.com',
					{},
					[],
				);

				expect(httpClientMock.post).toHaveBeenCalledWith(
					'https://auth.example.com/oauth2/register',
					expect.objectContaining({ application_type: type }),
				);
			});

			it.each([[undefined], [[]], [['plain']]])(
				'should refuse to register when code_challenge_methods_supported is %o',
				async (methods) => {
					vi.mocked(httpClientMock.get).mockResolvedValueOnce({
						data: makeMetadata({ code_challenge_methods_supported: methods }),
					});

					await expect(
						(service as any).registerClient(
							makeDcrCredentials(),
							'https://auth.example.com',
							{},
							[],
						),
					).rejects.toThrow('does not support PKCE');
					expect(httpClientMock.post).not.toHaveBeenCalled();
				},
			);

			it.each([
				['header', 'client_secret_basic'],
				['body', 'client_secret_post'],
			] as const)(
				'should register client credentials flow using %s authentication',
				async (authentication, authMethod) => {
					const oauthCredentials = makeDcrCredentials();
					const toUpdate = {};

					vi.mocked(httpClientMock.get).mockResolvedValueOnce({
						data: makeMetadata({
							grant_types_supported: ['client_credentials'],
							token_endpoint_auth_methods_supported: [authMethod],
						}),
					});
					vi.mocked(httpClientMock.post).mockResolvedValueOnce({
						data: { client_id: 'registered-client-id', client_secret: 'registered-secret' },
					});

					await (service as any).registerClient(
						oauthCredentials,
						'https://auth.example.com',
						toUpdate,
						[],
					);

					expect(oauthCredentials.grantType).toBe('clientCredentials');
					expect(oauthCredentials.authentication).toBe(authentication);
					expect(toUpdate).toEqual(
						expect.objectContaining({
							grantType: 'clientCredentials',
							authentication,
							clientId: 'registered-client-id',
							clientSecret: 'registered-secret',
						}),
					);
					expect(httpClientMock.post).toHaveBeenCalledWith(
						'https://auth.example.com/oauth2/register',
						expect.objectContaining({
							grant_types: ['client_credentials'],
							token_endpoint_auth_method: authMethod,
						}),
					);
				},
			);

			it('should clear a stale PKCE flag when selecting client credentials', async () => {
				const oauthCredentials = makeDcrCredentials({ usePkce: true });
				const toUpdate = {};

				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: makeMetadata({
						grant_types_supported: ['client_credentials'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
					}),
				});
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id', client_secret: 'registered-secret' },
				});

				await (service as any).registerClient(
					oauthCredentials,
					'https://auth.example.com',
					toUpdate,
					[],
				);

				expect(oauthCredentials).toMatchObject({
					grantType: 'clientCredentials',
					usePkce: false,
				});
				expect(toUpdate).toEqual(expect.objectContaining({ usePkce: false }));
				expect((service as any).shouldUsePkce(oauthCredentials)).toBe(false);
			});

			it('should default client credentials flow to header authentication when the server omits token_endpoint_auth_methods_supported', async () => {
				const oauthCredentials = makeDcrCredentials();
				const toUpdate = {};

				const metadata = makeMetadata({ grant_types_supported: ['client_credentials'] });
				delete (metadata as Record<string, unknown>).token_endpoint_auth_methods_supported;
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({ data: metadata });
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id', client_secret: 'registered-secret' },
				});

				await (service as any).registerClient(
					oauthCredentials,
					'https://auth.example.com',
					toUpdate,
					[],
				);

				expect(oauthCredentials.grantType).toBe('clientCredentials');
				expect(oauthCredentials.authentication).toBe('header');
				expect(toUpdate).toEqual(
					expect.objectContaining({
						grantType: 'clientCredentials',
						authentication: 'header',
						clientId: 'registered-client-id',
						clientSecret: 'registered-secret',
					}),
				);
				expect(httpClientMock.post).toHaveBeenCalledWith(
					'https://auth.example.com/oauth2/register',
					expect.objectContaining({
						grant_types: ['client_credentials'],
						token_endpoint_auth_method: 'client_secret_basic',
					}),
				);
			});

			it('should throw when metadata does not advertise a supported grant/authentication combination', async () => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: makeMetadata({
						grant_types_supported: ['implicit'],
						token_endpoint_auth_methods_supported: ['none'],
					}),
				});

				await expect(
					(service as any).registerClient(makeDcrCredentials(), 'https://auth.example.com', {}, []),
				).rejects.toThrow('No supported grant type and authentication method found');
				expect(httpClientMock.post).not.toHaveBeenCalled();
			});

			describe('token_endpoint_auth_method negotiation with S256 support', () => {
				it.each([
					['body', 'client_secret_post'],
					['header', 'client_secret_basic'],
				] as const)(
					'should register %s authentication when the server advertises S256 but only %s',
					async (authentication, authMethod) => {
						const oauthCredentials = makeDcrCredentials();
						const toUpdate = {};

						vi.mocked(httpClientMock.get).mockResolvedValueOnce({
							data: makeMetadata({
								grant_types_supported: ['authorization_code'],
								token_endpoint_auth_methods_supported: [authMethod],
								code_challenge_methods_supported: ['S256'],
							}),
						});
						vi.mocked(httpClientMock.post).mockResolvedValueOnce({
							data: { client_id: 'registered-client-id', client_secret: 'registered-secret' },
						});

						await (service as any).registerClient(
							oauthCredentials,
							'https://auth.example.com',
							toUpdate,
							[],
						);

						expect(oauthCredentials.grantType).toBe('authorizationCode');
						expect(oauthCredentials.authentication).toBe(authentication);
						expect(oauthCredentials.usePkce).toBe(true);
						expect(toUpdate).toEqual(
							expect.objectContaining({
								grantType: 'authorizationCode',
								authentication,
								usePkce: true,
								clientId: 'registered-client-id',
								clientSecret: 'registered-secret',
							}),
						);
						expect(httpClientMock.post).toHaveBeenCalledWith(
							'https://auth.example.com/oauth2/register',
							expect.objectContaining({
								grant_types: ['authorization_code', 'refresh_token'],
								token_endpoint_auth_method: authMethod,
							}),
						);
					},
				);

				it('should honor the advertised order when both client authentication methods are supported', async () => {
					const oauthCredentials = makeDcrCredentials();
					const toUpdate = {};

					vi.mocked(httpClientMock.get).mockResolvedValueOnce({
						data: makeMetadata({
							grant_types_supported: ['authorization_code'],
							token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
							code_challenge_methods_supported: ['S256'],
						}),
					});
					vi.mocked(httpClientMock.post).mockResolvedValueOnce({
						data: { client_id: 'registered-client-id', client_secret: 'registered-secret' },
					});

					await (service as any).registerClient(
						oauthCredentials,
						'https://auth.example.com',
						toUpdate,
						[],
					);

					expect(oauthCredentials.grantType).toBe('authorizationCode');
					expect(oauthCredentials.authentication).toBe('body');
					expect(oauthCredentials.usePkce).toBe(true);
					expect(toUpdate).toEqual(
						expect.objectContaining({
							grantType: 'authorizationCode',
							authentication: 'body',
							usePkce: true,
							clientId: 'registered-client-id',
							clientSecret: 'registered-secret',
						}),
					);
					expect(httpClientMock.post).toHaveBeenCalledWith(
						'https://auth.example.com/oauth2/register',
						expect.objectContaining({
							grant_types: ['authorization_code', 'refresh_token'],
							token_endpoint_auth_method: 'client_secret_post',
						}),
					);
				});

				it('should register PKCE when the server supports both S256 and the none auth method', async () => {
					const oauthCredentials = makeDcrCredentials();
					const toUpdate = {};

					vi.mocked(httpClientMock.get).mockResolvedValueOnce({
						data: makeMetadata({
							grant_types_supported: ['authorization_code'],
							token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
							code_challenge_methods_supported: ['S256'],
						}),
					});
					vi.mocked(httpClientMock.post).mockResolvedValueOnce({
						data: { client_id: 'registered-client-id', client_secret: 'ignored-secret' },
					});

					await (service as any).registerClient(
						oauthCredentials,
						'https://auth.example.com',
						toUpdate,
						[],
					);

					expect(oauthCredentials.grantType).toBe('pkce');
					expect(httpClientMock.post).toHaveBeenCalledWith(
						'https://auth.example.com/oauth2/register',
						expect.objectContaining({
							grant_types: ['authorization_code', 'refresh_token'],
							token_endpoint_auth_method: 'none',
						}),
					);
				});

				it('should clear stale client authentication when DCR selects public-client PKCE', async () => {
					const oauthCredentials = makeDcrCredentials({
						clientSecret: 'stale-secret',
						authentication: 'header',
					});
					const toUpdate = {};
					const toDelete: string[] = [];

					vi.mocked(httpClientMock.get).mockResolvedValueOnce({
						data: makeMetadata({
							grant_types_supported: ['authorization_code'],
							token_endpoint_auth_methods_supported: ['none'],
							code_challenge_methods_supported: ['S256'],
						}),
					});
					vi.mocked(httpClientMock.post).mockResolvedValueOnce({
						data: { client_id: 'registered-client-id' },
					});

					await (service as any).registerClient(
						oauthCredentials,
						'https://auth.example.com',
						toUpdate,
						toDelete,
					);

					expect(oauthCredentials.grantType).toBe('pkce');
					expect(oauthCredentials.clientSecret).toBeUndefined();
					expect(oauthCredentials.authentication).toBeUndefined();
					expect(toDelete).toEqual(expect.arrayContaining(['clientSecret', 'authentication']));
				});

				it('should register PKCE when the server supports S256 and omits token_endpoint_auth_methods_supported', async () => {
					const oauthCredentials = makeDcrCredentials();
					const toUpdate = {};

					const metadata = makeMetadata({
						grant_types_supported: ['authorization_code'],
						code_challenge_methods_supported: ['S256'],
					});
					delete (metadata as Record<string, unknown>).token_endpoint_auth_methods_supported;
					vi.mocked(httpClientMock.get).mockResolvedValueOnce({ data: metadata });
					vi.mocked(httpClientMock.post).mockResolvedValueOnce({
						data: { client_id: 'registered-client-id' },
					});

					await (service as any).registerClient(
						oauthCredentials,
						'https://auth.example.com',
						toUpdate,
						[],
					);

					expect(oauthCredentials.grantType).toBe('pkce');
					expect(httpClientMock.post).toHaveBeenCalledWith(
						'https://auth.example.com/oauth2/register',
						expect.objectContaining({
							token_endpoint_auth_method: 'none',
						}),
					);
				});

				it('should fall back to PKCE when the server supports S256 but only advertises unrecognized auth methods', async () => {
					const oauthCredentials = makeDcrCredentials();
					const toUpdate = {};

					vi.mocked(httpClientMock.get).mockResolvedValueOnce({
						data: makeMetadata({
							grant_types_supported: ['authorization_code'],
							token_endpoint_auth_methods_supported: ['private_key_jwt'],
							code_challenge_methods_supported: ['S256'],
						}),
					});
					vi.mocked(httpClientMock.post).mockResolvedValueOnce({
						data: { client_id: 'registered-client-id' },
					});

					await (service as any).registerClient(
						oauthCredentials,
						'https://auth.example.com',
						toUpdate,
						[],
					);

					expect(oauthCredentials.grantType).toBe('pkce');
					expect(httpClientMock.post).toHaveBeenCalledWith(
						'https://auth.example.com/oauth2/register',
						expect.objectContaining({
							grant_types: ['authorization_code', 'refresh_token'],
							token_endpoint_auth_method: 'none',
						}),
					);
				});
			});
		});

		describe('InvalidTargetError', () => {
			it('should expose OAuth invalid_target response metadata', () => {
				const error = new InvalidTargetError('Invalid resource');

				expect(error.name).toBe('InvalidTargetError');
				expect(error.errorCode).toBe(400);
				expect(error.httpStatusCode).toBe(400);
			});
		});

		describe('discoverProtectedResourceMetadata', () => {
			it('should return normalized resource from protected resource metadata', async () => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
						resource: 'https://mcp.example.com/mcp///',
					},
				});

				const result = await (service as any).discoverProtectedResourceMetadata(
					'https://mcp.example.com/mcp',
				);

				expect(result).toEqual({
					authorization_servers: ['https://auth.example.com'],
					resource: 'https://mcp.example.com/mcp',
				});
			});

			it('should return undefined resource when metadata omits resource', async () => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
					},
				});

				const result = await (service as any).discoverProtectedResourceMetadata(
					'https://mcp.example.com',
				);

				expect(result).toEqual({
					authorization_servers: ['https://auth.example.com'],
				});
				expect(result.resource).toBeUndefined();
			});

			it('should keep all advertised authorization servers while callers use the first one', async () => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth1.example.com', 'https://auth2.example.com'],
						resource: 'https://mcp.example.com',
					},
				});

				const result = await (service as any).discoverProtectedResourceMetadata(
					'https://mcp.example.com',
				);

				expect(result.authorization_servers).toEqual([
					'https://auth1.example.com',
					'https://auth2.example.com',
				]);
				expect(result.resource).toBe('https://mcp.example.com');
			});

			it('should throw when protected resource discovery fails for every candidate URL', async () => {
				vi.mocked(httpClientMock.get).mockRejectedValue(new Error('network unavailable'));

				await expect(
					(service as any).discoverProtectedResourceMetadata('https://mcp.example.com/mcp'),
				).rejects.toThrow('Failed to discover protected resource metadata');
			});

			it('should throw when authorization_servers is empty (regression guard)', async () => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: [],
						resource: 'https://mcp.example.com',
					},
				});

				await expect(
					(service as any).discoverProtectedResourceMetadata('https://mcp.example.com'),
				).rejects.toThrow('Failed to discover protected resource metadata');
			});
		});

		describe('outbound request mapping and SSRF (factory migration)', () => {
			it('maps protected-resource discovery to a GET with JSON and full response', async () => {
				httpClientMock.get.mockResolvedValueOnce({
					data: { authorization_servers: ['https://auth.example.com'] },
				});

				await (service as any).discoverProtectedResourceMetadata('https://mcp.example.com');

				expect(requestMock).toHaveBeenCalledWith(
					expect.objectContaining({
						url: 'https://mcp.example.com/.well-known/oauth-protected-resource',
						method: 'GET',
						json: true,
						returnFullResponse: true,
					}),
				);
			});

			it('maps dynamic client registration to a POST carrying a JSON body', async () => {
				httpClientMock.get.mockResolvedValueOnce({
					data: {
						issuer: 'https://as.example.com',
						authorization_endpoint: 'https://as.example.com/authorize',
						token_endpoint: 'https://as.example.com/token',
						registration_endpoint: 'https://as.example.com/register',
						grant_types_supported: ['authorization_code'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				});
				httpClientMock.post.mockResolvedValueOnce({
					data: { client_id: 'cid', client_secret: 'secret' },
				});

				const oauthCredentials = { serverUrl: 'https://as.example.com' } as OAuth2CredentialData;
				await (service as any).registerClient(oauthCredentials, 'https://as.example.com', {}, []);

				expect(requestMock).toHaveBeenCalledWith(
					expect.objectContaining({
						url: 'https://as.example.com/register',
						method: 'POST',
						json: true,
						body: expect.objectContaining({ client_name: 'n8n' }),
					}),
				);
			});

			it('skips a discovery response whose status is not 200 and tries the next URL', async () => {
				// First candidate resolves with a non-200 (no rejection); the strict
				// statusCode === 200 check must reject it and fall through.
				requestMock.mockResolvedValueOnce({ statusCode: 204, body: {}, headers: {} });
				httpClientMock.get.mockResolvedValueOnce({
					data: { authorization_servers: ['https://auth.example.com'] },
				});

				const result = await (service as any).discoverProtectedResourceMetadata(
					'https://mcp.example.com/mcp',
				);

				expect(result.authorization_servers).toEqual(['https://auth.example.com']);
			});

			it('surfaces an SSRF-blocked discovery target as the normal "Failed to discover" path', async () => {
				httpClientMock.get.mockRejectedValue(
					new Error('Blocked by SSRF protection: 169.254.169.254'),
				);

				const promise = (service as any).discoverProtectedResourceMetadata(
					'https://mcp.example.com',
				);

				await expect(promise).rejects.toThrow(BadRequestError);
				await expect(promise).rejects.toThrow('Failed to discover protected resource metadata');
				// The raw SSRF error detail must not leak to the caller.
				await expect(promise).rejects.not.toThrow('169.254.169.254');
			});
		});

		describe('validateResourceUrlOrThrow', () => {
			it('should normalize valid resource URLs before returning them', () => {
				expect(
					(service as any).validateResourceUrlOrThrow(' https://mcp.example.com/mcp/// '),
				).toBe('https://mcp.example.com/mcp');
			});

			it('should reject malformed resource URLs with a generic invalid_target error', () => {
				expect(() => (service as any).validateResourceUrlOrThrow('not-a-url')).toThrow(
					InvalidTargetError,
				);
				expect(() => (service as any).validateResourceUrlOrThrow('not-a-url')).toThrow(
					'Invalid resource URL format.',
				);
			});

			it('should reject resource URLs blocked by OAuth URL validation', () => {
				expect(() => (service as any).validateResourceUrlOrThrow('ftp://127.0.0.1/mcp')).toThrow(
					InvalidTargetError,
				);
			});
		});

		describe('resolveResourceUrl', () => {
			it('should use discovered resource when no resource URL is supplied', () => {
				expect(
					(service as any).resolveResourceUrl(
						undefined,
						'https://mcp.example.com/mcp',
						'https://mcp.example.com/mcp',
					),
				).toBe('https://mcp.example.com/mcp');
			});

			it('should return undefined when neither supplied nor discovered resource is available', () => {
				expect(
					(service as any).resolveResourceUrl(undefined, undefined, 'https://mcp.example.com/mcp'),
				).toBeUndefined();
			});

			it('should accept supplied resource when it matches the discovered resource', () => {
				expect(
					(service as any).resolveResourceUrl(
						'https://mcp.example.com/mcp',
						'https://mcp.example.com/mcp',
						'https://mcp.example.com/mcp',
					),
				).toBe('https://mcp.example.com/mcp');
			});

			it('should reject supplied resource when it does not match the discovered resource', () => {
				expect(() =>
					(service as any).resolveResourceUrl(
						'https://mcp.example.com/other',
						'https://mcp.example.com/mcp',
						'https://mcp.example.com/mcp',
					),
				).toThrow(InvalidTargetError);
			});

			it('should accept supplied resource with matching origin when discovery has no resource', () => {
				expect(
					(service as any).resolveResourceUrl(
						'https://mcp.example.com/resource',
						undefined,
						'https://mcp.example.com/mcp',
					),
				).toBe('https://mcp.example.com/resource');
			});

			it('should reject supplied resource with mismatched origin when discovery has no resource', () => {
				expect(() =>
					(service as any).resolveResourceUrl(
						'https://other.example.com/resource',
						undefined,
						'https://mcp.example.com/mcp',
					),
				).toThrow('Resource URL origin must match the server URL origin.');
			});
		});

		describe('generateAOauth2AuthUri', () => {
			beforeEach(async () => {
				await mockClientOAuth2UriFromOptions();
				vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);
			});

			// NODE-6168: A successful HTTP status does not guarantee a metadata document.
			it.each([
				{ statusCode: 404, body: 'Not Found' },
				{ statusCode: 200, body: '<!DOCTYPE html><html><body>Sign in</body></html>' },
			])(
				'should fall back to OpenID discovery and register when OAuth metadata returns HTTP $statusCode with a text body',
				async ({ statusCode, body }) => {
					vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
						oauthCredentials: makeDcrCredentials(),
					});
					vi.mocked(httpClientMock.get)
						.mockResolvedValueOnce({
							data: {
								authorization_servers: ['https://auth.example.com'],
								resource: 'https://mcp.example.com/mcp',
							},
						})
						.mockResolvedValueOnce({ statusCode, data: body });
					mockSuccessfulAuthorizationServerDiscovery();

					const authUri = await service.generateAOauth2AuthUri(credential, {
						cid: credential.id,
						origin: 'static-credential',
						userId: 'user-id',
					});

					expect(httpClientMock.get).toHaveBeenCalledTimes(3);
					expect(httpClientMock.get).toHaveBeenNthCalledWith(
						1,
						'https://mcp.example.com/.well-known/oauth-protected-resource/mcp',
						expect.any(Object),
					);
					expect(httpClientMock.get).toHaveBeenNthCalledWith(
						2,
						'https://auth.example.com/.well-known/oauth-authorization-server',
						expect.any(Object),
					);
					expect(httpClientMock.get).toHaveBeenNthCalledWith(
						3,
						'https://auth.example.com/.well-known/openid-configuration',
						expect.any(Object),
					);
					expect(httpClientMock.post).toHaveBeenCalledExactlyOnceWith(
						'https://auth.example.com/oauth2/register',
						expect.objectContaining({
							client_name: 'n8n',
							redirect_uris: ['http://localhost:5678/rest/oauth2-credential/callback'],
						}),
					);
					expect(service.encryptAndSaveData).toHaveBeenCalledWith(
						credential,
						expect.objectContaining({
							authUrl: 'https://auth.example.com/oauth2/auth',
							accessTokenUrl: 'https://auth.example.com/oauth2/token',
							clientId: 'registered-client-id',
						}),
						expect.any(Array),
					);
					const url = new URL(authUri);
					expect(url.origin + url.pathname).toBe('https://auth.example.com/oauth2/auth');
				},
			);

			it('should include discovered resource in the authorize URL and CSRF state', async () => {
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: makeDcrCredentials(),
				});
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
						resource: 'https://mcp.example.com/mcp///',
					},
				});
				mockSuccessfulAuthorizationServerDiscovery();

				const authUri = await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});

				const url = new URL(authUri);
				expect(url.searchParams.get('resource')).toBe('https://mcp.example.com/mcp');
				// The resolved resource is stashed in the per-flow cache payload, not the URL state.
				expect(cacheService.set).toHaveBeenLastCalledWith(
					expect.any(String),
					expect.objectContaining({
						stateData: expect.objectContaining({ resource: 'https://mcp.example.com/mcp' }),
					}),
					expect.any(Number),
				);
			});

			it('should include PKCE parameters for confidential authorization-code clients that advertise S256', async () => {
				const pkceChallenge = await import('pkce-challenge');
				vi.mocked(pkceChallenge.default).mockResolvedValue({
					code_verifier: 'code_verifier',
					code_challenge: 'code_challenge',
				});
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: makeDcrCredentials(),
				});
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
						resource: 'https://mcp.example.com/mcp',
					},
				});
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						issuer: 'https://auth.example.com',
						authorization_endpoint: 'https://auth.example.com/oauth2/auth',
						token_endpoint: 'https://auth.example.com/oauth2/token',
						registration_endpoint: 'https://auth.example.com/oauth2/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
					},
				});
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id', client_secret: 'registered-secret' },
				});

				const authUri = await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});

				const url = new URL(authUri);
				expect(url.searchParams.get('code_challenge')).toBe('code_challenge');
				expect(url.searchParams.get('code_challenge_method')).toBe('S256');
				expect(httpClientMock.post).toHaveBeenCalledWith(
					'https://auth.example.com/oauth2/register',
					expect.objectContaining({
						token_endpoint_auth_method: 'client_secret_basic',
					}),
				);
				expect(service.encryptAndSaveData).toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({
						grantType: 'authorizationCode',
						authentication: 'header',
						usePkce: true,
					}),
					[],
				);
				expect(cacheService.set).toHaveBeenLastCalledWith(
					expect.any(String),
					expect.objectContaining({ codeVerifier: 'code_verifier' }),
					expect.any(Number),
				);
			});

			it('should persist stale client authentication cleanup when DCR selects public-client PKCE', async () => {
				const pkceChallenge = await import('pkce-challenge');
				vi.mocked(pkceChallenge.default).mockResolvedValue({
					code_verifier: 'code_verifier',
					code_challenge: 'code_challenge',
				});
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: makeDcrCredentials({
						clientSecret: 'stale-secret',
						authentication: 'header',
					}),
				});
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
						resource: 'https://mcp.example.com/mcp',
					},
				});
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						issuer: 'https://auth.example.com',
						authorization_endpoint: 'https://auth.example.com/oauth2/auth',
						token_endpoint: 'https://auth.example.com/oauth2/token',
						registration_endpoint: 'https://auth.example.com/oauth2/register',
						grant_types_supported: ['authorization_code'],
						token_endpoint_auth_methods_supported: ['none'],
						code_challenge_methods_supported: ['S256'],
					},
				});
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id' },
				});

				await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});

				expect(service.encryptAndSaveData).toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({
						grantType: 'pkce',
						usePkce: true,
						clientId: 'registered-client-id',
					}),
					expect.arrayContaining(['authentication', 'clientSecret']),
				);
			});

			it('should omit resource when discovery and credential input do not provide one', async () => {
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: makeDcrCredentials(),
				});
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
					},
				});
				mockSuccessfulAuthorizationServerDiscovery();

				const authUri = await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});

				expect(new URL(authUri).searchParams.has('resource')).toBe(false);
				const storedFlowState = vi.mocked(cacheService.set).mock.lastCall?.[1] as {
					stateData: Record<string, unknown>;
				};
				expect(storedFlowState.stateData.resource).toBeUndefined();
			});

			it('should include normalized user-supplied resource URL when it matches discovery', async () => {
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: makeDcrCredentials({
						resourceUrl: 'https://mcp.example.com/mcp///',
					} as Partial<OAuth2CredentialData>),
				});
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
						resource: 'https://mcp.example.com/mcp',
					},
				});
				mockSuccessfulAuthorizationServerDiscovery();

				const authUri = await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});

				expect(new URL(authUri).searchParams.get('resource')).toBe('https://mcp.example.com/mcp');
			});

			it('should reject user-supplied resource URL that differs from discovered resource', async () => {
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: makeDcrCredentials({
						resourceUrl: 'https://mcp.example.com/other',
					} as Partial<OAuth2CredentialData>),
				});
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						authorization_servers: ['https://auth.example.com'],
						resource: 'https://mcp.example.com/mcp',
					},
				});

				await expect(
					service.generateAOauth2AuthUri(credential, {
						cid: credential.id,
						origin: 'static-credential',
						userId: 'user-id',
					}),
				).rejects.toThrow(InvalidTargetError);
			});

			it('should reject malformed user-supplied resource URL before generating authorize URL', async () => {
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: makeDcrCredentials({
						resourceUrl: 'not-a-url',
					} as Partial<OAuth2CredentialData>),
				});

				await expect(
					service.generateAOauth2AuthUri(credential, {
						cid: credential.id,
						origin: 'static-credential',
						userId: 'user-id',
					}),
				).rejects.toThrow('Invalid resource URL format.');
			});

			it('should use resourceUrl for static credentials (useDynamicClientRegistration: false)', async () => {
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: makeDcrCredentials({
						clientId: 'client-id',
						clientSecret: 'client-secret',
						authUrl: 'https://auth.example.com/oauth2/auth',
						accessTokenUrl: 'https://auth.example.com/oauth2/token',
						useDynamicClientRegistration: false,
						resourceUrl: 'https://mcp.example.com/mcp///',
					} as Partial<OAuth2CredentialData>),
				});
				vi.mocked(httpClientMock.get).mockRejectedValue(new Error('discovery unavailable'));

				const authUri = await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});

				const url = new URL(authUri);
				expect(url.origin + url.pathname).toBe('https://auth.example.com/oauth2/auth');
				expect(url.searchParams.get('resource')).toBe('https://mcp.example.com/mcp');
				expect(cacheService.set).toHaveBeenLastCalledWith(
					expect.any(String),
					expect.objectContaining({
						stateData: expect.objectContaining({ resource: 'https://mcp.example.com/mcp' }),
					}),
					expect.any(Number),
				);
			});

			describe('client registration telemetry', () => {
				const baseMetadata = {
					issuer: 'https://mcp.example.com/mcp',
					authorization_endpoint: 'https://auth.example.com/oauth2/auth',
					token_endpoint: 'https://auth.example.com/oauth2/token',
					grant_types_supported: ['authorization_code'],
					token_endpoint_auth_methods_supported: ['none'],
					code_challenge_methods_supported: ['S256'],
				};

				const mockMetadata = (metadata: Record<string, unknown> | undefined) => {
					vi.mocked(httpClientMock.get).mockImplementation(async (url: string) => {
						if (metadata && url.includes('oauth-authorization-server')) return { data: metadata };
						throw new Error('not found');
					});
					vi.mocked(httpClientMock.post).mockResolvedValue({
						data: { client_id: 'registered-client-id' },
					});
				};

				const generate = async () =>
					await service.generateAOauth2AuthUri(credential, {
						cid: credential.id,
						origin: 'static-credential',
						userId: 'user-id',
					});

				beforeEach(async () => {
					const pkceChallenge = await import('pkce-challenge');
					vi.mocked(pkceChallenge.default).mockResolvedValue({
						code_verifier: 'code_verifier',
						code_challenge: 'code_challenge',
					});
					vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
						oauthCredentials: makeDcrCredentials(),
					});
				});

				it('should report a DCR registration', async () => {
					mockMetadata({
						...baseMetadata,
						registration_endpoint: 'https://auth.example.com/oauth2/register',
					});

					await generate();

					expect(eventService.emit).toHaveBeenCalledWith('oauth-client-registered', {
						userId: 'user-id',
						credentialId: '1',
						credentialType: 'mcpOAuth2Api',
						method: 'dcr',
						success: true,
						cimdEnabled: false,
						serverSupportsCimd: false,
						serverSupportsDcr: true,
					});
				});

				it('should report a CIMD registration', async () => {
					globalConfig.auth.oauthCimdEnabled = true;
					urlService.getInstanceBaseUrl.mockReturnValue('https://n8n.example.com');
					mockMetadata({ ...baseMetadata, client_id_metadata_document_supported: true });

					await generate();

					expect(httpClientMock.post).not.toHaveBeenCalled();
					expect(eventService.emit).toHaveBeenCalledWith(
						'oauth-client-registered',
						expect.objectContaining({
							method: 'cimd',
							success: true,
							cimdEnabled: true,
							serverSupportsCimd: true,
							serverSupportsDcr: false,
						}),
					);
				});

				it('should report a failure when the server supports neither CIMD nor DCR', async () => {
					mockMetadata(baseMetadata);

					await expect(generate()).rejects.toThrow(
						'does not support automatic client registration',
					);

					expect(eventService.emit).toHaveBeenCalledWith(
						'oauth-client-registered',
						expect.objectContaining({
							method: 'none_available',
							success: false,
							serverSupportsCimd: false,
							serverSupportsDcr: false,
						}),
					);
				});

				it('should report a failure without a method when metadata discovery fails', async () => {
					mockMetadata(undefined);

					await expect(generate()).rejects.toThrow(
						'Failed to discover OAuth2 authorization server metadata',
					);

					expect(eventService.emit).toHaveBeenCalledWith('oauth-client-registered', {
						userId: 'user-id',
						credentialId: '1',
						credentialType: 'mcpOAuth2Api',
						success: false,
						cimdEnabled: false,
					});
				});

				it('should not report when the credential does not use automatic registration', async () => {
					vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
						oauthCredentials: makeDcrCredentials({
							clientId: 'client-id',
							authUrl: 'https://auth.example.com/oauth2/auth',
							accessTokenUrl: 'https://auth.example.com/oauth2/token',
							useDynamicClientRegistration: false,
						}),
					});
					mockMetadata(undefined);

					await generate();

					expect(eventService.emit).not.toHaveBeenCalledWith(
						'oauth-client-registered',
						expect.anything(),
					);
				});
			});
		});

		describe('scope discovery from protected-resource metadata', () => {
			// Real-world shape captured from the Atlassian remote MCP server: the
			// protected-resource document (RFC 9728) advertises the scopes, while the
			// authorization-server metadata (RFC 8414) omits scopes_supported entirely.
			const ATLASSIAN_SERVER_URL = 'https://mcp.atlassian.com/v1/mcp/authv2';
			const ATLASSIAN_AUTH_SERVER = 'https://auth.atlassian.com/VCeDsk8ZHncYF1g234fKtc4lNipbBhu3';
			const RESOURCE_SCOPES = ['read:jira-work', 'search:confluence', 'offline_access'];

			const mockProtectedResourceDiscovery = (scopes?: string[]) => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						resource: ATLASSIAN_SERVER_URL,
						authorization_servers: [ATLASSIAN_AUTH_SERVER],
						...(scopes ? { scopes_supported: scopes } : {}),
					},
				});
			};

			// Authorization-server metadata WITHOUT scopes_supported and WITHOUT
			// token_endpoint_auth_methods_supported, advertising S256 (→ PKCE).
			const mockAuthServerWithoutScopes = () => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						issuer: ATLASSIAN_AUTH_SERVER,
						authorization_endpoint: 'https://auth.atlassian.com/authorize',
						token_endpoint: 'https://auth.atlassian.com/oauth/token',
						registration_endpoint: 'https://auth.atlassian.com/dcr/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						code_challenge_methods_supported: ['S256'],
					},
				});
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id' },
				});
			};

			const runAtlassianFlow = async (credentialOverrides: Partial<OAuth2CredentialData> = {}) => {
				const { ClientOAuth2 } = await import('@n8n/client-oauth2');
				const pkceChallenge = await import('pkce-challenge');
				vi.mocked(pkceChallenge.default).mockResolvedValue({
					code_verifier: 'code_verifier',
					code_challenge: 'code_challenge',
				});
				await mockClientOAuth2UriFromOptions();
				vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);
				vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
					oauthCredentials: // Under DCR the `scope` field is hidden and defaults to '' — the user
						// cannot supply scopes, so the flow depends entirely on discovery.
						makeDcrCredentials({
							serverUrl: ATLASSIAN_SERVER_URL,
							scope: '',
							...credentialOverrides,
						}),
				});

				await service.generateAOauth2AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				});

				const registerPayload = httpClientMock.post.mock.calls[0][1];
				const clientOptions = vi.mocked(ClientOAuth2).mock.calls[0][0];
				const persisted = (service.encryptAndSaveData as Mock).mock.calls[0][1];
				return { registerPayload, clientOptions, persisted };
			};

			it('requests protected-resource scopes when the auth server omits scopes_supported', async () => {
				mockProtectedResourceDiscovery(RESOURCE_SCOPES);
				mockAuthServerWithoutScopes();

				const { registerPayload, clientOptions, persisted } = await runAtlassianFlow();

				// The auth server advertises S256 and omits token_endpoint_auth_methods_supported,
				// so the public-client PKCE grant is selected.
				expect(persisted.grantType).toBe('pkce');
				// The scopes advertised by the protected resource are registered and requested.
				expect(registerPayload.scope).toBe(RESOURCE_SCOPES.join(' '));
				expect(persisted.scope).toBe(RESOURCE_SCOPES.join(' '));
				// The authorize request carries the discovered scopes (space-delimited).
				expect(clientOptions.scopes?.join(clientOptions.scopesSeparator)).toBe(
					RESOURCE_SCOPES.join(' '),
				);
			});

			it('falls back to authorization-server scopes when the protected resource omits them', async () => {
				mockProtectedResourceDiscovery(); // no scopes_supported on the resource
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						issuer: ATLASSIAN_AUTH_SERVER,
						authorization_endpoint: 'https://auth.atlassian.com/authorize',
						token_endpoint: 'https://auth.atlassian.com/oauth/token',
						registration_endpoint: 'https://auth.atlassian.com/dcr/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						token_endpoint_auth_methods_supported: ['client_secret_basic'],
						code_challenge_methods_supported: ['S256'],
						scopes_supported: ['openid', 'profile'],
					},
				});
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id', client_secret: 'registered-client-secret' },
				});

				const { registerPayload, persisted } = await runAtlassianFlow();

				expect(registerPayload.scope).toBe('openid profile');
				expect(persisted.scope).toBe('openid profile');
			});

			const mockAuthServerWithScopes = (scopes: string[]) => {
				vi.mocked(httpClientMock.get).mockResolvedValueOnce({
					data: {
						issuer: ATLASSIAN_AUTH_SERVER,
						authorization_endpoint: 'https://auth.atlassian.com/authorize',
						token_endpoint: 'https://auth.atlassian.com/oauth/token',
						registration_endpoint: 'https://auth.atlassian.com/dcr/register',
						grant_types_supported: ['authorization_code', 'refresh_token'],
						code_challenge_methods_supported: ['S256'],
						scopes_supported: scopes,
					},
				});
				vi.mocked(httpClientMock.post).mockResolvedValueOnce({
					data: { client_id: 'registered-client-id' },
				});
			};

			it('adds offline_access when the auth server offers it and the resource omits it', async () => {
				mockProtectedResourceDiscovery(['mcp']);
				mockAuthServerWithScopes(['mcp', 'offline_access']);

				const { registerPayload, clientOptions, persisted } = await runAtlassianFlow();

				expect(registerPayload.scope).toBe('mcp offline_access');
				expect(persisted.scope).toBe('mcp offline_access');
				expect(clientOptions.scopes?.join(clientOptions.scopesSeparator)).toBe(
					'mcp offline_access',
				);
			});

			it('does not repeat offline_access when the resource already advertises it', async () => {
				mockProtectedResourceDiscovery(['mcp', 'offline_access']);
				mockAuthServerWithScopes(['mcp', 'offline_access']);

				const { persisted } = await runAtlassianFlow();

				expect(persisted.scope).toBe('mcp offline_access');
			});

			// A scope the authorization server does not advertise would be rejected at the
			// authorize step, so a missing offline_access stays missing.
			it('leaves the scopes alone when the auth server does not offer offline_access', async () => {
				mockProtectedResourceDiscovery(['mcp']);
				mockAuthServerWithScopes(['mcp']);

				const { persisted } = await runAtlassianFlow();

				expect(persisted.scope).toBe('mcp');
			});

			it('leaves the scopes alone when the auth server advertises no scopes', async () => {
				mockProtectedResourceDiscovery(['mcp']);
				mockAuthServerWithoutScopes();

				const { persisted } = await runAtlassianFlow();

				expect(persisted.scope).toBe('mcp');
			});
		});

		describe('convertCredentialToOptions', () => {
			it('should include resource when credential has resource set', () => {
				const options = (service as any).convertCredentialToOptions({
					clientId: 'client-id',
					clientSecret: 'client-secret',
					authUrl: 'https://auth.example.com/oauth2/auth',
					accessTokenUrl: 'https://auth.example.com/oauth2/token',
					resource: 'https://mcp.example.com/mcp',
				});

				expect(options).toEqual(
					expect.objectContaining({ resource: 'https://mcp.example.com/mcp' }),
				);
			});

			it('should not emit a concrete resource value when credential has no resource', () => {
				const options = (service as any).convertCredentialToOptions({
					clientId: 'client-id',
					clientSecret: 'client-secret',
					authUrl: 'https://auth.example.com/oauth2/auth',
					accessTokenUrl: 'https://auth.example.com/oauth2/token',
				});

				expect(options.resource).toBeUndefined();
			});
		});
	});

	describe('generateAOauth1AuthUri', () => {
		it('should log only the credential ID and origin', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'twitterOAuth1Api' });
			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials: {
					consumerKey: 'consumer_key',
					consumerSecret: 'consumer_secret',
					requestTokenUrl: 'https://example.domain/oauth/request_token',
					authUrl: 'https://example.domain/oauth/authorize',
					accessTokenUrl: 'https://example.domain/oauth/access_token',
					signatureMethod: 'HMAC-SHA1',
				},
			});
			vi.mocked(httpClientMock.request).mockResolvedValue({
				data: 'oauth_token=random-token&oauth_token_secret=random-secret',
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.generateAOauth1AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
				authorizationHeader: 'Bearer test-value',
			});

			expect(logger.debug).toHaveBeenCalledWith('OAuth1 authorization url created for credential', {
				credentialId: '1',
				origin: 'static-credential',
			});
		});

		it('should generate auth URI for OAuth1 credential', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'twitterOAuth1Api' });
			const oauthCredentials: OAuth1CredentialData = {
				consumerKey: 'consumer_key',
				consumerSecret: 'consumer_secret',
				requestTokenUrl: 'https://example.domain/oauth/request_token',
				authUrl: 'https://example.domain/oauth/authorize',
				accessTokenUrl: 'https://example.domain/oauth/access_token',
				signatureMethod: 'HMAC-SHA1',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.request).mockResolvedValue({
				data: 'oauth_token=random-token&oauth_token_secret=random-secret',
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const authUri = await service.generateAOauth1AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(authUri).toContain('https://example.domain/oauth/authorize?oauth_token=random-token');
			// Neither csrfSecret nor the request-token secret may be persisted to the
			// credential — both live in the per-flow cache entry.
			expect(service.encryptAndSaveData).not.toHaveBeenCalled();
			expect(cacheService.set).toHaveBeenCalledWith(
				expect.stringMatching(/^oauth:flow:/),
				expect.objectContaining({
					csrfSecret: expect.any(String),
					oauthTokenSecret: 'random-secret',
				}),
				expect.any(Number),
			);
			expect(externalHooks.run).toHaveBeenCalledWith('oauth1.authenticate', expect.any(Array));
		});

		it('should store the managed app version in the flow state', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'twitterOAuth1Api' });
			const oauthCredentials: OAuth1CredentialData = {
				consumerKey: 'consumer_key',
				consumerSecret: 'consumer_secret',
				requestTokenUrl: 'https://example.domain/oauth/request_token',
				authUrl: 'https://example.domain/oauth/authorize',
				accessTokenUrl: 'https://example.domain/oauth/access_token',
				signatureMethod: 'HMAC-SHA1',
			};
			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
				managedVersion: 2,
			});
			vi.mocked(httpClientMock.request).mockResolvedValue({
				data: 'oauth_token=random-token&oauth_token_secret=random-secret',
			});

			await service.generateAOauth1AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(cacheService.set).toHaveBeenCalledWith(
				expect.stringMatching(/^oauth:flow:/),
				expect.objectContaining({ managedVersion: 2 }),
				expect.any(Number),
			);
		});

		it('should reject javascript: protocol in OAuth1 URL (XSS)', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'twitterOAuth1Api' });
			const oauthCredentials: OAuth1CredentialData = {
				consumerKey: 'consumer_key',
				consumerSecret: 'consumer_secret',
				requestTokenUrl: 'https://example.domain/oauth/request_token',
				authUrl: "javascript:alert('Hacked')//",
				accessTokenUrl: 'https://example.domain/oauth/access_token',
				signatureMethod: 'HMAC-SHA1',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});

			const promise = service.generateAOauth1AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});
			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow(/OAuth url must use HTTP or HTTPS protocol/);
		});

		it('should generate auth URI with different signature methods', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'twitterOAuth1Api' });
			const oauthCredentials: OAuth1CredentialData = {
				consumerKey: 'consumer_key',
				consumerSecret: 'consumer_secret',
				requestTokenUrl: 'https://example.domain/oauth/request_token',
				authUrl: 'https://example.domain/oauth/authorize',
				accessTokenUrl: 'https://example.domain/oauth/access_token',
				signatureMethod: 'HMAC-SHA256',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.request).mockResolvedValue({
				data: 'oauth_token=random-token&oauth_token_secret=random-secret',
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const authUri = await service.generateAOauth1AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			expect(authUri).toContain('https://example.domain/oauth/authorize?oauth_token=random-token');
			expect(service.encryptAndSaveData).not.toHaveBeenCalled();
			expect(cacheService.set).toHaveBeenCalledWith(
				expect.stringMatching(/^oauth:flow:/),
				expect.objectContaining({ csrfSecret: expect.any(String) }),
				expect.any(Number),
			);
		});

		it('should handle request token URL errors', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'twitterOAuth1Api' });
			const oauthCredentials: OAuth1CredentialData = {
				consumerKey: 'consumer_key',
				consumerSecret: 'consumer_secret',
				requestTokenUrl: 'https://example.domain/oauth/request_token',
				authUrl: 'https://example.domain/oauth/authorize',
				accessTokenUrl: 'https://example.domain/oauth/access_token',
				signatureMethod: 'HMAC-SHA1',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.request).mockRejectedValue(new Error('Request token failed'));

			await expect(
				service.generateAOauth1AuthUri(credential, {
					cid: credential.id,
					origin: 'static-credential',
					userId: 'user-id',
				}),
			).rejects.toThrow('Request token failed');
		});

		it('should preserve pre-existing query params on the authorization URL', async () => {
			const credential = mock<CredentialsEntity>({ id: '1', type: 'trelloOAuth1Api' });
			const oauthCredentials: OAuth1CredentialData = {
				consumerKey: 'consumer_key',
				consumerSecret: 'consumer_secret',
				requestTokenUrl: 'https://trello.com/1/OAuthGetRequestToken',
				authUrl:
					'https://trello.com/1/OAuthAuthorizeToken?scope=read,write,account&expiration=never&name=n8n',
				accessTokenUrl: 'https://trello.com/1/OAuthGetAccessToken',
				signatureMethod: 'HMAC-SHA1',
			};

			vi.spyOn(service, 'getNewConnectionCredentials').mockResolvedValue({
				oauthCredentials,
			});
			vi.mocked(httpClientMock.request).mockResolvedValue({
				data: 'oauth_token=random-token&oauth_token_secret=random-secret',
			});
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const authUri = await service.generateAOauth1AuthUri(credential, {
				cid: credential.id,
				origin: 'static-credential',
				userId: 'user-id',
			});

			const parsed = new URL(authUri);
			expect(parsed.searchParams.get('scope')).toBe('read,write,account');
			expect(parsed.searchParams.get('expiration')).toBe('never');
			expect(parsed.searchParams.get('name')).toBe('n8n');
			expect(parsed.searchParams.get('oauth_token')).toBe('random-token');
		});
	});

	describe('getOAuth1AccessToken', () => {
		const oauthCredentials: OAuth1CredentialData = {
			consumerKey: 'consumer_key',
			consumerSecret: 'consumer_secret',
			requestTokenUrl: 'https://trello.com/1/OAuthGetRequestToken',
			authUrl: 'https://trello.com/1/OAuthAuthorizeToken',
			accessTokenUrl: 'https://trello.com/1/OAuthGetAccessToken',
			signatureMethod: 'HMAC-SHA1',
		};

		it('should send a signed request to the access token endpoint and parse the response', async () => {
			vi.mocked(httpClientMock.request).mockResolvedValue({
				data: 'oauth_token=access-token&oauth_token_secret=access-secret',
			});

			const result = await service.getOAuth1AccessToken(oauthCredentials, {
				oauthToken: 'request-token',
				oauthVerifier: 'verifier',
				oauthTokenSecret: 'request-secret',
			});

			expect(result).toEqual({
				oauth_token: 'access-token',
				oauth_token_secret: 'access-secret',
			});

			const requestConfig = vi.mocked(httpClientMock.request).mock.calls.at(-1)?.[0];
			expect(requestConfig.method).toBe('POST');
			expect(requestConfig.url).toBe('https://trello.com/1/OAuthGetAccessToken');
			// The request must carry an OAuth1 signature and the request token in the
			// Authorization header.
			expect(requestConfig.headers.Authorization).toMatch(/^OAuth /);
			expect(requestConfig.headers.Authorization).toContain('oauth_signature');
			expect(requestConfig.headers.Authorization).toContain('oauth_token');
			// The verifier travels in the form-encoded body.
			expect(requestConfig.headers['content-type']).toBe('application/x-www-form-urlencoded');
			expect(requestConfig.body).toBe('oauth_verifier=verifier');
			// OAuth1 responses are form-urlencoded strings, so the raw text body is
			// requested and JSON parsing is never enabled.
			expect(requestConfig.encoding).toBe('text');
			expect(requestConfig.json).toBeUndefined();
		});

		it('should throw when the access token endpoint returns a non-string response', async () => {
			vi.mocked(httpClientMock.request).mockResolvedValue({ data: { not: 'a string' } });

			await expect(
				service.getOAuth1AccessToken(oauthCredentials, {
					oauthToken: 'request-token',
					oauthVerifier: 'verifier',
					oauthTokenSecret: 'request-secret',
				}),
			).rejects.toThrow(BadRequestError);
		});
	});

	describe('refreshOAuth2CredentialById', () => {
		const credentialId = 'cred-123';
		const projectId = 'proj-456';

		function makeCredential(
			overrides: Partial<ICredentialsDb> = {},
		): ICredentialsDb & { isGlobal: boolean } {
			return {
				id: credentialId,
				isGlobal: false,
				shared: [],
				...overrides,
			} as unknown as ICredentialsDb & { isGlobal: boolean };
		}

		it('returns null when the credential is not found', async () => {
			credentialsRepository.findOne.mockResolvedValue(null);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toBeNull();
		});

		it('returns null when the credential is not accessible to the given project', async () => {
			const credential = makeCredential({
				isGlobal: false,
				shared: [{ projectId: 'other-project' }] as never,
			});
			credentialsRepository.findOne.mockResolvedValue(credential as never);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toBeNull();
		});

		it('grants access when the credential is global regardless of project', async () => {
			const credential = makeCredential({ isGlobal: true, shared: [] });
			credentialsRepository.findOne.mockResolvedValue(credential as never);
			// Returns null because there's no oauthTokenData — but the access check passed
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
			} as unknown as OAuth2CredentialData);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			// Null because oauthTokenData is missing — not because of an access denial
			expect(result).toBeNull();
			expect(service.getOAuthCredentials).toHaveBeenCalled();
		});

		it('grants access when the project is a shared member', async () => {
			const credential = makeCredential({
				isGlobal: false,
				shared: [{ projectId }] as never,
			});
			credentialsRepository.findOne.mockResolvedValue(credential as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
			} as unknown as OAuth2CredentialData);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			// Access was granted — null because there's no oauthTokenData
			expect(result).toBeNull();
			expect(service.getOAuthCredentials).toHaveBeenCalled();
		});

		it('returns null when the credential has no stored oauthTokenData', async () => {
			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				// oauthTokenData intentionally absent
			} as unknown as OAuth2CredentialData);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toBeNull();
		});

		it('reports a dynamically registered credential whose client registration is gone', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			// Stands in for the real client: without a client id or token endpoint
			// the exchange is rejected by the authorization server.
			const mockToken = {
				refresh: vi.fn().mockRejectedValue(new Error('invalid_client')),
				client: {},
			};
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});

			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				useDynamicClientRegistration: true,
				serverUrl: 'https://mcp.linear.app/mcp',
				// clientId and accessTokenUrl are absent: nothing identifies the
				// client and there is no token endpoint to post to.
				oauthTokenData: {
					access_token: 'stale',
					refresh_token: 'refresh-tok',
					token_type: 'bearer',
				},
			} as unknown as OAuth2CredentialData);

			// Expect an error when DCR data is missing
			await expect(service.refreshOAuth2CredentialById(credentialId, projectId)).rejects.toThrow(
				UserError,
			);
			expect(mockToken.refresh).not.toHaveBeenCalled();
		});

		it('refreshes the token with token.refresh() for authorizationCode grant and returns a Bearer header', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const refreshed = {
				data: { access_token: 'new-token', token_type: 'bearer' },
				accessToken: 'new-token',
			};
			const mockToken = { refresh: vi.fn().mockResolvedValue(refreshed), client: {} };
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});

			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: {
					access_token: 'stale',
					refresh_token: 'refresh-tok',
					token_type: 'bearer',
				},
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toEqual({ headers: { Authorization: 'Bearer new-token' } });
			expect(mockToken.refresh).toHaveBeenCalledTimes(1);
		});

		it('stores and returns the new token expiry time', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const refreshed = {
				data: { access_token: 'new-token', token_type: 'bearer', expires_in: 3600 },
				accessToken: 'new-token',
			};
			const mockToken = { refresh: vi.fn().mockResolvedValue(refreshed), client: {} };
			const credential = makeCredential({ isGlobal: true });
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});
			credentialsRepository.findOne.mockResolvedValue(credential as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: {
					access_token: 'stale',
					refresh_token: 'refresh-token',
					expires_in: 3600,
					n8n_expires_at: String(timestamp - 1),
				},
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);
			const expiresAt = timestamp + 3_600_000;

			expect(result).toEqual({
				headers: { Authorization: 'Bearer new-token' },
				expiresAt,
				expiresInSeconds: 3600,
			});
			expect(service.encryptAndSaveData).toHaveBeenCalledWith(credential, {
				oauthTokenData: expect.objectContaining({
					access_token: 'new-token',
					n8n_expires_at: String(expiresAt),
				}),
			});
		});

		it('shares one refresh between concurrent callers', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			let finishRefresh: ((value: unknown) => void) | undefined;
			const refresh = vi.fn().mockImplementation(
				async () =>
					await new Promise((resolve) => {
						finishRefresh = resolve;
					}),
			);
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue({ refresh, client: {} }) } as never;
			});
			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: { access_token: 'stale', refresh_token: 'refresh-token' },
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const results = [
				service.refreshOAuth2CredentialById(credentialId, projectId),
				service.refreshOAuth2CredentialById(credentialId, projectId),
			];
			await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
			finishRefresh?.({ data: { access_token: 'new-token' }, accessToken: 'new-token' });

			await expect(Promise.all(results)).resolves.toEqual([
				{ headers: { Authorization: 'Bearer new-token' } },
				{ headers: { Authorization: 'Bearer new-token' } },
			]);
			expect(lockService.withLease).toHaveBeenCalledTimes(1);
		});

		it('uses token data refreshed by another lock holder', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials')
				.mockResolvedValueOnce({
					clientId: 'id',
					accessTokenUrl: 'https://example.com/token',
					oauthTokenData: { access_token: 'stale', refresh_token: 'old-refresh' },
				} as unknown as OAuth2CredentialData)
				.mockResolvedValueOnce({
					clientId: 'id',
					accessTokenUrl: 'https://example.com/token',
					oauthTokenData: { access_token: 'fresh', refresh_token: 'new-refresh' },
				} as unknown as OAuth2CredentialData);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toEqual({ headers: { Authorization: 'Bearer fresh' } });
			expect(ClientOAuth2).not.toHaveBeenCalled();
		});

		it('uses the stored token when the caller has an older token revision', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const expiresAt = timestamp + 3_600_000;
			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				accessTokenUrl: 'https://example.com/token',
				oauthTokenData: {
					access_token: 'fresh',
					refresh_token: 'new-refresh',
					expires_in: 3600,
					n8n_expires_at: String(expiresAt),
				},
			} as unknown as OAuth2CredentialData);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId, {
				accessToken: 'stale',
				expiresAt: timestamp - 1,
			});

			expect(result).toEqual({
				headers: { Authorization: 'Bearer fresh' },
				expiresAt,
				expiresInSeconds: 3600,
			});
			expect(ClientOAuth2).not.toHaveBeenCalled();
		});

		it('refreshes without a credential lease when lease acquisition times out', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockToken = {
				refresh: vi.fn().mockResolvedValue({
					data: { access_token: 'new-token', token_type: 'bearer' },
					accessToken: 'new-token',
				}),
				client: {},
			};
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});
			lockService.withLease.mockRejectedValue(
				new LockAcquisitionTimeoutError('Timed out waiting for the credential lock'),
			);
			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				oauthTokenData: { access_token: 'stale', refresh_token: 'refresh-token' },
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId, {
				accessToken: 'stale',
			});

			expect(result).toEqual({ headers: { Authorization: 'Bearer new-token' } });
			expect(mockToken.refresh).toHaveBeenCalledTimes(1);
			expect(service.encryptAndSaveData).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Refreshing the OAuth2 credential without cross-process coordination',
				expect.objectContaining({ credentialId }),
			);
		});

		describe('outbound network policy', () => {
			const captureRefreshClientOptions = async () => {
				const { ClientOAuth2 } = await import('@n8n/client-oauth2');
				let capturedOptions: Record<string, unknown> = {};
				const mockToken = {
					refresh: vi.fn().mockResolvedValue({
						data: { access_token: 'new-token', token_type: 'bearer' },
						accessToken: 'new-token',
					}),
					client: {},
				};
				vi.mocked(ClientOAuth2).mockImplementation(function (options) {
					capturedOptions = options as unknown as Record<string, unknown>;
					return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
				});

				credentialsRepository.findOne.mockResolvedValue(
					makeCredential({ isGlobal: true }) as never,
				);
				vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
					clientId: 'id',
					clientSecret: 'secret',
					accessTokenUrl: 'https://example.com/token',
					grantType: 'authorizationCode',
					authentication: 'header',
					oauthTokenData: {
						access_token: 'stale',
						refresh_token: 'refresh-tok',
						token_type: 'bearer',
					},
				} as unknown as OAuth2CredentialData);
				vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

				const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

				return { capturedOptions, result };
			};

			afterEach(() => {
				ssrfProtectionConfig.enabled = false;
			});

			it('should build the refresh client with the bridge when the guard is enabled', async () => {
				ssrfProtectionConfig.enabled = true;

				const { capturedOptions, result } = await captureRefreshClientOptions();

				expect(capturedOptions.ssrfBridge).toBe(ssrfProtectionService);
				expect(result).toEqual({ headers: { Authorization: 'Bearer new-token' } });
			});

			it('should build the refresh client without a bridge when the guard is disabled', async () => {
				ssrfProtectionConfig.enabled = false;

				const { capturedOptions, result } = await captureRefreshClientOptions();

				expect(capturedOptions.ssrfBridge).toBeUndefined();
				// The refresh must still succeed, so instances that leave the guard off are unaffected.
				expect(result).toEqual({ headers: { Authorization: 'Bearer new-token' } });
			});
		});

		it('builds the client with a certificate when certificate authentication is selected', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			let capturedOptions: unknown;
			const refreshed = {
				data: { access_token: 'new-token', token_type: 'bearer' },
				accessToken: 'new-token',
			};
			const mockToken = { refresh: vi.fn().mockResolvedValue(refreshed), client: {} };
			vi.mocked(ClientOAuth2).mockImplementation(function (options) {
				capturedOptions = options;
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});

			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientCredentialType: 'certificate',
				privateKey: 'private-key-pem',
				certificate: 'certificate-pem',
				clientSecret: 'stale-secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: {
					access_token: 'stale',
					refresh_token: 'refresh-tok',
					token_type: 'bearer',
				},
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toEqual({ headers: { Authorization: 'Bearer new-token' } });
			expect(capturedOptions).toEqual(
				expect.objectContaining({
					clientCredentialType: 'certificate',
					clientCertificate: { privateKey: 'private-key-pem', certificate: 'certificate-pem' },
				}),
			);
			// The stale secret must not be carried into the client options in certificate mode.
			expect(capturedOptions).not.toHaveProperty('clientSecret', 'stale-secret');
		});

		it('persists the refreshed token data after a successful refresh', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const refreshedData = { access_token: 'new-token', token_type: 'bearer' };
			const refreshed = { data: refreshedData, accessToken: 'new-token' };
			const mockToken = { refresh: vi.fn().mockResolvedValue(refreshed), client: {} };
			const credential = makeCredential({ isGlobal: true });
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});

			credentialsRepository.findOne.mockResolvedValue(credential as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: { access_token: 'stale', refresh_token: 'refresh-tok' },
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(service.encryptAndSaveData).toHaveBeenCalledWith(credential, {
				oauthTokenData: {
					refresh_token: 'refresh-tok',
					...refreshedData,
				},
			});
		});

		it('uses credentials.getToken() for clientCredentials grant type', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const refreshed = { data: { access_token: 'cc-token' }, accessToken: 'cc-token' };
			const getToken = vi.fn().mockResolvedValue(refreshed);
			const mockToken = { refresh: vi.fn(), client: { credentials: { getToken } } };
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});

			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'clientCredentials',
				authentication: 'header',
				oauthTokenData: { access_token: 'stale' },
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toEqual({ headers: { Authorization: 'Bearer cc-token' } });
			expect(getToken).toHaveBeenCalledTimes(1);
			expect(mockToken.refresh).not.toHaveBeenCalled();
		});

		it('passes resource to token refresh and preserves it when the provider does not echo it', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const resource = 'https://mcp.example.com/mcp';
			const refreshed = { data: { access_token: 'cc-token' }, accessToken: 'cc-token' };
			const getToken = vi.fn().mockResolvedValue(refreshed);
			const mockToken = { refresh: vi.fn(), client: { credentials: { getToken } } };
			const credential = makeCredential({ isGlobal: true });
			let capturedOptions: unknown;
			vi.mocked(ClientOAuth2).mockImplementation(function (options) {
				capturedOptions = options;
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});

			credentialsRepository.findOne.mockResolvedValue(credential as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'clientCredentials',
				authentication: 'header',
				oauthTokenData: { access_token: 'stale', resource },
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toEqual({ headers: { Authorization: 'Bearer cc-token' } });
			expect(capturedOptions).toEqual(expect.objectContaining({ resource }));
			expect(service.encryptAndSaveData).toHaveBeenCalledWith(credential, {
				oauthTokenData: {
					access_token: 'cc-token',
					resource,
				},
			});
		});

		it('returns null and logs a warning when the refresh call throws', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockToken = {
				refresh: vi.fn().mockRejectedValue(new Error('network timeout')),
				client: {},
			};
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});

			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: { access_token: 'stale', refresh_token: 'refresh-tok' },
			} as unknown as OAuth2CredentialData);

			const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

			expect(result).toBeNull();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to refresh OAuth2 token for credential',
				expect.objectContaining({ credentialId, error: 'network timeout' }),
			);
		});

		it('asks the user to reconnect when the refresh grant is invalid', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const mockToken = {
				refresh: vi
					.fn()
					.mockRejectedValue(new OAuth2AuthError('invalid grant', { error: 'invalid_grant' })),
				client: {},
			};
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});
			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: { access_token: 'stale', refresh_token: 'refresh-token' },
			} as unknown as OAuth2CredentialData);

			await expect(service.refreshOAuth2CredentialById(credentialId, projectId)).rejects.toThrow(
				'This credential needs to be reconnected.',
			);
		});

		describe('parallel refresh of the same credential', () => {
			const staleCredentials = {
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: { access_token: 'stale', refresh_token: 'refresh-token' },
			} as unknown as OAuth2CredentialData;
			const freshCredentials = {
				...staleCredentials,
				oauthTokenData: { access_token: 'fresh', refresh_token: 'new-refresh-token' },
			} as unknown as OAuth2CredentialData;
			const reconnectMessage = 'This credential needs to be reconnected.';

			const invalidGrant = () => new OAuth2AuthError('invalid grant', { error: 'invalid_grant' });
			const unavailable = () =>
				new OAuth2AuthError('temporarily unavailable', { error: 'temporarily_unavailable' });
			const leaseTimeout = () =>
				new LockAcquisitionTimeoutError('Timed out waiting for the credential lock');

			let getOAuthCredentials: MockInstance<OauthService['getOAuthCredentials']>;

			const failRefreshWith = async (error: Error) => {
				const { ClientOAuth2 } = await import('@n8n/client-oauth2');
				const refresh = vi.fn().mockRejectedValue(error);
				vi.mocked(ClientOAuth2).mockImplementation(function () {
					return { createToken: vi.fn().mockReturnValue({ refresh, client: {} }) } as never;
				});
				return refresh;
			};

			const loseLease = (duringLockWait?: () => void) =>
				lockService.withLease
					.mockRejectedValueOnce(leaseTimeout())
					.mockImplementationOnce(async (_namespace, _key, operation) => {
						duringLockWait?.();
						return await operation(new AbortController().signal);
					});

			beforeEach(() => {
				credentialsRepository.findOne.mockResolvedValue(
					makeCredential({ isGlobal: true }) as never,
				);
				getOAuthCredentials = vi
					.spyOn(service, 'getOAuthCredentials')
					.mockResolvedValue(staleCredentials);
				vi.spyOn(service, 'encryptAndSaveData').mockResolvedValue(undefined);
			});

			afterEach(() => {
				lockService.withLease.mockReset();
			});

			it('uses the stored token when another refresh rotated it before invalid_grant', async () => {
				await failRefreshWith(invalidGrant());
				loseLease(() => getOAuthCredentials.mockResolvedValue(freshCredentials));

				const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

				expect(result).toEqual({ headers: { Authorization: 'Bearer fresh' } });
				expect(service.encryptAndSaveData).not.toHaveBeenCalled();
				expect(lockService.withLease).toHaveBeenCalledTimes(2);
			});

			it('uses the stored token when a refresh without the lease fails and another refresh finished', async () => {
				await failRefreshWith(unavailable());
				loseLease(() => getOAuthCredentials.mockResolvedValue(freshCredentials));

				const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

				expect(result).toEqual({ headers: { Authorization: 'Bearer fresh' } });
				expect(service.encryptAndSaveData).not.toHaveBeenCalled();
				expect(lockService.withLease).toHaveBeenCalledTimes(2);
			});

			it('returns null when a refresh without the lease fails and the stored token did not change', async () => {
				const refresh = await failRefreshWith(unavailable());
				loseLease();

				const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

				expect(result).toBeNull();
				expect(refresh).toHaveBeenCalledTimes(1);
				expect(lockService.withLease).toHaveBeenCalledTimes(2);
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to refresh OAuth2 token for credential',
					expect.objectContaining({ credentialId, error: 'temporarily unavailable' }),
				);
			});

			it('asks the user to reconnect when the stored token did not change after the lock wait timed out', async () => {
				await failRefreshWith(invalidGrant());
				lockService.withLease
					.mockRejectedValueOnce(leaseTimeout())
					.mockRejectedValueOnce(leaseTimeout());

				await expect(service.refreshOAuth2CredentialById(credentialId, projectId)).rejects.toThrow(
					reconnectMessage,
				);

				expect(lockService.withLease).toHaveBeenCalledTimes(2);
				expect(getOAuthCredentials).toHaveBeenCalledTimes(3);
			});

			it('uses the stored token when it changed after invalid_grant while this refresh holds the lease', async () => {
				await failRefreshWith(invalidGrant());
				getOAuthCredentials
					.mockResolvedValueOnce(staleCredentials)
					.mockResolvedValueOnce(staleCredentials)
					.mockResolvedValueOnce(freshCredentials);

				const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

				expect(result).toEqual({ headers: { Authorization: 'Bearer fresh' } });
				expect(service.encryptAndSaveData).not.toHaveBeenCalled();
				expect(lockService.withLease).toHaveBeenCalledTimes(1);
			});

			it('returns null when the second stored read fails', async () => {
				await failRefreshWith(unavailable());
				loseLease(() => getOAuthCredentials.mockRejectedValue(new Error('decryption failed')));

				const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

				expect(result).toBeNull();
				expect(getOAuthCredentials).toHaveBeenCalledTimes(3);
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to refresh OAuth2 token for credential',
					expect.objectContaining({ credentialId, error: 'temporarily unavailable' }),
				);
			});

			it('asks the user to reconnect and returns no token when the credential is no longer accessible at the second read', async () => {
				await failRefreshWith(invalidGrant());
				loseLease(() => {
					credentialsRepository.findOne.mockResolvedValue(
						makeCredential({ shared: [{ projectId: 'other-project' }] as never }) as never,
					);
					getOAuthCredentials.mockResolvedValue(freshCredentials);
				});

				await expect(service.refreshOAuth2CredentialById(credentialId, projectId)).rejects.toThrow(
					reconnectMessage,
				);

				expect(credentialsRepository.findOne).toHaveBeenCalledTimes(3);
				expect(getOAuthCredentials).toHaveBeenCalledTimes(2);
			});

			it('asks the user to reconnect when the changed stored token data has no access token', async () => {
				await failRefreshWith(invalidGrant());
				getOAuthCredentials
					.mockResolvedValueOnce(staleCredentials)
					.mockResolvedValueOnce(staleCredentials)
					.mockResolvedValueOnce({
						...staleCredentials,
						oauthTokenData: { refresh_token: 'new-refresh-token' },
					} as unknown as OAuth2CredentialData);

				await expect(service.refreshOAuth2CredentialById(credentialId, projectId)).rejects.toThrow(
					reconnectMessage,
				);

				expect(getOAuthCredentials).toHaveBeenCalledTimes(3);
			});

			it('does not wait for the lock or read again when no other holder was seen', async () => {
				await failRefreshWith(unavailable());
				lockService.withLease.mockRejectedValueOnce(
					new LockAcquisitionTimeoutError('Timed out waiting for the credential lock', {
						sawContention: false,
					}),
				);

				const result = await service.refreshOAuth2CredentialById(credentialId, projectId);

				expect(result).toBeNull();
				expect(lockService.withLease).toHaveBeenCalledTimes(1);
				expect(getOAuthCredentials).toHaveBeenCalledTimes(2);
			});
		});

		it('rejects the refreshed token when persisting the new token data fails', async () => {
			const { ClientOAuth2 } = await import('@n8n/client-oauth2');
			const refreshed = { data: { access_token: 'new-token' }, accessToken: 'new-token' };
			const mockToken = { refresh: vi.fn().mockResolvedValue(refreshed), client: {} };
			vi.mocked(ClientOAuth2).mockImplementation(function () {
				return { createToken: vi.fn().mockReturnValue(mockToken) } as never;
			});

			credentialsRepository.findOne.mockResolvedValue(makeCredential({ isGlobal: true }) as never);
			vi.spyOn(service, 'getOAuthCredentials').mockResolvedValue({
				clientId: 'id',
				clientSecret: 'secret',
				accessTokenUrl: 'https://example.com/token',
				grantType: 'authorizationCode',
				authentication: 'header',
				oauthTokenData: { access_token: 'stale', refresh_token: 'refresh-tok' },
			} as unknown as OAuth2CredentialData);
			vi.spyOn(service, 'encryptAndSaveData').mockRejectedValue(new Error('db write error'));

			await expect(service.refreshOAuth2CredentialById(credentialId, projectId)).rejects.toThrow(
				'Could not save the refreshed OAuth2 token.',
			);
			expect(logger.warn).toHaveBeenCalledWith(
				'Refreshed OAuth2 token but failed to persist new token data',
				expect.objectContaining({ credentialId }),
			);
		});
	});
});
