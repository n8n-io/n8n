import type {
	IAllExecuteFunctions,
	ICredentialDataDecryptedObject,
	ICredentialsHelper,
	INode,
	IWorkflowExecuteAdditionalData,
	Logger,
	RequestHelperFunctions,
} from 'n8n-workflow';
import { Readable } from 'node:stream';
import { mock } from 'vitest-mock-extended';

import {
	addGatewayCreditsBackup,
	buildGatewayRoute,
	GatewayCreditsBackupRefusedError,
	type GatewayCreditsBackupContext,
} from '../gateway-credits-backup';

const OWN_URL = 'https://api.openai.com/v1';
const GATEWAY_URL = 'https://gateway.n8n.io/v1/gateway/exec/1/ctx/openai';
const OWN_KEY = 'sk-own-key-123456';
const GATEWAY_KEY = 'gateway-jwt-token';

const own: ICredentialDataDecryptedObject = { apiKey: OWN_KEY, url: OWN_URL, organizationId: 'o' };
const gateway: ICredentialDataDecryptedObject = { apiKey: GATEWAY_KEY, url: GATEWAY_URL };

const statusError = (status: number) =>
	Object.assign(new Error(`Request failed with status ${status}`), { httpCode: String(status) });

const QUOTA_BODY = { error: { code: 'insufficient_quota', type: 'insufficient_quota' } };
const RATE_LIMIT_BODY = { error: { code: 'rate_limit_exceeded', type: 'requests' } };
const ANTHROPIC_NO_CREDITS_BODY = {
	type: 'error',
	error: {
		type: 'invalid_request_error',
		message:
			'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
	},
};
/** As the Gemini API sends it for an invalid key. */
const GOOGLE_INVALID_KEY_BODY = {
	error: {
		code: 400,
		message: 'API key not valid. Please pass a valid API key.',
		status: 'INVALID_ARGUMENT',
		details: [
			{
				'@type': 'type.googleapis.com/google.rpc.ErrorInfo',
				reason: 'API_KEY_INVALID',
				domain: 'googleapis.com',
			},
		],
	},
};
const GOOGLE_BAD_REQUEST_BODY = {
	error: {
		code: 400,
		message: 'Invalid JSON payload received.',
		status: 'INVALID_ARGUMENT',
		details: [{ '@type': 'type.googleapis.com/google.rpc.BadRequest', fieldViolations: [] }],
	},
};
/** As the OpenAI API sends it with status 403 when the project of the key cannot use the model. */
const MODEL_ACCESS_BODY = {
	error: {
		message: 'Project `proj_1` does not have access to model `gpt-x`',
		type: 'invalid_request_error',
		param: null,
		code: 'model_not_found',
	},
};
const BAD_REQUEST_BODY = {
	type: 'error',
	error: { type: 'invalid_request_error', message: 'max_tokens: Field required' },
};

/** An error as the request helpers throw it: the response body is in the cause. */
const errorWithBody = (status: number, data: unknown) =>
	Object.assign(statusError(status), { cause: { response: { status, data } } });
const error429 = (data: unknown) => errorWithBody(429, data);

function setup({
	slot = { id: 'own-1', name: 'My OpenAI', __aiGatewayFallback: true },
	parentTypes = [] as string[],
	gatewayCredentials = async () => gateway,
	ownCredentials = own,
}: {
	slot?: Record<string, unknown>;
	parentTypes?: string[];
	gatewayCredentials?: () => Promise<ICredentialDataDecryptedObject>;
	ownCredentials?: ICredentialDataDecryptedObject;
} = {}) {
	// A plain object: a deep mock would answer every slot field.
	const node = { name: 'OpenAI', credentials: { openAiApi: slot } } as unknown as INode;
	const credentialsHelper = mock<ICredentialsHelper>();
	credentialsHelper.getParentTypes.mockReturnValue(parentTypes);
	const additionalData = mock<IWorkflowExecuteAdditionalData>({ credentialsHelper });
	const context: GatewayCreditsBackupContext = {
		node,
		additionalData,
		logger: mock<Logger>(),
		getOwnCredentials: vi.fn(async () => ownCredentials),
		getGatewayCredentials: vi.fn(gatewayCredentials),
		markUsed: vi.fn(),
		markFailed: vi.fn(),
	};
	const httpRequestWithAuthentication = vi.fn();
	const requestWithAuthentication = vi.fn();
	const base = mock<RequestHelperFunctions>({
		httpRequestWithAuthentication,
		requestWithAuthentication,
	});
	const helpers = addGatewayCreditsBackup(base, context);
	const thisArg = mock<IAllExecuteFunctions>();
	const request = async (options: Parameters<typeof helpers.httpRequestWithAuthentication>[1]) =>
		await helpers.httpRequestWithAuthentication.call(thisArg, 'openAiApi', options);
	return { context, helpers, httpRequestWithAuthentication, requestWithAuthentication, request };
}

describe('buildGatewayRoute', () => {
	it('maps the own URL and the own key to the Gateway URL and token', () => {
		expect(buildGatewayRoute(own, gateway)).toEqual({
			credentials: gateway,
			urls: [[OWN_URL, GATEWAY_URL]],
			secrets: [[OWN_KEY, GATEWAY_KEY]],
		});
	});

	it('does not treat a short value as a secret', () => {
		expect(buildGatewayRoute({ apiKey: 'abc' }, { apiKey: GATEWAY_KEY }).secrets).toEqual([]);
	});

	it('also maps the own key without the spaces around it', () => {
		expect(buildGatewayRoute({ apiKey: ` ${OWN_KEY} ` }, { apiKey: GATEWAY_KEY }).secrets).toEqual([
			[` ${OWN_KEY} `, GATEWAY_KEY],
			[OWN_KEY, GATEWAY_KEY],
		]);
	});

	it('ignores fields that are not text, that are the same, or a URL that replaces a non-URL', () => {
		expect(
			buildGatewayRoute(
				{ apiKey: OWN_KEY, retries: 3, region: 'eu', host: 'not-a-url' },
				{ apiKey: GATEWAY_KEY, retries: 5, region: 'eu', host: GATEWAY_URL },
			),
		).toEqual({
			credentials: expect.any(Object),
			urls: [],
			secrets: [[OWN_KEY, GATEWAY_KEY]],
		});
	});
});

describe('addGatewayCreditsBackup: request helpers', () => {
	const options = { method: 'POST' as const, url: `${OWN_URL}/chat/completions`, body: { a: 1 } };

	it('sends the request only once when the own credential works', async () => {
		const { request, httpRequestWithAuthentication, context } = setup();
		httpRequestWithAuthentication.mockResolvedValue('own result');

		await expect(request(options)).resolves.toBe('own result');

		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
		expect(context.getGatewayCredentials).not.toHaveBeenCalled();
	});

	it.each([
		['status 401', statusError(401)],
		['status 402', statusError(402)],
		['status 403', statusError(403)],
		['status 429 with no credits left', error429(QUOTA_BODY)],
		['status 429 with no credits left in a text body', error429(JSON.stringify(QUOTA_BODY))],
		[
			'status 429 with no credits left in a legacy error',
			{ statusCode: 429, error: QUOTA_BODY, message: '429' },
		],
		['status 400 with a low credit balance', errorWithBody(400, ANTHROPIC_NO_CREDITS_BODY)],
		['status 400 with an invalid Google key', errorWithBody(400, GOOGLE_INVALID_KEY_BODY)],
		['status 401 in the cause of the error', new Error('wrapped', { cause: { status: 401 } })],
	])('sends the request again to the Gateway after %s', async (_, error) => {
		const { request, httpRequestWithAuthentication, context } = setup();
		httpRequestWithAuthentication
			.mockRejectedValueOnce(error)
			.mockResolvedValueOnce('gateway result');

		await expect(request(options)).resolves.toBe('gateway result');

		expect(httpRequestWithAuthentication).toHaveBeenLastCalledWith(
			'openAiApi',
			{ ...options, url: `${GATEWAY_URL}/chat/completions` },
			{
				credentialsDecrypted: {
					id: 'own-1',
					name: 'My OpenAI',
					type: 'openAiApi',
					data: gateway,
				},
			},
		);
		expect(context.markUsed).toHaveBeenCalledTimes(1);
	});

	it('sends the next requests of the run to the Gateway directly', async () => {
		const { request, httpRequestWithAuthentication, context } = setup();
		httpRequestWithAuthentication
			.mockRejectedValueOnce(statusError(401))
			.mockResolvedValue('gateway result');

		await request(options);
		await request({ method: 'GET', url: `${OWN_URL}/jobs/1` });

		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(3);
		expect(httpRequestWithAuthentication.mock.calls[2][1]).toEqual({
			method: 'GET',
			url: `${GATEWAY_URL}/jobs/1`,
		});
		expect(context.getGatewayCredentials).toHaveBeenCalledTimes(1);
		expect(context.markUsed).toHaveBeenCalledTimes(1);
	});

	it('changes the base URL of a declarative request', async () => {
		const { request, httpRequestWithAuthentication } = setup();
		httpRequestWithAuthentication.mockRejectedValueOnce(statusError(401)).mockResolvedValue('ok');

		await request({ method: 'GET', baseURL: `${OWN_URL}/`, url: '/models' });

		expect(httpRequestWithAuthentication.mock.calls[1][1]).toMatchObject({
			baseURL: `${GATEWAY_URL}/`,
			url: '/models',
		});
	});

	it.each([
		['a server error', statusError(500)],
		['a rate limit', error429(RATE_LIMIT_BODY)],
		['a 429 without a body', statusError(429)],
		['a bad request', errorWithBody(400, BAD_REQUEST_BODY)],
		['a Google bad request', errorWithBody(400, GOOGLE_BAD_REQUEST_BODY)],
		['a policy refusal', Object.assign(statusError(403), { isPolicyRefusal: true })],
		['a model that the key cannot use', errorWithBody(403, MODEL_ACCESS_BODY)],
		['a network error with no status', new Error('socket hang up')],
	])('does not use the Gateway for %s', async (_, error) => {
		const { request, httpRequestWithAuthentication, context } = setup();
		httpRequestWithAuthentication.mockRejectedValue(error);

		await expect(request(options)).rejects.toBe(error);

		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
		expect(context.getGatewayCredentials).not.toHaveBeenCalled();
	});

	it('throws the own error when the CLI refuses Gateway credits, and asks only once', async () => {
		const { request, httpRequestWithAuthentication, context } = setup({
			gatewayCredentials: async () => {
				throw new Error('The Gateway credits backup is not available on this instance.');
			},
		});
		const error = statusError(401);
		httpRequestWithAuthentication.mockRejectedValue(error);

		await expect(request(options)).rejects.toBe(error);
		await expect(request(options)).rejects.toBe(error);

		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(2);
		expect(context.getGatewayCredentials).toHaveBeenCalledTimes(1);
		expect(context.logger.debug).toHaveBeenCalledWith(
			'Gateway credits backup: Gateway credits are not available, so the own error stays',
			{
				node: 'OpenAI',
				credentialsType: 'openAiApi',
				reason: 'The Gateway credits backup is not available on this instance.',
			},
		);
	});

	it('does not send the Gateway token to a URL that is not the URL of the own credential', async () => {
		const { request, httpRequestWithAuthentication } = setup();
		const error = statusError(401);
		httpRequestWithAuthentication.mockRejectedValue(error);

		await expect(request({ url: 'https://custom.example.com/v1/chat' })).rejects.toBe(error);

		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
	});

	it('throws the own error when the Gateway fails too, and tries the own credential again next time', async () => {
		const { request, httpRequestWithAuthentication, context } = setup();
		const error = statusError(401);
		httpRequestWithAuthentication
			.mockRejectedValueOnce(error)
			.mockRejectedValueOnce(statusError(402))
			.mockResolvedValueOnce('own result');

		await expect(request(options)).rejects.toBe(error);
		await expect(request(options)).resolves.toBe('own result');

		expect(httpRequestWithAuthentication.mock.calls[2][1]).toEqual(options);
		expect(context.markUsed).not.toHaveBeenCalled();
	});

	it('sends a request that started before the switch to the Gateway when it fails after the switch', async () => {
		const { request, httpRequestWithAuthentication, context } = setup();
		let failSecond: (error: unknown) => void = () => {};
		httpRequestWithAuthentication
			.mockRejectedValueOnce(statusError(401))
			.mockReturnValueOnce(new Promise((_, reject) => (failSecond = reject)))
			.mockResolvedValue('gateway result');

		const first = request(options);
		const second = request(options);
		await expect(first).resolves.toBe('gateway result');
		failSecond(statusError(401));

		await expect(second).resolves.toBe('gateway result');
		expect(httpRequestWithAuthentication.mock.calls[3][1]).toMatchObject({
			url: `${GATEWAY_URL}/chat/completions`,
		});
		expect(context.markUsed).toHaveBeenCalledTimes(1);
	});

	it('does not send the headers that the own authentication added', async () => {
		const { request, httpRequestWithAuthentication } = setup();
		httpRequestWithAuthentication
			.mockImplementationOnce(
				async (_type, requestOptions: { headers: Record<string, string> }) => {
					// The authentication of a credential changes the headers in place.
					requestOptions.headers.Authorization = `Bearer ${OWN_KEY}`;
					requestOptions.headers['OpenAI-Organization'] = 'o';
					throw statusError(401);
				},
			)
			.mockImplementationOnce(
				async (_type, requestOptions: { headers: Record<string, string> }) => {
					requestOptions.headers.Authorization = `Bearer ${GATEWAY_KEY}`;
					return 'gateway result';
				},
			);
		const headers: Record<string, string> = { 'X-Trace': `trace ${OWN_KEY}` };

		await request({ ...options, headers });

		expect(httpRequestWithAuthentication.mock.calls[1][1].headers).toEqual({
			'X-Trace': `trace ${GATEWAY_KEY}`,
			Authorization: `Bearer ${GATEWAY_KEY}`,
		});
		expect(headers).toEqual({
			'X-Trace': `trace ${OWN_KEY}`,
			Authorization: `Bearer ${OWN_KEY}`,
			'OpenAI-Organization': 'o',
		});
	});

	it('does not send a stream body again', async () => {
		const { request, httpRequestWithAuthentication } = setup();
		const error = statusError(401);
		httpRequestWithAuthentication.mockRejectedValue(error);

		await expect(request({ ...options, body: Readable.from(['data']) })).rejects.toBe(error);

		expect(httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
	});

	it.each([
		['the slot does not have the backup', { id: 'own-1', name: 'My OpenAI' }, []],
		['the credential uses OAuth2', undefined, ['oAuth2Api']],
	])('does not use the Gateway when %s', async (_, slot, parentTypes) => {
		const { request, httpRequestWithAuthentication, context } = setup({ slot, parentTypes });
		const error = statusError(401);
		httpRequestWithAuthentication.mockRejectedValue(error);

		await expect(request(options)).rejects.toBe(error);

		expect(context.getGatewayCredentials).not.toHaveBeenCalled();
	});

	it('sends a legacy request again to the Gateway', async () => {
		const { helpers, requestWithAuthentication } = setup();
		requestWithAuthentication.mockRejectedValueOnce(statusError(401)).mockResolvedValue('ok');

		await helpers.requestWithAuthentication.call(mock<IAllExecuteFunctions>(), 'openAiApi', {
			uri: `${OWN_URL}/models`,
		});

		expect(requestWithAuthentication.mock.calls[1][1]).toEqual({ uri: `${GATEWAY_URL}/models` });
	});

	it('does not send a legacy request again when its url is not the URL of the own credential', async () => {
		const { helpers, requestWithAuthentication } = setup();
		const error = statusError(401);
		requestWithAuthentication.mockRejectedValue(error);

		// The HTTP layer sends to `url`, not to `uri`.
		await expect(
			helpers.requestWithAuthentication.call(mock<IAllExecuteFunctions>(), 'openAiApi', {
				uri: `${OWN_URL}/models`,
				url: 'https://custom.example.com/v1/models',
			}),
		).rejects.toBe(error);

		expect(requestWithAuthentication).toHaveBeenCalledTimes(1);
	});

	it('sends a legacy request only once when the slot does not have the backup', async () => {
		const { helpers, requestWithAuthentication } = setup({
			slot: { id: 'own-1', name: 'My OpenAI' },
		});
		const error = statusError(401);
		requestWithAuthentication.mockRejectedValue(error);

		await expect(
			helpers.requestWithAuthentication.call(mock<IAllExecuteFunctions>(), 'openAiApi', {
				uri: `${OWN_URL}/models`,
			}),
		).rejects.toBe(error);

		expect(requestWithAuthentication).toHaveBeenCalledTimes(1);
	});
});

describe('addGatewayCreditsBackup: withGatewayCreditsBackup', () => {
	const ownRequest = [
		`${OWN_URL}/chat/completions`,
		{
			method: 'POST',
			body: '{"model":"gpt"}',
			headers: { Authorization: `Bearer ${OWN_KEY}`, 'Content-Type': 'application/json' },
		},
	] as const;
	const response = (status: number, body: unknown = { status }) =>
		new Response(JSON.stringify(body), { status });
	const fetchMock = () => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

	it('returns the fetch unchanged when the slot does not have the backup', () => {
		const { helpers } = setup({ slot: { id: 'own-1', name: 'My OpenAI' } });
		const fetchFn = vi.fn();

		expect(helpers.withGatewayCreditsBackup('openAiApi', fetchFn)).toBe(fetchFn);
	});

	it('returns the own response when it is not a backup status', async () => {
		const { helpers, context } = setup();
		const fetchFn = fetchMock().mockResolvedValue(response(500));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(...ownRequest);

		expect(result.status).toBe(500);
		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(context.getGatewayCredentials).not.toHaveBeenCalled();
	});

	it('sends the request again to the Gateway with the Gateway token, then goes there directly', async () => {
		const { helpers, context } = setup();
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(429, QUOTA_BODY))
			.mockResolvedValue(response(200));
		const backupFetch = helpers.withGatewayCreditsBackup('openAiApi', fetchFn);

		expect((await backupFetch(...ownRequest)).status).toBe(200);
		await backupFetch(...ownRequest);

		expect(fetchFn).toHaveBeenCalledTimes(3);
		for (const [url, init] of fetchFn.mock.calls.slice(1)) {
			expect(url).toBe(`${GATEWAY_URL}/chat/completions`);
			expect(init).toMatchObject({
				method: 'POST',
				body: '{"model":"gpt"}',
				headers: { authorization: `Bearer ${GATEWAY_KEY}`, 'content-type': 'application/json' },
			});
		}
		expect(context.markUsed).toHaveBeenCalledTimes(1);
	});

	it('does not send the headers of the own provider account to the Gateway', async () => {
		const { helpers } = setup();
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(401))
			.mockResolvedValue(response(200));
		const [url, init] = ownRequest;
		const headers = {
			...init.headers,
			'OpenAI-Organization': 'org-own',
			'OpenAI-Project': 'proj-own',
		};

		await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(url, { ...init, headers });

		expect(fetchFn.mock.calls[0][1]?.headers).toEqual(headers);
		expect(fetchFn.mock.calls[1][1]?.headers).toEqual({
			authorization: `Bearer ${GATEWAY_KEY}`,
			'content-type': 'application/json',
		});
	});

	it('sends the request again to the Gateway after another error with status 403', async () => {
		const { helpers } = setup();
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(403, { error: { code: 'unsupported_country' } }))
			.mockResolvedValue(response(200));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(...ownRequest);

		expect(result.status).toBe(200);
		expect(fetchFn).toHaveBeenCalledTimes(2);
	});

	it.each([
		['a low credit balance', ANTHROPIC_NO_CREDITS_BODY],
		['an invalid Google key', GOOGLE_INVALID_KEY_BODY],
	])('sends the request again to the Gateway after status 400 with %s', async (_, body) => {
		const { helpers, context } = setup();
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(400, body))
			.mockResolvedValue(response(200));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(...ownRequest);

		expect(result.status).toBe(200);
		expect(fetchFn.mock.calls[1][0]).toBe(`${GATEWAY_URL}/chat/completions`);
		expect(context.markUsed).toHaveBeenCalledTimes(1);
	});

	it.each([
		['a rate limit', 429, RATE_LIMIT_BODY],
		['a bad request', 400, BAD_REQUEST_BODY],
		['a Google bad request', 400, GOOGLE_BAD_REQUEST_BODY],
		['a model that the key cannot use', 403, MODEL_ACCESS_BODY],
	])('returns the own response of %s, with its body', async (_, status, body) => {
		const { helpers, context } = setup();
		const fetchFn = fetchMock().mockResolvedValue(response(status, body));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(...ownRequest);

		expect(result.status).toBe(status);
		await expect(result.json()).resolves.toEqual(body);
		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(context.getGatewayCredentials).not.toHaveBeenCalled();
	});

	it('sends a request that started before the switch to the Gateway when it fails after the switch', async () => {
		const { helpers, context } = setup();
		let answerSecond: (response: Response) => void = () => {};
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(401))
			.mockReturnValueOnce(new Promise((resolve) => (answerSecond = resolve)))
			.mockResolvedValue(response(200));
		const backupFetch = helpers.withGatewayCreditsBackup('openAiApi', fetchFn);

		const first = backupFetch(...ownRequest);
		const second = backupFetch(...ownRequest);
		expect((await first).status).toBe(200);
		answerSecond(response(401));

		expect((await second).status).toBe(200);
		expect(fetchFn.mock.calls[3][0]).toBe(`${GATEWAY_URL}/chat/completions`);
		expect(context.markUsed).toHaveBeenCalledTimes(1);
	});

	it('returns the own response when the Gateway fails too', async () => {
		const { helpers, context } = setup();
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(401))
			.mockResolvedValueOnce(response(402));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(...ownRequest);

		expect(result.status).toBe(401);
		expect(context.markUsed).not.toHaveBeenCalled();
	});

	it('does not send the Gateway token to a URL that is not the URL of the own credential', async () => {
		const { helpers } = setup();
		const fetchFn = fetchMock().mockResolvedValue(response(401));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(
			'https://custom.example.com/v1/chat/completions',
			ownRequest[1],
		);

		expect(result.status).toBe(401);
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});

	it('does not send the request to the Gateway when the own key cannot be replaced', async () => {
		const { helpers } = setup({ ownCredentials: { ...own, apiKey: 'sk-1' } });
		const fetchFn = fetchMock().mockResolvedValue(response(401));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(ownRequest[0], {
			...ownRequest[1],
			headers: { Authorization: 'Bearer sk-1' },
		});

		expect(result.status).toBe(401);
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});

	it('replaces an own key that has spaces around it', async () => {
		const { helpers } = setup({ ownCredentials: { ...own, apiKey: `${OWN_KEY} ` } });
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(401))
			.mockResolvedValue(response(200));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(ownRequest[0], {
			...ownRequest[1],
			headers: { Authorization: `Bearer ${OWN_KEY} ` },
		});

		expect(result.status).toBe(200);
		expect(fetchFn.mock.calls[1][1]?.headers).toEqual({ authorization: `Bearer ${GATEWAY_KEY}` });
	});

	it('returns a successful own response without asking for Gateway credits', async () => {
		const { helpers, context } = setup();
		const ok = response(200);
		const fetchFn = fetchMock().mockResolvedValue(ok);

		expect(await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(...ownRequest)).toBe(ok);
		expect(context.getGatewayCredentials).not.toHaveBeenCalled();
	});

	it('returns the own response when the CLI refuses Gateway credits', async () => {
		const { helpers } = setup({
			gatewayCredentials: async () => {
				throw new Error('The Gateway credits backup is not available on this instance.');
			},
		});
		const fetchFn = fetchMock().mockResolvedValue(response(401));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(...ownRequest);

		expect(result.status).toBe(401);
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});

	it('returns the own response when the Gateway request throws', async () => {
		const { helpers, context } = setup();
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(401))
			.mockRejectedValueOnce(new Error('fetch failed'));

		const result = await helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(...ownRequest);

		expect(result.status).toBe(401);
		expect(fetchFn).toHaveBeenCalledTimes(2);
		expect(context.markUsed).not.toHaveBeenCalled();
	});

	it.each([
		[
			'a Request object',
			() => [new Request(ownRequest[0], { method: 'POST', headers: ownRequest[1].headers })],
		],
		['a stream body', () => [ownRequest[0], { ...ownRequest[1], body: new ReadableStream() }]],
	])('does not send %s again to the Gateway', async (_, args) => {
		const { helpers } = setup();
		const fetchFn = fetchMock().mockResolvedValue(response(401));
		const backupFetch = helpers.withGatewayCreditsBackup('openAiApi', fetchFn) as unknown as (
			...a: unknown[]
		) => Promise<Response>;

		const result = await backupFetch(...args());

		expect(result.status).toBe(401);
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});

	it('sends a request that cannot go to the Gateway with the own credential after the switch', async () => {
		const { helpers } = setup();
		const fetchFn = fetchMock()
			.mockResolvedValueOnce(response(401))
			.mockResolvedValue(response(200));
		const backupFetch = helpers.withGatewayCreditsBackup('openAiApi', fetchFn);
		await backupFetch(...ownRequest);

		await backupFetch('https://custom.example.com/v1/chat/completions', ownRequest[1]);

		expect(fetchFn.mock.calls[2][0]).toBe('https://custom.example.com/v1/chat/completions');
		expect(fetchFn.mock.calls[2][1]).toBe(ownRequest[1]);
	});
});

describe('addGatewayCreditsBackup: the reason why the backup did not help', () => {
	const chatUrl = `${OWN_URL}/chat/completions`;
	const gatewayError = { error: { message: 'No.', type: 'ai_gateway_request_error' } };
	const providerError = { error: { message: 'No.', type: 'invalid_request_error' } };

	it.each([
		['no credits are left', 402, gatewayError, 'noCredits'],
		['the plan does not cover the request', 403, gatewayError, 'planLimit'],
		['the Gateway does not support the operation', 400, gatewayError, 'unsupportedRequest'],
		['the provider refuses the request', 400, providerError, 'requestFailed'],
		['the Gateway is not available', 503, gatewayError, 'requestFailed'],
	])('gives the reason when %s', async (_, status, body, reason) => {
		const viaFetch = setup();
		const fetchFn = vi
			.fn<(url: string, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(new Response('{}', { status: 401 }))
			.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
		await viaFetch.helpers.withGatewayCreditsBackup('openAiApi', fetchFn)(chatUrl, {
			headers: { Authorization: `Bearer ${OWN_KEY}` },
		});
		const viaRequest = setup();
		const ownError = statusError(401);
		viaRequest.httpRequestWithAuthentication
			.mockRejectedValueOnce(ownError)
			.mockRejectedValueOnce(errorWithBody(status, body));
		await expect(viaRequest.request({ url: chatUrl })).rejects.toBe(ownError);

		for (const { context } of [viaFetch, viaRequest]) {
			expect(vi.mocked(context.markFailed).mock.calls).toEqual([[reason]]);
		}
	});

	it.each([
		[
			'the reason of the CLI',
			new GatewayCreditsBackupRefusedError('No.', 'customUrl'),
			'customUrl',
		],
		['a general reason for another error', new Error('No token.'), 'requestFailed'],
	])('gives %s when there are no Gateway credentials', async (_, refusal, reason) => {
		const { request, httpRequestWithAuthentication, context } = setup({
			gatewayCredentials: async () => {
				throw refusal;
			},
		});
		httpRequestWithAuthentication.mockRejectedValue(statusError(401));

		await expect(request({ url: chatUrl })).rejects.toThrow();

		expect(vi.mocked(context.markFailed).mock.calls).toEqual([[reason]]);
	});

	it('gives no reason when the instance does not have the backup', async () => {
		const { request, httpRequestWithAuthentication, context } = setup({
			gatewayCredentials: async () => {
				throw new GatewayCreditsBackupRefusedError('Not available on this instance.');
			},
		});
		httpRequestWithAuthentication.mockRejectedValue(statusError(401));

		await expect(request({ url: chatUrl })).rejects.toThrow();

		expect(context.markFailed).not.toHaveBeenCalled();
	});

	it('gives a reason when the request cannot go again, but not for an error without a backup', async () => {
		const { request, httpRequestWithAuthentication, context } = setup();
		const upload = { url: chatUrl, method: 'POST' as const, body: Readable.from(['file']) };

		httpRequestWithAuthentication.mockRejectedValueOnce(statusError(500));
		await expect(request(upload)).rejects.toThrow();
		expect(context.markFailed).not.toHaveBeenCalled();

		httpRequestWithAuthentication.mockRejectedValueOnce(statusError(401));
		await expect(request(upload)).rejects.toThrow();
		expect(vi.mocked(context.markFailed).mock.calls).toEqual([['unsupportedRequest']]);
	});

	it.each([
		['no reason outside the variant', new GatewayCreditsBackupRefusedError('No.'), []],
		[
			'the reason of the CLI',
			new GatewayCreditsBackupRefusedError('No.', 'customUrl'),
			[['customUrl']],
		],
	])('gives %s for an upload that cannot go again', async (_, refusal, calls) => {
		const { request, httpRequestWithAuthentication, context } = setup({
			gatewayCredentials: async () => {
				throw refusal;
			},
		});
		httpRequestWithAuthentication.mockRejectedValue(statusError(401));

		await expect(
			request({ url: chatUrl, method: 'POST', body: Readable.from(['file']) }),
		).rejects.toThrow();

		expect(vi.mocked(context.markFailed).mock.calls).toEqual(calls);
	});

	it.each([
		['the reason when no credits are left', 402, [['noCredits']]],
		['no reason for a temporary error', 503, []],
	])('gives %s after the switch, with the Gateway error', async (_, status, calls) => {
		const viaRequest = setup();
		const gatewayFailure = errorWithBody(status, gatewayError);
		viaRequest.httpRequestWithAuthentication
			.mockRejectedValueOnce(statusError(401))
			.mockResolvedValueOnce('gateway result')
			.mockRejectedValueOnce(gatewayFailure);
		await viaRequest.request({ url: chatUrl });
		await expect(viaRequest.request({ url: chatUrl })).rejects.toBe(gatewayFailure);

		const viaFetch = setup();
		const fetchFn = vi
			.fn<(url: string, init?: RequestInit) => Promise<Response>>()
			.mockResolvedValueOnce(new Response('{}', { status: 401 }))
			.mockResolvedValueOnce(new Response('{}'))
			.mockResolvedValueOnce(new Response(JSON.stringify(gatewayError), { status }));
		const backupFetch = viaFetch.helpers.withGatewayCreditsBackup('openAiApi', fetchFn);
		const init = { headers: { Authorization: `Bearer ${OWN_KEY}` } };
		await backupFetch(chatUrl, init);
		const response = await backupFetch(chatUrl, init);
		// The caller can still read the error.
		await expect(response.json()).resolves.toEqual(gatewayError);

		for (const { context } of [viaRequest, viaFetch]) {
			expect(vi.mocked(context.markFailed).mock.calls).toEqual(calls);
		}
	});
});
