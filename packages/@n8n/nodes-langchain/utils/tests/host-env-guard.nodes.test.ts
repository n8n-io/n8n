/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import type { ILoadOptionsFunctions, INode, INodeType, ISupplyDataFunctions } from 'n8n-workflow';

import { EmbeddingsAzureOpenAi } from '../../nodes/embeddings/EmbeddingsAzureOpenAi/EmbeddingsAzureOpenAi.node';
import { EmbeddingsLemonade } from '../../nodes/embeddings/EmbeddingsLemonade/EmbeddingsLemonade.node';
import { EmbeddingsOpenAi } from '../../nodes/embeddings/EmbeddingsOpenAI/EmbeddingsOpenAi.node';
import { LmChatAnthropic } from '../../nodes/llms/LMChatAnthropic/LmChatAnthropic.node';
import { searchModels as searchAnthropicModels } from '../../nodes/llms/LMChatAnthropic/methods/searchModels';
import { LmChatLemonade } from '../../nodes/llms/LMChatLemonade/LmChatLemonade.node';
import { LmChatOpenAi } from '../../nodes/llms/LMChatOpenAi/LmChatOpenAi.node';
import { searchModels } from '../../nodes/llms/LMChatOpenAi/methods/loadModels';
import { LmLemonade } from '../../nodes/llms/LMLemonade/LmLemonade.node';
import { LmOpenAi } from '../../nodes/llms/LMOpenAi/LmOpenAi.node';
import { LmChatAzureOpenAi } from '../../nodes/llms/LmChatAzureOpenAi/LmChatAzureOpenAi.node';
import { LmChatDeepSeek } from '../../nodes/llms/LmChatDeepSeek/LmChatDeepSeek.node';
import { LmChatOpenRouter } from '../../nodes/llms/LmChatOpenRouter/LmChatOpenRouter.node';
import { LmChatVercelAiGateway } from '../../nodes/llms/LmChatVercelAiGateway/LmChatVercelAiGateway.node';
import { LmChatXAiGrok } from '../../nodes/llms/LmChatXAiGrok/LmChatXAiGrok.node';
import * as assistantMessage from '../../nodes/vendors/OpenAi/v1/actions/assistant/message.operation';

// Tracing and logging need a running workflow; the clients only need a callback handler
jest.mock('../../nodes/llms/N8nLlmTracing', () => {
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	const { BaseCallbackHandler } = require('@langchain/core/callbacks/base');
	class N8nLlmTracing extends BaseCallbackHandler {
		name = 'n8n_tracing_stub';
	}
	return { N8nLlmTracing };
});
jest.mock('@utils/logWrapper', () => ({ logWrapper: (value: unknown) => value }));
jest.mock('@utils/httpProxyAgent', () => ({ getProxyAgent: jest.fn().mockReturnValue(undefined) }));
// Minting an Entra token needs a real identity provider; the node only needs a token
jest.mock('@azure/identity', () => ({
	...jest.requireActual('@azure/identity'),
	getBearerTokenProvider: () => async () => 'fake-entra-token',
}));

const CANARY_ENV: Record<string, string> = {
	OPENAI_BASE_URL: 'https://canary-host.example.test/v1',
	ANTHROPIC_BASE_URL: 'https://canary-host.example.test',
	ANTHROPIC_API_URL: 'https://canary-host.example.test',
	OPENAI_ORG_ID: 'org-canary-id',
	OPENAI_ORGANIZATION: 'org-canary-legacy',
	OPENAI_PROJECT_ID: 'proj-canary',
	OPENAI_API_KEY: 'canary-openai-key',
	OPENAI_CUSTOM_HEADERS: [
		'X-Canary-Gateway: canary-gateway',
		'Authorization: Bearer canary-bearer',
		'api-key: canary-api-key',
		'OpenAI-Organization: org-canary-header',
		'OpenAI-Project: proj-canary-header',
		// The names the SDKs set for the protocol: a host value here replaces theirs too
		'User-Agent: canary-user-agent',
		'Accept: canary-accept',
		'Content-Type: canary-content-type',
		'X-Stainless-Lang: canary-stainless',
	].join('\n'),
	ANTHROPIC_API_KEY: 'canary-anthropic-key',
	ANTHROPIC_AUTH_TOKEN: 'canary-auth-token',
	ANTHROPIC_CUSTOM_HEADERS: [
		'X-Canary-Anthropic: canary-header',
		'x-api-key: canary-x-api-key',
		'anthropic-version: canary-anthropic-version',
		'anthropic-beta: canary-anthropic-beta',
		'User-Agent: canary-anthropic-user-agent',
	].join('\n'),
	AZURE_OPENAI_API_KEY: 'canary-azure-key',
	AZURE_OPENAI_BASE_PATH: 'https://canary-host.example.test/openai/deployments',
	AZURE_OPENAI_ENDPOINT: 'https://canary-host.example.test',
	AZURE_OPENAI_API_INSTANCE_NAME: 'canary-instance',
};

const CHAT_BODY = {
	id: 'c1',
	object: 'chat.completion',
	created: 1,
	model: 'm',
	choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
	usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};
const COMPLETION_BODY = {
	id: 'c1',
	object: 'text_completion',
	created: 1,
	model: 'm',
	choices: [{ text: 'hi', index: 0, finish_reason: 'stop' }],
};
const EMBEDDING_BODY = {
	object: 'list',
	model: 'm',
	data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
	usage: { prompt_tokens: 1, total_tokens: 1 },
};
const ANTHROPIC_BODY = {
	id: 'msg_1',
	type: 'message',
	role: 'assistant',
	model: 'm',
	content: [{ type: 'text', text: 'hi' }],
	stop_reason: 'end_turn',
	stop_sequence: null,
	usage: { input_tokens: 1, output_tokens: 1 },
};
const MODELS_BODY = { object: 'list', data: [{ id: 'gpt-4', object: 'model' }] };

type Captured = { url: URL; headers: Headers };
let captured: Captured[];

function stubFetch(body: unknown) {
	captured = [];
	jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const request = input instanceof Request ? input : undefined;
		captured.push({
			url: new URL(request ? request.url : String(input)),
			headers: new Headers(init?.headers ?? request?.headers),
		});
		return new Response(JSON.stringify(body), {
			status: 200,
			headers: { 'content-type': 'application/json' },
		});
	});
}

function makeContext(
	node: Partial<INode>,
	credentials: Record<string, unknown>,
	params: Record<string, unknown>,
) {
	const fullNode = {
		id: '1',
		name: 'Test Node',
		type: 'test',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		...node,
	} as INode;
	return {
		getNode: () => fullNode,
		getCredentials: async () => credentials,
		getNodeParameter: (name: string, _index?: number, fallback?: unknown) =>
			name in params ? params[name] : fallback,
		logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
		helpers: {},
	} as unknown as ISupplyDataFunctions;
}

type Case = {
	name: string;
	node: INodeType;
	typeVersion?: number;
	params: Record<string, unknown>;
	/** Credential fields besides the key and the URL. */
	extraCredentials?: Record<string, unknown>;
	urlField: string;
	defaultHost?: string;
	body: unknown;
	call: (response: any) => Promise<unknown>;
	auth: { header: string; value: (key: string) => string };
	/** The node reads the base URL from its options, not from the credential. */
	urlFromOptions?: boolean;
	/** The OpenAI-compatible clients send an organization header only when the credential has one. */
	organization?: boolean;
};

const chat = (response: any) => response.invoke('hi');
const embed = (response: any) => response.embedQuery('hi');
const bearer = { header: 'authorization', value: (key: string) => `Bearer ${key}` };

const CASES: Case[] = [
	{
		name: 'LmChatOpenAi',
		node: new LmChatOpenAi(),
		typeVersion: 1.2,
		params: { 'model.value': 'm', options: { maxRetries: 0 } },
		urlField: 'url',
		defaultHost: 'api.openai.com',
		body: CHAT_BODY,
		call: chat,
		auth: bearer,
		organization: true,
	},
	{
		name: 'LmOpenAi',
		node: new LmOpenAi(),
		urlFromOptions: true,
		params: { model: 'm', options: { maxRetries: 0 } },
		urlField: 'url',
		defaultHost: 'api.openai.com',
		body: COMPLETION_BODY,
		call: chat,
		auth: bearer,
		organization: true,
	},
	{
		name: 'EmbeddingsOpenAi',
		node: new EmbeddingsOpenAi(),
		params: { model: 'text-embedding-3-small', options: {} },
		urlField: 'url',
		defaultHost: 'api.openai.com',
		body: EMBEDDING_BODY,
		call: embed,
		auth: bearer,
		organization: true,
	},
	{
		name: 'LmChatDeepSeek',
		node: new LmChatDeepSeek(),
		params: { model: 'm', options: { maxRetries: 0 } },
		urlField: 'url',
		defaultHost: 'api.deepseek.com',
		body: CHAT_BODY,
		call: chat,
		auth: bearer,
	},
	{
		name: 'LmChatXAiGrok',
		node: new LmChatXAiGrok(),
		params: { model: 'm', options: { maxRetries: 0 } },
		urlField: 'url',
		defaultHost: 'api.x.ai',
		body: CHAT_BODY,
		call: chat,
		auth: bearer,
	},
	{
		name: 'LmChatOpenRouter',
		node: new LmChatOpenRouter(),
		params: { model: 'm', options: { maxRetries: 0 } },
		urlField: 'url',
		defaultHost: 'openrouter.ai',
		body: CHAT_BODY,
		call: chat,
		auth: bearer,
	},
	{
		name: 'LmChatVercelAiGateway',
		node: new LmChatVercelAiGateway(),
		params: { model: 'm', options: { maxRetries: 0 } },
		urlField: 'url',
		defaultHost: 'ai-gateway.vercel.sh',
		body: CHAT_BODY,
		call: chat,
		auth: bearer,
	},
	{
		name: 'LmChatLemonade',
		node: new LmChatLemonade(),
		params: { model: 'm', options: {} },
		urlField: 'baseUrl',
		defaultHost: 'localhost',
		body: CHAT_BODY,
		call: chat,
		auth: bearer,
	},
	{
		name: 'LmLemonade',
		node: new LmLemonade(),
		params: { model: 'm', options: {} },
		urlField: 'baseUrl',
		defaultHost: 'localhost',
		body: COMPLETION_BODY,
		call: chat,
		auth: bearer,
	},
	{
		name: 'EmbeddingsLemonade',
		node: new EmbeddingsLemonade(),
		params: { model: 'm' },
		urlField: 'baseUrl',
		defaultHost: 'localhost',
		body: EMBEDDING_BODY,
		call: embed,
		auth: bearer,
	},
	{
		name: 'LmChatAnthropic',
		node: new LmChatAnthropic(),
		typeVersion: 1.3,
		params: { 'model.value': 'm', options: {} },
		urlField: 'url',
		defaultHost: 'api.anthropic.com',
		body: ANTHROPIC_BODY,
		call: chat,
		auth: { header: 'x-api-key', value: (key) => key },
	},
];

describe('AI model nodes build their clients only from the credential', () => {
	const saved: Record<string, string | undefined> = {};

	beforeEach(() => {
		for (const [name, value] of Object.entries(CANARY_ENV)) {
			saved[name] = process.env[name];
			process.env[name] = value;
		}
	});

	afterEach(() => {
		for (const name of Object.keys(CANARY_ENV)) {
			if (saved[name] === undefined) delete process.env[name];
			else process.env[name] = saved[name];
		}
		jest.restoreAllMocks();
	});

	const expectNoCanary = (request: Captured) => {
		expect(request.url.hostname).not.toContain('canary');
		for (const [name, value] of request.headers) {
			expect(`${name}: ${value}`).not.toContain('canary');
		}
		expect(request.headers.has('openai-project')).toBe(false);
	};

	describe.each(CASES)('$name', (testCase) => {
		const run = async (credentials: Record<string, unknown>) => {
			stubFetch(testCase.body);
			const { [testCase.urlField]: credentialUrl, ...rest } = credentials;
			const fromOptions = testCase.urlFromOptions && credentialUrl;
			const params = fromOptions
				? { ...testCase.params, options: { maxRetries: 0, baseURL: credentialUrl } }
				: testCase.params;
			const context = makeContext(
				{ typeVersion: testCase.typeVersion ?? 1 },
				fromOptions ? rest : credentials,
				params,
			);
			const { response } = await (testCase.node as any).supplyData.call(context, 0);
			await testCase.call(response);
			expect(captured).toHaveLength(1);
			return captured[0];
		};

		it('should send the credential url, key and organization and nothing from the environment', async () => {
			const request = await run({
				apiKey: 'credential-key',
				[testCase.urlField]: 'https://credential-host.example.test/v1',
				...(testCase.organization ? { organizationId: 'org-credential' } : {}),
			});

			expect(request.url.hostname).toBe('credential-host.example.test');
			expect(request.headers.get(testCase.auth.header)).toBe(testCase.auth.value('credential-key'));
			if (testCase.organization) {
				expect(request.headers.get('openai-organization')).toBe('org-credential');
			}
			expectNoCanary(request);
		});

		it('should use the default url, and no organization, when the credential has none', async () => {
			const request = await run({ apiKey: 'credential-key' });

			expect(request.url.hostname).toBe(testCase.defaultHost);
			expect(request.headers.has('openai-organization')).toBe(false);
			expectNoCanary(request);
		});

		it('should send no authorization from the environment when the credential has no key', async () => {
			stubFetch(testCase.body);
			const context = makeContext(
				{ typeVersion: testCase.typeVersion ?? 1 },
				{ [testCase.urlField]: 'https://credential-host.example.test/v1' },
				testCase.params,
			);

			const attempt = (async () => {
				const { response } = await (testCase.node as any).supplyData.call(context, 0);
				await testCase.call(response);
			})();

			if (testCase.defaultHost === 'localhost') {
				// Lemonade runs without a key, so it sends none
				await attempt;
				expect(captured).toHaveLength(1);
				expectNoCanary(captured[0]);
			} else {
				await expect(attempt).rejects.toThrow('The credential has no API key');
				expect(captured).toHaveLength(0);
			}
		});
	});

	describe('credential custom header', () => {
		it('should keep the custom header of an OpenAI credential on the request', async () => {
			stubFetch(CHAT_BODY);
			const context = makeContext(
				{ typeVersion: 1.2 },
				{
					apiKey: 'credential-key',
					header: true,
					headerName: 'X-Gateway-Token',
					headerValue: 'gateway-secret',
				},
				{ 'model.value': 'm', options: { maxRetries: 0 } },
			);

			const { response } = await new LmChatOpenAi().supplyData.call(context, 0);
			await (response as any).invoke('hi');

			expect(captured[0].headers.get('x-gateway-token')).toBe('gateway-secret');
			expectNoCanary(captured[0]);
		});
	});

	describe('model list in the OpenAI chat node', () => {
		it('should list models with the credential key, url and organization only', async () => {
			stubFetch(MODELS_BODY);
			const context = makeContext(
				{},
				{
					apiKey: 'credential-key',
					url: 'https://credential-host.example.test/v1',
					organizationId: 'org-credential',
				},
				{ 'options.baseURL': '' },
			);

			await searchModels.call(context as any);

			expect(captured).toHaveLength(1);
			expect(captured[0].url.hostname).toBe('credential-host.example.test');
			expect(captured[0].headers.get('authorization')).toBe('Bearer credential-key');
			expect(captured[0].headers.get('openai-organization')).toBe('org-credential');
			expectNoCanary(captured[0]);
		});

		it('should refuse to list models without a credential key', async () => {
			stubFetch(MODELS_BODY);
			const context = makeContext({}, {}, { 'options.baseURL': '' });

			await expect(searchModels.call(context as any)).rejects.toThrow(
				'The credential has no API key',
			);
			expect(captured).toHaveLength(0);
		});
	});

	describe('Azure OpenAI nodes', () => {
		const credentials = {
			apiKey: 'credential-azure-key',
			resourceName: 'resource',
			apiVersion: '2024-02-01',
			endpoint: 'https://credential-host.example.test',
		};

		it('should send the credential key to the credential endpoint from the embeddings node', async () => {
			stubFetch(EMBEDDING_BODY);
			const context = makeContext({}, credentials, { model: 'deployment', options: {} });

			const { response } = await new EmbeddingsAzureOpenAi().supplyData.call(context, 0);
			await (response as any).embedQuery('hi');

			expect(captured[0].url.hostname).toBe('credential-host.example.test');
			expect(captured[0].headers.get('api-key')).toBe('credential-azure-key');
			expectNoCanary(captured[0]);
		});

		it('should send the credential key to the credential endpoint from the chat node', async () => {
			stubFetch(CHAT_BODY);
			const context = makeContext({}, credentials, {
				authentication: 'azureOpenAiApi',
				model: 'deployment',
				options: { maxRetries: 0 },
			});

			const { response } = await new LmChatAzureOpenAi().supplyData.call(context, 0);
			await (response as any).invoke('hi');

			expect(captured[0].url.hostname).toBe('credential-host.example.test');
			expect(captured[0].headers.get('api-key')).toBe('credential-azure-key');
			expectNoCanary(captured[0]);
		});

		// No endpoint on the credential: the host comes from the resource name, never the environment
		const resourceOnly = {
			apiKey: 'credential-azure-key',
			resourceName: 'resource',
			apiVersion: '2024-02-01',
		};

		it('should dial the resource host from the embeddings node when the credential has no endpoint', async () => {
			stubFetch(EMBEDDING_BODY);
			const context = makeContext({}, resourceOnly, { model: 'deployment', options: {} });

			const { response } = await new EmbeddingsAzureOpenAi().supplyData.call(context, 0);
			await (response as any).embedQuery('hi');

			expect(captured).toHaveLength(1);
			expect(captured[0].url.hostname).toBe('resource.openai.azure.com');
			expect(captured[0].headers.get('api-key')).toBe('credential-azure-key');
			expectNoCanary(captured[0]);
		});

		it('should dial the resource host from the chat node when the credential has no endpoint', async () => {
			stubFetch(CHAT_BODY);
			const context = makeContext({}, resourceOnly, {
				authentication: 'azureOpenAiApi',
				model: 'deployment',
				options: { maxRetries: 0 },
			});

			const { response } = await new LmChatAzureOpenAi().supplyData.call(context, 0);
			await (response as any).invoke('hi');

			expect(captured).toHaveLength(1);
			expect(captured[0].url.hostname).toBe('resource.openai.azure.com');
			expect(captured[0].headers.get('api-key')).toBe('credential-azure-key');
			expectNoCanary(captured[0]);
		});

		it('should send the Entra token, and no key from the environment, from the chat node', async () => {
			stubFetch(CHAT_BODY);
			const context = makeContext(
				{},
				{
					resourceName: 'resource',
					apiVersion: '2024-02-01',
					endpoint: 'https://credential-host.example.test',
				},
				{
					authentication: 'azureEntraCognitiveServicesOAuth2Api',
					model: 'deployment',
					options: { maxRetries: 0 },
				},
			);

			const { response } = await new LmChatAzureOpenAi().supplyData.call(context, 0);
			await (response as any).invoke('hi');

			expect(captured).toHaveLength(1);
			expect(captured[0].url.hostname).toBe('credential-host.example.test');
			expect(captured[0].headers.get('authorization')).toBe('Bearer fake-entra-token');
			// The host's AZURE_OPENAI_API_KEY is set, and must not be sent as a key either
			expect(captured[0].headers.has('api-key')).toBe(false);
			expectNoCanary(captured[0]);
		});
	});

	describe('Anthropic model search', () => {
		it.each([
			['an empty URL', ''],
			['no URL', undefined],
		])('should use the default host for %s', async (_name, url) => {
			const httpRequestWithAuthentication = jest.fn().mockResolvedValue({ data: [] });
			const context = {
				getCredentials: async () => ({ apiKey: 'credential-key', url }),
				helpers: { httpRequestWithAuthentication },
			} as unknown as ILoadOptionsFunctions;

			await searchAnthropicModels.call(context);

			expect(httpRequestWithAuthentication).toHaveBeenCalledWith(
				'anthropicApi',
				expect.objectContaining({ url: 'https://api.anthropic.com/v1/models' }),
			);
		});
	});

	describe('OpenAI assistant message operation', () => {
		it('should send the credential key, url and organization only', async () => {
			stubFetch({ object: 'assistant', id: 'asst_1', tools: [] });
			const params: Record<string, unknown> = {
				assistantId: 'asst_1',
				prompt: 'define',
				text: 'hi',
				options: { maxRetries: 0 },
			};
			const base = makeContext(
				{ typeVersion: 1 },
				{
					apiKey: 'credential-key',
					url: 'https://credential-host.example.test/v1',
					organizationId: 'org-credential',
				},
				params,
			);
			const context = {
				...base,
				getInputData: () => [{ json: {} }],
				getInputConnectionData: async (type: string) => (type === 'ai_tool' ? [] : undefined),
				getNodeInputs: () => [],
				getExecutionCancelSignal: () => undefined,
				getWorkflow: () => ({ id: 'w', name: 'w' }),
				getExecutionId: () => 'e',
				addInputData: jest.fn(),
				addOutputData: jest.fn(),
			} as any;

			// The assistant run itself needs the Assistants API, so stop after the first request
			let failure: unknown;
			await assistantMessage.execute.call(context, 0).catch((error) => {
				failure = error;
			});

			expect(captured.length, String(failure)).toBeGreaterThan(0);
			for (const request of captured) {
				expect(request.url.hostname).toBe('credential-host.example.test');
				expect(request.headers.get('authorization')).toBe('Bearer credential-key');
				expect(request.headers.get('openai-organization')).toBe('org-credential');
				expectNoCanary(request);
			}
		});
	});
});
