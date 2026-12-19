import { DynamicStructuredTool } from '@langchain/core/tools';
import { StructuredToolkit } from 'n8n-core';
import type { IWebhookFunctions } from 'n8n-workflow';
import { MCP_CLIENT_TOOL_NODE_TYPE, NodeOperationError } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod/v3';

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

		test.each([
			['lookup_'.padEnd(65, 'x'), true],
			['lookup', false],
		])('checks for duplicate canvas tool names after aliasing (%s)', async (name, needsAlias) => {
			const { getTools: collectTools } = await vi.importActual<
				typeof import('../../../agents/Agent/agents/ToolsAgent/common')
			>('../../../agents/Agent/agents/ToolsAgent/common');
			const createTool = (sourceNodeName?: string) =>
				new DynamicStructuredTool({
					name,
					description: 'Look up a record',
					schema: z.object({}),
					func: async () => 'ok',
					metadata: { isMcpTool: true, sourceNodeName },
				});
			const canvasTools = [createTool(), createTool()];
			const microsoftTool = createTool('Calendar');
			const webhook = mock<IWebhookFunctions>({
				getNodeParameter: vi.fn((parameter: string) => (parameter === 'options' ? {} : false)),
				getNode: nodeContext.getNode,
				getRequestObject: vi.fn(),
				getParentNodes: vi.fn(() =>
					['First MCP server', 'Second MCP server'].map((nodeName) => ({
						id: nodeName,
						name: nodeName,
						type: MCP_CLIENT_TOOL_NODE_TYPE,
						typeVersion: 1,
						disabled: false,
					})),
				),
				getInputConnectionData: vi
					.fn()
					.mockResolvedValue(canvasTools.map((tool) => new StructuredToolkit([tool]))),
			});
			vi.mocked(getChatModel).mockResolvedValue({ name: 'model' } as Awaited<
				ReturnType<typeof getChatModel>
			>);
			vi.mocked(getTools).mockImplementation(collectTools);
			(createAgentExecutor as Mock).mockReturnValue({
				invoke: vi.fn().mockResolvedValue({ output: 'ok' }),
			});

			const result = invokeAgent(webhook, 'test input', undefined, {}, [
				new StructuredToolkit([microsoftTool]),
			]);
			if (!needsAlias) {
				await expect(result).rejects.toThrow('You have multiple tools with the same name');
				expect(createAgentExecutor).not.toHaveBeenCalled();
				return;
			}

			await expect(result).resolves.toBe('ok');
			const names = [...canvasTools, microsoftTool].map((tool) => tool.name);
			expect(new Set(names).size).toBe(3);
			expect(names.every((alias) => alias.length === 64)).toBe(true);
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
