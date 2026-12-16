import { setModelUsageSink, type ModelUsageRecord } from '@n8n/ai-utilities/model-usage';
import { generateText } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';

import { createModel } from '../model/model-factory';

const anthropicResponse = () =>
	Response.json({
		id: 'msg_1',
		type: 'message',
		role: 'assistant',
		model: 'claude-x-20260101',
		content: [{ type: 'text', text: 'OK' }],
		stop_reason: 'end_turn',
		usage: { input_tokens: 10, output_tokens: 2 },
	});

describe('createModel model usage', () => {
	let records: ModelUsageRecord[];

	beforeEach(() => {
		records = [];
		setModelUsageSink({ write: (record) => records.push(record) });
	});

	afterEach(() => setModelUsageSink(undefined));

	it('reports the calls of a built model with its provider and the credential of the host', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(anthropicResponse());
		const model = createModel(
			{ id: 'anthropic/claude-x', apiKey: 'test-key', modelUsageCredential: { id: 'cred-1' } },
			fetch,
		);

		await generateText({ model, prompt: 'hi', maxRetries: 0 });

		expect(records).toEqual([
			expect.objectContaining({
				provider: 'anthropic',
				model: 'claude-x-20260101',
				inputTokens: 10,
				outputTokens: 2,
				credential: { id: 'cred-1' },
			}),
		]);
	});

	it('keeps the usage credential out of the provider request', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(anthropicResponse());
		const model = createModel(
			{ id: 'anthropic/claude-x', apiKey: 'test-key', modelUsageCredential: { id: 'cred-1' } },
			fetch,
		);

		await generateText({ model, prompt: 'hi', maxRetries: 0 });

		const [, init] = fetch.mock.calls[0];
		expect(JSON.stringify(init)).not.toContain('cred-1');
	});

	it('keeps only the ID or the manager of the usage credential in the record', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(anthropicResponse());
		const credential = { id: 'cred-1', apiKey: 'secret' } as { id: string };
		const model = createModel(
			{ id: 'anthropic/claude-x', apiKey: 'test-key', modelUsageCredential: credential },
			fetch,
		);

		await generateText({ model, prompt: 'hi', maxRetries: 0 });

		expect(records[0].credential).toEqual({ id: 'cred-1' });
	});

	it('reports Gateway credits calls as managed by the AI gateway', async () => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(anthropicResponse());
		const model = createModel(
			{
				id: 'anthropic/claude-x',
				apiKey: 'test-key',
				modelUsageCredential: { managedBy: 'aiGateway' },
			},
			fetch,
		);

		await generateText({ model, prompt: 'hi', maxRetries: 0 });

		expect(records[0].credential).toEqual({ managedBy: 'aiGateway' });
	});

	it('reports the calls of a prebuilt model object', async () => {
		const prebuilt = new MockLanguageModelV3({
			provider: 'custom.chat',
			modelId: 'custom-model',
			doGenerate: async () => ({
				content: [{ type: 'text', text: 'OK' }],
				finishReason: { unified: 'stop', raw: 'stop' },
				usage: {
					inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
					outputTokens: { total: 1, text: 1, reasoning: undefined },
				},
				warnings: [],
			}),
		});

		await generateText({ model: createModel(prebuilt), prompt: 'hi' });

		expect(records).toEqual([expect.objectContaining({ provider: 'custom', inputTokens: 3 })]);
	});
});
