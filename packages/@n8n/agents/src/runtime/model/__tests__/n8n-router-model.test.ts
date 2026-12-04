import { APICallError, generateText } from 'ai';

import { createModel } from '../model-factory';
import { buildRequestView, createN8nRouterModel } from '../n8n-router-model';
import { withPromptCacheMarkers } from '../n8n-router-prompt-cache';

type CallOptions = Parameters<typeof buildRequestView>[0];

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
			id: 'n8n-router/openai',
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
			model: 'openai',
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

describe('n8n Router model: fallbacks, escalation and prompt cache', () => {
	const chosen = { credentialType: 'openAiApi', model: 'gpt-6-luna' };
	const fallbacks = [
		{ credentialType: 'googlePalmApi', model: 'gemini-3.8-flash' },
		{ credentialType: 'anthropicApi', model: 'claude-haiku-5-5' },
	];

	type Message = CallOptions['prompt'][number];
	const user = (text: string): Message => ({ role: 'user', content: [{ type: 'text', text }] });
	const toolError = (id: string): Message => ({
		role: 'tool',
		content: [
			{
				type: 'tool-result',
				toolCallId: id,
				toolName: 'search',
				output: { type: 'error-text', value: 'bad arguments' },
			},
		],
	});
	const callOptions = (prompt: Message[] | string, abortSignal?: AbortSignal): CallOptions => ({
		prompt: typeof prompt === 'string' ? [user(prompt)] : prompt,
		...(abortSignal && { abortSignal }),
	});

	/**
	 * A router over stub models, one for each model name. The gateway answers a
	 * decide request with `chosen` and `fallbacks`, or with the entry of
	 * `byTier` for the tier that the request sets. `outcomes` says what a call to
	 * a model does: an error to throw, or nothing for an answer.
	 */
	function setup(
		config: {
			outcomes?: Record<string, unknown>;
			unresolvable?: string[];
			byTier?: Record<string, { credentialType: string; model: string } | 'down'>;
			headers?: Record<string, string>;
		} = {},
	) {
		const { outcomes = {}, unresolvable = [], byTier = {} } = config;
		const requests: Array<{ path: string; headers: Headers; body: Record<string, unknown> }> = [];
		const fetch = async (input: unknown, init?: RequestInit) => {
			const headers = new Headers(init?.headers);
			const path = String(input).slice(ROUTER_URL.length);
			requests.push({
				path,
				headers,
				body: JSON.parse(init?.body as string) as Record<string, unknown>,
			});
			if (path !== '/decide') return new Response(null, { status: 204 });
			const tier = headers.get('x-n8n-router-tier') ?? 'simple';
			const escalated = byTier[tier];
			if (escalated === 'down') return new Response('{}', { status: 503 });
			return new Response(JSON.stringify({ ...(escalated ?? chosen), tier, fallbacks }), {
				status: 200,
			});
		};
		const calls: string[] = [];
		const received: CallOptions[] = [];
		const model = createN8nRouterModel({
			preset: 'openai',
			apiKey: 'gateway-jwt',
			baseURL: ROUTER_URL,
			fetch: fetch as never,
			...(config.headers && { headers: config.headers }),
			resolveTarget: async (choice) => {
				if (unresolvable.includes(choice.model)) throw new Error('no credential');
				return await Promise.resolve(choice.model);
			},
			buildModel: (target) =>
				({
					specificationVersion: 'v4',
					provider: 'stub',
					modelId: target,
					supportedUrls: {},
					doGenerate: async (options: CallOptions) => {
						const name = target as string;
						calls.push(name);
						received.push(options);
						if (name in outcomes) throw outcomes[name];
						return await Promise.resolve({ answeredBy: name });
					},
					doStream: async () => await Promise.reject(new Error('not used')),
				}) as never,
		});
		const sent = (path: string) => requests.filter((request) => request.path === path);
		return { model, calls, received, sent };
	}

	const apiError = (statusCode: number) =>
		new APICallError({
			message: `HTTP ${statusCode}`,
			url: 'x',
			requestBodyValues: {},
			statusCode,
		});

	describe('fallbacks', () => {
		it('gives the call to the next fallback when the chosen model fails', async () => {
			const { model, calls } = setup({ outcomes: { 'gpt-6-luna': apiError(404) } });

			await expect(model.doGenerate(callOptions('hi'))).resolves.toEqual({
				answeredBy: 'gemini-3.8-flash',
			});
			expect(calls).toEqual(['gpt-6-luna', 'gemini-3.8-flash']);
		});

		it('stays on the model that worked for the rest of the turn', async () => {
			const { model, calls, sent } = setup({ outcomes: { 'gpt-6-luna': apiError(500) } });

			await model.doGenerate(callOptions('hi'));
			await model.doGenerate(callOptions('hi'));

			expect(calls).toEqual(['gpt-6-luna', 'gemini-3.8-flash', 'gemini-3.8-flash']);
			expect(sent('/decide')).toHaveLength(1);
		});

		it('tells the gateway once which model failed and which one answered', async () => {
			const { model, sent } = setup({ outcomes: { 'gpt-6-luna': apiError(500) } });

			await model.doGenerate(callOptions('hi'));
			await model.doGenerate(callOptions('hi'));

			expect(sent('/fallbacks').map((request) => request.body)).toEqual([
				{ model: 'openai', tier: 'simple', failed: chosen, used: fallbacks[0] },
			]);
		});

		it('skips a fallback that this instance cannot call', async () => {
			const { model, calls } = setup({
				outcomes: { 'gpt-6-luna': apiError(500) },
				unresolvable: ['gemini-3.8-flash'],
			});

			await expect(model.doGenerate(callOptions('hi'))).resolves.toEqual({
				answeredBy: 'claude-haiku-5-5',
			});
			expect(calls).toEqual(['gpt-6-luna', 'claude-haiku-5-5']);
		});

		it('fails with the error of the chosen model when every model fails', async () => {
			const first = apiError(404);
			const { model, calls, sent } = setup({
				outcomes: {
					'gpt-6-luna': first,
					'gemini-3.8-flash': apiError(500),
					'claude-haiku-5-5': apiError(503),
				},
			});

			await expect(model.doGenerate(callOptions('hi'))).rejects.toBe(first);
			expect(calls).toHaveLength(3);
			// No `used`: nothing answered.
			expect(sent('/fallbacks')[0].body).toEqual({
				model: 'openai',
				tier: 'simple',
				failed: chosen,
			});
		});

		it.each([
			['the token is refused', 401],
			['the credits are used up', 402],
		])('does not fall back when %s', async (_name, statusCode) => {
			const error = apiError(statusCode);
			const { model, calls, sent } = setup({ outcomes: { 'gpt-6-luna': error } });

			await expect(model.doGenerate(callOptions('hi'))).rejects.toBe(error);
			expect(calls).toEqual(['gpt-6-luna']);
			expect(sent('/fallbacks')).toHaveLength(0);
		});

		it('does not fall back when the caller cancelled the call', async () => {
			const controller = new AbortController();
			controller.abort();
			const { model, calls } = setup({ outcomes: { 'gpt-6-luna': new Error('aborted') } });

			await expect(model.doGenerate(callOptions('hi', controller.signal))).rejects.toThrow(
				'aborted',
			);
			expect(calls).toEqual(['gpt-6-luna']);
		});
	});

	describe('escalation', () => {
		const byTier = {
			moderate: { credentialType: 'openAiApi', model: 'gpt-6.1-terra' },
			complex: { credentialType: 'openAiApi', model: 'gpt-6.2-sol' },
		};

		it('moves one tier up after two failed tool calls in the turn', async () => {
			const { model, calls, sent } = setup({ byTier });
			const turn = [user('look it up')];

			await model.doGenerate(callOptions(turn));
			await model.doGenerate(callOptions([...turn, toolError('c1')]));
			await model.doGenerate(callOptions([...turn, toolError('c1'), toolError('c2')]));

			expect(calls).toEqual(['gpt-6-luna', 'gpt-6-luna', 'gpt-6.1-terra']);
			const escalation = sent('/decide')[1];
			expect(escalation.headers.get('x-n8n-router-tier')).toBe('moderate');
			expect(escalation.body.reason).toBe('escalation');
		});

		it('moves up again only when the trouble goes on at the new tier', async () => {
			const { model, calls } = setup({ byTier });
			const turn = [user('look it up'), toolError('c1'), toolError('c2')];

			await model.doGenerate(callOptions([user('look it up')]));
			await model.doGenerate(callOptions(turn));
			await model.doGenerate(callOptions([...turn, toolError('c3')]));
			await model.doGenerate(callOptions([...turn, toolError('c3'), toolError('c4')]));

			expect(calls).toEqual(['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-terra', 'gpt-6.2-sol']);
		});

		it('moves one tier up when a turn needs too many model calls', async () => {
			const { model, calls } = setup({ byTier });

			for (let i = 0; i < 7; i++) await model.doGenerate(callOptions('a long tool loop'));

			expect(calls.slice(0, 6)).toEqual(Array(6).fill('gpt-6-luna'));
			expect(calls[6]).toBe('gpt-6.1-terra');
		});

		it('does not count the failed tool calls of an earlier turn', async () => {
			const { model, calls, sent } = setup({ byTier });

			await model.doGenerate(
				callOptions([user('first'), toolError('c1'), toolError('c2'), user('second')]),
			);

			expect(calls).toEqual(['gpt-6-luna']);
			expect(sent('/decide')).toHaveLength(1);
		});

		it('never moves a side call, which sets its own tier', async () => {
			const { model, calls } = setup({ byTier, headers: { 'x-n8n-router-tier': 'simple' } });
			const turn = [user('name this chat'), toolError('c1'), toolError('c2')];

			await model.doGenerate(callOptions([user('name this chat')]));
			await model.doGenerate(callOptions(turn));

			expect(calls).toEqual(['gpt-6-luna', 'gpt-6-luna']);
		});

		it('keeps the model it has when the gateway cannot answer, and does not ask on every call', async () => {
			const { model, calls, sent } = setup({ byTier: { moderate: 'down' } });
			const turn = [user('look it up'), toolError('c1'), toolError('c2')];

			await model.doGenerate(callOptions([user('look it up')]));
			await model.doGenerate(callOptions(turn));
			await model.doGenerate(callOptions(turn));

			expect(calls).toEqual(['gpt-6-luna', 'gpt-6-luna', 'gpt-6-luna']);
			expect(sent('/decide')).toHaveLength(2);
		});
	});

	describe('prompt cache', () => {
		const prompt: Message[] = [{ role: 'system', content: 'You are helpful.' }, user('hi')];
		const marker = { anthropic: { cacheControl: { type: 'ephemeral', ttl: '1h' } } };

		it('marks the instructions and the last message for a Claude model', async () => {
			const { model, received } = setup({
				outcomes: { 'gpt-6-luna': apiError(500) },
				unresolvable: ['gemini-3.8-flash'],
			});

			await model.doGenerate(callOptions(prompt));

			// The chosen OpenAI model failed, so the Claude fallback got the call.
			const [toOpenAi, toClaude] = received;
			expect(toOpenAi.prompt.map((message) => message.providerOptions)).toEqual([
				undefined,
				undefined,
			]);
			expect(toClaude.prompt.map((message) => message.providerOptions)).toEqual([marker, marker]);
		});

		it('keeps to the limit of four markers when the call already has some', () => {
			const marked = (text: string): Message => ({ ...user(text), providerOptions: marker });
			const result = withPromptCacheMarkers(
				'anthropicApi',
				callOptions([
					{ role: 'system', content: 'You are helpful.' },
					marked('one'),
					marked('two'),
					marked('three'),
					user('four'),
				]),
			);

			const markers = result.prompt.filter((message) => message.providerOptions !== undefined);
			expect(markers).toHaveLength(4);
			// The instructions are marked first: they are the same in every call.
			expect(result.prompt[0].providerOptions).toEqual(marker);
			expect(result.prompt[4].providerOptions).toBeUndefined();
		});

		it('leaves a call to another provider as it is', () => {
			const options = callOptions(prompt);
			expect(withPromptCacheMarkers('openAiApi', options)).toBe(options);
		});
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

	it('sends the user message before the ask, so a follow-up can be rated with it', () => {
		const view = buildRequestView({
			prompt: [
				user('first question'),
				{ role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
				user('second question'),
				{ role: 'assistant', content: [{ type: 'text', text: 'second answer' }] },
				user('now add tests'),
			],
		});
		expect(view.ask).toBe('now add tests');
		expect(view.previousAsk).toBe('second question');
	});

	it('sends no earlier message for the first ask of a conversation', () => {
		expect(buildRequestView({ prompt: [user('hi')] })).not.toHaveProperty('previousAsk');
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
