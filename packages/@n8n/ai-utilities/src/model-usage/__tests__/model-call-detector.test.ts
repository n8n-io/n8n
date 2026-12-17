import { runInNewContext } from 'node:vm';

import { detectModelCall, type ModelApiFormat } from '../model-call-detector';

const chat = { messages: [{ role: 'user', content: 'Hello' }] };
const geminiContents = { contents: [{ role: 'user', parts: [{ text: 'Hello' }] }] };

describe('detectModelCall', () => {
	describe('model calls', () => {
		it.each<[string, string, unknown, ModelApiFormat, string | undefined]>([
			[
				'OpenAI Chat Completions',
				'https://api.openai.com/v1/chat/completions',
				{ model: 'gpt-4o', ...chat },
				'openai',
				'gpt-4o',
			],
			[
				'OpenAI Responses',
				'https://api.openai.com/v1/responses',
				{ model: 'gpt-4.1', input: 'Hello' },
				'openai',
				'gpt-4.1',
			],
			[
				'OpenAI legacy completions with token IDs',
				'https://api.openai.com/v1/completions',
				{ model: 'gpt-3.5-turbo-instruct', prompt: [1, 2, 3] },
				'openai',
				'gpt-3.5-turbo-instruct',
			],
			[
				'Anthropic Messages, a JSON string with leading whitespace',
				'https://api.anthropic.com/v1/messages',
				`\n  ${JSON.stringify({ model: 'claude-sonnet-4-5', max_tokens: 1024, ...chat })}`,
				'anthropic',
				'claude-sonnet-4-5',
			],
			[
				'Gemini API',
				'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
				{ contents: [{ role: 'user', parts: [{ text: 'Hello' }] }] },
				'gemini',
				'gemini-2.5-flash',
			],
			[
				'Gemini API stream, with its query',
				'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse',
				{ contents: [] },
				'gemini',
				'gemini-2.5-pro',
			],
			[
				'Gemini tuned model',
				'https://generativelanguage.googleapis.com/v1beta/tunedModels/my-model-123:generateContent',
				{ contents: [] },
				'gemini',
				'my-model-123',
			],
			[
				'Vertex AI Gemini',
				'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1/publishers/google/models/gemini-2.0-flash:generateContent',
				{ contents: [] },
				'gemini',
				'gemini-2.0-flash',
			],
			[
				'Vertex AI Anthropic',
				'https://us-east5-aiplatform.googleapis.com/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-sonnet-4@20250514:rawPredict',
				{ anthropic_version: 'vertex-2023-10-16', max_tokens: 1024, ...chat },
				'anthropic',
				'claude-sonnet-4@20250514',
			],
			[
				'Vertex AI Anthropic stream',
				'https://us-east5-aiplatform.googleapis.com/v1/projects/p/locations/us-east5/publishers/anthropic/models/claude-haiku-4-5:streamRawPredict',
				{ anthropic_version: 'vertex-2023-10-16', ...chat },
				'anthropic',
				'claude-haiku-4-5',
			],
			[
				'Azure OpenAI chat, the deployment names the model',
				'https://my-resource.openai.azure.com/openai/deployments/my-gpt-4o/chat/completions?api-version=2024-10-21',
				chat,
				'openai',
				'my-gpt-4o',
			],
			[
				'Azure OpenAI Responses',
				'https://my-resource.openai.azure.com/openai/deployments/my-gpt-4o/responses',
				{ input: 'Hello' },
				'openai',
				'my-gpt-4o',
			],
			[
				'AWS Bedrock invoke',
				'https://bedrock-runtime.us-east-1.amazonaws.com/model/anthropic.claude-3-5-sonnet-20240620-v1%3A0/invoke',
				JSON.stringify({ anthropic_version: 'bedrock-2023-05-31', max_tokens: 1024, ...chat }),
				'bedrock-invoke',
				'anthropic.claude-3-5-sonnet-20240620-v1:0',
			],
			[
				'AWS Bedrock invoke stream',
				'https://bedrock-runtime.us-east-1.amazonaws.com/model/meta.llama3-70b-instruct-v1%3A0/invoke-with-response-stream',
				{ prompt: 'Hello', max_gen_len: 512 },
				'bedrock-invoke',
				'meta.llama3-70b-instruct-v1:0',
			],
			[
				'AWS Bedrock converse',
				'https://bedrock-runtime.eu-west-1.amazonaws.com/model/amazon.nova-pro-v1%3A0/converse',
				{ messages: [{ role: 'user', content: [{ text: 'Hello' }] }] },
				'bedrock-converse',
				'amazon.nova-pro-v1:0',
			],
			[
				'AWS Bedrock converse stream, through a VPC endpoint',
				'https://vpce-123.bedrock-runtime.us-east-1.vpce.amazonaws.com/model/us.anthropic.claude-sonnet-4-20250514-v1%3A0/converse-stream',
				{ messages: [] },
				'bedrock-converse',
				'us.anthropic.claude-sonnet-4-20250514-v1:0',
			],
			[
				'OpenRouter gateway',
				'https://openrouter.ai/api/v1/chat/completions',
				{ model: 'anthropic/claude-sonnet-4', ...chat },
				'openai',
				'anthropic/claude-sonnet-4',
			],
			[
				'Self-hosted server on a path that no rule knows',
				'http://llm.internal:8080/generate',
				{ model: 'mistral-7b', prompt: 'Hello' },
				'openai',
				'mistral-7b',
			],
			[
				'Gemini through a gateway that keeps the body',
				'https://gateway.example.com/google/v1/generate',
				geminiContents,
				'gemini',
				undefined,
			],
			[
				'Alibaba Cloud DashScope',
				'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/text-generation/generation',
				{ model: 'qwen-plus', input: { messages: chat.messages }, parameters: {} },
				'dashscope',
				'qwen-plus',
			],
			[
				'Ollama chat',
				'http://localhost:11434/api/chat',
				{ model: 'llama3.2', ...chat, stream: false },
				'ollama',
				'llama3.2',
			],
			[
				'Ollama generate',
				'http://localhost:11434/api/generate',
				{ model: 'llama3.2', prompt: 'Hello' },
				'ollama',
				'llama3.2',
			],
			[
				'Databricks serving endpoint',
				'https://adb-123.azuredatabricks.net/serving-endpoints/my-llama/invocations',
				chat,
				'openai',
				'my-llama',
			],
			[
				'Chat completions without a model (Jina Deep Research)',
				'https://deepsearch.jina.ai/v1/chat/completions',
				chat,
				'openai',
				undefined,
			],
			[
				'Azure OpenAI embeddings',
				'https://my-resource.openai.azure.com/openai/deployments/my-embeddings/embeddings',
				{ input: 'Hello' },
				'openai',
				'my-embeddings',
			],
			[
				'Mistral conversations',
				'https://api.mistral.ai/v1/conversations',
				{ model: 'mistral-medium-latest', inputs: 'Hello' },
				'openai',
				'mistral-medium-latest',
			],
			[
				'OpenAI Responses with a stored prompt that names the model',
				'https://api.openai.com/v1/responses',
				{ prompt: { id: 'pmpt_123' }, input: 'Hello' },
				'openai',
				undefined,
			],
			[
				'Ollama embeddings',
				'http://localhost:11434/api/embed',
				{ model: 'nomic-embed-text', input: 'Hello' },
				'ollama',
				'nomic-embed-text',
			],
			[
				'Alibaba Cloud DashScope embeddings',
				'https://dashscope-intl.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding',
				{ model: 'text-embedding-v3', input: { texts: ['Hello'] } },
				'dashscope',
				'text-embedding-v3',
			],
			[
				'Anthropic Messages with a trailing slash',
				'https://proxy.example.com/v1/messages/',
				{ model: 'claude-sonnet-4-5', ...chat },
				'anthropic',
				'claude-sonnet-4-5',
			],
			[
				'Chat completions without a model, with a trailing slash',
				'https://deepsearch.jina.ai/v1/chat/completions/',
				chat,
				'openai',
				undefined,
			],
		])('%s', (_name, url, body, format, model) => {
			const call = detectModelCall(url, body);

			expect(call).toEqual({ body: expect.any(Object), model, format });
		});

		it('hands on the parsed body', () => {
			const body = { model: 'gpt-4o', ...chat };

			expect(detectModelCall('https://api.openai.com/v1/chat/completions', body)?.body).toBe(body);
			expect(
				detectModelCall('https://api.openai.com/v1/chat/completions', JSON.stringify(body))?.body,
			).toEqual(body);
		});

		it('reads a body object from another realm, such as a vm context', () => {
			const body: unknown = runInNewContext('({ model: "gpt-4o", messages: [] })');

			expect(detectModelCall('https://api.openai.com/v1/chat/completions', body)?.model).toBe(
				'gpt-4o',
			);
		});

		it('takes the model from the URL when the body names another one', () => {
			const call = detectModelCall(
				'https://my-resource.openai.azure.com/openai/deployments/my-deployment/chat/completions',
				{ model: 'gpt-4o', ...chat },
			);

			expect(call?.model).toBe('my-deployment');
		});
	});

	describe('other requests', () => {
		it.each<[string, string, unknown]>([
			[
				'OpenAI assistant, with a model',
				'https://api.openai.com/v1/assistants',
				{ model: 'gpt-4o', instructions: 'Be brief' },
			],
			['OpenAI model list', 'https://api.openai.com/v1/models', undefined],
			[
				'Gemini model list',
				'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
				undefined,
			],
			[
				'Mistral batch job',
				'https://api.mistral.ai/v1/batch/jobs',
				{ model: 'mistral-ocr-latest', endpoint: '/v1/ocr', input_files: [] },
			],
			[
				'Slack message',
				'https://slack.com/api/chat.postMessage',
				'{"channel":"C123","text":"Hello"}',
			],
			[
				'Discord message on a messages path',
				'https://discord.com/api/v10/channels/1/messages',
				{ content: 'Hello' },
			],
			[
				'CRM record with a car model',
				'https://api.example.com/v1/vehicles',
				{ model: 'Golf', make: 'VW', year: 2020 },
			],
			['Form body', 'https://api.example.com/v1/token', 'grant_type=client_credentials&model=x'],
			['JSON array', 'https://api.example.com/v1/items', '[{"model":"x","messages":[]}]'],
			[
				'Malformed JSON that names a model',
				'https://api.example.com/v1/items',
				'{"model": "x", "messages": [}',
			],
			['Buffer body', 'https://api.example.com/upload', Buffer.from('{"model":"x","messages":[]}')],
			['No body', 'https://api.example.com/v1/items', undefined],
			[
				'Bedrock path without a JSON body',
				'https://bedrock-runtime.us-east-1.amazonaws.com/model/x/invoke',
				'not json',
			],
			[
				'A model path in the query, for example a redirect',
				'https://api.example.com/hook?next=/v1/chat/completions',
				{ event: 'done' },
			],
			[
				'Azure OpenAI speech on a deployment',
				'https://my-resource.openai.azure.com/openai/deployments/tts/audio/speech',
				{ input: 'Hello', voice: 'alloy' },
			],
			[
				'Gemini token count',
				'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:countTokens',
				{ contents: [] },
			],
			[
				'Gemini context cache',
				'https://generativelanguage.googleapis.com/v1beta/cachedContents',
				{ model: 'models/gemini-2.5-flash', contents: [] },
			],
			[
				'Anthropic token count',
				'https://api.anthropic.com/v1/messages/count_tokens',
				{ model: 'claude-sonnet-4-5', ...chat },
			],
			[
				'OpenAI Responses token count',
				'https://api.openai.com/v1/responses/input_tokens',
				{ model: 'gpt-4.1', input: 'Hello' },
			],
			[
				'A model with an empty input',
				'https://api.example.com/v1/items',
				{ model: 'Golf', input: null },
			],
			[
				'Vertex AI Anthropic token count',
				'https://us-east5-aiplatform.googleapis.com/v1/projects/p/locations/us-east5/publishers/anthropic/models/count-tokens:rawPredict',
				{ model: 'claude-sonnet-4-5', ...chat },
			],
			[
				'Anthropic token count with a trailing slash',
				'https://proxy.example.com/v1/messages/count_tokens/',
				{ model: 'claude-sonnet-4-5', ...chat },
			],
			[
				'OpenAI speech',
				'https://api.openai.com/v1/audio/speech',
				{ model: 'tts-1', input: 'Hello', voice: 'alloy' },
			],
			[
				'OpenAI moderation',
				'https://api.openai.com/v1/moderations',
				{ model: 'omni-moderation-latest', input: 'Hello' },
			],
			[
				'A list request with an empty body on a model path',
				'https://api.openai.com/v1/chat/completions',
				{},
			],
			[
				'A CMS body with contents that are no Gemini turns',
				'https://cms.example.com/v1/pages',
				{ contents: [{ type: 'paragraph', text: 'Hello' }] },
			],
			[
				'A form-data body, which is a stream',
				'https://api.openai.com/v1/chat/completions',
				Object.assign({ model: 'gpt-4o', ...chat }, { pipe: () => {} }),
			],
		])('%s', (_name, url, body) => {
			expect(detectModelCall(url, body)).toBeUndefined();
		});
	});

	describe('speed', () => {
		afterEach(() => vi.restoreAllMocks());

		// Twenty thousand records of about 500 characters each: a body that a sync node sends.
		const largeBody = JSON.stringify({
			records: Array.from({ length: 20_000 }, (_, index) => ({
				id: index,
				name: `Record ${index}`,
				notes: 'x'.repeat(450),
			})),
		});

		it('never parses a string body that cannot be a model call', () => {
			const vehicles = JSON.stringify({
				records: Array.from({ length: 1_000 }, (_, id) => ({ id, model: 'Golf', make: 'VW' })),
			});
			const parse = vi.spyOn(JSON, 'parse');

			detectModelCall('https://api.example.com/v1/records', largeBody);
			detectModelCall('https://crm.example.com/v1/vehicles', vehicles);
			detectModelCall(
				'https://cms.example.com/v1/pages',
				JSON.stringify({ pages: [{ contents: [{ text: 'Hello' }] }] }),
			);
			detectModelCall('https://slack.com/api/chat.postMessage', '{"channel":"C1","text":"Hi"}');
			detectModelCall('https://api.example.com/v1/token', 'grant_type=client_credentials');

			expect(parse).not.toHaveBeenCalled();
		});

		it('never parses the body of a path that bills no tokens', () => {
			const parse = vi.spyOn(JSON, 'parse');
			const modelCallBody = JSON.stringify({ model: 'claude-sonnet-4-5', ...chat });

			detectModelCall('https://api.anthropic.com/v1/messages/count_tokens', modelCallBody);
			detectModelCall('https://proxy.example.com/v1/moderations', modelCallBody);

			expect(parse).not.toHaveBeenCalled();
		});

		it('parses a body at most once', () => {
			const parse = vi.spyOn(JSON, 'parse');

			detectModelCall(
				'https://api.openai.com/v1/chat/completions',
				JSON.stringify({ model: 'x', ...chat }),
			);
			detectModelCall(
				'https://bedrock-runtime.us-east-1.amazonaws.com/model/x/invoke',
				'{"model": [}',
			);

			expect(parse).toHaveBeenCalledTimes(2);
		});

		it('rejects a large body that is not a model call in a few milliseconds', () => {
			const start = performance.now();
			for (let run = 0; run < 10; run++)
				detectModelCall('https://api.example.com/v1/records', largeBody);
			const millisecondsPerCall = (performance.now() - start) / 10;

			// The body is about 10 MB. The check reads it without parsing or copying it.
			expect(largeBody.length).toBeGreaterThan(9_000_000);
			// Loose, so that a busy CI runner does not fail it. The parse spy above is the exact check.
			expect(millisecondsPerCall).toBeLessThan(250);
		});
	});
});
