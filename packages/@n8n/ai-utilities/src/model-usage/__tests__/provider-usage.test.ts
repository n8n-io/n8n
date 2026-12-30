import {
	createUsageReader,
	parseProviderUsage,
	type TokenCounter,
	type UsageReaderOptions,
} from '../provider-usage';

const sse = (...events: object[]) =>
	events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';

const readInChunks = (body: string, size: number, options?: UsageReaderOptions) => {
	const reader = createUsageReader(options);
	const bytes = Buffer.from(body, 'utf8');
	for (let i = 0; i < bytes.length; i += size) reader.push(bytes.subarray(i, i + size));
	return reader.result();
};

/** Cuts the body into chunks of random sizes. The seed keeps each run the same. */
const readInRandomChunks = (body: string | Buffer, seed: number, options?: UsageReaderOptions) => {
	let state = seed;
	const nextSize = () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return 1 + (state % 97);
	};
	const reader = createUsageReader(options);
	const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
	for (let i = 0; i < bytes.length; ) {
		const size = nextSize();
		reader.push(bytes.subarray(i, i + size));
		i += size;
	}
	return reader.result();
};

/**
 * One frame of an AWS event stream: its length, its header length, a checksum, string headers,
 * the JSON payload and a checksum. The checksums are zero: the reader does not check them.
 */
function eventStreamFrame(eventType: string, payload: object) {
	const header = (name: string, value: string) => {
		const length = Buffer.alloc(2);
		length.writeUInt16BE(value.length);
		return Buffer.concat([
			Buffer.from([name.length]),
			Buffer.from(name),
			Buffer.from([7]),
			length,
			Buffer.from(value),
		]);
	};
	const headers = Buffer.concat([
		header(':event-type', eventType),
		header(':content-type', 'application/json'),
		header(':message-type', 'event'),
	]);
	const body = Buffer.from(JSON.stringify(payload));
	const prelude = Buffer.alloc(12);
	prelude.writeUInt32BE(12 + headers.length + body.length + 4, 0);
	prelude.writeUInt32BE(headers.length, 4);
	return Buffer.concat([prelude, headers, body, Buffer.alloc(4)]);
}

/** An InvokeModel stream frame: the model's own event in base64 `bytes`. */
const invokeModelFrame = (event: object) =>
	eventStreamFrame('chunk', { bytes: Buffer.from(JSON.stringify(event)).toString('base64') });

/** What a reported usage without cache writes has besides its counts. */
const reportedWithoutCacheWrites = {
	cacheWriteTokens: 0,
	cacheWriteLongTtlTokens: 0,
	estimated: false,
};

describe('parseProviderUsage', () => {
	it('reads an OpenAI chat completion, with cached and reasoning tokens', () => {
		expect(
			parseProviderUsage({
				id: 'chatcmpl-1',
				model: 'o4-mini',
				usage: {
					prompt_tokens: 11,
					completion_tokens: 7,
					prompt_tokens_details: { cached_tokens: 3 },
					completion_tokens_details: { reasoning_tokens: 5 },
				},
			}),
		).toEqual({
			provider: 'openai',
			model: 'o4-mini',
			providerResponseId: 'chatcmpl-1',
			inputTokens: 11,
			outputTokens: 7,
			reasoningTokens: 5,
			cacheReadTokens: 3,
			...reportedWithoutCacheWrites,
		});
	});

	it('counts reasoning as output when a compatible server leaves it out of completion_tokens', () => {
		// xAI Grok: reasoning only in the details and the total.
		const usage = parseProviderUsage({
			model: 'grok-4',
			usage: {
				prompt_tokens: 32,
				completion_tokens: 9,
				total_tokens: 135,
				completion_tokens_details: { reasoning_tokens: 94 },
			},
		});

		expect(usage).toMatchObject({ inputTokens: 32, outputTokens: 103, reasoningTokens: 94 });
	});

	it('does not count a part of the total that is neither output nor reasoning as output', () => {
		const usage = parseProviderUsage({
			usage: { prompt_tokens: 32, completion_tokens: 9, total_tokens: 50 },
		});

		expect(usage).toMatchObject({ inputTokens: 32, outputTokens: 9 });
	});

	it('counts reasoning as output also when a compatible server reports no total', () => {
		const usage = parseProviderUsage({
			usage: {
				prompt_tokens: 32,
				completion_tokens: 9,
				completion_tokens_details: { reasoning_tokens: 94 },
			},
		});

		expect(usage).toMatchObject({ outputTokens: 94, reasoningTokens: 94 });
	});

	it('reads an OpenAI Responses result, with cached and reasoning tokens', () => {
		expect(
			parseProviderUsage({
				id: 'resp_1',
				object: 'response',
				model: 'gpt-5',
				usage: {
					input_tokens: 20,
					output_tokens: 5,
					input_tokens_details: { cached_tokens: 4 },
					output_tokens_details: { reasoning_tokens: 2 },
				},
			}),
		).toEqual({
			provider: 'openai',
			model: 'gpt-5',
			providerResponseId: 'resp_1',
			inputTokens: 20,
			outputTokens: 5,
			reasoningTokens: 2,
			cacheReadTokens: 4,
			...reportedWithoutCacheWrites,
		});
	});

	it('reads an Anthropic message, with cache tokens counted as input and the one-hour cache apart', () => {
		expect(
			parseProviderUsage({
				id: 'msg_1',
				type: 'message',
				model: 'claude-sonnet-4-5',
				usage: {
					input_tokens: 10,
					output_tokens: 7,
					cache_read_input_tokens: 100,
					cache_creation_input_tokens: 20,
					cache_creation: { ephemeral_5m_input_tokens: 15, ephemeral_1h_input_tokens: 5 },
				},
			}),
		).toEqual({
			provider: 'anthropic',
			model: 'claude-sonnet-4-5',
			providerResponseId: 'msg_1',
			inputTokens: 130,
			outputTokens: 7,
			reasoningTokens: 0,
			cacheReadTokens: 100,
			cacheWriteTokens: 20,
			cacheWriteLongTtlTokens: 5,
			estimated: false,
		});
	});

	it('reads a Gemini response, with thinking counted as output and tool input as input', () => {
		expect(
			parseProviderUsage({
				responseId: 'gem-1',
				modelVersion: 'gemini-2.5-pro',
				usageMetadata: {
					promptTokenCount: 11,
					toolUsePromptTokenCount: 4,
					candidatesTokenCount: 7,
					thoughtsTokenCount: 3,
					cachedContentTokenCount: 6,
				},
			}),
		).toEqual({
			provider: 'google',
			model: 'gemini-2.5-pro',
			providerResponseId: 'gem-1',
			inputTokens: 15,
			outputTokens: 10,
			reasoningTokens: 3,
			cacheReadTokens: 6,
			...reportedWithoutCacheWrites,
		});
	});

	it.each([
		[
			'AWS Bedrock Converse, with cache tokens counted as input',
			{
				output: { message: { role: 'assistant', content: [{ text: 'Hi' }] } },
				stopReason: 'end_turn',
				usage: {
					inputTokens: 12,
					outputTokens: 5,
					totalTokens: 137,
					cacheReadInputTokens: 100,
					cacheWriteInputTokens: 20,
				},
				metrics: { latencyMs: 300 },
			},
			{
				provider: 'aws-bedrock',
				inputTokens: 132,
				outputTokens: 5,
				cacheReadTokens: 100,
				cacheWriteTokens: 20,
			},
		],
		[
			'AWS Bedrock InvokeModel of an Anthropic model, in its own format',
			{
				id: 'msg_bdrk_1',
				type: 'message',
				model: 'claude-sonnet-4-5',
				usage: { input_tokens: 12, output_tokens: 5 },
			},
			{ provider: 'anthropic', providerResponseId: 'msg_bdrk_1', inputTokens: 12 },
		],
		[
			'AWS Bedrock InvokeModel of Amazon Nova, which answers like Converse',
			{ output: { message: {} }, usage: { inputTokens: 9, outputTokens: 3, totalTokens: 12 } },
			{ provider: 'aws-bedrock', inputTokens: 9, outputTokens: 3 },
		],
		[
			'AWS Bedrock InvokeModel of Meta Llama',
			{ generation: 'Hi', prompt_token_count: 12, generation_token_count: 5, stop_reason: 'stop' },
			{ provider: 'aws-bedrock', inputTokens: 12, outputTokens: 5 },
		],
		[
			'Alibaba Cloud DashScope, with reasoning tokens',
			{
				output: { choices: [{ message: { role: 'assistant', content: 'Hi' } }] },
				usage: {
					input_tokens: 12,
					output_tokens: 5,
					total_tokens: 17,
					output_tokens_details: { reasoning_tokens: 2 },
				},
				request_id: 'req-1',
			},
			{
				provider: 'alibaba',
				providerResponseId: 'req-1',
				inputTokens: 12,
				outputTokens: 5,
				reasoningTokens: 2,
			},
		],
		[
			'Cohere v2 Chat, with the billed units',
			{
				id: 'c-1',
				finish_reason: 'COMPLETE',
				message: { role: 'assistant', content: [{ type: 'text', text: 'Hi' }] },
				usage: {
					billed_units: { input_tokens: 10, output_tokens: 5 },
					tokens: { input_tokens: 70, output_tokens: 5 },
				},
			},
			{ provider: 'cohere', providerResponseId: 'c-1', inputTokens: 10, outputTokens: 5 },
		],
		[
			'Ollama chat',
			{
				model: 'llama3.2',
				message: { role: 'assistant', content: 'Hi' },
				done: true,
				prompt_eval_count: 26,
				eval_count: 5,
			},
			{ provider: 'ollama', model: 'llama3.2', inputTokens: 26, outputTokens: 5 },
		],
		[
			'Ollama embeddings',
			{ model: 'nomic-embed-text', embeddings: [[0.1, 0.2]], prompt_eval_count: 8 },
			{ provider: 'ollama', model: 'nomic-embed-text', inputTokens: 8, outputTokens: 0 },
		],
	])('reads %s', (_name, body, expected) => {
		expect(parseProviderUsage(body)).toMatchObject(expected);
		expect(parseProviderUsage(JSON.stringify(body))).toMatchObject(expected);
	});

	it.each([
		[
			'DeepSeek, which names cached input prompt_cache_hit_tokens',
			{
				usage: {
					prompt_tokens: 100,
					completion_tokens: 5,
					prompt_cache_hit_tokens: 80,
					prompt_cache_miss_tokens: 20,
				},
			},
			{ inputTokens: 100, cacheReadTokens: 80 },
		],
		[
			'Moonshot, which names cached input cached_tokens',
			{ usage: { prompt_tokens: 100, completion_tokens: 5, cached_tokens: 60 } },
			{ inputTokens: 100, cacheReadTokens: 60 },
		],
		[
			'Amazon Nova InvokeModel, which names its cache counts …TokenCount',
			{
				usage: {
					inputTokens: 10,
					outputTokens: 5,
					cacheReadInputTokenCount: 900,
					cacheWriteInputTokenCount: 40,
				},
			},
			{ inputTokens: 950, cacheReadTokens: 900, cacheWriteTokens: 40 },
		],
	])('reads the cached input of %s', (_name, body, expected) => {
		expect(parseProviderUsage(body)).toMatchObject(expected);
	});

	it('reads the usage at the end of a JSON body over 1 MB, such as a generated image', () => {
		const body = JSON.stringify({
			candidates: [
				{
					content: {
						parts: [{ inlineData: { mimeType: 'image/png', data: 'A'.repeat(2_000_000) } }],
					},
				},
			],
			usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1290 },
			modelVersion: 'gemini-2.5-flash-image',
			responseId: 'img-1',
		});

		expect(parseProviderUsage(body)).toMatchObject({
			provider: 'google',
			model: 'gemini-2.5-flash-image',
			providerResponseId: 'img-1',
			outputTokens: 1290,
		});
		expect(readInChunks(body, 1000)).toMatchObject({ outputTokens: 1290 });
	});

	describe('bodies over 1 MB, such as generated images', () => {
		const image = 'A'.repeat(1_100_000);

		it.each([
			[
				'an Anthropic message, named at its start',
				{
					id: 'msg_big',
					type: 'message',
					model: 'claude-sonnet-4-5',
					content: [{ type: 'text', text: image }],
					usage: { input_tokens: 10, output_tokens: 20 },
				},
				{
					provider: 'anthropic',
					providerResponseId: 'msg_big',
					model: 'claude-sonnet-4-5',
					outputTokens: 20,
				},
			],
			[
				'an OpenAI Responses result with a generated image',
				{
					id: 'resp_big',
					object: 'response',
					model: 'gpt-5',
					output: [{ type: 'image_generation_call', result: image }],
					usage: { input_tokens: 10, output_tokens: 1300 },
				},
				{ provider: 'openai', providerResponseId: 'resp_big', model: 'gpt-5', outputTokens: 1300 },
			],
			[
				// Its first "type" is the one of a nested output item, as in an Anthropic message.
				'an OpenAI Responses result whose first output item is a message',
				{
					id: 'resp_big',
					object: 'response',
					model: 'gpt-5',
					output: [
						{ type: 'message', content: [{ type: 'output_text', text: 'Here it is' }] },
						{ type: 'image_generation_call', result: image },
					],
					usage: { input_tokens: 10, output_tokens: 1300 },
				},
				{ provider: 'openai', providerResponseId: 'resp_big', model: 'gpt-5', outputTokens: 1300 },
			],
			[
				// A nested "object" of a tool input is the discriminator of OpenAI Responses.
				'an Anthropic message whose tool input names an object',
				{
					id: 'msg_big',
					type: 'message',
					model: 'claude-sonnet-4-5',
					content: [
						{ type: 'tool_use', id: 'toolu_1', name: 'save', input: { object: 'response' } },
						{ type: 'text', text: image },
					],
					usage: { input_tokens: 10, output_tokens: 20 },
				},
				{
					provider: 'anthropic',
					providerResponseId: 'msg_big',
					model: 'claude-sonnet-4-5',
					outputTokens: 20,
				},
			],
			[
				'a Gemini stream returned as one JSON array',
				[
					{ candidates: [{ content: { parts: [{ inlineData: { data: image } }] } }] },
					{
						usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1290 },
						modelVersion: 'gemini-x',
					},
				],
				{ provider: 'google', model: 'gemini-x', outputTokens: 1290 },
			],
			[
				'a body with the word usage after the usage object',
				{
					id: 'chatcmpl-big',
					model: 'gpt-4o',
					choices: [{ message: { content: image } }],
					usage: { prompt_tokens: 5, completion_tokens: 7 },
					metadata: { kind: 'usage' },
				},
				{ provider: 'openai', providerResponseId: 'chatcmpl-big', inputTokens: 5, outputTokens: 7 },
			],
		])('reads %s from its start and its end', (_name, body, expected) => {
			const text = JSON.stringify(body);

			expect(parseProviderUsage(text)).toMatchObject(expected);
			expect(readInChunks(text, 4096)).toMatchObject(expected);
		});

		it('reads the usage of an OpenAI Responses stream whose completed event is over 1 MB', () => {
			const body = sse(
				{ type: 'response.created', response: { id: 'resp_big', object: 'response', usage: null } },
				{
					type: 'response.completed',
					response: {
						id: 'resp_big',
						object: 'response',
						model: 'gpt-5',
						output: [{ type: 'image_generation_call', result: image }],
						usage: { input_tokens: 10, output_tokens: 1300 },
					},
				},
			);

			expect(readInChunks(body, 4096)).toMatchObject({
				provider: 'openai',
				providerResponseId: 'resp_big',
				outputTokens: 1300,
			});
		});

		it('skips a usage key that is not usage, such as one in echoed metadata', () => {
			const body = JSON.stringify({
				id: 'resp_big',
				object: 'response',
				output: [{ type: 'image_generation_call', result: image }],
				usage: { input_tokens: 10, output_tokens: 1300 },
				metadata: { usage: 'billing' },
			});

			const expected = { provider: 'openai', providerResponseId: 'resp_big', outputTokens: 1300 };
			expect(parseProviderUsage(body)).toMatchObject(expected);
			expect(readInChunks(body, 4096)).toMatchObject(expected);
		});

		it('reads the usage of a completed event over 1 MB whose keys follow the response', () => {
			// The key order of servers built on the openai-python types.
			const body = sse({
				type: 'response.completed',
				response: {
					id: 'resp_big',
					object: 'response',
					output: [{ type: 'image_generation_call', result: image }],
					usage: { input_tokens: 10, output_tokens: 1300 },
					metadata: {},
				},
				sequence_number: 42,
			});

			const expected = { provider: 'openai', providerResponseId: 'resp_big', outputTokens: 1300 };
			expect(parseProviderUsage(body)).toMatchObject(expected);
			expect(readInChunks(body, 4096)).toMatchObject(expected);
		});
	});

	it('reads bytes given as a Uint8Array or an ArrayBuffer', () => {
		const bytes = new TextEncoder().encode(
			JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 1 } }),
		);

		expect(parseProviderUsage(bytes)).toMatchObject({ inputTokens: 5 });
		expect(parseProviderUsage(bytes.buffer)).toMatchObject({ inputTokens: 5 });
	});

	it('reads a JSON body that starts with a byte order mark', () => {
		const body = `\uFEFF${JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 1 } })}`;

		expect(parseProviderUsage(body)).toMatchObject({ inputTokens: 5 });
	});

	it.each([
		['an Anthropic message', { type: 'message', usage: {} }],
		['a Gemini response', { usageMetadata: {} }],
		['a Cohere response', { usage: { billed_units: {} } }],
	])('returns undefined for a usage block without any count in %s', (_name, body) => {
		expect(parseProviderUsage(body)).toBeUndefined();
	});

	it('counts missing output tokens as 0, for example for embeddings', () => {
		expect(
			parseProviderUsage({ model: 'text-embedding-3-small', usage: { prompt_tokens: 8 } }),
		).toMatchObject({ inputTokens: 8, outputTokens: 0 });
	});

	it('counts a negative or non-number count as 0', () => {
		expect(
			parseProviderUsage({
				usage: {
					prompt_tokens: 8,
					completion_tokens: -3,
					prompt_tokens_details: { cached_tokens: '2' },
				},
			}),
		).toMatchObject({ inputTokens: 8, outputTokens: 0, cacheReadTokens: 0 });
	});

	it.each([
		['a body without a known usage block', { model: 'x', result: 'ok' }],
		['text that is not JSON', 'not json'],
		['malformed JSON', '{"usage": {"prompt_tokens": 1'],
		['a number', 42],
		['null', null],
		['undefined', undefined],
		['an empty Buffer', Buffer.alloc(0)],
	])('returns undefined for %s', (_name, body) => {
		expect(parseProviderUsage(body)).toBeUndefined();
	});

	it('reads a JSON body given as a Buffer, and a Gemini JSON array stream', () => {
		const body = Buffer.from(
			JSON.stringify({ id: 'c', usage: { prompt_tokens: 1, completion_tokens: 2 } }),
		);
		expect(parseProviderUsage(body)).toMatchObject({ inputTokens: 1, outputTokens: 2 });
		expect(
			parseProviderUsage(
				JSON.stringify([
					{ usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 } },
					{ usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4 } },
				]),
			),
		).toMatchObject({ inputTokens: 5, outputTokens: 4 });
	});
});

describe('createUsageReader', () => {
	const openAiChat = sse(
		{
			id: 'chatcmpl-1',
			model: 'gpt-4o',
			choices: [{ delta: { content: 'Grüße 👋' } }],
			usage: null,
		},
		{
			id: 'chatcmpl-1',
			model: 'gpt-4o',
			choices: [],
			usage: { prompt_tokens: 11, completion_tokens: 7 },
		},
	);
	const openAiResponses = sse(
		{ type: 'response.created', response: { id: 'resp_1', object: 'response', usage: null } },
		{ type: 'response.output_text.delta', delta: 'Hello' },
		{
			type: 'response.completed',
			response: { id: 'resp_1', object: 'response', usage: { input_tokens: 3, output_tokens: 2 } },
		},
	);
	const anthropic = sse(
		{
			type: 'message_start',
			message: {
				id: 'msg_1',
				model: 'claude-sonnet-4-5',
				usage: {
					input_tokens: 11,
					output_tokens: 1,
					cache_creation_input_tokens: 8,
					cache_creation: { ephemeral_1h_input_tokens: 8 },
				},
			},
		},
		{ type: 'content_block_delta', delta: { text: 'Hi' } },
		{ type: 'message_delta', usage: { output_tokens: 7 } },
	);
	const gemini = sse(
		{ responseId: 'g', usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1 } },
		{ responseId: 'g', usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 9 } },
	);

	it.each([
		[
			'OpenAI Chat',
			openAiChat,
			{ providerResponseId: 'chatcmpl-1', inputTokens: 11, outputTokens: 7 },
		],
		[
			'OpenAI Responses',
			openAiResponses,
			{ providerResponseId: 'resp_1', inputTokens: 3, outputTokens: 2 },
		],
		[
			'Anthropic, with the last output count as the total',
			anthropic,
			{ providerResponseId: 'msg_1', inputTokens: 19, outputTokens: 7, cacheWriteLongTtlTokens: 8 },
		],
		['Gemini, from the last frame with usage', gemini, { inputTokens: 5, outputTokens: 9 }],
	])('reads %s from a stream cut into random chunks', (_name, body, expected) => {
		const whole = readInChunks(body, 1_000_000);

		expect(whole).toMatchObject(expected);
		for (const seed of [1, 2, 3, 4, 5]) expect(readInRandomChunks(body, seed)).toEqual(whole);
	});

	it('reads a Cohere stream from its end event, with the ID of its start event', () => {
		const body = [
			'event: message-start',
			`data: ${JSON.stringify({ id: 'c-1', type: 'message-start', delta: { message: {} } })}`,
			'',
			'event: content-delta',
			`data: ${JSON.stringify({ type: 'content-delta', delta: { message: { content: { text: 'Hi' } } } })}`,
			'',
			'event: message-end',
			`data: ${JSON.stringify({
				type: 'message-end',
				delta: {
					finish_reason: 'COMPLETE',
					usage: { billed_units: { input_tokens: 10, output_tokens: 5 } },
				},
			})}`,
			'',
		].join('\n');
		const whole = readInChunks(body, 1_000_000);

		expect(whole).toMatchObject({
			provider: 'cohere',
			providerResponseId: 'c-1',
			inputTokens: 10,
			outputTokens: 5,
		});
		for (const seed of [1, 2, 3]) expect(readInRandomChunks(body, seed)).toEqual(whole);
	});

	it('reads an Ollama stream, one JSON object per line, when told so', () => {
		const body =
			[
				{ model: 'llama3.2', message: { content: 'Hel' }, done: false },
				{ model: 'llama3.2', message: { content: 'lo' }, done: false },
				{ model: 'llama3.2', done: true, prompt_eval_count: 26, eval_count: 5 },
			]
				.map((line) => JSON.stringify(line))
				.join('\n') + '\n';
		const options = { lineDelimitedJson: true };
		const whole = readInChunks(body, 1_000_000, options);

		expect(whole).toMatchObject({ provider: 'ollama', inputTokens: 26, outputTokens: 5 });
		for (const seed of [1, 2, 3]) expect(readInRandomChunks(body, seed, options)).toEqual(whole);
		// Read as one JSON body, the lines are no valid JSON.
		expect(readInChunks(body, 1_000_000)).toBeUndefined();
	});

	it('reads a whole Ollama answer as one line when told that the body is line-delimited', () => {
		const body = JSON.stringify({
			model: 'llama3.2',
			done: true,
			prompt_eval_count: 3,
			eval_count: 1,
		});

		expect(parseProviderUsage(body, { lineDelimitedJson: true })).toMatchObject({ inputTokens: 3 });
	});

	describe('OpenAI streams that report no usage', () => {
		const request = {
			model: 'gpt-4o',
			messages: [
				{ role: 'system', content: 'Be brief' },
				{ role: 'user', content: [{ type: 'text', text: 'Hello there' }, { type: 'image_url' }] },
			],
			stream: true,
		};
		const chunk = (delta: object) => ({
			id: 'chatcmpl-1',
			object: 'chat.completion.chunk',
			model: 'gpt-4o-2024-08-06',
			choices: [{ index: 0, delta }],
		});
		const body = sse(
			chunk({ role: 'assistant', content: '' }),
			chunk({ content: 'Hi ' }),
			chunk({ content: 'you' }),
			chunk({ tool_calls: [{ function: { name: 'lookup', arguments: '{"q":"x"}' } }] }),
		);
		const words: TokenCounter = (text) => text.split(/\s+/).filter(Boolean).length;

		it('estimates the usage from the request and the streamed text', () => {
			const usage = readInChunks(body, 1_000_000, { requestBody: request, countTokens: words });

			expect(usage).toEqual({
				provider: 'openai',
				model: 'gpt-4o-2024-08-06',
				providerResponseId: 'chatcmpl-1',
				// Two messages of 2 words, 3 tokens each to frame them, 3 to start the answer.
				inputTokens: 2 + 2 + 3 + 3 + 3,
				// "Hi ", "you" and the tool call, counted one piece at a time.
				outputTokens: 1 + 1 + 1,
				reasoningTokens: 0,
				cacheReadTokens: 0,
				...reportedWithoutCacheWrites,
				estimated: true,
			});
			for (const seed of [1, 2, 3]) {
				expect(
					readInRandomChunks(body, seed, { requestBody: request, countTokens: words }),
				).toEqual(usage);
			}
		});

		it('counts one token for each 4 characters without a token counter', () => {
			const usage = readInChunks(body, 1_000_000, { requestBody: request });

			// "Hi " and "you" are 3 characters each; the tool call `lookup{"q":"x"}` is 15.
			expect(usage).toMatchObject({ outputTokens: 1 + 1 + 4, estimated: true });
		});

		it('counts legacy function calling: functions in the request, function_call in the stream', () => {
			const functions = [{ name: 'lookup', parameters: { type: 'object' } }];
			const legacy = sse(
				chunk({ role: 'assistant', function_call: { name: 'lookup', arguments: '' } }),
				chunk({ function_call: { arguments: '{"q":"x"}' } }),
			);

			const usage = readInChunks(legacy, 1_000_000, {
				requestBody: { messages: [{ role: 'user', content: 'Hi' }], functions },
			});

			expect(usage).toMatchObject({
				// "Hi", 3 tokens to frame it, 3 to start the answer, and the functions.
				inputTokens: 1 + 3 + 3 + Math.ceil(JSON.stringify(functions).length / 4),
				// "lookup" is 6 characters, and `{"q":"x"}` is 9.
				outputTokens: 2 + 3,
				estimated: true,
			});
		});

		it('counts the legacy function calls of earlier assistant messages as input', () => {
			const usage = readInChunks(body, 1_000_000, {
				requestBody: {
					messages: [
						{ role: 'user', content: 'Hi' },
						{
							role: 'assistant',
							content: null,
							function_call: { name: 'look up', arguments: 'q' },
						},
					],
				},
				countTokens: words,
			});

			// "Hi" and the call `look upq`, 3 tokens each to frame them, 3 to start the answer.
			expect(usage).toMatchObject({ inputTokens: 1 + 2 + 3 + 3 + 3 });
		});

		it('counts a failing token counter by length, and never throws', () => {
			const failing: TokenCounter = () => {
				throw new Error('tokenizer failed');
			};

			expect(
				readInChunks(body, 1_000_000, { requestBody: request, countTokens: failing }),
			).toMatchObject({
				outputTokens: 1 + 1 + 4,
				estimated: true,
			});
		});

		it.each([
			// The texts join to "Hello there you": 3 words.
			['a list of texts', ['Hello there', ' you'], 3],
			['a list of token IDs', [15496, 612, 345], 3],
		])('counts a completion prompt that is %s', (_name, prompt, inputTokens) => {
			const completion = sse({
				id: 'cmpl-1',
				object: 'text_completion',
				choices: [{ text: 'Hi' }],
			});

			expect(
				readInChunks(completion, 1_000_000, { requestBody: { prompt }, countTokens: words }),
			).toMatchObject({ inputTokens });
		});

		it.each([
			['no number', Number.NaN],
			['a negative number', -1],
		])('counts by length when the token counter gives %s', (_name, value) => {
			expect(
				readInChunks(body, 1_000_000, { requestBody: request, countTokens: () => value }),
			).toMatchObject({ outputTokens: 1 + 1 + 4 });
		});

		it('rounds a count that is not a whole number', () => {
			expect(
				readInChunks(body, 1_000_000, { requestBody: request, countTokens: () => 1.4 }),
			).toMatchObject({ outputTokens: 1 + 1 + 1 });
		});

		it('counts reasoning that compatible servers stream as reasoning', () => {
			const reasoning = sse(chunk({ reasoning: 'think hard' }), chunk({ content: 'Hi' }));

			expect(
				readInChunks(reasoning, 1_000_000, { requestBody: request, countTokens: words }),
			).toMatchObject({ outputTokens: 2 + 1 });
		});

		it('counts the reasoning field when the reasoning_content field is empty', () => {
			const empty = sse(
				chunk({ reasoning_content: '', reasoning: 'think hard' }),
				chunk({ content: 'Hi' }),
			);

			expect(
				readInChunks(empty, 1_000_000, { requestBody: request, countTokens: words }),
			).toMatchObject({ outputTokens: 2 + 1 });
		});

		it('counts reasoning once when a server streams it in both reasoning fields', () => {
			// Some vLLM versions sent both names during the rename.
			const both = sse(
				chunk({ reasoning_content: 'think hard', reasoning: 'think hard' }),
				chunk({ content: 'Hi' }),
			);

			expect(
				readInChunks(both, 1_000_000, { requestBody: request, countTokens: words }),
			).toMatchObject({ outputTokens: 2 + 1 });
		});

		it('counts each prompt of a batch on its own, also nested token IDs', () => {
			const completion = sse({ id: 'cmpl-2', object: 'text_completion', choices: [{ text: '' }] });
			const read = (prompt: unknown) =>
				readInChunks(completion, 1_000_000, { requestBody: { prompt } })?.inputTokens;

			// "ab" and "cd" are 1 token each at 4 characters per token; joined they would be 1.
			expect(read(['ab', 'cd'])).toBe(2);
			expect(read([[1, 2], [3]])).toBe(3);
		});

		it('does not count tokens when the request asks the stream to report its usage', () => {
			const countTokens = vi.fn(words);

			readInChunks(body, 1_000_000, {
				requestBody: { ...request, stream_options: { include_usage: true } },
				countTokens,
			});

			expect(countTokens).not.toHaveBeenCalled();
		});

		it('takes the reported usage over an estimate', () => {
			const reported =
				body.replace('data: [DONE]\n\n', '') +
				sse({
					id: 'chatcmpl-1',
					object: 'chat.completion.chunk',
					choices: [],
					usage: { prompt_tokens: 11, completion_tokens: 7 },
				});

			expect(readInChunks(reported, 1_000_000, { requestBody: request })).toMatchObject({
				inputTokens: 11,
				outputTokens: 7,
				estimated: false,
			});
		});

		it('does not estimate without the request body, or for a stream of another format', () => {
			expect(readInChunks(body, 1_000_000)).toBeUndefined();
			expect(
				readInChunks(sse({ type: 'content_block_delta', delta: { text: 'Hi' } }), 1_000_000, {
					requestBody: request,
				}),
			).toBeUndefined();
		});
	});

	describe('AWS Bedrock event streams', () => {
		const converseStream = Buffer.concat([
			eventStreamFrame('messageStart', { role: 'assistant' }),
			eventStreamFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Hi' } }),
			eventStreamFrame('messageStop', { stopReason: 'end_turn' }),
			eventStreamFrame('metadata', {
				usage: { inputTokens: 12, outputTokens: 5, totalTokens: 20, cacheReadInputTokens: 3 },
				metrics: { latencyMs: 300 },
			}),
		]);
		const invokeModelStream = Buffer.concat([
			invokeModelFrame({
				type: 'message_start',
				message: {
					id: 'msg_bdrk_1',
					model: 'claude-sonnet-4-5',
					usage: { input_tokens: 12, output_tokens: 1 },
				},
			}),
			invokeModelFrame({ type: 'content_block_delta', delta: { text: 'Hi' } }),
			invokeModelFrame({ type: 'message_delta', usage: { output_tokens: 5 } }),
			invokeModelFrame({
				type: 'message_stop',
				'amazon-bedrock-invocationMetrics': {
					inputTokenCount: 12,
					outputTokenCount: 5,
					invocationLatency: 900,
					firstByteLatency: 300,
				},
			}),
		]);

		it.each([
			[
				'ConverseStream, from its metadata event',
				converseStream,
				{ provider: 'aws-bedrock', inputTokens: 15, outputTokens: 5, cacheReadTokens: 3 },
			],
			[
				'InvokeModel of Claude, from its own events, which keep the cache details',
				invokeModelStream,
				{
					provider: 'anthropic',
					model: 'claude-sonnet-4-5',
					providerResponseId: 'msg_bdrk_1',
					inputTokens: 12,
					outputTokens: 5,
				},
			],
		])('reads %s, also from random chunks', (_name, body, expected) => {
			const whole = parseProviderUsage(body);

			expect(whole).toMatchObject(expected);
			for (const seed of [1, 2, 3, 4, 5]) expect(readInRandomChunks(body, seed)).toEqual(whole);
		});

		it('reads InvokeModel of a model without usage events from the invocation metrics', () => {
			const body = Buffer.concat([
				invokeModelFrame({ generation: 'Hi', prompt_token_count: null, stop_reason: null }),
				invokeModelFrame({
					generation: '',
					stop_reason: 'stop',
					'amazon-bedrock-invocationMetrics': { inputTokenCount: 9, outputTokenCount: 4 },
				}),
			]);

			expect(parseProviderUsage(body)).toMatchObject({
				provider: 'aws-bedrock',
				inputTokens: 9,
				outputTokens: 4,
			});
		});

		it('keeps the one-hour cache writes of Claude on Bedrock over the invocation metrics', () => {
			const body = Buffer.concat([
				invokeModelFrame({
					type: 'message_start',
					message: {
						id: 'msg_bdrk_2',
						usage: {
							input_tokens: 10,
							output_tokens: 1,
							cache_creation_input_tokens: 500,
							cache_creation: { ephemeral_1h_input_tokens: 500 },
						},
					},
				}),
				invokeModelFrame({ type: 'message_delta', usage: { output_tokens: 3 } }),
				invokeModelFrame({
					type: 'message_stop',
					'amazon-bedrock-invocationMetrics': { inputTokenCount: 10, outputTokenCount: 3 },
				}),
			]);

			expect(parseProviderUsage(body)).toMatchObject({
				inputTokens: 510,
				cacheWriteTokens: 500,
				cacheWriteLongTtlTokens: 500,
			});
		});

		it('raises the counts of Claude on Bedrock to the invocation metrics when they are higher', () => {
			const body = Buffer.concat([
				invokeModelFrame({
					type: 'message_start',
					message: { id: 'msg_bdrk_3', usage: { input_tokens: 10, output_tokens: 1 } },
				}),
				// No message_delta: the output count of message_start is not the total.
				invokeModelFrame({
					type: 'message_stop',
					'amazon-bedrock-invocationMetrics': { inputTokenCount: 10, outputTokenCount: 42 },
				}),
			]);

			expect(parseProviderUsage(body)).toMatchObject({
				providerResponseId: 'msg_bdrk_3',
				inputTokens: 10,
				outputTokens: 42,
			});
		});

		it('keeps the usage read before a malformed frame', () => {
			const broken = Buffer.alloc(16);
			broken.writeUInt32BE(10, 0);

			expect(parseProviderUsage(Buffer.concat([converseStream, broken]))).toMatchObject({
				inputTokens: 15,
			});
		});

		it('reads a large frame that arrives in many small chunks in linear time', () => {
			const body = Buffer.concat([
				eventStreamFrame('contentBlockDelta', { delta: { text: 'x'.repeat(900_000) } }),
				converseStream,
			]);
			const start = performance.now();

			const reader = createUsageReader();
			for (let i = 0; i < body.length; i += 1024) reader.push(body.subarray(i, i + 1024));

			expect(reader.result()).toMatchObject({ inputTokens: 15 });
			// About 4 ms with linear buffering. Copying the partial frame on each chunk took over 100 ms.
			expect(performance.now() - start).toBeLessThan(100);
		});

		it('skips a frame over the size limit and still reads the frames after it', () => {
			const body = Buffer.concat([
				eventStreamFrame('contentBlockDelta', { delta: { text: 'x'.repeat(1_100_000) } }),
				converseStream,
			]);

			expect(parseProviderUsage(body)).toMatchObject({ inputTokens: 15, outputTokens: 5 });
			expect(readInRandomChunks(body, 7)).toMatchObject({ inputTokens: 15, outputTokens: 5 });
		});

		it('returns undefined for a malformed frame, and keeps no frame data', () => {
			const tooShort = Buffer.alloc(16);
			tooShort.writeUInt32BE(10, 0);

			expect(parseProviderUsage(tooShort)).toBeUndefined();
			expect(parseProviderUsage(Buffer.from([0, 0, 0]))).toBeUndefined();
		});
	});

	it('reads a long SSE line that arrives in many small chunks in linear time', () => {
		const body =
			`data: ${JSON.stringify({ x: 'y'.repeat(900_000) })}\n\n` +
			sse({ id: 'c', choices: [], usage: { prompt_tokens: 1, completion_tokens: 2 } });
		const start = performance.now();

		expect(readInChunks(body, 1024)).toMatchObject({ inputTokens: 1, outputTokens: 2 });
		// About 4 ms when only new text is searched for line ends. Searching the whole line on each
		// chunk took over 200 ms.
		expect(performance.now() - start).toBeLessThan(100);
	});

	it('gives the same result when it is read twice', () => {
		const reader = createUsageReader({ requestBody: { messages: [] } });
		reader.push(
			sse({ object: 'chat.completion.chunk', choices: [{ delta: { content: 'Hello' } }] }).replace(
				'data: [DONE]\n\n',
				'data: {"object":"chat.completion.chunk","choices":[{"delta":{"content":"again"}}]}',
			),
		);

		const first = reader.result();

		expect(reader.result()).toEqual(first);
		expect(reader.isDone()).toBe(true);
	});

	it('reads an event that spans several data lines, and events without blank lines between them', () => {
		const multiLine =
			'data: {\ndata: "id": "c-1",\ndata: "usage": {"prompt_tokens": 4, "completion_tokens": 2}\ndata: }\n\n';
		const noBlankLines =
			'data: {"id":"c-2","choices":[{"delta":{"content":"Hi"}}]}\ndata: {"id":"c-2","usage":{"prompt_tokens":6,"completion_tokens":3}}\n';

		expect(readInChunks(multiLine, 5)).toMatchObject({ providerResponseId: 'c-1', inputTokens: 4 });
		expect(readInChunks(noBlankLines, 5)).toMatchObject({
			providerResponseId: 'c-2',
			inputTokens: 6,
		});
	});

	it('reads an AWS event stream given as Uint8Array chunks', () => {
		const frame = eventStreamFrame('metadata', { usage: { inputTokens: 3, outputTokens: 1 } });
		const reader = createUsageReader();
		for (let i = 0; i < frame.length; i += 7) reader.push(new Uint8Array(frame.subarray(i, i + 7)));

		expect(reader.result()).toMatchObject({ provider: 'aws-bedrock', inputTokens: 3 });
	});

	it.each([
		[
			'Alibaba Cloud DashScope, whose events repeat the running usage',
			sse(
				{
					output: { text: 'Hel' },
					usage: { input_tokens: 12, output_tokens: 1 },
					request_id: 'req-1',
				},
				{
					output: { text: 'lo' },
					usage: { input_tokens: 12, output_tokens: 5 },
					request_id: 'req-1',
				},
			),
			{ provider: 'alibaba', providerResponseId: 'req-1', inputTokens: 12, outputTokens: 5 },
		],
		[
			'an OpenAI Responses stream that ends failed, with the billed usage',
			sse(
				{ type: 'response.created', response: { id: 'resp_2', object: 'response', usage: null } },
				{
					type: 'response.failed',
					response: {
						id: 'resp_2',
						object: 'response',
						usage: { input_tokens: 30, output_tokens: 8 },
					},
				},
			),
			{ provider: 'openai', providerResponseId: 'resp_2', inputTokens: 30, outputTokens: 8 },
		],
	])('reads %s from random chunks', (_name, body, expected) => {
		const whole = readInChunks(body, 1_000_000);

		expect(whole).toMatchObject(expected);
		for (const seed of [1, 2, 3]) expect(readInRandomChunks(body, seed)).toEqual(whole);
	});

	it('keeps text in order when a text chunk follows a byte chunk that ends in a character', () => {
		const reader = createUsageReader();
		// The first byte of "ü" ends the byte chunk; the decoder holds it.
		reader.push(Buffer.concat([Buffer.from('data: {"id":"'), Buffer.from([0xc3])]));
		reader.push('","usage":{"prompt_tokens":2,"completion_tokens":1}}\n\n');

		// The held byte becomes a replacement character in its place, not after the line.
		expect(reader.result()).toMatchObject({ providerResponseId: '\uFFFD', inputTokens: 2 });
	});

	it('does not parse a line over 1 MB that arrives in one chunk', () => {
		const line = `data: ${JSON.stringify({ id: 'big', choices: [{ text: 'x'.repeat(1_100_000) }], usage: { prompt_tokens: 3, completion_tokens: 4 } })}\n\n`;
		const parse = vi.spyOn(JSON, 'parse');

		expect(readInChunks(line, line.length)).toMatchObject({ inputTokens: 3, outputTokens: 4 });
		expect(parse.mock.calls.every(([text]) => String(text).length < 1_000_000)).toBe(true);
		parse.mockRestore();
	});

	it('reads Anthropic SSE when a running total also raises input and cache counts', () => {
		const body = sse(
			{
				type: 'message_start',
				message: { id: 'msg_1', model: 'claude-x', usage: { input_tokens: 11, output_tokens: 1 } },
			},
			{
				type: 'message_delta',
				usage: { input_tokens: 40, cache_read_input_tokens: 5, output_tokens: 9 },
			},
		);
		expect(readInChunks(body, 1000)).toMatchObject({
			inputTokens: 45,
			cacheReadTokens: 5,
			outputTokens: 9,
		});
	});

	it('reads the billed usage of an OpenAI Responses stream that ends incomplete', () => {
		const body = sse(
			{ type: 'response.created', response: { id: 'resp_1', object: 'response', usage: null } },
			{
				type: 'response.incomplete',
				response: {
					id: 'resp_1',
					object: 'response',
					model: 'o4-mini',
					usage: { input_tokens: 20, output_tokens: 4096 },
				},
			},
		);
		expect(readInChunks(body, 1000)).toMatchObject({ inputTokens: 20, outputTokens: 4096 });
	});

	it('skips one SSE line over 1 MB and still reads the usage after it', () => {
		const image = `data: ${JSON.stringify({ image: 'x'.repeat(1_100_000) })}\n\n`;
		const body =
			image + sse({ id: 'c', choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } });
		expect(readInChunks(body, 64_000)).toMatchObject({ inputTokens: 3, outputTokens: 2 });
	});

	it('stops at once on a body that is neither JSON nor SSE, such as audio', () => {
		const reader = createUsageReader();
		reader.push(Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x0f, 0x00, 0x00]));

		expect(reader.isDone()).toBe(true);
		expect(parseProviderUsage(Buffer.alloc(20_000_000, 0xff))).toBeUndefined();
	});

	it('gives up on a JSON body over 1 MB', () => {
		const body = JSON.stringify({ usage: { prompt_tokens: 1 }, padding: 'x'.repeat(1_100_000) });
		expect(readInChunks(body, 64_000)).toBeUndefined();
	});

	it('returns undefined for a stream with malformed lines and no usage', () => {
		expect(readInChunks('data: {"broken\n\ndata: [DONE]\n\n', 7)).toBeUndefined();
	});
});
