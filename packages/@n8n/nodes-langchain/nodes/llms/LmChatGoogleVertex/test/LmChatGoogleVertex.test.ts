import { ChatVertexAI } from '@langchain/google-vertexai';
import {
	makeN8nLlmFailedAttemptHandler,
	N8nLlmTracing,
	usageMetadataTokensUsageParser,
} from '@n8n/ai-utilities';
import { createMockExecuteFunction } from 'n8n-nodes-base/test/nodes/Helpers';
import { NodeHelpers } from 'n8n-workflow';
import type { INode, ISupplyDataFunctions } from 'n8n-workflow';
import type { Mocked } from 'vitest';

import { LmChatGoogleVertex } from '../LmChatGoogleVertex.node';

vi.mock('@langchain/google-vertexai');
vi.mock('@n8n/ai-utilities');
vi.mock('@n8n/utils/format-pem-block', () => ({
	formatPemBlock: vi.fn().mockImplementation((key: string) => key),
}));

const MockedChatVertexAI = vi.mocked(ChatVertexAI);
const mockedMakeN8nLlmFailedAttemptHandler = vi.mocked(makeN8nLlmFailedAttemptHandler);

describe('LmChatGoogleVertex - Thinking options', () => {
	let lmChatGoogleVertex: LmChatGoogleVertex;
	let mockContext: Mocked<ISupplyDataFunctions>;

	const mockNode: INode = {
		id: '1',
		name: 'Google Vertex Chat Model',
		typeVersion: 1,
		type: 'n8n-nodes-langchain.lmChatGoogleVertex',
		position: [0, 0],
		parameters: {},
	};

	const setupMockContext = () => {
		mockContext = createMockExecuteFunction<ISupplyDataFunctions>(
			{},
			mockNode,
		) as Mocked<ISupplyDataFunctions>;

		mockContext.getCredentials = vi.fn().mockResolvedValue({
			privateKey: 'test-private-key',
			email: 'test@n8n.io',
			region: 'us-central1',
			projectId: ' target-project ',
		});
		mockContext.getNode = vi.fn().mockReturnValue(mockNode);
		//@ts-expect-error - Mocking
		mockContext.getNodeParameter = vi.fn();

		mockedMakeN8nLlmFailedAttemptHandler.mockReturnValue(vi.fn());

		return mockContext;
	};

	beforeEach(() => {
		lmChatGoogleVertex = new LmChatGoogleVertex();
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('supplyData - thinking budget parameter passing', () => {
		it('should not include thinkingBudget in model config when not specified', async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'modelName') return 'gemini-2.5-flash';
				if (paramName === 'projectId') return 'test-project';
				if (paramName === 'options') {
					// Return options without thinkingBudget
					return {
						maxOutputTokens: 2048,
						temperature: 0.4,
						topK: 40,
						topP: 0.9,
					};
				}
				if (paramName === 'options.safetySettings.values') return null;
				return undefined;
			});

			await lmChatGoogleVertex.supplyData.call(mockContext, 0);
			expect(mockContext.getNodeParameter).toHaveBeenCalledWith('projectId', 0, '', {
				extractValue: true,
			});
			expect(MockedChatVertexAI).toHaveBeenCalledTimes(1);
			const callArgs = MockedChatVertexAI.mock.calls[0][0];
			expect(callArgs).not.toHaveProperty('thinkingBudget');
			expect(callArgs).toMatchObject({
				authOptions: {
					projectId: 'test-project',
					credentials: {
						client_email: 'test@n8n.io',
						private_key: 'test-private-key',
					},
				},
				location: 'us-central1',
				model: 'gemini-2.5-flash',
				topK: 40,
				topP: 0.9,
				temperature: 0.4,
				maxOutputTokens: 2048,
			});
		});

		it.each([undefined, 'googleVertexAiApi'])(
			'uses the global node override with authentication %s',
			async (authentication) => {
				const mockContext = setupMockContext();

				mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'authentication') return authentication;
					if (paramName === 'modelName') return 'gemini-3.1-flash-lite';
					if (paramName === 'projectId') return ' test-project ';
					if (paramName === 'location') return 'global';
					if (paramName === 'options') return {};
					if (paramName === 'options.safetySettings.values') return null;
					return undefined;
				});

				await lmChatGoogleVertex.supplyData.call(mockContext, 0);

				const callArgs = MockedChatVertexAI.mock.calls[0][0];
				expect(callArgs?.location).toBe('global');
				expect(mockContext.getCredentials).toHaveBeenCalledWith(authentication ?? 'googleApi');
				expect(callArgs).not.toHaveProperty('endpoint');
				expect(callArgs?.authOptions?.projectId).toBe(
					authentication === 'googleVertexAiApi' ? 'target-project' : 'test-project',
				);
			},
		);

		it('routes the EU multi-region location through the .rep. data-residency endpoint', async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'modelName') return 'gemini-3.1-flash-lite';
				if (paramName === 'projectId') return 'test-project';
				if (paramName === 'location') return 'eu';
				if (paramName === 'options') return {};
				if (paramName === 'options.safetySettings.values') return null;
				return undefined;
			});

			await lmChatGoogleVertex.supplyData.call(mockContext, 0);

			const callArgs = MockedChatVertexAI.mock.calls[0][0];
			expect(callArgs?.location).toBe('eu');
			expect(callArgs?.endpoint).toBe('aiplatform.eu.rep.googleapis.com');
		});

		it.each([undefined, 'googleVertexAiApi'])(
			'falls back to the credential region with authentication %s',
			async (authentication) => {
				const mockContext = setupMockContext();

				mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
					if (paramName === 'authentication') return authentication;
					if (paramName === 'modelName') return 'gemini-2.5-flash';
					if (paramName === 'projectId') return 'test-project';
					if (paramName === 'location') return '';
					if (paramName === 'options') return {};
					if (paramName === 'options.safetySettings.values') return null;
					return undefined;
				});

				await lmChatGoogleVertex.supplyData.call(mockContext, 0);

				const callArgs = MockedChatVertexAI.mock.calls[0][0];
				expect(callArgs?.location).toBe('us-central1');
				expect(callArgs).not.toHaveProperty('endpoint');
			},
		);

		it('requires the new credential project even when a node project is stored', async () => {
			const context = setupMockContext();
			context.getCredentials.mockResolvedValue({
				email: 'test@n8n.io',
				privateKey: 'test-private-key',
				region: 'global',
				projectId: '',
			});
			context.getNodeParameter.mockImplementation((name: string) => {
				if (name === 'authentication') return 'googleVertexAiApi';
				if (name === 'projectId') return 'stale-node-project';
				return undefined;
			});

			await expect(lmChatGoogleVertex.supplyData.call(context, 0)).rejects.toThrow('project ID');
			expect(MockedChatVertexAI).not.toHaveBeenCalled();
		});

		it('should include thinkingBudget in model config when specified', async () => {
			const mockContext = setupMockContext();
			const expectedThinkingBudget = 1024;

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'modelName') return 'gemini-2.5-flash';
				if (paramName === 'projectId') return 'test-project';
				if (paramName === 'options') {
					// Return options with thinkingBudget
					return {
						maxOutputTokens: 2048,
						temperature: 0.4,
						topK: 40,
						topP: 0.9,
						thinkingBudget: expectedThinkingBudget,
					};
				}
				if (paramName === 'options.safetySettings.values') return null;
				return undefined;
			});

			await lmChatGoogleVertex.supplyData.call(mockContext, 0);
			expect(MockedChatVertexAI).toHaveBeenCalledWith(
				expect.objectContaining({
					authOptions: {
						projectId: 'test-project',
						credentials: {
							client_email: 'test@n8n.io',
							private_key: 'test-private-key',
						},
					},
					location: 'us-central1',
					model: 'gemini-2.5-flash',
					topK: 40,
					topP: 0.9,
					temperature: 0.4,
					maxOutputTokens: 2048,
					thinkingBudget: expectedThinkingBudget,
					// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
					callbacks: expect.arrayContaining([expect.any(Object)]),
					// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
					onFailedAttempt: expect.any(Function),
				}),
			);
		});
	});

	describe('supplyData - thinking level parameter passing', () => {
		const supplyWithOptions = async (
			options: Record<string, unknown>,
			modelName = 'gemini-4-neon',
		) => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'modelName') return modelName;
				if (paramName === 'projectId') return 'test-project';
				if (paramName === 'options') return options;
				if (paramName === 'options.safetySettings.values') return null;
				return undefined;
			});

			await lmChatGoogleVertex.supplyData.call(mockContext, 0);
			return MockedChatVertexAI.mock.calls[0][0];
		};

		it.each([
			['minimal', 'MINIMAL'],
			['low', 'LOW'],
			['medium', 'MEDIUM'],
			['high', 'HIGH'],
			['xhigh', 'XHIGH'],
			['max', 'MAX'],
		])('should send thinkingLevel "%s" as "%s" without thinkingBudget', async (level, expected) => {
			const callArgs = await supplyWithOptions({ thinkingLevel: level });

			expect(callArgs).toHaveProperty('thinkingLevel', expected);
			expect(callArgs).not.toHaveProperty('thinkingBudget');
		});

		it('should accept a level from an expression in any letter case', async () => {
			const callArgs = await supplyWithOptions({ thinkingLevel: 'High' });

			expect(callArgs).toHaveProperty('thinkingLevel', 'HIGH');
		});

		it.each([undefined, ''])(
			'should send neither level nor budget when thinkingLevel is %j',
			async (level) => {
				const callArgs = await supplyWithOptions({ thinkingLevel: level });

				expect(callArgs).not.toHaveProperty('thinkingLevel');
				expect(callArgs).not.toHaveProperty('thinkingBudget');
			},
		);

		it('should keep sending thinkingBudget when the level is empty', async () => {
			const callArgs = await supplyWithOptions(
				{ thinkingLevel: '', thinkingBudget: 1024 },
				'gemini-3.8-flash',
			);

			expect(callArgs).toHaveProperty('thinkingBudget', 1024);
			expect(callArgs).not.toHaveProperty('thinkingLevel');
		});

		it('should drop thinkingBudget when both are set', async () => {
			const callArgs = await supplyWithOptions({ thinkingLevel: 'low', thinkingBudget: 8000 });

			expect(callArgs).toHaveProperty('thinkingLevel', 'LOW');
			expect(callArgs).not.toHaveProperty('thinkingBudget');
		});

		it('should pass a level that is not in the list to the API', async () => {
			const callArgs = await supplyWithOptions({ thinkingLevel: 'ultra' });

			expect(callArgs).toHaveProperty('thinkingLevel', 'ULTRA');
		});

		it('should reject a level with characters that are not letters', async () => {
			await expect(supplyWithOptions({ thinkingLevel: 'hi gh' })).rejects.toThrow(
				'Invalid thinking level "hi gh"',
			);
			expect(MockedChatVertexAI).not.toHaveBeenCalled();
		});
	});

	describe('thinking options in node description', () => {
		it('should offer thinkingLevel next to thinkingBudget', () => {
			const options = lmChatGoogleVertex.description.properties.find((p) => p?.name === 'options');
			const names = options?.options?.map((o) => o.name);

			expect(names).toEqual(expect.arrayContaining(['thinkingBudget', 'thinkingLevel']));

			const level = options?.options?.find((o) => o.name === 'thinkingLevel');
			expect(level).toMatchObject({ type: 'options', default: '' });
		});
	});

	describe('supplyData - failed attempt error handling', () => {
		const getCustomErrorHandler = async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'modelName') return 'gemini-3.1-flash-lite';
				if (paramName === 'projectId') return 'test-project';
				if (paramName === 'options') return {};
				if (paramName === 'options.safetySettings.values') return null;
				return undefined;
			});

			await lmChatGoogleVertex.supplyData.call(mockContext, 0);

			return mockedMakeN8nLlmFailedAttemptHandler.mock.calls[0][1]!;
		};

		it('should map 403 to a friendly unauthorized error', async () => {
			const handler = await getCustomErrorHandler();

			expect(() => handler({ response: { status: 403 } })).toThrowError(
				'Unauthorized for this project',
			);
		});

		it('should surface the Google error detail on 400', async () => {
			const handler = await getCustomErrorHandler();
			const error = {
				message: 'Google request failed with status code 400',
				response: {
					status: 400,
					data: { error: { message: 'Function call is missing a thought_signature' } },
				},
			};

			try {
				handler(error);
				expect.unreachable('handler should throw');
			} catch (e) {
				expect(e).toMatchObject({
					message: 'Bad request - please check your parameters',
					description: 'Function call is missing a thought_signature',
				});
			}
		});

		it('should fall back to the raw error message on 400 when no Google detail is found', async () => {
			const handler = await getCustomErrorHandler();
			const error = {
				message: 'Request had invalid authentication scopes',
				response: { status: 400 },
			};

			try {
				handler(error);
				expect.unreachable('handler should throw');
			} catch (e) {
				expect(e).toMatchObject({
					message: 'Bad request - please check your parameters',
					description: 'Request had invalid authentication scopes',
				});
			}
		});

		it('should rethrow the original error for unmapped statuses', async () => {
			const handler = await getCustomErrorHandler();
			const error = { message: 'boom', response: { status: 500 } };

			try {
				handler(error);
				expect.unreachable('handler should throw');
			} catch (e) {
				expect(e).toBe(error);
			}
		});
	});

	describe('supplyData - token usage', () => {
		it('reads the provider usage from the message usage_metadata', async () => {
			const mockContext = setupMockContext();

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'modelName') return 'gemini-2.5-flash';
				if (paramName === 'projectId') return 'test-project';
				if (paramName === 'options') return {};
				if (paramName === 'options.safetySettings.values') return null;
				return undefined;
			});

			await lmChatGoogleVertex.supplyData.call(mockContext, 0);

			expect(vi.mocked(N8nLlmTracing)).toHaveBeenCalledWith(
				mockContext,
				expect.objectContaining({ tokensUsageParser: usageMetadataTokensUsageParser }),
			);
		});
	});

	describe('default model', () => {
		it('declares a current Gemini model as the Model Name default', () => {
			const modelName = lmChatGoogleVertex.description.properties.find(
				// Helpers from the mocked '@n8n/ai-utilities' can contribute undefined entries.
				(property) => property?.name === 'modelName',
			);

			expect(modelName?.default).toBe('gemini-3.8-flash');
		});

		it('passes the default to ChatVertexAI when no model is stored on the node', async () => {
			const mockContext = setupMockContext();
			// A node saved without modelName (n8n omits default-valued parameters) has no stored
			// value, so resolve the parameters the way the engine does: no values, defaults applied.
			const resolvedParameters = NodeHelpers.getNodeParameters(
				// Helpers from the mocked '@n8n/ai-utilities' can contribute undefined entries.
				lmChatGoogleVertex.description.properties.filter(Boolean),
				{},
				true,
				false,
				mockNode,
				lmChatGoogleVertex.description,
			);

			mockContext.getNodeParameter = vi.fn().mockImplementation((paramName: string) => {
				if (paramName === 'modelName') return resolvedParameters?.modelName;
				if (paramName === 'projectId') return 'test-project';
				if (paramName === 'options') return {};
				return undefined;
			});

			await lmChatGoogleVertex.supplyData.call(mockContext, 0);

			expect(MockedChatVertexAI.mock.calls[0][0]).toMatchObject({ model: 'gemini-3.8-flash' });
		});
	});
});
