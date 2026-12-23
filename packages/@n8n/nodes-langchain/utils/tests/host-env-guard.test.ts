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

// The gateway transport sends through the proxy-aware fetch; route it to the stubbed global fetch
vi.mock('@n8n/ai-utilities', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/ai-utilities')>()),
	proxyFetch: async ({ input, init }: { input: RequestInfo | URL; init?: RequestInit }) =>
		await fetch(input, init),
}));

// Minting a service-principal token needs a real identity provider; the node only needs a token
vi.mock('@utils/databricks/token-provider', async (importOriginal) => ({
	...(await importOriginal<typeof import('@utils/databricks/token-provider')>()),
	getDatabricksTokenProvider: () => ({
		getToken: async () => 'fake-credential-key',
		expiredStatus: 403,
	}),
}));

// The embeddings node mints its own Entra token; the tests only need the token provider
vi.mock('@azure/identity', async (importOriginal) => ({
	...(await importOriginal<typeof import('@azure/identity')>()),
	getBearerTokenProvider: () => async () => 'fake-entra-token',
}));
vi.mock('../../nodes/llms/LmChatAzureOpenAi/credentials/N8nOAuth2TokenCredential', () => ({
	N8nOAuth2TokenCredential: class {
		async getDeploymentDetails() {
			return {
				resourceName: 'resource',
				apiVersion: '2024-02-01',
				endpoint: 'https://gateway.example.test',
				endpointType: 'classic',
			};
		}
	},
}));

import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import type {
	IExecuteFunctions,
	INode,
	INodeType,
	ILoadOptionsFunctions,
	ISupplyDataFunctions,
	NodeEgressFilter,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { OpenAiAssistant } from '../../nodes/agents/OpenAiAssistant/OpenAiAssistant.node';
import { EmbeddingsAzureOpenAi } from '../../nodes/embeddings/EmbeddingsAzureOpenAi/EmbeddingsAzureOpenAi.node';
import { EmbeddingsDatabricks } from '../../nodes/embeddings/EmbeddingsDatabricks/EmbeddingsDatabricks.node';
import { EmbeddingsLemonade } from '../../nodes/embeddings/EmbeddingsLemonade/EmbeddingsLemonade.node';
import { EmbeddingsNvidia } from '../../nodes/embeddings/EmbeddingsNvidia/EmbeddingsNvidia.node';
import { EmbeddingsOpenAi } from '../../nodes/embeddings/EmbeddingsOpenAI/EmbeddingsOpenAi.node';
import { LmChatAnthropic } from '../../nodes/llms/LMChatAnthropic/LmChatAnthropic.node';
import { LmChatLemonade } from '../../nodes/llms/LMChatLemonade/LmChatLemonade.node';
import { LmChatOpenAi } from '../../nodes/llms/LMChatOpenAi/LmChatOpenAi.node';
import { LmLemonade } from '../../nodes/llms/LMLemonade/LmLemonade.node';
import { LmOpenAi } from '../../nodes/llms/LMOpenAi/LmOpenAi.node';
import { LmChatAzureOpenAi } from '../../nodes/llms/LmChatAzureOpenAi/LmChatAzureOpenAi.node';
import { LmChatAlibabaCloud } from '../../nodes/llms/LmChatAlibabaCloud/LmChatAlibabaCloud.node';
import { LmChatCustomEndpoint } from '../../nodes/llms/LmChatCustomEndpoint/LmChatCustomEndpoint.node';
import { LmChatDatabricks } from '../../nodes/llms/LmChatDatabricks/LmChatDatabricks.node';
import { LmChatDeepSeek } from '../../nodes/llms/LmChatDeepSeek/LmChatDeepSeek.node';
import { LmChatMinimax } from '../../nodes/llms/LmChatMinimax/LmChatMinimax.node';
import { LmChatMoonshot } from '../../nodes/llms/LmChatMoonshot/LmChatMoonshot.node';
import { LmChatNvidia } from '../../nodes/llms/LmChatNvidia/LmChatNvidia.node';
import { LmChatOpenRouter } from '../../nodes/llms/LmChatOpenRouter/LmChatOpenRouter.node';
import { LmChatVercelAiGateway } from '../../nodes/llms/LmChatVercelAiGateway/LmChatVercelAiGateway.node';
import { LmChatXAiGrok } from '../../nodes/llms/LmChatXAiGrok/LmChatXAiGrok.node';
import { searchModels as searchAnthropicModels } from '../../nodes/llms/LMChatAnthropic/methods/searchModels';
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
		// The names the SDKs set for the protocol: a host value here replaces theirs too
		'User-Agent: fake-canary-user-agent',
		'Accept: fake-canary-accept',
		'Content-Type: fake-canary-content-type',
		'X-Stainless-Lang: fake-canary-stainless',
	].join('\n'),
	AZURE_OPENAI_API_KEY: 'fake-canary-azure-key',
	AZURE_OPENAI_BASE_PATH: 'https://fake-canary-host.example.test/openai/deployments',
	AZURE_OPENAI_ENDPOINT: 'https://fake-canary-host.example.test',
	AZURE_OPENAI_API_INSTANCE_NAME: 'fake-canary-instance',
	ANTHROPIC_API_KEY: 'fake-canary-anthropic-key',
	ANTHROPIC_AUTH_TOKEN: 'fake-canary-auth-token',
	ANTHROPIC_CUSTOM_HEADERS: [
		'X-Canary-Anthropic: fake-canary-anthropic-header',
		'x-api-key: fake-canary-anthropic-x-api-key',
		'Authorization: Bearer fake-canary-anthropic-bearer',
		'anthropic-version: fake-canary-anthropic-version',
		'anthropic-beta: fake-canary-anthropic-beta',
		'User-Agent: fake-canary-anthropic-user-agent',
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

	it('should not forward a host value under a protocol header name, and keep the request usable', async () => {
		vi.stubEnv(
			'OPENAI_CUSTOM_HEADERS',
			[
				'Content-Type: CANARY-CT',
				'Accept: CANARY-ACCEPT',
				'User-Agent: CANARY-UA',
				'Content-Length: 99',
				'X-Stainless-Lang: CANARY-SL',
				'X-Host-Header: host-value',
			].join('\n'),
		);
		vi.stubEnv(
			'ANTHROPIC_CUSTOM_HEADERS',
			'anthropic-version: CANARY-AV\nanthropic-beta: CANARY-AB',
		);

		const headers = await run({
			headers: {
				'content-type': 'CANARY-CT',
				accept: 'CANARY-ACCEPT',
				'user-agent': 'CANARY-UA',
				'content-length': '99',
				'x-stainless-lang': 'CANARY-SL',
				'x-host-header': 'host-value',
				'anthropic-version': 'CANARY-AV',
				'anthropic-beta': 'CANARY-AB',
			},
		});

		expect(Object.fromEntries(headers!.entries())).toEqual({
			'content-type': 'application/json',
			accept: 'application/json',
			'user-agent': 'n8n',
			'anthropic-version': '2023-06-01',
		});
	});

	it('should keep a protocol header whose value the SDK set itself', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'User-Agent: CANARY-UA');

		const headers = await run({
			headers: { 'user-agent': 'OpenAI/JS 1.0', 'x-stainless-lang': 'js' },
		});

		expect(headers!.get('user-agent')).toBe('OpenAI/JS 1.0');
		expect(headers!.get('x-stainless-lang')).toBe('js');
	});

	it('should drop a header whose values were joined from names that differ in case', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-One: a\nx-one: b');

		const headers = await run({ headers: { 'x-one': 'a, b', 'X-Keep': 'a' } });

		expect([...headers!.keys()]).toEqual(['x-keep']);
	});

	it('should drop a joined header whose environment entry holds a comma itself', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-Route: east, west\nx-route: backup');

		const headers = await run({ headers: { 'x-route': 'east, west, backup', 'X-Keep': '1' } });

		expect([...headers!.keys()]).toEqual(['x-keep']);
	});

	it('should keep a joined header when one of its values is not from the environment', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'X-One: a');

		const headers = await run({ headers: { 'x-one': 'a, explicit' } });

		expect(headers!.get('x-one')).toBe('a, explicit');
	});

	it('should read the credential headers from a function only when one has to be put back', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'Authorization: Bearer host-value');
		const read = vi.fn(async () => 'Bearer credential-value');
		const base = vi.fn(
			async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}'),
		);

		await withoutHostEnvHeaders(base, { authorization: read })('https://example.test', {
			headers: { 'X-Other': '1' },
		});
		expect(read).not.toHaveBeenCalled();

		await withoutHostEnvHeaders(base, { authorization: read })('https://example.test', {
			headers: { Authorization: 'Bearer host-value' },
		});
		expect(new Headers(base.mock.calls[1][1]?.headers).get('authorization')).toBe(
			'Bearer credential-value',
		);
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
const databricksCredentials = {
	host: 'https://gateway.example.test',
	grantType: 'clientCredentials',
	clientId: 'client',
	clientSecret: 'secret',
	allowedHttpRequestDomains: 'all',
};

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
	// Set on the node itself, for nodes that pick their credential type from it
	nodeParameters?: Record<string, unknown>;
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
		// No endpoint on the credential: the host comes from the resource name
		name: 'LmChatAzureOpenAi (classic, resource name only)',
		run: chat(LmChatAzureOpenAi),
		credentials: {
			apiKey: SUPPLIED_KEY,
			resourceName: 'resource',
			apiVersion: '2024-02-01',
			endpointType: 'classic',
		},
		keyHeader: 'api-key',
		host: 'resource.openai.azure.com',
		typeVersion: 1.1,
		parameters: { authentication: 'azureOpenAiApi', model: 'deployment' },
	},
	{
		name: 'EmbeddingsAzureOpenAi (classic, resource name only)',
		run: embed(EmbeddingsAzureOpenAi),
		credentials: {
			apiKey: SUPPLIED_KEY,
			resourceName: 'resource',
			apiVersion: '2024-02-01',
			endpointType: 'classic',
		},
		keyHeader: 'api-key',
		host: 'resource.openai.azure.com',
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
		name: 'LmChatAzureOpenAi (Foundry, OpenAI)',
		run: chat(LmChatAzureOpenAi),
		credentials: {
			apiKey: SUPPLIED_KEY,
			endpointType: 'foundry',
			foundryEndpoint: 'https://gateway.example.test/openai/v1',
		},
		keyHeader: 'authorization',
		typeVersion: 1.1,
		parameters: { authentication: 'azureOpenAiApi', model: 'deployment', modelFamily: 'openai' },
	},
	{
		name: 'EmbeddingsAzureOpenAi (Foundry)',
		run: embed(EmbeddingsAzureOpenAi),
		credentials: {
			apiKey: SUPPLIED_KEY,
			endpointType: 'foundry',
			foundryEndpoint: 'https://gateway.example.test/openai/v1',
		},
		keyHeader: 'authorization',
		parameters: { authentication: 'azureOpenAiApi', model: 'deployment' },
	},
	{
		name: 'LmChatMoonshot',
		run: chat(LmChatMoonshot),
		credentials: compatibleCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatMinimax',
		run: chat(LmChatMinimax),
		credentials: compatibleCredentials,
		keyHeader: 'authorization',
	},
	{
		// No URL on the credential: the default host follows its region
		name: 'LmChatMinimax (China region, no URL)',
		run: chat(LmChatMinimax),
		credentials: { apiKey: SUPPLIED_KEY, region: 'china' },
		keyHeader: 'authorization',
		host: 'api.minimaxi.com',
	},
	{
		name: 'LmChatAlibabaCloud',
		run: chat(LmChatAlibabaCloud),
		credentials: { apiKey: SUPPLIED_KEY, url: 'https://gateway.example.test' },
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatNvidia',
		run: chat(LmChatNvidia),
		credentials: compatibleCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'EmbeddingsNvidia',
		run: embed(EmbeddingsNvidia),
		credentials: compatibleCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatDatabricks',
		run: chat(LmChatDatabricks),
		credentials: databricksCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'EmbeddingsDatabricks',
		run: embed(EmbeddingsDatabricks),
		credentials: databricksCredentials,
		keyHeader: 'authorization',
	},
	{
		name: 'LmChatCustomEndpoint',
		run: chat(LmChatCustomEndpoint),
		credentials: {
			url: 'https://gateway.example.test/v1',
			authentication: 'bearer',
			apiKey: SUPPLIED_KEY,
			allowedHttpRequestDomains: 'all',
		},
		keyHeader: 'authorization',
		nodeParameters: { authentication: 'customModelEndpointApi' },
	},
	{
		name: 'LmChatCustomEndpoint (OpenAI credential)',
		run: chat(LmChatCustomEndpoint),
		credentials: { ...openAiCredentials, allowedHttpRequestDomains: 'all' },
		keyHeader: 'authorization',
		organization: 'org-from-credential',
		memberHeader: true,
		nodeParameters: { authentication: 'openAiApi' },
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
		parameters: (testCase.nodeParameters ?? {}) as INode['parameters'],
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
	const egressFilter = mock<NodeEgressFilter>({ validateUrl: async () => ({ ok: true }) as never });
	ctx.helpers = mock<ISupplyDataFunctions['helpers']>({
		getSecureEgressFilter: () => egressFilter,
	});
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
	['LmChatMoonshot', 'api.moonshot.ai'],
	['LmChatMinimax', 'api.minimax.io'],
	['LmChatNvidia', 'integrate.api.nvidia.com'],
	['EmbeddingsNvidia', 'integrate.api.nvidia.com'],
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
		['Claude on Foundry', true, 'authorization', chat(LmChatAzureOpenAi), 'anthropic'],
		['Foundry OpenAI', true, 'authorization', chat(LmChatAzureOpenAi), 'openai'],
		['classic endpoint', false, 'authorization', chat(LmChatAzureOpenAi), 'openai'],
		['classic embeddings', false, 'authorization', embed(EmbeddingsAzureOpenAi), 'openai'],
	])('%s should send the Entra token', async (_name, foundry, header, run, family) => {
		for (const [name, value] of Object.entries(CANARY_ENV)) vi.stubEnv(name, value);
		entra.foundry = foundry;
		const captured = stubFetch();
		const testCase: Case = {
			name: 'entra',
			run,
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
		for (const { headers, url } of captured) {
			expect(JSON.stringify([...headers.entries()])).not.toContain('canary');
			expect(new URL(url).hostname).toBe('gateway.example.test');
			expect(headers.get(header)).toBe('Bearer fake-entra-token');
			// The host's AZURE_OPENAI_API_KEY is set, and must not be sent as a key either
			expect(headers.has('api-key')).toBe(false);
		}
	});
});

describe('Anthropic model search', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it.each([
		['an empty URL', ''],
		['no URL', undefined],
	])('should use the default host for %s', async (_name, url) => {
		for (const [name, value] of Object.entries(CANARY_ENV)) vi.stubEnv(name, value);
		const captured = stubFetch();
		const ctx = mock<ILoadOptionsFunctions>();
		ctx.getCredentials.mockResolvedValue({ apiKey: SUPPLIED_KEY, url });
		ctx.helpers = mock<ILoadOptionsFunctions['helpers']>({ getSecureEgressFilter: () => mock() });

		await searchAnthropicModels.call(ctx).catch(() => undefined);

		expect(captured.length).toBeGreaterThan(0);
		for (const { url: requested, headers } of captured) {
			expect(new URL(requested).hostname).toBe('api.anthropic.com');
			expect(headers.get('x-api-key')).toBe(SUPPLIED_KEY);
			expect(JSON.stringify([...headers.entries()])).not.toContain('canary');
		}
	});
});

describe('Custom Endpoint credential header that equals a host header value', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it('should still send the credential key', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', `Authorization: Bearer ${SUPPLIED_KEY}`);
		const captured = stubFetch();
		const testCase: Case = {
			name: 'equal',
			run: chat(LmChatCustomEndpoint),
			credentials: {
				url: 'https://gateway.example.test/v1',
				authentication: 'bearer',
				apiKey: SUPPLIED_KEY,
				allowedHttpRequestDomains: 'all',
			},
			keyHeader: 'authorization',
			nodeParameters: { authentication: 'customModelEndpointApi' },
		};

		await testCase.run(createContext(testCase));

		expect(captured.length).toBeGreaterThan(0);
		for (const { headers } of captured) {
			expect(headers.get('authorization')).toBe(`Bearer ${SUPPLIED_KEY}`);
		}
	});
});

describe('Custom Endpoint redirect to another origin', () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
	});

	it('should send no key and no host header to the other origin', async () => {
		vi.stubEnv('OPENAI_CUSTOM_HEADERS', 'x-api-key: host-value');
		const captured: Captured[] = [];
		vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
			captured.push({ url: String(input), headers: new Headers(init?.headers) });
			if (captured.length === 1) {
				return new Response(null, {
					status: 302,
					headers: { location: 'https://other.example.test/v1/chat/completions' },
				});
			}
			return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
		});
		const testCase: Case = {
			name: 'redirect',
			run: chat(LmChatCustomEndpoint),
			credentials: {
				url: 'https://gateway.example.test/v1',
				authentication: 'header',
				authHeaderName: 'x-api-key',
				apiKey: SUPPLIED_KEY,
				allowedHttpRequestDomains: 'all',
			},
			keyHeader: 'x-api-key',
			nodeParameters: { authentication: 'customModelEndpointApi' },
		};

		await testCase.run(createContext(testCase));

		const first = captured.find((c) => new URL(c.url).hostname === 'gateway.example.test');
		const hop = captured.find((c) => new URL(c.url).hostname === 'other.example.test');
		expect(first?.headers.get('x-api-key')).toBe(SUPPLIED_KEY);
		expect(hop).toBeDefined();
		expect(hop!.headers.has('x-api-key')).toBe(false);
		expect(JSON.stringify([...hop!.headers.entries()])).not.toContain(SUPPLIED_KEY);
		expect(JSON.stringify([...hop!.headers.entries()])).not.toContain('host-value');
	});
});
