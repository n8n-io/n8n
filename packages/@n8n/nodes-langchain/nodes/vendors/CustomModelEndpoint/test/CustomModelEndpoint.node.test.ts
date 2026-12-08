import { loadOutputSchema } from 'n8n-core';
import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import { accumulateTokenUsage } from 'n8n-workflow';
import type {
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	NodeOperationError,
} from 'n8n-workflow';
import path from 'node:path';
import { OpenAI } from 'openai';
import type { Mocked } from 'vitest';

import { CustomModelEndpoint } from '../CustomModelEndpoint.node';

import { CHAT_COMPLETIONS_FORMAT } from '@utils/custom-model-endpoint/descriptions';
import {
	createCustomModelEndpointConfig,
	OPENAI_CREDENTIAL,
} from '@utils/custom-model-endpoint/gateway-config';

// The real transport goes out through `proxyFetch`, whose dispatcher needs the instance
// SSRF module. This stands in for the gateway so a unit test can read the wire headers.
const { gateway } = vi.hoisted(() => ({
	gateway: {
		calls: [] as Array<{ url: string; headers: Headers }>,
		reply: (_url: string, _headers: Headers) => new Response('{}', { status: 200 }),
	},
}));

vi.mock('@n8n/ai-utilities', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/ai-utilities')>()),
	getProxyAgent: () => undefined,
	proxyFetch: async ({ input, init }: { input: RequestInfo | URL; init?: RequestInit }) => {
		const headers = new Headers(init?.headers ?? {});
		gateway.calls.push({ url: String(input), headers });
		return gateway.reply(String(input), headers);
	},
}));

vi.mock('openai');
vi.mock('n8n-workflow', async (importOriginal) => ({
	...(await importOriginal<typeof import('n8n-workflow')>()),
	accumulateTokenUsage: vi.fn(),
}));
vi.mock('@utils/custom-model-endpoint/gateway-config', async (importOriginal) => ({
	...(await importOriginal<typeof import('@utils/custom-model-endpoint/gateway-config')>()),
	createCustomModelEndpointConfig: vi.fn(() => ({
		configuration: { baseURL: 'https://gateway.example.com/v1', fetch: vi.fn() },
		endpoint: { baseUrl: 'https://gateway.example.com/v1', login: { type: 'none' } },
	})),
}));

const MockedOpenAI = vi.mocked(OpenAI);

const nodeDef: INode = {
	id: '1',
	name: 'Custom Model Endpoint',
	typeVersion: 1,
	type: 'n8n-nodes-langchain.customModelEndpoint',
	position: [0, 0],
	parameters: {},
	credentials: { customModelEndpointApi: { id: '1', name: 'cred' } },
};

type Params = Record<string, unknown>;

const answer = (overrides: Record<string, unknown> = {}) => ({
	choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
	usage: { prompt_tokens: 11, completion_tokens: 7 },
	...overrides,
});

/** The body a gateway sends. `output_text` is the client's own and is never on the wire. */
const responsesAnswer = (overrides: Record<string, unknown> = {}) => ({
	id: 'resp_1',
	object: 'response',
	status: 'completed',
	output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello' }] }],
	usage: { input_tokens: 11, output_tokens: 7 },
	...overrides,
});

const RESPONSES = { apiFormat: 'responses', input: 'ask me' };

/** Built rather than written, so the node-param lint rule does not read it as a display name. */
const BLANK = ' '.repeat(1);

let create: ReturnType<typeof vi.fn>;
let responsesPost: ReturnType<typeof vi.fn>;

const contextWith = (params: Params = {}, items = 1) => {
	const ctx = createMockExecuteFunction<IExecuteFunctions>(
		{},
		nodeDef,
	) as Mocked<IExecuteFunctions>;

	ctx.getNode = vi.fn().mockReturnValue(nodeDef);
	ctx.getCredentials = vi.fn().mockResolvedValue({ url: 'https://gateway.example.com/v1' });
	ctx.getWorkflow = vi.fn().mockReturnValue({ id: 'wf-1', name: 'Nightly' });
	ctx.getExecutionId = vi.fn().mockReturnValue('exec-1');
	ctx.getExecutionCancelSignal = vi.fn().mockReturnValue(undefined);
	ctx.continueOnFail = vi.fn().mockReturnValue(false);
	ctx.getInputData = vi.fn().mockReturnValue(Array.from({ length: items }, () => ({ json: {} })));

	const given: Params = {
		model: 'gpt-4o',
		'messages.message': [{ role: 'user', content: 'hi' }],
		options: {},
		sendContextHeaders: false,
		...params,
	};
	ctx.getNodeParameter = vi
		.fn()
		.mockImplementation((name: string, _i: number, fallback: unknown) =>
			name in given ? given[name] : fallback,
		);

	return ctx;
};

const run = async (params: Params = {}, items = 1): Promise<INodeExecutionData[]> => {
	const result = await new CustomModelEndpoint().execute.call(contextWith(params, items));
	return result[0];
};

const sentResponsesBody = () => responsesPost.mock.calls[0][1].body;
const sentBody = () => create.mock.calls[0][0];
const sentOptions = () => create.mock.calls[0][1];
const transportOptions = (call: number) =>
	vi.mocked(createCustomModelEndpointConfig).mock.calls[call][2];
const transportHeaders = () => ({
	...transportOptions(0).contextHeaders,
	...transportOptions(0).userHeaders,
});

describe('CustomModelEndpoint', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		create = vi.fn().mockResolvedValue(answer());
		responsesPost = vi.fn().mockResolvedValue(responsesAnswer());
		// A constructor, not an arrow: the node calls `new OpenAI(...)`
		MockedOpenAI.mockImplementation(function () {
			return {
				chat: { completions: { create } },
				post: responsesPost,
			} as unknown as OpenAI;
		});
	});

	it('builds the client on the gateway base URL, with its own retries off', async () => {
		await run();

		expect(MockedOpenAI.mock.calls[0][0]).toMatchObject({
			baseURL: 'https://gateway.example.com/v1',
			// The transport owns retries, so the client must not add its own
			maxRetries: 0,
		});
	});

	it('sends the messages in order and drops rows with no content', async () => {
		await run({
			'messages.message': [
				{ role: 'system', content: 'be brief' },
				{ role: 'user', content: '' },
				{ role: 'user', content: 'hi' },
			],
		});

		expect(sentBody().messages).toEqual([
			{ role: 'system', content: 'be brief' },
			{ role: 'user', content: 'hi' },
		]);
	});

	it('refuses to call the gateway with nothing to say', async () => {
		await expect(run({ 'messages.message': [{ role: 'user', content: '' }] })).rejects.toThrow(
			'no message to send',
		);
		expect(create).not.toHaveBeenCalled();
	});

	it('maps the two token caps to their own fields', async () => {
		await run({ options: { maxTokens: 100, maxCompletionTokens: 50 } });

		expect(sentBody()).toMatchObject({ max_tokens: 100, max_completion_tokens: 50 });
	});

	it('treats the -1 token defaults as unset rather than a real limit', async () => {
		await run({ options: { maxTokens: -1, maxCompletionTokens: -1 } });

		expect(sentBody().max_tokens).toBeUndefined();
		expect(sentBody().max_completion_tokens).toBeUndefined();
	});

	it('splits stop sequences and trims them', async () => {
		await run({ options: { stop: 'END, STOP ' } });

		expect(sentBody().stop).toEqual(['END', 'STOP']);
	});

	it('merges Extra Body into the request', async () => {
		await run({ extraBody: '{"tools":[{"type":"function"}]}' });

		expect(sentBody().tools).toEqual([{ type: 'function' }]);
	});

	it('hands per-request headers to the transport, not to the request', async () => {
		await run({
			'headers.header': [
				{ name: 'x-tenant', value: 'acme' },
				{ name: BLANK, value: 'dropped' },
			],
		});

		// The transport layer is the one that beats a gateway header of the same name.
		// The real-transport test at the end of this file proves that precedence.
		expect(transportHeaders()).toEqual({ 'x-tenant': 'acme' });
		expect(sentOptions().headers).toBeUndefined();
	});

	it('sends the n8n context headers on the transport when the switch is on', async () => {
		await run({ sendContextHeaders: true });

		expect(transportHeaders()).toEqual({
			'x-n8n-workflow-id': 'wf-1',
			'x-n8n-workflow-name': 'Nightly',
			'x-n8n-execution-id': 'exec-1',
		});
	});

	it('sends none of them when the switch is off', async () => {
		await run({ sendContextHeaders: false });

		expect(transportHeaders()).toEqual({});
	});

	it('passes the execution cancel signal to the request', async () => {
		const signal = new AbortController().signal;
		const ctx = contextWith();
		ctx.getExecutionCancelSignal = vi.fn().mockReturnValue(signal);

		await new CustomModelEndpoint().execute.call(ctx);

		expect(sentOptions().signal).toBe(signal);
	});

	it('returns the answer, the reason it stopped and the raw response', async () => {
		const [item] = await run();

		expect(item.json).toMatchObject({ text: 'hello', finishReason: 'stop' });
		expect(item.json.response).toEqual(answer());
		expect(item.json).not.toHaveProperty('toolCalls');
		expect(item.pairedItem).toEqual({ item: 0 });
	});

	it('returns tool calls only when the model made one', async () => {
		const toolCalls = [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } }];
		create.mockResolvedValue(
			answer({
				choices: [
					{ message: { content: null, tool_calls: toolCalls }, finish_reason: 'tool_calls' },
				],
			}),
		);

		const [item] = await run();

		expect(item.json).toMatchObject({ text: '', finishReason: 'tool_calls', toolCalls });
	});

	it('reports token usage', async () => {
		await run();

		expect(accumulateTokenUsage).toHaveBeenCalledWith(expect.anything(), 11, 7);
	});

	it('reports nothing rather than NaN when the gateway sends a malformed usage block', async () => {
		create.mockResolvedValue(answer({ usage: { prompt_tokens: 'lots', completion_tokens: null } }));

		await run();

		expect(accumulateTokenUsage).not.toHaveBeenCalled();
	});

	it('gives each item its own headers, on its own transport', async () => {
		const ctx = contextWith({}, 2);
		ctx.getNodeParameter = vi
			.fn()
			.mockImplementation((name: string, i: number, fallback: unknown) => {
				// A name only item 0 sends, so a leak into item 1 cannot hide behind an overwrite
				if (name === 'headers.header') return i === 0 ? [{ name: 'x-first', value: 'set' }] : [];
				if (name === 'model') return 'gpt-4o';
				if (name === 'messages.message') return [{ role: 'user', content: 'hi' }];
				if (name === 'sendContextHeaders') return false;
				if (name === 'options') return {};
				return fallback;
			});

		await new CustomModelEndpoint().execute.call(ctx);

		// Each item gets its own transport, so the record it was built with is the record
		// it sends. A shared one leaks: the refresh path layers over its own copy, so a
		// header from an earlier item would survive into a later item's retry after a 401.
		const records = vi
			.mocked(createCustomModelEndpointConfig)
			.mock.calls.map((call) => ({ ...call[2].contextHeaders, ...call[2].userHeaders }));

		expect(records).toEqual([{ 'x-first': 'set' }, {}]);
	});

	it('builds one transport for each item', async () => {
		await run({}, 3);

		expect(MockedOpenAI).toHaveBeenCalledTimes(3);
		expect(create).toHaveBeenCalledTimes(3);
	});

	it('carries a failed item on when Continue On Fail is set, and keeps the pairing', async () => {
		create.mockRejectedValueOnce(new Error('gateway said no')).mockResolvedValue(answer());
		const ctx = contextWith({}, 2);
		ctx.continueOnFail = vi.fn().mockReturnValue(true);

		const [failed, succeeded] = (await new CustomModelEndpoint().execute.call(ctx))[0];

		expect(failed.json).toEqual({ error: 'gateway said no' });
		expect(failed.pairedItem).toEqual({ item: 0 });
		expect(succeeded.json).toMatchObject({ text: 'hello' });
	});

	// The shared token source reads the credential, so it has to be built inside the
	// per-item try, not before the loop where the throw would end the run
	it('carries a credential the run cannot use on as an error item', async () => {
		const ctx = contextWith({}, 2);
		ctx.getCredentials = vi.fn().mockResolvedValue({ url: 'my-gateway' });
		ctx.continueOnFail = vi.fn().mockReturnValue(true);

		const items = (await new CustomModelEndpoint().execute.call(ctx))[0];

		expect(items).toHaveLength(2);
		expect(items.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 1 }]);
		expect(String(items[0].json.error)).toContain('no usable Base URL');
	});

	it('sends the model and every sampling option the user set', async () => {
		await run({
			model: 'llama-3.1-70b',
			options: {
				frequencyPenalty: 0.4,
				presencePenalty: -0.2,
				temperature: 0.7,
				topP: 0.9,
				seed: 42,
			},
		});

		expect(sentBody()).toMatchObject({
			model: 'llama-3.1-70b',
			frequency_penalty: 0.4,
			presence_penalty: -0.2,
			temperature: 0.7,
			top_p: 0.9,
			seed: 42,
		});
	});

	it('gives the Timeout to the transport and to the client, so neither cuts the other short', async () => {
		await run({ options: { timeout: 900_000 } });

		expect(transportOptions(0).timeout).toBe(900_000);
		expect(MockedOpenAI.mock.calls[0][0]).toMatchObject({ timeout: 900_000 });
	});

	it('reads the Timeout and the context switch for each item, not once for the run', async () => {
		const ctx = contextWith({}, 2);
		ctx.getNodeParameter = vi
			.fn()
			.mockImplementation((name: string, i: number, fallback: unknown) => {
				if (name === 'options') return { timeout: (i + 1) * 1_000 };
				if (name === 'sendContextHeaders') return i === 1;
				if (name === 'model') return 'gpt-4o';
				if (name === 'messages.message') return [{ role: 'user', content: 'hi' }];
				if (name === 'headers.header') return [];
				return fallback;
			});

		await new CustomModelEndpoint().execute.call(ctx);

		expect([transportOptions(0).timeout, transportOptions(1).timeout]).toEqual([1_000, 2_000]);
		expect(transportOptions(0).contextHeaders).toEqual({});
		expect(transportOptions(1).contextHeaders).toMatchObject({ 'x-n8n-workflow-id': 'wf-1' });
	});

	it('refuses to stream on the Responses route too', async () => {
		await expect(run({ ...RESPONSES, extraBody: '{"stream":true}' })).rejects.toThrow(
			'This node cannot stream the answer',
		);
		expect(responsesPost).not.toHaveBeenCalled();
	});

	it('refuses to stream, naming the option to remove', async () => {
		const failure = await run({ extraBody: '{"stream":true}' }).catch(
			(error: NodeOperationError) => error,
		);

		// The catch unwraps an SDK error to its cause, so a hint the node wrote has to survive it
		expect(failure).toMatchObject({
			message: 'This node cannot stream the answer',
			description:
				'Remove "stream" from Extra Body. The node reads the whole answer before it passes the item on.',
			context: { itemIndex: 0 },
		});
		expect(create).not.toHaveBeenCalled();
	});

	it('gives the reason the transport stated, not the wrapper of the SDK', async () => {
		const blocked = Object.assign(new Error('Blocked by SSRF policy'), {
			description: 'Allow the host on the credential.',
		});
		create
			.mockResolvedValueOnce(answer())
			.mockRejectedValueOnce(Object.assign(new Error('Connection error.'), { cause: blocked }));

		const failure = await new CustomModelEndpoint().execute
			.call(contextWith({}, 2))
			.catch((error: NodeOperationError) => error);

		expect(failure).toMatchObject({
			message: 'Blocked by SSRF policy',
			description: 'Allow the host on the credential.',
			context: { itemIndex: 1 },
		});
	});

	describe('a connection that fails', () => {
		const coded = (message: string, code: string) => Object.assign(new Error(message), { code });
		// The OpenAI SDK wraps what undici throws, and undici wraps what Node throws
		const unreachable = (cause: Error) =>
			new Error('Connection error.', { cause: new TypeError('fetch failed', { cause }) });
		const refused = coded('connect ECONNREFUSED 127.0.0.1:1234', 'ECONNREFUSED');

		const REFUSED = 'The service refused the connection - perhaps it is offline';

		it.each([
			['a refused port', refused, REFUSED],
			[
				'localhost, where Node leaves the message empty',
				Object.assign(new AggregateError([refused], ''), { code: 'ECONNREFUSED' }),
				REFUSED,
			],
			[
				'a host that does not resolve',
				coded('getaddrinfo ENOTFOUND no-such-host.invalid', 'ENOTFOUND'),
				'The connection cannot be established, this usually occurs due to an incorrect host (domain) value',
			],
			[
				'a certificate the client does not trust',
				coded('self-signed certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT'),
				'self-signed certificate',
			],
		])(
			"names %s, not 'fetch failed', in the same words with Continue On Fail",
			async (_name, cause, expected) => {
				create.mockRejectedValueOnce(unreachable(cause));
				await expect(run()).rejects.toMatchObject({ message: expected });

				create.mockRejectedValueOnce(unreachable(cause));
				const ctx = contextWith();
				ctx.continueOnFail = vi.fn().mockReturnValue(true);

				const [item] = (await new CustomModelEndpoint().execute.call(ctx))[0];

				expect(item.json).toEqual({ error: expected });
			},
		);

		it('throws the reason in the words n8n uses for it', async () => {
			create.mockRejectedValueOnce(unreachable(refused));

			await expect(run()).rejects.toMatchObject({
				message: REFUSED,
				messages: ['connect ECONNREFUSED 127.0.0.1:1234'],
			});
		});
	});

	describe('the Responses format', () => {
		// The Messages field is hidden in this format, so a node saved in it holds none
		it('sends without the messages of the other format', async () => {
			await run({ ...RESPONSES, 'messages.message': [] });

			expect(sentResponsesBody()).toMatchObject({ input: 'ask me' });
		});

		it('calls the Responses route with the instruction and the input', async () => {
			await run({ ...RESPONSES, instructions: 'be brief' });

			expect(create).not.toHaveBeenCalled();
			expect(sentResponsesBody()).toMatchObject({ input: 'ask me', instructions: 'be brief' });
		});

		it('sends the model the user picked', async () => {
			await run({ ...RESPONSES, model: 'llama-3.1-70b' });

			expect(sentResponsesBody().model).toBe('llama-3.1-70b');
		});

		// Zero is a real setting on both of these, and the gateway default is not zero
		it('sends a temperature and a topP of zero rather than dropping them', async () => {
			await run({ ...RESPONSES, options: { temperature: 0, topP: 0 } });

			expect(sentResponsesBody()).toMatchObject({ temperature: 0, top_p: 0 });
		});

		it('treats a blank Previous Response ID as unset', async () => {
			await run({ ...RESPONSES, options: { previousResponseId: '' } });

			expect(sentResponsesBody()).not.toHaveProperty('previous_response_id');
		});

		it('leaves the instruction out when the user wrote none', async () => {
			await run(RESPONSES);

			expect(sentResponsesBody()).not.toHaveProperty('instructions');
		});

		it('sends a date in the Input field as a timestamp', async () => {
			await run({ ...RESPONSES, input: new Date('2026-01-02T03:04:05.000Z') });

			expect(sentResponsesBody()).toMatchObject({ input: '2026-01-02T03:04:05.000Z' });
		});

		it('refuses to call the gateway with no input', async () => {
			await expect(run({ ...RESPONSES, input: '   ' })).rejects.toThrow('no input to send');
			expect(responsesPost).not.toHaveBeenCalled();
		});

		it('maps every Responses option to its own field', async () => {
			await run({
				...RESPONSES,
				options: {
					maxOutputTokens: 256,
					temperature: 0.4,
					topP: 0.9,
					reasoningSummary: 'concise',
					storeResponse: false,
					truncation: 'auto',
					previousResponseId: 'resp_0',
					metadata: '{ "run": "nightly" }',
				},
			});

			expect(sentResponsesBody()).toMatchObject({
				max_output_tokens: 256,
				temperature: 0.4,
				top_p: 0.9,
				reasoning: { summary: 'concise' },
				store: false,
				truncation: 'auto',
				previous_response_id: 'resp_0',
				metadata: { run: 'nightly' },
			});
		});

		it('treats the -1 Max Output Tokens default as unset', async () => {
			await run({ ...RESPONSES, options: { maxOutputTokens: -1 } });

			expect(sentResponsesBody().max_output_tokens).toBeUndefined();
		});

		// The Chat Completions fields are hidden here, so a stale value must not ride along
		it('sends none of the Chat Completions fields', async () => {
			await run({
				...RESPONSES,
				options: { maxTokens: 50, seed: 1, stop: 'a,b', frequencyPenalty: 1 },
			});

			const body = sentResponsesBody() as Record<string, unknown>;
			for (const field of ['max_tokens', 'seed', 'stop', 'frequency_penalty', 'messages']) {
				expect(body).not.toHaveProperty(field);
			}
		});

		it('refuses a metadata value that is not text', async () => {
			await expect(run({ ...RESPONSES, options: { metadata: '{"n": 1}' } })).rejects.toThrow(
				'needs text for every value',
			);
		});

		// The field the message names is the field the user has to go and fix
		it('names the Metadata field when its JSON does not parse', async () => {
			await expect(run({ ...RESPONSES, options: { metadata: '{oops' } })).rejects.toThrow(
				'The value in the "Metadata" field is not valid JSON',
			);
		});

		it('passes the execution cancel signal to the Responses request', async () => {
			const signal = new AbortController().signal;
			const ctx = contextWith(RESPONSES);
			ctx.getExecutionCancelSignal = vi.fn().mockReturnValue(signal);

			await new CustomModelEndpoint().execute.call(ctx);

			expect(responsesPost.mock.calls[0][1].signal).toBe(signal);
		});

		it('treats a blank Metadata field as unset, as Extra Body does', async () => {
			await run({ ...RESPONSES, options: { metadata: '  \n ' } });

			expect(sentResponsesBody()).not.toHaveProperty('metadata');
		});

		it('returns the text it joined, the status and the raw response', async () => {
			const [item] = await run(RESPONSES);

			expect(item.json).toMatchObject({ text: 'hello', status: 'completed' });
			expect(item.json.response).toMatchObject({ id: 'resp_1' });
			expect(item.json).not.toHaveProperty('refusal');
		});

		it('returns the calls the model made, which ride beside the message', async () => {
			const custom = { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'ls' };
			const fn = { type: 'function_call', call_id: 'c2', name: 'lookup', arguments: '{}' };
			responsesPost.mockResolvedValue(responsesAnswer({ output: [custom, fn] }));

			const [item] = await run(RESPONSES);

			expect(item.json.toolCalls).toEqual([custom, fn]);
		});

		it('carries a refusal beside the text rather than as an empty answer', async () => {
			responsesPost.mockResolvedValue(
				responsesAnswer({
					output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot help' }] }],
				}),
			);

			const [item] = await run(RESPONSES);

			expect(item.json).toMatchObject({ text: '', refusal: 'I cannot help' });
		});

		// Responses counts input and output where Chat Completions counts prompt and completion
		it('reports token usage from the Responses counts', async () => {
			await run(RESPONSES);

			expect(accumulateTokenUsage).toHaveBeenCalledWith(expect.anything(), 11, 7);
		});

		it.each([
			['a bare string', 'upstream is down', 'upstream is down'],
			['an empty reason', { code: 'server_error', message: '' }, 'did not finish the answer'],
			['no error object, only the status', undefined, 'did not finish the answer'],
		])('fails the item on a stated failure given as %s', async (_case, error, expected) => {
			responsesPost.mockResolvedValue(responsesAnswer({ status: 'failed', error }));

			await expect(run(RESPONSES)).rejects.toThrow(expected);
		});

		// Truncation still returns the text the model did write
		it('passes an incomplete answer on with the text it carries', async () => {
			responsesPost.mockResolvedValue(
				responsesAnswer({
					status: 'incomplete',
					output: [{ type: 'message', content: [{ type: 'output_text', text: 'half' }] }],
				}),
			);

			const [item] = await run(RESPONSES);

			expect(item.json).toMatchObject({ text: 'half', status: 'incomplete' });
		});

		it('keeps a credential the gateway echoed out of the failure it reports', async () => {
			const key = 'sk-proj-A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';
			responsesPost.mockResolvedValue(
				responsesAnswer({
					status: `failed: ${key}`,
					error: { message: `Incorrect API key provided: ${key}` },
				}),
			);

			const failure = await run(RESPONSES).catch((error: NodeOperationError) => error);

			expect(
				`${(failure as Error).message} ${(failure as NodeOperationError).description}`,
			).not.toContain(key);
		});

		it('lets Extra Body win over the field it maps', async () => {
			await run({
				...RESPONSES,
				options: { temperature: 0.9 },
				extraBody: '{"temperature":0.2}',
			});

			expect(sentResponsesBody().temperature).toBe(0.2);
		});

		it('joins the text of every message item, not only the first', async () => {
			responsesPost.mockResolvedValue(
				responsesAnswer({
					output: [
						{ type: 'message', content: [{ type: 'output_text', text: 'half a ' }] },
						{ type: 'function_call', call_id: 'c1', name: 'lookup', arguments: '{}' },
						{ type: 'message', content: [{ type: 'output_text', text: 'sentence' }] },
					],
				}),
			);

			const [item] = await run(RESPONSES);

			expect(item.json.text).toBe('half a sentence');
		});

		it('joins the refusal of every message item, not only the first', async () => {
			responsesPost.mockResolvedValue(
				responsesAnswer({
					output: [
						{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot ' }] },
						{ type: 'message', content: [{ type: 'refusal', refusal: 'help with that' }] },
					],
				}),
			);

			const [item] = await run(RESPONSES);

			expect(item.json).toMatchObject({ text: '', refusal: 'I cannot help with that' });
		});

		// A gateway does not have to state a status, and the item keeps the field either way
		it('reports a null status when the gateway stated none', async () => {
			responsesPost.mockResolvedValue(
				responsesAnswer({ status: undefined, output: responsesAnswer().output }),
			);

			const [item] = await run(RESPONSES);

			expect(item.json.status).toBeNull();
		});

		// Half a usage block is still a cost the gateway billed
		it('counts the one token total a partial usage block carries', async () => {
			responsesPost.mockResolvedValue(responsesAnswer({ usage: { input_tokens: 11 } }));

			await run(RESPONSES);

			expect(accumulateTokenUsage).toHaveBeenCalledWith(expect.anything(), 11, 0);
		});

		it('joins the text parts with nothing between them', async () => {
			responsesPost.mockResolvedValue(
				responsesAnswer({
					output: [
						{
							type: 'message',
							content: [
								{ type: 'output_text', text: 'half a ' },
								{ type: 'output_text', text: 'sentence' },
							],
						},
					],
				}),
			);

			const [item] = await run(RESPONSES);

			expect(item.json.text).toBe('half a sentence');
		});

		it.each([null, undefined])('refuses to send %s in Input as the word itself', async (input) => {
			await expect(run({ ...RESPONSES, input })).rejects.toThrow('no input to send');
			expect(responsesPost).not.toHaveBeenCalled();
		});

		// The gateway billed for the attempt whatever it then stated
		it('counts the tokens of an answer the gateway states it did not finish', async () => {
			responsesPost.mockResolvedValue(
				responsesAnswer({ status: 'failed', error: { message: 'upstream is down' } }),
			);

			await expect(run(RESPONSES)).rejects.toThrow('upstream is down');
			expect(accumulateTokenUsage).toHaveBeenCalledWith(expect.anything(), 11, 7);
		});

		it('sends each item its own Input and Instructions, paired with its own item', async () => {
			const ctx = contextWith(RESPONSES, 3);
			const forItem = vi.mocked(ctx.getNodeParameter).getMockImplementation() as (
				name: string,
				itemIndex: number,
				fallback: unknown,
			) => unknown;
			ctx.getNodeParameter = vi
				.fn()
				.mockImplementation((name: string, itemIndex: number, fallback: unknown) =>
					name === 'input' || name === 'instructions'
						? `${name} ${itemIndex}`
						: forItem(name, itemIndex, fallback),
				);

			const items = (await new CustomModelEndpoint().execute.call(ctx))[0];

			expect(responsesPost.mock.calls.map((call) => call[1].body.input)).toEqual([
				'input 0',
				'input 1',
				'input 2',
			]);
			expect(responsesPost.mock.calls.map((call) => call[1].body.instructions)).toEqual([
				'instructions 0',
				'instructions 1',
				'instructions 2',
			]);
			expect(items.map((item) => item.pairedItem)).toEqual([{ item: 0 }, { item: 1 }, { item: 2 }]);
		});

		it('names the item the gateway failed on', async () => {
			responsesPost
				.mockResolvedValueOnce(responsesAnswer())
				.mockResolvedValueOnce({ object: 'response' });

			const failure = await new CustomModelEndpoint().execute
				.call(contextWith(RESPONSES, 3))
				.catch((error: NodeOperationError) => error);

			expect(failure).toMatchObject({
				message: 'The gateway did not answer with a response',
				context: { itemIndex: 1 },
			});
		});

		it('leaves the calls out of the item when the model made none', async () => {
			const [item] = await run(RESPONSES);

			expect(item.json).not.toHaveProperty('toolCalls');
		});

		it('leaves the reasoning summary out when the user chose none', async () => {
			await run(RESPONSES);

			expect(sentResponsesBody()).not.toHaveProperty('reasoning');
		});

		it('names the Instructions field when it holds an object', async () => {
			await expect(run({ ...RESPONSES, instructions: { tone: 'brief' } })).rejects.toThrow(
				'The "Instructions" field needs text',
			);
		});

		it('refuses an Input list that mixes text with an object', async () => {
			await expect(run({ ...RESPONSES, input: ['Summarise this:', { a: 1 }] })).rejects.toThrow(
				'The "Input" field needs text',
			);
			expect(responsesPost).not.toHaveBeenCalled();
		});

		it.each([
			['Extra Body', 'extraBody'],
			['Metadata', 'metadata'],
		])('reads %s given as an object by an expression', async (_case, field) => {
			const asObject = { tools: [] };
			await run(
				field === 'extraBody'
					? { ...RESPONSES, extraBody: asObject }
					: { ...RESPONSES, options: { metadata: { run: 'nightly' } } },
			);

			expect(sentResponsesBody()).toMatchObject(
				field === 'extraBody' ? { tools: [] } : { metadata: { run: 'nightly' } },
			);
		});

		it.each([
			['a list', '[1,2]', 'The value in the "Metadata" field must be a JSON object'],
			['a reserved key', '{"__proto__":{}}', 'The "Metadata" field cannot set "__proto__"'],
		])('names the Metadata field when it holds %s', async (_case, metadata, expected) => {
			await expect(run({ ...RESPONSES, options: { metadata } })).rejects.toThrow(expected);
		});

		it('names the Metadata key whose value is not text', async () => {
			const failure = await run({
				...RESPONSES,
				options: { metadata: '{"run":"nightly","attempt":3}' },
			}).catch((error: NodeOperationError) => error);

			expect((failure as NodeOperationError).description).toContain('"attempt" is not text');
		});

		it('merges Extra Body into the Responses request', async () => {
			await run({ ...RESPONSES, extraBody: '{"tools":[]}' });

			expect(sentResponsesBody()).toMatchObject({ tools: [] });
		});

		it.each([['a list of objects', [{ role: 'user' }], 'The "Input" field needs text']])(
			'refuses %s in Input',
			async (_case, input, expected) => {
				await expect(run({ ...RESPONSES, input })).rejects.toThrow(expected);
			},
		);

		it('sends a list of strings and a date as text', async () => {
			await run({ ...RESPONSES, input: ['one', 'two'] });

			expect(sentResponsesBody().input).toBe('one,two');
		});

		// The placeholder is read on each element, not on the joined line
		it('joins the text parts alone, not every part that carries text', async () => {
			responsesPost.mockResolvedValue(
				responsesAnswer({
					output: [
						{
							type: 'message',
							content: [
								{ type: 'reasoning_text', text: 'thinking' },
								{ type: 'output_text', text: 'hello' },
							],
						},
					],
				}),
			);

			const [item] = await run(RESPONSES);

			expect(item.json.text).toBe('hello');
		});

		it('sends a list of lines where one mentions [object Object]', async () => {
			await run({ ...RESPONSES, input: ['error: [object Object] here', 'retry'] });

			expect(sentResponsesBody().input).toBe('error: [object Object] here,retry');
		});

		it('sends prompt text that mentions [object Object]', async () => {
			await run({ ...RESPONSES, input: 'my console prints [object Object]' });

			expect(sentResponsesBody().input).toContain('[object Object]');
		});
	});

	// Every node saved before the field existed has no apiFormat at all
	it('calls Chat Completions when the format is not set', async () => {
		await run({ messages: { message: [{ role: 'user', content: 'hi' }] } });

		expect(create).toHaveBeenCalled();
		expect(responsesPost).not.toHaveBeenCalled();
	});

	// Both routes read the same gateway, so both take a 200 that carries an error
	it.each([
		['a bare string', 'model not found', 'model not found'],
		['a message that is not text', { message: { detail: 'quota' } }, 'did not finish the answer'],
	])('fails a Chat Completions item on a 200 error given as %s', async (_case, error, expected) => {
		create.mockResolvedValue({ error });

		await expect(run()).rejects.toThrow(expected);
	});

	it('counts the tokens of a Chat Completions answer the gateway states it did not finish', async () => {
		create.mockResolvedValue({
			error: { message: 'upstream is down' },
			usage: { prompt_tokens: 11, completion_tokens: 7 },
		});

		await expect(run()).rejects.toThrow('upstream is down');
		expect(accumulateTokenUsage).toHaveBeenCalledWith(expect.anything(), 11, 7);
	});

	it.each(['END,STOP', 'END, STOP'])(
		'splits Stop Sequences on the comma alone, given %s',
		async (stop) => {
			await run({ options: { stop } });

			expect(sentBody().stop).toEqual(['END', 'STOP']);
		},
	);

	it('sends each item its own message, model and extra body', async () => {
		const ctx = contextWith({}, 2);
		const forItem = vi.mocked(ctx.getNodeParameter).getMockImplementation() as (
			name: string,
			itemIndex: number,
			fallback: unknown,
		) => unknown;
		ctx.getNodeParameter = vi
			.fn()
			.mockImplementation((name: string, i: number, fallback: unknown) => {
				if (name === 'messages.message') return [{ role: 'user', content: `ask ${i}` }];
				if (name === 'model') return `model-${i}`;
				if (name === 'extraBody') return JSON.stringify({ tag: `item-${i}` });
				return forItem(name, i, fallback);
			});

		await new CustomModelEndpoint().execute.call(ctx);

		const sent = create.mock.calls.map((call) => call[0]);
		expect(sent.map((body) => body.messages[0].content)).toEqual(['ask 0', 'ask 1']);
		expect(sent.map((body) => body.model)).toEqual(['model-0', 'model-1']);
		expect(sent.map((body) => body.tag)).toEqual(['item-0', 'item-1']);
	});

	// Chat Completions sends no status, so naming one would send the user looking for it
	it.each([
		['stated none', undefined],
		['stated one that is not text', 500],
	])('names no status when the gateway %s', async (_case, status) => {
		create.mockResolvedValue({ error: 'model not found', status });

		const failure = await run().catch((error: NodeOperationError) => error);

		expect((failure as NodeOperationError).description).toBe(
			'The gateway answered with an error in place of an answer.',
		);
	});

	it('leaves the refusal key off a Chat Completions answer that is not one', async () => {
		const [item] = await run();

		expect(Object.keys(item.json)).not.toContain('refusal');
	});

	it('carries a Chat Completions refusal beside the text', async () => {
		create.mockResolvedValue(
			answer({ choices: [{ message: { content: '', refusal: 'no' }, finish_reason: 'stop' }] }),
		);

		const [item] = await run();

		expect(item.json).toMatchObject({ text: '', refusal: 'no' });
	});

	it('runs on an OpenAI credential as well as its own', async () => {
		const ctx = contextWith({});
		ctx.getNode = vi.fn().mockReturnValue({
			...nodeDef,
			parameters: { authentication: OPENAI_CREDENTIAL },
			credentials: { [OPENAI_CREDENTIAL]: { id: '2', name: 'openai' } },
		});
		ctx.getCredentials = vi.fn().mockResolvedValue({ apiKey: 'sk-test' });

		await new CustomModelEndpoint().execute.call(ctx);

		expect(ctx.getCredentials).toHaveBeenCalledWith(OPENAI_CREDENTIAL);
		expect(transportOptions(0).credentialType).toBe(OPENAI_CREDENTIAL);
	});

	it('lists itself with the other vendor nodes, so search finds it from any step', () => {
		expect(new CustomModelEndpoint().description.codex?.subcategories?.AI).toEqual([
			'Agents',
			'Miscellaneous',
			'Root Nodes',
		]);
	});

	// The n8n Assistant mocks this node and the workflow SDK types it from these files, and
	// nothing else compares them with a real run
	describe('output schemas', () => {
		type Schema = {
			type?: string | string[];
			required?: string[];
			properties: Record<string, Schema>;
		};

		const jsonType = (value: unknown) =>
			value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

		const expectDeclaredType = (value: unknown, schema: Schema) => {
			if (schema.type) expect([schema.type].flat()).toContain(jsonType(value));
		};

		it.each([
			{
				format: 'Chat Completions',
				params: {},
				bodies: [
					answer(),
					answer({
						choices: [
							{
								message: {
									content: null,
									tool_calls: [
										{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } },
									],
								},
								finish_reason: 'tool_calls',
							},
						],
					}),
					answer({
						choices: [{ message: { content: null, refusal: 'No.' }, finish_reason: null }],
						usage: null,
					}),
				],
			},
			{
				format: 'Responses',
				params: RESPONSES,
				bodies: [
					responsesAnswer(),
					responsesAnswer({
						output: [{ type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}' }],
					}),
					responsesAnswer({
						status: null,
						usage: null,
						output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }],
					}),
				],
			},
		])('emits $format items that its output schema describes', async ({ params, bodies }) => {
			const schema = loadOutputSchema({
				nodeDir: path.join(__dirname, '..'),
				version: 1,
				versionFallback: true,
				parameters: params,
				parameterDefaults: { apiFormat: CHAT_COMPLETIONS_FORMAT },
			}) as Schema;
			const client = params === RESPONSES ? responsesPost : create;
			const emitted = new Set<string>();

			for (const body of bodies) {
				client.mockResolvedValue(body);
				const [{ json: item }] = await run(params);

				expect(Object.keys(item)).toEqual(expect.arrayContaining(schema.required ?? []));
				for (const [key, value] of Object.entries(item)) {
					expect(schema.properties).toHaveProperty(key);
					expectDeclaredType(value, schema.properties[key]);
					emitted.add(key);
				}

				// The gateway's body passes through: it may add fields, and a listed one keeps its type
				const response = item.response as Record<string, unknown>;
				for (const [key, declared] of Object.entries(schema.properties.response.properties)) {
					if (key in response) expectDeclaredType(response[key], declared);
				}
			}

			// A field the node no longer sends would otherwise stay in the schema
			expect([...emitted].sort()).toEqual(Object.keys(schema.properties).sort());
		});
	});
});

const GATEWAY = 'https://gateway.example.com/v1';
const TOKEN_URL = 'https://gateway.example.com/oauth2/token';
const CHAT_URL = `${GATEWAY}/chat/completions`;
const RESPONSES_URL = `${GATEWAY}/responses`;

/**
 * Everything above mocks the transport away. This block runs the real one against a
 * stubbed fetch, so the headers it asserts are the headers that would go on the wire.
 */
describe('CustomModelEndpoint, through the real transport', () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		gateway.calls.length = 0;

		const actual = await vi.importActual<
			typeof import('@utils/custom-model-endpoint/gateway-config')
		>('@utils/custom-model-endpoint/gateway-config');
		vi.mocked(createCustomModelEndpointConfig).mockImplementation(
			actual.createCustomModelEndpointConfig,
		);

		const { OpenAI: RealOpenAI } = await vi.importActual<typeof import('openai')>('openai');
		MockedOpenAI.mockImplementation(function (options?: ConstructorParameters<typeof OpenAI>[0]) {
			return new RealOpenAI(options) as unknown as OpenAI;
		});
	});

	const contextSignedInWithOAuth2 = (items: number) => {
		const ctx = contextWith({}, items);

		ctx.getCredentials = vi.fn().mockResolvedValue({
			url: GATEWAY,
			authentication: 'oauth2',
			tokenUrl: TOKEN_URL,
			clientId: 'id',
			clientSecret: 'secret',
			gatewayHeaders: { headers: [{ name: 'x-item-1', value: 'from-the-credential' }] },
		});
		ctx.helpers = {
			getSecureEgressFilter: () => ({ validateUrl: async () => ({ ok: true }) }),
		} as unknown as IExecuteFunctions['helpers'];
		ctx.getNodeParameter = vi
			.fn()
			.mockImplementation((name: string, itemIndex: number, fallback: unknown) => {
				// A name of its own for each item, so a leak cannot hide behind an overwrite
				if (name === 'headers.header') return [{ name: `x-item-${itemIndex}`, value: 'set' }];
				if (name === 'model') return 'gpt-4o';
				if (name === 'messages.message') return [{ role: 'user', content: 'hi' }];
				if (name === 'sendContextHeaders') return false;
				return fallback;
			});

		return ctx;
	};

	/** The same signed-in context, pointed at the Responses route. */
	const respondingWithOAuth2 = (items: number) => {
		const ctx = contextSignedInWithOAuth2(items);
		const chatCompletions = vi.mocked(ctx.getNodeParameter).getMockImplementation() as (
			name: string,
			itemIndex: number,
			fallback: unknown,
		) => unknown;
		ctx.getNodeParameter = vi
			.fn()
			.mockImplementation((name: string, itemIndex: number, fallback: unknown) => {
				if (name === 'apiFormat') return 'responses';
				if (name === 'input') return 'ask me';
				return chatCompletions(name, itemIndex, fallback);
			});

		return ctx;
	};

	const servingResponses =
		(body: unknown, status = 200, contentType?: string) =>
		(url: string) =>
			url === TOKEN_URL
				? new Response(JSON.stringify({ access_token: 'token', expires_in: 3600 }), {
						status: 200,
						headers: { 'content-type': 'application/json' },
					})
				: new Response(typeof body === 'string' ? body : JSON.stringify(body), {
						status,
						headers: {
							'content-type':
								contentType ?? (typeof body === 'string' ? 'text/html' : 'application/json'),
						},
					});

	// Everything above drives a mocked SDK, which skips the pass the client makes over an
	// answer. These go through the real client, where the reading actually happens.
	it('posts the Responses body, with the login and the headers of the item', async () => {
		gateway.reply = servingResponses({
			object: 'response',
			status: 'completed',
			output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello' }] }],
		});

		const items = await new CustomModelEndpoint().execute.call(respondingWithOAuth2(1));

		const [call] = gateway.calls.filter((entry) => entry.url === RESPONSES_URL);
		expect(call).toBeDefined();
		expect(call.headers.get('authorization')).toBe('Bearer token');
		expect(call.headers.get('x-item-0')).toBe('set');
		expect(items[0][0].json).toMatchObject({ text: 'hello', status: 'completed' });
	});

	// Measured against the SDK: each of these either throws while it joins the text, or
	// resolves to something with no `output_text`, which is the mark of a real answer
	it.each([
		['an HTML page', '<html>nope</html>'],
		['an empty object', {}],
		['a bare array', []],
		['a response with no output', { object: 'response', status: 'completed' }],
		[
			'a message with no content',
			{ object: 'response', output: [{ type: 'message', content: null }] },
		],
		['an output item that is not an object', { object: 'response', output: [null] }],
		[
			'one readable output item and one that is not',
			{
				object: 'response',
				output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }] }, null],
			},
		],
		[
			'one readable content part and one that is not',
			{
				object: 'response',
				output: [{ type: 'message', content: [{ type: 'output_text', text: 'hi' }, null] }],
			},
		],
		[
			'a text part whose text is not text',
			{
				object: 'response',
				output: [{ type: 'message', content: [{ type: 'output_text', text: { value: 'hi' } }] }],
			},
		],
		[
			'a refusal part whose refusal is not text',
			{
				object: 'response',
				output: [{ type: 'message', content: [{ type: 'refusal', refusal: { code: 'policy' } }] }],
			},
		],
		[
			'a content part that is not an object',
			{ object: 'response', output: [{ type: 'message', content: [null] }] },
		],
	])('refuses a 200 carrying %s', async (_case, body) => {
		gateway.reply = servingResponses(body);

		const failure = await new CustomModelEndpoint().execute
			.call(respondingWithOAuth2(1))
			.catch((error: Error) => error);

		expect((failure as Error).message).toContain('did not answer with a response');
	});

	// The client joins the text only for a body that states `object: "response"`, so these
	// three shapes are the ones the node has to read for itself
	it('answers with the text when the gateway states no object', async () => {
		gateway.reply = servingResponses({
			id: 'resp_1',
			status: 'completed',
			output: [{ type: 'message', content: [{ type: 'output_text', text: 'hello' }] }],
			usage: { input_tokens: 11, output_tokens: 7 },
		});

		const items = await new CustomModelEndpoint().execute.call(respondingWithOAuth2(1));

		expect(items[0][0].json).toMatchObject({ text: 'hello', status: 'completed' });
		expect(accumulateTokenUsage).toHaveBeenCalledWith(expect.anything(), 11, 7);
	});

	it.each([
		['a bare error with no envelope', { error: { message: 'Insufficient credits' } }],
		[
			'a failure stated with no output list',
			{ object: 'response', status: 'failed', error: { message: 'Insufficient credits' } },
		],
	])('gives the reason the gateway stated in %s', async (_case, body) => {
		gateway.reply = servingResponses(body);

		const failure = await new CustomModelEndpoint().execute
			.call(respondingWithOAuth2(1))
			.catch((error: Error) => error);

		expect((failure as Error).message).toContain('Insufficient credits');
	});

	// undici states a dropped socket as a TypeError too, and that one keeps its own reason.
	// With no login the transport passes the body through, so the drop reaches the client.
	it('keeps the reason when the connection drops part-way through the answer', async () => {
		const ctx = respondingWithOAuth2(1);
		ctx.getCredentials = vi.fn().mockResolvedValue({ url: GATEWAY, authentication: 'none' });
		const withLogin = vi.mocked(ctx.getNodeParameter).getMockImplementation() as (
			name: string,
			itemIndex: number,
			fallback: unknown,
		) => unknown;
		ctx.getNodeParameter = vi
			.fn()
			.mockImplementation((name: string, itemIndex: number, fallback: unknown) =>
				name === 'headers.header' ? [] : withLogin(name, itemIndex, fallback),
			);

		gateway.reply = () =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('{"object":"res'));
						controller.error(
							new TypeError('terminated', { cause: new Error('other side closed') }),
						);
					},
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			);

		const failure = await new CustomModelEndpoint().execute
			.call(ctx)
			.catch((error: Error) => error);

		expect((failure as Error).message).not.toContain('did not answer with a response');
		expect((failure as Error).message).toContain('other side closed');
	});

	it('gives the reason the Responses route answered a 429 with', async () => {
		gateway.reply = servingResponses({ error: { message: 'Rate limit reached' } }, 429);

		const failure = await new CustomModelEndpoint().execute
			.call(respondingWithOAuth2(1))
			.catch((error: Error) => error);

		expect((failure as Error).message).toContain('Rate limit reached');
	});

	// A proxy answering an unknown route with 204 resolves to null, not to an object
	it('refuses a 204 that carries no body', async () => {
		gateway.reply = (url) =>
			url === TOKEN_URL
				? new Response(JSON.stringify({ access_token: 'token', expires_in: 3600 }), {
						status: 200,
						headers: { 'content-type': 'application/json' },
					})
				: new Response(null, { status: 204 });

		const failure = await new CustomModelEndpoint().execute
			.call(respondingWithOAuth2(1))
			.catch((error: Error) => error);

		expect((failure as Error).message).toContain('did not answer with a response');
	});

	// The table above resolves to something; an empty JSON body throws inside the client
	it('refuses a 200 carrying nothing at all', async () => {
		gateway.reply = servingResponses('', 200, 'application/json');

		const failure = await new CustomModelEndpoint().execute
			.call(respondingWithOAuth2(1))
			.catch((error: Error) => error);

		expect((failure as Error).message).toContain('did not answer with a response');
	});

	it.each([2, 5])('signs in one time for a run of %i items', async (items) => {
		gateway.reply = (url) =>
			new Response(
				JSON.stringify(url === TOKEN_URL ? { access_token: 'token', expires_in: 3600 } : answer()),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			);

		await new CustomModelEndpoint().execute.call(contextSignedInWithOAuth2(items));

		expect(gateway.calls.filter((call) => call.url === CHAT_URL)).toHaveLength(items);
		expect(gateway.calls.filter((call) => call.url === TOKEN_URL)).toHaveLength(1);
	});

	it("keeps an earlier item's header out of a later item's retry after a 401", async () => {
		let minted = 0;
		let attempts = 0;
		gateway.reply = (url) => {
			if (url === TOKEN_URL) {
				return new Response(JSON.stringify({ access_token: `token-${++minted}` }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				});
			}
			// Every first attempt expires, so each item runs the refresh and retries
			const expired = ++attempts % 2 === 1;
			return new Response(JSON.stringify(expired ? { message: 'expired' } : answer()), {
				status: expired ? 401 : 200,
				headers: { 'content-type': 'application/json' },
			});
		};

		await new CustomModelEndpoint().execute.call(contextSignedInWithOAuth2(2));

		const chat = gateway.calls.filter((call) => call.url === CHAT_URL);
		const retryOfLastItem = chat.at(-1)?.headers;

		expect(chat).toHaveLength(4);
		// 'set' rather than 'from-the-credential': the item's own header wins the same name
		expect(retryOfLastItem?.get('x-item-1')).toBe('set');
		expect(retryOfLastItem?.get('x-item-0')).toBeNull();
		expect(retryOfLastItem?.get('authorization')).toBe(`Bearer token-${minted}`);
	});
});
