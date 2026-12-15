import { openAiTokensUsageParser } from '@n8n/ai-utilities';
import { ChatOpenAI, ChatOpenAICompletions } from '@langchain/openai';
import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import {
	NodeHelpers,
	type INode,
	type INodeParameters,
	type INodeProperties,
	type ISupplyDataFunctions,
} from 'n8n-workflow';
import type { Mocked } from 'vitest';

import { LmChatCustomEndpoint } from '../LmChatCustomEndpoint.node';

import { createCustomModelEndpointConfig } from '@utils/custom-model-endpoint/gateway-config';

vi.mock('@langchain/openai');
vi.mock('@utils/custom-model-endpoint/gateway-config', async (importOriginal) => ({
	...(await importOriginal<typeof import('@utils/custom-model-endpoint/gateway-config')>()),
	createCustomModelEndpointConfig: vi.fn(() => ({
		configuration: { baseURL: 'https://gateway.example.com/v1', fetch: vi.fn() },
		endpoint: { baseUrl: 'https://gateway.example.com/v1', login: { type: 'none' } },
	})),
}));

const MockedChatOpenAI = vi.mocked(ChatOpenAI);
const MockedChatOpenAICompletions = vi.mocked(ChatOpenAICompletions);

const nodeDef: INode = {
	id: '1',
	name: 'Custom Endpoint Chat Model',
	typeVersion: 1,
	type: 'n8n-nodes-langchain.lmChatCustomEndpoint',
	position: [0, 0],
	parameters: {},
	credentials: { customModelEndpointApi: { id: '1', name: 'cred' } },
};

type Params = Record<string, unknown>;

const RESPONSES: Params = { apiFormat: 'responses' };

/** Built rather than written, so the node-param lint rule does not read it as a display name. */
const BLANK = ' '.repeat(2);

const contextWith = (params: Params = {}) => {
	const ctx = createMockExecuteFunction<ISupplyDataFunctions>(
		{},
		nodeDef,
	) as Mocked<ISupplyDataFunctions>;

	ctx.getNode = vi.fn().mockReturnValue(nodeDef);
	ctx.getCredentials = vi.fn().mockResolvedValue({ url: 'https://gateway.example.com/v1' });
	ctx.getWorkflow = vi.fn().mockReturnValue({ id: 'wf-1', name: 'Nightly' });
	ctx.getExecutionId = vi.fn().mockReturnValue('exec-1');
	const given: Params = { model: 'gpt-4o', options: {}, sendContextHeaders: false, ...params };
	ctx.getNodeParameter = vi
		.fn()
		.mockImplementation((name: string, _i: number, fallback: unknown) =>
			name in given ? given[name] : fallback,
		);

	return ctx;
};

const constructorArgs = () => {
	const args = (MockedChatOpenAICompletions.mock.calls[0] ?? MockedChatOpenAI.mock.calls[0])?.[0];
	if (!args) throw new Error('the chat client was never constructed');
	return args;
};
const configOptions = () => vi.mocked(createCustomModelEndpointConfig).mock.calls[0][2];

describe('LmChatCustomEndpoint', () => {
	let node: LmChatCustomEndpoint;

	beforeEach(() => {
		node = new LmChatCustomEndpoint();
		vi.clearAllMocks();
	});

	it('names the node so the AI Agent can find it', () => {
		expect(node.description).toMatchObject({
			name: 'lmChatCustomEndpoint',
			group: ['transform'],
			outputNames: ['Model'],
		});
	});

	it('wraps the model, so an empty tool-call content reaches the gateway as a string', async () => {
		const { response } = await node.supplyData.call(contextWith(), 0);

		// The wrapper patches in place and leaves this marker behind
		const marked = Object.getOwnPropertySymbols(response).some(
			(symbol) => symbol.description === 'wrappedChatModelMessageInput',
		);

		expect(marked).toBe(true);
	});

	it('passes the chosen model and the shared configuration to the client', async () => {
		await node.supplyData.call(contextWith({ model: 'llama-3.1-70b' }), 0);

		expect(constructorArgs()).toMatchObject({
			model: 'llama-3.1-70b',
			configuration: { baseURL: 'https://gateway.example.com/v1' },
		});
	});

	it('turns off strict tool calling, which the gateways this node targets reject', async () => {
		await node.supplyData.call(contextWith({}), 0);

		expect(constructorArgs()).toMatchObject({ supportsStrictToolCalling: false });
	});

	it('treats the -1 default of the token limit as unset rather than a real limit', async () => {
		await node.supplyData.call(contextWith({ options: { maxTokens: -1 } }), 0);

		expect(constructorArgs().maxTokens).toBeUndefined();
	});

	it('passes a real token limit through to the client', async () => {
		await node.supplyData.call(contextWith({ options: { maxTokens: 256 } }), 0);

		expect(constructorArgs()).toMatchObject({ maxTokens: 256 });
		expect(constructorArgs().modelKwargs).toBeUndefined();
	});

	it.each([
		['an object, as a whole-value expression resolves to', { reasoning_effort: 'high' }],
		['a JSON string, as the field is typed', '{"reasoning_effort":"high"}'],
	])('merges Extra Body given as %s', async (_name, extraBody) => {
		await node.supplyData.call(contextWith({ extraBody }), 0);

		expect(constructorArgs().modelKwargs).toMatchObject({ reasoning_effort: 'high' });
	});

	it.each([
		['not valid JSON', '{nope', 'not valid JSON'],
		['a JSON array rather than an object', '[1,2]', 'must be a JSON object'],
		['a reserved key', '{"__proto__":{}}', 'cannot set'],
	])('refuses Extra Body that is %s', async (_name, extraBody, expected) => {
		await expect(node.supplyData.call(contextWith({ extraBody }), 0)).rejects.toThrow(expected);
	});

	it('carries the seed through as a model kwarg', async () => {
		await node.supplyData.call(contextWith({ options: { seed: 7 } }), 0);

		expect(constructorArgs().modelKwargs).toEqual({ seed: 7 });
	});

	describe('the headers it asks the transport to send', () => {
		it.each<[string, Params, Record<string, string>]>([
			[
				'drops a row left without a name',
				{
					'headers.header': [
						{ name: BLANK, value: 'ignored' },
						{ name: 'X-Tenant', value: 'acme' },
					],
				},
				{ 'X-Tenant': 'acme' },
			],
			[
				'drops a row whose value is neither text nor a number',
				{ 'headers.header': [{ name: 'X-Tenant', value: { nested: true } }] },
				{},
			],
			[
				'names the workflow and the execution when the context headers are on',
				{ sendContextHeaders: true },
				{
					'x-n8n-workflow-id': 'wf-1',
					'x-n8n-workflow-name': 'Nightly',
					'x-n8n-execution-id': 'exec-1',
				},
			],
			['sends no context header when they are off', { sendContextHeaders: false }, {}],
			[
				'lets a header of the node override a context header',
				{
					sendContextHeaders: true,
					'headers.header': [{ name: 'x-n8n-workflow-name', value: 'Renamed' }],
				},
				{
					'x-n8n-workflow-id': 'wf-1',
					'x-n8n-workflow-name': 'Renamed',
					'x-n8n-execution-id': 'exec-1',
				},
			],
		])('%s', async (_name, params, expected) => {
			await node.supplyData.call(contextWith(params), 0);

			const { contextHeaders, userHeaders } = configOptions();
			expect({ ...contextHeaders, ...userHeaders }).toEqual(expected);
		});

		// Only what the user typed is a candidate secret. n8n's own context headers carry the
		// workflow name and the execution id, which an error is allowed to name.
		it('marks only the headers the user typed as secret', async () => {
			await node.supplyData.call(
				contextWith({
					sendContextHeaders: true,
					'headers.header': [{ name: 'x-api-key', value: 'typed-secret' }],
				}),
				0,
			);

			expect(configOptions().userHeaders).toEqual({ 'x-api-key': 'typed-secret' });
		});
	});

	it('gives the transport the timeout, so one request cannot hang the execution', async () => {
		await node.supplyData.call(contextWith({ options: { timeout: 5_000 } }), 0);

		expect(configOptions()).toMatchObject({ timeout: 5_000 });
		expect(constructorArgs()).toMatchObject({ timeout: 5_000 });
	});

	describe('the API format it calls', () => {
		it('offers both formats and leaves a saved node on Chat Completions', () => {
			const field = node.description.properties.find(({ name }) => name === 'apiFormat');

			expect(field).toMatchObject({
				type: 'options',
				default: 'chatCompletions',
				options: [
					{ name: 'Chat Completions', value: 'chatCompletions' },
					{ name: 'Responses', value: 'responses' },
				],
			});
		});

		it('keeps a model named after a Responses-preferring one on Chat Completions', async () => {
			await node.supplyData.call(contextWith({ model: 'codex-mini' }), 0);

			expect(MockedChatOpenAICompletions).toHaveBeenCalledTimes(1);
			expect(MockedChatOpenAI).not.toHaveBeenCalled();
		});

		it('asks the client for Responses, so the Agent can tell the two protocols apart', async () => {
			await node.supplyData.call(contextWith(RESPONSES), 0);

			expect(MockedChatOpenAICompletions).not.toHaveBeenCalled();
			expect(constructorArgs()).toMatchObject({ useResponsesApi: true });
		});

		it('uses the OpenAI usage parser so Responses usage is not estimated', async () => {
			await node.supplyData.call(contextWith(RESPONSES), 0);

			const callbacks = constructorArgs().callbacks as Array<{
				options?: { tokensUsageParser?: unknown };
			}>;
			expect(callbacks[0]?.options?.tokensUsageParser).toBe(openAiTokensUsageParser);
		});

		it.each([['chatCompletions'], ['responses']])(
			'reads the same credential and model on %s',
			async (apiFormat) => {
				await node.supplyData.call(contextWith({ apiFormat, model: 'llama-3.1-70b' }), 0);

				expect(constructorArgs()).toMatchObject({
					model: 'llama-3.1-70b',
					configuration: { baseURL: 'https://gateway.example.com/v1' },
				});
			},
		);

		it('leaves a Responses model unwrapped, as the message wrapper reshapes Chat Completions', async () => {
			const { response } = await node.supplyData.call(contextWith(RESPONSES), 0);

			const marked = Object.getOwnPropertySymbols(response).some(
				(symbol) => symbol.description === 'wrappedChatModelMessageInput',
			);

			expect(marked).toBe(false);
		});

		const chatCompletions = [
			'frequencyPenalty',
			'maxTokens',
			'maxRetries',
			'presencePenalty',
			'temperature',
			'seed',
			'stop',
			'timeout',
			'topP',
		];
		const responses = [
			'maxOutputTokens',
			'maxRetries',
			'reasoningSummary',
			'temperature',
			'storeResponse',
			'timeout',
			'topP',
			'truncation',
		];

		// The editor and the run fill in defaults first, so a node saved before API Format existed reads as Chat Completions
		it.each([
			['a node saved with no API Format', {}, chatCompletions],
			['Chat Completions', { apiFormat: 'chatCompletions' }, chatCompletions],
			['Responses', { apiFormat: 'responses' }, responses],
		])('lists and keeps every option of %s', (_name, saved, expected) => {
			const { description } = node;
			const offered = description.properties.find(({ name }) => name === 'options')
				?.options as INodeProperties[];
			const every = Object.fromEntries(offered.map(({ name, default: value }) => [name, value]));

			const parameters =
				NodeHelpers.getNodeParameters(
					description.properties,
					{ ...saved, options: every },
					true,
					false,
					nodeDef,
					description,
				) ?? {};
			const listed = offered
				.filter((option) =>
					NodeHelpers.displayParameterPath(
						{ parameters },
						option,
						'parameters.options',
						nodeDef,
						description,
					),
				)
				.map(({ name }) => name);

			expect(listed).toEqual(expected);
			expect(Object.keys(parameters.options as INodeParameters).sort()).toEqual(
				[...expected].sort(),
			);
		});
	});

	describe('the Responses options it sends', () => {
		it.each<[string, Params, Record<string, unknown>]>([
			[
				'the reasoning summary, nested as the API takes it',
				{ reasoningSummary: 'concise' },
				{ reasoning: { summary: 'concise' } },
			],
			[
				'the store flag, including when it is turned off',
				{ storeResponse: false },
				{ store: false },
			],
			['the truncation strategy', { truncation: 'disabled' }, { truncation: 'disabled' }],
		])('sends %s', async (_name, options, expected) => {
			await node.supplyData.call(contextWith({ ...RESPONSES, options }), 0);

			expect(constructorArgs().modelKwargs).toEqual(expected);
		});

		it('sends the Max Output Tokens field rather than the Chat Completions one', async () => {
			await node.supplyData.call(
				contextWith({ ...RESPONSES, options: { maxOutputTokens: 512, maxTokens: 256 } }),
				0,
			);

			expect(constructorArgs()).toMatchObject({ maxTokens: 512 });
		});

		it.each<[string, Params]>([
			['the seed', { seed: 7 }],
			['the frequency penalty', { frequencyPenalty: 1 }],
			['the presence penalty', { presencePenalty: 1 }],
			['the stop sequences', { stop: 'END' }],
		])('leaves out %s, which the hidden Chat Completions field holds', async (_name, options) => {
			await node.supplyData.call(contextWith({ ...RESPONSES, options }), 0);

			expect(constructorArgs().modelKwargs).toBeUndefined();
			expect(constructorArgs()).not.toHaveProperty('frequencyPenalty');
			expect(constructorArgs()).not.toHaveProperty('presencePenalty');
			expect(constructorArgs()).not.toHaveProperty('stop');
		});
	});
});

describe('the retry rule', () => {
	const onFailedAttempt = async () => {
		await new LmChatCustomEndpoint().supplyData.call(contextWith(), 0);
		const handler = constructorArgs().onFailedAttempt;
		if (!handler) throw new Error('no onFailedAttempt handler was passed');
		return handler;
	};

	it.each([408, 429, 500, 503])('tries %s again', async (status) => {
		const handler = await onFailedAttempt();

		expect(() => handler({ status } as never)).not.toThrow();
	});

	it.each([400, 401, 404, 422])('gives up on %s', async (status) => {
		const handler = await onFailedAttempt();

		expect(() => handler({ status } as never)).toThrow();
	});

	describe('the reason the OpenAI SDK hides behind "Connection error."', () => {
		const coded = (message: string, code: string) => Object.assign(new Error(message), { code });
		// The SDK wraps what undici throws, and undici wraps what Node throws
		const unreachable = (cause: Error) =>
			new Error('Connection error.', { cause: new TypeError('fetch failed', { cause }) });
		const refused = coded('connect ECONNREFUSED 127.0.0.1:1234', 'ECONNREFUSED');

		it.each([
			['a refused port', unreachable(refused), 'connect ECONNREFUSED 127.0.0.1:1234'],
			[
				'localhost, where Node leaves the message empty',
				unreachable(Object.assign(new AggregateError([refused], ''), { code: 'ECONNREFUSED' })),
				'ECONNREFUSED',
			],
			[
				'a host that does not resolve',
				unreachable(coded('getaddrinfo ENOTFOUND no-such-host.invalid', 'ENOTFOUND')),
				'getaddrinfo ENOTFOUND no-such-host.invalid',
			],
			[
				'a certificate the client does not trust',
				unreachable(coded('self-signed certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT')),
				'self-signed certificate',
			],
			[
				'a refused sign-in',
				new Error('Connection error.', {
					cause: new Error('Could not sign in to the gateway: Client authentication failed'),
				}),
				'Could not sign in to the gateway: Client authentication failed',
			],
		])('names %s', async (_name, error, expected) => {
			const handler = await onFailedAttempt();

			expect(() => handler(error as never)).not.toThrow();
			expect(error.message).toBe(expected);
		});
	});

	it('does not reach the Responses API for a model name that asks for it', async () => {
		await new LmChatCustomEndpoint().supplyData.call(contextWith({ model: 'codex-mini' }), 0);

		expect(MockedChatOpenAICompletions).toHaveBeenCalled();
	});
});
