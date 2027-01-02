import type { Serialized } from '@langchain/core/load/serializable';
import type { BaseMessage, UsageMetadata } from '@langchain/core/messages';
import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import type { ChatGeneration, Generation, LLMResult } from '@langchain/core/outputs';
import type { INode, ISupplyDataFunctions } from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import type { Mock, Mocked } from 'vitest';

import * as logAiEventModule from 'src/utils/log-ai-event';
import type { TokensUsageParser } from 'src/utils/n8n-llm-tracing';
import {
	anthropicTokensUsageParser,
	N8nLlmTracing,
	openAiTokensUsageParser,
	usageMetadataTokensUsageParser,
} from 'src/utils/n8n-llm-tracing';
import * as tokenEstimatorModule from 'src/utils/tokenizer/token-estimator';

// Mock the dependencies
vi.mock('src/utils/log-ai-event', () => ({
	logAiEvent: vi.fn(),
}));

vi.mock('src/utils/tokenizer/token-estimator', () => ({
	estimateTokensFromStringList: vi.fn().mockResolvedValue(100),
}));

const logAiEvent = vi.mocked(logAiEventModule.logAiEvent);
const estimateTokensFromStringList = vi.mocked(tokenEstimatorModule.estimateTokensFromStringList);

function isJsonRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the json payload N8nLlmTracing emitted to addOutputData, without casting the mock call to `any`. */
function getEmittedJson(addOutputDataMock: {
	mock: { calls: ReadonlyArray<readonly unknown[]> };
}): Record<string, unknown> {
	const call = addOutputDataMock.mock.calls[0];
	const runData: unknown = call[2];
	if (!Array.isArray(runData) || !Array.isArray(runData[0])) {
		throw new Error('expected emitted run data');
	}

	const entry: unknown = runData[0][0];
	if (!isJsonRecord(entry) || !('json' in entry) || !isJsonRecord(entry.json)) {
		throw new Error('expected an emitted json payload');
	}

	return entry.json;
}

describe('N8nLlmTracing', () => {
	let mockExecutionFunctions: Mocked<ISupplyDataFunctions>;
	let mockNode: INode;

	beforeEach(() => {
		mockNode = {
			id: 'test-node',
			name: 'Test Node',
			type: 'n8n-nodes-base.testNode',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};

		mockExecutionFunctions = {
			getNode: vi.fn().mockReturnValue(mockNode),
			addOutputData: vi.fn(),
			addInputData: vi.fn().mockReturnValue({ index: 0 }),
			getNextRunIndex: vi.fn().mockReturnValue(0),
			setMetadata: vi.fn(),
		} as unknown as Mocked<ISupplyDataFunctions>;
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('constructor', () => {
		it('should create instance with default options', () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			expect(tracer).toBeInstanceOf(N8nLlmTracing);
			expect(tracer.name).toBe('N8nLlmTracing');
			expect(tracer.awaitHandlers).toBe(true);
			expect(tracer.connectionType).toBe(NodeConnectionTypes.AiLanguageModel);
		});

		it('should create instance with custom tokensUsageParser', () => {
			const customParser = vi.fn().mockReturnValue({
				completionTokens: 50,
				promptTokens: 30,
				totalTokens: 80,
			});

			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				tokensUsageParser: customParser,
			});

			expect(tracer).toBeInstanceOf(N8nLlmTracing);
		});

		it('should create instance with custom errorDescriptionMapper', () => {
			const customMapper = vi.fn().mockReturnValue('Custom error description');

			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				errorDescriptionMapper: customMapper,
			});

			expect(tracer).toBeInstanceOf(N8nLlmTracing);
		});
	});

	describe('handleLLMStart', () => {
		it('should handle LLM start event with prompts', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'llms', 'openai'],
				kwargs: { modelName: 'gpt-4', temperature: 0.7 },
			};

			const prompts = ['What is the capital of France?'];
			const runId = 'run-123';

			await tracer.handleLLMStart(llm, prompts, runId);

			expect(mockExecutionFunctions.addInputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiLanguageModel,
				expect.arrayContaining([
					expect.arrayContaining([
						expect.objectContaining({
							json: expect.objectContaining({
								messages: prompts,
								estimatedTokens: expect.any(Number),
								options: llm.kwargs,
							}),
						}),
					]),
				]),
				undefined,
			);

			expect(estimateTokensFromStringList).toHaveBeenCalledWith(prompts, 'gpt-4o');
		});

		it('should store run details for later use', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const llm: Serialized = {
				lc: 1,
				type: 'not_implemented',
				id: ['langchain', 'llms', 'test'],
			};

			const prompts = ['Test prompt'];
			const runId = 'run-123';

			await tracer.handleLLMStart(llm, prompts, runId);

			expect(tracer.runsMap[runId]).toBeDefined();
			expect(tracer.runsMap[runId].messages).toEqual(prompts);
			expect(tracer.runsMap[runId].index).toBe(0);
		});

		it('should handle multiple prompts', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'llms', 'openai'],
				kwargs: {},
			};

			const prompts = ['Prompt 1', 'Prompt 2', 'Prompt 3'];
			const runId = 'run-123';

			await tracer.handleLLMStart(llm, prompts, runId);

			expect(tracer.runsMap[runId].messages).toEqual(prompts);
			expect(estimateTokensFromStringList).toHaveBeenCalledWith(prompts, 'gpt-4o');
		});

		it('should mask declared header values in persisted input data', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				redactedHeaders: ['x-secret-header'],
			});

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'chat_models', 'openai'],
				kwargs: {
					model: 'gpt-4',
					configuration: {
						baseURL: 'https://api.openai.com/v1',
						defaultHeaders: {
							'User-Agent': 'n8n',
							'x-secret-header': 'My_secret_API_key123456789',
						},
					},
				},
			};

			await tracer.handleLLMStart(llm, ['hello'], 'run-123');

			const inputArg = mockExecutionFunctions.addInputData.mock.calls[0][1] as Array<
				Array<{ json: { options: { configuration: { defaultHeaders: Record<string, string> } } } }>
			>;
			const persistedHeaders = inputArg[0][0].json.options.configuration.defaultHeaders;

			// declared header name stays, value is masked
			expect(persistedHeaders['x-secret-header']).toBe('**********');
			expect(persistedHeaders['x-secret-header']).not.toBe('My_secret_API_key123456789');
			// non-declared header is untouched
			expect(persistedHeaders['User-Agent']).toBe('n8n');

			// stored run details are masked the same way
			const storedOptions = tracer.runsMap['run-123'].options as {
				configuration: { defaultHeaders: Record<string, string> };
			};
			expect(storedOptions.configuration.defaultHeaders['x-secret-header']).toBe('**********');

			// The original serialized object is not mutated
			expect(
				(llm.kwargs.configuration as { defaultHeaders: Record<string, string> }).defaultHeaders[
					'x-secret-header'
				],
			).toBe('My_secret_API_key123456789');
		});

		it('should mask declared header values inside clientOptions', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				redactedHeaders: ['x-secret-header'],
			});

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'chat_models', 'anthropic'],
				kwargs: {
					model: 'claude',
					clientOptions: {
						defaultHeaders: {
							'User-Agent': 'n8n',
							'x-secret-header': 'My_secret_API_key123456789',
						},
					},
				},
			};

			await tracer.handleLLMStart(llm, ['hello'], 'run-123');

			const inputArg = mockExecutionFunctions.addInputData.mock.calls[0][1] as Array<
				Array<{ json: { options: { clientOptions: { defaultHeaders: Record<string, string> } } } }>
			>;
			const persistedHeaders = inputArg[0][0].json.options.clientOptions.defaultHeaders;

			expect(persistedHeaders['x-secret-header']).toBe('**********');
			expect(persistedHeaders['User-Agent']).toBe('n8n');
		});

		it('should always mask the Authorization header value', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'chat_models', 'openai'],
				kwargs: {
					model: 'llama3',
					// top-level header map and nested wrapper
					headers: { authorization: 'Bearer top-secret', Cookie: 'session=abc' },
					configuration: {
						defaultHeaders: { Authorization: 'Bearer nested-secret', 'x-api-key': 'sk-123' },
					},
				},
			};

			await tracer.handleLLMStart(llm, ['hello'], 'run-123');

			const inputArg = mockExecutionFunctions.addInputData.mock.calls[0][1] as Array<
				Array<{
					json: {
						options: {
							headers: Record<string, string>;
							configuration: { defaultHeaders: Record<string, string> };
						};
					};
				}>
			>;
			const persisted = inputArg[0][0].json.options;
			// Matched case-insensitively, in both container shapes
			expect(persisted.headers.authorization).toBe('**********');
			expect(persisted.headers.Cookie).toBe('**********');
			expect(persisted.configuration.defaultHeaders.Authorization).toBe('**********');
			expect(persisted.configuration.defaultHeaders['x-api-key']).toBe('**********');
		});

		it('should mask the Authorization header value at any nesting depth', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'chat_models', 'openai'],
				kwargs: {
					configuration: { httpAgent: { headers: { Authorization: 'Bearer deep-secret' } } },
				},
			};

			await tracer.handleLLMStart(llm, ['hello'], 'run-123');

			const inputArg = mockExecutionFunctions.addInputData.mock.calls[0][1] as Array<
				Array<{
					json: { options: { configuration: { httpAgent: { headers: Record<string, string> } } } };
				}>
			>;
			expect(inputArg[0][0].json.options.configuration.httpAgent.headers.Authorization).toBe(
				'**********',
			);
		});

		it('should redact header values inside an array element', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'chat_models', 'openai'],
				kwargs: {
					transports: [{ headers: { Authorization: 'Bearer array-secret' } }],
				},
			};

			await tracer.handleLLMStart(llm, ['hello'], 'run-123');

			const inputArg = mockExecutionFunctions.addInputData.mock.calls[0][1] as Array<
				Array<{ json: { options: { transports: Array<{ headers: Record<string, string> }> } } }>
			>;
			expect(inputArg[0][0].json.options.transports[0].headers.Authorization).toBe('**********');
		});

		it('should match a declared header name case-insensitively', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				redactedHeaders: ['X-Secret-Header'],
			});

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'chat_models', 'openai'],
				kwargs: {
					configuration: { defaultHeaders: { 'x-secret-header': 'My_secret_API_key123456789' } },
				},
			};

			await tracer.handleLLMStart(llm, ['hello'], 'run-123');

			const inputArg = mockExecutionFunctions.addInputData.mock.calls[0][1] as Array<
				Array<{ json: { options: { configuration: { defaultHeaders: Record<string, string> } } } }>
			>;
			expect(inputArg[0][0].json.options.configuration.defaultHeaders['x-secret-header']).toBe(
				'**********',
			);
		});

		it('should not mask a non-header field that shares a declared name', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				redactedHeaders: ['model'],
			});

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'chat_models', 'openai'],
				kwargs: {
					model: 'gpt-4',
					configuration: { defaultHeaders: { model: 'header-value' } },
				},
			};

			await tracer.handleLLMStart(llm, ['hello'], 'run-123');

			const inputArg = mockExecutionFunctions.addInputData.mock.calls[0][1] as Array<
				Array<{
					json: {
						options: { model: string; configuration: { defaultHeaders: Record<string, string> } };
					};
				}>
			>;
			const persisted = inputArg[0][0].json.options;
			// Top-level model field stays; only the header-container occurrence is masked
			expect(persisted.model).toBe('gpt-4');
			expect(persisted.configuration.defaultHeaders.model).toBe('**********');
		});

		it('should leave headers unchanged when nothing is declared', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['langchain', 'chat_models', 'openai'],
				kwargs: {
					configuration: {
						defaultHeaders: { 'x-secret-header': 'My_secret_API_key123456789' },
					},
				},
			};

			await tracer.handleLLMStart(llm, ['hello'], 'run-123');

			const inputArg = mockExecutionFunctions.addInputData.mock.calls[0][1] as Array<
				Array<{ json: { options: { configuration: { defaultHeaders: Record<string, string> } } } }>
			>;
			expect(inputArg[0][0].json.options.configuration.defaultHeaders['x-secret-header']).toBe(
				'My_secret_API_key123456789',
			);
		});

		it('should use parent run index when set', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);
			tracer.setParentRunIndex(5);

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['test'],
				kwargs: {},
			};

			mockExecutionFunctions.getNextRunIndex.mockReturnValue(2);

			await tracer.handleLLMStart(llm, ['test'], 'run-123');

			expect(mockExecutionFunctions.addInputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiLanguageModel,
				expect.any(Array),
				7, // 5 (parent) + 2 (next)
			);
		});
	});

	describe('handleLLMEnd', () => {
		it('should handle LLM end event with token usage', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			// Setup run
			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test prompt'],
				options: {},
			};
			tracer.promptTokensEstimate = 50;

			const output: LLMResult = {
				generations: [[{ text: 'Response text', generationInfo: {} }]],
				llmOutput: {
					tokenUsage: {
						completionTokens: 30,
						promptTokens: 50,
						totalTokens: 80,
					},
				},
			};

			await tracer.handleLLMEnd(output, runId);

			expect(mockExecutionFunctions.addOutputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiLanguageModel,
				0,
				expect.arrayContaining([
					expect.arrayContaining([
						expect.objectContaining({
							json: expect.objectContaining({
								response: expect.objectContaining({
									generations: expect.any(Array),
								}),
								tokenUsage: expect.objectContaining({
									completionTokens: 30,
									promptTokens: 50,
									totalTokens: 80,
								}),
							}),
						}),
					]),
				]),
				undefined,
				undefined,
			);

			expect(logAiEvent).toHaveBeenCalledWith(
				mockExecutionFunctions,
				'ai-llm-generated-output',
				expect.any(Object),
			);

			expect(
				(mockExecutionFunctions as unknown as { setMetadata: Mock }).setMetadata,
			).toHaveBeenCalledWith({
				tracing: {
					'llm.tokens.in': 50,
					'llm.tokens.out': 30,
					'llm.tokens.total': 80,
					'llm.tokens.estimated': false,
				},
			});
		});

		it('should use token estimates when actual tokens not available', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test prompt'],
				options: {},
			};
			tracer.promptTokensEstimate = 50;

			estimateTokensFromStringList.mockResolvedValue(25);

			const output: LLMResult = {
				generations: [[{ text: 'Response text' }]],
				llmOutput: {},
			};

			await tracer.handleLLMEnd(output, runId);

			const callArgs = mockExecutionFunctions.addOutputData.mock.calls[0] as any;
			const outputData = callArgs?.[2]?.[0]?.[0]?.json;

			expect(outputData.tokenUsageEstimate).toBeDefined();
			expect(outputData.tokenUsageEstimate.completionTokens).toBe(25);
			expect(outputData.tokenUsageEstimate.promptTokens).toBe(50);
			expect(outputData.tokenUsageEstimate.totalTokens).toBe(75);
			expect(
				(mockExecutionFunctions as unknown as { setMetadata: Mock }).setMetadata,
			).toHaveBeenCalledWith({
				tracing: {
					'llm.tokens.in': 50,
					'llm.tokens.out': 25,
					'llm.tokens.total': 75,
					'llm.tokens.estimated': true,
				},
			});
		});

		it('should handle string messages', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: 'Simple string message',
				options: {},
			};

			const output: LLMResult = {
				generations: [[{ text: 'Response' }]],
				llmOutput: {},
			};

			await tracer.handleLLMEnd(output, runId);

			expect(logAiEvent).toHaveBeenCalledWith(
				mockExecutionFunctions,
				'ai-llm-generated-output',
				expect.objectContaining({
					messages: 'Simple string message',
				}),
			);
		});

		it('should handle BaseMessage objects with toJSON', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const mockMessage: Partial<BaseMessage> = {
				toJSON: vi.fn().mockReturnValue({ content: 'test', role: 'user' }),
			};

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: [mockMessage as BaseMessage],
				options: {},
			};

			const output: LLMResult = {
				generations: [[{ text: 'Response' }]],
				llmOutput: {},
			};

			await tracer.handleLLMEnd(output, runId);

			expect(mockMessage.toJSON).toHaveBeenCalled();
		});

		it('should handle missing run details gracefully', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const output: LLMResult = {
				generations: [[{ text: 'Response' }]],
				llmOutput: {},
			};

			// Set up minimal run details with index but no messages
			tracer.runsMap['non-existent-run'] = {
				index: 0,
				messages: [],
				options: {},
			};

			// Run without full setup
			await tracer.handleLLMEnd(output, 'non-existent-run');

			expect(mockExecutionFunctions.addOutputData).toHaveBeenCalled();
		});

		it('should strip unnecessary fields from generation info', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const output: LLMResult = {
				generations: [
					[
						{
							text: 'Response',
							generationInfo: { model: 'gpt-4' },
							extraField: 'should be removed',
						} as any,
					],
				],
				llmOutput: {},
			};

			await tracer.handleLLMEnd(output, runId);

			const callArgs = mockExecutionFunctions.addOutputData.mock.calls[0] as any;
			const generations = callArgs[2][0][0].json.response.generations[0][0];

			expect(generations).toHaveProperty('text');
			expect(generations).toHaveProperty('generationInfo');
			expect(generations).not.toHaveProperty('extraField');
		});
	});

	describe('responding model name', () => {
		const runId = 'run-123';

		type PersistedGeneration = { text: string; generationInfo?: Record<string, unknown> };

		const persistGeneration = async (generation: Generation): Promise<PersistedGeneration> => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);
			tracer.runsMap[runId] = { index: 0, messages: ['Test'], options: {} };

			await tracer.handleLLMEnd({ generations: [[generation]], llmOutput: {} }, runId);

			const [, , data] = mockExecutionFunctions.addOutputData.mock.calls[0] as unknown as [
				unknown,
				unknown,
				Array<Array<{ json: { response: { generations: PersistedGeneration[][] } } }>>,
			];
			return data[0][0].json.response.generations[0][0];
		};

		const createChatGeneration = (
			responseMetadata: Record<string, unknown>,
			generationInfo?: Record<string, unknown>,
		): ChatGeneration => ({
			text: 'Hello',
			message: new AIMessage({ content: 'Hello', response_metadata: responseMetadata }),
			...(generationInfo && { generationInfo }),
		});

		it('keeps the name LangChain wrote to generationInfo when streaming', async () => {
			const persisted = await persistGeneration({
				text: 'Hello',
				generationInfo: { finish_reason: 'stop', model_name: 'gpt-4.1-mini-2025-04-14' },
			});

			expect(persisted.generationInfo).toEqual({
				finish_reason: 'stop',
				model_name: 'gpt-4.1-mini-2025-04-14',
			});
		});

		it('creates generationInfo from the message name when the generation has none', async () => {
			const persisted = await persistGeneration(
				createChatGeneration({ model_name: 'gpt-4.1-mini-2025-04-14' }),
			);

			expect(persisted).toEqual({
				text: 'Hello',
				generationInfo: { model_name: 'gpt-4.1-mini-2025-04-14' },
			});
		});

		it('adds the message name to the existing generationInfo', async () => {
			const persisted = await persistGeneration(
				createChatGeneration({ model_name: 'gpt-4.1-mini-2025-04-14' }, { finish_reason: 'stop' }),
			);

			expect(persisted.generationInfo).toEqual({
				finish_reason: 'stop',
				model_name: 'gpt-4.1-mini-2025-04-14',
			});
		});

		it('omits model_name when nothing reports a name', async () => {
			const withInfo = await persistGeneration(createChatGeneration({}, { finish_reason: 'stop' }));
			expect(withInfo.generationInfo).toEqual({ finish_reason: 'stop' });
			expect('model_name' in (withInfo.generationInfo ?? {})).toBe(false);

			mockExecutionFunctions.addOutputData.mockClear();

			const withoutInfo = await persistGeneration(createChatGeneration({}));
			expect('generationInfo' in withoutInfo).toBe(false);
		});

		it.each([
			['blank', ''],
			['whitespace-only', '   '],
			['non-string', 42],
			['null', null],
			['undefined', undefined],
		])(
			'omits an unresolvable %s model_name that is already in generationInfo',
			async (_, value) => {
				const persisted = await persistGeneration({
					text: 'Hello',
					generationInfo: { finish_reason: 'stop', model_name: value },
				});

				expect(persisted.generationInfo).toEqual({ finish_reason: 'stop' });
				expect('model_name' in (persisted.generationInfo ?? {})).toBe(false);
			},
		);

		it('replaces an unresolvable model_name with the name from the message', async () => {
			const persisted = await persistGeneration(
				createChatGeneration({ model_name: 'gpt-4.1-mini-2025-04-14' }, { model_name: '' }),
			);

			expect(persisted.generationInfo).toEqual({ model_name: 'gpt-4.1-mini-2025-04-14' });
		});

		it('never lets the raw model key reach the output', async () => {
			const persisted = await persistGeneration(
				createChatGeneration({ model: 'gpt-4.1-minigpt-4.1-mini' }),
			);

			expect('generationInfo' in persisted).toBe(false);
			expect(JSON.stringify(mockExecutionFunctions.addOutputData.mock.calls)).not.toContain(
				'gpt-4.1-minigpt-4.1-mini',
			);
		});
	});

	describe('handleLLMError', () => {
		it('should handle NodeError', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const error = new NodeOperationError(mockNode, 'Test error', {
				description: 'Test description',
			});

			await tracer.handleLLMError(error, runId);

			expect(mockExecutionFunctions.addOutputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiLanguageModel,
				0,
				error,
			);

			expect(logAiEvent).toHaveBeenCalledWith(
				mockExecutionFunctions,
				'ai-llm-errored',
				expect.objectContaining({
					error: expect.any(Object),
					runId,
				}),
			);
		});

		it('should wrap non-NodeError errors', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const error = new Error('Generic error');

			await tracer.handleLLMError(error, runId);

			expect(mockExecutionFunctions.addOutputData).toHaveBeenCalledWith(
				NodeConnectionTypes.AiLanguageModel,
				0,
				expect.any(NodeOperationError),
			);
		});

		it('should filter out non-x- headers from error', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const error = {
				headers: {
					'x-request-id': '123',
					authorization: 'Bearer token',
					'content-type': 'application/json',
					'x-custom-header': 'value',
				},
			};

			await tracer.handleLLMError(error, runId);

			expect(error.headers).toHaveProperty('x-request-id');
			expect(error.headers).toHaveProperty('x-custom-header');
			expect(error.headers).not.toHaveProperty('authorization');
			expect(error.headers).not.toHaveProperty('content-type');
		});

		it('should use custom error description mapper', async () => {
			const customMapper = vi.fn().mockReturnValue('Custom description');
			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				errorDescriptionMapper: customMapper,
			});

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const error = new NodeOperationError(mockNode, 'Test error');

			await tracer.handleLLMError(error, runId);

			expect(customMapper).toHaveBeenCalledWith(error);
			expect(error.description).toBe('Custom description');
		});

		it('should handle error with empty object', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const error = {};

			await tracer.handleLLMError(error, runId);

			expect(mockExecutionFunctions.addOutputData).toHaveBeenCalled();
			expect(logAiEvent).toHaveBeenCalledWith(
				mockExecutionFunctions,
				'ai-llm-errored',
				expect.objectContaining({
					error: expect.any(String), // Should call toString()
				}),
			);
		});
	});

	describe('token estimation', () => {
		it('should estimate tokens from generation', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const generations: LLMResult['generations'] = [
				[{ text: 'Response 1' }, { text: 'Response 2' }],
			];

			estimateTokensFromStringList.mockResolvedValue(42);

			const result = await tracer.estimateTokensFromGeneration(generations);

			expect(result).toBe(42);
			expect(estimateTokensFromStringList).toHaveBeenCalledWith(
				['Response 1', 'Response 2'],
				'gpt-4o',
			);
		});

		it('should estimate tokens from string list', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const list = ['String 1', 'String 2', 'String 3'];

			estimateTokensFromStringList.mockResolvedValue(75);

			const result = await tracer.estimateTokensFromStringList(list);

			expect(result).toBe(75);
			expect(estimateTokensFromStringList).toHaveBeenCalledWith(list, 'gpt-4o');
		});
	});

	describe('setParentRunIndex', () => {
		it('should set parent run index', () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			tracer.setParentRunIndex(10);

			// The private field can't be accessed directly, but we can verify behavior
			// in handleLLMStart
			expect(tracer).toBeDefined();
		});
	});

	describe('custom token usage parser', () => {
		it('should use custom token usage parser', async () => {
			const customParser = vi.fn().mockReturnValue({
				completionTokens: 100,
				promptTokens: 50,
				totalTokens: 150,
				cost: 0.0042,
			});

			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				tokensUsageParser: customParser,
			});

			const runId = 'run-123';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const output: LLMResult = {
				generations: [[{ text: 'Response' }]],
				llmOutput: { customTokenData: 'test' },
			};

			await tracer.handleLLMEnd(output, runId);

			expect(customParser).toHaveBeenCalledWith(output);

			const outputData = getEmittedJson(mockExecutionFunctions.addOutputData);

			expect(outputData.tokenUsage).toEqual({
				completionTokens: 100,
				promptTokens: 50,
				totalTokens: 150,
				cost: 0.0042,
			});
			expect(
				(mockExecutionFunctions as unknown as { setMetadata: Mock }).setMetadata,
			).toHaveBeenCalledWith({
				tracing: {
					'llm.tokens.in': 50,
					'llm.tokens.out': 100,
					'llm.tokens.total': 150,
					'llm.tokens.estimated': false,
					'llm.cost.total': 0.0042,
				},
			});
		});
	});

	describe('token usage parsed from the generation message', () => {
		const runId = 'run-usage-metadata';

		const reportedUsage = async (parser: TokensUsageParser, generation: ChatGeneration) => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions, { tokensUsageParser: parser });
			tracer.runsMap[runId] = { index: 0, messages: ['Test'], options: {} };

			await tracer.handleLLMEnd({ generations: [[generation]] }, runId);

			const [, , data] = mockExecutionFunctions.addOutputData.mock.calls[0] as unknown as [
				unknown,
				unknown,
				Array<Array<{ json: Record<string, unknown> }>>,
			];
			return data[0][0].json;
		};

		const toolCallGeneration: ChatGeneration = {
			text: '',
			message: new AIMessage({
				content: [{ type: 'text', text: '' }],
				tool_calls: [{ id: 'call-1', name: 'search', args: { q: 'n8n' }, type: 'tool_call' }],
				usage_metadata: { input_tokens: 120, output_tokens: 45, total_tokens: 165 },
			}),
		};

		it('reports real usage for a tool-calling turn that has no generation text', async () => {
			const json = await reportedUsage(usageMetadataTokensUsageParser, toolCallGeneration);

			expect(json.tokenUsage).toEqual({
				promptTokens: 120,
				completionTokens: 45,
				totalTokens: 165,
			});
			expect(json).not.toHaveProperty('tokenUsageEstimate');
		});

		it('parses usage before the generation is trimmed for run data', async () => {
			let parsedGeneration: Generation | undefined;
			const parser = vi.fn((result: LLMResult) => {
				parsedGeneration = result.generations[0][0];
				return { completionTokens: 0, promptTokens: 0, totalTokens: 0 };
			});

			await reportedUsage(parser, toolCallGeneration);

			expect(parsedGeneration).toHaveProperty('message');
		});
	});

	describe('tracing metadata', () => {
		it('default parser surfaces cost from llmOutput.tokenUsage.cost', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-cost';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const output: LLMResult = {
				generations: [[{ text: 'Response' }]],
				llmOutput: {
					tokenUsage: {
						completionTokens: 10,
						promptTokens: 5,
						totalTokens: 15,
						cost: 0.123,
					},
				},
			};

			await tracer.handleLLMEnd(output, runId);

			expect(
				(mockExecutionFunctions as unknown as { setMetadata: Mock }).setMetadata,
			).toHaveBeenCalledWith({
				tracing: {
					'llm.tokens.in': 5,
					'llm.tokens.out': 10,
					'llm.tokens.total': 15,
					'llm.tokens.estimated': false,
					'llm.cost.total': 0.123,
				},
			});
		});

		it('default parser falls back to totalCost when cost is absent', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const runId = 'run-totalcost';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const output: LLMResult = {
				generations: [[{ text: 'Response' }]],
				llmOutput: {
					tokenUsage: {
						completionTokens: 10,
						promptTokens: 5,
						totalTokens: 15,
						totalCost: 0.456,
					},
				},
			};

			await tracer.handleLLMEnd(output, runId);

			expect(
				(mockExecutionFunctions as unknown as { setMetadata: Mock }).setMetadata,
			).toHaveBeenCalledWith(
				expect.objectContaining({
					tracing: expect.objectContaining({
						'llm.cost.total': 0.456,
					}),
				}),
			);
		});

		it('does not throw when the execution context has no setMetadata', async () => {
			const ctxWithoutSetMetadata = {
				getNode: vi.fn().mockReturnValue(mockNode),
				addOutputData: vi.fn(),
				addInputData: vi.fn().mockReturnValue({ index: 0 }),
				getNextRunIndex: vi.fn().mockReturnValue(0),
			} as unknown as Mocked<ISupplyDataFunctions>;

			const tracer = new N8nLlmTracing(ctxWithoutSetMetadata);

			const runId = 'run-no-setmetadata';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const output: LLMResult = {
				generations: [[{ text: 'Response' }]],
				llmOutput: {
					tokenUsage: {
						completionTokens: 10,
						promptTokens: 5,
						totalTokens: 15,
					},
				},
			};

			await expect(tracer.handleLLMEnd(output, runId)).resolves.not.toThrow();
			expect(ctxWithoutSetMetadata.addOutputData).toHaveBeenCalled();
		});

		it('omits llm.cost.total when the parsed cost is not finite', async () => {
			const customParser = vi.fn().mockReturnValue({
				completionTokens: 10,
				promptTokens: 5,
				totalTokens: 15,
				cost: Number.NaN,
			});

			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				tokensUsageParser: customParser,
			});

			const runId = 'run-nan-cost';
			tracer.runsMap[runId] = {
				index: 0,
				messages: ['Test'],
				options: {},
			};

			const output: LLMResult = {
				generations: [[{ text: 'Response' }]],
				llmOutput: {},
			};

			await tracer.handleLLMEnd(output, runId);

			const setMetadataMock = (mockExecutionFunctions as unknown as { setMetadata: Mock })
				.setMetadata;
			const tracingArg = setMetadataMock.mock.calls[0][0].tracing as Record<string, unknown>;
			expect(tracingArg).not.toHaveProperty('llm.cost.total');
		});

		describe('GenAI attributes on the chat model task', () => {
			const runId = 'run-gen-ai';
			const chatModelMetadata = { ls_model_type: 'chat', ls_model_name: 'gpt-4o-mini' };
			const reportedUsageOutput: LLMResult = {
				generations: [
					[{ text: 'Response', generationInfo: { model_name: 'gpt-4o-mini-2024-07-18' } }],
				],
				llmOutput: { tokenUsage: { completionTokens: 10, promptTokens: 5, totalTokens: 15 } },
			};

			const runLlmCall = async (
				nodeType: string,
				startMetadata: Record<string, unknown> | undefined,
				output: LLMResult,
				tracerOptions?: ConstructorParameters<typeof N8nLlmTracing>[1],
			) => {
				mockNode.type = nodeType;
				const tracer = new N8nLlmTracing(mockExecutionFunctions, tracerOptions);
				const llm: Serialized = { lc: 1, type: 'constructor', id: ['langchain'], kwargs: {} };

				await tracer.handleLLMStart(
					llm,
					['Hi'],
					runId,
					undefined,
					undefined,
					undefined,
					startMetadata,
				);
				await tracer.handleLLMEnd(output, runId);

				return mockExecutionFunctions.addOutputData.mock.calls[0][3];
			};

			it('writes the chat attributes with numeric usage to the chat model output', async () => {
				const metadata = await runLlmCall(
					'@n8n/n8n-nodes-langchain.lmChatOpenAi',
					chatModelMetadata,
					reportedUsageOutput,
				);

				expect(metadata).toEqual({
					tracing: {
						'gen_ai.operation.name': 'chat',
						'gen_ai.provider.name': 'openai',
						'gen_ai.request.model': 'gpt-4o-mini',
						'gen_ai.response.model': 'gpt-4o-mini-2024-07-18',
						'gen_ai.usage.input_tokens': 5,
						'gen_ai.usage.output_tokens': 10,
					},
				});
			});

			it.each([
				['@n8n/n8n-nodes-langchain.lmChatOllama', 'ollama', undefined],
				['n8n-nodes-community.lmChatCustom', undefined, undefined],
				[
					'@n8n/n8n-nodes-langchain.lmChatAzureOpenAi',
					'anthropic',
					{ genAiProviderName: 'anthropic' },
				],
			] as const)(
				'sets the provider name of %s to %s',
				async (nodeType, providerName, tracerOptions) => {
					const metadata = await runLlmCall(
						nodeType,
						chatModelMetadata,
						reportedUsageOutput,
						tracerOptions,
					);

					expect(metadata?.tracing?.['gen_ai.provider.name']).toBe(providerName);
				},
			);

			it('marks usage as not reported instead of sending the estimate', async () => {
				const metadata = await runLlmCall(
					'@n8n/n8n-nodes-langchain.lmChatOllama',
					{ ls_model_type: 'chat' },
					{ generations: [[{ text: 'Response' }]], llmOutput: {} },
				);

				expect(metadata).toEqual({
					tracing: {
						'gen_ai.operation.name': 'chat',
						'gen_ai.provider.name': 'ollama',
						'n8n.llm.usage_reported': false,
					},
				});
			});

			it('writes no GenAI attributes for a text completion model', async () => {
				const metadata = await runLlmCall(
					'@n8n/n8n-nodes-langchain.lmOpenAi',
					undefined,
					reportedUsageOutput,
				);

				expect(metadata).toBeUndefined();
			});
		});
	});

	describe('runsMap management', () => {
		it('should track multiple runs', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			const llm: Serialized = {
				lc: 1,
				type: 'constructor',
				id: ['test'],
				kwargs: {},
			};

			await tracer.handleLLMStart(llm, ['Prompt 1'], 'run-1');
			await tracer.handleLLMStart(llm, ['Prompt 2'], 'run-2');
			await tracer.handleLLMStart(llm, ['Prompt 3'], 'run-3');

			expect(Object.keys(tracer.runsMap)).toHaveLength(3);
			expect(tracer.runsMap['run-1']).toBeDefined();
			expect(tracer.runsMap['run-2']).toBeDefined();
			expect(tracer.runsMap['run-3']).toBeDefined();
		});
	});

	describe('parser invariance across handleLLMEnd reorder', () => {
		const chatGeneration = (): ChatGeneration => ({
			text: 'Response',
			message: new AIMessage({ content: 'Response' }),
		});

		const anthropicResult = (): LLMResult => ({
			generations: [[chatGeneration()]],
			llmOutput: { usage: { input_tokens: 10, output_tokens: 5 } },
		});

		const defaultResult = (): LLMResult => ({
			generations: [[chatGeneration()]],
			llmOutput: { tokenUsage: { promptTokens: 100, completionTokens: 40 } },
		});

		it('keeps the Anthropic parser on llmOutput.usage', () => {
			expect(anthropicTokensUsageParser(anthropicResult())).toEqual({
				promptTokens: 10,
				completionTokens: 5,
				totalTokens: 15,
			});
		});

		it('keeps the default parser on llmOutput.tokenUsage', () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			expect(tracer.options.tokensUsageParser(defaultResult())).toEqual({
				promptTokens: 100,
				completionTokens: 40,
				totalTokens: 140,
			});
		});

		it('reports Anthropic usage through handleLLMEnd', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				tokensUsageParser: anthropicTokensUsageParser,
			});
			tracer.runsMap['run-anthropic'] = { index: 0, messages: ['Test'], options: {} };

			await tracer.handleLLMEnd(anthropicResult(), 'run-anthropic');

			const outputData = getEmittedJson(mockExecutionFunctions.addOutputData);
			expect(outputData.tokenUsage).toEqual({
				promptTokens: 10,
				completionTokens: 5,
				totalTokens: 15,
			});
			expect(outputData.tokenUsageEstimate).toBeUndefined();
		});

		it('uses streamed Anthropic message counts without adding cached tokens twice', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				tokensUsageParser: anthropicTokensUsageParser,
			});
			tracer.runsMap.stream = { index: 0, messages: ['Test'], options: {} };
			const generation: ChatGeneration = {
				text: 'Response',
				message: new AIMessageChunk({
					content: 'Response',
					usage_metadata: {
						input_tokens: 34,
						output_tokens: 5,
						total_tokens: 39,
						input_token_details: { cache_read: 20, cache_creation: 4 },
					},
				}),
			};

			await tracer.handleLLMEnd({ generations: [[generation]] }, 'stream');

			const output = getEmittedJson(mockExecutionFunctions.addOutputData);
			expect(output.tokenUsage).toEqual({ promptTokens: 34, completionTokens: 5, totalTokens: 39 });
			expect(output.tokenUsageEstimate).toBeUndefined();
		});

		it('reports default-parser usage through handleLLMEnd', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);
			tracer.runsMap['run-default'] = { index: 0, messages: ['Test'], options: {} };

			await tracer.handleLLMEnd(defaultResult(), 'run-default');

			const outputData = getEmittedJson(mockExecutionFunctions.addOutputData);
			expect(outputData.tokenUsage).toEqual({
				promptTokens: 100,
				completionTokens: 40,
				totalTokens: 140,
			});
			expect(outputData.tokenUsageEstimate).toBeUndefined();
		});
	});

	describe('model usage capture', () => {
		const llm: Serialized = { lc: 1, type: 'constructor', id: ['test'], kwargs: {} };
		const nodeContext = {
			callerType: 'node' as const,
			workflowId: 'wf-1',
			executionId: 'exec-1',
			nodeName: 'Test Node',
			nodeType: 'n8n-nodes-base.testNode',
		};
		const chatOutput = (): LLMResult => {
			const generation: ChatGeneration = {
				text: 'hi',
				message: new AIMessage({
					content: 'hi',
					id: 'chatcmpl-1',
					response_metadata: { model_name: 'deepseek-chat' },
					usage_metadata: { input_tokens: 12, output_tokens: 4, total_tokens: 16 },
				}),
			};
			return { generations: [[generation]] };
		};
		let sink: { write: Mock };

		beforeEach(() => {
			sink = { write: vi.fn() };
			mockNode.credentials = { deepSeekApi: { id: 'cred-1', name: 'DeepSeek' } };
			mockExecutionFunctions.getModelUsageSink = vi.fn().mockReturnValue(sink);
			mockExecutionFunctions.getModelUsageContext = vi.fn().mockReturnValue(nodeContext);
		});

		const runToEnd = async (tracer: N8nLlmTracing, output = chatOutput()) => {
			await tracer.handleLLMStart(llm, ['hi'], 'run-1', undefined, undefined, undefined, {
				ls_provider: 'openai',
			});
			await tracer.handleLLMEnd(output, 'run-1');
		};

		it('reports one record with the workflow, node, execution and credential', async () => {
			await runToEnd(new N8nLlmTracing(mockExecutionFunctions));

			expect(sink.write).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					model: 'deepseek-chat',
					inputTokens: 12,
					outputTokens: 4,
					capturedBy: 'langchain',
					credential: { id: 'cred-1' },
					context: nodeContext,
				}),
			);
		});

		it('reports the provider of the credential, not the client that LangChain names', async () => {
			await runToEnd(new N8nLlmTracing(mockExecutionFunctions));

			expect(sink.write).toHaveBeenCalledWith(expect.objectContaining({ provider: 'deepseek' }));
		});

		it('reports nothing for a failed run', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions);

			await tracer.handleLLMStart(llm, ['hi'], 'run-1');
			await tracer.handleLLMError(new NodeOperationError(mockNode, 'failed'), 'run-1');

			expect(sink.write).not.toHaveBeenCalled();
		});

		it('leaves the logs panel output unchanged', async () => {
			await runToEnd(new N8nLlmTracing(mockExecutionFunctions));
			const withCapture = mockExecutionFunctions.addOutputData.mock.calls;
			mockExecutionFunctions.addOutputData.mockClear();
			mockExecutionFunctions.getModelUsageSink = vi.fn().mockReturnValue(undefined);

			await runToEnd(new N8nLlmTracing(mockExecutionFunctions));

			expect(mockExecutionFunctions.addOutputData.mock.calls).toEqual(withCapture);
		});

		it('keeps the node running when the sink throws', async () => {
			sink.write.mockImplementation(() => {
				throw new Error('sink failed');
			});

			await runToEnd(new N8nLlmTracing(mockExecutionFunctions));

			expect(mockExecutionFunctions.addOutputData).toHaveBeenCalled();
		});

		it('reads no node context while capture is off', async () => {
			mockExecutionFunctions.getModelUsageSink = vi.fn().mockReturnValue(undefined);

			await runToEnd(new N8nLlmTracing(mockExecutionFunctions));

			expect(mockExecutionFunctions.getModelUsageContext).not.toHaveBeenCalled();
		});
	});
});

describe('anthropicTokensUsageParser', () => {
	const result = (usage?: Record<string, number>): LLMResult => ({
		generations: [],
		llmOutput: usage ? { usage } : {},
	});

	it('should count cache creation and cache read tokens as prompt tokens', () => {
		expect(
			anthropicTokensUsageParser(
				result({
					input_tokens: 10,
					output_tokens: 5,
					cache_creation_input_tokens: 3,
					cache_read_input_tokens: 2,
				}),
			),
		).toEqual({ promptTokens: 15, completionTokens: 5, totalTokens: 20 });
	});

	it('should work without cache fields', () => {
		expect(anthropicTokensUsageParser(result({ input_tokens: 10, output_tokens: 5 }))).toEqual({
			promptTokens: 10,
			completionTokens: 5,
			totalTokens: 15,
		});
	});

	it('should return zeros when usage is missing', () => {
		expect(anthropicTokensUsageParser(result())).toEqual({
			promptTokens: 0,
			completionTokens: 0,
			totalTokens: 0,
		});
	});
});

describe('usageMetadataTokensUsageParser', () => {
	const usage = { input_tokens: 120, output_tokens: 45, total_tokens: 165 };
	const real = { promptTokens: 120, completionTokens: 45, totalTokens: 165 };
	const zeros = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

	const generationOf = (message: BaseMessage, text = ''): ChatGeneration => ({ text, message });

	const resultOf = (message: BaseMessage, text = ''): LLMResult => ({
		generations: [[generationOf(message, text)]],
	});

	it.each([
		[
			'plain text',
			resultOf(new AIMessage({ content: 'Hello', usage_metadata: usage }), 'Hello'),
			real,
		],
		[
			'tool calls, where the generation text is empty',
			resultOf(
				new AIMessage({
					content: [{ type: 'text', text: '' }],
					tool_calls: [{ id: 'call-1', name: 'search', args: { q: 'n8n' }, type: 'tool_call' }],
					usage_metadata: usage,
				}),
			),
			real,
		],
		[
			'a message without usage_metadata',
			resultOf(new AIMessage({ content: 'Hello' }), 'Hello'),
			zeros,
		],
		['a generation without a message', { generations: [[{ text: 'Hello' }]] }, zeros],
		['no generations', { generations: [] }, zeros],
	])('reads %s', (_, result: LLMResult, expected) => {
		expect(usageMetadataTokensUsageParser(result)).toEqual(expected);
	});

	it('reads the usage merged into a concatenated stream chunk', () => {
		const stream = new AIMessageChunk({ content: 'Hel' }).concat(
			new AIMessageChunk({ content: 'lo', usage_metadata: usage }),
		);

		expect(usageMetadataTokensUsageParser(resultOf(stream, 'Hello'))).toEqual(real);
	});

	it('sums usage over every generation', () => {
		const message = (tokens: number) =>
			new AIMessage({
				content: 'Hello',
				usage_metadata: { input_tokens: tokens, output_tokens: tokens, total_tokens: tokens * 2 },
			});

		expect(
			usageMetadataTokensUsageParser({
				generations: [[generationOf(message(10), 'Hello')], [generationOf(message(5), 'Hello')]],
			}),
		).toEqual({ promptTokens: 15, completionTokens: 15, totalTokens: 30 });
	});

	it('counts one candidate for each prompt, so several candidates do not double the usage', () => {
		const message = new AIMessage({
			content: 'Hello',
			usage_metadata: { input_tokens: 10, output_tokens: 10, total_tokens: 20 },
		});

		expect(
			usageMetadataTokensUsageParser({
				generations: [[generationOf(message, 'Hello'), generationOf(message, 'Hello')]],
			}),
		).toEqual({ promptTokens: 10, completionTokens: 10, totalTokens: 20 });
	});

	it('derives the total when the provider omits it', () => {
		expect(
			usageMetadataTokensUsageParser(
				resultOf(
					new AIMessage({
						content: 'Hello',
						usage_metadata: { input_tokens: 7, output_tokens: 3 } as UsageMetadata,
					}),
					'Hello',
				),
			),
		).toEqual({ promptTokens: 7, completionTokens: 3, totalTokens: 10 });
	});
});

describe('openAiTokensUsageParser', () => {
	type UsageMetadata = {
		input_tokens?: number;
		output_tokens?: number;
		total_tokens?: number;
	};

	const chatGeneration = (usageMetadata?: UsageMetadata): ChatGeneration =>
		({
			text: 'Response',
			message: { usage_metadata: usageMetadata },
		}) as unknown as ChatGeneration;

	const textGeneration = (): Generation => ({ text: 'Response' });

	it('reads llmOutput.tokenUsage first (Chat Completions)', () => {
		expect(
			openAiTokensUsageParser({
				generations: [[chatGeneration({ input_tokens: 999, output_tokens: 999 })]],
				llmOutput: { tokenUsage: { promptTokens: 100, completionTokens: 40, totalTokens: 140 } },
			}),
		).toEqual({ promptTokens: 100, completionTokens: 40, totalTokens: 140 });
	});

	it('keeps the reported cost from llmOutput.tokenUsage', () => {
		expect(
			openAiTokensUsageParser({
				generations: [[textGeneration()]],
				llmOutput: { tokenUsage: { promptTokens: 100, completionTokens: 40, totalCost: 0.5 } },
			}),
		).toEqual({ promptTokens: 100, completionTokens: 40, totalTokens: 140, cost: 0.5 });
	});

	it('reads message.usage_metadata when tokenUsage is absent (Responses API)', () => {
		expect(
			openAiTokensUsageParser({
				generations: [
					[chatGeneration({ input_tokens: 100, output_tokens: 40, total_tokens: 140 })],
				],
				llmOutput: {},
			}),
		).toEqual({ promptTokens: 100, completionTokens: 40, totalTokens: 140 });
	});

	it('prefers llmOutput.tokenUsage over message.usage_metadata', () => {
		expect(
			openAiTokensUsageParser({
				generations: [[chatGeneration({ input_tokens: 100, output_tokens: 40 })]],
				llmOutput: { tokenUsage: { promptTokens: 50, completionTokens: 20 } },
			}),
		).toEqual({ promptTokens: 50, completionTokens: 20, totalTokens: 70 });
	});

	it('recomputes the total from the input and output tokens', () => {
		expect(
			openAiTokensUsageParser({
				generations: [[chatGeneration({ input_tokens: 100, output_tokens: 40 })]],
				llmOutput: {},
			}),
		).toEqual({ promptTokens: 100, completionTokens: 40, totalTokens: 140 });
	});

	it('prefers a provider-reported total over input + output', () => {
		expect(
			openAiTokensUsageParser({
				generations: [
					[chatGeneration({ input_tokens: 100, output_tokens: 40, total_tokens: 999 })],
				],
				llmOutput: {},
			}),
		).toEqual({ promptTokens: 100, completionTokens: 40, totalTokens: 999 });
	});

	it('ignores a partial tokenUsage payload and falls through to the message', () => {
		expect(
			openAiTokensUsageParser({
				generations: [[chatGeneration({ input_tokens: 100, output_tokens: 40 })]],
				llmOutput: { tokenUsage: { promptTokens: 100 } },
			}),
		).toEqual({ promptTokens: 100, completionTokens: 40, totalTokens: 140 });
	});

	it('returns zeros when no usage is reported', () => {
		const expected = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

		expect(openAiTokensUsageParser({ generations: [[textGeneration()]], llmOutput: {} })).toEqual(
			expected,
		);
		expect(openAiTokensUsageParser({ generations: [], llmOutput: {} })).toEqual(expected);
	});

	it('never reads the estimatedTokenUsage key', () => {
		expect(
			openAiTokensUsageParser({
				generations: [[textGeneration()]],
				llmOutput: { estimatedTokenUsage: { promptTokens: 100, completionTokens: 40 } },
			}),
		).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
	});

	it('returns zeros when tokenUsage is zeroed even if the message has usage', () => {
		// Documents the tracer contract: handleLLMEnd must pass the raw _generate
		// output. A post-generate() result has tokenUsage {0,0} and would mask the
		// message usage, routing the call to the estimate branch.
		expect(
			openAiTokensUsageParser({
				generations: [[chatGeneration({ input_tokens: 100, output_tokens: 40 })]],
				llmOutput: { tokenUsage: { promptTokens: 0, completionTokens: 0 } },
			}),
		).toEqual({ promptTokens: 0, completionTokens: 0, totalTokens: 0 });
	});

	describe('through handleLLMEnd', () => {
		let mockExecutionFunctions: Mocked<ISupplyDataFunctions>;

		beforeEach(() => {
			mockExecutionFunctions = {
				getNode: vi.fn().mockReturnValue({
					id: 'test-node',
					name: 'OpenAI Chat Model',
					type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
					typeVersion: 1.3,
					position: [0, 0],
					parameters: {},
				}),
				addOutputData: vi.fn(),
				addInputData: vi.fn().mockReturnValue({ index: 0 }),
				getNextRunIndex: vi.fn().mockReturnValue(0),
				setMetadata: vi.fn(),
			} as unknown as Mocked<ISupplyDataFunctions>;
		});

		it('records reported usage instead of the estimate', async () => {
			const tracer = new N8nLlmTracing(mockExecutionFunctions, {
				tokensUsageParser: openAiTokensUsageParser,
			});
			const runId = 'run-openai-responses';
			tracer.runsMap[runId] = { index: 0, messages: ['Test'], options: {} };

			await tracer.handleLLMEnd(
				{
					generations: [
						[chatGeneration({ input_tokens: 100, output_tokens: 40, total_tokens: 140 })],
					],
					llmOutput: {},
				},
				runId,
			);

			const outputData = getEmittedJson(mockExecutionFunctions.addOutputData);

			expect(outputData.tokenUsage).toEqual({
				promptTokens: 100,
				completionTokens: 40,
				totalTokens: 140,
			});
			expect(outputData.tokenUsageEstimate).toBeUndefined();
			expect(
				(mockExecutionFunctions as unknown as { setMetadata: Mock }).setMetadata,
			).toHaveBeenCalledWith({
				tracing: {
					'llm.tokens.in': 100,
					'llm.tokens.out': 40,
					'llm.tokens.total': 140,
					'llm.tokens.estimated': false,
				},
			});
		});
	});
});
