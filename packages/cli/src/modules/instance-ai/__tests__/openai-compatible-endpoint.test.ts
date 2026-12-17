/**
 * Runs the Assistant model path end to end against a fake OpenAI-compatible
 * server: the settings service builds the model config from a saved OpenAI
 * credential with a custom URL, the real agent runtime and AI SDK build the
 * model, and the test reads the requests on the wire. Only `fetch` is fake.
 */
import { Agent, Tool, type ModelConfig } from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { CredentialsFinderService, EventService, TelemetryProxy } from '@n8n/backend-services';
import type { GlobalConfig, InstanceAiConfig } from '@n8n/config';
import type { DbLockService, SettingsRepository, User } from '@n8n/db';
import { Container } from '@n8n/di';
import { applyAgentThinking } from '@n8n/instance-ai';
import { jsonParse } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod/v3';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { CredentialsOverwrites } from '@/credentials-overwrites';
import type { InstanceCredentialBroker } from '@/credentials/instance-credential-broker';
import type { License } from '@/license';
import type { AiService } from '@/services/ai.service';
import type { SandboxSettingsService } from '@/services/sandbox-settings.service';

import type { AwsBedrockConnection } from '../aws-bedrock-connection';
import type { InstanceAiCloudBrowserService } from '../browser/instance-ai-cloud-browser.service';
import type { CustomModelEndpointConnection } from '../custom-model-endpoint-connection';
import type { InstanceAiModelService } from '../instance-ai-model.service';
import { InstanceAiSettingsService } from '../instance-ai-settings.service';
import { InstanceAiVerificationService } from '../instance-ai-verification.service';
import type { InstanceAiThreadRepository } from '../repositories/instance-ai-thread.repository';

type WireRequest = { path: string; body: Record<string, unknown> };

/** How the fake server answers one request. `undefined` means the route works. */
type Reject = (request: WireRequest) => { status: number; message: string } | undefined;

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' },
	});

function sentToolResult(request: WireRequest): boolean {
	const items = request.body.input ?? request.body.messages;
	return (
		Array.isArray(items) &&
		items.some(
			(item: { type?: string; role?: string }) =>
				item.type === 'function_call_output' || item.role === 'tool',
		)
	);
}

function responsesAnswer(request: WireRequest): Response {
	const output = sentToolResult(request)
		? [
				{
					type: 'message',
					role: 'assistant',
					id: 'msg_1',
					content: [{ type: 'output_text', text: 'You have one workflow.', annotations: [] }],
				},
			]
		: [
				{ type: 'reasoning', id: 'rs_1', encrypted_content: 'encrypted', summary: [] },
				{
					type: 'function_call',
					id: 'fc_1',
					call_id: 'call_1',
					name: 'list_workflows',
					arguments: '{}',
					status: 'completed',
				},
			];
	return json(200, {
		id: 'resp_1',
		created_at: 0,
		model: 'served-model',
		output,
		usage: { input_tokens: 1, output_tokens: 1 },
	});
}

function chatAnswer(request: WireRequest): Response {
	const message = sentToolResult(request)
		? { role: 'assistant', content: 'You have one workflow.' }
		: {
				role: 'assistant',
				content: null,
				tool_calls: [
					{ id: 'call_1', type: 'function', function: { name: 'list_workflows', arguments: '{}' } },
				],
			};
	return json(200, {
		id: 'chatcmpl_1',
		created: 0,
		model: 'served-model',
		choices: [{ index: 0, message, finish_reason: message.content ? 'stop' : 'tool_calls' }],
		usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
	});
}

/** A fake OpenAI-compatible server that records each request it receives. */
function fakeServer(options: { servesResponses: boolean; rejectChat?: Reject }) {
	const requests: WireRequest[] = [];
	const fetch: typeof globalThis.fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input.toString());
		// The runtime also reads the public model catalog. Only model routes are recorded.
		if (url.hostname === 'models.dev') return json(404, {});
		const body =
			typeof init?.body === 'string' ? jsonParse<Record<string, unknown>>(init.body) : {};
		const request = { path: url.pathname, body };
		requests.push(request);
		if (url.pathname.endsWith('/responses')) {
			if (!options.servesResponses) return json(404, { error: { message: 'Not Found' } });
			return responsesAnswer(request);
		}
		const rejection = options.rejectChat?.(request);
		if (rejection) {
			return json(rejection.status, {
				error: { message: rejection.message, type: 'invalid_request_error' },
			});
		}
		return chatAnswer(request);
	};
	return { fetch, requests, paths: () => requests.map((request) => request.path) };
}

/**
 * Langdock-like: the chat route refuses function tools for GPT-5.6, because the
 * server adds its own default reasoning even when the request sends none.
 */
const rejectToolsWithReasoning: Reject = ({ body }) =>
	Array.isArray(body.tools) && body.reasoning_effort !== 'none'
		? {
				status: 400,
				message:
					'Function tools with reasoning_effort are not supported for gpt-5.6-sol in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to none.',
			}
		: undefined;

/** Bedrock Mantle-like: GPT-5.x models refuse `max_tokens` on the chat route. */
const rejectMaxTokens: Reject = ({ body }) =>
	body.max_tokens !== undefined
		? {
				status: 400,
				message: "Unsupported parameter: 'max_tokens' is not supported with this model.",
			}
		: undefined;

describe('Assistant on an OpenAI-compatible endpoint saved in settings', () => {
	// A check of a draft connection needs the permission that the save needs
	const connectionManager = mock<User>({
		role: { scopes: [{ slug: 'credential:manageInstance' }] },
	});
	const logger = mock<Logger>();
	const globalConfig = {
		instanceAi: {
			model: 'openai/gpt-4',
			modelUrl: '',
			modelApiKey: '',
			n8nSandboxServiceUrl: '',
			permissions: '',
		} as unknown as InstanceAiConfig,
		deployment: { type: 'default' },
	} as unknown as GlobalConfig;
	const outboundHttp = mock<OutboundHttp>();
	let settingsService: InstanceAiSettingsService;

	beforeEach(() => {
		vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', '');
		vi.stubEnv('N8N_INSTANCE_AI_SUPPORTS_STRUCTURED_OUTPUTS', '');
		vi.stubEnv('N8N_INSTANCE_AI_REPLAY_REASONING', '');
		logger.scoped.mockReturnValue(logger);
		Container.set(Logger, logger);
		settingsService = new InstanceAiSettingsService(
			globalConfig,
			mock<DbLockService>(),
			mock<SettingsRepository>(),
			mock<AiService>(),
			mock<CredentialsService>(),
			mock<CredentialsFinderService>(),
			mock<InstanceCredentialBroker>(),
			mock<SandboxSettingsService>(),
			mock<EventService>(),
			mock<License>(),
			mock<InstanceAiThreadRepository>(),
			mock<InstanceAiCloudBrowserService>(),
			mock<CredentialsOverwrites>(),
			mock<CustomModelEndpointConnection>(),
			mock<AwsBedrockConnection>(),
		);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		globalConfig.instanceAi.modelApiFormat = 'auto';
	});

	const modelConfigFor = (url: string, modelName: string): ModelConfig =>
		settingsService.buildModelConfigForConnection(
			{ type: 'openAiApi', data: { apiKey: 'test-key', url } },
			modelName,
		);

	/** Runs one Assistant-like turn: a reasoning model that calls one tool, then answers. */
	async function runToolTurn(modelConfig: ModelConfig, fetch: typeof globalThis.fetch) {
		const listWorkflows = new Tool('list_workflows')
			.description('List the workflows of the user.')
			.input(z.object({}))
			.handler(async () => ({ workflows: ['Daily report'] }));
		const agent = new Agent('assistant-endpoint-test')
			.model(modelConfig)
			.modelFetch(fetch)
			.instructions('Use tools to answer.')
			.tool(listWorkflows)
			.checkpoint('memory');
		applyAgentThinking(agent, modelConfig);
		return await agent.generate('How many workflows do I have?', { maxIterations: 3 });
	}

	it('resolves a GPT model on a custom URL to the OpenAI provider', () => {
		expect(modelConfigFor('https://api.langdock.com/openai/eu/v1', 'gpt-5.6-sol')).toMatchObject({
			id: 'openai/gpt-5.6-sol',
		});
	});

	it('calls tools with reasoning through /responses on an endpoint that serves it', async () => {
		const server = fakeServer({ servesResponses: true, rejectChat: rejectToolsWithReasoning });
		const modelConfig = modelConfigFor('https://responses.example/openai/eu/v1', 'gpt-5.6-sol');

		const result = await runToolTurn(modelConfig, server.fetch);

		expect(result.error).toBeUndefined();
		expect(result.toolCalls).toEqual([expect.objectContaining({ tool: 'list_workflows' })]);
		expect(server.paths()).toEqual(['/openai/eu/v1/responses', '/openai/eu/v1/responses']);
		const [first, second] = server.requests;
		expect(first.body).toMatchObject({
			store: false,
			tools: [expect.objectContaining({ name: 'list_workflows' })],
		});
		// A custom URL gets no default effort. The server applies its own default reasoning.
		expect(first.body).not.toHaveProperty('reasoning');
		// The second turn replays full items. Item references fail on servers that store nothing.
		expect(JSON.stringify(second.body)).not.toContain('item_reference');
		expect(second.body.input).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ type: 'function_call', call_id: 'call_1' }),
				expect.objectContaining({ type: 'function_call_output', call_id: 'call_1' }),
			]),
		);
	});

	it('falls back to /chat/completions on an endpoint without /responses', async () => {
		const server = fakeServer({ servesResponses: false });
		const modelConfig = modelConfigFor('https://chat-only.example/v1', 'llama-4-scout');

		const result = await runToolTurn(modelConfig, server.fetch);

		expect(result.error).toBeUndefined();
		expect(result.toolCalls).toEqual([expect.objectContaining({ tool: 'list_workflows' })]);
		expect(server.paths()).toEqual([
			'/v1/responses',
			'/v1/chat/completions',
			'/v1/chat/completions',
		]);
	});

	it('keeps the chat route, reasoning and structured outputs of a known custom model', async () => {
		const server = fakeServer({ servesResponses: true });
		const modelConfig = modelConfigFor('https://kimi.example/v1', 'moonshotai/Kimi-K3');

		const result = await runToolTurn(modelConfig, server.fetch);

		expect(modelConfig).toMatchObject({
			id: 'custom/moonshotai/Kimi-K3',
			supportsStructuredOutputs: true,
		});
		expect(result.error).toBeUndefined();
		expect(server.paths()).toEqual(['/v1/chat/completions', '/v1/chat/completions']);
		expect(server.requests[0].body).toMatchObject({ reasoning_effort: 'low' });
	});

	it('sends full items on later turns of a pinned Responses format', async () => {
		globalConfig.instanceAi.modelApiFormat = 'responses';
		const server = fakeServer({ servesResponses: true });
		const modelConfig = modelConfigFor('https://gateway.example/v1', 'gateway-model');

		const result = await runToolTurn(modelConfig, server.fetch);

		expect(modelConfig).toMatchObject({ apiStyle: 'responses' });
		expect(result.error).toBeUndefined();
		expect(server.paths()).toEqual(['/v1/responses', '/v1/responses']);
		// A gateway stores no response items, so it cannot resolve an item reference.
		expect(JSON.stringify(server.requests[1].body)).not.toContain('item_reference');
	});

	it('makes one call on a pinned Responses format when the endpoint has no /responses', async () => {
		globalConfig.instanceAi.modelApiFormat = 'responses';
		const server = fakeServer({ servesResponses: false });
		const modelConfig = modelConfigFor('https://chat-only.example/v1', 'gateway-model');

		const result = await runToolTurn(modelConfig, server.fetch);

		expect(result.error).toBeDefined();
		expect(server.paths()).toEqual(['/v1/responses']);
	});

	/** Verifies a draft connection in Settings against the fake server. */
	async function verifyDraft(
		server: ReturnType<typeof fakeServer>,
		url: string,
		modelApiFormat?: 'chat',
	) {
		const transport = mock<ReturnType<OutboundHttp['transport']>>();
		transport.asCustomFetch.mockReturnValue(server.fetch);
		outboundHttp.transport.mockReturnValue(transport);
		const verification = new InstanceAiVerificationService(
			logger,
			globalConfig,
			settingsService,
			mock<InstanceAiModelService>(),
			outboundHttp,
			mock<TelemetryProxy>(),
		);
		return await verification.verifyModel(connectionManager, {
			connection: { type: 'openAiApi', data: { apiKey: 'test-key', url } },
			modelName: 'gateway-model',
			...(modelApiFormat ? { modelApiFormat } : {}),
		});
	}

	it('verifies a draft connection with the API format chosen in Settings', async () => {
		const server = fakeServer({ servesResponses: true });

		const verified = await verifyDraft(server, 'https://gateway.example/v1', 'chat');

		expect(verified).toEqual({ ok: true, latencyMs: expect.any(Number) });
		expect(server.paths()).toEqual(['/v1/chat/completions']);
	});

	it('verifies and runs a pinned Chat Completions format without a call to /responses', async () => {
		globalConfig.instanceAi.modelApiFormat = 'chat';
		const server = fakeServer({ servesResponses: true });
		const url = 'https://gateway.example/v1';

		const verified = await verifyDraft(server, url);
		const result = await runToolTurn(modelConfigFor(url, 'gateway-model'), server.fetch);

		expect(verified).toEqual({ ok: true, latencyMs: expect.any(Number) });
		expect(result.error).toBeUndefined();
		expect(server.paths()).toEqual([
			'/v1/chat/completions',
			'/v1/chat/completions',
			'/v1/chat/completions',
		]);
	});

	it('verifies a GPT-5 model on a chat-only endpoint that refuses max_tokens', async () => {
		const server = fakeServer({ servesResponses: false, rejectChat: rejectMaxTokens });
		const transport = mock<ReturnType<OutboundHttp['transport']>>();
		transport.asCustomFetch.mockReturnValue(server.fetch);
		outboundHttp.transport.mockReturnValue(transport);
		const verification = new InstanceAiVerificationService(
			logger,
			globalConfig,
			settingsService,
			mock<InstanceAiModelService>(),
			outboundHttp,
			mock<TelemetryProxy>(),
		);

		const result = await verification.verifyModel(connectionManager, {
			connection: {
				type: 'openAiApi',
				data: { apiKey: 'test-key', url: 'https://bedrock-mantle.us-east-1.api.aws/v1' },
			},
			modelName: 'openai.gpt-5.6-terra',
		});

		expect(result).toEqual({ ok: true, latencyMs: expect.any(Number) });
		expect(server.paths()).toEqual(['/v1/responses', '/v1/chat/completions']);
		expect(server.requests[1].body).not.toHaveProperty('max_tokens');
	});
});
