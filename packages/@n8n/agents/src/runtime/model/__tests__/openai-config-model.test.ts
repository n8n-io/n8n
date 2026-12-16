import type { OpenAiModel } from '@n8n/ai-utilities';
import type { EgressFilter } from '@n8n/ai-utilities/http-proxy-agent';
import { setModelUsageSink, type ModelUsageRecord } from '@n8n/ai-utilities/model-usage';
import { generateText, Output, stepCountIs, streamText, tool } from 'ai';
import { lookup } from 'node:dns';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod/v3';

import { createModel } from '../model-factory';
import { createOpenAiConfigModel } from '../openai-config-model';

// Retries wait without delay, and the tests read the delays they asked for.
const delay = vi.hoisted(() => vi.fn((_ms: number) => {}));
vi.mock('@ai-sdk/provider-utils', async (importOriginal) => {
	const original = await importOriginal<typeof import('@ai-sdk/provider-utils')>();
	return {
		...original,
		retryWithExponentialBackoff: (
			options: Parameters<typeof original.retryWithExponentialBackoff>[0],
		) =>
			original.retryWithExponentialBackoff({
				...options,
				getDelayInMs: (args) => {
					delay(options.getDelayInMs?.(args) ?? args.exponentialBackoffDelay);
					return 0;
				},
			}),
	};
});

type RecordedRequest = {
	method?: string;
	url?: string;
	headers: IncomingMessage['headers'];
	body: Record<string, unknown>;
};

type Responder = (res: ServerResponse, req: IncomingMessage) => void;

const usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };

const expectedUsage = {
	inputTokens: usage.prompt_tokens,
	outputTokens: usage.completion_tokens,
	totalTokens: usage.total_tokens,
};

function completion(message: Record<string, unknown>, finishReason = 'stop') {
	return {
		id: 'chatcmpl-1',
		object: 'chat.completion',
		created: 0,
		model: 'vendor-model',
		choices: [
			{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finishReason },
		],
		usage,
	};
}

const json =
	(body: unknown): Responder =>
	(res) => {
		res.writeHead(200, { 'content-type': 'application/json' });
		res.end(JSON.stringify(body));
	};

const chunk = (choice: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
	`data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'vendor-model', choices: [{ index: 0, ...choice }], ...extra })}\n\n`;

const serverError: Responder = (res) => {
	res.writeHead(500, { 'content-type': 'application/json' });
	res.end(JSON.stringify({ error: { message: 'Overloaded', type: 'server_error' } }));
};

const errorWith =
	(
		status: number,
		error: Record<string, unknown>,
		headers: Record<string, string> = {},
	): Responder =>
	(res) => {
		res.writeHead(status, { 'content-type': 'application/json', ...headers });
		res.end(JSON.stringify({ error }));
	};

const textStream: Responder = (res) => {
	res.writeHead(200, { 'content-type': 'text/event-stream' });
	res.end(
		chunk({ delta: { role: 'assistant', content: 'Hel' } }) +
			chunk({ delta: { content: 'lo' } }) +
			chunk({ delta: {}, finish_reason: 'stop' }) +
			`data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'vendor-model', choices: [], usage })}\n\n` +
			'data: [DONE]\n\n',
	);
};

const allowAll: EgressFilter = {
	validateUrl: async () => ({ ok: true }),
	validateConnectionHost: () => ({ ok: true }),
	createSecureLookup: () => lookup,
};

const blockAll: EgressFilter = {
	...allowAll,
	validateUrl: async () => ({ ok: false, error: new Error('Blocked by the egress policy') }),
};

const responsesReplyWithText = (text: string) => ({
	id: 'resp_1',
	object: 'response',
	created_at: 0,
	model: 'vendor-model',
	status: 'completed',
	output: [
		{
			type: 'message',
			id: 'msg_1',
			role: 'assistant',
			status: 'completed',
			content: [{ type: 'output_text', text, annotations: [] }],
		},
	],
	usage: {
		input_tokens: usage.prompt_tokens,
		output_tokens: usage.completion_tokens,
		total_tokens: usage.total_tokens,
	},
});

const responsesReply = responsesReplyWithText('Hello');

describe('createOpenAiConfigModel', () => {
	let server: Server;
	let baseUrl: string;
	const requests: RecordedRequest[] = [];
	let responders: Responder[] = [];
	let closedRequests = 0;

	beforeAll(async () => {
		server = createServer((req, res) => {
			let raw = '';
			req.on('data', (data: Buffer) => (raw += data.toString()));
			req.on('end', () => {
				requests.push({
					method: req.method,
					url: req.url,
					headers: req.headers,
					body: JSON.parse(raw) as Record<string, unknown>,
				});
				const respond = responders.shift();
				if (respond) respond(res, req);
				else res.writeHead(500).end();
			});
			res.on('close', () => {
				if (!res.writableFinished) closedRequests++;
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
	});

	afterAll(async () => {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	beforeEach(() => {
		requests.length = 0;
		responders = [];
		closedRequests = 0;
		delay.mockClear();
	});

	/** Shaped like the config of a published community chat model node. */
	const integratorConfig = (): OpenAiModel => ({
		type: 'openai',
		baseUrl,
		apiKey: 'vendor-key',
		model: 'vendor-model',
		defaultHeaders: { 'X-Title': 'n8n', 'HTTP-Referer': 'https://n8n.io' },
		frequencyPenalty: 0.1,
		maxTokens: 256,
		maxRetries: 2,
		presencePenalty: 0.2,
		temperature: 0.3,
		timeout: 60_000,
		topP: 0.4,
		additionalParams: {
			response_format: { type: 'json_object' },
			provider: { data_residency: 'eu' },
		},
	});

	const expectedConfigFields = {
		model: 'vendor-model',
		temperature: 0.3,
		top_p: 0.4,
		frequency_penalty: 0.1,
		presence_penalty: 0.2,
		max_tokens: 256,
		response_format: { type: 'json_object' },
		provider: { data_residency: 'eu' },
	};

	it('reports its calls with the provider of its id and the credential of the host', async () => {
		const records: ModelUsageRecord[] = [];
		setModelUsageSink({ write: (record) => records.push(record) });
		try {
			responders.push(json(completion({ content: 'Hello' })));
			const configModel = await createOpenAiConfigModel(integratorConfig(), allowAll, {
				id: 'community/vendor-model',
				modelUsageCredential: { id: 'cred-1' },
			});
			// The agent passes the model through the model factory, which must not wrap it again.
			const model = createModel(configModel);

			await generateText({ model, prompt: 'Hi' });
		} finally {
			setModelUsageSink(undefined);
		}

		expect(records).toEqual([
			expect.objectContaining({
				provider: 'community',
				inputTokens: 11,
				outputTokens: 7,
				credential: { id: 'cred-1' },
			}),
		]);
	});

	it('sends the config to the chat completions endpoint on generate', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll);

		const result = await generateText({ model, prompt: 'Hi' });

		expect(result.text).toBe('Hello');
		expect(result.usage).toMatchObject(expectedUsage);
		expect(requests).toHaveLength(1);
		const [request] = requests;
		expect(request.method).toBe('POST');
		expect(request.url).toBe('/v1/chat/completions');
		expect(request.headers).toMatchObject({
			authorization: 'Bearer vendor-key',
			'x-title': 'n8n',
			'http-referer': 'https://n8n.io',
		});
		expect(request.body).toEqual({
			...expectedConfigFields,
			messages: [{ role: 'user', content: 'Hi' }],
		});
	});

	it('sends the config and asks for usage on stream', async () => {
		responders.push(textStream);
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll);

		const result = streamText({ model, prompt: 'Hi' });

		expect(await result.text).toBe('Hello');
		expect(await result.usage).toMatchObject(expectedUsage);
		expect(requests[0].url).toBe('/v1/chat/completions');
		expect(requests[0].body).toEqual({
			...expectedConfigFields,
			messages: [{ role: 'user', content: 'Hi' }],
			stream: true,
			stream_options: { include_usage: true },
		});
	});

	it('lets a call setting replace a config default', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll);

		await generateText({ model, prompt: 'Hi', temperature: 0.9, maxOutputTokens: 32 });

		expect(requests[0].body).toMatchObject({ temperature: 0.9, max_tokens: 32, top_p: 0.4 });
	});

	it('runs a tool call round trip', async () => {
		responders.push(
			json(
				completion(
					{
						content: null,
						tool_calls: [
							{
								id: 'call_1',
								type: 'function',
								function: { name: 'getWeather', arguments: '{"city":"Berlin"}' },
							},
						],
					},
					'tool_calls',
				),
			),
			json(completion({ content: 'It is sunny in Berlin.' })),
		);
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll);

		const result = await generateText({
			model,
			prompt: 'Weather in Berlin?',
			tools: {
				getWeather: tool({
					description: 'Get the weather for a city',
					inputSchema: z.object({ city: z.string() }),
					execute: async ({ city }) => ({ city, weather: 'sunny' }),
				}),
			},
			stopWhen: stepCountIs(2),
		});

		expect(result.text).toBe('It is sunny in Berlin.');
		expect(result.totalUsage).toMatchObject({
			inputTokens: 2 * usage.prompt_tokens,
			outputTokens: 2 * usage.completion_tokens,
		});
		expect(requests).toHaveLength(2);
		expect(requests[1].body.messages).toEqual([
			{ role: 'user', content: 'Weather in Berlin?' },
			{
				role: 'assistant',
				content: null,
				tool_calls: [
					{
						id: 'call_1',
						type: 'function',
						function: { name: 'getWeather', arguments: '{"city":"Berlin"}' },
					},
				],
			},
			{
				role: 'tool',
				tool_call_id: 'call_1',
				content: JSON.stringify({ city: 'Berlin', weather: 'sunny' }),
			},
		]);
	});

	it.each([
		['marks a tool strict when supportsStrictToolCalling is on', true, undefined, true],
		['marks a tool not strict when supportsStrictToolCalling is off', false, undefined, false],
		['keeps the strict setting that a tool sets itself', true, false, false],
	])('%s', async (_, supportsStrictToolCalling, toolStrict, expected) => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), supportsStrictToolCalling },
			allowAll,
		);

		await generateText({
			model,
			prompt: 'Weather in Berlin?',
			tools: {
				getWeather: tool({
					description: 'Get the weather for a city',
					inputSchema: z.object({ city: z.string() }),
					strict: toolStrict,
				}),
			},
		});

		expect(requests[0].body.tools).toEqual([
			{
				type: 'function',
				function: expect.objectContaining({ name: 'getWeather', strict: expected }),
			},
		]);
	});

	it('does not let additionalParams replace the conversation of a request', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), additionalParams: { messages: [], input: 'other', stream: true } },
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].body.messages).toEqual([{ role: 'user', content: 'Hi' }]);
		expect(requests[0].body).not.toHaveProperty('input');
		expect(requests[0].body).not.toHaveProperty('stream');
	});

	it.each([
		['sends no token limit for the unlimited value', { maxTokens: -1 }, {}],
		['sends maxTokens as max_tokens', {}, { max_tokens: 256 }],
		[
			'sends maxCompletionTokens as max_completion_tokens, which reasoning models need',
			{ maxCompletionTokens: 64 },
			{ max_completion_tokens: 64 },
		],
	])('%s', async (_, tokenConfig, expected) => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), ...tokenConfig },
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });

		const { max_tokens, max_completion_tokens } = requests[0].body;
		expect({ max_tokens, max_completion_tokens }).toEqual({
			max_tokens: undefined,
			max_completion_tokens: undefined,
			...expected,
		});
	});

	it('sends max_completion_tokens to a reasoning model, as ChatOpenAI does', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), model: 'gpt-5-mini' },
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].body).toMatchObject({ max_completion_tokens: 256 });
		expect(requests[0].body).not.toHaveProperty('max_tokens');
	});

	it('does not let additionalParams replace the tools and the output format of a call', async () => {
		responders.push(json(completion({ content: '{"answer":"Hello"}' })));
		const model = await createOpenAiConfigModel(
			{
				...integratorConfig(),
				additionalParams: { tool_choice: 'none', response_format: { type: 'text' } },
			},
			allowAll,
		);

		await generateText({
			model,
			prompt: 'Hi',
			output: Output.object({ schema: z.object({ answer: z.string() }) }),
			tools: {
				getWeather: tool({
					description: 'Get the weather for a city',
					inputSchema: z.object({ city: z.string() }),
				}),
			},
		});

		expect(requests[0].body.response_format).toEqual({ type: 'json_object' });
		expect(requests[0].body.tool_choice).toBe('auto');
	});

	it('sends stop as the stop sequences when stopSequences is not set', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel({ ...integratorConfig(), stop: ['END'] }, allowAll);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].body.stop).toEqual(['END']);
	});

	it('sends the stop sequences of the call in place of stop', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel({ ...integratorConfig(), stop: ['END'] }, allowAll);

		await generateText({ model, prompt: 'Hi', stopSequences: ['STOP'] });

		expect(requests[0].body.stop).toEqual(['STOP']);
	});

	it('does not ask for usage on stream when streamUsage is off', async () => {
		responders.push(textStream);
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), streamUsage: false },
			allowAll,
		);

		await streamText({ model, prompt: 'Hi' }).text;

		expect(requests[0].body).not.toHaveProperty('stream_options');
	});

	it('retries a failed call as often as maxRetries allows', async () => {
		responders.push(serverError, json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel({ ...integratorConfig(), maxRetries: 1 }, allowAll);

		const result = await generateText({ model, prompt: 'Hi', maxRetries: 0 });

		expect(result.text).toBe('Hello');
		expect(requests).toHaveLength(2);
	});

	it('lets no caller retry once maxRetries is used up', async () => {
		responders.push(serverError);
		const model = await createOpenAiConfigModel({ ...integratorConfig(), maxRetries: 0 }, allowAll);

		await expect(generateText({ model, prompt: 'Hi' })).rejects.toThrow('Overloaded');

		expect(requests, 'generateText retries a retryable error twice by default').toHaveLength(1);
	});

	it('gives each failure to onFailedAttempt, which can stop the retries', async () => {
		responders.push(serverError);
		const onFailedAttempt = vi.fn<(error: unknown) => void>(() => {
			throw new Error('Do not retry');
		});
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), maxRetries: 2, onFailedAttempt },
			allowAll,
		);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Do not retry',
		);

		expect(onFailedAttempt).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 500 }));
		expect(requests).toHaveLength(1);
	});

	it('gives failures to onFailedAttempt also when the config sets no maxRetries', async () => {
		responders.push(serverError);
		const onFailedAttempt = vi.fn<(error: unknown) => void>(() => {
			throw new Error('Do not retry');
		});
		const { maxRetries: _, ...withoutRetries } = integratorConfig();
		const model = await createOpenAiConfigModel({ ...withoutRetries, onFailedAttempt }, allowAll);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Do not retry',
		);

		expect(onFailedAttempt).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 500 }));
	});

	it('retries twice when the config has onFailedAttempt but no maxRetries', async () => {
		responders.push(serverError, serverError, serverError);
		const onFailedAttempt = vi.fn<(error: unknown) => void>();
		const { maxRetries: _, ...withoutRetries } = integratorConfig();
		const model = await createOpenAiConfigModel({ ...withoutRetries, onFailedAttempt }, allowAll);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Overloaded',
		);

		expect(requests).toHaveLength(3);
		expect(onFailedAttempt).toHaveBeenCalledTimes(3);
	});

	it('doubles the retry delay of the AI SDK up to one minute', async () => {
		const maxRetries = 7;
		responders.push(...Array.from({ length: maxRetries + 1 }, () => serverError));
		const model = await createOpenAiConfigModel({ ...integratorConfig(), maxRetries }, allowAll);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Overloaded',
		);

		expect(delay.mock.calls.map(([ms]) => ms)).toEqual([
			2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000,
		]);
	});

	it('stops the retries when onFailedAttempt throws the error it got', async () => {
		responders.push(serverError, serverError, serverError);
		const onFailedAttempt = vi.fn((error: unknown) => {
			throw error;
		});
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), maxRetries: 2, onFailedAttempt },
			allowAll,
		);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Overloaded',
		);

		expect(requests).toHaveLength(1);
	});

	it('gives onFailedAttempt the status and the error code of the response, as LangChain does', async () => {
		responders.push(errorWith(503, { message: 'Busy', code: 'server_busy' }));
		const onFailedAttempt = vi.fn((_error: unknown) => {
			throw new Error('Do not retry');
		});
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), onFailedAttempt },
			allowAll,
		);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Do not retry',
		);

		expect(onFailedAttempt).toHaveBeenCalledWith(
			expect.objectContaining({ status: 503, code: 'server_busy' }),
		);
	});

	it('retries a stream as often as maxRetries allows', async () => {
		responders.push(serverError, textStream);
		const model = await createOpenAiConfigModel({ ...integratorConfig(), maxRetries: 1 }, allowAll);

		const text = await streamText({ model, prompt: 'Hi', maxRetries: 0 }).text;

		expect(text).toBe('Hello');
		expect(requests).toHaveLength(2);
	});

	it('waits as long as the retry-after header of a 429 asks', async () => {
		responders.push(
			errorWith(429, { message: 'Slow down' }, { 'retry-after': '30' }),
			json(completion({ content: 'Hello' })),
		);
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll);

		await generateText({ model, prompt: 'Hi', maxRetries: 0 });

		expect(delay.mock.calls).toEqual([[30_000]]);
	});

	it.each([
		[
			'a 429 for an exhausted quota',
			errorWith(429, { message: 'No credit', code: 'insufficient_quota' }),
		],
		['a 409', errorWith(409, { message: 'Conflict' })],
	])('does not retry %s, as a workflow does not', async (_, failure) => {
		responders.push(failure, json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow();

		expect(requests).toHaveLength(1);
	});

	it('reports the given id instead of the id of the SDK model', async () => {
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll, {
			id: 'community/n8n-nodes-eurouter.eUrouterChatModel/mistral-small',
		});

		expect(model).toMatchObject({
			provider: 'community',
			modelId: 'n8n-nodes-eurouter.eUrouterChatModel/mistral-small',
		});
	});

	it('does not take an id without a provider', async () => {
		await expect(
			createOpenAiConfigModel(integratorConfig(), allowAll, { id: 'mistral-small' }),
		).rejects.toThrow('has no provider');
	});

	it('does not follow a redirect to another origin also without assertAllowedUrl', async () => {
		const port = new URL(baseUrl).port;
		responders.push((res) => {
			res.writeHead(307, { location: `http://localhost:${port}/v1/chat/completions` });
			res.end();
		});
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'redirected to another origin',
		);

		expect(requests).toHaveLength(1);
	});

	it('cancels the request when the call is aborted', async () => {
		const abort = new AbortController();
		responders.push(() => abort.abort());
		const model = await createOpenAiConfigModel(integratorConfig(), allowAll);

		await expect(
			generateText({ model, prompt: 'Hi', abortSignal: abort.signal, maxRetries: 0 }),
		).rejects.toThrow('This operation was aborted');

		await vi.waitFor(() => expect(closedRequests).toBe(1));
	});

	it('sends the request through a wrapper that replaces the transport', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(
			async () =>
				new Response(JSON.stringify(completion({ content: 'Recorded' })), {
					headers: { 'content-type': 'application/json' },
				}),
		);
		const model = await createOpenAiConfigModel(integratorConfig(), blockAll, {
			wrapFetch: () => fetch,
		});

		const result = await generateText({ model, prompt: 'Hi' });

		expect(result.text).toBe('Recorded');
		expect(fetch).toHaveBeenCalledWith(`${baseUrl}/chat/completions`, expect.anything());
		expect(requests).toHaveLength(0);
	});

	it('keeps the egress filter of the node under a wrapper that records the calls', async () => {
		const recorded: Array<RequestInfo | URL> = [];
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), maxRetries: 0 },
			blockAll,
			{
				wrapFetch: (transport) => async (input, init) => {
					recorded.push(input);
					return await transport(input, init);
				},
			},
		);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Blocked by the egress policy',
		);

		expect(recorded).toEqual([`${baseUrl}/chat/completions`]);
		expect(requests).toHaveLength(0);
	});

	it('does not send a request that the egress filter rejects', async () => {
		const model = await createOpenAiConfigModel(integratorConfig(), blockAll);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Blocked by the egress policy',
		);

		expect(requests).toHaveLength(0);
	});

	describe('with assertAllowedUrl', () => {
		const redirectTo =
			(location: string): Responder =>
			(res) => {
				res.writeHead(307, { location });
				res.end();
			};

		/** Allows only the host of the test server, as the allowed domains of a credential would. */
		const onlyServerHost = vi.fn((url: string) => {
			if (new URL(url).hostname !== '127.0.0.1') throw new Error(`Domain not allowed: ${url}`);
		});

		beforeEach(() => {
			onlyServerHost.mockClear();
		});

		it('checks the request and each redirect it follows', async () => {
			responders.push(
				redirectTo(`${baseUrl}/moved/chat/completions`),
				json(completion({ content: 'Hello' })),
			);
			const model = await createOpenAiConfigModel(integratorConfig(), allowAll, {
				assertAllowedUrl: onlyServerHost,
			});

			const result = await generateText({ model, prompt: 'Hi' });

			expect(result.text).toBe('Hello');
			expect(onlyServerHost.mock.calls).toEqual([
				[`${baseUrl}/chat/completions`],
				[`${baseUrl}/moved/chat/completions`],
			]);
			expect(requests.map((request) => request.url)).toEqual([
				'/v1/chat/completions',
				'/v1/moved/chat/completions',
			]);
		});

		it('does not follow a redirect to a URL that it rejects', async () => {
			const port = new URL(baseUrl).port;
			responders.push(redirectTo(`http://localhost:${port}/v1/chat/completions`));
			const model = await createOpenAiConfigModel(integratorConfig(), allowAll, {
				assertAllowedUrl: onlyServerHost,
			});

			await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
				'Domain not allowed',
			);

			expect(requests).toHaveLength(1);
		});

		it('does not follow a redirect to another origin, which must not see the headers of the node', async () => {
			const port = new URL(baseUrl).port;
			responders.push(redirectTo(`http://localhost:${port}/v1/chat/completions`));
			const model = await createOpenAiConfigModel(integratorConfig(), allowAll, {
				assertAllowedUrl: vi.fn(),
			});

			await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
				'redirected to another origin',
			);

			expect(requests).toHaveLength(1);
		});
	});

	it('gives up when the endpoint sends no headers within the config timeout', async () => {
		responders.push(() => {});
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), timeout: 100, maxRetries: 0 },
			allowAll,
		);

		await expect(generateText({ model, prompt: 'Hi', maxRetries: 0 })).rejects.toThrow(
			'Headers Timeout Error',
		);

		await vi.waitFor(() => expect(closedRequests).toBe(1));
	});

	it('sends the reasoning effort of the config, whatever the model is called', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), reasoning: { effort: 'low' } },
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].body.reasoning_effort).toBe('low');
	});

	it('sends the config to the Responses endpoint when useResponsesApi is set', async () => {
		responders.push(json(responsesReply));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), useResponsesApi: true },
			allowAll,
		);

		const result = await generateText({ model, prompt: 'Hi' });

		expect(result.text).toBe('Hello');
		expect(requests[0].url).toBe('/v1/responses');
		expect(requests[0].headers.authorization).toBe('Bearer vendor-key');
		expect(requests[0].body).toMatchObject({
			model: 'vendor-model',
			temperature: 0.3,
			top_p: 0.4,
			max_output_tokens: 256,
			store: false,
			response_format: { type: 'json_object' },
			provider: { data_residency: 'eu' },
		});
	});

	it('keeps the service tier that a call sets over the one of the config', async () => {
		responders.push(json(responsesReply));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), useResponsesApi: true, service_tier: 'auto' },
			allowAll,
		);

		await generateText({
			model,
			prompt: 'Hi',
			providerOptions: { openai: { serviceTier: 'default' } },
		});

		expect(requests[0].body.service_tier).toBe('default');
	});

	it('does not send penalties to the Responses endpoint', async () => {
		responders.push(json(responsesReply));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), useResponsesApi: true },
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].body).not.toHaveProperty('frequency_penalty');
		expect(requests[0].body).not.toHaveProperty('presence_penalty');
	});

	it('keeps Responses requests stateless over additionalParams', async () => {
		responders.push(json(responsesReply));
		const config = integratorConfig();
		const model = await createOpenAiConfigModel(
			{
				...config,
				useResponsesApi: true,
				additionalParams: { ...config.additionalParams, store: true },
			},
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].body).toMatchObject({ store: false, provider: { data_residency: 'eu' } });
	});

	it('sends no key of the host when the config has no key', async () => {
		vi.stubEnv('OPENAI_API_KEY', 'host-key');
		responders.push(json(responsesReply));
		const { apiKey: _, ...withoutKey } = integratorConfig();
		const model = await createOpenAiConfigModel({ ...withoutKey, useResponsesApi: true }, allowAll);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].headers.authorization).not.toContain('host-key');
	});

	it('sends the headers of resolveHeaders on each request, over the key and the default headers', async () => {
		responders.push(json(completion({ content: 'One' })), json(completion({ content: 'Two' })));
		const resolveHeaders = vi
			.fn<() => Promise<Record<string, string>>>()
			.mockResolvedValueOnce({ Authorization: 'Bearer token-1', 'X-Agent-Id': 'agent-7' })
			.mockResolvedValueOnce({ Authorization: 'Bearer token-2', 'X-Agent-Id': 'agent-7' });
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), resolveHeaders },
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });
		await generateText({ model, prompt: 'Hi again' });

		expect(requests.map(({ headers }) => headers.authorization)).toEqual([
			'Bearer token-1',
			'Bearer token-2',
		]);
		expect(requests[1].headers).toMatchObject({ 'x-agent-id': 'agent-7', 'x-title': 'n8n' });
	});

	it('resolves the headers below a wrapper, so a recording sees no token', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const recorded: Array<string | null> = [];
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), resolveHeaders: async () => ({ Authorization: 'Bearer token-1' }) },
			allowAll,
			{
				wrapFetch: (transport) => async (input, init) => {
					recorded.push(new Headers(init?.headers).get('authorization'));
					return await transport(input, init);
				},
			},
		);

		await generateText({ model, prompt: 'Hi' });

		expect(recorded).toEqual(['Bearer vendor-key']);
		expect(requests[0].headers.authorization).toBe('Bearer token-1');
	});

	it('sends n, logit_bias, user and verbosity to the chat completions endpoint', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(
			{
				...integratorConfig(),
				n: 1,
				logitBias: { '50256': -100 },
				user: 'user-1',
				verbosity: 'low',
			},
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].body).toMatchObject({
			n: 1,
			logit_bias: { '50256': -100 },
			user: 'user-1',
			verbosity: 'low',
		});
	});

	it('lets the provider options of a call replace config fields', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), n: 1, user: 'user-1' },
			allowAll,
		);

		await generateText({ model, prompt: 'Hi', providerOptions: { custom: { user: 'user-2' } } });

		expect(requests[0].body).toMatchObject({ n: 1, user: 'user-2' });
	});

	it('sends user and verbosity to the Responses endpoint next to the response format', async () => {
		responders.push(json(responsesReplyWithText('{"answer":"Hello"}')));
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), useResponsesApi: true, user: 'user-1', verbosity: 'low' },
			allowAll,
		);

		await generateText({
			model,
			prompt: 'Hi',
			output: Output.object({ schema: z.object({ answer: z.string() }) }),
		});

		expect(requests[0].body).toMatchObject({
			user: 'user-1',
			text: { verbosity: 'low', format: expect.objectContaining({ type: 'json_schema' }) },
		});
	});

	it('skips the provider tools of the config and reports their names', async () => {
		responders.push(json(completion({ content: 'Hello' })));
		const onSkippedProviderTools = vi.fn();
		const model = await createOpenAiConfigModel(
			{
				...integratorConfig(),
				providerTools: [
					{ type: 'provider', name: 'web_search', args: { search_context_size: 'low' } },
					{ type: 'provider', name: 'x_search' },
				],
			},
			allowAll,
			{ onSkippedProviderTools },
		);

		await generateText({ model, prompt: 'Latest news?' });

		expect(requests[0].url).toBe('/v1/chat/completions');
		expect(requests[0].body.tools).toBeUndefined();
		expect(onSkippedProviderTools).toHaveBeenCalledWith(['web_search', 'x_search']);
	});

	it('switches to the Responses endpoint for a reasoning summary and sends reasoning there', async () => {
		responders.push(json(responsesReply));
		const reasoning = { effort: 'low', summary: 'auto' } as const;
		const model = await createOpenAiConfigModel(
			{ ...integratorConfig(), reasoning, promptCacheKey: 'cache-1' },
			allowAll,
		);

		await generateText({ model, prompt: 'Hi' });

		expect(requests[0].url).toBe('/v1/responses');
		expect(requests[0].body).toMatchObject({ reasoning, prompt_cache_key: 'cache-1' });
	});
});
