import { generateText } from 'ai';
import { z } from 'zod/v3';

import { Agent } from '../../sdk/agent';
import { Tool } from '../../sdk/tool';
import { createModel } from '../model/model-factory';

// Runs the real Bedrock SDK against a fake fetch and checks the Converse requests it sends.
const CLAUDE = 'aws-bedrock/us.anthropic.claude-opus-4-6-v1';
const STATIC_KEYS = {
	region: 'us-east-1',
	accessKeyId: 'AKIDSTATIC',
	secretAccessKey: 'static-secret',
};
const CACHE_POINT = { cachePoint: { type: 'default' } };
const ANTHROPIC_MARKER = { anthropic: { cacheControl: { type: 'ephemeral' } } };

type ConverseContent = Array<Record<string, unknown>>;
type ConverseBody = {
	system?: ConverseContent;
	messages: Array<{ role: string; content: ConverseContent }>;
	inferenceConfig?: Record<string, unknown>;
	additionalModelRequestFields?: Record<string, unknown>;
};

function converseReply(
	content: ConverseContent,
	{ stopReason = 'end_turn', usage = {} }: { stopReason?: string; usage?: object } = {},
) {
	return Response.json({
		output: { message: { role: 'assistant', content } },
		stopReason,
		usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, ...usage },
	});
}

function recordRequests(reply: (call: number) => Response = () => converseReply([{ text: 'Hi' }])) {
	const requests: Array<{ url: string; headers: Headers; body: ConverseBody }> = [];
	const fetch: typeof globalThis.fetch = async (input, init) => {
		requests.push({
			url: input instanceof Request ? input.url : input.toString(),
			headers: new Headers(init?.headers),
			body: JSON.parse(init?.body as string) as ConverseBody,
		});
		return await Promise.resolve(reply(requests.length));
	};
	return { fetch, requests };
}

const countCachePoints = (body: ConverseBody) =>
	[...(body.system ?? []), ...body.messages.flatMap((message) => message.content)].filter(
		(block) => 'cachePoint' in block,
	).length;

describe('Bedrock sign-in', () => {
	it('signs each request with fresh credentials from the credential provider', async () => {
		const credentialProvider = vi
			.fn<() => Promise<{ accessKeyId: string; secretAccessKey: string; sessionToken: string }>>()
			.mockResolvedValueOnce({
				accessKeyId: 'AKIDROLE1',
				secretAccessKey: 's1',
				sessionToken: 't1',
			})
			.mockResolvedValueOnce({
				accessKeyId: 'AKIDROLE2',
				secretAccessKey: 's2',
				sessionToken: 't2',
			});
		const { fetch, requests } = recordRequests();
		const model = createModel({ id: CLAUDE, region: 'eu-central-1', credentialProvider }, fetch);

		await generateText({ model, prompt: 'Hi', maxRetries: 0 });
		await generateText({ model, prompt: 'Hi', maxRetries: 0 });

		expect(requests.map(({ url }) => url)).toEqual([
			'https://bedrock-runtime.eu-central-1.amazonaws.com/model/us.anthropic.claude-opus-4-6-v1/converse',
			'https://bedrock-runtime.eu-central-1.amazonaws.com/model/us.anthropic.claude-opus-4-6-v1/converse',
		]);
		expect(requests.map(({ headers }) => headers.get('authorization'))).toEqual([
			expect.stringContaining('Credential=AKIDROLE1/'),
			expect.stringContaining('Credential=AKIDROLE2/'),
		]);
		expect(requests.map(({ headers }) => headers.get('x-amz-security-token'))).toEqual([
			't1',
			't2',
		]);
	});

	it.each([
		{
			name: 'the regional endpoint',
			baseURL: undefined,
			url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/us.anthropic.claude-opus-4-6-v1/converse',
		},
		{
			name: 'the regional endpoint for an empty base URL',
			baseURL: '',
			url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/us.anthropic.claude-opus-4-6-v1/converse',
		},
		{
			name: 'the endpoint override',
			baseURL: 'https://vpce-0abc.bedrock-runtime.us-east-1.vpce.amazonaws.com/',
			url: 'https://vpce-0abc.bedrock-runtime.us-east-1.vpce.amazonaws.com/model/us.anthropic.claude-opus-4-6-v1/converse',
		},
	])('signs static keys and calls $name', async ({ baseURL, url }) => {
		const { fetch, requests } = recordRequests();
		const model = createModel(
			{ id: CLAUDE, ...STATIC_KEYS, sessionToken: 'static-token', baseURL },
			fetch,
		);

		await generateText({ model, prompt: 'Hi', maxRetries: 0 });

		expect(requests[0].url).toBe(url);
		expect(requests[0].headers.get('authorization')).toContain('Credential=AKIDSTATIC/');
		expect(requests[0].headers.get('x-amz-security-token')).toBe('static-token');
	});

	it('does not take the session token of the host for static keys', async () => {
		vi.stubEnv('AWS_SESSION_TOKEN', 'host-token');
		const { fetch, requests } = recordRequests();
		const model = createModel({ id: CLAUDE, ...STATIC_KEYS }, fetch);

		try {
			await generateText({ model, prompt: 'Hi', maxRetries: 0 });
		} finally {
			vi.unstubAllEnvs();
		}

		expect(requests[0].headers.get('authorization')).toContain('Credential=AKIDSTATIC/');
		expect(requests[0].headers.has('x-amz-security-token')).toBe(false);
	});
});

describe('Bedrock prompt caching', () => {
	function makeAgent(modelId: string, fetch: typeof globalThis.fetch) {
		return new Agent('bedrock-agent')
			.model({ id: modelId, ...STATIC_KEYS })
			.instructions('You are helpful.', { providerOptions: ANTHROPIC_MARKER })
			.volatileInstructionsProvider(async () => await Promise.resolve('Time: 10:00'))
			.modelFetch(fetch);
	}

	it('turns Anthropic markers into cache points and reports cache tokens', async () => {
		const { fetch, requests } = recordRequests(() =>
			converseReply([{ text: 'Hi' }], {
				usage: { cacheReadInputTokens: 900, cacheWriteInputTokens: 100 },
			}),
		);

		const result = await makeAgent(CLAUDE, fetch).generate('hi', {
			providerOptions: ANTHROPIC_MARKER,
		});

		expect(requests[0].body.system).toEqual([
			{ text: 'You are helpful.' },
			CACHE_POINT,
			{ text: '\n\nTime: 10:00' },
		]);
		expect(requests[0].body.messages).toEqual([
			{ role: 'user', content: [{ text: 'hi' }, CACHE_POINT] },
		]);
		expect(result.usage).toMatchObject({
			promptTokens: 1010,
			inputTokenDetails: { noCache: 10, cacheRead: 900, cacheWrite: 100 },
		});
	});

	it.each([
		{ name: 'adds no TTL to the runtime cache points', promptCaching: true, cachePoints: 2 },
		{
			name: 'adds no cache point when prompt caching is off',
			promptCaching: false,
			cachePoints: 0,
		},
	])('$name', async ({ promptCaching, cachePoints }) => {
		const { fetch, requests } = recordRequests();
		const agent = new Agent('bedrock-agent')
			.model({ id: CLAUDE, ...STATIC_KEYS })
			.instructions('You are helpful.')
			.promptCaching({ enabled: promptCaching })
			.modelFetch(fetch);

		await agent.generate('hi');

		expect(countCachePoints(requests[0].body)).toBe(cachePoints);
		expect(JSON.stringify(requests[0].body)).not.toContain('ttl');
	});

	it('sends no cache point to a model family other than Claude', async () => {
		const { fetch, requests } = recordRequests();

		await makeAgent('aws-bedrock/amazon.nova-pro-v1:0', fetch).generate('hi', {
			providerOptions: ANTHROPIC_MARKER,
		});

		expect(countCachePoints(requests[0].body)).toBe(0);
	});

	it('replays signed thinking and caches up to the latest tool result in a tool loop', async () => {
		const { fetch, requests } = recordRequests((call) =>
			call === 1
				? converseReply(
						[
							{ reasoningContent: { reasoningText: { text: 'Look it up.', signature: 'sig-1' } } },
							{ toolUse: { toolUseId: 'tooluse_1', name: 'lookup', input: { q: 'a' } } },
						],
						{ stopReason: 'tool_use' },
					)
				: converseReply([{ text: 'Done' }]),
		);
		const agent = makeAgent(CLAUDE, fetch)
			.thinking('aws-bedrock', { mode: 'adaptive', effort: 'high' })
			.tool(
				new Tool('lookup')
					.description('Looks up a value')
					.input(z.object({ q: z.string() }))
					.handler(async ({ q }) => await Promise.resolve({ value: q }))
					.build(),
			);

		await agent.generate('hi', { providerOptions: ANTHROPIC_MARKER });

		expect(requests[0].body.additionalModelRequestFields).toEqual({
			thinking: { type: 'adaptive', display: 'summarized' },
			output_config: { effort: 'high' },
		});
		expect(requests[1].body.messages.at(-2)?.content[0]).toEqual({
			reasoningContent: { reasoningText: { text: 'Look it up.', signature: 'sig-1' } },
		});
		expect(requests[1].body.messages.at(-1)?.content.at(-1)).toEqual(CACHE_POINT);
		expect(countCachePoints(requests[1].body)).toBe(2);
	});
});

describe('Bedrock output limit', () => {
	it('keeps a fixed thinking budget inside the agent output limit', async () => {
		const { fetch, requests } = recordRequests();
		const agent = new Agent('bedrock-agent')
			.model({ id: 'aws-bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0', ...STATIC_KEYS })
			.instructions('You are helpful.')
			.thinking('aws-bedrock', { mode: 'adaptive', effort: 'high' })
			.maxOutputTokens(32_000)
			.modelFetch(fetch);

		await agent.generate('hi');

		expect(requests[0].body.inferenceConfig).toEqual({ maxTokens: 32_000 });
		expect(requests[0].body.additionalModelRequestFields).toEqual({
			thinking: { type: 'enabled', budget_tokens: 10_000 },
		});
	});
});
