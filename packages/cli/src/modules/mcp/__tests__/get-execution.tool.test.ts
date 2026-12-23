import { mockInstance } from '@n8n/backend-test-utils';
import { User } from '@n8n/db';
import {
	createEmptyRunExecutionData,
	createRunExecutionData,
	type ExecutionError,
	type IDataObject,
	type INode,
	type IRunExecutionData,
	type ITaskData,
} from 'n8n-workflow';
import type { Mock } from 'vitest';

import { USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import { createGetExecutionTool } from '../tools/get-execution.tool';

import { ExecutionService } from '@/executions/execution.service';
import { ExecutionRedactionServiceProxy, TelemetryProxy } from '@n8n/backend-services';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

describe('get-execution MCP tool', () => {
	const user = Object.assign(new User(), { id: 'user-1' });
	let executionService: ExecutionService;
	let workflowFinderService: WorkflowFinderService;
	let telemetry: TelemetryProxy;
	let executionRedactionServiceProxy: ExecutionRedactionServiceProxy;
	const maxDataSizeBytes = 100 * 1024 * 1024;

	const mockWorkflow = {
		id: 'workflow-1',
		name: 'Test Workflow',
		isArchived: false,
		settings: { availableInMCP: true },
	};

	beforeEach(() => {
		executionService = mockInstance(ExecutionService);
		workflowFinderService = mockInstance(WorkflowFinderService);
		telemetry = mockInstance(TelemetryProxy, {
			track: vi.fn(),
		});
		executionRedactionServiceProxy = mockInstance(ExecutionRedactionServiceProxy);
	});

	describe('smoke tests', () => {
		test('it creates tool correctly', () => {
			const tool = createGetExecutionTool(
				user,
				executionService,
				workflowFinderService,
				telemetry,
				executionRedactionServiceProxy,
				maxDataSizeBytes,
			);

			expect(tool.name).toBe('get_workflow_execution');
			expect(tool.config).toBeDefined();
			expect(typeof tool.config.description).toBe('string');
			expect(tool.config.description).toContain('Get workflow execution details');
			expect(tool.config.inputSchema).toBeDefined();
			expect(tool.config.outputSchema).toBeDefined();
			expect(typeof tool.handler).toBe('function');
		});
	});

	describe('handler tests', () => {
		describe('access checks', () => {
			test.each([true, false])(
				'requires workflow:read and execution:read on the workflow (includeData: %s)',
				async (includeData) => {
					const tool = createGetExecutionTool(
						user,
						executionService,
						workflowFinderService,
						telemetry,
						executionRedactionServiceProxy,
						maxDataSizeBytes,
					);

					(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
					(executionService.findOneAcrossEngines as Mock).mockResolvedValue(null);

					await tool.handler(
						{
							workflowId: 'workflow-1',
							executionId: 'execution-1',
							includeData,
							nodeNames: undefined,
							truncateData: undefined,
						},
						{} as never,
					);

					expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith(
						'workflow-1',
						user,
						['workflow:read', 'execution:read'],
						{},
					);
				},
			);

			test.each([true, false])(
				'does not load the execution when the workflow lookup fails (includeData: %s)',
				async (includeData) => {
					const tool = createGetExecutionTool(
						user,
						executionService,
						workflowFinderService,
						telemetry,
						executionRedactionServiceProxy,
						maxDataSizeBytes,
					);

					(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(null);

					const result = await tool.handler(
						{
							workflowId: 'workflow-1',
							executionId: 'execution-1',
							includeData,
							nodeNames: undefined,
							truncateData: undefined,
						},
						{} as never,
					);

					expect(executionService.findOneAcrossEngines).not.toHaveBeenCalled();
					expect(result.structuredContent).toMatchObject({ execution: null });
					expect(result.structuredContent).not.toHaveProperty('data');
				},
			);
		});

		describe('execution retrieval', () => {
			test('returns generic error when execution is not found for workflow', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(null);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'missing-execution',
						includeData: undefined,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(executionService.findOneAcrossEngines).toHaveBeenCalledWith(
					'missing-execution',
					['workflow-1'],
					{ includeData: false, includeAnnotation: false },
				);
				// Must not leak whether the execution exists in another workflow
				expect(result.structuredContent).toMatchObject({
					execution: null,
					error: "Execution 'missing-execution' not found for workflow 'workflow-1'",
				});
			});

			test('returns metadata only by default (no includeData)', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: undefined,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					execution: {
						id: 'execution-1',
						workflowId: 'workflow-1',
						mode: 'manual',
						status: 'success',
					},
				});
				expect(result.structuredContent).not.toHaveProperty('data');
			});

			test('successfully retrieves execution data with includeData: true', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecutionData = createEmptyRunExecutionData();

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: mockExecutionData,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					execution: {
						id: 'execution-1',
						workflowId: 'workflow-1',
						mode: 'manual',
						status: 'success',
						startedAt: '2025-01-01T00:00:00.000Z',
						stoppedAt: '2025-01-01T00:01:00.000Z',
						retryOf: null,
						retrySuccessId: null,
						waitTill: null,
					},
					data: { resultData: mockExecutionData.resultData },
				});

				expect(telemetry.track).toHaveBeenCalledWith(
					USER_CALLED_MCP_TOOL_EVENT,
					expect.objectContaining({
						user_id: 'user-1',
						tool_name: 'get_workflow_execution',
						parameters: expect.objectContaining({
							workflowId: 'workflow-1',
							executionId: 'execution-1',
							includeData: true,
						}),
						results: {
							success: true,
							data: {
								executionId: 'execution-1',
								status: 'success',
							},
						},
					}),
				);
			});

			test('passes the display size limit to the loader when includeData is true', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(null);

				await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(executionService.findOneAcrossEngines).toHaveBeenCalledWith(
					'execution-1',
					['workflow-1'],
					{ includeData: true, includeAnnotation: false, maxDataSizeBytes },
				);
			});

			test('reports dataTooLargeToDisplay and returns no data when the execution is too large', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue({
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					data: createEmptyRunExecutionData(),
					dataTooLargeToDisplay: true,
				});

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: ['Trigger'],
						truncateData: 1,
					},
					{} as never,
				);

				expect(executionRedactionServiceProxy.processExecution).not.toHaveBeenCalled();
				expect(result.structuredContent).toEqual({
					execution: expect.objectContaining({ id: 'execution-1', status: 'success' }),
					data: null,
					dataTooLargeToDisplay: true,
				});
			});

			test('filters data by nodeNames', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecutionData = createEmptyRunExecutionData();
				mockExecutionData.resultData.runData = {
					Node1: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [[{ json: { value: 'node1' } }]] },
						},
					],
					Node2: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 200,
							source: [],
							data: { main: [[{ json: { value: 'node2' } }]] },
						},
					],
					Node3: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 300,
							source: [],
							data: { main: [[{ json: { value: 'node3' } }]] },
						},
					],
				};

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: mockExecutionData,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: ['Node1'],
						truncateData: undefined,
					},
					{} as never,
				);

				const data = (result.structuredContent as Record<string, unknown>).data as {
					resultData: { runData: Record<string, unknown> };
				};
				expect(Object.keys(data.resultData.runData)).toEqual(['Node1']);
			});

			test('truncates data items per node output', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecutionData = createEmptyRunExecutionData();
				const manyItems = Array.from({ length: 10 }, (_, i) => ({ json: { index: i } }));
				mockExecutionData.resultData.runData = {
					Node1: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [manyItems] },
						},
					],
				};

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: mockExecutionData,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: undefined,
						truncateData: 2,
					},
					{} as never,
				);

				const data = (result.structuredContent as Record<string, unknown>).data as {
					resultData: { runData: Record<string, { data: { main: unknown[][] } }[]> };
				};
				expect(data.resultData.runData.Node1[0].data.main[0]).toHaveLength(2);
			});

			test('applies nodeNames and truncateData together', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecutionData = createEmptyRunExecutionData();
				const manyItems = Array.from({ length: 5 }, (_, i) => ({ json: { index: i } }));
				mockExecutionData.resultData.runData = {
					Node1: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [manyItems] },
						},
					],
					Node2: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 200,
							source: [],
							data: { main: [[{ json: { value: 'node2' } }]] },
						},
					],
				};

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: mockExecutionData,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: ['Node1'],
						truncateData: 2,
					},
					{} as never,
				);

				const data = (result.structuredContent as Record<string, unknown>).data as {
					resultData: { runData: Record<string, { data: { main: unknown[][] } }[]> };
				};
				expect(Object.keys(data.resultData.runData)).toEqual(['Node1']);
				expect(data.resultData.runData.Node1[0].data.main[0]).toHaveLength(2);
			});

			test('nodeNames with non-existent node returns empty runData', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecutionData = createEmptyRunExecutionData();
				mockExecutionData.resultData.runData = {
					Node1: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [[{ json: { value: 'node1' } }]] },
						},
					],
				};

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: mockExecutionData,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: ['NonExistentNode'],
						truncateData: undefined,
					},
					{} as never,
				);

				const data = (result.structuredContent as Record<string, unknown>).data as {
					resultData: { runData: Record<string, unknown> };
				};
				expect(Object.keys(data.resultData.runData)).toEqual([]);
			});

			test('empty nodeNames array returns empty runData and pinData', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecutionData = createEmptyRunExecutionData();
				mockExecutionData.resultData.runData = {
					Node1: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [[{ json: { value: 'node1' } }]] },
						},
					],
				};
				mockExecutionData.resultData.pinData = {
					Node1: [{ json: { pinned: true } }],
				};

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: mockExecutionData,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: [],
						truncateData: undefined,
					},
					{} as never,
				);

				const data = (result.structuredContent as Record<string, unknown>).data as {
					resultData: { runData: Record<string, unknown>; pinData: Record<string, unknown> };
				};
				expect(Object.keys(data.resultData.runData)).toEqual([]);
				expect(Object.keys(data.resultData.pinData)).toEqual([]);
			});

			test('filters pinData by nodeNames', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecutionData = createEmptyRunExecutionData();
				mockExecutionData.resultData.runData = {
					Node1: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [[{ json: { value: 'node1' } }]] },
						},
					],
					Node2: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 200,
							source: [],
							data: { main: [[{ json: { value: 'node2' } }]] },
						},
					],
				};
				mockExecutionData.resultData.pinData = {
					Node1: [{ json: { pinned: 'node1' } }],
					Node2: [{ json: { pinned: 'node2' } }],
				};

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: mockExecutionData,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: ['Node1'],
						truncateData: undefined,
					},
					{} as never,
				);

				const data = (result.structuredContent as Record<string, unknown>).data as {
					resultData: { runData: Record<string, unknown>; pinData: Record<string, unknown> };
				};
				expect(Object.keys(data.resultData.runData)).toEqual(['Node1']);
				expect(Object.keys(data.resultData.pinData)).toEqual(['Node1']);
			});

			test('handles null execution data with includeData: true', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'crashed',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: null,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: ['Node1'],
						truncateData: 2,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					execution: { id: 'execution-1', status: 'crashed' },
					data: null,
				});
			});

			test('ignores nodeNames and truncateData when includeData is false', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: false,
						nodeNames: ['Node1'],
						truncateData: 2,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					execution: { id: 'execution-1' },
				});
				expect(result.structuredContent).not.toHaveProperty('data');
			});

			test('handles execution with retry information', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecution = {
					id: 'execution-2',
					workflowId: 'workflow-1',
					mode: 'retry',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: 'execution-1',
					retrySuccessId: 'execution-2',
					waitTill: null,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-2',
						includeData: undefined,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					execution: {
						id: 'execution-2',
						retryOf: 'execution-1',
						retrySuccessId: 'execution-2',
					},
				});
			});

			test('handles execution data with circular references', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const mockExecutionData = createEmptyRunExecutionData();
				// Create circular reference in node output data
				const circularObj: Record<string, string | Record<string, unknown>> = { value: 'test' };
				circularObj.self = circularObj;

				mockExecutionData.resultData.runData = {
					Node1: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [[{ json: circularObj }]] },
						},
					],
				};

				const mockExecution = {
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					retryOf: null,
					retrySuccessId: null,
					waitTill: null,
					data: mockExecutionData,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					execution: {
						id: 'execution-1',
						status: 'success',
					},
				});
				// Should not return an error — circular refs must be handled gracefully
				expect(result.structuredContent).not.toHaveProperty('error');
			});

			test('handles execution with waitTill', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const waitTillDate = new Date('2025-01-01T12:00:00.000Z');
				const mockExecution = {
					id: 'execution-3',
					workflowId: 'workflow-1',
					mode: 'webhook',
					status: 'waiting',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: null,
					retryOf: null,
					retrySuccessId: null,
					waitTill: waitTillDate,
				};

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-3',
						includeData: undefined,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					execution: {
						id: 'execution-3',
						status: 'waiting',
						waitTill: '2025-01-01T12:00:00.000Z',
					},
				});
			});
		});

		// Only result data leaves the tool. The rest of an execution is engine
		// state, which can hold items of nodes that the caller did not request.
		describe('returned data', () => {
			const taskData = (json: IDataObject): ITaskData => ({
				executionIndex: 0,
				startTime: 0,
				executionTime: 1,
				source: [],
				data: { main: [[{ json }]] },
			});

			const codeNode: INode = {
				id: 'node-3',
				name: 'Throw error',
				type: 'n8n-nodes-base.code',
				typeVersion: 2,
				position: [0, 0],
				parameters: {},
			};

			/** Returns the text that the client receives, and the parsed response. */
			const getExecutionData = async (
				data: IRunExecutionData,
				{ nodeNames, truncateData }: { nodeNames?: string[]; truncateData?: number } = {},
			) => {
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue({
					id: 'execution-1',
					workflowId: 'workflow-1',
					mode: 'manual',
					status: 'success',
					startedAt: new Date('2025-01-01T00:00:00.000Z'),
					stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
					data,
				});

				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);
				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames,
						truncateData,
					},
					{} as never,
				);

				const { text } = result.content[0] as { type: 'text'; text: string };
				return { text, response: JSON.parse(text) as { data: unknown } };
			};

			test.each([{ nodeNames: undefined }, { nodeNames: ['Set'] }])(
				'does not return node context data (nodeNames: $nodeNames)',
				async ({ nodeNames }) => {
					// In manual runs, the HTTP Request node keeps its first response in its node context.
					const data = createRunExecutionData({
						resultData: {
							runData: { 'HTTP Request': [taskData({ id: 1 })], Set: [taskData({ id: 2 })] },
						},
						executionData: {
							contextData: {
								'node:HTTP Request': {
									response: { statusCode: 200, headers: {}, body: { name: 'cached-body' } },
								},
							},
						},
					});

					const { text, response } = await getExecutionData(data, { nodeNames });

					expect(text).not.toContain('cached-body');
					expect(response.data).not.toHaveProperty('executionData');
				},
			);

			test('does not return the input of a failed node that the caller did not request', async () => {
				const data = createRunExecutionData({
					resultData: {
						runData: { Start: [taskData({})], 'Set secret': [taskData({ token: 'secret-token' })] },
						lastNodeExecuted: 'Throw error',
						error: { message: 'boom [line 1]' } as ExecutionError,
					},
					// The engine keeps a failed node on the stack, together with its input items.
					executionData: {
						nodeExecutionStack: [
							{
								node: codeNode,
								data: { main: [[{ json: { token: 'secret-token' } }]] },
								source: { main: [{ previousNode: 'Set secret' }] },
							},
						],
					},
				});

				const { text, response } = await getExecutionData(data, {
					nodeNames: ['Start'],
					truncateData: 1,
				});

				expect(text).not.toContain('secret-token');
				expect(response.data).toEqual({
					resultData: {
						runData: { Start: [taskData({})] },
						lastNodeExecuted: 'Throw error',
						error: { message: 'boom [line 1]' },
					},
				});
			});

			test('leaves engine state, start data and internal fields out of the response', async () => {
				const waitNode: INode = { ...codeNode, name: 'Wait', type: 'n8n-nodes-base.wait' };
				const data = createRunExecutionData({
					startData: { destinationNode: { nodeName: 'Merge', mode: 'inclusive' } },
					resultData: {
						runData: { 'Branch A': [taskData({ id: 1 })] },
						lastNodeExecuted: 'Branch A',
					},
					executionData: {
						nodeExecutionStack: [
							{ node: waitNode, data: { main: [[{ json: { id: 'stack-item' } }]] }, source: null },
						],
						waitingExecution: {
							Merge: { 0: { main: [[{ json: { id: 'waiting-item' } }], null] } },
						},
						waitingExecutionSource: {
							Merge: { 0: { main: [{ previousNode: 'Branch A' }, null] } },
						},
					},
					resumeToken: 'resume-token',
					pushRef: 'push-ref',
					manualData: { userId: 'user-1' },
				});

				const { response } = await getExecutionData(data);

				expect(response.data).toEqual({
					resultData: {
						runData: { 'Branch A': [taskData({ id: 1 })] },
						lastNodeExecuted: 'Branch A',
					},
				});
			});

			test('applies truncateData to pinned data', async () => {
				const pinnedItems = [{ json: { id: 1 } }, { json: { id: 2 } }, { json: { id: 3 } }];
				const data = createRunExecutionData({
					resultData: {
						runData: { Trigger: [taskData({ id: 1 })] },
						pinData: { Trigger: pinnedItems },
					},
				});

				const { response } = await getExecutionData(data, { truncateData: 1 });

				expect(response.data).toEqual({
					resultData: {
						runData: { Trigger: [taskData({ id: 1 })] },
						pinData: { Trigger: [{ json: { id: 1 } }] },
					},
				});
			});

			test('returns custom execution data only when nodeNames is not set', async () => {
				const data = createRunExecutionData({
					resultData: { runData: { Set: [taskData({ id: 1 })] }, metadata: { orderId: '42' } },
				});

				const unfiltered = await getExecutionData(data);
				const filtered = await getExecutionData(data, { nodeNames: ['Set'] });

				expect(unfiltered.response.data).toMatchObject({
					resultData: { metadata: { orderId: '42' } },
				});
				expect(filtered.response.data).toEqual({
					resultData: { runData: { Set: [taskData({ id: 1 })] } },
				});
			});
		});

		// An id from `search_workflow_executions` may come from either engine, so
		// following it up here has to resolve on either store.
		describe('engine v2 executions', () => {
			const V2_EXECUTION_ID = '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa';

			const v2Execution = {
				id: V2_EXECUTION_ID,
				workflowId: 'workflow-1',
				mode: 'manual',
				status: 'success',
				startedAt: new Date('2026-08-25T10:00:00.000Z'),
				stoppedAt: new Date('2026-08-25T10:00:05.000Z'),
			};

			const createTool = () =>
				createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

			beforeEach(() => {
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
			});

			test('resolves a data-plane id, scoped to the requested workflow', async () => {
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(v2Execution);

				const result = await createTool().handler(
					{
						workflowId: 'workflow-1',
						executionId: V2_EXECUTION_ID,
						includeData: undefined,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(executionService.findOneAcrossEngines).toHaveBeenCalledWith(
					V2_EXECUTION_ID,
					['workflow-1'],
					{ includeData: false, includeAnnotation: false },
				);
				expect(result.structuredContent).toMatchObject({
					execution: {
						id: V2_EXECUTION_ID,
						status: 'success',
						// The data plane stores none of these.
						retryOf: null,
						retrySuccessId: null,
						waitTill: null,
					},
				});
				expect(result.structuredContent).not.toHaveProperty('data');
			});

			test('reports the run data of a data-plane execution', async () => {
				const data = createEmptyRunExecutionData();
				data.resultData.runData = {
					Trigger: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [[{ json: { hello: 'world' } }]] },
						},
					],
				};
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue({
					...v2Execution,
					data,
				});

				const result = await createTool().handler(
					{
						workflowId: 'workflow-1',
						executionId: V2_EXECUTION_ID,
						includeData: true,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(executionService.findOneAcrossEngines).toHaveBeenCalledWith(
					V2_EXECUTION_ID,
					['workflow-1'],
					{ includeData: true, includeAnnotation: false, maxDataSizeBytes },
				);
				expect(result.structuredContent).toMatchObject({ data: { resultData: data.resultData } });
			});

			test('filters and truncates the run data of a data-plane execution', async () => {
				const data = createEmptyRunExecutionData();
				const manyItems = Array.from({ length: 5 }, (_, i) => ({ json: { index: i } }));
				data.resultData.runData = {
					Trigger: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 100,
							source: [],
							data: { main: [manyItems] },
						},
					],
					Set: [
						{
							executionIndex: 0,
							startTime: 0,
							executionTime: 200,
							source: [],
							data: { main: [[{ json: { value: 'set' } }]] },
						},
					],
				};
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue({
					...v2Execution,
					data,
				});

				const result = await createTool().handler(
					{
						workflowId: 'workflow-1',
						executionId: V2_EXECUTION_ID,
						includeData: true,
						nodeNames: ['Trigger'],
						truncateData: 2,
					},
					{} as never,
				);

				const filtered = (result.structuredContent as Record<string, unknown>).data as {
					resultData: { runData: Record<string, { data: { main: unknown[][] } }[]> };
				};
				expect(Object.keys(filtered.resultData.runData)).toEqual(['Trigger']);
				expect(filtered.resultData.runData.Trigger[0].data.main[0]).toHaveLength(2);
			});

			test('reports not found when the module is off, so no v2 execution can exist', async () => {
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(undefined);

				const result = await createTool().handler(
					{
						workflowId: 'workflow-1',
						executionId: V2_EXECUTION_ID,
						includeData: undefined,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					execution: null,
					error: `Execution '${V2_EXECUTION_ID}' not found for workflow 'workflow-1'`,
				});
			});
		});

		describe('failed node', () => {
			const triggerNode: INode = {
				id: 'node-1',
				name: 'Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};
			const httpNode: INode = {
				id: 'node-2',
				name: 'HTTP Request',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 4,
				position: [200, 0],
				parameters: {},
			};

			const successRun: ITaskData = {
				executionIndex: 0,
				startTime: 0,
				executionTime: 1,
				source: [],
				executionStatus: 'success',
				data: { main: [[{ json: { id: 'trigger-item' } }]] },
			};

			// A stored error is a plain object: it loses its class when the execution is saved.
			const failedRun = (error: {
				message: string;
				description?: string;
				messages?: string[];
			}): ITaskData => ({
				executionIndex: 1,
				startTime: 0,
				executionTime: 1,
				source: [],
				executionStatus: 'error',
				error: error as ExecutionError,
			});

			const authError = {
				message: 'Authorization failed - please check your credentials',
				description: 'Invalid API key',
			};

			const failedExecutionData = () =>
				createRunExecutionData({
					resultData: {
						runData: { Trigger: [successRun], 'HTTP Request': [failedRun(authError)] },
						lastNodeExecuted: 'HTTP Request',
						error: authError as ExecutionError,
					},
				});

			const executionMeta = (status: string) => ({
				id: 'execution-1',
				workflowId: 'workflow-1',
				mode: 'trigger',
				status,
				startedAt: new Date('2025-01-01T00:00:00.000Z'),
				stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
			});

			const reportedMeta = (status: string) => ({
				id: 'execution-1',
				workflowId: 'workflow-1',
				mode: 'trigger',
				status,
				startedAt: '2025-01-01T00:00:00.000Z',
				stoppedAt: '2025-01-01T00:01:00.000Z',
				retryOf: null,
				retrySuccessId: null,
				waitTill: null,
			});

			/** Mirrors the loader: it returns the data only to a caller that asks for it. */
			const storeExecution = (
				status: string,
				data: IRunExecutionData | null,
				{
					nodes = [triggerNode, httpNode],
					dataTooLargeToDisplay,
				}: { nodes?: INode[]; dataTooLargeToDisplay?: boolean } = {},
			) => {
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockImplementation(
					async (
						_executionId: string,
						_workflowIds: string[],
						options: { includeData: boolean },
					) =>
						options.includeData
							? {
									...executionMeta(status),
									data,
									workflowData: { nodes },
									...(dataTooLargeToDisplay && { dataTooLargeToDisplay }),
								}
							: executionMeta(status),
				);
			};

			/** Returns the text that the client receives, and the parsed response. */
			const getExecution = async (includeData?: boolean) => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);
				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				const { text } = result.content[0] as { type: 'text'; text: string };
				return {
					text,
					response: JSON.parse(text) as { failedNode?: { name?: string; error: string } },
				};
			};

			test.each(['error', 'crashed'])(
				'returns the failed node of an execution with status %s when includeData is not set',
				async (status) => {
					storeExecution(status, failedExecutionData());

					const { response } = await getExecution();

					expect(response).toEqual({
						execution: reportedMeta(status),
						failedNode: {
							name: 'HTTP Request',
							type: 'n8n-nodes-base.httpRequest',
							error: 'Authorization failed - please check your credentials — Invalid API key',
						},
					});
					expect(executionService.findOneAcrossEngines).toHaveBeenLastCalledWith(
						'execution-1',
						['workflow-1'],
						{ includeData: true, includeAnnotation: false, maxDataSizeBytes },
					);
				},
			);

			test.each(['success', 'running', 'waiting'])(
				'does not load the data of an execution with status %s when includeData is not set',
				async (status) => {
					storeExecution(status, failedExecutionData());

					const { response } = await getExecution();

					expect(response).toEqual({ execution: reportedMeta(status) });
					expect(executionService.findOneAcrossEngines).toHaveBeenCalledTimes(1);
				},
			);

			test('keeps the execution data and adds the failed node when includeData is true', async () => {
				storeExecution('error', failedExecutionData());

				const { response } = await getExecution(true);

				expect(response).toEqual({
					execution: reportedMeta('error'),
					data: {
						resultData: {
							runData: { Trigger: [successRun], 'HTTP Request': [failedRun(authError)] },
							lastNodeExecuted: 'HTTP Request',
							error: authError,
						},
					},
					failedNode: {
						name: 'HTTP Request',
						type: 'n8n-nodes-base.httpRequest',
						error: 'Authorization failed - please check your credentials — Invalid API key',
					},
				});
				expect(executionService.findOneAcrossEngines).toHaveBeenCalledTimes(1);
			});

			test('returns only the redacted form of the error when redaction applies', async () => {
				storeExecution('error', failedExecutionData());
				// The real service redacts in place, so mirror that here.
				(executionRedactionServiceProxy.processExecution as Mock).mockImplementation(
					async (target: { data: IRunExecutionData }) => {
						const { resultData } = target.data;
						for (const run of Object.values(resultData.runData).flat()) {
							if (run.error) {
								run.redactedError = { type: 'NodeApiError', httpCode: '401' };
								delete run.error;
							}
						}
						resultData.redactedError = { type: 'NodeApiError', httpCode: '401' };
						delete resultData.error;
						return target;
					},
				);

				const { text, response } = await getExecution();

				expect(response.failedNode).toEqual({
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					error: 'NodeApiError error (401) (details hidden by n8n)',
				});
				expect(text).not.toContain('Invalid API key');
				expect(text).not.toContain('Authorization failed');
			});

			test('returns no failed node when the data is larger than the display limit', async () => {
				storeExecution('error', createEmptyRunExecutionData(), { dataTooLargeToDisplay: true });

				const { response } = await getExecution();

				expect(response).toEqual({
					execution: reportedMeta('error'),
					dataTooLargeToDisplay: true,
				});
			});

			test('removes secret-like text from the error and limits its length', async () => {
				const data = createRunExecutionData({
					resultData: {
						runData: {
							'HTTP Request': [
								failedRun({
									message: 'Request failed',
									description: `Authorization: Bearer abc.def-ghi_jkl/mno= ${'x'.repeat(5000)}`,
								}),
							],
						},
						lastNodeExecuted: 'HTTP Request',
					},
				});
				storeExecution('error', data);

				const { response } = await getExecution();

				const error = response.failedNode?.error ?? '';
				expect(error).toMatch(/^Request failed — Authorization: \[REDACTED\] x+\.\.\.$/);
				expect(error).toHaveLength(4003);
			});

			test('reports the node at which the execution stopped when an earlier node also has an error', async () => {
				// A tool of an AI Agent keeps its error, and the agent continues.
				const toolNode: INode = { ...httpNode, id: 'node-3', name: 'Lookup tool' };
				const data = createRunExecutionData({
					resultData: {
						runData: {
							'Lookup tool': [failedRun({ message: 'Record not found' })],
							'HTTP Request': [failedRun(authError)],
						},
						lastNodeExecuted: 'HTTP Request',
					},
				});
				storeExecution('error', data, { nodes: [toolNode, httpNode] });

				const { response } = await getExecution();

				expect(response.failedNode?.name).toBe('HTTP Request');
			});

			test('reports the failed node when its run data has an empty slot before the failed run', async () => {
				// A sub-node can start at a later run index. The earlier slot is stored as `null`.
				const data = createRunExecutionData({
					resultData: {
						runData: {
							'HTTP Request': [null as unknown as ITaskData, failedRun(authError)],
						},
						lastNodeExecuted: 'HTTP Request',
					},
				});
				storeExecution('error', data);

				const { response } = await getExecution();

				expect(response).toEqual({
					execution: reportedMeta('error'),
					failedNode: {
						name: 'HTTP Request',
						type: 'n8n-nodes-base.httpRequest',
						error: 'Authorization failed - please check your credentials — Invalid API key',
					},
				});
			});

			test.each(['continueRegularOutput', 'continueErrorOutput'] as const)(
				'does not report a node that has onError set to %s',
				async (onError) => {
					const lookupNode: INode = { ...httpNode, id: 'node-3', name: 'Optional lookup', onError };
					const data = createRunExecutionData({
						resultData: {
							runData: {
								'Optional lookup': [failedRun({ message: 'Record not found' })],
								'HTTP Request': [failedRun(authError)],
							},
						},
					});
					storeExecution('error', data, { nodes: [lookupNode, httpNode] });

					const { response } = await getExecution();

					expect(response.failedNode?.name).toBe('HTTP Request');
				},
			);

			test('reports the execution error with the last node when no node run has an error', async () => {
				const data = createRunExecutionData({
					resultData: {
						runData: { Trigger: [successRun] },
						lastNodeExecuted: 'HTTP Request',
						error: { message: 'Workflow did not finish' } as ExecutionError,
					},
				});
				storeExecution('crashed', data);

				const { response } = await getExecution();

				expect(response.failedNode).toEqual({
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					error: 'Workflow did not finish',
				});
			});

			test('reports the execution error without a node when the execution did not reach a node', async () => {
				const data = createRunExecutionData({
					resultData: {
						runData: {},
						error: { message: 'The workflow has no start node' } as ExecutionError,
					},
				});
				storeExecution('error', data);

				const { response } = await getExecution();

				expect(response.failedNode).toEqual({ error: 'The workflow has no start node' });
			});

			test.each([{ data: createEmptyRunExecutionData() }, { data: null }])(
				'returns no failed node when a failed execution holds no error (data: $data)',
				async ({ data }) => {
					storeExecution('crashed', data);

					const { response } = await getExecution();

					expect(response).toEqual({ execution: reportedMeta('crashed') });
				},
			);

			test('returns metadata without failedNode when the second read returns undefined', async () => {
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock)
					.mockResolvedValueOnce(executionMeta('error'))
					.mockResolvedValueOnce(undefined);

				const { response } = await getExecution();

				expect(response).toEqual({ execution: reportedMeta('error') });
				expect(executionRedactionServiceProxy.processExecution).not.toHaveBeenCalled();
			});

			test('returns metadata without failedNode when the second read throws', async () => {
				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock)
					.mockResolvedValueOnce(executionMeta('error'))
					.mockRejectedValueOnce(new Error('Execution data is missing'));

				const { response } = await getExecution();

				expect(response).toEqual({ execution: reportedMeta('error') });
				expect(executionRedactionServiceProxy.processExecution).not.toHaveBeenCalled();
			});

			test('reports a NodeCrashedError on a node that has continueOnFail enabled', async () => {
				const crashedNode: INode = { ...httpNode, continueOnFail: true };
				const crashError = {
					name: 'NodeCrashedError',
					message: 'Execution stopped at this node',
				} as ExecutionError;
				const data = createRunExecutionData({
					resultData: {
						runData: {
							'HTTP Request': [
								failedRun({ message: 'Transient error' }),
								{
									executionIndex: 2,
									startTime: 0,
									executionTime: 1,
									source: [],
									executionStatus: 'crashed',
									error: crashError,
								},
							],
						},
						lastNodeExecuted: 'HTTP Request',
					},
				});
				storeExecution('crashed', data, { nodes: [crashedNode] });

				const { response } = await getExecution();

				expect(response.failedNode).toEqual({
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					error: 'Execution stopped at this node',
				});
			});

			test('reports a redacted NodeCrashedError on a node that has onError set to continueRegularOutput', async () => {
				const crashedNode: INode = { ...httpNode, onError: 'continueRegularOutput' };
				const data = createRunExecutionData({
					resultData: {
						runData: {
							'HTTP Request': [
								{
									executionIndex: 1,
									startTime: 0,
									executionTime: 1,
									source: [],
									executionStatus: 'crashed',
									redactedError: { type: 'NodeCrashedError' },
								},
							],
						},
						lastNodeExecuted: 'HTTP Request',
					},
				});
				storeExecution('crashed', data, { nodes: [crashedNode] });

				const { response } = await getExecution();

				expect(response.failedNode).toEqual({
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					error: 'NodeCrashedError error (details hidden by n8n)',
				});
			});

			test('appends error messages as details when the error includes them', async () => {
				const data = createRunExecutionData({
					resultData: {
						runData: {
							'HTTP Request': [
								failedRun({
									message: 'Bad request',
									description: 'Validation failed',
									messages: ['400 - field "email" is required', 'field "name" is too short'],
								}),
							],
						},
						lastNodeExecuted: 'HTTP Request',
					},
				});
				storeExecution('error', data);

				const { response } = await getExecution();

				expect(response.failedNode).toEqual({
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					error:
						'Bad request — Validation failed — Details: 400 - field "email" is required | field "name" is too short',
				});
			});
		});

		describe('redaction', () => {
			const mockExecution = () => ({
				id: 'execution-1',
				workflowId: 'workflow-1',
				mode: 'manual' as const,
				status: 'success' as const,
				startedAt: new Date('2025-01-01T00:00:00.000Z'),
				stoppedAt: new Date('2025-01-01T00:01:00.000Z'),
				retryOf: null,
				retrySuccessId: null,
				waitTill: null,
				data: {
					...createEmptyRunExecutionData(),
					resultData: {
						runData: {
							'HTTP Request': [
								{
									startTime: 1,
									executionIndex: 0,
									executionTime: 1,
									source: [],
									data: { main: [[{ json: { secret: 'leaked' } }]] },
								},
							],
						},
					},
				} as IRunExecutionData,
			});

			test('passes the execution through redaction when includeData is true', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const execution = mockExecution();

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(execution);

				await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(executionRedactionServiceProxy.processExecution).toHaveBeenCalledTimes(1);
				expect(executionRedactionServiceProxy.processExecution).toHaveBeenCalledWith(execution, {
					user,
				});
			});

			test('does not pass redactExecutionData, so the workflow policy applies', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution());

				await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				// `true` would redact regardless of policy and `false` is the reveal path,
				// which the MCP surface must never take.
				const [, options] = (executionRedactionServiceProxy.processExecution as Mock).mock.calls[0];
				expect(options).not.toHaveProperty('redactExecutionData');
			});

			test('returns the redacted data', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				const execution = mockExecution();

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(execution);
				// The real service redacts in place, so mirror that here.
				(executionRedactionServiceProxy.processExecution as Mock).mockImplementation(
					async (target: typeof execution) => {
						target.data.resultData.runData = {
							'HTTP Request': [
								{
									startTime: 1,
									executionIndex: 0,
									executionTime: 1,
									source: [],
									data: {
										main: [
											[
												{
													json: {},
													redaction: { redacted: true, reason: 'workflow_redaction_policy' },
												},
											],
										],
									},
								},
							],
						};
						target.data.redactionInfo = {
							isRedacted: true,
							reason: 'workflow_redaction_policy',
							canReveal: false,
						};
						return target;
					},
				);

				const result = await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: true,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(result.structuredContent).toMatchObject({
					data: {
						resultData: {
							runData: {
								'HTTP Request': [
									{
										data: {
											main: [
												[
													{
														json: {},
														redaction: { redacted: true, reason: 'workflow_redaction_policy' },
													},
												],
											],
										},
									},
								],
							},
						},
						redactionInfo: {
							isRedacted: true,
							reason: 'workflow_redaction_policy',
							canReveal: false,
						},
					},
				});
			});

			test('skips redaction when includeData is false', async () => {
				const tool = createGetExecutionTool(
					user,
					executionService,
					workflowFinderService,
					telemetry,
					executionRedactionServiceProxy,
					maxDataSizeBytes,
				);

				(workflowFinderService.findWorkflowForUser as Mock).mockResolvedValue(mockWorkflow);
				(executionService.findOneAcrossEngines as Mock).mockResolvedValue(mockExecution());

				await tool.handler(
					{
						workflowId: 'workflow-1',
						executionId: 'execution-1',
						includeData: false,
						nodeNames: undefined,
						truncateData: undefined,
					},
					{} as never,
				);

				expect(executionRedactionServiceProxy.processExecution).not.toHaveBeenCalled();
			});
		});
	});
});
