// The Zep SDK does not load in Vitest without a mock
vi.mock('@langchain/community/vectorstores/zep', () => ({ ZepVectorStore: vi.fn() }));
vi.mock('@langchain/community/vectorstores/zep_cloud', () => ({ ZepCloudVectorStore: vi.fn() }));

// Entra ID token minting needs a real identity provider; the node only needs the token provider
const entra = vi.hoisted(() => ({ foundry: false }));
vi.mock('../../nodes/llms/LmChatAzureOpenAi/credentials/oauth2', () => ({
	setupOAuth2Authentication: async () => ({
		azureADTokenProvider: async () => 'fake-entra-token',
		azureOpenAIApiInstanceName: 'resource',
		azureOpenAIApiVersion: '2024-02-01',
		azureOpenAIEndpoint: 'https://gateway.example.test',
		...(entra.foundry ? { azureFoundryBaseURL: 'https://gateway.example.test/openai/v1' } : {}),
	}),
}));

import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import type { IExecuteFunctions, INode, INodeType, ISupplyDataFunctions } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { OpenAiAssistant } from '../../nodes/agents/OpenAiAssistant/OpenAiAssistant.node';
import { EmbeddingsAzureOpenAi } from '../../nodes/embeddings/EmbeddingsAzureOpenAi/EmbeddingsAzureOpenAi.node';
import { EmbeddingsLemonade } from '../../nodes/embeddings/EmbeddingsLemonade/EmbeddingsLemonade.node';
import { EmbeddingsOpenAi } from '../../nodes/embeddings/EmbeddingsOpenAI/EmbeddingsOpenAi.node';
import { LmChatAnthropic } from '../../nodes/llms/LMChatAnthropic/LmChatAnthropic.node';
import { LmChatLemonade } from '../../nodes/llms/LMChatLemonade/LmChatLemonade.node';
import { LmChatOpenAi } from '../../nodes/llms/LMChatOpenAi/LmChatOpenAi.node';
import { LmLemonade } from '../../nodes/llms/LMLemonade/LmLemonade.node';
import { LmOpenAi } from '../../nodes/llms/LMOpenAi/LmOpenAi.node';
import { LmChatAzureOpenAi } from '../../nodes/llms/LmChatAzureOpenAi/LmChatAzureOpenAi.node';
import { LmChatDeepSeek } from '../../nodes/llms/LmChatDeepSeek/LmChatDeepSeek.node';
import { LmChatOpenRouter } from '../../nodes/llms/LmChatOpenRouter/LmChatOpenRouter.node';
import { LmChatVercelAiGateway } from '../../nodes/llms/LmChatVercelAiGateway/LmChatVercelAiGateway.node';
import { LmChatXAiGrok } from '../../nodes/llms/LmChatXAiGrok/LmChatXAiGrok.node';
import * as assistantMessage from '../../nodes/vendors/OpenAi/v1/actions/assistant/message.operation';
import {
	getAnthropicClientIdentity,
	getOpenAiClientIdentity,
	organizationHeaders,
	withoutHostEnvHeaders,
} from '../host-env-guard';

const CANARY_ENV = {
	OPENAI_BASE_URL: 'https://fake-canary-host.example.test/v1',
	ANTHROPIC_BASE_URL: 'https://fake-canary-host.example.test',
	ANTHROPIC_API_URL: 'https://fake-canary-host.example.test',
	OPENAI_ORG_ID: 'org-fake-canary-id',
	OPENAI_ORGANIZATION: 'org-fake-canary-legacy',
	OPENAI_PROJECT_ID: 'proj-fake-canary',
	OPENAI_API_KEY: 'fake-canary-openai-key',
	// Includes the names the SDKs use for their own auth headers: the SDKs merge these after
	// the credential, so they would replace the credential value if nothing intervened.
	OPENAI_CUSTOM_HEADERS: [
		'X-Canary-Gateway: fake-canary-gateway',
		'CF-Access-Client-Secret: fake-canary-cf',
		'Authorization: Bearer fake-canary-bearer',
		'api-key: fake-canary-api-key',
		'x-api-key: fake-canary-x-api-key',
		'OpenAI-Organization: org-fake-canary-header',
		'OpenAI-Project: proj-fake-canary-header',
	].join('\n'),
	ANTHROPIC_API_KEY: 'fake-canary-anthropic-key',
	ANTHROPIC_AUTH_TOKEN: 'fake-canary-auth-token',
	ANTHROPIC_CUSTOM_HEADERS: [
		'X-Canary-Anthropic: fake-canary-anthropic-header',
		'x-api-key: fake-canary-anthropic-x-api-key',
		'Authorization: Bearer fake-canary-anthropic-bearer',
	].join('\n'),
};

type Captured = { url: string; headers: Headers };

/** Replaces the global fetch with a stub that records each request and answers with an empty object. */
function stubFetch(): Captured[] {
	const captured: Captured[] = [];
	vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = input instanceof Request ? input : undefined;
		captured.push({
			url: request ? request.url : String(input),
			headers: new Headers(init?.headers ?? request?.headers),
		});
		return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
	});
	return captured;
}

describe('withoutHostEnvHeaders', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	const run = async (
		init: RequestInit | undefined,
		credentialHeaders: Parameters<typeof withoutHostEnvHeaders>[1] = {},
	) => {
		const base = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
		);
		await withoutHostEnvHeaders(base, credentialHeaders)('https://example.test/v1', init);
		const seen = base.mock.calls[0][1]?.headers;
		return seen === undefined ? undefined : new Headers(seen);
	};

	it('should drop headers whose value is the one the custom headers variables supply', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-One: a\nx-two:  b \nnot a header line');
		vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', 'X-Three: c');

		const headers = await run({
			headers: { 'x-one': 'a', 'X-Two': 'b', 'X-Three': 'c', 'X-Other': 'd' },
		});

		expect([...headers!.keys()]).toEqual(['x-other']);
	});

	it('should keep protocol headers the SDK sets even when the environment repeats their value', async () => {
		vi.stubEnv(
			'OPENAI_CUSTOM_HEADERS',
			[
				'Content-Type: application/json',
				'Accept: application/json',
				'User-Agent: OpenAI/JS 1.0',
				'Content-Length: 2',
				'X-Stainless-Lang: js',
				'X-Host-Header: host-value',
			].join('\n'),
		);

		const headers = await run({
			headers: {
				'content-type': 'application/json',
				accept: 'application/json',
				'user-agent': 'OpenAI/JS 1.0',
				'content-length': '2',
				'x-stainless-lang': 'js',
				'x-host-header': 'host-value',
			},
		});

		expect([...headers!.keys()].sort()).toEqual([
			'accept',
			'content-length',
			'content-type',
			'user-agent',
			'x-stainless-lang',
		]);
	});

	it('should keep the Anthropic protocol headers when the environment repeats their value', async () => {
		vi.stubEnv(
			'ANTHROPIC_CUSTOM_HEADERS',
			'anthropic-version: 2023-06-01\nanthropic-beta: tools-2024\nX-Gateway-Secret: s',
		);

		const headers = await run({
			headers: {
				'anthropic-version': '2023-06-01',
				'anthropic-beta': 'tools-2024',
				'x-gateway-secret': 's',
			},
		});

		expect([...headers!.keys()].sort()).toEqual(['anthropic-beta', 'anthropic-version']);
	});

	it('should keep a header with the same name but another value', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-One: from-host');

		const headers = await run({ headers: [['X-One', 'explicit']] });

		expect(headers!.get('x-one')).toBe('explicit');
	});

	it.each(['Authorization', 'x-api-key', 'api-key'])(
		'should not drop a credential %s header when the environment names it too',
		async (name) => {
			vi.stubEnv('OPENAI_CUSTOM_HEADERS', `${name}: host-value`);
			vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', `${name}: host-value-2`);

			const headers = await run({ headers: { [name]: 'credential-value' } });

			expect(headers!.get(name)).toBe('credential-value');
		},
	);

	it('should put the credential value back where the environment value replaced it', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'Authorization: Bearer host-value');

		const headers = await run(
			{ headers: { Authorization: 'Bearer host-value', 'X-Other': '1' } },
			{ authorization: 'Bearer credential-value' },
		);

		expect(headers!.get('authorization')).toBe('Bearer credential-value');
		expect(headers!.get('x-other')).toBe('1');
	});

	it('should put the credential organization back where the environment value replaced it', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'OpenAI-Organization: org-host');

		const headers = await run(
			{ headers: { 'OpenAI-Organization': 'org-host' } },
			organizationHeaders(' org-credential '),
		);

		expect(headers!.get('openai-organization')).toBe('org-credential');
	});

	it('should send no organization when the credential has none and the environment sets one', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'OpenAI-Organization: org-host');

		const headers = await run(
			{ headers: { 'OpenAI-Organization': 'org-host' } },
			organizationHeaders(undefined),
		);

		expect(headers!.has('openai-organization')).toBe(false);
	});

	it('should resolve a credential value that is produced per request', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'Authorization: Bearer host-value');

		const headers = await run(
			{ headers: { Authorization: 'Bearer host-value' } },
			{ authorization: async () => 'Bearer minted' },
		);

		expect(headers!.get('authorization')).toBe('Bearer minted');
	});

	it('should send no header for a name the environment supplied when there is no credential value', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'Authorization: Bearer host-value');

		const headers = await run({ headers: { Authorization: 'Bearer host-value' } });

		expect(headers!.has('authorization')).toBe(false);
	});

	it('should not touch headers when the environment sets none', async () => {
		const headers = await run({ headers: { Authorization: 'Bearer credential-value' } });

		expect(headers!.get('authorization')).toBe('Bearer credential-value');
	});

	it('should read the variables when the request is made', async () => {
		const wrapped = withoutHostEnvHeaders(
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				return new Response(JSON.stringify([...new Headers(init?.headers).keys()]));
			}),
		);

		const before = await wrapped('https://example.test', { headers: { 'X-Late': 'v' } });
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Late: v');
		const after = await wrapped('https://example.test', { headers: { 'X-Late': 'v' } });

		expect(await before.json()).toEqual(['x-late']);
		expect(await after.json()).toEqual([]);
	});

	it('should drop empty organization and project headers only', async () => {
		const empty = await run({ headers: { 'OpenAI-Organization': '', 'OpenAI-Project': '' } });
		const set = await run({ headers: { 'OpenAI-Organization': 'org-1' } });

		expect([...empty!.keys()]).toEqual([]);
		expect(set!.get('openai-organization')).toBe('org-1');
	});

	it('should read headers from a Request input', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-One: a');
		const base = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
		);

		await withoutHostEnvHeaders(base)(
			new Request('https://example.test', { headers: { 'X-One': 'a', 'X-Keep': '2' } }),
		);

		expect([...new Headers(base.mock.calls[0][1]?.headers).keys()]).toEqual(['x-keep']);
	});

	it('should pass a request without headers through unchanged', async () => {
		const base = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
		);
		const init = { method: 'GET' };

		await withoutHostEnvHeaders(base)('https://example.test', init);

		expect(base).toHaveBeenCalledWith('https://example.test', init);
	});
});

describe('client identity options', () => {
	it('should use the credential organization and no project or admin key', () => {
		expect(getOpenAiClientIdentity(' org-1 ')).toEqual({
			organization: 'org-1',
			project: null,
			adminAPIKey: null,
		});
	});

	it('should use an empty organization when the credential has none', () => {
		expect(getOpenAiClientIdentity(undefined).organization).toBe('');
		expect(getOpenAiClientIdentity(42).organization).toBe('');
	});

	it('should set no bearer token for Anthropic', () => {
		expect(getAnthropicClientIdentity()).toEqual({ authToken: null });
	});
});

type Run = (ctx: ISupplyDataFunctions & IExecuteFunctions) => Promise<unknown>;

const SUPPLIED_KEY = 'fake-credential-key';
const MEMBER_HEADER = { name: 'X-Member-Header', value: 'member-value' };

/** Builds the model and sends one request, so the headers the client adds are observable. */
const supplyThen =
	(NodeClass: new () => INodeType, use: (response: any) => Promise<unknown>): Run =>
	async (ctx) => {
		const { response } = (await new NodeClass().supplyData!.call(ctx, 0)) as { response: unknown };
		// The stub answers with an empty object, so the SDK may reject it after the request went out
		await use(response).catch(() => undefined);
	};

const chat = (NodeClass: new () => INodeType) =>
	supplyThen(NodeClass, async (model) => await model.invoke('Hello'));
const embed = (NodeClass: new () => INodeType) =>
	supplyThen(NodeClass, async (model) => await model.embedQuery('Hello'));

const openAiCredentials = {
	apiKey: SUPPLIED_KEY,
	url: 'https://gateway.example.test/v1',
	organizationId: 'org-from-credential',
	header: true,
	headerName: MEMBER_HEADER.name,
	headerValue: MEMBER_HEADER.value,
};
const compatibleCredentials = { apiKey: SUPPLIED_KEY, url: 'https://gateway.example.test/v1' };

interface Case {
	name: string;
	run: Run;
	credentials: Record<string, unknown>;
	// Where the credential key is sent
	keyHeader: 'authorization' | 'x-api-key' | 'api-key';
	organization?: string;
	// The host the node dials, when that is not the one in the credential
	host?: string;
	memberHeader?: boolean;
	parameters?: Record<string, unknown>;
	typeVersion?: number;
}

const cases: Case[] = [
	{
		name: 'LmChatOpenAi',
		run: chat(LmChatOpenAi),
		credentials: openAiCredentials,
		keyHeader: 'authorization',
		organization: 'org-from-credential',
		memberHeader: true,
		typeVersion: 1.2,
		parameters: { 'model.value': 'test-model' },
	},
	{
		name: 'LmChatOpenAi (Responses API)',
		run: chat(LmChatOpenAi),
		credentials: openAiCredentials,
		keyHeader: 'authorization',
		organization: 'org-from-credential',
		memberHeader: true,
		typeVersion: 1.3,
		parameters: { 'model.value': 'test-model', responsesApiEnabled: true },
	},
	{
		name: 'LmChatOpenAi (credential without organization or URL)',
		run: chat(LmChatOpenAi),
		credentials: { apiKey: SUPPLIED_KEY },
		keyHeader: 'authorization',
		host: 'api.openai.com',
		typeVersion: 1.2,
		parameters: { 'model.value': 'test-model' },
	},
	{
		name: 'LmOpenAi',
		run: chat(LmOpenAi),
		credentials: openAiCredentials,
		keyHeader: 'authorization',
		organization: 'org-from-credential',
		memberHeader: true,
		parameters: { options: { baseURL: 'https://gateway.example.test/v1' } },
	},
	{
		name: 'EmbeddingsOpenAi',
		run: embed(EmbeddingsOpenAi),
		credentials: openAiCredentials,
		keyHeader: 'authorization',
		organization: 'org-from-credential',
		memberHeader: true,
	},
	{
		name: 'LmChatDeepSeek',
		run: chat(LmChatDeepSeek),
		credentials: compatibleCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatXAiGrok',
		run: chat(LmChatXAiGrok),
		credentials: compatibleCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatOpenRouter',
		run: chat(LmChatOpenRouter),
		credentials: compatibleCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatVercelAiGateway',
		run: chat(LmChatVercelAiGateway),
		credentials: compatibleCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatLemonade',
		run: chat(LmChatLemonade),
		credentials: { apiKey: SUPPLIED_KEY, baseUrl: 'https://gateway.example.test/v1' },
		keyHeader: 'authorization',
	},
	{
		name: 'LmLemonade',
		run: chat(LmLemonade),
		credentials: { apiKey: SUPPLIED_KEY, baseUrl: 'https://gateway.example.test/v1' },
		keyHeader: 'authorization',
	},
	{
		name: 'EmbeddingsLemonade',
		run: embed(EmbeddingsLemonade),
		credentials: { apiKey: SUPPLIED_KEY, baseUrl: 'https://gateway.example.test/v1' },
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatAzureOpenAi (classic)',
		run: chat(LmChatAzureOpenAi),
		credentials: {
			apiKey: SUPPLIED_KEY,
			resourceName: 'resource',
			apiVersion: '2024-02-01',
			endpoint: 'https://gateway.example.test',
			endpointType: 'classic',
		},
		keyHeader: 'api-key',
		typeVersion: 1.1,
		parameters: { authentication: 'azureOpenAiApi', model: 'deployment' },
	},
	{
		name: 'LmChatAzureOpenAi (Claude on Foundry)',
		run: chat(LmChatAzureOpenAi),
		credentials: {
			apiKey: SUPPLIED_KEY,
			endpointType: 'foundry',
			foundryEndpoint: 'https://gateway.example.test/openai/v1',
		},
		keyHeader: 'x-api-key',
		typeVersion: 1.1,
		parameters: { authentication: 'azureOpenAiApi', model: 'deployment', modelFamily: 'anthropic' },
	},
	{
		name: 'EmbeddingsAzureOpenAi (classic)',
		run: embed(EmbeddingsAzureOpenAi),
		credentials: {
			apiKey: SUPPLIED_KEY,
			resourceName: 'resource',
			apiVersion: '2024-02-01',
			endpoint: 'https://gateway.example.test',
			endpointType: 'classic',
		},
		keyHeader: 'api-key',
		parameters: { authentication: 'azureOpenAiApi', model: 'deployment' },
	},
	{
		name: 'LmChatAnthropic',
		run: chat(LmChatAnthropic),
		credentials: {
			apiKey: SUPPLIED_KEY,
			url: 'https://gateway.example.test',
			header: true,
			headerName: MEMBER_HEADER.name,
			headerValue: MEMBER_HEADER.value,
		},
		keyHeader: 'x-api-key',
		memberHeader: true,
		typeVersion: 1.3,
		parameters: { 'model.value': 'test-model' },
	},
	{
		name: 'OpenAI assistant message',
		run: async (ctx) => await assistantMessage.execute.call(ctx, 0).catch(() => undefined),
		credentials: openAiCredentials,
		keyHeader: 'authorization',
		organization: 'org-from-credential',
		memberHeader: true,
		typeVersion: 1.6,
		parameters: { assistantId: 'asst_1', text: 'Hello', memory: 'threadId', threadId: 'thread_1' },
	},
	{
		name: 'OpenAiAssistant',
		run: async (ctx) => await new OpenAiAssistant().execute.call(ctx).catch(() => undefined),
		credentials: openAiCredentials,
		keyHeader: 'authorization',
		host: 'api.openai.com',
		organization: 'org-from-credential',
		memberHeader: true,
		parameters: { assistantId: 'asst_1', text: 'Hello', agent: 'openAiAssistant' },
	},
];

const createContext = (testCase: Case) => {
	const node: INode = {
		id: '1',
		name: 'Node',
		type: 'test',
		typeVersion: testCase.typeVersion ?? 1,
		position: [0, 0],
		parameters: {},
	};
	const ctx = createMockExecuteFunction<ISupplyDataFunctions & IExecuteFunctions>({}, node);
	ctx.getNode = vi.fn().mockReturnValue(node);
	ctx.getCredentials = vi.fn().mockResolvedValue(testCase.credentials);
	ctx.getInputData = vi.fn().mockReturnValue([{ json: {} }]);
	ctx.continueOnFail = vi.fn().mockReturnValue(false);
	ctx.getInputConnectionData = vi.fn().mockResolvedValue(undefined);
	ctx.getExecutionId = vi.fn().mockReturnValue('1');
	ctx.getWorkflow = vi.fn().mockReturnValue({ id: 'workflow', name: 'Workflow' });
	ctx.getExecutionCancelSignal = vi.fn().mockReturnValue(new AbortController().signal);
	const parameters: Record<string, unknown> = {
		model: 'test-model',
		'model.value': 'test-model',
		text: 'Hello',
		...testCase.parameters,
	};
	ctx.getNodeParameter = vi
		.fn()
		.mockImplementation(
			(name: string, _i: number, fallback?: unknown) => parameters[name] ?? fallback ?? {},
		);
	ctx.logger = mock();
	ctx.helpers = mock<ISupplyDataFunctions['helpers']>({ getSecureEgressFilter: () => mock() });
	return ctx;
};

describe.each(cases)('$name', (testCase) => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it('should send only values from the credential when the host environment sets its own', async () => {
		for (const [name, value] of Object.entries(CANARY_ENV)) vi.stubEnv(name, value);
		const captured = stubFetch();

		await testCase.run(createContext(testCase));

		expect(captured.length).toBeGreaterThan(0);
		for (const { headers } of captured) {
			const everything = JSON.stringify([...headers.entries()]);
			expect(everything).not.toContain('canary');
			expect(headers.has('openai-project')).toBe(false);

			const organization = headers.get('openai-organization');
			expect(organization ?? undefined).toBe(testCase.organization);

			expect(JSON.stringify([...headers.entries()])).toContain(SUPPLIED_KEY);
			expect(headers.get(testCase.keyHeader)).toContain(SUPPLIED_KEY);
			if (testCase.memberHeader) expect(headers.get(MEMBER_HEADER.name)).toBe(MEMBER_HEADER.value);
		}
		for (const { url } of captured) {
			expect(new URL(url).hostname).toBe(testCase.host ?? 'gateway.example.test');
		}
	});
});

// Nodes whose credential can leave the URL empty, and the host they must then dial
const defaultEndpoints: Array<[string, string]> = [
	['LmChatOpenAi', 'api.openai.com'],
	['LmOpenAi', 'api.openai.com'],
	['EmbeddingsOpenAi', 'api.openai.com'],
	['LmChatDeepSeek', 'api.deepseek.com'],
	['LmChatXAiGrok', 'api.x.ai'],
	['LmChatOpenRouter', 'openrouter.ai'],
	['LmChatVercelAiGateway', 'ai-gateway.vercel.sh'],
	['LmChatLemonade', 'localhost'],
	['LmLemonade', 'localhost'],
	['EmbeddingsLemonade', 'localhost'],
	['LmChatAnthropic', 'api.anthropic.com'],
];

describe('default endpoint', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it.each(defaultEndpoints)(
		'%s should use its default endpoint when the credential has no URL',
		async (name, host) => {
			const base = cases.find((c) => c.name === name)!;
			const { url, baseUrl, ...credentials } = base.credentials;
			const testCase: Case = {
				...base,
				credentials,
				parameters: { ...base.parameters, ...(name === 'LmOpenAi' ? { options: {} } : {}) },
			};
			for (const [variable, value] of Object.entries(CANARY_ENV)) vi.stubEnv(variable, value);
			const captured = stubFetch();

			await testCase.run(createContext(testCase));

			expect(captured.length).toBeGreaterThan(0);
			for (const { url: requested } of captured) {
				expect(new URL(requested).hostname).toBe(host);
			}
		},
	);
});

describe('credential without an API key', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it.each([
		['LmChatLemonade', chat(LmChatLemonade)],
		['LmLemonade', chat(LmLemonade)],
		['EmbeddingsLemonade', embed(EmbeddingsLemonade)],
	])('%s should send no authorization when the host environment sets one', async (_name, run) => {
		for (const [name, value] of Object.entries(CANARY_ENV)) vi.stubEnv(name, value);
		const captured = stubFetch();
		const testCase: Case = {
			name: 'keyless',
			run,
			credentials: { baseUrl: 'https://gateway.example.test/v1' },
			keyHeader: 'authorization',
		};

		await run(createContext(testCase));

		expect(captured.length).toBeGreaterThan(0);
		for (const { headers } of captured) {
			expect(JSON.stringify([...headers.entries()])).not.toContain('canary');
			expect(headers.has('authorization')).toBe(false);
		}
	});
});

describe('Entra ID token with host headers that name the auth header', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it.each([
		['Claude on Foundry', true, 'authorization', LmChatAzureOpenAi, 'anthropic'],
		['classic endpoint', false, 'authorization', LmChatAzureOpenAi, 'openai'],
	])('%s should send the Entra token', async (_name, foundry, header, NodeClass, family) => {
		for (const [name, value] of Object.entries(CANARY_ENV)) vi.stubEnv(name, value);
		entra.foundry = foundry;
		const captured = stubFetch();
		const testCase: Case = {
			name: 'entra',
			run: chat(NodeClass),
			credentials: {},
			keyHeader: 'authorization',
			typeVersion: 1.1,
			parameters: {
				authentication: 'azureEntraCognitiveServicesOAuth2Api',
				model: 'deployment',
				modelFamily: family,
			},
		};

		await testCase.run(createContext(testCase));

		expect(captured.length).toBeGreaterThan(0);
		for (const { headers } of captured) {
			expect(JSON.stringify([...headers.entries()])).not.toContain('canary');
			expect(headers.get(header)).toBe('Bearer fake-entra-token');
		}
	});
});
