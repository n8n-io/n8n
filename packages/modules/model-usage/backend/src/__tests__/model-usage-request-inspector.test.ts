import type { ModelUsageRecord } from '@n8n/ai-utilities/model-usage';
import type { ModelUsageRequest } from 'n8n-core';

import { inspectModelCall, type ModelCallRecorder } from '../model-usage-request-inspector';

const context = {
	callerType: 'node' as const,
	workflowId: 'wf-1',
	executionId: 'exec-1',
	executionMode: 'manual',
	nodeName: 'HTTP Request',
	nodeType: 'n8n-nodes-base.httpRequest',
	projectId: 'project-1',
	userId: 'user-1',
};

const request = (change: Partial<ModelUsageRequest>): ModelUsageRequest => ({
	context,
	url: 'https://api.openai.com/v1/chat/completions',
	method: 'POST',
	requestBody: { model: 'gpt-4o', messages: [{ role: 'user', content: 'Hi' }] },
	credentialTypes: ['openAiApi'],
	credentials: { openAiApi: { id: 'cred-1', name: 'OpenAI' } },
	credentialType: 'openAiApi',
	...change,
});

const openAiCompletion = {
	id: 'chatcmpl-1',
	model: 'gpt-4o-2024-08-06',
	usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
};

const sse = (...events: object[]) =>
	events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n';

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

describe('inspectModelCall', () => {
	let written: ModelUsageRecord[];
	let withoutUsage: string[];
	let sink: ModelCallRecorder;

	beforeEach(() => {
		written = [];
		withoutUsage = [];
		sink = {
			write: (record) => written.push(record),
			countCallWithoutUsage: (apiFormat) => withoutUsage.push(apiFormat),
		};
	});

	/** Sends a whole response through a new inspector and returns the one record it wrote. */
	const recordOfResponse = (change: Partial<ModelUsageRequest>, body: unknown) => {
		const inspector = inspectModelCall(request(change), sink);
		inspector?.onResponse(body);
		expect(written).toHaveLength(1);
		return written[0];
	};

	/** Streams the body in small chunks through a new inspector and returns its one record. */
	const recordOfStream = (change: Partial<ModelUsageRequest>, body: string | Buffer) => {
		const inspector = inspectModelCall(request(change), sink);
		const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
		for (let i = 0; i < bytes.length; i += 7) inspector?.onStreamChunk(bytes.subarray(i, i + 7));
		inspector?.onStreamEnd(true);
		expect(written).toHaveLength(1);
		return written[0];
	};

	it('records an OpenAI call with the node context and the credential that pays', () => {
		const record = recordOfResponse({}, openAiCompletion);

		expect(record).toMatchObject({
			provider: 'openai',
			model: 'gpt-4o-2024-08-06',
			providerResponseId: 'chatcmpl-1',
			inputTokens: 12,
			outputTokens: 5,
			capturedBy: 'http',
			credential: { id: 'cred-1' },
			context,
		});
		expect(record.startedAt).toBeInstanceOf(Date);
	});

	it('records an OpenAI-format call with a DeepSeek credential as deepseek', () => {
		const record = recordOfResponse(
			{
				url: 'https://api.deepseek.com/v1/chat/completions',
				credentialTypes: ['deepSeekApi'],
				credentials: { deepSeekApi: { id: 'cred-2', name: 'DeepSeek' } },
				credentialType: 'deepSeekApi',
			},
			{ ...openAiCompletion, model: 'deepseek-chat' },
		);

		expect(record).toMatchObject({
			provider: 'deepseek',
			model: 'deepseek-chat',
			credential: { id: 'cred-2' },
		});
	});

	it.each([
		[
			'Anthropic',
			{
				url: 'https://api.anthropic.com/v1/messages',
				requestBody: { model: 'claude-sonnet-4-5', messages: [], max_tokens: 10 },
				credentialTypes: ['anthropicApi'],
				credentials: { anthropicApi: { id: 'cred-3', name: 'Anthropic' } },
				credentialType: 'anthropicApi',
			},
			{
				id: 'msg_1',
				type: 'message',
				model: 'claude-sonnet-4-5',
				usage: { input_tokens: 10, output_tokens: 7 },
			},
			{ provider: 'anthropic', model: 'claude-sonnet-4-5', inputTokens: 10, outputTokens: 7 },
		],
		[
			'Gemini, with the model from the URL',
			{
				url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
				requestBody: { contents: [{ parts: [{ text: 'Hi' }] }] },
				credentialTypes: ['googlePalmApi'],
				credentials: { googlePalmApi: { id: 'cred-4', name: 'Gemini' } },
				credentialType: 'googlePalmApi',
			},
			{ usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7 } },
			{ provider: 'google', model: 'gemini-2.5-flash', inputTokens: 11, outputTokens: 7 },
		],
		[
			'Azure OpenAI, with the deployment as the model when the response names none',
			{
				url: 'https://my-resource.openai.azure.com/openai/deployments/my-gpt-4o/chat/completions',
				requestBody: { messages: [{ role: 'user', content: 'Hi' }] },
				credentialTypes: ['azureOpenAiApi'],
				credentials: { azureOpenAiApi: { id: 'cred-5', name: 'Azure' } },
				credentialType: 'azureOpenAiApi',
			},
			{ id: 'chatcmpl-2', usage: { prompt_tokens: 3, completion_tokens: 2 } },
			{ provider: 'azure-openai', model: 'my-gpt-4o', inputTokens: 3, outputTokens: 2 },
		],
		[
			'AWS Bedrock Converse',
			{
				url: 'https://bedrock-runtime.eu-west-1.amazonaws.com/model/amazon.nova-pro-v1%3A0/converse',
				requestBody: { messages: [{ role: 'user', content: [{ text: 'Hi' }] }] },
				credentialTypes: ['aws'],
				credentials: { aws: { id: 'cred-6', name: 'AWS' } },
				credentialType: 'aws',
			},
			{ output: {}, stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 5 } },
			{ provider: 'aws-bedrock', inputTokens: 12, outputTokens: 5, credential: { id: 'cred-6' } },
		],
		[
			'Claude on AWS Bedrock InvokeModel, which answers in the Anthropic format',
			{
				url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/anthropic.claude-3-5-sonnet-20240620-v1%3A0/invoke',
				requestBody: { anthropic_version: 'bedrock-2023-05-31', messages: [], max_tokens: 10 },
				credentialTypes: ['aws'],
				credentials: { aws: { id: 'cred-6', name: 'AWS' } },
				credentialType: 'aws',
			},
			{
				id: 'msg_bdrk_1',
				type: 'message',
				model: 'claude-3-5-sonnet-20240620',
				usage: { input_tokens: 9, output_tokens: 4 },
			},
			// The Bedrock ID of the path, which the Bedrock prices list, not the Anthropic ID.
			{
				provider: 'aws-bedrock',
				model: 'anthropic.claude-3-5-sonnet-20240620-v1:0',
				inputTokens: 9,
				outputTokens: 4,
			},
		],
		[
			'Claude on Vertex AI, which bills as its own host',
			{
				url: 'https://us-east5-aiplatform.googleapis.com/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-sonnet-4@20250514:rawPredict',
				requestBody: { anthropic_version: 'vertex-2023-10-16', messages: [], max_tokens: 10 },
				credentialTypes: ['googleApi'],
				credentials: { googleApi: { id: 'cred-7', name: 'Google' } },
				credentialType: 'googleApi',
			},
			{ id: 'msg_vrtx_1', type: 'message', usage: { input_tokens: 8, output_tokens: 3 } },
			{ provider: 'google-vertex-anthropic', model: 'claude-sonnet-4@20250514' },
		],
		[
			'Claude on Vertex AI, with the model of the path over the one in the response',
			{
				url: 'https://us-east5-aiplatform.googleapis.com/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-sonnet-4@20250514:rawPredict',
				requestBody: { anthropic_version: 'vertex-2023-10-16', messages: [], max_tokens: 10 },
				credentialTypes: ['googleApi'],
				credentials: { googleApi: { id: 'cred-7', name: 'Google' } },
				credentialType: 'googleApi',
			},
			{
				id: 'msg_vrtx_2',
				type: 'message',
				model: 'claude-sonnet-4-20250514',
				usage: { input_tokens: 8, output_tokens: 3 },
			},
			{ provider: 'google-vertex-anthropic', model: 'claude-sonnet-4@20250514' },
		],
		[
			'Gemini on Vertex AI with a service account, which bills as Vertex AI',
			{
				url: 'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent',
				requestBody: { contents: [{ parts: [{ text: 'Hi' }] }] },
				credentialTypes: ['googleApi'],
				credentials: { googleApi: { id: 'cred-7', name: 'Google' } },
				credentialType: 'googleApi',
			},
			{ usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7 } },
			{ provider: 'google-vertex', model: 'gemini-2.5-flash' },
		],
		[
			'Azure OpenAI with a generic header credential, which bills as Azure',
			{
				url: 'https://my-resource.openai.azure.com/openai/deployments/my-gpt-4o/chat/completions',
				requestBody: { messages: [{ role: 'user', content: 'Hi' }] },
				credentialTypes: ['httpHeaderAuth'],
				credentials: { httpHeaderAuth: { id: 'cred-8', name: 'Azure key' } },
				credentialType: 'httpHeaderAuth',
			},
			{ id: 'chatcmpl-3', usage: { prompt_tokens: 3, completion_tokens: 2 } },
			{ provider: 'azure-openai', model: 'my-gpt-4o' },
		],
	])('records a whole response of %s', (_case, change, body, expected) => {
		expect(recordOfResponse(change, body)).toMatchObject(expected);
	});

	it('records an OpenAI stream from its usage chunk', () => {
		const record = recordOfStream(
			{
				requestBody: {
					model: 'gpt-4o',
					messages: [],
					stream: true,
					stream_options: { include_usage: true },
				},
			},
			sse(
				{ id: 'chatcmpl-3', model: 'gpt-4o', choices: [{ delta: { content: 'Hi' } }] },
				{ id: 'chatcmpl-3', model: 'gpt-4o', choices: [], usage: openAiCompletion.usage },
			),
		);

		expect(record).toMatchObject({ provider: 'openai', inputTokens: 12, outputTokens: 5 });
	});

	it('records an AWS Bedrock Converse stream from its binary event frames', () => {
		const record = recordOfStream(
			{
				url: 'https://bedrock-runtime.eu-west-1.amazonaws.com/model/amazon.nova-pro-v1%3A0/converse-stream',
				requestBody: { messages: [] },
				credentialTypes: ['aws'],
				credentials: { aws: { id: 'cred-6', name: 'AWS' } },
				credentialType: 'aws',
			},
			Buffer.concat([
				eventStreamFrame('messageStart', { role: 'assistant' }),
				eventStreamFrame('contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'Hi' } }),
				eventStreamFrame('metadata', { usage: { inputTokens: 12, outputTokens: 5 } }),
			]),
		);

		expect(record).toMatchObject({ provider: 'aws-bedrock', inputTokens: 12, outputTokens: 5 });
	});

	it('reads an Ollama stream one JSON object per line', () => {
		const body =
			[
				{ model: 'llama3.2', message: { content: 'Hel' }, done: false },
				{ model: 'llama3.2', done: true, prompt_eval_count: 26, eval_count: 5 },
			]
				.map((line) => JSON.stringify(line))
				.join('\n') + '\n';

		const record = recordOfStream(
			{
				url: 'http://localhost:11434/api/chat',
				requestBody: { model: 'llama3.2', messages: [] },
				credentialTypes: ['ollamaApi'],
				credentials: { ollamaApi: { id: 'cred-8', name: 'Ollama' } },
				credentialType: 'ollamaApi',
			},
			body,
		);

		expect(record).toMatchObject({ provider: 'ollama', model: 'llama3.2', inputTokens: 26 });
	});

	it('records what a stream that stopped early read', () => {
		const inspector = inspectModelCall(request({}), sink);

		inspector?.onStreamChunk(
			Buffer.from(sse({ id: 'chatcmpl-4', choices: [], usage: openAiCompletion.usage })),
		);
		inspector?.onStreamEnd(false);

		expect(written).toEqual([expect.objectContaining({ inputTokens: 12, outputTokens: 5 })]);
	});

	it('counts no call without usage for a stream that closed before any chunk', () => {
		inspectModelCall(request({}), sink)?.onStreamEnd(false);

		expect(written).toEqual([]);
		expect(withoutUsage).toEqual([]);
	});

	it.each([
		['text/event-stream; charset=utf-8', true],
		['application/x-ndjson', true],
		['application/json', true],
		['application/vnd.amazon.eventstream', true],
		['audio/mpeg', false],
		['image/png', false],
	])('reads a stream of %s: %s', (contentType, reads) => {
		expect(inspectModelCall(request({}), sink)?.readsStream(contentType)).toBe(reads);
	});

	it.each([
		[
			'a request to an API that is no model',
			{ url: 'https://api.example.com/v1/items', requestBody: { name: 'x' } },
		],
		[
			'a request without a body',
			{ url: 'https://api.example.com/v1/items', requestBody: undefined },
		],
	])('inspects no %s', (_case, change) => {
		expect(inspectModelCall(request(change), sink)).toBeUndefined();
	});

	it('records the long cache writes of an Anthropic call', () => {
		const record = recordOfResponse(
			{
				url: 'https://api.anthropic.com/v1/messages',
				requestBody: { model: 'claude-sonnet-4-5', messages: [], max_tokens: 10 },
				credentialTypes: ['anthropicApi'],
				credentialType: 'anthropicApi',
			},
			{
				id: 'msg_2',
				type: 'message',
				model: 'claude-sonnet-4-5',
				usage: {
					input_tokens: 10,
					output_tokens: 7,
					cache_creation_input_tokens: 20,
					cache_creation: { ephemeral_5m_input_tokens: 15, ephemeral_1h_input_tokens: 5 },
				},
			},
		);

		expect(record).toMatchObject({ cacheWriteTokens: 20, cacheWriteLongTtlTokens: 5 });
	});

	it('marks the counts of an OpenAI stream without usage as estimated', () => {
		const chunk = (content: string) => ({
			id: 'chatcmpl-5',
			object: 'chat.completion.chunk',
			model: 'gpt-4o',
			choices: [{ index: 0, delta: { content } }],
		});
		const record = recordOfStream(
			{
				requestBody: {
					model: 'gpt-4o',
					messages: [{ role: 'user', content: 'Hello there' }],
					stream: true,
				},
			},
			sse(chunk('Hi, '), chunk('how are you?')),
		);

		expect(record).toMatchObject({ usageEstimated: true, provider: 'openai' });
		expect(record.outputTokens).toBeGreaterThan(0);
	});

	it('writes nothing for a model call whose response has no usage, and counts it', () => {
		inspectModelCall(request({}), sink)?.onResponse({ error: { message: 'overloaded' } });

		expect(written).toEqual([]);
		expect(withoutUsage).toEqual(['openai']);
	});

	it('counts no call without usage for a response that has usage', () => {
		inspectModelCall(request({}), sink)?.onResponse(openAiCompletion);

		expect(withoutUsage).toEqual([]);
	});
});
