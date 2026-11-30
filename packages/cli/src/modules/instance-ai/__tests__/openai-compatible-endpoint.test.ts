/**
 * Runs the Assistant model path end to end against a fake OpenAI-compatible
 * server: the settings service builds the model config from a saved OpenAI
 * credential with a custom URL, the real agent runtime and AI SDK build the
 * model, and the test reads the requests on the wire. Only `fetch` is fake.
 */
import type { ModelConfig } from '@n8n/agents';
import type { User } from '@n8n/db';
import { jsonParse } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	createSettingsService,
	createToolAgent,
	createVerificationService,
	TOOL_TURN_PROMPT,
} from './assistant-model-path.harness';
import type { InstanceAiSettingsService } from '../instance-ai-settings.service';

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
	let settingsService: InstanceAiSettingsService;

	beforeEach(() => {
		vi.stubEnv('N8N_INSTANCE_AI_REASONING_EFFORT', '');
		vi.stubEnv('N8N_INSTANCE_AI_SUPPORTS_STRUCTURED_OUTPUTS', '');
		vi.stubEnv('N8N_INSTANCE_AI_REPLAY_REASONING', '');
		settingsService = createSettingsService();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	const modelConfigFor = (url: string, modelName: string): ModelConfig =>
		settingsService.buildModelConfigForConnection(
			{ type: 'openAiApi', data: { apiKey: 'test-key', url } },
			modelName,
		);

	/** Runs one Assistant-like turn: a reasoning model that calls one tool, then answers. */
	const runToolTurn = async (modelConfig: ModelConfig, fetch: typeof globalThis.fetch) =>
		await createToolAgent(modelConfig, fetch).generate(TOOL_TURN_PROMPT, { maxIterations: 3 });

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
			reasoning: { effort: 'medium' },
			tools: [expect.objectContaining({ name: 'list_workflows' })],
		});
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

	it('verifies a GPT-5 model on a chat-only endpoint that refuses max_tokens', async () => {
		const server = fakeServer({ servesResponses: false, rejectChat: rejectMaxTokens });
		const verification = createVerificationService(settingsService, server.fetch);

		const result = await verification.verifyModel(mock<User>(), {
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
