import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { sleep } from '@n8n/utils/sleep';
import type { IExecuteFunctions, INode, EngineRequest, EngineResponse } from 'n8n-workflow';
import { mock, type MockProxy } from 'vitest-mock-extended';

import type { RequestResponseMetadata, ToolCallData } from '@utils/agent-execution';

import { toolsAgentExecute } from '../../agents/ToolsAgent/V3/execute';
import * as helpers from '../../agents/ToolsAgent/V3/helpers';
import type { MockedFunction } from 'vitest';

// Mock the helper modules
vi.mock('../../agents/ToolsAgent/V3/helpers', async (importOriginal) => {
	const { mergeRequestMetadata } = await importOriginal<typeof helpers>();
	return {
		buildExecutionContext: vi.fn(),
		executeBatch: vi.fn(),
		checkMaxIterations: vi.fn(),
		buildResponseMetadata: vi.fn(),
		resolveSubAgentRequest: vi.fn(),
		mergeRequestMetadata,
	};
});

// Mock langchain modules
vi.mock('@langchain/classic/agents', () => ({
	createToolCallingAgent: vi.fn(),
}));

vi.mock('@langchain/core/runnables', () => ({
	RunnableSequence: {
		from: vi.fn(),
	},
}));

vi.mock('n8n-workflow', async () => ({
	...(await vi.importActual('n8n-workflow')),
}));

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn(),
}));

const emptyMemoryHits = { loads: 0, saves: 0 };

type ToolAction = EngineRequest<RequestResponseMetadata>['actions'][number];

const mockContext = mock<IExecuteFunctions>();
const mockNode = mock<INode>();

function withCommonFields(ctx: MockProxy<IExecuteFunctions>, node: INode): void {
	ctx.getNode.mockReturnValue(node);
	ctx.logger = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};
	ctx.customData = {
		set: vi.fn(),
		setAll: vi.fn(),
		get: vi.fn(),
		getAll: vi.fn(),
	};
}

/**
 * Sub-agent execution context, shaped like a real `SupplyDataContext`: it inherits
 * `getExecuteData` from `BaseExecuteContext` and adds `cloneWith`, which is what
 * `isExecuteFunctions` discriminates on.
 */
function mockSubAgentContext(): MockProxy<IExecuteFunctions> {
	const ctx = mock<IExecuteFunctions>();
	withCommonFields(ctx, mockNode);
	Object.assign(ctx, { getExecuteData: vi.fn(), cloneWith: vi.fn() });
	return ctx;
}

beforeEach(() => {
	vi.clearAllMocks();
	withCommonFields(mockContext, mockNode);
});

describe('toolsAgentExecute V3 - Execute Function Logic', () => {
	it('should build execution context and process single batch', async () => {
		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockBatchResult = {
			returnData: [{ json: { output: 'success 1' }, pairedItem: { item: 0 } }],
			request: undefined,
			memoryHits: emptyMemoryHits,
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch').mockResolvedValue(mockBatchResult);

		const result = await toolsAgentExecute.call(mockContext);

		expect(helpers.buildExecutionContext).toHaveBeenCalledWith(mockContext);
		expect(helpers.executeBatch).toHaveBeenCalledTimes(1);
		expect(helpers.executeBatch).toHaveBeenCalledWith(
			mockContext,
			mockExecutionContext.items.slice(0, 1),
			0,
			mockExecutionContext.model,
			mockExecutionContext.fallbackModel,
			mockExecutionContext.memory,
			undefined,
		);
		expect(result).toEqual([[{ json: { output: 'success 1' }, pairedItem: { item: 0 } }]]);
	});

	it('should pass response to executeBatch when provided', async () => {
		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockBatchResult = {
			returnData: [{ json: { output: 'success 1' }, pairedItem: { item: 0 } }],
			request: undefined,
			memoryHits: emptyMemoryHits,
		};

		const mockResponse: EngineResponse<RequestResponseMetadata> = {
			actionResponses: [],
			metadata: { previousRequests: [] },
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch').mockResolvedValue(mockBatchResult);

		const result = await toolsAgentExecute.call(mockContext, mockResponse);

		expect(helpers.executeBatch).toHaveBeenCalledWith(
			mockContext,
			mockExecutionContext.items.slice(0, 1),
			0,
			mockExecutionContext.model,
			mockExecutionContext.fallbackModel,
			mockExecutionContext.memory,
			mockResponse,
		);
		expect(result).toEqual([[{ json: { output: 'success 1' }, pairedItem: { item: 0 } }]]);
	});

	it('should process multiple batches sequentially', async () => {
		const mockExecutionContext = {
			items: [
				{ json: { text: 'test input 1' } },
				{ json: { text: 'test input 2' } },
				{ json: { text: 'test input 3' } },
			],
			batchSize: 2,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockBatchResult1 = {
			returnData: [
				{ json: { output: 'success 1' }, pairedItem: { item: 0 } },
				{ json: { output: 'success 2' }, pairedItem: { item: 1 } },
			],
			request: undefined,
			memoryHits: emptyMemoryHits,
		};

		const mockBatchResult2 = {
			returnData: [{ json: { output: 'success 3' }, pairedItem: { item: 2 } }],
			request: undefined,
			memoryHits: emptyMemoryHits,
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch')
			.mockResolvedValueOnce(mockBatchResult1)
			.mockResolvedValueOnce(mockBatchResult2);

		const result = await toolsAgentExecute.call(mockContext);

		expect(helpers.executeBatch).toHaveBeenCalledTimes(2);
		expect(helpers.executeBatch).toHaveBeenNthCalledWith(
			1,
			mockContext,
			mockExecutionContext.items.slice(0, 2),
			0,
			mockExecutionContext.model,
			mockExecutionContext.fallbackModel,
			mockExecutionContext.memory,
			undefined,
		);
		expect(helpers.executeBatch).toHaveBeenNthCalledWith(
			2,
			mockContext,
			mockExecutionContext.items.slice(2, 3),
			2,
			mockExecutionContext.model,
			mockExecutionContext.fallbackModel,
			mockExecutionContext.memory,
			undefined,
		);
		expect(result).toEqual([
			[
				{ json: { output: 'success 1' }, pairedItem: { item: 0 } },
				{ json: { output: 'success 2' }, pairedItem: { item: 1 } },
				{ json: { output: 'success 3' }, pairedItem: { item: 2 } },
			],
		]);
	});

	it('should delegate to resolveSubAgentRequest when running as a sub-agent', async () => {
		// Regression (AI-2788): a nested AgentToolV3 runs on a real `SupplyDataContext`,
		// which inherits `getExecuteData`. The sub-agent must still resolve its own
		// EngineRequest instead of handing it to the engine.
		const subAgentContext = mockSubAgentContext();

		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockRequest: EngineRequest<RequestResponseMetadata> = {
			actions: [
				{
					actionType: 'ExecutionNodeAction' as const,
					nodeName: 'Test Tool',
					input: { input: 'test data' },
					type: 'ai_tool',
					id: 'call_inline',
					metadata: { itemIndex: 0 },
				},
			],
			metadata: { previousRequests: [] },
		};

		const resolvedOutput = [[{ json: { output: 'resolved inline' } }]];

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch').mockResolvedValue({
			returnData: [],
			request: mockRequest,
			memoryHits: emptyMemoryHits,
		});
		vi.spyOn(helpers, 'resolveSubAgentRequest').mockResolvedValue(resolvedOutput);

		const result = await toolsAgentExecute.call(subAgentContext);

		expect(helpers.resolveSubAgentRequest).toHaveBeenCalledTimes(1);
		expect(helpers.resolveSubAgentRequest).toHaveBeenCalledWith(
			subAgentContext,
			mockRequest,
			expect.objectContaining({ runAgentBatch: expect.any(Function) }),
		);
		expect(result).toBe(resolvedOutput);
		// Tracing metadata belongs to the top-level node, not to a sub-agent run.
		expect(subAgentContext.setMetadata).not.toHaveBeenCalled();
	});

	it('should return request when batch returns tool call request', async () => {
		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockRequest: EngineRequest<RequestResponseMetadata> = {
			actions: [
				{
					actionType: 'ExecutionNodeAction' as const,
					nodeName: 'Test Tool',
					input: { input: 'test data' },
					type: 'ai_tool',
					id: 'call_123',
					metadata: { itemIndex: 0 },
				},
			],
			metadata: { previousRequests: [] },
		};

		const mockBatchResult = {
			returnData: [],
			request: mockRequest,
			memoryHits: emptyMemoryHits,
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch').mockResolvedValue(mockBatchResult);

		const result = await toolsAgentExecute.call(mockContext);

		expect(result).toEqual(mockRequest);
	});

	it('should merge requests and previousRequests metadata from multiple batches', async () => {
		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }, { json: { text: 'test input 2' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const item0Step: ToolCallData = {
			action: {
				tool: 'Test Tool 1',
				toolInput: { input: 'test data 1' },
				log: 'log 1',
				toolCallId: 'call_123',
				type: 'tool_call',
			},
			observation: 'result 1',
			itemIndex: 0,
		};

		const item1Step: ToolCallData = {
			action: {
				tool: 'Test Tool 2',
				toolInput: { input: 'test data 2' },
				log: 'log 2',
				toolCallId: 'call_456',
				type: 'tool_call',
			},
			observation: 'result 2',
			itemIndex: 1,
		};

		const mockRequest1: EngineRequest<RequestResponseMetadata> = {
			actions: [
				{
					actionType: 'ExecutionNodeAction' as const,
					nodeName: 'Test Tool 1',
					input: { input: 'test data 1' },
					type: 'ai_tool',
					id: 'call_123',
					metadata: { itemIndex: 0 },
				},
			],
			metadata: { previousRequests: [item0Step] },
		};

		const mockRequest2: EngineRequest<RequestResponseMetadata> = {
			actions: [
				{
					actionType: 'ExecutionNodeAction' as const,
					nodeName: 'Test Tool 2',
					input: { input: 'test data 2' },
					type: 'ai_tool',
					id: 'call_456',
					metadata: { itemIndex: 1 },
				},
			],
			metadata: { previousRequests: [item1Step] },
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch')
			.mockResolvedValueOnce({
				returnData: [],
				request: mockRequest1,
				memoryHits: emptyMemoryHits,
			})
			.mockResolvedValueOnce({
				returnData: [],
				request: mockRequest2,
				memoryHits: emptyMemoryHits,
			});

		const result = (await toolsAgentExecute.call(
			mockContext,
		)) as EngineRequest<RequestResponseMetadata>;

		expect(result.actions).toHaveLength(2);
		expect(result.actions[0].nodeName).toBe('Test Tool 1');
		expect(result.actions[1].nodeName).toBe('Test Tool 2');
		expect(result.metadata?.previousRequests).toEqual([item0Step, item1Step]);
	});

	it('should preserve previousRequests across 3+ rounds with 2+ items and default batchSize: 1', async () => {
		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }, { json: { text: 'test input 2' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);

		const step0_r1: ToolCallData = {
			action: {
				tool: 'Tool_A',
				toolInput: { q: 'item 0 round 1' },
				log: 'log',
				toolCallId: 'call_0_1',
				type: 'tool_call',
			},
			observation: 'res 0 1',
			itemIndex: 0,
		};
		const step1_r1: ToolCallData = {
			action: {
				tool: 'Tool_B',
				toolInput: { q: 'item 1 round 1' },
				log: 'log',
				toolCallId: 'call_1_1',
				type: 'tool_call',
			},
			observation: 'res 1 1',
			itemIndex: 1,
		};
		const step0_r2: ToolCallData = {
			action: {
				tool: 'Tool_A',
				toolInput: { q: 'item 0 round 2' },
				log: 'log',
				toolCallId: 'call_0_2',
				type: 'tool_call',
			},
			observation: 'res 0 2',
			itemIndex: 0,
		};
		const step1_r2: ToolCallData = {
			action: {
				tool: 'Tool_B',
				toolInput: { q: 'item 1 round 2' },
				log: 'log',
				toolCallId: 'call_1_2',
				type: 'tool_call',
			},
			observation: 'res 1 2',
			itemIndex: 1,
		};

		// Round 1: executeBatch called for item 0 and item 1
		vi.spyOn(helpers, 'executeBatch')
			.mockResolvedValueOnce({
				returnData: [],
				request: {
					actions: [
						{
							actionType: 'ExecutionNodeAction' as const,
							nodeName: 'Tool_A',
							input: {},
							type: 'ai_tool',
							id: 'call_0_1',
							metadata: { itemIndex: 0 },
						},
					],
					metadata: { previousRequests: [], itemIndex: 0 },
				},
				memoryHits: emptyMemoryHits,
			})
			.mockResolvedValueOnce({
				returnData: [],
				request: {
					actions: [
						{
							actionType: 'ExecutionNodeAction' as const,
							nodeName: 'Tool_B',
							input: {},
							type: 'ai_tool',
							id: 'call_1_1',
							metadata: { itemIndex: 1 },
						},
					],
					metadata: { previousRequests: [], itemIndex: 1 },
				},
				memoryHits: emptyMemoryHits,
			});

		const round1Result = (await toolsAgentExecute.call(
			mockContext,
		)) as EngineRequest<RequestResponseMetadata>;
		expect(round1Result.actions).toHaveLength(2);

		// Round 2: simulate engine resuming with round 1 tool execution responses
		const round2Response: EngineResponse<RequestResponseMetadata> = {
			actionResponses: [
				{
					action: round1Result.actions[0],
					data: { data: { ai_tool: [[{ json: { res: '0 1' } }]] } },
				},
				{
					action: round1Result.actions[1],
					data: { data: { ai_tool: [[{ json: { res: '1 1' } }]] } },
				},
			] as any,
			metadata: round1Result.metadata,
		};

		vi.spyOn(helpers, 'executeBatch')
			.mockResolvedValueOnce({
				returnData: [],
				request: {
					actions: [
						{
							actionType: 'ExecutionNodeAction' as const,
							nodeName: 'Tool_A',
							input: {},
							type: 'ai_tool',
							id: 'call_0_2',
							metadata: { itemIndex: 0 },
						},
					],
					metadata: { previousRequests: [step0_r1], itemIndex: 0 },
				},
				memoryHits: emptyMemoryHits,
			})
			.mockResolvedValueOnce({
				returnData: [],
				request: {
					actions: [
						{
							actionType: 'ExecutionNodeAction' as const,
							nodeName: 'Tool_B',
							input: {},
							type: 'ai_tool',
							id: 'call_1_2',
							metadata: { itemIndex: 1 },
						},
					],
					metadata: { previousRequests: [step1_r1], itemIndex: 1 },
				},
				memoryHits: emptyMemoryHits,
			});

		const round2Result = (await toolsAgentExecute.call(
			mockContext,
			round2Response,
		)) as EngineRequest<RequestResponseMetadata>;
		expect(round2Result.actions).toHaveLength(2);
		expect(round2Result.metadata?.previousRequests).toEqual([step0_r1, step1_r1]);

		// Round 3: simulate engine resuming with round 2 tool execution responses
		const round3Response: EngineResponse<RequestResponseMetadata> = {
			actionResponses: [
				{
					action: round2Result.actions[0],
					data: { data: { ai_tool: [[{ json: { res: '0 2' } }]] } },
				},
				{
					action: round2Result.actions[1],
					data: { data: { ai_tool: [[{ json: { res: '1 2' } }]] } },
				},
			] as any,
			metadata: round2Result.metadata,
		};

		vi.spyOn(helpers, 'executeBatch')
			.mockResolvedValueOnce({
				returnData: [],
				request: {
					actions: [
						{
							actionType: 'ExecutionNodeAction' as const,
							nodeName: 'Tool_A',
							input: {},
							type: 'ai_tool',
							id: 'call_0_3',
							metadata: { itemIndex: 0 },
						},
					],
					metadata: { previousRequests: [step0_r1, step0_r2], itemIndex: 0 },
				},
				memoryHits: emptyMemoryHits,
			})
			.mockResolvedValueOnce({
				returnData: [],
				request: {
					actions: [
						{
							actionType: 'ExecutionNodeAction' as const,
							nodeName: 'Tool_B',
							input: {},
							type: 'ai_tool',
							id: 'call_1_3',
							metadata: { itemIndex: 1 },
						},
					],
					metadata: { previousRequests: [step1_r1, step1_r2], itemIndex: 1 },
				},
				memoryHits: emptyMemoryHits,
			});

		const round3Result = (await toolsAgentExecute.call(
			mockContext,
			round3Response,
		)) as EngineRequest<RequestResponseMetadata>;
		expect(round3Result.actions).toHaveLength(2);
		expect(round3Result.metadata?.previousRequests).toEqual([
			step0_r1,
			step0_r2,
			step1_r1,
			step1_r2,
		]);
	});

	it('should apply delay between batches when configured', async () => {
		const sleepMock = sleep as MockedFunction<typeof sleep>;
		sleepMock.mockResolvedValue(undefined);

		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }, { json: { text: 'test input 2' } }],
			batchSize: 1,
			delayBetweenBatches: 1000,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockBatchResult = {
			returnData: [{ json: { output: 'success' }, pairedItem: { item: 0 } }],
			request: undefined,
			memoryHits: emptyMemoryHits,
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch').mockResolvedValue(mockBatchResult);

		await toolsAgentExecute.call(mockContext);

		expect(sleepMock).toHaveBeenCalledWith(1000);
		expect(sleepMock).toHaveBeenCalledTimes(1); // Only between batches, not after the last one
	});

	it('should not apply delay after last batch', async () => {
		const sleepMock = sleep as MockedFunction<typeof sleep>;
		sleepMock.mockResolvedValue(undefined);

		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }],
			batchSize: 1,
			delayBetweenBatches: 1000,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockBatchResult = {
			returnData: [{ json: { output: 'success' }, pairedItem: { item: 0 } }],
			request: undefined,
			memoryHits: emptyMemoryHits,
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch').mockResolvedValue(mockBatchResult);

		await toolsAgentExecute.call(mockContext);

		expect(sleepMock).not.toHaveBeenCalled();
	});

	it('should pass response parameter to executeBatch', async () => {
		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockBatchResult = {
			returnData: [{ json: { output: 'success' }, pairedItem: { item: 0 } }],
			request: undefined,
			memoryHits: emptyMemoryHits,
		};

		const mockResponse: EngineResponse<RequestResponseMetadata> = {
			actionResponses: [
				{
					action: {
						id: 'call_123',
						nodeName: 'Test Tool',
						input: { input: 'test data', id: 'call_123' },
						metadata: { itemIndex: 0 },
						actionType: 'ExecutionNodeAction',
						type: 'ai_tool',
					},
					data: {
						data: { ai_tool: [[{ json: { result: 'tool result' } }]] },
						executionTime: 0,
						startTime: 0,
						executionIndex: 0,
						source: [],
					},
				},
			],
			metadata: { itemIndex: 0, previousRequests: [] },
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch').mockResolvedValue(mockBatchResult);

		await toolsAgentExecute.call(mockContext, mockResponse);

		expect(helpers.executeBatch).toHaveBeenCalledWith(
			mockContext,
			mockExecutionContext.items.slice(0, 1),
			0,
			mockExecutionContext.model,
			mockExecutionContext.fallbackModel,
			mockExecutionContext.memory,
			mockResponse,
		);
	});

	it('should report ai.agent.tool_calls.completed from inbound EngineResponse regardless of returnIntermediateSteps', async () => {
		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		const mockBatchResult = {
			// Note: no `intermediateSteps` on the returnData — simulates returnIntermediateSteps: false
			returnData: [{ json: { output: 'final answer' }, pairedItem: { item: 0 } }],
			request: undefined,
			memoryHits: emptyMemoryHits,
		};

		// Inbound response carries 3 completed tool runs from prior iterations.
		const mockResponse: EngineResponse<RequestResponseMetadata> = {
			actionResponses: [
				{
					action: {
						id: 'call_1',
						nodeName: 'Tool A',
						input: { id: 'call_1' },
						metadata: { itemIndex: 0 },
						actionType: 'ExecutionNodeAction',
						type: 'ai_tool',
					},
					data: {
						data: { ai_tool: [[{ json: { result: 'a' } }]] },
						executionTime: 0,
						startTime: 0,
						executionIndex: 0,
						source: [],
					},
				},
				{
					action: {
						id: 'call_2',
						nodeName: 'Tool B',
						input: { id: 'call_2' },
						metadata: { itemIndex: 0 },
						actionType: 'ExecutionNodeAction',
						type: 'ai_tool',
					},
					data: {
						data: { ai_tool: [[{ json: { result: 'b' } }]] },
						executionTime: 0,
						startTime: 0,
						executionIndex: 1,
						source: [],
					},
				},
				{
					action: {
						id: 'call_3',
						nodeName: 'Tool C',
						input: { id: 'call_3' },
						metadata: { itemIndex: 0 },
						actionType: 'ExecutionNodeAction',
						type: 'ai_tool',
					},
					data: {
						data: { ai_tool: [[{ json: { result: 'c' } }]] },
						executionTime: 0,
						startTime: 0,
						executionIndex: 2,
						source: [],
					},
				},
			],
			metadata: { previousRequests: [] },
		};

		mockContext.getNodeParameter.mockImplementation((param, _i, defaultValue) => {
			if (param === 'options.enableStreaming') return true;
			if (param === 'options.autoSaveHighlightedData') return false;
			return defaultValue;
		});
		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch').mockResolvedValue(mockBatchResult);

		await toolsAgentExecute.call(mockContext, mockResponse);

		expect(mockContext.setMetadata).toHaveBeenCalledWith({
			tracing: expect.objectContaining({
				'ai.agent.version': 'v3',
				'ai.agent.tool_calls.completed': 3,
				'ai.agent.execution.succeeded': true,
			}),
		});
	});

	describe('ai.agent counts across rounds', () => {
		const singleItemContext = {
			items: [{ json: { text: 'test input' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: mock<BaseChatModel>(),
			fallbackModel: null,
			memory: undefined,
		};

		const toolAction = (id: string): ToolAction => ({
			actionType: 'ExecutionNodeAction',
			nodeName: 'Test Tool',
			input: { id },
			type: 'ai_tool',
			id,
			metadata: { itemIndex: 0 },
		});

		const actionResponse = (
			action: ToolAction,
		): EngineResponse<RequestResponseMetadata>['actionResponses'][number] => ({
			action,
			data: {
				data: { ai_tool: [[{ json: { result: 'ok' } }]] },
				executionTime: 0,
				startTime: 0,
				executionIndex: 0,
				source: [],
			},
		});

		const toolRequestBatch = (iterationCount: number, memoryHits = emptyMemoryHits) => ({
			returnData: [],
			request: {
				actions: [toolAction(`call_${iterationCount}`)],
				metadata: { previousRequests: [], iterationCount },
			},
			memoryHits,
		});

		const finalBatch = (memoryHits = emptyMemoryHits) => ({
			returnData: [{ json: { output: 'final answer' }, pairedItem: { item: 0 } }],
			request: undefined,
			memoryHits,
		});

		const lastTracing = () => mockContext.setMetadata.mock.lastCall?.[0].tracing;

		beforeEach(() => {
			mockContext.getNodeParameter.mockImplementation((param, _i, defaultValue) => {
				if (param === 'options.enableStreaming') return true;
				if (param === 'options.autoSaveHighlightedData') return false;
				return defaultValue;
			});
			vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(singleItemContext);
		});

		it('should add up ai.agent counts across a tool round', async () => {
			vi.spyOn(helpers, 'executeBatch')
				.mockResolvedValueOnce(toolRequestBatch(1, { loads: 1, saves: 0 }))
				.mockResolvedValueOnce(finalBatch({ loads: 1, saves: 1 }));

			const request = (await toolsAgentExecute.call(
				mockContext,
			)) as EngineRequest<RequestResponseMetadata>;

			expect(request.metadata.tracingTotals).toEqual({
				toolCallsRequested: 1,
				toolCallsCompleted: 0,
				iterations: 1,
				memoryLoads: 1,
				memorySaves: 0,
			});

			await toolsAgentExecute.call(mockContext, {
				actionResponses: [actionResponse(request.actions[0])],
				metadata: request.metadata,
			});

			expect(mockContext.setMetadata).toHaveBeenLastCalledWith({
				tracing: expect.objectContaining({
					'ai.agent.tool_calls.requested': 1,
					'ai.agent.tool_calls.completed': 1,
					'ai.agent.iteration.count': 1,
					'ai.agent.memory.loads': 2,
					'ai.agent.memory.saves': 1,
				}),
			});
		});

		it('should add up ai.agent counts across two tool rounds', async () => {
			vi.spyOn(helpers, 'executeBatch')
				.mockResolvedValueOnce(toolRequestBatch(1))
				.mockResolvedValueOnce(toolRequestBatch(2))
				.mockResolvedValueOnce(finalBatch());

			const first = (await toolsAgentExecute.call(
				mockContext,
			)) as EngineRequest<RequestResponseMetadata>;
			const second = (await toolsAgentExecute.call(mockContext, {
				actionResponses: [actionResponse(first.actions[0])],
				metadata: { ...first.metadata, iterationCount: 1 },
			})) as EngineRequest<RequestResponseMetadata>;
			await toolsAgentExecute.call(mockContext, {
				actionResponses: [actionResponse(second.actions[0])],
				metadata: { ...second.metadata, iterationCount: 2 },
			});

			expect(lastTracing()).toEqual(
				expect.objectContaining({
					'ai.agent.tool_calls.requested': 2,
					'ai.agent.tool_calls.completed': 2,
					'ai.agent.iteration.count': 2,
				}),
			);
		});

		it('should write carried ai.agent counts when the final round throws', async () => {
			vi.spyOn(helpers, 'executeBatch').mockRejectedValue(new Error('Max iterations reached'));

			await expect(
				toolsAgentExecute.call(mockContext, {
					actionResponses: [actionResponse(toolAction('call_1'))],
					metadata: {
						iterationCount: 1,
						tracingTotals: {
							toolCallsRequested: 1,
							toolCallsCompleted: 0,
							iterations: 1,
							memoryLoads: 0,
							memorySaves: 0,
						},
					},
				}),
			).rejects.toThrow();

			expect(mockContext.setMetadata).toHaveBeenLastCalledWith({
				tracing: expect.objectContaining({
					'ai.agent.tool_calls.requested': 1,
					'ai.agent.tool_calls.completed': 1,
					'ai.agent.iteration.count': 1,
					'ai.agent.execution.succeeded': false,
				}),
			});
		});

		it('should count a repeated action response once', async () => {
			vi.spyOn(helpers, 'executeBatch').mockResolvedValue(finalBatch());
			const action = toolAction('call_1');

			await toolsAgentExecute.call(mockContext, {
				actionResponses: [actionResponse(action), actionResponse(action)],
				metadata: { previousRequests: [] },
			});

			expect(lastTracing()).toEqual(
				expect.objectContaining({ 'ai.agent.tool_calls.completed': 1 }),
			);
		});

		it('should count two tool runs that share a tool call id', async () => {
			vi.spyOn(helpers, 'executeBatch').mockResolvedValue(finalBatch());

			await toolsAgentExecute.call(mockContext, {
				actionResponses: [
					actionResponse(toolAction('unknown')),
					actionResponse(toolAction('unknown')),
				],
				metadata: { previousRequests: [] },
			});

			expect(lastTracing()).toEqual(
				expect.objectContaining({ 'ai.agent.tool_calls.completed': 2 }),
			);
		});

		it('should keep the carried iteration count when the response has none', async () => {
			vi.spyOn(helpers, 'executeBatch').mockResolvedValue(finalBatch());

			await toolsAgentExecute.call(mockContext, {
				actionResponses: [],
				metadata: {
					previousRequests: [],
					tracingTotals: {
						toolCallsRequested: 2,
						toolCallsCompleted: 1,
						iterations: 2,
						memoryLoads: 0,
						memorySaves: 0,
					},
				},
			});

			expect(lastTracing()).toEqual(expect.objectContaining({ 'ai.agent.iteration.count': 2 }));
		});

		describe('with a Human-in-the-Loop approval', () => {
			const hitlAction = (): ToolAction => ({
				...toolAction('call_1'),
				nodeName: 'Approval Node',
				metadata: {
					itemIndex: 0,
					hitl: { gatedToolNodeName: 'Test Tool', toolName: 'test_tool', originalInput: {} },
				},
			});

			const gatedToolAction = (): ToolAction => ({
				...toolAction('call_1'),
				metadata: { itemIndex: 0, parentNodeName: 'Approval Node' },
			});

			const gatedToolBatch = () => ({
				returnData: [],
				request: { actions: [gatedToolAction()], metadata: { previousRequests: [] } },
				memoryHits: emptyMemoryHits,
			});

			it('should count one tool call that runs after an approval once', async () => {
				const hitl = hitlAction();
				vi.spyOn(helpers, 'executeBatch')
					.mockResolvedValueOnce({
						...toolRequestBatch(1),
						request: { actions: [hitl], metadata: { previousRequests: [], iterationCount: 1 } },
					})
					.mockResolvedValueOnce(gatedToolBatch())
					.mockResolvedValueOnce(finalBatch());

				const first = (await toolsAgentExecute.call(
					mockContext,
				)) as EngineRequest<RequestResponseMetadata>;
				const second = (await toolsAgentExecute.call(mockContext, {
					actionResponses: [actionResponse(hitl)],
					metadata: first.metadata,
				})) as EngineRequest<RequestResponseMetadata>;
				await toolsAgentExecute.call(mockContext, {
					actionResponses: [actionResponse(second.actions[0])],
					metadata: second.metadata,
				});

				expect(lastTracing()).toEqual(
					expect.objectContaining({
						'ai.agent.tool_calls.requested': 1,
						'ai.agent.tool_calls.completed': 1,
						'ai.agent.iteration.count': 1,
					}),
				);
			});

			it('should not count a denied tool call as completed', async () => {
				const hitl = hitlAction();
				vi.spyOn(helpers, 'executeBatch')
					.mockResolvedValueOnce({
						...toolRequestBatch(1),
						request: { actions: [hitl], metadata: { previousRequests: [], iterationCount: 1 } },
					})
					.mockResolvedValueOnce(finalBatch());

				const first = (await toolsAgentExecute.call(
					mockContext,
				)) as EngineRequest<RequestResponseMetadata>;
				await toolsAgentExecute.call(mockContext, {
					actionResponses: [actionResponse(hitl)],
					metadata: first.metadata,
				});

				expect(lastTracing()).toEqual(
					expect.objectContaining({
						'ai.agent.tool_calls.requested': 1,
						'ai.agent.tool_calls.completed': 0,
					}),
				);
			});
		});
	});

	it('should collect return data from multiple batches', async () => {
		const mockExecutionContext = {
			items: [{ json: { text: 'test input 1' } }, { json: { text: 'test input 2' } }],
			batchSize: 1,
			delayBetweenBatches: 0,
			needsFallback: false,
			model: {} as any,
			fallbackModel: null,
			memory: undefined,
		};

		vi.spyOn(helpers, 'buildExecutionContext').mockResolvedValue(mockExecutionContext);
		vi.spyOn(helpers, 'executeBatch')
			.mockResolvedValueOnce({
				returnData: [{ json: { output: 'success 1' }, pairedItem: { item: 0 } }],
				request: undefined,
				memoryHits: emptyMemoryHits,
			})
			.mockResolvedValueOnce({
				returnData: [{ json: { output: 'success 2' }, pairedItem: { item: 1 } }],
				request: undefined,
				memoryHits: emptyMemoryHits,
			});

		const result = await toolsAgentExecute.call(mockContext);

		expect(result).toEqual([
			[
				{ json: { output: 'success 1' }, pairedItem: { item: 0 } },
				{ json: { output: 'success 2' }, pairedItem: { item: 1 } },
			],
		]);
	});
});
