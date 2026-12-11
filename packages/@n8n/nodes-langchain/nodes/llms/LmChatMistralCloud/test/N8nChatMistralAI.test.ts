import { HTTPClient } from '@mistralai/mistralai/lib/http.js';
import { makeN8nLlmFailedAttemptHandler } from '@n8n/ai-utilities';
import { wrapLangChainParserError } from '@utils/output_parsers/langchainParserError';
import {
	NodeApiError,
	NodeOperationError,
	type INode,
	type ISupplyDataFunctions,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { N8nChatMistralAI } from '../N8nChatMistralAI';

describe('N8nChatMistralAI', () => {
	const node = mock<INode>({ type: '@n8n/n8n-nodes-langchain.lmChatMistralCloud' });
	const ctx = mock<ISupplyDataFunctions>({ getNode: () => node });

	it('should preserve successful responses', async () => {
		const onFailedAttempt = vi.fn();
		const model = new N8nChatMistralAI({
			apiKey: 'test-api-key',
			model: 'test-model',
			maxRetries: 0,
			httpClient: new HTTPClient({
				fetcher: async () =>
					Response.json({
						id: 'test-id',
						object: 'chat.completion',
						created: 1234567890,
						model: 'test-model',
						choices: [
							{
								index: 0,
								message: { role: 'assistant', content: 'OK' },
								finish_reason: 'stop',
							},
						],
						usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
					}),
			}),
			onFailedAttempt,
		});

		const response = await model.invoke('Hello');

		expect(response.content).toBe('OK');
		expect(onFailedAttempt).not.toHaveBeenCalled();
	});

	it.each(['invoke', 'stream'] as const)(
		'should classify a Mistral billing response during %s as a warning',
		async (method) => {
			const fetcher = vi
				.fn()
				.mockImplementation(async () =>
					Response.json(
						{ message: 'Insufficient credits', request_id: 'req_test' },
						{ status: 402 },
					),
				);
			const model = new N8nChatMistralAI({
				apiKey: 'test-api-key',
				model: 'test-model',
				maxRetries: 0,
				httpClient: new HTTPClient({ fetcher }),
				onFailedAttempt: makeN8nLlmFailedAttemptHandler(ctx),
			});
			const run = async () => {
				if (method === 'invoke') {
					return await model.invoke('Hello');
				}

				for await (const chunk of await model.stream('Hello')) {
					void chunk;
				}

				return undefined;
			};

			const error = await run().catch((caught: unknown) => caught);

			expect(error).toBeInstanceOf(NodeApiError);
			expect(error).toMatchObject({
				httpCode: '402',
				level: 'warning',
				cause: { name: 'SDKError', statusCode: 402 },
			});
			expect(fetcher).toHaveBeenCalledTimes(1);

			const agentError = new NodeOperationError(
				node,
				wrapLangChainParserError(error, node, 0, { enrichNonParserErrors: true }),
			);

			expect(agentError.level).toBe('warning');
		},
	);

	it('should preserve server errors', async () => {
		const model = new N8nChatMistralAI({
			apiKey: 'test-api-key',
			model: 'test-model',
			maxRetries: 0,
			httpClient: new HTTPClient({
				fetcher: async () => Response.json({ message: 'Service unavailable' }, { status: 503 }),
			}),
			onFailedAttempt: makeN8nLlmFailedAttemptHandler(ctx),
		});

		await expect(model.invoke('Hello')).rejects.toMatchObject({
			name: 'SDKError',
			statusCode: 503,
		});
	});

	it('should not rewrite the status of rate-limit errors that mention validation in the body', async () => {
		const fetcher = vi
			.fn()
			.mockImplementation(async () =>
				Response.json(
					{ message: 'Request validation failed, retry later' },
					{ status: 429, headers: { 'retry-after': '2' } },
				),
			);
		const model = new N8nChatMistralAI({
			apiKey: 'test-api-key',
			model: 'test-model',
			maxRetries: 0,
			httpClient: new HTTPClient({ fetcher }),
			onFailedAttempt: makeN8nLlmFailedAttemptHandler(ctx),
		});

		const error = (await model.invoke('Hello').catch((caught: unknown) => caught)) as {
			name: string;
			status: number;
			statusCode: number;
			retryAfterMs: number;
		};

		expect(error).toMatchObject({
			name: 'SDKError',
			status: 429,
			statusCode: 429,
			retryAfterMs: 2000,
		});
	});
});
