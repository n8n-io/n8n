import { z } from 'zod/v3';

import { Agent } from '../../sdk/agent';
import { Tool } from '../../sdk/tool';
import type { StreamChunk } from '../../types';
import {
	PROMPT_CACHE_PARAMS_ERROR_MESSAGE,
	PromptCacheParamsError,
} from '../model/prompt-cache-params-error';

const LITELLM_REJECTION = {
	error: {
		message:
			"litellm.UnsupportedParamsError: bedrock does not support parameters: ['prompt_cache_key'], for model=claude-sonnet. To drop these, set `litellm.drop_params=True`.",
		type: null,
		param: null,
		code: '400',
	},
};

const ENDPOINTS = {
	custom: { baseURL: 'http://litellm.local/v1', host: 'http://litellm.local' },
	official: { baseURL: undefined, host: 'https://api.openai.com' },
};

function makeAgent(
	endpoint: keyof typeof ENDPOINTS,
	promptCaching: boolean,
	reply: () => Response = () => Response.json(LITELLM_REJECTION, { status: 400 }),
) {
	const bodies: Array<Record<string, unknown>> = [];
	const { baseURL, host } = ENDPOINTS[endpoint];
	const fakeFetch: typeof fetch = async (input, init) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		if (url.startsWith(host) && typeof init?.body === 'string') {
			bodies.push(JSON.parse(init.body) as Record<string, unknown>);
			return reply();
		}
		return new Response('{}', { status: 404 });
	};

	const agent = new Agent('litellm-agent')
		.model({ id: 'openai/claude-sonnet', apiKey: 'sk-test', ...(baseURL && { baseURL }) })
		.instructions('You are helpful.')
		.promptCaching({ enabled: promptCaching })
		.modelFetch(fakeFetch);
	return { agent, bodies };
}

describe('OpenAI prompt cache fields', () => {
	it.each(['custom', 'official'] as const)(
		'sends no prompt cache fields to the %s endpoint when prompt caching is off',
		async (endpoint) => {
			const { agent, bodies } = makeAgent(endpoint, false);

			await agent.generate('hi');

			expect(bodies.length).toBeGreaterThan(0);
			for (const body of bodies) {
				expect(body).not.toHaveProperty('prompt_cache_key');
				expect(body).not.toHaveProperty('prompt_cache_retention');
			}
		},
	);

	it.each(['custom', 'official'] as const)(
		'sends the prompt cache fields to the %s endpoint when prompt caching is on',
		async (endpoint) => {
			const { agent, bodies } = makeAgent(endpoint, true);

			await agent.generate('hi');

			expect(bodies[0]).toHaveProperty('prompt_cache_key');
			expect(bodies[0]).toHaveProperty('prompt_cache_retention', '24h');
		},
	);

	it('maps a LiteLLM rejection of the cache fields to a readable error (generate)', async () => {
		const { agent } = makeAgent('custom', true);

		const result = await agent.generate('hi');

		expect(result.finishReason).toBe('error');
		expect(result.error).toBeInstanceOf(PromptCacheParamsError);
		expect((result.error as Error).message).toBe(PROMPT_CACHE_PARAMS_ERROR_MESSAGE);
		expect(String((result.error as Error).cause)).toContain('bedrock does not support parameters');
	});

	it('maps a LiteLLM rejection of the cache fields to a readable error (stream)', async () => {
		const { agent } = makeAgent('custom', true);

		const result = await agent.stream('hi');
		const errors: unknown[] = [];
		const reader = result.stream.getReader();
		for (let next = await reader.read(); !next.done; next = await reader.read()) {
			const chunk: StreamChunk = next.value;
			if (chunk.type === 'error') errors.push(chunk.error);
		}

		expect(errors.length).toBeGreaterThan(0);
		for (const error of errors) expect(error).toBeInstanceOf(PromptCacheParamsError);
	});
});

describe('Anthropic call-level cache marker', () => {
	const stop = () =>
		Response.json(
			{ type: 'error', error: { type: 'invalid_request_error', message: 'stop' } },
			{ status: 400 },
		);
	const callOptions = { providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } };

	function makeAnthropicAgent(firstReply: () => Response = stop) {
		const bodies: Array<Record<string, unknown>> = [];
		const fakeFetch: typeof fetch = async (_input, init) => {
			if (typeof init?.body !== 'string') return stop();
			bodies.push(JSON.parse(init.body) as Record<string, unknown>);
			return bodies.length === 1 ? firstReply() : stop();
		};
		const agent = new Agent('anthropic-agent')
			.model({ id: 'anthropic/claude-sonnet-5-5', apiKey: 'sk-test' })
			.instructions('You are helpful.')
			.modelFetch(fakeFetch);
		return { agent, bodies };
	}

	it('goes out on the last message, not as a request-level field', async () => {
		const { agent, bodies } = makeAnthropicAgent();

		await agent.generate('hi', callOptions);

		expect(bodies[0]).not.toHaveProperty('cache_control');
		expect(bodies[0].messages).toEqual([
			{
				role: 'user',
				content: [{ type: 'text', text: 'hi', cache_control: { type: 'ephemeral' } }],
			},
		]);
	});

	it('goes out on the last tool result of a tool message', async () => {
		const toolUse = (id: string) => ({ type: 'tool_use', id, name: 'lookup', input: { q: id } });
		const { agent, bodies } = makeAnthropicAgent(() =>
			Response.json({
				id: 'msg_1',
				type: 'message',
				role: 'assistant',
				model: 'claude-sonnet-5-5',
				content: [toolUse('toolu_1'), toolUse('toolu_2')],
				stop_reason: 'tool_use',
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
			}),
		);
		agent.tool(
			new Tool('lookup')
				.description('Looks up a value')
				.input(z.object({ q: z.string() }))
				.handler(async ({ q }) => await Promise.resolve({ value: q }))
				.build(),
		);

		await agent.generate('hi', callOptions);

		const messages = bodies[1].messages as Array<{ content: unknown[] }>;
		expect(bodies[1]).not.toHaveProperty('cache_control');
		expect(messages.at(-1)?.content).toEqual([
			{ type: 'tool_result', tool_use_id: 'toolu_1', content: expect.anything() },
			{
				type: 'tool_result',
				tool_use_id: 'toolu_2',
				content: expect.anything(),
				cache_control: { type: 'ephemeral' },
			},
		]);
	});
});
