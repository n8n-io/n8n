import type { HttpRequestClient } from '@n8n/backend-network';
import { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import FormData from 'form-data';
import type {
	IAllExecuteFunctions,
	ICredentialDataDecryptedObject,
	IHttpRequestOptions,
	INode,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import nock from 'nock';
import { text } from 'node:stream/consumers';
import { Readable } from 'stream';
import { mock, mockDeep } from 'vitest-mock-extended';

import { httpRequestWithAuthentication, requestWithAuthentication } from '../authentication';
import { proxyRequestToAxios } from '../legacy-request-adapter';

vi.mock('../legacy-request-adapter', () => ({
	proxyRequestToAxios: vi.fn(),
}));

/** Shaped like cli's `PolicyViolationError`, which core cannot import. */
const policyRefusal = () =>
	Object.assign(new Error('Credential type "slackApi" is blocked by an instance policy'), {
		isPolicyRefusal: true,
	});

describe('httpRequestWithAuthentication', () => {
	const baseUrl = 'https://api.example.com';
	const tokenUrl = 'https://auth.example.com';
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockWorkflow = mock<Workflow>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	// mockDeep auto-creates truthy proxies for optional keys; opt out of the JWE
	// proxy, the outbound network guard, and the eval LLM mock
	(mockAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
	mockAdditionalData.ssrfBridge = undefined;
	mockAdditionalData.evalLlmMockHandler = undefined;

	const request = vi.fn();
	const requests = vi.fn();
	const outboundHttp = mock<OutboundHttp>({ requests });

	beforeEach(() => {
		nock.cleanAll();
		vi.resetAllMocks();
		requests.mockReturnValue(mock<HttpRequestClient>({ request }));
		Container.set(OutboundHttp, outboundHttp);
		mockNode.name = 'test-node';
		mockNode.credentials = { testOAuth2: { id: 'cred-id', name: 'cred-name' } };
	});

	test('does not resend an OAuth2 request whose surfaced 401 reaches the generic 401 fallback', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue(['oAuth2Api']);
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
		nock(tokenUrl).post('/token').reply(200, { access_token: 'new-token', token_type: 'bearer' });

		const error401 = Object.assign(new Error('401 - scope does not match'), {
			response: { status: 401 },
		});
		mockThis.helpers.httpRequest.mockRejectedValueOnce(error401);

		const formData = new FormData();
		formData.append('file', Buffer.from('content'), { filename: 'file.txt' });

		await expect(
			httpRequestWithAuthentication.call(
				mockThis,
				'testOAuth2',
				{ method: 'POST', url: `${baseUrl}/upload`, body: formData },
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).rejects.toSatisfy(
			(thrown: unknown) => thrown instanceof NodeApiError && thrown.cause === error401,
		);

		// Exactly one attempt: requestOAuth2 already handled the 401, so the
		// wrapper must not replay the consumed body via its own resend
		expect(mockThis.helpers.httpRequest).toHaveBeenCalledTimes(1);
		expect(request).not.toHaveBeenCalled();
	});

	test('signs a request with the base oAuth2Api credential type, which has no parent types', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({
			oauthTokenData: { access_token: 'access-token', token_type: 'Bearer' },
		});
		mockThis.helpers.httpRequest.mockResolvedValueOnce({ ok: true });

		await expect(
			httpRequestWithAuthentication.call(
				mockThis,
				'oAuth2Api',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).resolves.toEqual({ ok: true });

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer access-token' }),
			}),
		);
		expect(request).not.toHaveBeenCalled();
	});

	test('signs a request with the base oAuth1Api credential type, which has no parent types', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({
			consumerKey: 'consumer-key',
			consumerSecret: 'consumer-secret',
			signatureMethod: 'HMAC-SHA1',
			oauthTokenData: { oauth_token: 'token', oauth_token_secret: 'token-secret' },
		});
		mockThis.helpers.httpRequest.mockResolvedValueOnce({ ok: true });

		await expect(
			httpRequestWithAuthentication.call(
				mockThis,
				'oAuth1Api',
				{ method: 'GET', url: `${baseUrl}/data` },
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).resolves.toEqual({ ok: true });

		expect(mockThis.helpers.httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: expect.stringMatching(/^OAuth .*oauth_consumer_key="consumer-key"/),
				}),
			}),
		);
		expect(request).not.toHaveBeenCalled();
	});

	test('still refreshes and resends on 401 for preAuthentication credentials', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({ sessionToken: 'stale' });
		const requestOptions: IHttpRequestOptions = { method: 'GET', url: `${baseUrl}/items` };
		mockAdditionalData.credentialsHelper.preAuthentication
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ sessionToken: 'fresh' });
		mockAdditionalData.credentialsHelper.authenticate.mockResolvedValue(requestOptions);

		const error401 = Object.assign(new Error('401 - session expired'), {
			response: { status: 401 },
		});
		request.mockRejectedValueOnce(error401).mockResolvedValueOnce({ ok: true });

		const result = await httpRequestWithAuthentication.call(
			mockThis,
			'testSessionAuth',
			requestOptions,
			mockWorkflow,
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({ ok: true });
		expect(request).toHaveBeenCalledTimes(2);
		expect(mockAdditionalData.credentialsHelper.preAuthentication).toHaveBeenLastCalledWith(
			{ helpers: mockThis.helpers },
			expect.objectContaining({ sessionToken: 'fresh' }),
			'testSessionAuth',
			mockNode,
			true,
		);
	});

	// An explicit preAuthenticationRetryStatusCode replaces the default, so a caller can leave 401 out.
	test('does NOT refresh on 401 when preAuthenticationRetryStatusCode excludes it', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({ sessionToken: 'stale' });
		const requestOptions: IHttpRequestOptions = { method: 'GET', url: `${baseUrl}/items` };
		mockAdditionalData.credentialsHelper.authenticate.mockResolvedValue(requestOptions);

		const error401 = Object.assign(new Error('401 - session expired'), {
			response: { status: 401 },
		});
		request.mockRejectedValueOnce(error401);

		await expect(
			httpRequestWithAuthentication.call(
				mockThis,
				'testSessionAuth',
				requestOptions,
				mockWorkflow,
				mockNode,
				mockAdditionalData,
				{ preAuthenticationRetryStatusCode: [403, 404] },
			),
		).rejects.toSatisfy(
			(thrown: unknown) => thrown instanceof NodeApiError && thrown.cause === error401,
		);

		expect(request).toHaveBeenCalledTimes(1);
		expect(mockAdditionalData.credentialsHelper.preAuthentication).toHaveBeenCalledTimes(1);
	});

	// By default this path's generic preAuthentication retry only fires on exactly
	// 401 (unlike the legacy requestWithAuthentication, which retries on any error —
	// see the "requestWithAuthentication (legacy)" suite below) — a 404/403 here
	// surfaces immediately with no refresh attempt.
	test('does NOT refresh or resend on a 404 for preAuthentication credentials by default', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({ sessionToken: 'stale' });
		const requestOptions: IHttpRequestOptions = { method: 'GET', url: `${baseUrl}/items` };
		mockAdditionalData.credentialsHelper.authenticate.mockResolvedValue(requestOptions);

		const error404 = Object.assign(new Error('404 - not found'), {
			response: { status: 404 },
		});
		request.mockRejectedValueOnce(error404);

		await expect(
			httpRequestWithAuthentication.call(
				mockThis,
				'testSessionAuth',
				requestOptions,
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).rejects.toSatisfy(
			(thrown: unknown) => thrown instanceof NodeApiError && thrown.cause === error404,
		);

		expect(request).toHaveBeenCalledTimes(1);
		// Only the initial pre-request call (credentialsExpired: false); no refresh attempt
		expect(mockAdditionalData.credentialsHelper.preAuthentication).toHaveBeenCalledTimes(1);
		expect(mockAdditionalData.credentialsHelper.preAuthentication).not.toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.anything(),
			expect.anything(),
			true,
		);
	});

	// A gateway that signals expiry with something other than 401 (e.g. the Atlassian
	// gateway's 403/404 quirk, ENT-408) can opt a preAuthentication credential in via this
	// override, without needing an explicit retry wrapper of its own.
	test('refreshes and resends on a 404 when preAuthenticationRetryStatusCode includes it', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({ sessionToken: 'stale' });
		const requestOptions: IHttpRequestOptions = { method: 'GET', url: `${baseUrl}/items` };
		mockAdditionalData.credentialsHelper.preAuthentication
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ sessionToken: 'fresh' });
		mockAdditionalData.credentialsHelper.authenticate.mockResolvedValue(requestOptions);

		const error404 = Object.assign(new Error('404 - not found'), {
			response: { status: 404 },
		});
		request.mockRejectedValueOnce(error404).mockResolvedValueOnce({ ok: true });

		const result = await httpRequestWithAuthentication.call(
			mockThis,
			'testSessionAuth',
			requestOptions,
			mockWorkflow,
			mockNode,
			mockAdditionalData,
			{ preAuthenticationRetryStatusCode: [401, 403, 404] },
		);

		expect(result).toEqual({ ok: true });
		expect(request).toHaveBeenCalledTimes(2);
	});

	// `skipPreAuthenticationRetryWhileTokenIsFresh`: a 403/404 also means "does not exist", so
	// gate those on the expiry the credential stored, or a batch of missing resources costs one
	// token exchange plus one credential write each.
	describe('skipPreAuthenticationRetryWhileTokenIsFresh', () => {
		const options = {
			preAuthenticationRetryStatusCode: [401, 403, 404],
			skipPreAuthenticationRetryWhileTokenIsFresh: true,
		};

		const runWith = async (
			credentials: ICredentialDataDecryptedObject,
			status: number,
			requestOptions: IHttpRequestOptions = { method: 'GET', url: `${baseUrl}/items` },
		) => {
			mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
			mockThis.getCredentials.mockResolvedValue(credentials);
			mockAdditionalData.credentialsHelper.preAuthentication
				.mockResolvedValueOnce(undefined)
				.mockResolvedValueOnce({ accessToken: 'fresh' });
			mockAdditionalData.credentialsHelper.authenticate.mockResolvedValue(requestOptions);
			request
				.mockRejectedValueOnce(
					Object.assign(new Error(`${status} - failed`), { response: { status } }),
				)
				.mockResolvedValueOnce({ ok: true });

			return await httpRequestWithAuthentication.call(
				mockThis,
				'testServiceAccount',
				requestOptions,
				mockWorkflow,
				mockNode,
				mockAdditionalData,
				options,
			);
		};

		test('does not retry a 404 while the stored token is still live', async () => {
			await expect(
				runWith({ accessToken: 'live', n8n_expires_at: String(Date.now() + 3_600_000) }, 404),
			).rejects.toThrow(NodeApiError);

			expect(request).toHaveBeenCalledTimes(1);
			// only the unforced call that runs before the request
			expect(mockAdditionalData.credentialsHelper.preAuthentication).toHaveBeenCalledTimes(1);
		});

		test('retries a 404 once the stored token is at its expiry', async () => {
			const result = await runWith(
				{ accessToken: 'stale', n8n_expires_at: String(Date.now() - 1_000) },
				404,
			);

			expect(result).toEqual({ ok: true });
			expect(request).toHaveBeenCalledTimes(2);
		});

		test.each([
			['unknown', {}],
			['unparsable', { n8n_expires_at: 'tomorrow' }],
		])('retries a 404 when the stored expiry is %s', async (_label, stored) => {
			const result = await runWith({ accessToken: 'stale', ...stored }, 404);

			expect(result).toEqual({ ok: true });
			expect(request).toHaveBeenCalledTimes(2);
		});

		test('still retries a 401 while the stored token reads as live, since the server rejected it', async () => {
			const result = await runWith(
				{ accessToken: 'revoked', n8n_expires_at: String(Date.now() + 3_600_000) },
				401,
			);

			expect(result).toEqual({ ok: true });
			expect(request).toHaveBeenCalledTimes(2);
		});
	});

	test('refreshes but does NOT resend a drained form-data body on 401; the original error surfaces', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({ sessionToken: 'stale' });
		mockAdditionalData.credentialsHelper.preAuthentication
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ sessionToken: 'fresh' });
		mockAdditionalData.credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, requestOptions) => requestOptions as IHttpRequestOptions,
		);

		const error401 = Object.assign(new Error('401 - session expired'), {
			response: { status: 401 },
		});
		request.mockRejectedValueOnce(error401);

		const formData = new FormData();
		formData.append('file', Buffer.from('content'), { filename: 'file.txt' });

		await expect(
			httpRequestWithAuthentication.call(
				mockThis,
				'testSessionAuth',
				{ method: 'POST', url: `${baseUrl}/upload`, body: formData },
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).rejects.toSatisfy(
			(thrown: unknown) => thrown instanceof NodeApiError && thrown.cause === error401,
		);

		expect(request).toHaveBeenCalledTimes(1);
		expect(mockAdditionalData.credentialsHelper.preAuthentication).toHaveBeenLastCalledWith(
			{ helpers: mockThis.helpers },
			expect.anything(),
			'testSessionAuth',
			mockNode,
			true,
		);
	});

	test('still retries a form-data body when the 401 happened before any send', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({ sessionToken: 'stale' });
		const error401 = Object.assign(new Error('401 - mint rejected'), {
			response: { status: 401 },
		});
		mockAdditionalData.credentialsHelper.preAuthentication
			.mockRejectedValueOnce(error401)
			.mockResolvedValueOnce({ sessionToken: 'fresh' });
		mockAdditionalData.credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, requestOptions) => requestOptions as IHttpRequestOptions,
		);
		request.mockResolvedValueOnce({ ok: true });

		const formData = new FormData();
		formData.append('file', Buffer.from('content'), { filename: 'file.txt' });

		const result = await httpRequestWithAuthentication.call(
			mockThis,
			'testSessionAuth',
			{ method: 'POST', url: `${baseUrl}/upload`, body: formData },
			mockWorkflow,
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({ ok: true });
		expect(request).toHaveBeenCalledTimes(1);
	});

	test('rethrows a policy refusal from the credential read unchanged, with no request sent', async () => {
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		const refusal = policyRefusal();
		mockThis.getCredentials.mockRejectedValue(refusal);

		await expect(
			httpRequestWithAuthentication.call(
				mockThis,
				'slackApi',
				{ method: 'GET', url: `${baseUrl}/items` },
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).rejects.toBe(refusal);

		expect(request).not.toHaveBeenCalled();
	});
});

describe('requestWithAuthentication (legacy) — preAuthentication retry', () => {
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockWorkflow = mock<Workflow>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	mockAdditionalData.evalLlmMockHandler = undefined;

	const proxyRequestToAxiosMock = vi.mocked(proxyRequestToAxios);

	beforeEach(() => {
		vi.clearAllMocks();
		mockNode.name = 'test-node';
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({ accessToken: 'stale' });
		mockAdditionalData.credentialsHelper.preAuthentication.mockResolvedValue({
			accessToken: 'fresh',
		});
		mockAdditionalData.credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, requestOptions) => requestOptions as IHttpRequestOptions,
		);
	});

	test('refreshes and resends a replayable request after a failure', async () => {
		const requestError = Object.assign(new Error('401 - token expired'), {
			response: { status: 401 },
		});
		proxyRequestToAxiosMock.mockRejectedValueOnce(requestError).mockResolvedValueOnce({ ok: true });

		const result = await requestWithAuthentication.call(
			mockThis,
			'testPreAuth',
			{ method: 'POST', uri: 'https://api.example.com/items', body: { name: 'x' } },
			mockWorkflow,
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({ ok: true });
		expect(proxyRequestToAxiosMock).toHaveBeenCalledTimes(2);
	});

	test('refreshes but does NOT resend a drained stream body; the original error surfaces', async () => {
		const requestError = Object.assign(new Error('401 - token expired'), {
			response: { status: 401 },
		});
		proxyRequestToAxiosMock.mockRejectedValueOnce(requestError);

		await expect(
			requestWithAuthentication.call(
				mockThis,
				'testPreAuth',
				{
					method: 'POST',
					uri: 'https://api.example.com/attachments',
					formData: { file: { value: Readable.from(['content']), options: { filename: 'a.txt' } } },
				},
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).rejects.toSatisfy(
			(thrown: unknown) => thrown instanceof NodeApiError && thrown.cause === requestError,
		);

		expect(proxyRequestToAxiosMock).toHaveBeenCalledTimes(1);
		expect(mockAdditionalData.credentialsHelper.preAuthentication).toHaveBeenLastCalledWith(
			{ helpers: mockThis.helpers },
			expect.anything(),
			'testPreAuth',
			mockNode,
			true,
		);
	});

	test('still retries a stream body when the failure happened before any send', async () => {
		mockAdditionalData.credentialsHelper.preAuthentication
			.mockRejectedValueOnce(new Error('token endpoint hiccup'))
			.mockResolvedValueOnce({ accessToken: 'fresh' });
		proxyRequestToAxiosMock.mockResolvedValueOnce({ ok: true });

		const result = await requestWithAuthentication.call(
			mockThis,
			'testPreAuth',
			{
				method: 'POST',
				uri: 'https://api.example.com/attachments',
				formData: { file: { value: Readable.from(['content']), options: { filename: 'a.txt' } } },
			},
			mockWorkflow,
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({ ok: true });
		expect(proxyRequestToAxiosMock).toHaveBeenCalledTimes(1);
	});

	// Unlike the OAuth2 path (which only refreshes on `tokenExpiredStatusCode`, default
	// 401), this legacy preAuthentication path has no status-code gate at all: any
	// thrown error triggers a refresh-and-resend, regardless of what status caused it.
	// This test settles whether a non-OAuth2 credential (e.g. one whose gateway answers
	// 404/403 instead of 401 on an expired token) already retries correctly today.
	test.each([404, 403, 500])(
		'refreshes and resends on a %i, with no status-code gate on this path',
		async (status) => {
			const requestError = Object.assign(new Error(`${status} - some gateway error`), {
				response: { status },
			});
			proxyRequestToAxiosMock
				.mockRejectedValueOnce(requestError)
				.mockResolvedValueOnce({ ok: true });

			const result = await requestWithAuthentication.call(
				mockThis,
				'testPreAuth',
				{ method: 'POST', uri: 'https://api.example.com/items', body: { name: 'x' } },
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			);

			expect(result).toEqual({ ok: true });
			expect(proxyRequestToAxiosMock).toHaveBeenCalledTimes(2);
			expect(mockAdditionalData.credentialsHelper.preAuthentication).toHaveBeenLastCalledWith(
				{ helpers: mockThis.helpers },
				expect.anything(),
				'testPreAuth',
				mockNode,
				true,
			);
		},
	);

	test('rethrows a policy refusal from the credential read unchanged, with no request sent', async () => {
		const refusal = policyRefusal();
		mockThis.getCredentials.mockRejectedValue(refusal);

		await expect(
			requestWithAuthentication.call(
				mockThis,
				'slackApi',
				{ method: 'GET', uri: 'https://api.example.com/items' },
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).rejects.toBe(refusal);

		expect(proxyRequestToAxiosMock).not.toHaveBeenCalled();
	});

	describe('resolved response streams', () => {
		beforeEach(() => proxyRequestToAxiosMock.mockReset());

		test.each([true, false])(
			'releases the original stream before resending with full response set to %s',
			async (fullResponse) => {
				const originalBody = Readable.from(['Original response']);
				const retryBody = Readable.from(['Retry response']);
				const retryResponse = { statusCode: 200, body: retryBody };
				mockAdditionalData.credentialsHelper.preAuthentication.mockResolvedValueOnce(undefined);
				proxyRequestToAxiosMock
					.mockResolvedValueOnce({ statusCode: 401, body: originalBody })
					.mockImplementationOnce(async () => {
						expect(originalBody.destroyed).toBe(true);
						return fullResponse ? retryResponse : retryBody;
					});

				const result = await requestWithAuthentication.call(
					mockThis,
					'testPreAuth',
					{
						method: 'GET',
						uri: 'https://api.example.com/items',
						simple: false,
						resolveWithFullResponse: fullResponse,
					},
					mockWorkflow,
					mockNode,
					mockAdditionalData,
				);

				expect(result).toBe(fullResponse ? retryResponse : retryBody);
				expect(proxyRequestToAxiosMock).toHaveBeenCalledTimes(2);
				expect(retryBody.destroyed).toBe(false);
				expect(await text(retryBody)).toBe('Retry response');
			},
		);

		test.each([
			{ reason: 'no token was refreshed', status: 401, refresh: false, singleUseBody: false },
			{ reason: 'the request body is consumed', status: 401, refresh: true, singleUseBody: true },
			{ reason: 'the response succeeded', status: 200, refresh: true, singleUseBody: false },
			{ reason: 'the status does not refresh', status: 403, refresh: true, singleUseBody: false },
		])('keeps the original stream readable when $reason', async (testCase) => {
			const originalBody = Readable.from(['Original response']);
			const response = { statusCode: testCase.status, body: originalBody };
			mockAdditionalData.credentialsHelper.preAuthentication.mockResolvedValue(
				testCase.refresh ? { accessToken: 'fresh' } : undefined,
			);
			proxyRequestToAxiosMock.mockResolvedValueOnce(response);

			const result = await requestWithAuthentication.call(
				mockThis,
				'testPreAuth',
				{
					method: testCase.singleUseBody ? 'POST' : 'GET',
					uri: 'https://api.example.com/items',
					body: testCase.singleUseBody ? Readable.from(['Request body']) : undefined,
					simple: false,
					resolveWithFullResponse: true,
				},
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			);

			expect(result).toBe(response);
			expect(proxyRequestToAxiosMock).toHaveBeenCalledTimes(1);
			expect(originalBody.destroyed).toBe(false);
			expect(await text(originalBody)).toBe('Original response');
		});
	});
});

const TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

/** Injects a different trace span for each call, so a retry is distinguishable. */
const otelWithSpans = () => {
	let calls = 0;
	return {
		injectTraceHeaders: vi.fn(
			(_executionId: string, _nodeName: string | undefined, headers: Record<string, string>) => {
				calls += 1;
				Object.assign(headers, {
					traceparent: TRACEPARENT.replace(/-01$/, `-0${calls}`),
				});
			},
		),
		extractInboundBaggage: vi.fn(),
	};
};

describe('httpRequestWithAuthentication trace headers', () => {
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockWorkflow = mock<Workflow>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	(mockAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
	mockAdditionalData.ssrfBridge = undefined;
	mockAdditionalData.evalLlmMockHandler = undefined;

	const request = vi.fn();
	const requests = vi.fn();
	const outboundHttp = mock<OutboundHttp>({ requests });
	const options: IHttpRequestOptions = { method: 'GET', url: 'https://api.example.com/items' };

	const send = async () =>
		await httpRequestWithAuthentication.call(
			mockThis,
			'testSessionAuth',
			{ ...options },
			mockWorkflow,
			mockNode,
			mockAdditionalData,
		);

	beforeEach(() => {
		vi.resetAllMocks();
		requests.mockReturnValue(mock<HttpRequestClient>({ request }));
		Container.set(OutboundHttp, outboundHttp);
		mockNode.name = 'test-node';
		mockAdditionalData.executionId = 'exec-1';
		(mockAdditionalData as IWorkflowExecuteAdditionalData).otel = otelWithSpans();
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockThis.getCredentials.mockResolvedValue({ sessionToken: 'stale' });
		// A new object with only the credential header, so trace headers must be added after it
		mockAdditionalData.credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, requestOptions) => ({
				...(requestOptions as IHttpRequestOptions),
				headers: { Authorization: 'Bearer x' },
			}),
		);
	});

	test('sends the trace headers together with the credential header', async () => {
		request.mockResolvedValueOnce({ ok: true });

		await send();

		expect(request).toHaveBeenCalledTimes(1);
		expect(request.mock.calls[0][0].headers).toEqual({
			Authorization: 'Bearer x',
			traceparent: expect.stringMatching(/^00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-/),
		});
		expect(mockAdditionalData.otel?.injectTraceHeaders).toHaveBeenCalledWith(
			'exec-1',
			'test-node',
			expect.any(Object),
		);
	});

	test('sends the trace headers again on the retry after a 401', async () => {
		mockAdditionalData.credentialsHelper.preAuthentication
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ sessionToken: 'fresh' });
		const error401 = Object.assign(new Error('401 - session expired'), {
			response: { status: 401 },
		});
		request.mockRejectedValueOnce(error401).mockResolvedValueOnce({ ok: true });

		await send();

		expect(request).toHaveBeenCalledTimes(2);
		expect(request.mock.calls[1][0].headers).toEqual({
			Authorization: 'Bearer x',
			traceparent: expect.stringMatching(/-02$/),
		});
	});
});

describe('request body stream cleanup on auth failure', () => {
	const mockThis = mockDeep<IAllExecuteFunctions>();
	const mockWorkflow = mock<Workflow>();
	const mockNode = mockDeep<INode>();
	const mockAdditionalData = mockDeep<IWorkflowExecuteAdditionalData>();
	(mockAdditionalData as unknown as Record<string, unknown>)['oauth-jwe'] = undefined;
	mockAdditionalData.ssrfBridge = undefined;
	mockAdditionalData.evalLlmMockHandler = undefined;

	const request = vi.fn();
	const requests = vi.fn();
	const outboundHttp = mock<OutboundHttp>({ requests });
	const proxyRequestToAxiosMock = vi.mocked(proxyRequestToAxios);

	beforeEach(() => {
		vi.resetAllMocks();
		requests.mockReturnValue(mock<HttpRequestClient>({ request }));
		Container.set(OutboundHttp, outboundHttp);
		mockNode.name = 'test-node';
		mockAdditionalData.credentialsHelper.getParentTypes.mockReturnValue([]);
		mockAdditionalData.credentialsHelper.preAuthentication.mockResolvedValue(undefined);
		mockAdditionalData.credentialsHelper.authenticate.mockImplementation(
			async (_credentials, _type, requestOptions) => requestOptions as IHttpRequestOptions,
		);
	});

	test('httpRequestWithAuthentication destroys a stream body when getCredentials fails', async () => {
		mockThis.getCredentials.mockRejectedValueOnce(new Error('Credential decryption failed'));
		const body = Readable.from(['hello']);

		await expect(
			httpRequestWithAuthentication.call(
				mockThis,
				'testApi',
				{ method: 'POST', url: 'https://api.example.com/upload', body },
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).rejects.toThrow(NodeApiError);

		expect(body.destroyed).toBe(true);
		expect(request).not.toHaveBeenCalled();
	});

	test('httpRequestWithAuthentication reads the full stream on success (control)', async () => {
		mockThis.getCredentials.mockResolvedValueOnce({ apiKey: 'secret' });
		let received = '';
		request.mockImplementationOnce(async (opts: IHttpRequestOptions) => {
			received = await text(opts.body as Readable);
			return { ok: true };
		});
		const body = Readable.from(['hello ', 'world']);

		const result = await httpRequestWithAuthentication.call(
			mockThis,
			'testApi',
			{ method: 'POST', url: 'https://api.example.com/upload', body },
			mockWorkflow,
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({ ok: true });
		expect(received).toBe('hello world');
	});

	test('requestWithAuthentication destroys formData streams when authenticate fails', async () => {
		mockThis.getCredentials.mockResolvedValueOnce({ apiKey: 'secret' });
		mockAdditionalData.credentialsHelper.authenticate.mockRejectedValueOnce(
			new Error('Auth signing failed'),
		);
		const fileStream = Readable.from(['file-bytes']);

		await expect(
			requestWithAuthentication.call(
				mockThis,
				'testApi',
				{
					method: 'POST',
					uri: 'https://api.example.com/upload',
					formData: { file: { value: fileStream, options: { filename: 'a.txt' } } },
				},
				mockWorkflow,
				mockNode,
				mockAdditionalData,
			),
		).rejects.toThrow(NodeApiError);

		expect(fileStream.destroyed).toBe(true);
		expect(proxyRequestToAxiosMock).not.toHaveBeenCalled();
	});

	test('requestWithAuthentication reads the full formData stream on success (control)', async () => {
		mockThis.getCredentials.mockResolvedValueOnce({ apiKey: 'secret' });
		let received = '';
		proxyRequestToAxiosMock.mockImplementationOnce(async (_wf, _ad, _node, opts) => {
			const formData = (opts as { formData: { file: { value: Readable } } }).formData;
			received = await text(formData.file.value);
			return { uploaded: true };
		});
		const fileStream = Readable.from(['legacy ', 'upload']);

		const result = await requestWithAuthentication.call(
			mockThis,
			'testApi',
			{
				method: 'POST',
				uri: 'https://api.example.com/upload',
				formData: { file: { value: fileStream, options: { filename: 'a.txt' } } },
			},
			mockWorkflow,
			mockNode,
			mockAdditionalData,
		);

		expect(result).toEqual({ uploaded: true });
		expect(received).toBe('legacy upload');
	});
});
