import { DynamicTool } from '@langchain/core/tools';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import { NodeOperationError } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import type {
	ISupplyDataFunctions,
	INodeExecutionData,
	IWorkflowDataProxyData,
	ExecuteWorkflowData,
	INode,
} from 'n8n-workflow';

import { SUB_WORKFLOW_WAITING_PLACEHOLDER } from '../constants';
import { WorkflowToolService } from './utils/WorkflowToolService';
import type { MockedFunction } from 'vitest';

// Mock the sleep function
vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn().mockResolvedValue(undefined),
}));

const sleepMock = vi.mocked(sleep);

function createMockClonedContext(
	baseContext: ISupplyDataFunctions,
	executeWorkflowMock?: MockedFunction<any>,
): ISupplyDataFunctions {
	return {
		...baseContext,
		addOutputData: vi.fn(),
		getNodeParameter: baseContext.getNodeParameter,
		getWorkflowDataProxy: baseContext.getWorkflowDataProxy,
		executeWorkflow: executeWorkflowMock || baseContext.executeWorkflow,
		getNode: baseContext.getNode,
	} as ISupplyDataFunctions;
}

function createMockContext(overrides?: Partial<ISupplyDataFunctions>): ISupplyDataFunctions {
	let runIndex = 0;
	const getNextRunIndex = vi.fn(() => {
		return runIndex++;
	});
	const context = {
		runIndex: 0,
		getNodeParameter: vi.fn(),
		getWorkflowDataProxy: vi.fn(),
		getNode: vi.fn(),
		executeWorkflow: vi.fn(),
		addInputData: vi.fn(),
		addOutputData: vi.fn(),
		logAiEvent: vi.fn(),
		getCredentials: vi.fn(),
		getCredentialsProperties: vi.fn(),
		getInputData: vi.fn(),
		getMode: vi.fn(),
		getRestApiUrl: vi.fn(),
		getNextRunIndex,
		getTimezone: vi.fn(),
		getWorkflow: vi.fn(),
		getWorkflowStaticData: vi.fn(),
		getWorkflowSettings: vi.fn(() => ({})),
		logger: {
			debug: vi.fn(),
			error: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
		},
		...overrides,
	} as ISupplyDataFunctions;
	context.cloneWith = vi.fn().mockImplementation((_) => createMockClonedContext(context));
	return context;
}

describe('WorkflowTool::WorkflowToolService', () => {
	let context: ISupplyDataFunctions;
	let service: WorkflowToolService;

	beforeEach(() => {
		// Prepare essential mocks
		context = createMockContext();
		vi.spyOn(context, 'getNode').mockReturnValue({
			parameters: { workflowInputs: { schema: [] } },
		} as unknown as INode);
		service = new WorkflowToolService(context);
	});

	describe('createTool', () => {
		it('should create a basic dynamic tool when schema is not used', async () => {
			const toolParams = {
				ctx: context,
				name: 'TestTool',
				description: 'Test Description',
				itemIndex: 0,
			};

			const result = await service.createTool(toolParams);

			expect(result).toBeInstanceOf(DynamicTool);
			expect(result).toHaveProperty('name', 'TestTool');
			expect(result).toHaveProperty('description', 'Test Description');
		});

		it.each([
			{ source: 'database', workflowId: 'child', order: 'together' },
			{ source: 'database', workflowId: 'child', order: 'in reverse order' },
			{ source: 'parameter', workflowId: 'main', order: 'in reverse order' },
		])(
			'links parallel calls from $source that finish $order',
			async ({ source, workflowId, order }) => {
				const releaseFirst = createDeferredPromise();
				vi.mocked(context.getNodeParameter).mockImplementation((key, _index, fallback) => {
					if (key === 'source') return source;
					if (key === 'workflowJson') return '{}';
					if (key === 'workflowId') return { value: 'child' };
					return fallback;
				});
				vi.mocked(context.getWorkflowDataProxy).mockReturnValue({
					$execution: { id: 'parent' },
					$workflow: { id: 'main' },
				} as unknown as IWorkflowDataProxyData);
				vi.mocked(context.cloneWith).mockImplementation(({ runIndex }) => ({
					...context,
					executeWorkflow: async () => {
						if (order === 'in reverse order' && runIndex === 0) await releaseFirst.promise;
						return { executionId: `child-${runIndex}`, data: [[{ json: { runIndex } }]] };
					},
				}));
				const tool = await service.createTool({
					ctx: context,
					name: 'Lookup',
					description: 'Look up a record',
					itemIndex: 0,
				});

				const first = tool.invoke('A');
				const second = tool.invoke('B');
				if (order === 'in reverse order') await second;
				releaseFirst.resolve();
				await Promise.all([first, second]);
				const completionOrder = order === 'in reverse order' ? [1, 0] : [0, 1];

				for (const [position, runIndex] of completionOrder.entries()) {
					expect(context.addOutputData).toHaveBeenNthCalledWith(
						position + 1,
						'ai_tool',
						runIndex,
						[[{ json: { runIndex } }]],
						{ subExecution: { workflowId, executionId: `child-${runIndex}` } },
					);
				}
			},
		);

		it('should create a tool that can handle successful execution', async () => {
			const toolParams = {
				ctx: context,
				name: 'TestTool',
				description: 'Test Description',
				itemIndex: 0,
			};

			const TEST_RESPONSE = { msg: 'test response' };

			const mockExecuteWorkflowResponse: ExecuteWorkflowData = {
				data: [[{ json: TEST_RESPONSE }]],
				executionId: 'test-execution',
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockExecuteWorkflowResponse);
			vi.spyOn(context, 'addInputData').mockReturnValue({ index: 0 });
			vi.spyOn(context, 'getNodeParameter').mockReturnValue('database');
			vi.spyOn(context, 'getWorkflowDataProxy').mockReturnValue({
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData);
			vi.spyOn(context, 'cloneWith').mockReturnValue(context);

			const tool = await service.createTool(toolParams);
			const result = await tool.func('test query');

			expect(result).toBe(JSON.stringify(TEST_RESPONSE, null, 2));
			expect(context.addOutputData).toHaveBeenCalled();
			expect(context.logAiEvent).toHaveBeenCalledWith(
				'ai-tool-called',
				JSON.stringify({
					query: 'test query',
					response: JSON.stringify(TEST_RESPONSE, null, 2),
				}),
			);

			// Here we validate that the runIndex is correctly updated
			expect(context.cloneWith).toHaveBeenCalledWith({
				runIndex: 0,
				inputData: [[{ json: { query: 'test query' } }]],
			});

			await tool.func('another query');
			expect(context.cloneWith).toHaveBeenCalledWith({
				runIndex: 1,
				inputData: [[{ json: { query: 'another query' } }]],
			});
		});

		it('should sanitize credential-shaped values in the tool-called event', async () => {
			const TEST_RESPONSE = { api_key: 'sk-live-abcdef123456' };

			const mockExecuteWorkflowResponse: ExecuteWorkflowData = {
				data: [[{ json: TEST_RESPONSE }]],
				executionId: 'test-execution',
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockExecuteWorkflowResponse);
			vi.spyOn(context, 'addInputData').mockReturnValue({ index: 0 });
			vi.spyOn(context, 'getNodeParameter').mockReturnValue('database');
			vi.spyOn(context, 'getWorkflowDataProxy').mockReturnValue({
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData);
			vi.spyOn(context, 'cloneWith').mockReturnValue(context);

			const tool = await service.createTool({
				ctx: context,
				name: 'TestTool',
				description: 'Test Description',
				itemIndex: 0,
			});
			const result = await tool.func('test query');

			expect(result).toContain('sk-live-abcdef123456');
			const payload = vi.mocked(context.logAiEvent).mock.calls[0][1];
			expect(payload).toContain('[REDACTED]');
			expect(payload).not.toContain('sk-live-abcdef123456');
		});

		it('returns un-stringified data if manualLogging is false (meaning it was called from the engine)', async () => {
			const TEST_RESPONSE = { msg: 'test response' };

			const mockExecuteWorkflowResponse: ExecuteWorkflowData = {
				data: [[{ json: TEST_RESPONSE }]],
				executionId: 'test-execution',
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockExecuteWorkflowResponse);
			vi.spyOn(context, 'getNodeParameter').mockReturnValue('database');
			vi.spyOn(context, 'getWorkflowDataProxy').mockReturnValue({
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData);

			const tool = await service.createTool({
				ctx: context,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
				manualLogging: false,
			});

			// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
			const result = await tool.func('test query');

			expect(result).toEqual([{ json: TEST_RESPONSE }]);
			expect(context.logAiEvent).not.toHaveBeenCalled();
		});

		it('should handle errors during tool execution', async () => {
			const toolParams = {
				ctx: context,
				name: 'TestTool',
				description: 'Test Description',
				itemIndex: 0,
			};

			vi.spyOn(context, 'executeWorkflow').mockRejectedValueOnce(
				new Error('Workflow execution failed'),
			);
			vi.spyOn(context, 'addInputData').mockReturnValue({ index: 0 });
			vi.spyOn(context, 'getNodeParameter').mockReturnValue('database');
			vi.spyOn(context, 'getWorkflowDataProxy').mockReturnValue({
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData);
			vi.spyOn(context, 'cloneWith').mockReturnValue(context);

			const tool = await service.createTool(toolParams);
			const result = await tool.func('test query');

			expect(result).toContain('There was an error');
			expect(context.addOutputData).toHaveBeenCalled();
			expect(context.logAiEvent).toHaveBeenCalledWith(
				'ai-tool-called',
				JSON.stringify({
					query: 'test query',
					response: 'There was an error: "Workflow execution failed"',
				}),
			);
		});

		it('should throw on tool error when manualLogging is false so the engine records the failure', async () => {
			const toolParams = {
				ctx: context,
				name: 'TestTool',
				description: 'Test Description',
				itemIndex: 0,
				manualLogging: false,
			};

			vi.spyOn(context, 'executeWorkflow').mockRejectedValueOnce(
				new Error('Workflow execution failed'),
			);
			vi.spyOn(context, 'addInputData').mockReturnValue({ index: 0 });
			vi.spyOn(context, 'getNodeParameter').mockReturnValue('database');
			vi.spyOn(context, 'getWorkflowDataProxy').mockReturnValue({
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData);
			vi.spyOn(context, 'cloneWith').mockReturnValue(context);

			const tool = await service.createTool(toolParams);

			await expect(tool.func('test query')).rejects.toThrow(/Workflow execution failed/);
			expect(context.logAiEvent).not.toHaveBeenCalled();
		});
	});

	describe('handleToolResponse', () => {
		it('should handle number response', () => {
			const result = service['handleToolResponse'](42);

			expect(result).toBe('42');
		});

		it('should handle object response', () => {
			const obj = { test: 'value' };

			const result = service['handleToolResponse'](obj);

			expect(result).toBe(JSON.stringify(obj, null, 2));
		});

		it('should handle string response', () => {
			const result = service['handleToolResponse']('test response');

			expect(result).toBe('test response');
		});

		it('should throw error for invalid response type', () => {
			expect(() => service['handleToolResponse'](undefined)).toThrow(NodeOperationError);
		});
	});

	describe('executeSubWorkflow', () => {
		it('should successfully execute workflow and return response', async () => {
			const workflowInfo = { id: 'test-workflow' };
			const items: INodeExecutionData[] = [];
			const workflowProxyMock = {
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData;

			const TEST_RESPONSE = { msg: 'test response' };

			const mockResponse: ExecuteWorkflowData = {
				data: [[{ json: TEST_RESPONSE }]],
				executionId: 'test-execution',
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockResponse);

			const result = await service['executeSubWorkflow'](
				context,
				workflowInfo,
				items,
				workflowProxyMock,
			);

			expect(result.response).toBe(TEST_RESPONSE);
			expect(result.subExecutionId).toBe('test-execution');
			expect(context.executeWorkflow).toHaveBeenCalledWith(
				workflowInfo,
				items,
				undefined,
				expect.objectContaining({
					parentExecution: expect.objectContaining({
						executionId: 'exec-id',
						workflowId: 'workflow-id',
					}),
					returnLastRunOnly: true,
				}),
			);
		});

		it('should successfully execute workflow and return first item of many', async () => {
			const workflowInfo = { id: 'test-workflow' };
			const items: INodeExecutionData[] = [];
			const workflowProxyMock = {
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData;

			const TEST_RESPONSE_1 = { msg: 'test response 1' };
			const TEST_RESPONSE_2 = { msg: 'test response 2' };

			const mockResponse: ExecuteWorkflowData = {
				data: [[{ json: TEST_RESPONSE_1 }, { json: TEST_RESPONSE_2 }]],
				executionId: 'test-execution',
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockResponse);

			const result = await service['executeSubWorkflow'](
				context,
				workflowInfo,
				items,
				workflowProxyMock,
			);

			expect(result.response).toBe(TEST_RESPONSE_1);
			expect(result.subExecutionId).toBe('test-execution');
		});

		it('should successfully execute workflow and return all items', async () => {
			const serviceWithReturnAllItems = new WorkflowToolService(context, { returnAllItems: true });
			const workflowInfo = { id: 'test-workflow' };
			const items: INodeExecutionData[] = [];
			const workflowProxyMock = {
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData;

			const TEST_RESPONSE_1 = { msg: 'test response 1' };
			const TEST_RESPONSE_2 = { msg: 'test response 2' };

			const mockResponse: ExecuteWorkflowData = {
				data: [[{ json: TEST_RESPONSE_1 }, { json: TEST_RESPONSE_2 }]],
				executionId: 'test-execution',
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockResponse);

			const result = await serviceWithReturnAllItems['executeSubWorkflow'](
				context,
				workflowInfo,
				items,
				workflowProxyMock,
				undefined,
			);

			expect(result.response).toEqual([{ json: TEST_RESPONSE_1 }, { json: TEST_RESPONSE_2 }]);
			expect(result.subExecutionId).toBe('test-execution');
		});

		it('should throw error when workflow execution fails', async () => {
			vi.spyOn(context, 'executeWorkflow').mockRejectedValueOnce(new Error('Execution failed'));

			await expect(service['executeSubWorkflow'](context, {}, [], {} as never)).rejects.toThrow(
				NodeOperationError,
			);
		});

		it('should throw error when workflow returns no response', async () => {
			const workflowProxyMock = {
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData;

			const mockResponse: ExecuteWorkflowData = {
				data: [],
				executionId: 'test-execution',
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockResponse);

			await expect(
				service['executeSubWorkflow'](context, {}, [], workflowProxyMock),
			).rejects.toThrow('There was an error: "The workflow did not return a response"');
		});

		it('should return the waiting placeholder when the sub-workflow is waiting with no items', async () => {
			const workflowInfo = { id: 'test-workflow' };
			const items: INodeExecutionData[] = [];
			const workflowProxyMock = {
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData;

			const mockResponse: ExecuteWorkflowData = {
				data: [],
				executionId: 'test-execution',
				waitTill: new Date('3000-01-01'),
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockResponse);

			const result = await service['executeSubWorkflow'](
				context,
				workflowInfo,
				items,
				workflowProxyMock,
			);

			expect(result.response).toEqual(SUB_WORKFLOW_WAITING_PLACEHOLDER);
			expect(result.subExecutionId).toBe('test-execution');
		});

		it('should return the waiting placeholder as an item when waiting with returnAllItems and no items', async () => {
			const serviceWithReturnAllItems = new WorkflowToolService(context, { returnAllItems: true });
			const workflowInfo = { id: 'test-workflow' };
			const items: INodeExecutionData[] = [];
			const workflowProxyMock = {
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData;

			const mockResponse: ExecuteWorkflowData = {
				data: [],
				executionId: 'test-execution',
				waitTill: new Date('3000-01-01'),
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockResponse);

			const result = await serviceWithReturnAllItems['executeSubWorkflow'](
				context,
				workflowInfo,
				items,
				workflowProxyMock,
			);

			expect(result.response).toEqual([{ json: SUB_WORKFLOW_WAITING_PLACEHOLDER }]);
			expect(result.subExecutionId).toBe('test-execution');
		});

		it('should ignore the passthrough payload and return the waiting placeholder when waiting', async () => {
			const workflowInfo = { id: 'test-workflow' };
			const items: INodeExecutionData[] = [];
			const workflowProxyMock = {
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData;

			// Wait / Send-and-Wait nodes park with their input passed through as run data.
			const mockResponse: ExecuteWorkflowData = {
				data: [[{ json: { query: 'hello' } }]],
				executionId: 'test-execution',
				waitTill: new Date('3000-01-01'),
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockResponse);

			const result = await service['executeSubWorkflow'](
				context,
				workflowInfo,
				items,
				workflowProxyMock,
			);

			expect(result.response).toEqual(SUB_WORKFLOW_WAITING_PLACEHOLDER);
			expect(result.subExecutionId).toBe('test-execution');
		});

		it('should ignore the passthrough payload and return the placeholder item when waiting with returnAllItems', async () => {
			const serviceWithReturnAllItems = new WorkflowToolService(context, { returnAllItems: true });
			const workflowInfo = { id: 'test-workflow' };
			const items: INodeExecutionData[] = [];
			const workflowProxyMock = {
				$execution: { id: 'exec-id' },
				$workflow: { id: 'workflow-id' },
			} as unknown as IWorkflowDataProxyData;

			const mockResponse: ExecuteWorkflowData = {
				data: [[{ json: { query: 'hello' } }]],
				executionId: 'test-execution',
				waitTill: new Date('3000-01-01'),
			};

			vi.spyOn(context, 'executeWorkflow').mockResolvedValueOnce(mockResponse);

			const result = await serviceWithReturnAllItems['executeSubWorkflow'](
				context,
				workflowInfo,
				items,
				workflowProxyMock,
			);

			expect(result.response).toEqual([{ json: SUB_WORKFLOW_WAITING_PLACEHOLDER }]);
			expect(result.subExecutionId).toBe('test-execution');
		});
	});

	describe('getSubWorkflowInfo', () => {
		it('should handle database source correctly', async () => {
			const source = 'database';
			const itemIndex = 0;
			const workflowProxyMock = {
				$workflow: { id: 'proxy-id' },
			} as unknown as IWorkflowDataProxyData;

			vi.spyOn(context, 'getNodeParameter').mockReturnValueOnce({ value: 'workflow-id' });

			const result = await service['getSubWorkflowInfo'](
				context,
				source,
				itemIndex,
				workflowProxyMock,
			);

			expect(result.workflowInfo).toHaveProperty('id', 'workflow-id');
			expect(result.subWorkflowId).toBe('workflow-id');
		});

		it('should handle parameter source correctly', async () => {
			const source = 'parameter';
			const itemIndex = 0;
			const workflowProxyMock = {
				$workflow: { id: 'proxy-id' },
			} as unknown as IWorkflowDataProxyData;
			const mockWorkflow = { id: 'test-workflow' };

			vi.spyOn(context, 'getNodeParameter').mockReturnValueOnce(JSON.stringify(mockWorkflow));

			const result = await service['getSubWorkflowInfo'](
				context,
				source,
				itemIndex,
				workflowProxyMock,
			);

			expect(result.workflowInfo.code).toEqual(mockWorkflow);
			expect(result.subWorkflowId).toBe('proxy-id');
		});

		it('should throw error for invalid JSON in parameter source', async () => {
			const source = 'parameter';
			const itemIndex = 0;
			const workflowProxyMock = {
				$workflow: { id: 'proxy-id' },
			} as unknown as IWorkflowDataProxyData;

			vi.spyOn(context, 'getNodeParameter').mockReturnValueOnce('invalid json');

			await expect(
				service['getSubWorkflowInfo'](context, source, itemIndex, workflowProxyMock),
			).rejects.toThrow(NodeOperationError);
		});
	});

	describe('error data format for addOutputData', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should pass error data in INodeExecutionData format to addOutputData', async () => {
			// This test ensures that when tool execution fails, the error is wrapped
			// in the correct format for addOutputData, not passed as raw ExecutionError
			const executeWorkflowMock = vi.fn().mockRejectedValue(new Error('Workflow execution failed'));
			const addOutputDataMock = vi.fn();

			const contextWithError = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: false,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
				addOutputData: addOutputDataMock,
			});
			contextWithError.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithError, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithError.getNodeParameter,
				addOutputData: addOutputDataMock,
				...cloneOverrides,
			}));

			service = new WorkflowToolService(contextWithError);
			const tool = await service.createTool({
				ctx: contextWithError,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			await tool.func('test query');

			expect(addOutputDataMock).toHaveBeenCalled();
			const [connectionType, _runIndex, outputData] = addOutputDataMock.mock.calls[0];

			// The output data should be in INodeExecutionData[][] format, not raw Error
			// This is critical for the agent to receive proper execution data
			expect(connectionType).toBe('ai_tool');
			expect(Array.isArray(outputData)).toBe(true);
			// Structure is [[{json: {error: ...}}]] - outer array for runs, inner for items
			expect(Array.isArray(outputData[0])).toBe(true);
			expect(outputData[0][0]).toHaveProperty('json');
			expect(outputData[0][0].json).toHaveProperty('error');
		});

		it('should include error message in the wrapped output data', async () => {
			const errorMessage = 'Sub-workflow failed with validation error';
			const executeWorkflowMock = vi.fn().mockRejectedValue(new Error(errorMessage));
			const addOutputDataMock = vi.fn();

			const contextWithError = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: false,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
				addOutputData: addOutputDataMock,
			});
			contextWithError.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithError, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithError.getNodeParameter,
				addOutputData: addOutputDataMock,
				...cloneOverrides,
			}));

			service = new WorkflowToolService(contextWithError);
			const tool = await service.createTool({
				ctx: contextWithError,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			await tool.func('test query');

			expect(addOutputDataMock).toHaveBeenCalled();
			const [, , outputData] = addOutputDataMock.mock.calls[0];

			// The error message should be preserved in the output data
			// Structure is [[{json: {error: ...}}]]
			expect(Array.isArray(outputData)).toBe(true);
			expect(Array.isArray(outputData[0])).toBe(true);
			const errorJson = outputData[0][0]?.json?.error;
			expect(errorJson).toContain(errorMessage);
		});

		it('should call addOutputData with correct arguments on error', async () => {
			// Test that addOutputData is called with all expected arguments
			const executeWorkflowMock = vi.fn().mockRejectedValue(new Error('Execution failed'));
			const addOutputDataMock = vi.fn();

			const contextWithError = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: false,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
				addOutputData: addOutputDataMock,
			});
			contextWithError.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithError, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithError.getNodeParameter,
				addOutputData: addOutputDataMock,
				...cloneOverrides,
			}));

			service = new WorkflowToolService(contextWithError);
			const tool = await service.createTool({
				ctx: contextWithError,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			await tool.func('test query');

			expect(addOutputDataMock).toHaveBeenCalled();
			// Should be called with 4 arguments: connectionType, runIndex, data, metadata
			expect(addOutputDataMock.mock.calls[0]).toHaveLength(4);
			const [connectionType, runIndex, outputData, _metadata] = addOutputDataMock.mock.calls[0];
			expect(connectionType).toBe('ai_tool');
			expect(typeof runIndex).toBe('number');
			expect(Array.isArray(outputData)).toBe(true);
			// metadata may be undefined if parseErrorMetadata returns nothing, that's ok
		});
	});

	describe('retry functionality', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should not retry when retryOnFail is false', async () => {
			const executeWorkflowMock = vi.fn().mockRejectedValue(new Error('Test error'));
			const contextWithNonRetryNode = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: false,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
				addOutputData: vi.fn(),
			});
			contextWithNonRetryNode.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithNonRetryNode, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithNonRetryNode.getNodeParameter,
				...cloneOverrides,
			}));

			service = new WorkflowToolService(contextWithNonRetryNode);
			const tool = await service.createTool({
				ctx: contextWithNonRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			const result = await tool.func('test query');

			expect(executeWorkflowMock).toHaveBeenCalledTimes(1);
			expect(result).toContain('There was an error');
		});

		it('should retry up to maxTries when retryOnFail is true', async () => {
			const executeWorkflowMock = vi.fn().mockRejectedValue(new Error('Test error'));
			const contextWithRetryNode = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: true,
					maxTries: 3,
					waitBetweenTries: 0,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
				addOutputData: vi.fn(),
			});
			contextWithRetryNode.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithRetryNode, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithRetryNode.getNodeParameter,
				...cloneOverrides,
			}));

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			const result = await tool.func('test query');

			expect(executeWorkflowMock).toHaveBeenCalledTimes(3);
			expect(result).toContain('There was an error');
		});

		it('should succeed on retry after initial failure', async () => {
			const mockSuccessResponse = {
				data: [[{ json: { result: 'success' } }]],
				executionId: 'success-exec-id',
			};

			const executeWorkflowMock = vi
				.fn()
				.mockRejectedValueOnce(new Error('First attempt fails'))
				.mockResolvedValueOnce(mockSuccessResponse);

			const contextWithRetryNode = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: true,
					maxTries: 3,
					waitBetweenTries: 0,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
				addOutputData: vi.fn(),
			});
			contextWithRetryNode.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithRetryNode, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithRetryNode.getNodeParameter,
				...cloneOverrides,
			}));

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			const result = await tool.func('test query');

			expect(executeWorkflowMock).toHaveBeenCalledTimes(2);
			expect(result).toBe(JSON.stringify({ result: 'success' }, null, 2));
		});

		it.each([
			{ maxTries: 1, expected: 2 }, // Should be clamped to minimum 2
			{ maxTries: 3, expected: 3 },
			{ maxTries: 6, expected: 5 }, // Should be clamped to maximum 5
		])('should respect maxTries limits (2-5)', async ({ maxTries, expected }) => {
			const executeWorkflowMock = vi.fn().mockRejectedValue(new Error('Test error'));

			const contextWithRetryNode = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: true,
					maxTries,
					waitBetweenTries: 0,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
			});

			contextWithRetryNode.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithRetryNode, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithRetryNode.getNodeParameter,
				...cloneOverrides,
			}));

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			await tool.func('test query');

			expect(executeWorkflowMock).toHaveBeenCalledTimes(expected);
		});

		it('should respect waitBetweenTries with sleep', async () => {
			sleepMock.mockClear();
			const executeWorkflowMock = vi.fn().mockRejectedValue(new Error('Test error'));

			const contextWithRetryNode = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: true,
					maxTries: 2,
					waitBetweenTries: 1500,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
				addOutputData: vi.fn(),
			});
			contextWithRetryNode.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithRetryNode, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithRetryNode.getNodeParameter,
				...cloneOverrides,
			}));

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			await tool.func('test query');

			expect(sleepMock).toHaveBeenCalledWith(1500, undefined);
		});
	});

	describe('abort signal functionality', () => {
		let abortController: AbortController;

		beforeEach(() => {
			vi.clearAllMocks();
			abortController = new AbortController();
		});

		const createAbortSignalContext = (
			executeWorkflowMock: MockedFunction<any>,
			abortSignal?: AbortSignal,
		) => {
			const contextWithRetryNode = createMockContext({
				getNode: vi.fn().mockReturnValue({
					name: 'Test Tool',
					parameters: { workflowInputs: { schema: [] } },
					retryOnFail: true,
					maxTries: 3,
					waitBetweenTries: 100,
				}),
				getNodeParameter: vi.fn().mockImplementation((name) => {
					if (name === 'source') return 'database';
					if (name === 'workflowId') return { value: 'test-workflow-id' };
					if (name === 'fields.values') return [];
					return {};
				}),
				executeWorkflow: executeWorkflowMock,
				addOutputData: vi.fn(),
			});
			contextWithRetryNode.cloneWith = vi.fn().mockImplementation((cloneOverrides) => ({
				...createMockClonedContext(contextWithRetryNode, executeWorkflowMock),
				getWorkflowDataProxy: vi.fn().mockReturnValue({
					$execution: { id: 'exec-id' },
					$workflow: { id: 'workflow-id' },
				}),
				getNodeParameter: contextWithRetryNode.getNodeParameter,
				getExecutionCancelSignal: vi.fn(() => abortSignal),
				...cloneOverrides,
			}));
			return contextWithRetryNode;
		};

		it('should return cancellation message if signal is already aborted', async () => {
			const executeWorkflowMock = vi.fn().mockResolvedValue({
				data: [[{ json: { result: 'success' } }]],
				executionId: 'success-exec-id',
			});

			// Abort before starting
			abortController.abort();

			const contextWithRetryNode = createAbortSignalContext(
				executeWorkflowMock,
				abortController.signal,
			);

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			const result = await tool.func('test query');

			expect(result).toBe('There was an error: "Execution was cancelled"');
			expect(executeWorkflowMock).not.toHaveBeenCalled();
			expect(contextWithRetryNode.logAiEvent).toHaveBeenCalledTimes(1);
			expect(contextWithRetryNode.logAiEvent).toHaveBeenCalledWith(
				'ai-tool-called',
				JSON.stringify({
					query: 'test query',
					response: 'There was an error: "Execution was cancelled"',
				}),
			);
		});

		it('should not emit ai-tool-called when cancelled and manualLogging is false', async () => {
			const executeWorkflowMock = vi.fn().mockResolvedValue({
				data: [[{ json: { result: 'success' } }]],
				executionId: 'success-exec-id',
			});

			abortController.abort();

			const contextWithRetryNode = createAbortSignalContext(
				executeWorkflowMock,
				abortController.signal,
			);

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
				manualLogging: false,
			});

			const result = await tool.func('test query');

			expect(result).toBe('There was an error: "Execution was cancelled"');
			expect(executeWorkflowMock).not.toHaveBeenCalled();
			expect(contextWithRetryNode.logAiEvent).not.toHaveBeenCalled();
		});

		it('should handle abort signal during retry wait', async () => {
			sleepMock.mockRejectedValue(new Error('Execution was cancelled'));

			const executeWorkflowMock = vi
				.fn()
				.mockRejectedValueOnce(new Error('First attempt fails'))
				.mockResolvedValueOnce({
					data: [[{ json: { result: 'success' } }]],
					executionId: 'success-exec-id',
				});

			const contextWithRetryNode = createAbortSignalContext(
				executeWorkflowMock,
				abortController.signal,
			);

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			const result = await tool.func('test query');

			expect(result).toBe('There was an error: "Execution was cancelled"');
			expect(sleepMock).toHaveBeenCalledWith(100, abortController.signal);
			expect(executeWorkflowMock).toHaveBeenCalledTimes(1); // Only first attempt
			expect(contextWithRetryNode.logAiEvent).toHaveBeenCalledTimes(2);
			expect(contextWithRetryNode.logAiEvent).toHaveBeenNthCalledWith(
				1,
				'ai-tool-called',
				JSON.stringify({
					query: 'test query',
					response: 'There was an error: "First attempt fails"',
				}),
			);
			expect(contextWithRetryNode.logAiEvent).toHaveBeenNthCalledWith(
				2,
				'ai-tool-called',
				JSON.stringify({
					query: 'test query',
					response: 'There was an error: "Execution was cancelled"',
				}),
			);
		});

		it('should not emit ai-tool-called when retry wait is cancelled and manualLogging is false', async () => {
			sleepMock.mockRejectedValue(new Error('Execution was cancelled'));

			const executeWorkflowMock = vi
				.fn()
				.mockRejectedValueOnce(new Error('First attempt fails'))
				.mockResolvedValueOnce({
					data: [[{ json: { result: 'success' } }]],
					executionId: 'success-exec-id',
				});

			const contextWithRetryNode = createAbortSignalContext(
				executeWorkflowMock,
				abortController.signal,
			);

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
				manualLogging: false,
			});

			const result = await tool.func('test query');

			expect(result).toBe('There was an error: "Execution was cancelled"');
			expect(executeWorkflowMock).toHaveBeenCalledTimes(1);
			expect(contextWithRetryNode.logAiEvent).not.toHaveBeenCalled();
		});

		it('should handle abort signal during execution', async () => {
			const executeWorkflowMock = vi.fn().mockImplementation(() => {
				// Simulate abort during execution
				abortController.abort();
				throw new UnexpectedError('Workflow execution failed');
			});

			const contextWithRetryNode = createAbortSignalContext(
				executeWorkflowMock,
				abortController.signal,
			);

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			const result = await tool.func('test query');

			expect(result).toBe('There was an error: "Execution was cancelled"');
			expect(executeWorkflowMock).toHaveBeenCalledTimes(1);
			expect(contextWithRetryNode.logAiEvent).toHaveBeenCalledTimes(1);
			expect(contextWithRetryNode.logAiEvent).toHaveBeenCalledWith(
				'ai-tool-called',
				JSON.stringify({
					query: 'test query',
					response: 'There was an error: "Execution was cancelled"',
				}),
			);
		});

		it('should not emit ai-tool-called when execution is cancelled and manualLogging is false', async () => {
			const executeWorkflowMock = vi.fn().mockImplementation(() => {
				abortController.abort();
				throw new UnexpectedError('Workflow execution failed');
			});

			const contextWithRetryNode = createAbortSignalContext(
				executeWorkflowMock,
				abortController.signal,
			);

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
				manualLogging: false,
			});

			const result = await tool.func('test query');

			expect(result).toBe('There was an error: "Execution was cancelled"');
			expect(executeWorkflowMock).toHaveBeenCalledTimes(1);
			expect(contextWithRetryNode.logAiEvent).not.toHaveBeenCalled();
		});

		it('should complete successfully if not aborted', async () => {
			sleepMock.mockClear().mockResolvedValue(undefined);

			const executeWorkflowMock = vi
				.fn()
				.mockRejectedValueOnce(new Error('First attempt fails'))
				.mockResolvedValueOnce({
					data: [[{ json: { result: 'success' } }]],
					executionId: 'success-exec-id',
				});

			const contextWithRetryNode = createAbortSignalContext(
				executeWorkflowMock,
				abortController.signal,
			);

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			const result = await tool.func('test query');

			expect(result).toBe(JSON.stringify({ result: 'success' }, null, 2));
			expect(executeWorkflowMock).toHaveBeenCalledTimes(2);
			expect(sleepMock).toHaveBeenCalledWith(100, abortController.signal);
		});

		it('should work when getExecutionCancelSignal is not available', async () => {
			sleepMock.mockClear().mockResolvedValue(undefined);

			const executeWorkflowMock = vi
				.fn()
				.mockRejectedValueOnce(new Error('First attempt fails'))
				.mockResolvedValueOnce({
					data: [[{ json: { result: 'success' } }]],
					executionId: 'success-exec-id',
				});

			// Create context without getExecutionCancelSignal
			const contextWithRetryNode = createAbortSignalContext(executeWorkflowMock, undefined);

			service = new WorkflowToolService(contextWithRetryNode);
			const tool = await service.createTool({
				ctx: contextWithRetryNode,
				name: 'Test Tool',
				description: 'Test Description',
				itemIndex: 0,
			});

			const result = await tool.func('test query');

			expect(result).toBe(JSON.stringify({ result: 'success' }, null, 2));
			expect(sleepMock).toHaveBeenCalledWith(100, undefined);
		});
	});
});
