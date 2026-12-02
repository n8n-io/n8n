import { generateText } from 'ai';

import { createModel } from '../model-factory';
import { buildRequestView } from '../n8n-router-model';

const ROUTER_URL = 'https://gw.example/v1/gateway/exec/agent/a1/n8n-router/v1';
const ANTHROPIC_URL = 'https://gw.example/v1/gateway/exec/agent/a1/anthropic/v1';

type Sent = { url: string; headers: Headers; body: Record<string, unknown> };

/**
 * A gateway that answers the decide request with `choice` and fails every model
 * call, which is enough to see where the call went and what it carried.
 */
function gateway(choice: unknown = { credentialType: 'anthropicApi', model: 'claude-sonnet-5-5' }) {
	const sent: Sent[] = [];
	const fetch = async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		sent.push({
			url,
			headers: new Headers(init?.headers),
			body: JSON.parse(init?.body as string) as Record<string, unknown>,
		});
		if (url.endsWith('/decide')) {
			return new Response(JSON.stringify(choice), {
				status: isErrorBody(choice) ? 400 : 200,
				headers: { 'content-type': 'application/json' },
			});
		}
		return new Response('{}', { status: 500 });
	};
	return { sent, fetch };
}

function isErrorBody(value: unknown): boolean {
	return typeof value === 'object' && value !== null && 'error' in value;
}

function routerModel(
	fetch: unknown,
	overrides: Record<string, unknown> = {},
	resolveTarget = vi.fn(async ({ model }: { model: string }) => ({
		id: `anthropic/${model}`,
		apiKey: 'gateway-jwt',
		baseURL: ANTHROPIC_URL,
	})),
) {
	const model = createModel(
		{
			id: 'n8n-router/balanced',
			apiKey: 'gateway-jwt',
			baseURL: ROUTER_URL,
			resolveTarget,
			...overrides,
		} as never,
		fetch as never,
	);
	return { model, resolveTarget };
}

describe('n8n Router model', () => {
	it('asks the gateway for a model, then calls that model at its own provider', async () => {
		const { sent, fetch } = gateway();
		const { model, resolveTarget } = routerModel(fetch, {
			credentialTypes: ['openAiApi', 'anthropicApi'],
		});

		await generateText({ model, prompt: 'What is 2 + 2?', maxRetries: 0 }).catch(() => {});

		const [decide, call] = sent;
		expect(decide.url).toBe(`${ROUTER_URL}/decide`);
		expect(decide.headers.get('authorization')).toBe('Bearer gateway-jwt');
		expect(decide.body).toMatchObject({
			model: 'balanced',
			request: { ask: 'What is 2 + 2?', hasTools: false, hasImages: false },
			credentialTypes: ['openAiApi', 'anthropicApi'],
		});
		expect(resolveTarget).toHaveBeenCalledWith({
			credentialType: 'anthropicApi',
			model: 'claude-sonnet-5-5',
		});
		// The Anthropic Messages API, not a translated OpenAI request.
		expect(call.url).toBe(`${ANTHROPIC_URL}/messages`);
		expect(call.body.model).toBe('claude-sonnet-5-5');
	});

	it.each([
		['the production gateway', 'https://ai-assistant.n8n.io/v1/gateway/openai/v1'],
		['a gateway on another host', 'https://gateway.example.com/v1/gateway/openai/v1'],
		['a local gateway', 'http://localhost:3000/v1/gateway/openai/v1'],
	])('calls an OpenAI target with a stateless Responses request on %s', async (_name, baseURL) => {
		const { sent, fetch } = gateway({ credentialType: 'openAiApi', model: 'gpt-6-luna' });
		const { model } = routerModel(
			fetch,
			{},
			vi.fn(async (choice: { model: string }) => ({
				id: `openai/${choice.model}`,
				apiKey: 'gateway-jwt',
				baseURL,
				apiStyle: 'responses',
			})),
		);

		await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => {});

		const call = sent[1];
		expect(call.url).toBe(`${baseURL}/responses`);
		expect(call.body.model).toBe('gpt-6-luna');
		// The router can answer each turn with another model, so no stored items.
		expect(call.body.store).toBe(false);
	});

	it('sends the headers of the model config with the decide request', async () => {
		const { sent, fetch } = gateway();
		const { model } = routerModel(fetch, {
			id: 'n8n-router/custom',
			headers: { 'x-n8n-router-preset': 'abc', 'x-n8n-router-tier': 'simple' },
		});

		await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => {});

		expect(sent[0].body.model).toBe('custom');
		expect(sent[0].headers.get('x-n8n-router-preset')).toBe('abc');
		expect(sent[0].headers.get('x-n8n-router-tier')).toBe('simple');
	});

	it('keeps the choice while the ask is the same, and asks again for a new ask', async () => {
		const { sent, fetch } = gateway();
		const { model } = routerModel(fetch);
		const decides = () => sent.filter((request) => request.url.endsWith('/decide')).length;

		await generateText({ model, prompt: 'first', maxRetries: 0 }).catch(() => {});
		await generateText({ model, prompt: 'first', maxRetries: 0 }).catch(() => {});
		expect(decides()).toBe(1);

		await generateText({ model, prompt: 'second', maxRetries: 0 }).catch(() => {});
		expect(decides()).toBe(2);
	});

	it('fails with the message of the gateway when it finds no route, and asks again next time', async () => {
		const { sent, fetch } = gateway({ error: { message: 'No model of the preset fits' } });
		const { model, resolveTarget } = routerModel(fetch);

		await expect(generateText({ model, prompt: 'hi', maxRetries: 0 })).rejects.toThrow(
			'No model of the preset fits',
		);
		await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch(() => {});

		expect(resolveTarget).not.toHaveBeenCalled();
		expect(sent.map((request) => request.url)).toEqual([
			`${ROUTER_URL}/decide`,
			`${ROUTER_URL}/decide`,
		]);
	});
});

describe('buildRequestView', () => {
	const user = (text: string) => ({
		role: 'user' as const,
		content: [{ type: 'text' as const, text }],
	});

	it('takes the latest user message as the ask, not the transcript', () => {
		const view = buildRequestView({
			prompt: [
				{ role: 'system', content: 'You are helpful.' },
				user('first question'),
				{ role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
				user('second question'),
			],
		});
		expect(view.ask).toBe('second question');
		expect(view.hasTools).toBe(false);
		expect(view.hasImages).toBe(false);
	});

	it('keeps the same ask across the tool calls of one turn, while the size grows', () => {
		const start = buildRequestView({ prompt: [user('look it up')] });
		const later = buildRequestView({
			prompt: [
				user('look it up'),
				{
					role: 'assistant',
					content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'search', input: {} }],
				},
				{
					role: 'tool',
					content: [
						{
							type: 'tool-result',
							toolCallId: 'c1',
							toolName: 'search',
							output: { type: 'text', value: 'x'.repeat(4_000) },
						},
					],
				},
			],
		});
		expect(later.ask).toBe(start.ask);
		expect(later.estimatedInputTokens).toBeGreaterThan(start.estimatedInputTokens + 1_000);
	});

	it('reports tools, images and the output budget', () => {
		const view = buildRequestView({
			prompt: [
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'what is this?' },
						{ type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'aGk=' } },
					],
				},
			],
			tools: [
				{ type: 'function', name: 'search', inputSchema: { type: 'object', properties: {} } },
			],
			maxOutputTokens: 4_096,
		});
		expect(view).toMatchObject({ hasTools: true, hasImages: true, maxOutputTokens: 4_096 });
		// An image counts by a flat estimate, not by the length of its data.
		expect(view.estimatedInputTokens).toBeGreaterThanOrEqual(1_500);
	});
});
