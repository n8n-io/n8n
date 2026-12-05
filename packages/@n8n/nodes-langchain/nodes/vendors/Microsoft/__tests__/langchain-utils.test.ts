import type { IWebhookFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { getOptionalOutputParser } from '../../../../utils/output_parsers/N8nOutputParser';
import {
	getChatModel,
	getOptionalMemory,
	getTools,
	preparePrompt,
} from '../../../agents/Agent/agents/ToolsAgent/common';
import { createAgentExecutor } from '../../../agents/Agent/agents/ToolsAgent/V2/execute';
import { invokeAgent } from '../langchain-utils';

vi.mock('../../../agents/Agent/agents/ToolsAgent/common', () => ({
	getChatModel: vi.fn(),
	getOptionalMemory: vi.fn(),
	getTools: vi.fn(),
	preparePrompt: vi.fn(),
}));

vi.mock('../../../agents/Agent/agents/ToolsAgent/V2/execute', () => ({
	createAgentExecutor: vi.fn(),
}));

vi.mock('../../../../utils/output_parsers/N8nOutputParser', () => ({
	getOptionalOutputParser: vi.fn(),
}));

describe('langchain-utils', () => {
	describe('invokeAgent', () => {
		let nodeContext: IWebhookFunctions;

		beforeEach(() => {
			vi.clearAllMocks();

			nodeContext = mock<IWebhookFunctions>({
				getNodeParameter: vi.fn(),
				getNode: vi.fn().mockReturnValue({ name: 'Test Node' }),
			});
		});

		test('should throw error if no model is connected', async () => {
			(getChatModel as Mock).mockResolvedValue(null);
			(getOptionalMemory as Mock).mockResolvedValue(null);
			(nodeContext.getNodeParameter as Mock).mockReturnValue(false);

			await expect(invokeAgent(nodeContext, 'test input')).rejects.toThrow(
				'Please connect a model to the Chat Model input',
			);
		});

		test('should throw NodeOperationError if fallback is needed but fallback model is not connected', async () => {
			const mockModel = { name: 'primary-model' };
			(getChatModel as Mock).mockResolvedValueOnce(mockModel).mockResolvedValueOnce(null);

			(getOptionalMemory as Mock).mockResolvedValue(null);
			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return true;
				if (param === 'options') return {};
				return false;
			});

			await expect(invokeAgent(nodeContext, 'test input')).rejects.toThrow(
				'Please connect a model to the Fallback Model input or disable the fallback option',
			);
		});

		test('should invoke agent with microsoftMcpTools when provided', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mcpTools = [{ name: 'mcp-tool1' }, { name: 'mcp-tool2' }];
			const microsoftMcpToolkits = [{ tools: mcpTools }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'test response' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			const result = await invokeAgent(
				nodeContext,
				'test input',
				undefined,
				{},
				microsoftMcpToolkits as any,
			);

			expect(result).toBe('test response');

			expect(getTools).toHaveBeenCalled();
			expect(createAgentExecutor).toHaveBeenCalledWith(
				mockModel,
				[...mockTools, ...mcpTools],
				mockPrompt,
				{ maxIterations: 10 },
				null,
				mockMemory,
				null,
			);
		});

		test('shortens names from both MCP tool sources before calling the model', async () => {
			const prefix = 'lookup_'.padEnd(64, 'x');
			const canvasTool = {
				name: `${prefix}a`,
				metadata: { isMcpTool: true, sourceNodeName: 'MCP Client Tool' },
			};
			const microsoftTool = {
				name: `${prefix}b`,
				metadata: { isMcpTool: true, sourceNodeName: 'Calendar' },
			};
			(getChatModel as Mock).mockResolvedValue({ name: 'model' });
			(getTools as Mock).mockResolvedValue([canvasTool]);
			(createAgentExecutor as Mock).mockReturnValue({
				invoke: vi.fn().mockResolvedValue({ output: 'ok' }),
			});
			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) =>
				param === 'options' ? {} : false,
			);

			await invokeAgent(nodeContext, 'test input', undefined, {}, [
				{ tools: [microsoftTool] },
			] as any);

			expect(canvasTool.name).toHaveLength(64);
			expect(microsoftTool.name).toHaveLength(64);
			expect(canvasTool.name).not.toBe(microsoftTool.name);
		});

		test('should invoke agent without microsoftMcpTools when not provided', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'test response' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			const result = await invokeAgent(nodeContext, 'test input');

			expect(result).toBe('test response');
			expect(createAgentExecutor).toHaveBeenCalledWith(
				mockModel,
				mockTools,
				mockPrompt,
				{ maxIterations: 10 },
				null,
				mockMemory,
				null,
			);
		});

		test('should handle custom systemMessage parameter', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'test response' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			const customSystemMessage = 'Custom system message';
			const result = await invokeAgent(nodeContext, 'test input', customSystemMessage);

			expect(result).toBe('test response');
			expect(mockExecutor.invoke).toHaveBeenCalledWith(
				expect.objectContaining({
					input: 'test input',
					system_message: customSystemMessage,
				}),
				{ signal: expect.any(AbortSignal) },
			);
		});

		test('should handle fallback model when needsFallback is true', async () => {
			const mockModel = { name: 'primary-model' };
			const mockFallbackModel = { name: 'fallback-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'test response' }),
			};

			(getChatModel as Mock)
				.mockResolvedValueOnce(mockModel)
				.mockResolvedValueOnce(mockFallbackModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return true;
				if (param === 'options') return {};
				return false;
			});

			const result = await invokeAgent(nodeContext, 'test input');

			expect(result).toBe('test response');
			expect(createAgentExecutor).toHaveBeenCalledWith(
				mockModel,
				mockTools,
				mockPrompt,
				{ maxIterations: 10 },
				null,
				mockMemory,
				mockFallbackModel,
			);
		});

		test('should handle custom maxIterations option', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'test response' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return { maxIterations: 20 };
				return false;
			});

			const result = await invokeAgent(nodeContext, 'test input');

			expect(result).toBe('test response');
			expect(createAgentExecutor).toHaveBeenCalledWith(
				mockModel,
				mockTools,
				mockPrompt,
				{ maxIterations: 20 },
				null,
				mockMemory,
				null,
			);
		});

		test('should throw NodeOperationError when executor returns rejected status', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockError = new Error('Execution failed');
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ status: 'rejected', reason: mockError }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			await expect(invokeAgent(nodeContext, 'test input')).rejects.toThrow(NodeOperationError);
		});

		test('should parse JSON output when memory and outputParser are present', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockOutputParser = { name: 'outputParser' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: '{"output": {"result": "parsed response"}}' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(mockOutputParser);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			const result = await invokeAgent(nodeContext, 'test input');

			expect(result).toEqual({ result: 'parsed response' });
		});

		test('should return raw output when memory is present but outputParser is not', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'raw output response' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			const result = await invokeAgent(nodeContext, 'test input');

			expect(result).toBe('raw output response');
		});

		test('should concatenate microsoftMcpTools with regular tools', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }, { name: 'tool2' }];
			const mcpTools = [{ name: 'mcp-tool1' }, { name: 'mcp-tool2' }];
			const microsoftMcpToolkits = [{ tools: mcpTools }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'test response' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			await invokeAgent(nodeContext, 'test input', undefined, {}, microsoftMcpToolkits as any);

			expect(createAgentExecutor).toHaveBeenCalledWith(
				mockModel,
				[...mockTools, ...mcpTools],
				mockPrompt,
				{ maxIterations: 10 },
				null,
				mockMemory,
				null,
			);
		});

		test('should use empty array for microsoftMcpTools when not provided', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'test response' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			await invokeAgent(nodeContext, 'test input');

			// Verify that only regular tools were used (no microsoftMcpTools)
			expect(createAgentExecutor).toHaveBeenCalledWith(
				mockModel,
				mockTools,
				mockPrompt,
				{ maxIterations: 10 },
				null,
				mockMemory,
				null,
			);
		});

		test('should pass custom invokeOptions to executor', async () => {
			const mockModel = { name: 'primary-model' };
			const mockMemory = { name: 'memory' };
			const mockTools = [{ name: 'tool1' }];
			const mockPrompt = { name: 'prompt' };
			const mockExecutor = {
				invoke: vi.fn().mockResolvedValue({ output: 'test response' }),
			};

			(getChatModel as Mock).mockResolvedValue(mockModel);
			(getOptionalMemory as Mock).mockResolvedValue(mockMemory);
			(getTools as Mock).mockResolvedValue(mockTools);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue(mockPrompt);
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);

			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			const customInvokeOptions = { timeout: 5000, tags: ['test'] };
			await invokeAgent(nodeContext, 'test input', undefined, customInvokeOptions);

			expect(mockExecutor.invoke).toHaveBeenCalledWith(
				expect.objectContaining({
					input: 'test input',
				}),
				{ ...customInvokeOptions, signal: expect.any(AbortSignal) },
			);
		});

		test('should abort the signal of a failed run', async () => {
			const mockExecutor = { invoke: vi.fn().mockRejectedValue(new Error('A tool failed')) };

			(getChatModel as Mock).mockResolvedValue({ name: 'primary-model' });
			(getOptionalMemory as Mock).mockResolvedValue({ name: 'memory' });
			(getTools as Mock).mockResolvedValue([{ name: 'tool1' }]);
			(getOptionalOutputParser as Mock).mockResolvedValue(null);
			(preparePrompt as Mock).mockReturnValue({ name: 'prompt' });
			(createAgentExecutor as Mock).mockReturnValue(mockExecutor);
			(nodeContext.getNodeParameter as Mock).mockImplementation((param: string) => {
				if (param === 'needsFallback') return false;
				if (param === 'options') return {};
				return false;
			});

			await expect(invokeAgent(nodeContext, 'test input')).rejects.toThrow('A tool failed');

			const [, invokeOptions] = mockExecutor.invoke.mock.calls[0] as [
				unknown,
				{ signal: AbortSignal },
			];
			expect(invokeOptions.signal.aborted).toBe(true);
		});
	});
});
