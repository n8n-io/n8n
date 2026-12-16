/* eslint-disable n8n-nodes-base/node-filename-against-convention */
/* eslint-disable @typescript-eslint/unbound-method */
import { ChatOpenAI } from '@langchain/openai';
import {
	aiClientFetch,
	makeN8nLlmFailedAttemptHandler,
	N8nLlmTracing,
	openAiTokensUsageParser,
	getProxyAgent,
} from '@n8n/ai-utilities';
import { AiConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import {
	NodeHelpers,
	NodeOperationError,
	type IDataObject,
	type INode,
	type INodeParameters,
	type INodeProperties,
	type INodePropertyOptions,
	type ISupplyDataFunctions,
} from 'n8n-workflow';
import type { Mocked } from 'vitest';

import { wrapChatModelMessageInput } from '@utils/chatModelMessageWrapper';
import { expectFetchReachesBoundedFetch } from '@utils/tests/bounded-fetch';

import * as common from '../LMChatOpenAi/common';
import { isNoneReasoningSupported } from '../LMChatOpenAi/common';
import { LmChatOpenAi } from '../LMChatOpenAi/LmChatOpenAi.node';

vi.mock('@langchain/openai');
vi.mock('@n8n/ai-utilities');
vi.mock('../LMChatOpenAi/common', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../LMChatOpenAi/common')>();
	return {
		...actual,
		formatBuiltInTools: vi.fn(),
		prepareAdditionalResponsesParams: vi.fn(),
	};
});
vi.mock('@utils/chatModelMessageWrapper', () => ({
	wrapChatModelMessageInput: vi.fn((model) => model),
}));

const MockedChatOpenAI = vi.mocked(ChatOpenAI);
const MockedN8nLlmTracing = vi.mocked(N8nLlmTracing);
const mockedMakeN8nLlmFailedAttemptHandler = vi.mocked(makeN8nLlmFailedAttemptHandler);
const mockedCommon = vi.mocked(common);
const mockedGetProxyAgent = vi.mocked(getProxyAgent);
const mockedWrapChatModelMessageInput = vi.mocked(wrapChatModelMessageInput);
const { openAiDefaultHeaders: defaultHeaders } = Container.get(AiConfig);

describe('LmChatOpenAi', () => {
	let lmChatOpenAi: LmChatOpenAi;
	let mockContext: Mocked<ISupplyDataFunctions>;

	const mockNode: INode = {
		id: '1',
		name: 'OpenAI Chat Model',
		typeVersion: 1.2,
		type: 'n8n-nodes-langchain.lmChatOpenAi',
		position: [0, 0],
		parameters: {},
	};

	const setupMockContext = (nodeOverrides: Partial<INode> = {}) => {
		const node = { ...mockNode, ...nodeOverrides };
		mockContext = createMockExecuteFunction<ISupplyDataFunctions>(
			{},
			node,
		) as Mocked<ISupplyDataFunctions>;

		// Setup default mocks
		mockContext.getCredentials = vi.fn().mockResolvedValue({
			apiKey: 'test-api-key',
		});
		mockContext.getNode = vi.fn().mockReturnValue(node);
		//@ts-expect-error - Mocking
		mockContext.getNodeParameter = vi.fn();

		// Mock the constructors/functions properly
		mockedMakeN8nLlmFailedAttemptHandler.mockReturnValue(vi.fn());
		mockedGetProxyAgent.mockReturnValue({} as any);
		return mockContext;
	};

	beforeEach(() => {
		lmChatOpenAi = new LmChatOpenAi();
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('node description', () => {
		it('should have correct node properties', () => {
			expect(lmChatOpenAi.description).toMatchObject({
				displayName: 'OpenAI Chat Model',
				name: 'lmChatOpenAi',
				group: ['transform'],
				version: [1, 1.1, 1.2, 1.3],
				description:
					'Run GPT models, with optional Responses API for web search, file search, and code execution',
			});
		});

		it('should have correct credentials configuration', () => {
			expect(lmChatOpenAi.description.credentials).toEqual([
				{
					name: 'openAiApi',
					required: true,
				},
			]);
		});

		it('should have correct output configuration', () => {
			expect(lmChatOpenAi.description.outputs).toEqual(['ai_languageModel']);
			expect(lmChatOpenAi.description.outputNames).toEqual(['Model']);
		});

		it('should expose Extra Body as an advanced JSON option', () => {
			const options = lmChatOpenAi.description.properties.find(
				(property) => property?.name === 'options',
			);

			expect(options).toBeDefined();
			expect(options).toMatchObject({
				options: expect.arrayContaining([
					expect.objectContaining({
						displayName: 'Extra Body',
						name: 'extraBody',
						type: 'json',
						default: '{}',
					}),
				]),
			});
		});

		describe('default model', () => {
			const modelProperties = () =>
				lmChatOpenAi.description.properties.filter((property) => property?.name === 'model');

			it('defaults every node version to gpt-6.1-terra', () => {
				const defaults = modelProperties().map((property) => property.default);
				expect(defaults).toEqual(['gpt-6.1-terra', { mode: 'list', value: 'gpt-6.1-terra' }]);
			});

			it('sends the default model to the client for a new node', async () => {
				const mockContext = setupMockContext({ typeVersion: 1.3 });
				const defaultModel = modelProperties().find(
					(property) => typeof property.default === 'object',
				)?.default as { value: string };
				mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'model.value') return defaultModel.value;
					if (paramName === 'options') return {};
					return undefined;
				});

				await lmChatOpenAi.supplyData.call(mockContext, 0);

				expect(MockedChatOpenAI).toHaveBeenCalledWith(
					expect.objectContaining({ model: 'gpt-6.1-terra' }),
				);
			});
		});

		describe('reasoning effort visibility', () => {
			const visibleOptions = (model: string, optionValues: INodeParameters = {}) => {
				const { description } = new LmChatOpenAi();
				const options = description.properties.find((p) => p?.name === 'options')
					?.options as INodeProperties[];
				const nodeValues = {
					model: { __rl: true, mode: 'id', value: model },
					options: optionValues,
				};
				return options
					.filter((option) =>
						NodeHelpers.displayParameterPath(
							nodeValues,
							option,
							'options',
							{ typeVersion: 1.3 },
							description,
						),
					)
					.map((option) => option.name);
			};

			// Reads the option values of the single visible Reasoning Effort field, so a
			// swap of the two dropdown variants fails the tests below.
			const visibleReasoningEffortValues = (
				model: string,
				optionValues: INodeParameters = {},
			): Array<string | number | boolean> => {
				const { description } = new LmChatOpenAi();
				const properties = description.properties.find((p) => p?.name === 'options')
					?.options as INodeProperties[];
				const nodeValues = {
					model: { __rl: true, mode: 'id', value: model },
					options: optionValues,
				};
				const visible = properties.filter((option) =>
					NodeHelpers.displayParameterPath(
						nodeValues,
						option,
						'options',
						{ typeVersion: 1.3 },
						description,
					),
				);
				const effort = visible.find((option) => option.name === 'reasoningEffort');
				expect(effort).toBeDefined();
				const optionList = effort?.options as INodePropertyOptions[] | undefined;
				return (optionList ?? []).map((option) => option.value);
			};

			it.each(['o1', 'o3-mini', 'gpt-5-mini', 'gpt-6.1-terra'])(
				'shows it for the OpenAI reasoning model %s',
				(model) => {
					const visible = visibleOptions(model);
					expect(visible.filter((name) => name === 'reasoningEffort')).toHaveLength(1);
					expect(visible).not.toContain('modelSupportsReasoning');
				},
			);

			it.each(['gpt-4o', 'claude-sonnet-4-5'])('hides it for %s by default', (model) => {
				const visible = visibleOptions(model);
				expect(visible).not.toContain('reasoningEffort');
				expect(visible).toContain('modelSupportsReasoning');
			});

			it('shows it for a model on a custom endpoint when the user turns on reasoning support', () => {
				const visible = visibleOptions('claude-sonnet-4-5', { modelSupportsReasoning: true });
				expect(visible.filter((name) => name === 'reasoningEffort')).toHaveLength(1);
			});

			it.each(['gpt-5.4', 'gpt-6-sol'])('offers none for the verified model %s', (model) => {
				expect(visibleReasoningEffortValues(model)).toEqual(['none', 'low', 'medium', 'high']);
			});

			it.each(['gpt-5-mini', 'gpt-5.1-codex', 'o3-mini'])(
				'does not offer none for the reasoning model %s',
				(model) => {
					expect(visibleReasoningEffortValues(model)).toEqual(['low', 'medium', 'high']);
				},
			);

			it('does not offer none on a custom endpoint, even when reasoning support is on', () => {
				expect(
					visibleReasoningEffortValues('claude-sonnet-4-5', { modelSupportsReasoning: true }),
				).toEqual(['low', 'medium', 'high']);
			});

			it.each(['gpt-5.4', 'gpt-6-sol'])('hides modelSupportsReasoning for %s', (model) => {
				const visible = visibleOptions(model);
				expect(visible.filter((name) => name === 'reasoningEffort')).toHaveLength(1);
				expect(visible).not.toContain('modelSupportsReasoning');
			});
		});
	});

	describe('supplyData', () => {
		it('should create ChatOpenAI instance with basic configuration (version >= 1.2)', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.2 });

			// Mock getNodeParameter to handle the proper parameter names for v1.2
			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			const result = await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(mockContext.getCredentials).toHaveBeenCalledWith('openAiApi');
			expect(mockContext.getNodeParameter).toHaveBeenCalledWith('model.value', 0);
			expect(mockContext.getNodeParameter).toHaveBeenCalledWith('options', 0, {});
			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					apiKey: 'test-api-key',
					model: 'gpt-4o-mini',
					maxRetries: 2,
					configuration: {
						fetch: expect.any(Function),
						organization: '',
						project: null,
						adminAPIKey: null,
						baseURL: 'https://api.openai.com/v1',
						defaultHeaders,
						fetchOptions: {
							dispatcher: {},
						},
					},
					callbacks: expect.arrayContaining([expect.any(Object)]),
					modelKwargs: {},
					onFailedAttempt: expect.any(Function),
				}),
			);
			await expectFetchReachesBoundedFetch(MockedChatOpenAI, vi.mocked(aiClientFetch));

			expect(result).toEqual({
				response: expect.any(Object),
			});
		});

		it('should create ChatOpenAI instance with basic configuration (version < 1.2)', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.1 });

			// Mock getNodeParameter to handle the proper parameter names for v1.1
			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(mockContext.getNodeParameter).toHaveBeenCalledWith('model', 0);
			expect(mockContext.getNodeParameter).toHaveBeenCalledWith('options', 0, {});
			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					apiKey: 'test-api-key',
					model: 'gpt-4o-mini',
					maxRetries: 2,
					configuration: {
						fetch: expect.any(Function),
						organization: '',
						project: null,
						adminAPIKey: null,
						baseURL: 'https://api.openai.com/v1',
						defaultHeaders,
						fetchOptions: {
							dispatcher: {},
						},
					},
					callbacks: expect.arrayContaining([expect.any(Object)]),
					modelKwargs: {},
					onFailedAttempt: expect.any(Function),
				}),
			);
		});

		it('should handle custom baseURL from options', async () => {
			const customBaseURL = 'https://custom-api.example.com/v1';
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options')
					return {
						baseURL: customBaseURL,
						timeout: 30000,
						maxRetries: 5,
					};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					apiKey: 'test-api-key',
					model: 'gpt-4o-mini',
					baseURL: customBaseURL,
					timeout: 30000,
					maxRetries: 5,
					configuration: {
						fetch: expect.any(Function),
						organization: '',
						project: null,
						adminAPIKey: null,
						baseURL: customBaseURL,
						fetchOptions: {
							dispatcher: {},
						},
						defaultHeaders,
					},
					callbacks: expect.arrayContaining([expect.any(Object)]),
					modelKwargs: {},
					onFailedAttempt: expect.any(Function),
				}),
			);
		});

		it('should handle custom baseURL from credentials', async () => {
			const customURL = 'https://custom-openai.example.com/v1';
			const mockContext = setupMockContext();

			mockContext.getCredentials.mockResolvedValue({
				apiKey: 'test-api-key',
				url: customURL,
			});

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					apiKey: 'test-api-key',
					model: 'gpt-4o-mini',
					maxRetries: 2,
					configuration: {
						fetch: expect.any(Function),
						organization: '',
						project: null,
						adminAPIKey: null,
						baseURL: customURL,
						fetchOptions: {
							dispatcher: {},
						},
						defaultHeaders,
					},
					callbacks: expect.arrayContaining([expect.any(Object)]),
					modelKwargs: {},
					onFailedAttempt: expect.any(Function),
				}),
			);
		});

		it('should handle custom headers from credentials', async () => {
			const mockContext = setupMockContext();

			mockContext.getCredentials.mockResolvedValue({
				apiKey: 'test-api-key',
				header: true,
				headerName: 'X-Custom-Header',
				headerValue: 'custom-value',
			});

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					apiKey: 'test-api-key',
					model: 'gpt-4o-mini',
					maxRetries: 2,
					configuration: {
						fetch: expect.any(Function),
						organization: '',
						project: null,
						adminAPIKey: null,
						baseURL: 'https://api.openai.com/v1',
						defaultHeaders: {
							...defaultHeaders,
							'X-Custom-Header': 'custom-value',
						},
						fetchOptions: {
							dispatcher: {},
						},
					},
					callbacks: expect.arrayContaining([expect.any(Object)]),
					modelKwargs: {},
					onFailedAttempt: expect.any(Function),
				}),
			);
		});

		it('should handle all available options v1.2', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.2 });
			const options = {
				frequencyPenalty: 0.5,
				maxTokens: 1000,
				presencePenalty: 0.3,
				temperature: 0.8,
				topP: 0.9,
				timeout: 45000,
				maxRetries: 3,
				responseFormat: 'json_object' as const,
				reasoningEffort: 'high' as const,
			};

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return options;
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					apiKey: 'test-api-key',
					model: 'gpt-4o-mini',
					frequencyPenalty: 0.5,
					maxTokens: 1000,
					presencePenalty: 0.3,
					temperature: 0.8,
					topP: 0.9,
					timeout: 45000,
					maxRetries: 3,
					configuration: {
						fetch: expect.any(Function),
						organization: '',
						project: null,
						adminAPIKey: null,
						baseURL: 'https://api.openai.com/v1',
						defaultHeaders,
						fetchOptions: {
							dispatcher: {},
						},
					},
					callbacks: expect.arrayContaining([expect.any(Object)]),
					modelKwargs: {
						response_format: { type: 'json_object' },
						reasoning_effort: 'high',
					},
					onFailedAttempt: expect.any(Function),
				}),
			);
		});

		it('should only add valid reasoning effort to modelKwargs', async () => {
			const mockContext = setupMockContext();
			const options = {
				reasoningEffort: 'invalid' as 'none' | 'low' | 'medium' | 'high',
			};

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return options;
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					model: 'gpt-4o-mini',
					modelKwargs: {}, // Should not include invalid reasoning_effort
				}),
			);
		});

		it('should create N8nLlmTracing callback', async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedN8nLlmTracing).toHaveBeenCalledWith(
				mockContext,
				expect.objectContaining({
					tokensUsageParser: openAiTokensUsageParser,
					redactedHeaders: [],
				}),
			);
		});

		it('should pass the declared header name to N8nLlmTracing', async () => {
			const mockContext = setupMockContext();
			mockContext.getCredentials = vi.fn().mockResolvedValue({
				apiKey: 'test-api-key',
				header: true,
				headerName: 'x-custom-header',
				headerValue: 'secret-value',
			});

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedN8nLlmTracing).toHaveBeenCalledWith(
				mockContext,
				expect.objectContaining({
					tokensUsageParser: openAiTokensUsageParser,
					redactedHeaders: ['x-custom-header'],
				}),
			);
		});

		it('should create failed attempt handler', async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(mockedMakeN8nLlmFailedAttemptHandler).toHaveBeenCalledWith(
				mockContext,
				expect.any(Function), // openAiFailedAttemptHandler
			);
		});

		it('should use default values for maxRetries when not provided', async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			// timeout is now controlled at the undici level via fetchOptions dispatcher
			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					maxRetries: 2,
				}),
			);
		});

		it('should set supportsStrictToolCalling to false for OpenAI-compatible backends', async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					supportsStrictToolCalling: false,
				}),
			);
		});

		it('should prioritize options.baseURL over credentials.url', async () => {
			const optionsBaseURL = 'https://options-api.example.com/v1';
			const credentialsURL = 'https://credentials-api.example.com/v1';
			const mockContext = setupMockContext();

			mockContext.getCredentials.mockResolvedValue({
				apiKey: 'test-api-key',
				url: credentialsURL,
			});

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options')
					return {
						baseURL: optionsBaseURL,
					};
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					configuration: {
						fetch: expect.any(Function),
						organization: '',
						project: null,
						adminAPIKey: null,
						baseURL: optionsBaseURL,
						fetchOptions: {
							dispatcher: {},
						},
						defaultHeaders,
					},
				}),
			);
		});

		it('should handle text response format correctly v1.2', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.2 });
			const options = {
				responseFormat: 'text' as const,
			};

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return options;
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					modelKwargs: {
						response_format: { type: 'text' },
					},
				}),
			);
		});

		it('should handle all reasoning effort values correctly', async () => {
			const reasoningEffortValues = ['low', 'medium', 'high'] as const;

			for (const effort of reasoningEffortValues) {
				const mockContext = setupMockContext();

				mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'model.value') return 'gpt-4o-mini';
					if (paramName === 'options')
						return {
							reasoningEffort: effort,
						};
					return undefined;
				});

				await lmChatOpenAi.supplyData.call(mockContext, 0);

				expect(MockedChatOpenAI).toHaveBeenCalledWith(
					expect.objectContaining({
						modelKwargs: {
							reasoning_effort: effort,
						},
					}),
				);

				vi.clearAllMocks();
			}
		});

		it('should merge extraBody into modelKwargs for Chat Completions', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.2 });
			const options = {
				extraBody: '{"enable_search":true,"custom_temperature":0.25}',
				responseFormat: 'json_object' as const,
				reasoningEffort: 'high' as const,
			};

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return options;
				return undefined;
			});

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					modelKwargs: {
						response_format: { type: 'json_object' },
						reasoning_effort: 'high',
						enable_search: true,
						custom_temperature: 0.25,
					},
				}),
			);
		});

		it('should merge extraBody into modelKwargs for Responses API', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.3 });
			const options = {
				extraBody: '{"enable_search":true}',
				promptCacheKey: 'cache_key_1',
			};
			const mockResponsesParams = {
				prompt_cache_key: 'cache_key_1',
			};

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'responsesApiEnabled') return true;
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return options;
				if (paramName === 'builtInTools') return {};
				return undefined;
			});

			//@ts-expect-error - Mocking
			mockedCommon.prepareAdditionalResponsesParams = vi.fn().mockReturnValue(mockResponsesParams);
			//@ts-expect-error - Mocking
			mockedCommon.formatBuiltInTools = vi.fn().mockReturnValue([]);

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					useResponsesApi: true,
					modelKwargs: {
						prompt_cache_key: 'cache_key_1',
						enable_search: true,
					},
				}),
			);
		});

		it('should reject invalid extraBody JSON values', async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return { extraBody: 'not json' };
				return undefined;
			});

			const result = lmChatOpenAi.supplyData.call(mockContext, 0);
			await expect(result).rejects.toThrow('The value in the "Extra Body" field is not valid JSON');
			await expect(result).rejects.toThrow(NodeOperationError);
		});

		it.each(['[1,2]', '"invalid"', 'true', 'null'])(
			'should reject extraBody JSON values that are not objects: %s',
			async (extraBody) => {
				const mockContext = setupMockContext();

				mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'model.value') return 'gpt-4o-mini';
					if (paramName === 'options') return { extraBody };
					return undefined;
				});

				const result = lmChatOpenAi.supplyData.call(mockContext, 0);
				await expect(result).rejects.toThrow(
					'The value in the "Extra Body" field must be a JSON object',
				);
				await expect(result).rejects.toThrow(NodeOperationError);
			},
		);

		// Reserved names, refused whatever the caller does with them: this node merges with
		// `Object.assign`, so `__proto__` would repoint the prototype of the options object.
		it.each([
			['{"__proto__":{"polluted":true}}', '__proto__'],
			['{"constructor":{"x":1}}', 'constructor'],
		])('should reject a reserved extraBody key: %s', async (extraBody, key) => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return { extraBody };
				return undefined;
			});

			const result = lmChatOpenAi.supplyData.call(mockContext, 0);
			await expect(result).rejects.toThrow(`The "Extra Body" field cannot set "${key}"`);
			await expect(result).rejects.toThrow(NodeOperationError);
		});

		it('should wrap Chat Completions models to normalize empty tool-call content', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.2 });
			const wrappedModel = { wrapped: true };

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				return undefined;
			});
			mockedWrapChatModelMessageInput.mockReturnValueOnce(wrappedModel as never);

			const result = await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(mockedWrapChatModelMessageInput).toHaveBeenCalledTimes(1);
			expect(mockedWrapChatModelMessageInput).toHaveBeenCalledWith(
				MockedChatOpenAI.mock.instances[0],
			);
			expect(result.response).toBe(wrappedModel);
		});

		it('should not wrap Responses API models', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.3 });

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'responsesApiEnabled') return true;
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				if (paramName === 'builtInTools') return {};
				return undefined;
			});
			//@ts-expect-error - Mocking
			mockedCommon.formatBuiltInTools = vi.fn().mockReturnValue([]);

			const result = await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(mockedWrapChatModelMessageInput).not.toHaveBeenCalled();
			expect(result.response).toBe(MockedChatOpenAI.mock.instances[0]);
		});

		describe('reasoning_effort: none', () => {
			describe('map unit tests', () => {
				// Uses the exported predicate — not a reimplementation.
				// If the internal regex changes, these tests automatically reflect it.
				it.each([
					// gpt-5 base tier
					['gpt-5.1', true],
					['gpt-5.2', true],
					['gpt-5.4', true],
					['gpt-5.5', true],
					['gpt-5.6', true],
					// gpt-5 extra tiers
					['gpt-5.4-mini', true],
					['gpt-5.4-nano', true],
					['gpt-5.6-sol', true],
					['gpt-5.6-terra', true],
					['gpt-5.6-luna', true],
					// gpt-6 named variants
					['gpt-6-sol', true],
					['gpt-6-luna', true],
					['gpt-6.1-terra', true],
					// date suffixes
					['gpt-5.4-2025-10-01', true],
					['gpt-6-sol-2025-11-01', true],
					// unsupported — base gpt-5 and gpt-5-* without a numeric minor version
					['gpt-5', false],
					['gpt-5-mini', false],
					['gpt-5-nano', false],
					['gpt-5-pro', false],
					// unsupported — pro and codex variants
					['gpt-5.4-pro', false],
					['gpt-5.5-pro', false],
					['gpt-5.1-codex', false],
					['gpt-5.1-codex-max', false],
					['gpt-5.1-codex-mini', false],
					['gpt-5.2-codex', false],
					['gpt-5.3-codex', false],
					// unsupported — chat-latest and other compound suffixes
					['gpt-5.4-chat-latest', false],
					// unsupported — gpt-6 models not in the map
					['gpt-6-astra', false],
					['gpt-6.1-sol', false],
					['gpt-6', false],
					// unsupported — unverified minor versions
					['gpt-5.1-mini', false],
					['gpt-5.3', false],
					// unsupported — typos / partial matches
					['gpt-5.4x', false],
				] as Array<[string, boolean]>)('isNoneReasoningSupported(%s) → %s', (model, expected) => {
					expect(isNoneReasoningSupported(model)).toBe(expected);
				});
			});

			describe('Chat Completions pass-through', () => {
				it('forwards reasoning_effort: none for model gpt-5.4', async () => {
					const mockContext = setupMockContext({ typeVersion: 1.2 });

					mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
						if (paramName === 'model.value') return 'gpt-5.4';
						if (paramName === 'options') return { reasoningEffort: 'none' };
						return undefined;
					});

					await lmChatOpenAi.supplyData.call(mockContext, 0);

					expect(MockedChatOpenAI).toHaveBeenCalledWith(
						expect.objectContaining({
							model: 'gpt-5.4',
							modelKwargs: { reasoning_effort: 'none' },
						}),
					);
				});
			});

			describe('Responses API pass-through', () => {
				it('maps none to reasoning: { effort: none } for model gpt-5.4', async () => {
					const mockContext = setupMockContext({ typeVersion: 1.3 });

					mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
						if (paramName === 'responsesApiEnabled') return true;
						if (paramName === 'model.value') return 'gpt-5.4';
						if (paramName === 'options') return { reasoningEffort: 'none' };
						if (paramName === 'builtInTools') return {};
						return undefined;
					});

					// Run the real mapping so this test fails on a regression, not on a stub.
					const actualCommon = await vi.importActual<typeof common>('../LMChatOpenAi/common');
					mockedCommon.prepareAdditionalResponsesParams = vi.fn(
						actualCommon.prepareAdditionalResponsesParams,
					);
					//@ts-expect-error - Mocking
					mockedCommon.formatBuiltInTools = vi.fn().mockReturnValue([]);

					await lmChatOpenAi.supplyData.call(mockContext, 0);

					expect(MockedChatOpenAI).toHaveBeenCalledWith(
						expect.objectContaining({
							model: 'gpt-5.4',
							modelKwargs: expect.objectContaining({ reasoning: { effort: 'none' } }),
						}),
					);
				});
			});

			describe('runtime guard', () => {
				it.each(['gpt-5', 'gpt-5.4-pro', 'gpt-5.1-codex', 'gpt-6-astra'])(
					'throws NodeOperationError when reasoningEffort: none is used with unsupported model %s',
					async (model) => {
						const mockContext = setupMockContext({ typeVersion: 1.2 });

						mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
							if (paramName === 'model.value') return model;
							if (paramName === 'options') return { reasoningEffort: 'none' as const };
							return undefined;
						});

						const result = lmChatOpenAi.supplyData.call(mockContext, 0);
						await expect(result).rejects.toThrow(NodeOperationError);
						await expect(result).rejects.toThrow(
							`Reasoning effort 'none' is not supported by model "${model}"`,
						);
					},
				);

				it('does not throw when reasoningEffort: none is used with gpt-6-sol', async () => {
					const mockContext = setupMockContext({ typeVersion: 1.2 });

					mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
						if (paramName === 'model.value') return 'gpt-6-sol';
						if (paramName === 'options') return { reasoningEffort: 'none' as const };
						return undefined;
					});

					await expect(lmChatOpenAi.supplyData.call(mockContext, 0)).resolves.toBeDefined();
				});

				it('applies the guard on the Responses API path', async () => {
					const mockContext = setupMockContext({ typeVersion: 1.3 });

					mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
						if (paramName === 'responsesApiEnabled') return true;
						if (paramName === 'model.value') return 'gpt-5';
						if (paramName === 'options') return { reasoningEffort: 'none' as const };
						return undefined;
					});

					await expect(lmChatOpenAi.supplyData.call(mockContext, 0)).rejects.toThrow(
						NodeOperationError,
					);
				});

				it('applies the guard for typeVersion 1.1, where the model is a plain string', async () => {
					const mockContext = setupMockContext({ typeVersion: 1.1 });

					mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
						if (paramName === 'model') return 'gpt-5';
						if (paramName === 'options') return { reasoningEffort: 'none' as const };
						return undefined;
					});

					await expect(lmChatOpenAi.supplyData.call(mockContext, 0)).rejects.toThrow(
						'Reasoning effort \'none\' is not supported by model "gpt-5"',
					);
				});

				it('skips the guard when a custom base URL is configured', async () => {
					const mockContext = setupMockContext({ typeVersion: 1.2 });
					mockContext.getCredentials = vi
						.fn()
						.mockResolvedValue({ apiKey: 'test-api-key', url: 'https://example.com/v1' });

					mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
						if (paramName === 'model.value') return 'gpt-5';
						if (paramName === 'options') return { reasoningEffort: 'none' as const };
						return undefined;
					});

					await expect(lmChatOpenAi.supplyData.call(mockContext, 0)).resolves.toBeDefined();
				});
			});
		});
	});

	describe('methods', () => {
		beforeEach(() => {
			setupMockContext();
		});

		it('should have searchModels method', () => {
			expect(lmChatOpenAi.methods).toEqual({
				listSearch: {
					searchModels: expect.any(Function),
				},
			});
		});

		it('should force Responses API and include additional params for v1.3', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.3 });

			const options: IDataObject = {
				conversationId: 'conv_123',
				promptCacheKey: 'cache_key_1',
				safetyIdentifier: 'user-42',
				serviceTier: 'priority' as const,
				topLogprobs: 10,
				metadata: '{"team":"ai"}',
				textFormat: {
					textOptions: [{ type: 'json_object', verbosity: 'high' }],
				},
				promptConfig: {
					promptOptions: [{ promptId: 'p_1', version: '1', variables: '{"name":"n8n"}' }],
				},
			};

			const mockResponsesParams = {
				custom: true,
			};

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'responsesApiEnabled') return true;
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return options;
				return undefined;
			});

			//@ts-expect-error - Mocking
			mockedCommon.prepareAdditionalResponsesParams = vi.fn().mockReturnValue(mockResponsesParams);

			//@ts-expect-error - Mocking
			mockedCommon.formatBuiltInTools = vi.fn().mockReturnValue([]);

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(mockedCommon.prepareAdditionalResponsesParams).toHaveBeenCalledWith(options);

			expect(MockedChatOpenAI).toHaveBeenCalledWith(
				expect.objectContaining({
					useResponsesApi: true,
					modelKwargs: mockResponsesParams,
				}),
			);
		});

		it('should attach built-in tools to model metadata (v1.3)', async () => {
			const mockContext = setupMockContext({ typeVersion: 1.3 });

			const builtInTools: IDataObject = {
				webSearch: { searchContextSize: 'high', allowedDomains: 'google.com, wikipedia.org' },
				fileSearch: { vectorStoreIds: '["vs_1"]', filters: '{}', maxResults: 2 },
				codeInterpreter: true,
			};

			const mockTools = [
				{
					customTools: true,
				},
			];

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'responsesApiEnabled') return true;
				if (paramName === 'model.value') return 'gpt-4o-mini';
				if (paramName === 'options') return {};
				if (paramName === 'builtInTools') return builtInTools;
				return undefined;
			});

			//@ts-expect-error - Mocking
			mockedCommon.formatBuiltInTools = vi.fn().mockReturnValue(mockTools);

			await lmChatOpenAi.supplyData.call(mockContext, 0);

			expect(mockedCommon.formatBuiltInTools).toHaveBeenCalledWith(builtInTools);

			const instance: unknown = MockedChatOpenAI.mock.instances[0];
			expect(instance).toBeDefined();
			expect((instance as { metadata?: { tools?: unknown } }).metadata).toBeDefined();
			expect((instance as { metadata?: { tools?: unknown } }).metadata?.tools).toEqual(mockTools);
		});
	});
});
