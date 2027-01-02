import { mockLogger, mockInstance } from '@n8n/backend-test-utils';
import { ExecutionsConfig } from '@n8n/config';
import { TestCaseExecutionErrorCode } from '@n8n/db';
import type {
	EvaluationCollectionRepository,
	EvaluationConfigRepository,
	OperationContext,
	Project,
	TestRun,
	TestCaseExecutionRepository,
	TestRunRepository,
	TransactionRunner,
	WorkflowRepository,
} from '@n8n/db';
import { readFileSync } from 'fs';
import type { ErrorReporter, InstanceSettings } from 'n8n-core';
import {
	createRunExecutionData,
	EVALUATION_NODE_TYPE,
	EVALUATION_TRIGGER_NODE_TYPE,
	ManualExecutionCancelledError,
	NodeConnectionTypes,
} from 'n8n-workflow';
import type { IWorkflowBase, IRun, ExecutionError } from 'n8n-workflow';
import path from 'path';
import { mock } from 'vitest-mock-extended';

import type { ActiveExecutions } from '@/active-executions';
import type { ConcurrencyControlService } from '@/concurrency/concurrency-control.service';
import type {
	LangfuseExperimentReporter,
	ReporterRun,
} from '@/evaluation.ee/langfuse/langfuse-experiment-reporter.ee';
import { TestRunError } from '@/evaluation.ee/test-runner/errors.ee';
import type { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import type { Publisher } from '@n8n/backend-services';
import type { OwnershipService } from '@/services/ownership.service';
import type { Telemetry } from '@/telemetry';
import type { WorkflowRunner } from '@/workflow-runner';
import type { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { mockNodeTypesData } from '@test-integration/utils/node-types-data';

import { TestRunnerService } from '../test-runner.service.ee';
import type { WorkflowCompilerService } from '../workflow-compiler.service';

// Tier high enough that the resolver's tier-default branch lifts the cap to
// 5, which is greater than every concurrency value used in these tests.
// Tests that need a tighter cap mock the env var explicitly.
// `getValue` is wired so callers asking for the eval-concurrency license
// quota get `undefined` — the resolver then falls through to the tier
// default, which is the path the surrounding tests assume.
const buildLicenseMock = (planName = 'Enterprise', concurrencyQuota?: number) =>
	mock<License>({
		getPlanName: vi.fn().mockReturnValue(planName),
		getValue: vi.fn((feature: string) =>
			feature === 'quota:evaluations:concurrencyLimit' ? concurrencyQuota : undefined,
		) as never,
	});

const wfUnderTestJson = JSON.parse(
	readFileSync(path.join(__dirname, './mock-data/workflow.under-test.json'), { encoding: 'utf-8' }),
);

const errorReporter = mock<ErrorReporter>();
const logger = mockLogger();
const telemetry = mock<Telemetry>();

describe('TestRunnerService', () => {
	const workflowRepository = mock<WorkflowRepository>();
	const workflowRunner = mock<WorkflowRunner>();
	const activeExecutions = mock<ActiveExecutions>();
	const testRunRepository = mock<TestRunRepository>();
	const testCaseExecutionRepository = mock<TestCaseExecutionRepository>();
	const executionsConfig = mockInstance(ExecutionsConfig, { mode: 'regular' });
	const publisher = mock<Publisher>();
	const instanceSettings = mock<InstanceSettings>({ hostId: 'test-host-id', isMultiMain: false });
	const concurrencyControlService = mock<ConcurrencyControlService>();
	const workflowHistoryService = mock<WorkflowHistoryService>();
	const evaluationCollectionRepository = mock<EvaluationCollectionRepository>();
	const evaluationConfigRepository = mock<EvaluationConfigRepository>();
	const workflowCompiler = mock<WorkflowCompilerService>();
	const ownershipService = mock<OwnershipService>();
	const txRunner = mock<TransactionRunner>();
	const langfuseReporter = mock<LangfuseExperimentReporter>();
	// Sentinel the mocked runner hands to every `run` callback. Asserting it on
	// repository calls proves the service threads the transaction ctx through.
	const TRX_CTX = { trx: { id: 'trx-sentinel' } } as unknown as OperationContext;
	let testRunnerService: TestRunnerService;

	mockInstance(LoadNodesAndCredentials, {
		loadedNodes: mockNodeTypesData(['manualTrigger', 'set', 'if', 'code', 'evaluation']),
	});

	beforeEach(() => {
		txRunner.run.mockImplementation(async (ctx, fn) => await fn({ ...ctx, ...TRX_CTX }));
		testRunnerService = new TestRunnerService(
			logger,
			telemetry,
			workflowRepository,
			workflowRunner,
			activeExecutions,
			testRunRepository,
			testCaseExecutionRepository,
			errorReporter,
			executionsConfig,
			mock(),
			publisher,
			instanceSettings,
			concurrencyControlService,
			buildLicenseMock(),
			workflowHistoryService,
			evaluationCollectionRepository,
			evaluationConfigRepository,
			workflowCompiler,
			ownershipService,
			txRunner,
			langfuseReporter,
		);

		testRunRepository.createTestRun.mockResolvedValue(mock<TestRun>({ id: 'test-run-id' }));
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Test Project' }),
		);
	});

	afterEach(() => {
		vi.resetAllMocks();
	});

	describe('getEndNodeOutputs (per-case output capture)', () => {
		// Private helper that feeds the compare Outputs tab; exercised directly.
		const readOutputs = (execution: IRun, endNodeName: string) =>
			(
				testRunnerService as unknown as {
					getEndNodeOutputs(execution: IRun, endNodeName: string): Record<string, unknown>;
				}
			).getEndNodeOutputs(execution, endNodeName);

		test('reads the output from the first non-empty main branch (IF/Switch false branch)', () => {
			const execution = mock<IRun>({
				data: {
					resultData: {
						runData: {
							End: [
								{
									data: {
										main: [
											[], // branch 0 — not taken
											[{ json: { answer: 'from the false branch' } }], // branch 1 — taken
										],
									},
								},
							],
						},
					},
				},
			});

			expect(readOutputs(execution, 'End')).toEqual({ answer: 'from the false branch' });
		});

		test('returns an empty object when the end node produced no items', () => {
			const execution = mock<IRun>({
				data: { resultData: { runData: { End: [{ data: { main: [[]] } }] } } },
			});

			expect(readOutputs(execution, 'End')).toEqual({});
		});
	});

	describe('resolveCaseOutputs (per-case output capture)', () => {
		const resolveOutputs = (execution: IRun, workflow: IWorkflowBase) =>
			(
				testRunnerService as unknown as {
					resolveCaseOutputs(
						execution: IRun,
						workflow: IWorkflowBase,
						endNodeName: string | undefined,
					): Record<string, unknown>;
				}
			).resolveCaseOutputs(execution, workflow, undefined);

		// The editor does not store `operation` when it is the node default (`setOutputs`).
		test.each([
			{ stored: 'no operation', parameters: {} },
			{ stored: 'the setOutputs operation', parameters: { operation: 'setOutputs' } },
		])('reads the Set Outputs node data when the node stores $stored', ({ parameters }) => {
			// A plain object, because `mock()` returns a function for a missing `operation`.
			const workflow = {
				nodes: [{ name: 'Set Outputs', type: EVALUATION_NODE_TYPE, parameters }],
			} as unknown as IWorkflowBase;
			const execution = mock<IRun>({
				data: {
					resultData: {
						runData: {
							'Set Outputs': [
								{ data: { main: [[{ json: {}, evaluationData: { echo: 'echo: hi' } }]] } },
							],
						},
					},
				},
			});

			expect(resolveOutputs(execution, workflow)).toEqual({ echo: 'echo: hi' });
		});
	});

	describe('findEvaluationTriggerNode', () => {
		test('should find the trigger node in a workflow', () => {
			// Setup a test workflow with a trigger node
			const workflowWithTrigger = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Dataset Trigger',
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
					{
						id: 'node2',
						name: 'Regular Node',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [100, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			// Use the protected method via any type casting
			const result = (testRunnerService as any).findEvaluationTriggerNode(workflowWithTrigger);

			// Assert the result is the correct node
			expect(result).toBeDefined();
			expect(result.type).toBe(EVALUATION_TRIGGER_NODE_TYPE);
			expect(result.name).toBe('Dataset Trigger');
		});

		test('should return undefined when no trigger node is found', () => {
			// Setup a test workflow without a trigger node
			const workflowWithoutTrigger = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Regular Node 1',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
					{
						id: 'node2',
						name: 'Regular Node 2',
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [100, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			// Call the function and expect undefined result
			const result = (testRunnerService as any).findEvaluationTriggerNode(workflowWithoutTrigger);
			expect(result).toBeUndefined();
		});

		test('should work with the actual workflow.under-test.json', () => {
			const result = (testRunnerService as any).findEvaluationTriggerNode(wfUnderTestJson);

			// Assert the result is the correct node
			expect(result).toBeDefined();
			expect(result.type).toBe(EVALUATION_TRIGGER_NODE_TYPE);
			expect(result.name).toBe('When fetching a dataset row');
		});
	});

	describe('extractDatasetTriggerOutput', () => {
		test('should extract trigger output data from execution', () => {
			// Create workflow with a trigger node
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'triggerNodeId',
						name: 'TriggerNode',
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			// Create execution data with output for the trigger node
			const mockOutputItems = [
				{ json: { id: 1, name: 'Test 1' } },
				{ json: { id: 2, name: 'Test 2' } },
			];

			const execution = mock<IRun>({
				data: {
					resultData: {
						runData: {
							TriggerNode: [
								{
									data: {
										main: [mockOutputItems],
									},
									error: undefined,
								},
							],
						},
					},
				},
			});

			// Call the method
			const result = (testRunnerService as any).extractDatasetTriggerOutput(execution, workflow);

			// Verify results
			expect(result).toEqual(mockOutputItems);
		});

		test('should throw an error if trigger node output is not present', () => {
			// Create workflow with a trigger node
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'triggerNodeId',
						name: 'TriggerNode',
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			// Create execution data with missing output
			const execution = mock<IRun>({
				data: {
					resultData: {
						runData: {},
					},
				},
			});

			// Expect the method to throw an error
			expect(() => {
				(testRunnerService as any).extractDatasetTriggerOutput(execution, workflow);
			}).toThrow(TestRunError);

			// Verify the error has the correct code
			try {
				(testRunnerService as any).extractDatasetTriggerOutput(execution, workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('CANT_FETCH_TEST_CASES');
			}
		});

		test('should throw an error if evaluation trigger could not fetch data', () => {
			// Create workflow with a trigger node
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'triggerNodeId',
						name: 'TriggerNode',
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			// Create execution data with missing output
			const execution = mock<IRun>({
				data: {
					resultData: {
						runData: {
							TriggerNode: [
								{
									error: mock<ExecutionError>(),
								},
							],
						},
					},
				},
			});

			// Expect the method to throw an error
			expect(() => {
				(testRunnerService as any).extractDatasetTriggerOutput(execution, workflow);
			}).toThrow(TestRunError);

			// Verify the error has the correct code
			try {
				(testRunnerService as any).extractDatasetTriggerOutput(execution, workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('CANT_FETCH_TEST_CASES');
			}
		});

		test('should throw an error if trigger node output is empty list', () => {
			// Create workflow with a trigger node
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'triggerNodeId',
						name: 'TriggerNode',
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			// Create execution data with missing output
			const execution = mock<IRun>({
				data: {
					resultData: {
						runData: {
							TriggerNode: [
								{
									data: {
										main: [[]], // Empty list
									},
									error: undefined,
								},
							],
						},
					},
				},
			});

			// Expect the method to throw an error
			expect(() => {
				(testRunnerService as any).extractDatasetTriggerOutput(execution, workflow);
			}).toThrow(TestRunError);

			// Verify the error has the correct code
			try {
				(testRunnerService as any).extractDatasetTriggerOutput(execution, workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('TEST_CASES_NOT_FOUND');
			}
		});

		test('should work with actual execution data format', () => {
			// Create workflow with a trigger node that matches the name in the actual data
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'triggerNodeId',
						name: "When clicking 'Execute workflow'",
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			// Mock execution data similar to actual format
			const expectedItems = [
				{ json: { query: 'First item' }, pairedItem: { item: 0 } },
				{ json: { query: 'Second item' }, pairedItem: { item: 0 } },
				{ json: { query: 'Third item' }, pairedItem: { item: 0 } },
			];

			// TODO: change with actual data
			const execution = mock<IRun>({
				data: {
					resultData: {
						runData: {
							"When clicking 'Execute workflow'": [
								{
									data: {
										main: [expectedItems],
									},
									error: undefined,
								},
							],
						},
					},
				},
			});

			// Call the method
			const result = (testRunnerService as any).extractDatasetTriggerOutput(execution, workflow);

			// Verify results
			expect(result).toEqual(expectedItems);
		});
	});

	describe('runDatasetTrigger', () => {
		beforeEach(() => {
			// Setup mock execution response
			const mockExecutionId = 'mock-execution-id';
			const mockExecutionData = mock<IRun>({
				data: {
					resultData: {
						runData: {},
					},
				},
			});

			// Setup workflowRunner mock
			workflowRunner.run.mockResolvedValue(mockExecutionId);

			// Setup activeExecutions mock
			activeExecutions.getPostExecutePromise.mockResolvedValue(mockExecutionData);
		});

		test('should throw an error if trigger node is not found', async () => {
			// Create workflow without a trigger node
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Regular Node',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			const metadata = {
				testRunId: 'test-run-id',
				userId: 'user-id',
			};

			// Call the method and expect it to throw an error
			await expect(
				(testRunnerService as any).runDatasetTrigger(workflow, metadata),
			).rejects.toThrow(TestRunError);

			// Verify the error has the correct code
			try {
				await (testRunnerService as any).runDatasetTrigger(workflow, metadata);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('EVALUATION_TRIGGER_NOT_FOUND');
			}
		});

		test('should call workflowRunner.run with correct data in normal execution mode', async () => {
			// Create workflow with a trigger node
			const triggerNodeName = 'Dataset Trigger';
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: triggerNodeName,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				settings: {
					saveDataErrorExecution: 'all',
				},
			});

			const metadata = {
				testRunId: 'test-run-id',
				userId: 'user-id',
			};

			// Call the method
			await (testRunnerService as any).runDatasetTrigger(workflow, metadata);

			// Verify workflowRunner.run was called
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);

			// Get the argument passed to workflowRunner.run
			const runCallArg = workflowRunner.run.mock.calls[0][0];

			// Verify it has the correct structure
			expect(runCallArg).toHaveProperty('destinationNode', {
				nodeName: triggerNodeName,
				mode: 'inclusive',
			});
			expect(runCallArg).toHaveProperty('executionMode', 'manual');
			expect(runCallArg).toHaveProperty('workflowData.settings.saveManualExecutions', false);
			expect(runCallArg).toHaveProperty('workflowData.settings.saveDataErrorExecution', 'none');
			expect(runCallArg).toHaveProperty('workflowData.settings.saveDataSuccessExecution', 'none');
			expect(runCallArg).toHaveProperty('workflowData.settings.saveExecutionProgress', false);
			expect(runCallArg).toHaveProperty('userId', metadata.userId);

			expect(runCallArg).toHaveProperty('executionData.executionData.nodeExecutionStack');
			const nodeExecutionStack = runCallArg.executionData?.executionData?.nodeExecutionStack;
			expect(nodeExecutionStack).toBeInstanceOf(Array);
			expect(nodeExecutionStack).toHaveLength(1);
			expect(nodeExecutionStack?.[0]).toHaveProperty('node.name', triggerNodeName);
			expect(nodeExecutionStack?.[0]).toHaveProperty('node.forceCustomOperation', {
				resource: 'dataset',
				operation: 'getRows',
			});
			expect(nodeExecutionStack?.[0]).toHaveProperty('data.main[0][0].json', {});
			expect(runCallArg).toHaveProperty('workflowData.nodes[0].forceCustomOperation', {
				resource: 'dataset',
				operation: 'getRows',
			});
			expect(runCallArg).toHaveProperty('forceFullExecutionData', true);
		});

		test('should call workflowRunner.run with correct data in queue execution mode', async () => {
			const queueModeConfig = mockInstance(ExecutionsConfig, { mode: 'queue' });
			const testRunnerService = new TestRunnerService(
				logger,
				telemetry,
				workflowRepository,
				workflowRunner,
				activeExecutions,
				testRunRepository,
				testCaseExecutionRepository,
				errorReporter,
				queueModeConfig,
				mock(),
				publisher,
				instanceSettings,
				concurrencyControlService,
				buildLicenseMock(),
				workflowHistoryService,
				evaluationCollectionRepository,
				evaluationConfigRepository,
				workflowCompiler,
				ownershipService,
				txRunner,
				langfuseReporter,
			);

			// Create workflow with a trigger node
			const triggerNodeName = 'Dataset Trigger';
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: triggerNodeName,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				settings: {
					saveDataErrorExecution: 'all',
				},
			});

			const metadata = {
				testRunId: 'test-run-id',
				userId: 'user-id',
			};

			// Call the method
			await (testRunnerService as any).runDatasetTrigger(workflow, metadata);

			// Verify workflowRunner.run was called
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);

			// Get the argument passed to workflowRunner.run
			const runCallArg = workflowRunner.run.mock.calls[0][0];

			// Verify it has the correct structure
			expect(runCallArg).toHaveProperty('destinationNode', {
				nodeName: triggerNodeName,
				mode: 'inclusive',
			});
			expect(runCallArg).toHaveProperty('executionMode', 'manual');
			expect(runCallArg).toHaveProperty('workflowData.settings.saveManualExecutions', false);
			expect(runCallArg).toHaveProperty('workflowData.settings.saveDataErrorExecution', 'none');
			expect(runCallArg).toHaveProperty('workflowData.settings.saveDataSuccessExecution', 'none');
			expect(runCallArg).toHaveProperty('workflowData.settings.saveExecutionProgress', false);
			expect(runCallArg).toHaveProperty('userId', metadata.userId);

			// In queue mode, executionData.executionData should not exist
			expect(runCallArg).not.toHaveProperty('executionData.executionData');
			expect(runCallArg).not.toHaveProperty('executionData.executionData.nodeExecutionStack');

			// But executionData itself should still exist with startData and manualData
			expect(runCallArg).toHaveProperty('executionData');
			expect(runCallArg.executionData).toBeDefined();
			expect(runCallArg).toHaveProperty('executionData.startData.destinationNode', {
				nodeName: triggerNodeName,
				mode: 'inclusive',
			});
			expect(runCallArg).toHaveProperty('executionData.manualData.userId', metadata.userId);
			expect(runCallArg).toHaveProperty(
				'executionData.manualData.triggerToStartFrom.name',
				triggerNodeName,
			);

			expect(runCallArg).toHaveProperty('workflowData.nodes[0].forceCustomOperation', {
				resource: 'dataset',
				operation: 'getRows',
			});
			expect(runCallArg).toHaveProperty('forceFullExecutionData', true);
		});

		test('should wait for execution to finish and return result', async () => {
			// Create workflow with a trigger node
			const triggerNodeName = 'Dataset Trigger';
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: triggerNodeName,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			const metadata = {
				testRunId: 'test-run-id',
				userId: 'user-id',
			};

			// Setup mock for execution ID and result
			const mockExecutionId = 'dataset-execution-id';
			const mockExecutionResult = mock<IRun>({
				data: {
					resultData: {
						runData: {
							[triggerNodeName]: [
								{
									data: {
										main: [[{ json: { test: 'data1' } }, { json: { test: 'data2' } }]],
									},
								},
							],
						},
					},
				},
			});

			workflowRunner.run.mockResolvedValue(mockExecutionId);
			activeExecutions.getPostExecutePromise.mockResolvedValue(mockExecutionResult);

			// Call the method
			const result = await (testRunnerService as any).runDatasetTrigger(workflow, metadata);

			// Verify the execution was waited for
			expect(activeExecutions.getPostExecutePromise).toHaveBeenCalledWith(mockExecutionId);

			// Verify the result is correct
			expect(result).toEqual(mockExecutionResult);
		});
	});

	describe('runTestCase', () => {
		beforeEach(() => {
			// Setup mock execution response
			const mockExecutionId = 'mock-execution-id';
			const mockExecutionData = mock<IRun>({
				data: {
					resultData: {
						runData: {},
					},
				},
			});

			// Setup workflowRunner mock
			workflowRunner.run.mockResolvedValue(mockExecutionId);

			// Setup activeExecutions mock
			activeExecutions.getPostExecutePromise.mockResolvedValue(mockExecutionData);
		});

		test('should return undefined if abortSignal is aborted', async () => {
			// Create an aborted signal
			const abortController = new AbortController();
			abortController.abort();

			// Create test data
			const workflow = mock<IWorkflowBase>({
				nodes: [],
				connections: {},
			});

			const metadata = {
				testRunId: 'test-run-id',
				userId: 'user-id',
			};

			const testCase = { json: { id: 1, name: 'Test 1' } };

			// Call the method
			const result = await (testRunnerService as any).runTestCase(
				workflow,
				metadata,
				testCase,
				abortController.signal,
			);

			// Verify results
			expect(result).toBeUndefined();
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		test('should call workflowRunner.run with correct data', async () => {
			// Setup test data
			const triggerNodeName = 'TriggerNode';
			const workflow = mock<IWorkflowBase>({
				id: 'workflow-id',
				name: 'Test Workflow',
				nodes: [
					{
						id: 'node1',
						name: triggerNodeName,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			const metadata = {
				testRunId: 'test-run-id',
				userId: 'user-id',
			};

			const testCase = { json: { id: 1, name: 'Test 1' } };
			const abortController = new AbortController();

			// Call the method
			await (testRunnerService as any).runTestCase(
				workflow,
				metadata,
				testCase,
				abortController.signal,
			);

			// Verify workflowRunner.run was called with the correct data
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);

			const runCallArg = workflowRunner.run.mock.calls[0][0];

			// Verify the expected structure
			expect(runCallArg).toEqual(
				expect.objectContaining({
					executionMode: 'evaluation',
					pinData: {
						[triggerNodeName]: [testCase],
					},
					workflowData: {
						...workflow,
						settings: {
							...workflow.settings,
							saveManualExecutions: true,
							saveDataErrorExecution: 'all',
							saveDataSuccessExecution: 'all',
							saveExecutionProgress: false,
						},
					},
					userId: metadata.userId,
					forceFullExecutionData: true,
					evaluationRunId: metadata.testRunId,
					triggerToStartFrom: {
						name: triggerNodeName,
					},
				}),
			);
		});

		test('should register abort event listener and return execution results', async () => {
			// Setup test data
			const triggerNodeName = 'TriggerNode';
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: triggerNodeName,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			const metadata = {
				testRunId: 'test-run-id',
				userId: 'user-id',
			};

			const testCase = { json: { id: 1, name: 'Test 1' } };
			const abortController = new AbortController();

			// Mock addEventListener on AbortSignal
			const mockAddEventListener = vi.fn();
			const originalAddEventListener = abortController.signal.addEventListener;
			abortController.signal.addEventListener = mockAddEventListener;

			try {
				// Call the method
				const result = await (testRunnerService as any).runTestCase(
					workflow,
					metadata,
					testCase,
					abortController.signal,
				);

				// Verify addEventListener was called
				expect(mockAddEventListener).toHaveBeenCalledTimes(1);
				expect(mockAddEventListener.mock.calls[0][0]).toBe('abort');

				// Verify the expected result structure
				expect(result).toHaveProperty('executionData');
				expect(result.executionData?.data).toBeDefined();
				expect(result).toHaveProperty('executionId');
				expect(result.executionId).toEqual(expect.any(String));
			} finally {
				// Restore original method
				abortController.signal.addEventListener = originalAddEventListener;
			}
		});

		describe('runTestCase - Queue Mode', () => {
			let testRunnerService: TestRunnerService;

			beforeEach(() => {
				const queueModeConfig = mockInstance(ExecutionsConfig, { mode: 'queue' });
				testRunnerService = new TestRunnerService(
					logger,
					telemetry,
					workflowRepository,
					workflowRunner,
					activeExecutions,
					testRunRepository,
					testCaseExecutionRepository,
					errorReporter,
					queueModeConfig,
					mock(),
					publisher,
					instanceSettings,
					concurrencyControlService,
					buildLicenseMock(),
					workflowHistoryService,
					evaluationCollectionRepository,
					evaluationConfigRepository,
					workflowCompiler,
					ownershipService,
					txRunner,
					langfuseReporter,
				);
			});

			test('should call workflowRunner.run with correct data in queue mode', async () => {
				// Setup test data
				const triggerNodeName = 'TriggerNode';
				const workflow = mock<IWorkflowBase>({
					id: 'workflow-id',
					name: 'Test Workflow',
					nodes: [
						{
							id: 'node1',
							name: triggerNodeName,
							type: EVALUATION_TRIGGER_NODE_TYPE,
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
							forceCustomOperation: undefined,
						},
					],
					connections: {},
				});

				const metadata = {
					testRunId: 'test-run-id',
					userId: 'user-id',
				};

				const testCase = { json: { id: 1, name: 'Test 1' } };
				const abortController = new AbortController();

				// Call the method
				await (testRunnerService as any).runTestCase(
					workflow,
					metadata,
					testCase,
					abortController.signal,
				);

				// Verify workflowRunner.run was called with the correct data
				expect(workflowRunner.run).toHaveBeenCalledTimes(1);

				const runCallArg = workflowRunner.run.mock.calls[0][0];

				// Verify the expected structure for queue mode
				expect(runCallArg).toEqual(
					expect.objectContaining({
						executionMode: 'evaluation',
						forceFullExecutionData: true,
						pinData: {
							[triggerNodeName]: [testCase],
						},
						workflowData: {
							...workflow,
							settings: {
								...workflow.settings,
								saveManualExecutions: true,
								saveDataErrorExecution: 'all',
								saveDataSuccessExecution: 'all',
								saveExecutionProgress: false,
							},
						},
						userId: metadata.userId,
						evaluationRunId: metadata.testRunId,
						triggerToStartFrom: {
							name: triggerNodeName,
						},
						executionData: {
							...createRunExecutionData({
								executionData: null,
								resultData: {
									pinData: {
										[triggerNodeName]: [testCase],
									},
									runData: {},
								},
								manualData: {
									userId: metadata.userId,
									evaluationRunId: metadata.testRunId,
									triggerToStartFrom: {
										name: triggerNodeName,
									},
								},
							}),
							resumeToken: expect.any(String),
						},
					}),
				);
			});
		});
	});

	describe('validateEvaluationTriggerNode', () => {
		const triggerWorkflow = (
			parameters: Record<string, unknown>,
			extra: { credentials?: Record<string, unknown> } = {},
		) =>
			({
				nodes: [
					{
						id: 'trigger',
						name: 'Dataset Trigger',
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 4.7,
						position: [0, 0],
						parameters,
						credentials: extra.credentials,
					},
				],
				connections: {},
			}) as unknown as IWorkflowBase;

		const expectNotConfigured = (workflow: IWorkflowBase) => {
			try {
				(testRunnerService as any).validateEvaluationTriggerNode(workflow);
				expect.unreachable('should have thrown');
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('EVALUATION_TRIGGER_NOT_CONFIGURED');
			}
		};

		const rlc = (value: string) => ({ __rl: true, mode: 'list', value });

		describe('dataTable', () => {
			it('passes when a data table is selected', () => {
				const workflow = triggerWorkflow({ source: 'dataTable', dataTableId: rlc('dt-1') });
				expect(() =>
					(testRunnerService as any).validateEvaluationTriggerNode(workflow),
				).not.toThrow();
			});

			it('throws when no data table is selected', () => {
				expectNotConfigured(triggerWorkflow({ source: 'dataTable', dataTableId: rlc('') }));
			});
		});

		describe('googleSheets', () => {
			const sheetsParameters = {
				source: 'googleSheets',
				documentId: rlc('doc-1'),
				sheetName: rlc('sheet-1'),
			};

			it('passes with credentials, document and sheet', () => {
				const workflow = triggerWorkflow(sheetsParameters, {
					credentials: { googleSheetsOAuth2Api: { id: '1', name: 'Google' } },
				});
				expect(() =>
					(testRunnerService as any).validateEvaluationTriggerNode(workflow),
				).not.toThrow();
			});

			it('throws without credentials', () => {
				expectNotConfigured(triggerWorkflow(sheetsParameters));
			});

			it('throws without a sheet', () => {
				expectNotConfigured(
					triggerWorkflow(
						{ ...sheetsParameters, sheetName: rlc('') },
						{ credentials: { googleSheetsOAuth2Api: { id: '1', name: 'Google' } } },
					),
				);
			});
		});

		describe('langfuse', () => {
			const langfuseCredentials = { langfuseApi: { id: '1', name: 'Langfuse' } };

			it('passes with the langfuseApi credential and a dataset', () => {
				const workflow = triggerWorkflow(
					{ source: 'langfuse', langfuseDataset: rlc('my-dataset') },
					{ credentials: langfuseCredentials },
				);
				expect(() =>
					(testRunnerService as any).validateEvaluationTriggerNode(workflow),
				).not.toThrow();
			});

			it('throws without credentials', () => {
				expectNotConfigured(
					triggerWorkflow({ source: 'langfuse', langfuseDataset: rlc('my-dataset') }),
				);
			});

			it('throws when only another credential is set', () => {
				expectNotConfigured(
					triggerWorkflow(
						{ source: 'langfuse', langfuseDataset: rlc('my-dataset') },
						{ credentials: { googleSheetsOAuth2Api: { id: '1', name: 'Google' } } },
					),
				);
			});

			it('throws when the dataset is empty', () => {
				expectNotConfigured(
					triggerWorkflow(
						{ source: 'langfuse', langfuseDataset: rlc('') },
						{ credentials: langfuseCredentials },
					),
				);
			});

			it('throws when the dataset is missing', () => {
				expectNotConfigured(
					triggerWorkflow({ source: 'langfuse' }, { credentials: langfuseCredentials }),
				);
			});
		});
	});

	describe('validateSetMetricsNodes', () => {
		it('should pass when metrics nodes are properly configured', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Metrics',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: {
								assignments: [
									{
										id: '1',
										name: 'accuracy',
										value: 0.95,
									},
									{
										id: '2',
										name: 'precision',
										value: 0.87,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			}).not.toThrow();
		});

		it('should throw SET_METRICS_NODE_NOT_FOUND when no metrics nodes exist', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Regular Node',
						type: 'n8n-nodes-base.noOp',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_METRICS_NODE_NOT_FOUND');
			}
		});

		it('should throw SET_METRICS_NODE_NOT_CONFIGURED when metrics node has no parameters', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Metrics',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: undefined,
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_METRICS_NODE_NOT_CONFIGURED');
				expect(error.extra).toEqual({ node_name: 'Set Metrics' });
			}
		});

		it('should throw SET_METRICS_NODE_NOT_CONFIGURED when metrics node has empty assignments', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Metrics',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: {
								assignments: [],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_METRICS_NODE_NOT_CONFIGURED');
				expect(error.extra).toEqual({ node_name: 'Set Metrics' });
			}
		});

		it('should throw SET_METRICS_NODE_NOT_CONFIGURED when assignment has no name', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Metrics',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: {
								assignments: [
									{
										id: '1',
										name: '',
										value: 0.95,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_METRICS_NODE_NOT_CONFIGURED');
				expect(error.extra).toEqual({ node_name: 'Set Metrics' });
			}
		});

		it('should throw SET_METRICS_NODE_NOT_FOUND when metrics node is disabled', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Metrics',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						disabled: true,
						parameters: {
							operation: 'setMetrics',
							metrics: {
								assignments: [
									{
										id: '1',
										name: 'assignment1',
										value: 0.95,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_METRICS_NODE_NOT_FOUND');
				expect(error.extra).toEqual({});
			}
		});

		it('should throw SET_METRICS_NODE_NOT_CONFIGURED when assignment has null value', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Metrics',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: {
								assignments: [
									{
										id: '1',
										name: 'accuracy',
										value: null,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_METRICS_NODE_NOT_CONFIGURED');
				expect(error.extra).toEqual({ node_name: 'Set Metrics' });
			}
		});

		it('should validate multiple metrics nodes successfully', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Metrics 1',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: {
								assignments: [
									{
										id: '1',
										name: 'accuracy',
										value: 0.95,
									},
								],
							},
						},
					},
					{
						id: 'node2',
						name: 'Set Metrics 2',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [100, 0],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: {
								assignments: [
									{
										id: '2',
										name: 'precision',
										value: 0.87,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetMetricsNodes(workflow);
			}).not.toThrow();
		});

		describe('Version-based validation', () => {
			it('should pass for version < 4.7 with valid custom metrics (no metric parameter needed)', () => {
				const workflow = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'node1',
							name: 'Set Metrics',
							type: EVALUATION_NODE_TYPE,
							typeVersion: 4.6,
							position: [0, 0],
							parameters: {
								operation: 'setMetrics',
								// No metric parameter - this is expected for versions < 4.7
								metrics: {
									assignments: [
										{
											id: '1',
											name: 'accuracy',
											value: 0.95,
										},
									],
								},
							},
						},
					],
					connections: {},
				});

				expect(() => {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				}).not.toThrow();
			});

			it('should fail for version < 4.7 with invalid custom metrics configuration', () => {
				const workflow = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'node1',
							name: 'Set Metrics',
							type: EVALUATION_NODE_TYPE,
							typeVersion: 4.6,
							position: [0, 0],
							parameters: {
								operation: 'setMetrics',
								// No metric parameter - this is expected for versions < 4.7
								metrics: {
									assignments: [], // Empty assignments should fail
								},
							},
						},
					],
					connections: {},
				});

				expect(() => {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				}).toThrow(TestRunError);

				try {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				} catch (error) {
					expect(error).toBeInstanceOf(TestRunError);
					expect(error.code).toBe('SET_METRICS_NODE_NOT_CONFIGURED');
					expect(error.extra).toEqual({ node_name: 'Set Metrics' });
				}
			});

			it('should pass for version >= 4.7 with missing metric parameter (uses default correctness) when model connected', () => {
				const workflow = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'model1',
							name: 'OpenAI Model',
							type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
						{
							id: 'node1',
							name: 'Set Metrics',
							type: EVALUATION_NODE_TYPE,
							typeVersion: 4.7,
							position: [100, 0],
							parameters: {
								operation: 'setMetrics',
								// metric parameter is undefined, which means it uses the default value 'correctness'
								// This should pass since correctness is valid and has model connected
							},
						},
					],
					connections: {
						'OpenAI Model': {
							[NodeConnectionTypes.AiLanguageModel]: [
								[{ node: 'Set Metrics', type: 'ai_languageModel', index: 0 }],
							],
						},
					},
				});

				// Missing metric parameter - this should pass for versions >= 4.7 since it defaults to 'correctness' and has model
				workflow.nodes[1].parameters.metric = undefined;

				expect(() => {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				}).not.toThrow();
			});

			it('should pass for version >= 4.7 with valid customMetrics configuration', () => {
				const workflow = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'node1',
							name: 'Set Metrics',
							type: EVALUATION_NODE_TYPE,
							typeVersion: 4.7,
							position: [0, 0],
							parameters: {
								operation: 'setMetrics',
								metric: 'customMetrics',
								metrics: {
									assignments: [
										{
											id: '1',
											name: 'accuracy',
											value: 0.95,
										},
									],
								},
							},
						},
					],
					connections: {},
				});

				expect(() => {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				}).not.toThrow();
			});

			it('should pass for version >= 4.7 with non-AI metric (no model connection needed)', () => {
				const workflow = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'node1',
							name: 'Set Metrics',
							type: EVALUATION_NODE_TYPE,
							typeVersion: 4.7,
							position: [0, 0],
							parameters: {
								operation: 'setMetrics',
								metric: 'stringSimilarity',
								// Non-AI metrics don't need model connection
							},
						},
					],
					connections: {},
				});

				expect(() => {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				}).not.toThrow();
			});

			it('should fail for version >= 4.7 with customMetrics but invalid metrics configuration', () => {
				const workflow = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'node1',
							name: 'Set Metrics',
							type: EVALUATION_NODE_TYPE,
							typeVersion: 4.7,
							position: [0, 0],
							parameters: {
								operation: 'setMetrics',
								metric: 'customMetrics',
								metrics: {
									assignments: [], // Empty assignments should fail
								},
							},
						},
					],
					connections: {},
				});

				expect(() => {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				}).toThrow(TestRunError);

				try {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				} catch (error) {
					expect(error).toBeInstanceOf(TestRunError);
					expect(error.code).toBe('SET_METRICS_NODE_NOT_CONFIGURED');
					expect(error.extra).toEqual({ node_name: 'Set Metrics' });
				}
			});

			it('should handle mixed versions correctly', () => {
				const workflow = mock<IWorkflowBase>({
					nodes: [
						{
							id: 'model1',
							name: 'OpenAI Model',
							type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
						{
							id: 'node1',
							name: 'Set Metrics Old',
							type: EVALUATION_NODE_TYPE,
							typeVersion: 4.6,
							position: [100, 0],
							parameters: {
								operation: 'setMetrics',
								// No metric parameter for old version
								metrics: {
									assignments: [
										{
											id: '1',
											name: 'accuracy',
											value: 0.95,
										},
									],
								},
							},
						},
						{
							id: 'node2',
							name: 'Set Metrics New',
							type: EVALUATION_NODE_TYPE,
							typeVersion: 4.7,
							position: [200, 0],
							parameters: {
								operation: 'setMetrics',
								metric: 'correctness',
								// Correctness needs model connection for version 4.7+
							},
						},
					],
					connections: {
						'OpenAI Model': {
							[NodeConnectionTypes.AiLanguageModel]: [
								[{ node: 'Set Metrics New', type: 'ai_languageModel', index: 0 }],
							],
						},
					},
				});

				expect(() => {
					(testRunnerService as any).validateSetMetricsNodes(workflow);
				}).not.toThrow();
			});

			describe('Model connection validation', () => {
				it('should pass when correctness metric has model connected', () => {
					const workflow = mock<IWorkflowBase>({
						nodes: [
							{
								id: 'model1',
								name: 'OpenAI Model',
								type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
								typeVersion: 1,
								position: [0, 0],
								parameters: {},
							},
							{
								id: 'metrics1',
								name: 'Set Metrics',
								type: EVALUATION_NODE_TYPE,
								typeVersion: 4.7,
								position: [100, 0],
								parameters: {
									operation: 'setMetrics',
									metric: 'correctness',
								},
							},
						],
						connections: {
							'OpenAI Model': {
								[NodeConnectionTypes.AiLanguageModel]: [
									[{ node: 'Set Metrics', type: 'ai_languageModel', index: 0 }],
								],
							},
						},
					});

					expect(() => {
						(testRunnerService as any).validateSetMetricsNodes(workflow);
					}).not.toThrow();
				});

				it('should fail when correctness metric has no model connected', () => {
					const workflow = mock<IWorkflowBase>({
						nodes: [
							{
								id: 'metrics1',
								name: 'Set Metrics',
								type: EVALUATION_NODE_TYPE,
								typeVersion: 4.7,
								position: [0, 0],
								parameters: {
									operation: 'setMetrics',
									metric: 'correctness',
								},
							},
						],
						connections: {},
					});

					expect(() => {
						(testRunnerService as any).validateSetMetricsNodes(workflow);
					}).toThrow(TestRunError);
				});

				it('should pass when helpfulness metric has model connected', () => {
					const workflow = mock<IWorkflowBase>({
						nodes: [
							{
								id: 'model1',
								name: 'OpenAI Model',
								type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
								typeVersion: 1,
								position: [0, 0],
								parameters: {},
							},
							{
								id: 'metrics1',
								name: 'Set Metrics',
								type: EVALUATION_NODE_TYPE,
								typeVersion: 4.7,
								position: [100, 0],
								parameters: {
									operation: 'setMetrics',
									metric: 'helpfulness',
								},
							},
						],
						connections: {
							'OpenAI Model': {
								[NodeConnectionTypes.AiLanguageModel]: [
									[{ node: 'Set Metrics', type: 'ai_languageModel', index: 0 }],
								],
							},
						},
					});

					expect(() => {
						(testRunnerService as any).validateSetMetricsNodes(workflow);
					}).not.toThrow();
				});

				it('should fail when helpfulness metric has no model connected', () => {
					const workflow = mock<IWorkflowBase>({
						nodes: [
							{
								id: 'metrics1',
								name: 'Set Metrics',
								type: EVALUATION_NODE_TYPE,
								typeVersion: 4.7,
								position: [0, 0],
								parameters: {
									operation: 'setMetrics',
									metric: 'helpfulness',
								},
							},
						],
						connections: {},
					});

					expect(() => {
						(testRunnerService as any).validateSetMetricsNodes(workflow);
					}).toThrow(TestRunError);
				});

				it('should fail when default correctness metric (undefined) has no model connected', () => {
					const workflow = mock<IWorkflowBase>({
						nodes: [
							{
								id: 'metrics1',
								name: 'Set Metrics',
								type: EVALUATION_NODE_TYPE,
								typeVersion: 4.7,
								position: [0, 0],
								parameters: {
									operation: 'setMetrics',
									metric: undefined, // explicitly set to undefined to test default behavior
								},
							},
						],
						connections: {},
					});

					expect(() => {
						(testRunnerService as any).validateSetMetricsNodes(workflow);
					}).toThrow(TestRunError);
				});

				it('should pass when non-AI metrics (customMetrics) have no model connected', () => {
					const workflow = mock<IWorkflowBase>({
						nodes: [
							{
								id: 'metrics1',
								name: 'Set Metrics',
								type: EVALUATION_NODE_TYPE,
								typeVersion: 4.7,
								position: [0, 0],
								parameters: {
									operation: 'setMetrics',
									metric: 'customMetrics',
									metrics: {
										assignments: [
											{
												id: '1',
												name: 'accuracy',
												value: 0.95,
											},
										],
									},
								},
							},
						],
						connections: {},
					});

					expect(() => {
						(testRunnerService as any).validateSetMetricsNodes(workflow);
					}).not.toThrow();
				});

				it('should pass when stringSimilarity metric has no model connected', () => {
					const workflow = mock<IWorkflowBase>({
						nodes: [
							{
								id: 'metrics1',
								name: 'Set Metrics',
								type: EVALUATION_NODE_TYPE,
								typeVersion: 4.7,
								position: [0, 0],
								parameters: {
									operation: 'setMetrics',
									metric: 'stringSimilarity',
								},
							},
						],
						connections: {},
					});

					expect(() => {
						(testRunnerService as any).validateSetMetricsNodes(workflow);
					}).not.toThrow();
				});
			});
		});
	});

	describe('validateSetOutputsNodes', () => {
		it('should pass when outputs nodes are properly configured', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Outputs',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setOutputs',
							outputs: {
								assignments: [
									{
										id: '1',
										name: 'result',
										value: 'success',
									},
									{
										id: '2',
										name: 'score',
										value: 95,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			}).not.toThrow();
		});

		it('should pass when operation is default (undefined)', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Outputs',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: undefined,
							outputs: {
								assignments: [
									{
										id: '1',
										name: 'result',
										value: 'success',
									},
									{
										id: '2',
										name: 'score',
										value: 95,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			}).not.toThrow();
		});

		it('should throw SET_OUTPUTS_NODE_NOT_CONFIGURED when outputs node has no parameters', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Outputs',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setOutputs',
							outputs: undefined,
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_OUTPUTS_NODE_NOT_CONFIGURED');
				expect(error.extra).toEqual({ node_name: 'Set Outputs' });
			}
		});

		it('should throw SET_OUTPUTS_NODE_NOT_CONFIGURED when outputs node has empty assignments', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Outputs',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setOutputs',
							outputs: {
								assignments: [],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_OUTPUTS_NODE_NOT_CONFIGURED');
				expect(error.extra).toEqual({ node_name: 'Set Outputs' });
			}
		});

		it('should throw SET_OUTPUTS_NODE_NOT_CONFIGURED when assignment has no name', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Outputs',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setOutputs',
							outputs: {
								assignments: [
									{
										id: '1',
										name: '',
										value: 'result',
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_OUTPUTS_NODE_NOT_CONFIGURED');
				expect(error.extra).toEqual({ node_name: 'Set Outputs' });
			}
		});

		it('should throw SET_OUTPUTS_NODE_NOT_CONFIGURED when assignment has null value', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Outputs',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setOutputs',
							outputs: {
								assignments: [
									{
										id: '1',
										name: 'result',
										value: null,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			}).toThrow(TestRunError);

			try {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			} catch (error) {
				expect(error).toBeInstanceOf(TestRunError);
				expect(error.code).toBe('SET_OUTPUTS_NODE_NOT_CONFIGURED');
				expect(error.extra).toEqual({ node_name: 'Set Outputs' });
			}
		});

		it('should validate multiple outputs nodes successfully', () => {
			const workflow = mock<IWorkflowBase>({
				nodes: [
					{
						id: 'node1',
						name: 'Set Outputs 1',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {
							operation: 'setOutputs',
							outputs: {
								assignments: [
									{
										id: '1',
										name: 'result',
										value: 'success',
									},
								],
							},
						},
					},
					{
						id: 'node2',
						name: 'Set Outputs 2',
						type: EVALUATION_NODE_TYPE,
						typeVersion: 1,
						position: [100, 0],
						parameters: {
							operation: 'setOutputs',
							outputs: {
								assignments: [
									{
										id: '2',
										name: 'score',
										value: 95,
									},
								],
							},
						},
					},
				],
				connections: {},
			});

			expect(() => {
				(testRunnerService as any).validateSetOutputsNodes(workflow);
			}).not.toThrow();
		});
	});

	describe('runTest - parallel execution', () => {
		const TRIGGER_NODE_NAME = 'Dataset Trigger';
		const METRICS_NODE_NAME = 'Set Metrics';
		const USER = mock<{ id: string }>({ id: 'user-1' });
		const WORKFLOW_ID = 'wf-1';

		// Builds a minimal workflow that passes validateWorkflowConfiguration.
		// Using a plain object cast (not mock<IWorkflowBase>) so per-node
		// boolean fields like `disabled` read as undefined instead of being
		// auto-mocked as truthy functions by vitest-mock-extended's deep proxy.
		const buildWorkflow = (): IWorkflowBase =>
			({
				id: WORKFLOW_ID,
				name: 'Eval Workflow',
				active: false,
				nodes: [
					{
						id: 'trigger',
						name: TRIGGER_NODE_NAME,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 4.7,
						position: [0, 0] as [number, number],
						parameters: {
							source: 'dataTable',
							dataTableId: 'dt-1',
						},
					},
					{
						id: 'metrics',
						name: METRICS_NODE_NAME,
						type: EVALUATION_NODE_TYPE,
						typeVersion: 4.7,
						position: [200, 0] as [number, number],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: {
								assignments: [{ id: '1', name: 'score', value: 1 }],
							},
						},
					},
				],
				connections: {},
				settings: {},
			}) as unknown as IWorkflowBase;

		// Dataset-trigger execution result containing N test rows.
		const buildDatasetExecution = (rowCount: number): IRun =>
			({
				data: {
					resultData: {
						runData: {
							[TRIGGER_NODE_NAME]: [
								{
									data: {
										[NodeConnectionTypes.Main]: [
											Array.from({ length: rowCount }, (_, i) => ({
												json: { caseId: i, prompt: `prompt ${i}` },
											})),
										],
									},
								},
							],
						},
					},
				},
			}) as unknown as IRun;

		// Per-case execution result with a single user-defined metric.
		const buildCaseExecution = (score: number): IRun =>
			({
				data: {
					resultData: {
						runData: {
							[METRICS_NODE_NAME]: [
								{
									data: {
										[NodeConnectionTypes.Main]: [[{ json: { score } }]],
									},
								},
							],
						},
					},
				},
			}) as unknown as IRun;

		// Wires repository and runner mocks for an N-case happy-path runTest.
		// Returns a counter object the caller can read after `runTest` resolves.
		const setupHappyPathMocks = (caseCount: number) => {
			const workflow = buildWorkflow();
			workflowRepository.findById.mockResolvedValue(workflow as never);

			// Default: throttle resolves immediately (capacity always available).
			// Tests that exercise abort-during-throttle override this.
			concurrencyControlService.throttle.mockResolvedValue(undefined as never);

			testRunRepository.markAsRunning.mockResolvedValue(undefined as never);
			testRunRepository.markAsCompleted.mockResolvedValue(undefined as never);
			testRunRepository.markAsCancelled.mockResolvedValue(undefined as never);
			testRunRepository.clearInstanceTracking.mockResolvedValue(undefined as never);
			testRunRepository.isCancellationRequested.mockResolvedValue(false);
			testCaseExecutionRepository.createTestCaseExecution.mockResolvedValue(undefined as never);
			testCaseExecutionRepository.markAllPendingAsCancelled.mockResolvedValue(undefined as never);
			// Pre-seeds one pending row per index in `runIndices`; runner then claims
			// them via tryMarkCaseAsRunning. Synthetic ids stand in for real DB rows.
			testCaseExecutionRepository.createPendingBatch.mockImplementation(
				async (_runId, runIndices) =>
					runIndices.map((_, i) => ({ id: `seeded-case-${i}` }) as never),
			);
			testCaseExecutionRepository.tryMarkCaseAsRunning.mockResolvedValue(true);
			testCaseExecutionRepository.update.mockResolvedValue({ affected: 1 } as never);

			let runCallIndex = 0;
			const inFlightTracker = { inFlight: 0, max: 0, perCaseStarted: 0 };

			workflowRunner.run.mockImplementation(async () => {
				const id = runCallIndex === 0 ? 'dataset-exec' : `case-exec-${runCallIndex}`;
				runCallIndex++;
				return id;
			});

			activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
				if (executionId === 'dataset-exec') {
					return buildDatasetExecution(caseCount);
				}
				inFlightTracker.inFlight++;
				inFlightTracker.perCaseStarted++;
				inFlightTracker.max = Math.max(inFlightTracker.max, inFlightTracker.inFlight);
				// Yield to the event loop so other queued tasks observably overlap.
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlightTracker.inFlight--;
				const score = parseInt(executionId.replace('case-exec-', ''), 10) / 10;
				return buildCaseExecution(score);
			});

			return { workflow, inFlightTracker };
		};

		test('concurrency=1 runs cases sequentially (max in-flight = 1)', async () => {
			const { inFlightTracker } = setupHappyPathMocks(4);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

			expect(inFlightTracker.perCaseStarted).toBe(4);
			expect(inFlightTracker.max).toBe(1);
			// 1 dataset trigger + 4 test cases.
			expect(workflowRunner.run).toHaveBeenCalledTimes(5);
			expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
			expect(testRunRepository.markAsCancelled).not.toHaveBeenCalled();
		});

		test('concurrency=3 fans out cases in parallel (max in-flight > 1)', async () => {
			const { inFlightTracker } = setupHappyPathMocks(6);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 3);

			expect(inFlightTracker.perCaseStarted).toBe(6);
			expect(inFlightTracker.max).toBeGreaterThan(1);
			expect(inFlightTracker.max).toBeLessThanOrEqual(3);
			expect(workflowRunner.run).toHaveBeenCalledTimes(7);
			expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
		});

		test('concurrency clamped 1-10 defensively (above-bound input does not exceed cap)', async () => {
			const { inFlightTracker } = setupHappyPathMocks(12);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 99);

			expect(inFlightTracker.perCaseStarted).toBe(12);
			expect(inFlightTracker.max).toBeLessThanOrEqual(10);
		});

		test('aggregate metrics produce the same average regardless of concurrency', async () => {
			setupHappyPathMocks(5);
			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);
			const sequentialMetrics = testRunRepository.markAsCompleted.mock.calls[0][1];

			// `clearAllMocks` resets call history but not implementations. The
			// `createTestRun` stub is set in the outer `beforeEach`, so it needs
			// re-stubbing here. `setupHappyPathMocks` re-wires everything else.
			vi.clearAllMocks();
			testRunRepository.createTestRun.mockResolvedValue(mock<TestRun>({ id: 'test-run-id' }));
			setupHappyPathMocks(5);
			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 4);
			const parallelMetrics = testRunRepository.markAsCompleted.mock.calls[0][1];

			expect(Object.keys(parallelMetrics ?? {}).sort()).toEqual(
				Object.keys(sequentialMetrics ?? {}).sort(),
			);
			for (const key of Object.keys(sequentialMetrics ?? {})) {
				expect((parallelMetrics as Record<string, number>)[key]).toBeCloseTo(
					(sequentialMetrics as Record<string, number>)[key],
					15,
				);
			}
		});

		test('per-case error does not stop other cases from completing', async () => {
			setupHappyPathMocks(4);

			// Override per-case mock so case 2 throws.
			activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
				if (executionId === 'dataset-exec') {
					return buildDatasetExecution(4);
				}
				if (executionId === 'case-exec-2') {
					throw new Error('synthetic failure');
				}
				return buildCaseExecution(0.5);
			});

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 2);

			// 4 test-case executions attempted; 1 errored, 3 succeeded. Path C
			// updates pre-seeded rows in place rather than creating new rows.
			const updateCalls = testCaseExecutionRepository.update.mock.calls;
			const errorRows = updateCalls.filter(([, row]) => row.status === 'error');
			const successRows = updateCalls.filter(([, row]) => row.status === 'success');
			expect(errorRows).toHaveLength(1);
			expect(successRows).toHaveLength(3);
			expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
		});

		test('records executionId on a case that errors after running (so the UI can link to its execution)', async () => {
			setupHappyPathMocks(2);

			// Case 2's execution completes, but emits a non-numeric metric so
			// metric extraction throws INVALID_METRICS *after* the execution ran.
			// Its executionId must still be persisted on the error row.
			activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
				if (executionId === 'dataset-exec') {
					return buildDatasetExecution(2);
				}
				if (executionId === 'case-exec-2') {
					return {
						data: {
							resultData: {
								runData: {
									[METRICS_NODE_NAME]: [
										{
											data: {
												[NodeConnectionTypes.Main]: [[{ json: { score: 'not-a-number' } }]],
											},
										},
									],
								},
							},
						},
					} as unknown as IRun;
				}
				return buildCaseExecution(0.5);
			});

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 2);

			const invalidMetricRow = testCaseExecutionRepository.update.mock.calls.find(
				([, row]) => row.errorCode === TestCaseExecutionErrorCode.INVALID_METRICS,
			);
			expect(invalidMetricRow).toBeDefined();
			expect(invalidMetricRow?.[1].executionId).toBe('case-exec-2');
		});

		test('throttle is called once per case and release is called once per case', async () => {
			setupHappyPathMocks(4);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 2);

			expect(concurrencyControlService.throttle).toHaveBeenCalledTimes(4);
			expect(concurrencyControlService.release).toHaveBeenCalledTimes(4);
			expect(concurrencyControlService.throttle).toHaveBeenCalledWith({
				mode: 'evaluation',
				executionId: expect.stringContaining('test-run-id-case-'),
			});
			expect(concurrencyControlService.release).toHaveBeenCalledWith({ mode: 'evaluation' });
		});

		describe('Langfuse reporting', () => {
			const reporterRun = { testRunId: 'test-run-id' } as unknown as ReporterRun;

			const successUpdates = () =>
				testCaseExecutionRepository.update.mock.calls.filter(
					([, update]) => (update as { status?: string }).status === 'success',
				);

			test('starts before the cases, reports each persisted case and finishes after the run is completed', async () => {
				setupHappyPathMocks(3);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 2);

				expect(langfuseReporter.startRun).toHaveBeenCalledTimes(1);
				const [startParams] = langfuseReporter.startRun.mock.calls[0];
				expect(startParams.testRun.id).toBe('test-run-id');
				expect(startParams.workflow.id).toBe(WORKFLOW_ID);
				expect(startParams.triggerNode.name).toBe(TRIGGER_NODE_NAME);
				expect(startParams.userId).toBe('user-1');
				expect(startParams.testCases.map((c) => c.json.caseId)).toEqual([0, 1, 2]);

				expect(langfuseReporter.reportCase).toHaveBeenCalledTimes(3);
				const persisted = successUpdates();
				expect(persisted).toHaveLength(3);
				for (const [run, params] of langfuseReporter.reportCase.mock.calls) {
					expect(run).toBe(reporterRun);
					expect(params.status).toBe('success');
					const [, update] = persisted.find(([id]) => id === params.testCaseExecutionId) as [
						string,
						Record<string, unknown>,
					];
					expect(params.metrics).toBe(update.metrics);
					expect(params.inputs).toBe(update.inputs);
					expect(params.outputs).toBe(update.outputs);
					expect(params.runAt).toBe(update.runAt);
					expect(params.completedAt).toBe(update.completedAt);
					expect(params.executionId).toBe(update.executionId);
					expect(params.testCase.json.prompt).toBe(`prompt ${params.testCase.json.caseId}`);
					expect(params.executionData).toBeDefined();
				}

				expect(langfuseReporter.finishRun).toHaveBeenCalledTimes(1);
				const [finishedRun, finishParams] = langfuseReporter.finishRun.mock.calls[0];
				expect(finishedRun).toBe(reporterRun);
				expect(finishParams).toEqual({
					status: 'success',
					aggregatedMetrics: (testRunRepository.markAsCompleted.mock.calls[0] as unknown[])[1],
					totalCases: 3,
					successCases: 3,
				});

				const order = (fn: { mock: { invocationCallOrder: number[] } }, index = 0) =>
					fn.mock.invocationCallOrder[index];
				expect(order(langfuseReporter.startRun)).toBeLessThan(
					order(testCaseExecutionRepository.tryMarkCaseAsRunning),
				);
				expect(order(langfuseReporter.finishRun)).toBeGreaterThan(
					order(testRunRepository.markAsCompleted),
				);
			});

			test('reports failed cases with their error code and counts them as not successful', async () => {
				setupHappyPathMocks(2);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
					if (executionId === 'dataset-exec') return buildDatasetExecution(2);
					throw new Error('synthetic per-case failure');
				});

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(langfuseReporter.reportCase).toHaveBeenCalledTimes(2);
				for (const [, params] of langfuseReporter.reportCase.mock.calls) {
					expect(params.status).toBe('error');
					expect(params.errorCode).toBe(TestCaseExecutionErrorCode.UNKNOWN_ERROR);
					expect(params.inputs).toEqual(params.testCase.json);
				}
				expect(langfuseReporter.finishRun).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({ totalCases: 2, successCases: 0 }),
				);
			});

			test('reports a case whose execution errored', async () => {
				setupHappyPathMocks(1);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				const failedExecution = {
					data: { resultData: { runData: {}, error: new Error('boom') } },
				} as unknown as IRun;
				activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) =>
					executionId === 'dataset-exec' ? buildDatasetExecution(1) : failedExecution,
				);

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(langfuseReporter.reportCase).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({
						status: 'error',
						errorCode: TestCaseExecutionErrorCode.FAILED_TO_EXECUTE_WORKFLOW,
						executionData: failedExecution,
						metrics: {},
					}),
				);
			});

			test('does not report or finish when startRun opts out', async () => {
				setupHappyPathMocks(2);
				langfuseReporter.startRun.mockResolvedValue(undefined);

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(langfuseReporter.reportCase).not.toHaveBeenCalled();
				expect(langfuseReporter.finishRun).not.toHaveBeenCalled();
				expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
			});

			test('a reporter that throws everywhere does not change the run outcome', async () => {
				setupHappyPathMocks(3);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				langfuseReporter.reportCase.mockImplementation(() => {
					throw new Error('report boom');
				});
				langfuseReporter.finishRun.mockRejectedValue(new Error('finish boom'));

				await expect(
					testRunnerService.runTest(USER as never, WORKFLOW_ID, 2),
				).resolves.toBeUndefined();

				expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
				expect(testRunRepository.markAsError).not.toHaveBeenCalled();
				expect(successUpdates()).toHaveLength(3);
				expect(langfuseReporter.finishRun).toHaveBeenCalledTimes(1);
			});

			test('a startRun that rejects does not fail the run and disables reporting', async () => {
				setupHappyPathMocks(2);
				langfuseReporter.startRun.mockRejectedValue(new Error('start boom'));

				await expect(
					testRunnerService.runTest(USER as never, WORKFLOW_ID, 1),
				).resolves.toBeUndefined();

				expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
				expect(testRunRepository.markAsError).not.toHaveBeenCalled();
				expect(langfuseReporter.reportCase).not.toHaveBeenCalled();
				expect(langfuseReporter.finishRun).not.toHaveBeenCalled();
			});

			test('does not wait for case reports before scheduling the next case', async () => {
				setupHappyPathMocks(3);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				let releaseReports: () => void = () => {};
				const blockedReport = new Promise<void>((resolve) => (releaseReports = resolve));
				langfuseReporter.reportCase.mockImplementation((async () => await blockedReport) as never);

				const finished = testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				await vi.waitFor(() => expect(successUpdates()).toHaveLength(3));
				expect(langfuseReporter.reportCase).toHaveBeenCalledTimes(3);
				expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);

				releaseReports();
				await finished;
			});

			test('reports a case without metrics with NO_METRICS_COLLECTED', async () => {
				setupHappyPathMocks(1);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				const noMetricsExecution = {
					data: { resultData: { runData: {} } },
				} as unknown as IRun;
				activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) =>
					executionId === 'dataset-exec' ? buildDatasetExecution(1) : noMetricsExecution,
				);

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(langfuseReporter.reportCase).toHaveBeenCalledTimes(1);
				expect(langfuseReporter.reportCase).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({
						status: 'error',
						errorCode: TestCaseExecutionErrorCode.NO_METRICS_COLLECTED,
						executionData: noMetricsExecution,
						executionId: 'case-exec-1',
						metrics: {},
					}),
				);
				expect(langfuseReporter.finishRun).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({ totalCases: 1, successCases: 0 }),
				);
			});

			test('reports a TestCaseExecutionError with its own code', async () => {
				setupHappyPathMocks(1);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				const invalidMetricsExecution = {
					data: {
						resultData: {
							runData: {
								[METRICS_NODE_NAME]: [
									{ data: { [NodeConnectionTypes.Main]: [[{ json: { score: 'abc' } }]] } },
								],
							},
						},
					},
				} as unknown as IRun;
				activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) =>
					executionId === 'dataset-exec' ? buildDatasetExecution(1) : invalidMetricsExecution,
				);

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(langfuseReporter.reportCase).toHaveBeenCalledTimes(1);
				expect(langfuseReporter.reportCase).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({
						status: 'error',
						errorCode: TestCaseExecutionErrorCode.INVALID_METRICS,
						executionId: 'case-exec-1',
						executionData: invalidMetricsExecution,
					}),
				);
			});

			test('reports the execution data of a case that ran and then failed with an unknown error', async () => {
				setupHappyPathMocks(1);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				const caseExecution = buildCaseExecution(0.5);
				activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) =>
					executionId === 'dataset-exec' ? buildDatasetExecution(1) : caseExecution,
				);
				testCaseExecutionRepository.update.mockImplementationOnce(async () => {
					throw new Error('db boom');
				});

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(langfuseReporter.reportCase).toHaveBeenCalledTimes(1);
				expect(langfuseReporter.reportCase).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({
						status: 'error',
						errorCode: TestCaseExecutionErrorCode.UNKNOWN_ERROR,
						executionId: 'case-exec-1',
						executionData: caseExecution,
					}),
				);
			});

			test('passes no execution data when the failure happens before the case ran', async () => {
				setupHappyPathMocks(1);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
					if (executionId === 'dataset-exec') return buildDatasetExecution(1);
					throw new Error('run boom');
				});

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(langfuseReporter.reportCase).toHaveBeenCalledTimes(1);
				expect(langfuseReporter.reportCase).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({
						errorCode: TestCaseExecutionErrorCode.UNKNOWN_ERROR,
						executionData: undefined,
					}),
				);
			});

			test.each([
				['the execution throws a cancellation error', 'throw'],
				['the execution resolves with a cancellation error', 'resolve'],
			])('does not report or count a case cancelled mid-run when %s', async (_label, mode) => {
				setupHappyPathMocks(2);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
					if (executionId === 'dataset-exec') return buildDatasetExecution(2);
					(
						testRunnerService as unknown as { abortControllers: Map<string, AbortController> }
					).abortControllers
						.get('test-run-id')
						?.abort();
					const cancelled = new ManualExecutionCancelledError(executionId);
					if (mode === 'throw') throw cancelled;
					return { data: { resultData: { runData: {}, error: cancelled } } } as unknown as IRun;
				});

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(testRunRepository.markAsCancelled).toHaveBeenCalledTimes(1);
				expect(langfuseReporter.reportCase).not.toHaveBeenCalled();
				expect(langfuseReporter.finishRun).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({ status: 'cancelled', totalCases: 0, successCases: 0 }),
				);
			});

			test('a cancellation error without an abort is still reported as a failure', async () => {
				setupHappyPathMocks(1);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
					if (executionId === 'dataset-exec') return buildDatasetExecution(1);
					throw new ManualExecutionCancelledError(executionId);
				});

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(langfuseReporter.reportCase).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({ status: 'error' }),
				);
			});

			test.each([
				[
					'clearInstanceTracking',
					() =>
						testRunRepository.clearInstanceTracking.mockRejectedValue(new Error('cleanup boom')),
				],
				[
					'telemetry.track',
					() =>
						telemetry.track.mockImplementation((event) => {
							if (event === 'Test run finished') throw new Error('cleanup boom');
						}),
				],
			])('still finishes the reporter when %s throws', async (_label, breakCleanup) => {
				setupHappyPathMocks(2);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				breakCleanup();

				await expect(testRunnerService.runTest(USER as never, WORKFLOW_ID, 1)).rejects.toThrow(
					'cleanup boom',
				);

				expect(langfuseReporter.finishRun).toHaveBeenCalledTimes(1);
			});

			test('still finishes the reporter when the run fails after cases were reported', async () => {
				setupHappyPathMocks(2);
				langfuseReporter.startRun.mockResolvedValue(reporterRun);
				testRunRepository.markAsCompleted.mockRejectedValue(new Error('db down'));

				await expect(testRunnerService.runTest(USER as never, WORKFLOW_ID, 1)).rejects.toThrow(
					'db down',
				);

				expect(langfuseReporter.finishRun).toHaveBeenCalledWith(
					reporterRun,
					expect.objectContaining({ status: 'fail', totalCases: 2, successCases: 2 }),
				);
			});
		});

		test('release is called even when runTestCase throws', async () => {
			// `setupHappyPathMocks` wires the dataset-trigger execution; the
			// override below replaces only the per-case execution path so each
			// case throws. The `dataset-exec` branch is preserved manually here
			// to keep the dataset trigger intact.
			setupHappyPathMocks(3);

			activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
				if (executionId === 'dataset-exec') {
					return {
						data: {
							resultData: {
								runData: {
									[TRIGGER_NODE_NAME]: [
										{
											data: {
												[NodeConnectionTypes.Main]: [
													[{ json: { id: 0 } }, { json: { id: 1 } }, { json: { id: 2 } }],
												],
											},
										},
									],
								},
							},
						},
					} as unknown as IRun;
				}
				throw new Error('synthetic per-case failure');
			});

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 2);

			expect(concurrencyControlService.throttle).toHaveBeenCalledTimes(3);
			// release fires in the finally block — must run even though every
			// case threw.
			expect(concurrencyControlService.release).toHaveBeenCalledTimes(3);
		});

		test('telemetry payload includes concurrency, parallel_enabled, concurrency_limited_by_config, concurrency_limit_source', async () => {
			setupHappyPathMocks(2);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 4);

			const trackCalls = telemetry.track.mock.calls.filter(
				([eventName]) => eventName === 'Test run finished',
			);
			expect(trackCalls).toHaveLength(1);
			const payload = trackCalls[0][1] as Record<string, unknown>;
			expect(payload).toEqual(
				expect.objectContaining({
					concurrency: 4,
					parallel_enabled: true,
					concurrency_limited_by_config: false,
					// Env var not set in this test, so the resolver falls through
					// to the license-tier default — tagged as `tier`.
					concurrency_limit_source: 'tier',
				}),
			);
		});

		test('concurrency_limit_source reports `env` when N8N_CONCURRENCY_EVALUATION_LIMIT is set', async () => {
			setupHappyPathMocks(2);
			const originalEnv = process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
			process.env.N8N_CONCURRENCY_EVALUATION_LIMIT = '5';
			try {
				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 2);
				const payload = telemetry.track.mock.calls.find(
					([eventName]) => eventName === 'Test run finished',
				)?.[1] as Record<string, unknown>;
				expect(payload.concurrency_limit_source).toBe('env');
			} finally {
				if (originalEnv === undefined) delete process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
				else process.env.N8N_CONCURRENCY_EVALUATION_LIMIT = originalEnv;
			}
		});

		test('concurrency_limit_source reports `license` when env is unset and the license issues a quota', async () => {
			// Swap in a license that carries the per-customer quota
			// `quota:evaluations:concurrencyLimit`. Env is unset, so the
			// resolver's middle precedence branch fires.
			const licensedRunner = new TestRunnerService(
				logger,
				telemetry,
				workflowRepository,
				workflowRunner,
				activeExecutions,
				testRunRepository,
				testCaseExecutionRepository,
				errorReporter,
				executionsConfig,
				mock(),
				publisher,
				instanceSettings,
				concurrencyControlService,
				buildLicenseMock('Community', 4),
				workflowHistoryService,
				evaluationCollectionRepository,
				evaluationConfigRepository,
				workflowCompiler,
				ownershipService,
				txRunner,
				langfuseReporter,
			);
			setupHappyPathMocks(2);
			const originalEnv = process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
			delete process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
			try {
				await licensedRunner.runTest(USER as never, WORKFLOW_ID, 2);
				const payload = telemetry.track.mock.calls.find(
					([eventName]) => eventName === 'Test run finished',
				)?.[1] as Record<string, unknown>;
				expect(payload.concurrency_limit_source).toBe('license');
				// Community tier would otherwise have clamped requested
				// concurrency=2 to 1; the license-issued cap of 4 lets it
				// flow through unchanged.
				expect(payload.concurrency).toBe(2);
			} finally {
				if (originalEnv === undefined) delete process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
				else process.env.N8N_CONCURRENCY_EVALUATION_LIMIT = originalEnv;
			}
		});

		test('telemetry parallel_enabled is false for sequential runs', async () => {
			setupHappyPathMocks(2);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

			const trackCalls = telemetry.track.mock.calls.filter(
				([eventName]) => eventName === 'Test run finished',
			);
			expect(trackCalls).toHaveLength(1);
			const payload = trackCalls[0][1] as Record<string, unknown>;
			expect(payload).toEqual(
				expect.objectContaining({
					concurrency: 1,
					parallel_enabled: false,
					concurrency_limited_by_config: false,
				}),
			);
		});

		test('telemetry payload reports realised fan-out (cases_started, peak_in_flight)', async () => {
			const { inFlightTracker } = setupHappyPathMocks(6);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 3);

			const payload = telemetry.track.mock.calls.find(
				([eventName]) => eventName === 'Test run finished',
			)?.[1] as Record<string, unknown>;
			expect(payload.cases_started).toBe(6);
			// Should match what the test harness independently observed —
			// proves the telemetry stat is the same number a watcher would see.
			expect(payload.peak_in_flight).toBe(inFlightTracker.max);
			expect(payload.peak_in_flight).toBeGreaterThan(1);
			expect(payload.peak_in_flight).toBeLessThanOrEqual(3);
		});

		test('evaluationLimit clamps requested concurrency and flags concurrency_limited_by_config', async () => {
			const cappedConfig = mockInstance(ExecutionsConfig, {
				mode: 'regular',
				concurrency: { productionLimit: -1, evaluationLimit: 2 } as never,
			});
			const cappedService = new TestRunnerService(
				logger,
				telemetry,
				workflowRepository,
				workflowRunner,
				activeExecutions,
				testRunRepository,
				testCaseExecutionRepository,
				errorReporter,
				cappedConfig,
				mock(),
				publisher,
				instanceSettings,
				concurrencyControlService,
				buildLicenseMock(),
				workflowHistoryService,
				evaluationCollectionRepository,
				evaluationConfigRepository,
				workflowCompiler,
				ownershipService,
				txRunner,
				langfuseReporter,
			);

			const { inFlightTracker } = setupHappyPathMocks(6);

			// Env var explicitly set → resolver returns the parsed config value
			// (2) and ignores the tier default.
			const originalEnv = process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
			process.env.N8N_CONCURRENCY_EVALUATION_LIMIT = '2';
			try {
				await cappedService.runTest(USER as never, WORKFLOW_ID, 5);

				expect(inFlightTracker.max).toBeLessThanOrEqual(2);
				const payload = telemetry.track.mock.calls.find(
					([eventName]) => eventName === 'Test run finished',
				)?.[1] as Record<string, unknown>;
				expect(payload).toEqual(
					expect.objectContaining({
						concurrency: 2,
						parallel_enabled: true,
						concurrency_limited_by_config: true,
						concurrency_limit_source: 'env',
					}),
				);
			} finally {
				if (originalEnv === undefined) delete process.env.N8N_CONCURRENCY_EVALUATION_LIMIT;
				else process.env.N8N_CONCURRENCY_EVALUATION_LIMIT = originalEnv;
			}
		});

		test('abort during throttle wait evicts the queue entry and short-circuits without an UNKNOWN_ERROR row', async () => {
			setupHappyPathMocks(3);

			// Hold throttle indefinitely so all per-case tasks are stuck in the
			// queue when we fire the abort.
			concurrencyControlService.throttle.mockImplementation(
				async () =>
					await new Promise<void>(() => {
						/* never resolves */
					}),
			);

			// Kick off the run, then abort while cases are queued in throttle.
			const runPromise = testRunnerService.runTest(USER as never, WORKFLOW_ID, 3);
			await new Promise((resolve) => setTimeout(resolve, 5));

			// Reach into the service's abort controllers map and trip it.
			// `cancelTestRunLocally` is the path the public cancel API takes.
			const cancelled = (
				testRunnerService as never as {
					cancelTestRunLocally: (id: string) => boolean;
				}
			).cancelTestRunLocally('test-run-id');
			expect(cancelled).toBe(true);

			await runPromise;

			// Each queued case should have been evicted via remove().
			expect(concurrencyControlService.remove).toHaveBeenCalledWith({
				mode: 'evaluation',
				executionId: expect.stringContaining('test-run-id-case-'),
			});

			// And no test-case row should have been updated to an error state
			// for the evicted cases — they short-circuit before touching the
			// DB. The legacy path would have produced UNKNOWN_ERROR rows here.
			const errorRows = testCaseExecutionRepository.update.mock.calls.filter(
				([, row]) => row.errorCode === 'UNKNOWN_ERROR',
			);
			expect(errorRows).toHaveLength(0);

			// Run is marked cancelled (inside the runner's transaction), not completed.
			expect(testRunRepository.markAsCancelled).toHaveBeenCalledWith(
				'test-run-id',
				expect.objectContaining(TRX_CTX),
			);
			expect(testCaseExecutionRepository.markAllPendingAsCancelled).toHaveBeenCalledWith(
				'test-run-id',
				expect.objectContaining(TRX_CTX),
			);
			expect(testRunRepository.markAsCompleted).not.toHaveBeenCalled();
		});

		test('multi-main DB cancel flag flipped mid-run aborts the controller', async () => {
			const multiMainInstance = mock<InstanceSettings>({
				hostId: 'main-a',
				isMultiMain: true,
			});
			const multiMainService = new TestRunnerService(
				logger,
				telemetry,
				workflowRepository,
				workflowRunner,
				activeExecutions,
				testRunRepository,
				testCaseExecutionRepository,
				errorReporter,
				executionsConfig,
				mock(),
				publisher,
				multiMainInstance,
				concurrencyControlService,
				buildLicenseMock(),
				workflowHistoryService,
				evaluationCollectionRepository,
				evaluationConfigRepository,
				workflowCompiler,
				ownershipService,
				txRunner,
				langfuseReporter,
			);

			setupHappyPathMocks(4);

			// Flip the cancellation flag after the first case sees it as false.
			let pollCount = 0;
			testRunRepository.isCancellationRequested.mockImplementation(async () => {
				pollCount++;
				return pollCount > 1;
			});

			await multiMainService.runTest(USER as never, WORKFLOW_ID, 1);

			expect(testRunRepository.isCancellationRequested).toHaveBeenCalled();
			expect(testRunRepository.markAsCancelled).toHaveBeenCalledWith(
				'test-run-id',
				expect.objectContaining(TRX_CTX),
			);
			expect(testCaseExecutionRepository.markAllPendingAsCancelled).toHaveBeenCalledWith(
				'test-run-id',
				expect.objectContaining(TRX_CTX),
			);
			expect(testRunRepository.markAsCompleted).not.toHaveBeenCalled();
		});

		test('a cancelled dataset execution marks the run cancelled inside one transaction', async () => {
			setupHappyPathMocks(1);
			// The dataset trigger awaits its execution with no abort listener, so a
			// cancelled execution surfaces as a rejection and takes the
			// `ExecutionCancelledError` branch, not the error branch.
			activeExecutions.getPostExecutePromise.mockRejectedValueOnce(
				new ManualExecutionCancelledError('dataset-exec'),
			);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

			expect(testRunRepository.markAsCancelled).toHaveBeenCalledWith(
				'test-run-id',
				expect.objectContaining(TRX_CTX),
			);
			expect(testCaseExecutionRepository.markAllPendingAsCancelled).toHaveBeenCalledWith(
				'test-run-id',
				expect.objectContaining(TRX_CTX),
			);
			expect(testRunRepository.markAsError).not.toHaveBeenCalled();
		});

		// Cache-invalidation hook (TRUST-80). When a run that belongs to an
		// eval collection finishes successfully, the collection's cached
		// AI-insights envelope is now stale — the freshly-completed run can
		// flip the winner / produce new regressions. Bust the cache so the
		// next `EvalInsightsService.generateInsights` call regenerates.
		// Skipping `markAsError` / `markAsCancelled` on purpose: those
		// terminal states still satisfy the service's filter
		// (`status === 'completed' && metrics`) as false, so a previously
		// running run that ends in error never contributed to the cache.
		describe('runTest - collection insights cache invalidation (TRUST-80)', () => {
			test('busts the insights cache after a collection-tagged run completes', async () => {
				setupHappyPathMocks(2);
				// Override the outer beforeEach so the run row carries a
				// non-null `collectionId`.
				testRunRepository.createTestRun.mockResolvedValueOnce(
					mock<TestRun>({ id: 'tr-coll', collectionId: 'col-x' }),
				);
				evaluationCollectionRepository.updateInsightsCache.mockResolvedValue(undefined as never);

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
				expect(evaluationCollectionRepository.updateInsightsCache).toHaveBeenCalledWith(
					'col-x',
					null,
					{},
				);
			});

			test('does not call updateInsightsCache when the completed run has no collectionId', async () => {
				setupHappyPathMocks(2);
				// `mock<TestRun>(...)` returns a deep-mocked proxy where
				// unset fields evaluate truthy, so we have to spell out the
				// nullish `collectionId` explicitly to exercise the
				// non-collection branch of the runner.
				testRunRepository.createTestRun.mockResolvedValueOnce(
					mock<TestRun>({ id: 'tr-solo', collectionId: null }),
				);

				await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

				expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
				expect(evaluationCollectionRepository.updateInsightsCache).not.toHaveBeenCalled();
			});

			test('keeps the run marked completed when the cache bust fails', async () => {
				// Failure-isolation guarantee: if `updateInsightsCache` throws
				// the exception must not escape into the outer try/catch in
				// `runTest`, which would re-mark the (already-persisted)
				// completed run as `error`. Worst case on cache-bust failure
				// is a stale envelope on the next insights request, which the
				// user can resolve with `forceRegenerate: true`.
				setupHappyPathMocks(2);
				testRunRepository.createTestRun.mockResolvedValueOnce(
					mock<TestRun>({ id: 'tr-cache-fail', collectionId: 'col-y' }),
				);
				evaluationCollectionRepository.updateInsightsCache.mockRejectedValueOnce(
					new Error('db transient failure'),
				);

				await expect(
					testRunnerService.runTest(USER as never, WORKFLOW_ID, 1),
				).resolves.toBeUndefined();

				expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
				// Crucial: the failure path must not have flipped the row
				// back to `error` via the outer catch block.
				expect(testRunRepository.markAsError).not.toHaveBeenCalled();
				expect(evaluationCollectionRepository.updateInsightsCache).toHaveBeenCalledWith(
					'col-y',
					null,
					{},
				);
			});
		});
	});

	describe('startTestRun - collection context (TRUST-72)', () => {
		const USER = mock<{ id: string }>({ id: 'user-1' });

		// Collection-context tests use stub nodes without a `type` field, so the
		// compile branch's `EVALUATION_TRIGGER_NODE_TYPE` lookup mis-fires. Tell
		// the config repo to return something and have the compiler passthrough
		// so these tests can keep asserting only the history-load behaviour.
		beforeEach(() => {
			evaluationConfigRepository.findByIdAndWorkflowId.mockResolvedValue({ id: 'cfg-1' } as never);
			workflowCompiler.compile.mockImplementation((wf) => wf as never);
		});

		test('loads workflow JSON from WorkflowHistory when workflowVersionId is set', async () => {
			workflowRepository.findById.mockResolvedValueOnce({
				id: 'wf-1',
				name: 'Live',
				nodes: [{ name: 'LiveNode' }],
				connections: {},
				settings: {},
			} as never);
			workflowHistoryService.findVersion.mockResolvedValueOnce({
				versionId: 'wfv-pinned',
				nodes: [{ name: 'SnapshotNode' } as never],
				connections: { SnapshotNode: {} } as never,
			} as never);
			testRunRepository.createTestRun.mockResolvedValueOnce(mock<TestRun>({ id: 'tr-pin' }));
			// Short-circuit the execution loop so we only assert the lookup side
			// effects — the runner's own logic is exercised by other tests.
			workflowRepository.findById.mockClear();
			const { finished } = await testRunnerService.startTestRun(USER as never, 'wf-1', 1, {
				collectionId: 'col-1',
				workflowVersionId: 'wfv-pinned',
				evaluationConfigId: 'cfg-1',
			});
			// Drain the detached execution promise so we don't leak a microtask
			// into the next test.
			await finished.catch(() => undefined);

			expect(workflowHistoryService.findVersion).toHaveBeenCalledWith('wf-1', 'wfv-pinned');
			expect(testRunRepository.createTestRun).toHaveBeenCalledWith(
				'wf-1',
				expect.objectContaining({
					collectionId: 'col-1',
					workflowVersionId: 'wfv-pinned',
					evaluationConfigId: 'cfg-1',
				}),
			);
		});

		test('compiles from the supplied snapshot and does not re-read the live config', async () => {
			// Collection runs pass a frozen config snapshot so a config edit racing
			// the run can't change later versions' compilation. The runner must
			// compile from that snapshot and skip the live DB lookup.
			evaluationConfigRepository.findByIdAndWorkflowId.mockClear();
			workflowRepository.findById.mockResolvedValueOnce({
				id: 'wf-1',
				name: 'Live',
				nodes: [{ name: 'LiveNode' }],
				connections: {},
				settings: {},
			} as never);
			workflowHistoryService.findVersion.mockResolvedValueOnce({
				versionId: 'wfv-x',
				nodes: [{ name: 'SnapshotNode' } as never],
				connections: {} as never,
			} as never);
			testRunRepository.createTestRun.mockResolvedValueOnce(mock<TestRun>({ id: 'tr-snap' }));

			const snapshot = { id: 'cfg-1', name: 'frozen', metrics: [] } as never;
			let compiledConfig: unknown;
			workflowCompiler.compile.mockImplementationOnce((wf, config) => {
				compiledConfig = config;
				return wf as never;
			});

			const { finished } = await testRunnerService.startTestRun(USER as never, 'wf-1', 1, {
				collectionId: 'col-1',
				workflowVersionId: 'wfv-x',
				evaluationConfigId: 'cfg-1',
				evaluationConfigSnapshot: snapshot,
				compileFromConfig: true,
			});
			await finished.catch(() => undefined);

			expect(evaluationConfigRepository.findByIdAndWorkflowId).not.toHaveBeenCalled();
			expect(compiledConfig).toBe(snapshot);
			expect(testRunRepository.createTestRun).toHaveBeenCalledWith(
				'wf-1',
				expect.objectContaining({ evaluationConfigSnapshot: snapshot }),
			);
		});

		test('overwrites workflowData.versionId with the pinned history versionId', async () => {
			// `ExecutionPersistence` reads `workflowData.versionId` and stores
			// it on the execution row. If the live workflow's `versionId` leaks
			// through the spread, every pinned-collection execution would be
			// recorded under the wrong version and break compare-view fidelity.
			// We capture the workflow object handed to `executeTestRun`'s first
			// consumer (`validateWorkflowConfiguration`) to assert the pinned
			// versionId rather than the live one is what flows downstream.
			workflowRepository.findById.mockResolvedValueOnce({
				id: 'wf-1',
				name: 'Live',
				versionId: 'wfv-live-current',
				nodes: [{ name: 'LiveNode' }],
				connections: {},
				settings: {},
			} as never);
			workflowHistoryService.findVersion.mockResolvedValueOnce({
				versionId: 'wfv-pinned',
				nodes: [{ name: 'SnapshotNode' } as never],
				connections: { SnapshotNode: {} } as never,
			} as never);
			testRunRepository.createTestRun.mockResolvedValueOnce(mock<TestRun>({ id: 'tr-pin-v' }));

			let capturedWorkflow: { versionId?: string } | undefined;
			const validateSpy = vi
				.spyOn(
					testRunnerService as unknown as {
						validateWorkflowConfiguration: (wf: { versionId?: string }) => void;
					},
					'validateWorkflowConfiguration',
				)
				.mockImplementation((wf) => {
					capturedWorkflow = wf;
					// Short-circuit the rest of executeTestRun via a `TestRunError`
					// path so the detached promise settles cleanly (markAsError)
					// instead of running the dataset trigger against bogus JSON.
					throw new TestRunError('EVALUATION_TRIGGER_NOT_FOUND');
				});

			const { finished } = await testRunnerService.startTestRun(USER as never, 'wf-1', 1, {
				collectionId: 'col-1',
				workflowVersionId: 'wfv-pinned',
				evaluationConfigId: 'cfg-1',
			});
			await finished.catch(() => undefined);

			expect(validateSpy).toHaveBeenCalledTimes(1);
			expect(capturedWorkflow?.versionId).toBe('wfv-pinned');
			expect(capturedWorkflow?.versionId).not.toBe('wfv-live-current');

			validateSpy.mockRestore();
		});

		test('does not call workflowHistoryService.findVersion when workflowVersionId is omitted', async () => {
			workflowHistoryService.findVersion.mockClear();
			workflowRepository.findById.mockResolvedValueOnce({
				id: 'wf-1',
				nodes: [],
				connections: {},
				settings: {},
			} as never);
			testRunRepository.createTestRun.mockResolvedValueOnce(mock<TestRun>({ id: 'tr-no-pin' }));

			const { finished } = await testRunnerService.startTestRun(USER as never, 'wf-1', 1);
			await finished.catch(() => undefined);

			expect(workflowHistoryService.findVersion).not.toHaveBeenCalled();
			expect(testRunRepository.createTestRun).toHaveBeenCalledWith(
				'wf-1',
				expect.objectContaining({ workflowVersionId: null, collectionId: null }),
			);
		});
	});

	describe('cancelCollection (TRUST-72)', () => {
		test('aborts local running runs and broadcasts cancel-collection in multi-main', async () => {
			// USER intentionally unused here — `cancelCollection` does not take a user.
			const multiMain = mock<InstanceSettings>({ hostId: 'main-a', isMultiMain: true });
			const service = new TestRunnerService(
				logger,
				telemetry,
				workflowRepository,
				workflowRunner,
				activeExecutions,
				testRunRepository,
				testCaseExecutionRepository,
				errorReporter,
				executionsConfig,
				mock(),
				publisher,
				multiMain,
				concurrencyControlService,
				buildLicenseMock(),
				workflowHistoryService,
				evaluationCollectionRepository,
				evaluationConfigRepository,
				workflowCompiler,
				ownershipService,
				txRunner,
				langfuseReporter,
			);

			testRunRepository.find.mockResolvedValue([{ id: 'tr-running' } as never]);
			// Seed an abort controller for the running run so the local cancel
			// path actually fires.
			(
				service as unknown as { abortControllers: Map<string, AbortController> }
			).abortControllers.set('tr-running', new AbortController());

			await service.cancelCollection('col-1');

			expect(testRunRepository.requestCancellation).toHaveBeenCalledWith('tr-running');
			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'cancel-collection',
				payload: { collectionId: 'col-1' },
			});
		});

		test('aborts a locally-held `new`-status run (pre-`markAsRunning` window)', async () => {
			// `executeTestRun` registers the abort controller in
			// `abortControllers` *before* it flips status from `new` to
			// `running`. A `cancel-collection` arriving in that window must
			// still abort the local controller — querying only `running`
			// runs would silently skip these on every main, leaving the
			// freshly-kicked run to drain via DB-poll instead of stopping
			// immediately.
			//
			// Critically: drive the mock from the `where` clause so we
			// actually exercise the status filter. With a plain
			// `mockResolvedValue([...])` the mock would return the seeded
			// row regardless of which statuses the caller queried, and the
			// test would pass against both pre-fix (`status:'running'`-only)
			// and post-fix code — proving nothing.
			const seeded = [{ id: 'tr-new-local', status: 'new' as const }];
			testRunRepository.find.mockImplementation(async (opts: unknown) => {
				const where = (opts as { where: unknown }).where;
				const clauses = (Array.isArray(where) ? where : [where]) as Array<{
					status?: string;
				}>;
				const statuses = new Set(clauses.map((c) => c.status));
				return seeded.filter((r) => statuses.has(r.status)) as never;
			});

			const newRunAbort = new AbortController();
			(
				testRunnerService as unknown as { abortControllers: Map<string, AbortController> }
			).abortControllers.set('tr-new-local', newRunAbort);

			await testRunnerService.cancelCollection('col-new-window');

			expect(newRunAbort.signal.aborted).toBe(true);
			// Local abort wins — no DB-cancel fallback needed for this run.
			expect(txRunner.run).not.toHaveBeenCalled();
			expect(testRunRepository.markAsCancelledIfActive).not.toHaveBeenCalled();
		});

		test('falls back to DB cancel for runs not held locally', async () => {
			testRunRepository.find.mockResolvedValue([
				{ id: 'tr-foreign' } as never,
				{ id: 'tr-mine' } as never,
			]);
			(
				testRunnerService as unknown as { abortControllers: Map<string, AbortController> }
			).abortControllers.set('tr-mine', new AbortController());
			testRunRepository.markAsCancelledIfActive.mockResolvedValue(true);

			await testRunnerService.cancelCollection('col-2');

			// `tr-foreign` is the run we don't hold locally → fallback fires in
			// one transaction, and its ctx reaches both repository calls.
			expect(txRunner.run).toHaveBeenCalledTimes(1);
			expect(testRunRepository.markAsCancelledIfActive).toHaveBeenCalledWith(
				'tr-foreign',
				expect.objectContaining(TRX_CTX),
			);
			expect(testCaseExecutionRepository.markAllPendingAsCancelled).toHaveBeenCalledWith(
				'tr-foreign',
				expect.objectContaining(TRX_CTX),
			);
			// `tr-mine` was held locally → no fallback update should fire.
			expect(testRunRepository.markAsCancelledIfActive).not.toHaveBeenCalledWith(
				'tr-mine',
				expect.anything(),
			);
		});

		test('fallback update does not clobber a run that completed between find and update', async () => {
			// `activeRuns` is sampled before the requestCancellation loop and
			// pubsub broadcast. By the time the fallback transaction runs, a
			// foreign main may have completed (or errored) the run naturally.
			// The status-scoped guard then reports no row flipped, and the
			// test-case sweep must be skipped — otherwise we'd silently
			// re-mark a `completed` run as `cancelled` and corrupt the record.
			testRunRepository.find.mockResolvedValue([{ id: 'tr-just-finished' } as never]);
			testRunRepository.markAsCancelledIfActive.mockResolvedValue(false);

			await testRunnerService.cancelCollection('col-race');

			expect(testRunRepository.markAsCancelledIfActive).toHaveBeenCalledWith(
				'tr-just-finished',
				expect.anything(),
			);
			// Guard reported no flip → don't sweep cases. (The sweep has its own
			// status filter so this is also a redundant check, but it makes
			// the "winner takes all" intent explicit at the run level.)
			expect(testCaseExecutionRepository.markAllPendingAsCancelled).not.toHaveBeenCalled();
		});

		test('sweeps cases only for the runs the guard actually flipped', async () => {
			testRunRepository.find.mockResolvedValue([
				{ id: 'tr-still-active' } as never,
				{ id: 'tr-just-finished' } as never,
			]);
			testRunRepository.markAsCancelledIfActive.mockImplementation(
				async (id) => id === 'tr-still-active',
			);

			await testRunnerService.cancelCollection('col-mixed');

			expect(testCaseExecutionRepository.markAllPendingAsCancelled).toHaveBeenCalledTimes(1);
			expect(testCaseExecutionRepository.markAllPendingAsCancelled).toHaveBeenCalledWith(
				'tr-still-active',
				expect.objectContaining(TRX_CTX),
			);
		});
	});

	describe('run_type telemetry', () => {
		const TRIGGER_NODE_NAME = 'Dataset Trigger';
		const METRICS_NODE_NAME = 'Set Metrics';
		const USER_OBJ = mock<{ id: string }>({ id: 'user-telem' });
		const WORKFLOW_ID = 'wf-telem';

		const buildWorkflow = (): IWorkflowBase =>
			({
				id: WORKFLOW_ID,
				name: 'Eval Workflow',
				active: false,
				nodes: [
					{
						id: 'trigger',
						name: TRIGGER_NODE_NAME,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 4.7,
						position: [0, 0] as [number, number],
						parameters: { source: 'dataTable', dataTableId: 'dt-1' },
					},
					{
						id: 'metrics',
						name: METRICS_NODE_NAME,
						type: EVALUATION_NODE_TYPE,
						typeVersion: 4.7,
						position: [200, 0] as [number, number],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: { assignments: [{ id: '1', name: 'score', value: 1 }] },
						},
					},
				],
				connections: {},
				settings: {},
			}) as unknown as IWorkflowBase;

		const buildDatasetExecution = (rowCount: number): IRun =>
			({
				data: {
					resultData: {
						runData: {
							[TRIGGER_NODE_NAME]: [
								{
									data: {
										[NodeConnectionTypes.Main]: [
											Array.from({ length: rowCount }, (_, i) => ({
												json: { caseId: i },
											})),
										],
									},
								},
							],
						},
					},
				},
			}) as unknown as IRun;

		const buildCaseExecution = (): IRun =>
			({
				data: {
					resultData: {
						runData: {
							[METRICS_NODE_NAME]: [
								{
									data: {
										[NodeConnectionTypes.Main]: [[{ json: { score: 1 } }]],
									},
								},
							],
						},
					},
				},
			}) as unknown as IRun;

		const setupMocks = (rowCount: number) => {
			const workflow = buildWorkflow();
			workflowRepository.findById.mockResolvedValue(workflow as never);
			concurrencyControlService.throttle.mockResolvedValue(undefined as never);
			testRunRepository.markAsRunning.mockResolvedValue(undefined as never);
			testRunRepository.markAsCompleted.mockResolvedValue(undefined as never);
			testRunRepository.markAsCancelled.mockResolvedValue(undefined as never);
			testRunRepository.clearInstanceTracking.mockResolvedValue(undefined as never);
			testRunRepository.isCancellationRequested.mockResolvedValue(false);
			testCaseExecutionRepository.createTestCaseExecution.mockResolvedValue(undefined as never);
			testCaseExecutionRepository.markAllPendingAsCancelled.mockResolvedValue(undefined as never);
			testCaseExecutionRepository.createPendingBatch.mockImplementation(
				async (_runId, runIndices) =>
					runIndices.map((_, i) => ({ id: `seeded-case-${i}` }) as never),
			);
			testCaseExecutionRepository.tryMarkCaseAsRunning.mockResolvedValue(true);
			testCaseExecutionRepository.update.mockResolvedValue({ affected: 1 } as never);

			let runCallIndex = 0;
			workflowRunner.run.mockImplementation(async () => {
				const id = runCallIndex === 0 ? 'dataset-exec' : `case-exec-${runCallIndex}`;
				runCallIndex++;
				return id;
			});
			activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
				if (executionId === 'dataset-exec') return buildDatasetExecution(rowCount);
				return buildCaseExecution();
			});
		};

		test('direct run emits run_type: "direct" in both "User ran test" and "Test run finished" events', async () => {
			setupMocks(2);

			await testRunnerService.runTest(USER_OBJ as never, WORKFLOW_ID, 1);

			const ranTestCall = telemetry.track.mock.calls.find(([e]) => e === 'User ran test')?.[1] as
				| Record<string, unknown>
				| undefined;
			const finishedCall = telemetry.track.mock.calls.find(
				([e]) => e === 'Test run finished',
			)?.[1] as Record<string, unknown> | undefined;

			expect(ranTestCall?.run_type).toBe('direct');
			expect(finishedCall?.run_type).toBe('direct');
		});

		test('config run emits run_type: "config" in both telemetry events', async () => {
			setupMocks(2);

			// Build a workflow that already contains eval nodes so the strip logic fires.
			const workflowWithEvalNodes: IWorkflowBase = {
				...buildWorkflow(),
				nodes: [
					...buildWorkflow().nodes,
					// Extra pre-existing trigger the strip should remove
					{
						id: 'extra-trigger',
						name: 'Old Trigger',
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 1,
						position: [400, 0] as [number, number],
						parameters: {},
					},
				],
			};
			workflowRepository.findById.mockResolvedValue(workflowWithEvalNodes as never);

			// After stripping, compiler gets a clean workflow and returns one with
			// its own __eval_trigger and metric nodes.  For this telemetry test we
			// just return the base clean workflow from the compiler mock.
			const compiledWorkflow = buildWorkflow();
			workflowCompiler.compile.mockReturnValue(compiledWorkflow as never);

			const evalConfigId = 'cfg-1';
			const fakeConfig = { id: evalConfigId, workflowId: WORKFLOW_ID } as never;
			evaluationConfigRepository.findByIdAndWorkflowId.mockResolvedValue(fakeConfig);

			const { finished } = await testRunnerService.startTestRun(USER_OBJ as never, WORKFLOW_ID, 1, {
				evaluationConfigId: evalConfigId,
				compileFromConfig: true,
			});

			// Wait for the detached executeTestRun to complete
			await finished.catch(() => undefined);

			const ranTestCall = telemetry.track.mock.calls.find(([e]) => e === 'User ran test')?.[1] as
				| Record<string, unknown>
				| undefined;
			const finishedCall = telemetry.track.mock.calls.find(
				([e]) => e === 'Test run finished',
			)?.[1] as Record<string, unknown> | undefined;

			expect(ranTestCall?.run_type).toBe('config');
			expect(finishedCall?.run_type).toBe('config');
		});
	});

	describe('per-case inputs/outputs capture (config-compiled runs)', () => {
		const TRIGGER_NODE_NAME = 'Dataset Trigger';
		const METRICS_NODE_NAME = 'Set Metrics';
		const START_NODE_NAME = 'Start';
		const END_NODE_NAME = 'Agent';
		const USER_OBJ = mock<{ id: string }>({ id: 'user-out' });
		const WORKFLOW_ID = 'wf-out';

		// A config-compiled workflow: eval trigger → end node (the node under
		// test) → metrics. Crucially it has NO Set Outputs node, which is exactly
		// the shape the compiler emits and the reason per-case outputs were empty.
		const buildCompiledWorkflow = (): IWorkflowBase =>
			({
				id: WORKFLOW_ID,
				name: 'Compiled Eval Workflow',
				active: false,
				nodes: [
					{
						id: 'trigger',
						name: TRIGGER_NODE_NAME,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 4.7,
						position: [0, 0] as [number, number],
						parameters: { source: 'dataTable', dataTableId: 'dt-1' },
					},
					{
						id: 'agent',
						name: END_NODE_NAME,
						type: 'n8n-nodes-base.set',
						typeVersion: 1,
						position: [200, 0] as [number, number],
						parameters: {},
					},
					{
						id: 'metrics',
						name: METRICS_NODE_NAME,
						type: EVALUATION_NODE_TYPE,
						typeVersion: 4.7,
						position: [400, 0] as [number, number],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: { assignments: [{ id: '1', name: 'score', value: 1 }] },
						},
					},
				],
				connections: {},
				settings: {},
			}) as unknown as IWorkflowBase;

		const buildDatasetExecution = (): IRun =>
			({
				data: {
					resultData: {
						runData: {
							[TRIGGER_NODE_NAME]: [
								{
									data: { [NodeConnectionTypes.Main]: [[{ json: { caseId: 0 } }]] },
								},
							],
						},
					},
				},
			}) as unknown as IRun;

		// The per-case execution: the end node produced an answer and the metrics
		// node produced a score. No Set Outputs node ran.
		const buildCaseExecution = (): IRun =>
			({
				data: {
					resultData: {
						runData: {
							[END_NODE_NAME]: [
								{
									data: {
										[NodeConnectionTypes.Main]: [[{ json: { output: 'The capital is Paris' } }]],
									},
								},
							],
							[METRICS_NODE_NAME]: [
								{
									data: { [NodeConnectionTypes.Main]: [[{ json: { score: 1 } }]] },
								},
							],
						},
					},
				},
			}) as unknown as IRun;

		// Drives a full config-compiled run and returns the success-status patch
		// persisted for the single case, so each test can assert its field.
		const runConfigCaseAndGetSuccessPatch = async (): Promise<Record<string, unknown>> => {
			const compiled = buildCompiledWorkflow();
			workflowRepository.findById.mockResolvedValue(compiled as never);
			workflowCompiler.compile.mockReturnValue(compiled as never);
			concurrencyControlService.throttle.mockResolvedValue(undefined as never);
			testRunRepository.markAsRunning.mockResolvedValue(undefined as never);
			testRunRepository.markAsCompleted.mockResolvedValue(undefined as never);
			testRunRepository.clearInstanceTracking.mockResolvedValue(undefined as never);
			testRunRepository.isCancellationRequested.mockResolvedValue(false);
			testCaseExecutionRepository.createPendingBatch.mockImplementation(
				async (_runId, runIndices) =>
					runIndices.map((_, i) => ({ id: `seeded-case-${i}` }) as never),
			);
			testCaseExecutionRepository.tryMarkCaseAsRunning.mockResolvedValue(true);
			testCaseExecutionRepository.update.mockResolvedValue({ affected: 1 } as never);

			let runCallIndex = 0;
			workflowRunner.run.mockImplementation(async () =>
				runCallIndex++ === 0 ? 'dataset-exec' : 'case-exec',
			);
			activeExecutions.getPostExecutePromise.mockImplementation(async (id) =>
				id === 'dataset-exec' ? buildDatasetExecution() : buildCaseExecution(),
			);

			const snapshot = {
				id: 'cfg-1',
				workflowId: WORKFLOW_ID,
				startNodeName: START_NODE_NAME,
				endNodeName: END_NODE_NAME,
			} as never;

			const { finished } = await testRunnerService.startTestRun(USER_OBJ as never, WORKFLOW_ID, 1, {
				evaluationConfigId: 'cfg-1',
				evaluationConfigSnapshot: snapshot,
				compileFromConfig: true,
			});
			await finished.catch(() => undefined);

			const successUpdate = testCaseExecutionRepository.update.mock.calls.find(
				([, patch]) => (patch as { status?: string }).status === 'success',
			);
			expect(successUpdate).toBeDefined();
			return successUpdate?.[1] as Record<string, unknown>;
		};

		it('persists the end-node output as per-case outputs when there is no Set Outputs node', async () => {
			const patch = await runConfigCaseAndGetSuccessPatch();
			expect(patch.outputs).toEqual({ output: 'The capital is Paris' });
		});

		it('persists the dataset row as per-case inputs when there is no Set Inputs node', async () => {
			const patch = await runConfigCaseAndGetSuccessPatch();
			// The dataset row pinned to the eval trigger (would be {} without the fix).
			expect(patch.inputs).toEqual({ caseId: 0 });
		});
	});

	describe('rowIndices - subset execution', () => {
		const TRIGGER_NODE_NAME = 'Dataset Trigger';
		const METRICS_NODE_NAME = 'Set Metrics';
		const USER = mock<{ id: string }>({ id: 'user-1' });
		const WORKFLOW_ID = 'wf-1';

		const buildWorkflow = (): IWorkflowBase =>
			({
				id: WORKFLOW_ID,
				name: 'Eval Workflow',
				active: false,
				nodes: [
					{
						id: 'trigger',
						name: TRIGGER_NODE_NAME,
						type: EVALUATION_TRIGGER_NODE_TYPE,
						typeVersion: 4.7,
						position: [0, 0] as [number, number],
						parameters: { source: 'dataTable', dataTableId: 'dt-1' },
					},
					{
						id: 'metrics',
						name: METRICS_NODE_NAME,
						type: EVALUATION_NODE_TYPE,
						typeVersion: 4.7,
						position: [200, 0] as [number, number],
						parameters: {
							operation: 'setMetrics',
							metric: 'customMetrics',
							metrics: { assignments: [{ id: '1', name: 'score', value: 1 }] },
						},
					},
				],
				connections: {},
				settings: {},
			}) as unknown as IWorkflowBase;

		const buildDatasetExecution = (rowCount: number): IRun =>
			({
				data: {
					resultData: {
						runData: {
							[TRIGGER_NODE_NAME]: [
								{
									data: {
										[NodeConnectionTypes.Main]: [
											Array.from({ length: rowCount }, (_, i) => ({
												json: { caseId: i },
											})),
										],
									},
								},
							],
						},
					},
				},
			}) as unknown as IRun;

		const buildCaseExecution = (score: number): IRun =>
			({
				data: {
					resultData: {
						runData: {
							[METRICS_NODE_NAME]: [
								{
									data: {
										[NodeConnectionTypes.Main]: [[{ json: { score } }]],
									},
								},
							],
						},
					},
				},
			}) as unknown as IRun;

		// Wires all standard mocks for a rowIndices test. Returns a capture of
		// which runIndices were passed to createPendingBatch so the test can
		// assert the correct dataset indices were seeded.
		const setupRowIndicesMocks = (datasetSize: number) => {
			const workflow = buildWorkflow();
			workflowRepository.findById.mockResolvedValue(workflow as never);
			concurrencyControlService.throttle.mockResolvedValue(undefined as never);
			testRunRepository.markAsRunning.mockResolvedValue(undefined as never);
			testRunRepository.markAsCompleted.mockResolvedValue(undefined as never);
			testRunRepository.markAsCancelled.mockResolvedValue(undefined as never);
			testRunRepository.clearInstanceTracking.mockResolvedValue(undefined as never);
			testRunRepository.isCancellationRequested.mockResolvedValue(false);
			testCaseExecutionRepository.createTestCaseExecution.mockResolvedValue(undefined as never);
			testCaseExecutionRepository.markAllPendingAsCancelled.mockResolvedValue(undefined as never);

			const capturedRunIndices: number[][] = [];
			const capturedInputs: unknown[][] = [];
			testCaseExecutionRepository.createPendingBatch.mockImplementation(async (_runId, cases) => {
				capturedRunIndices.push(cases.map((c) => c.runIndex));
				capturedInputs.push(cases.map((c) => c.inputs));
				return cases.map((_, i) => ({ id: `seeded-case-${i}` }) as never);
			});
			testCaseExecutionRepository.tryMarkCaseAsRunning.mockResolvedValue(true);
			testCaseExecutionRepository.update.mockResolvedValue({ affected: 1 } as never);

			let runCallIndex = 0;
			workflowRunner.run.mockImplementation(async () => {
				const id = runCallIndex === 0 ? 'dataset-exec' : `case-exec-${runCallIndex}`;
				runCallIndex++;
				return id;
			});
			activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
				if (executionId === 'dataset-exec') return buildDatasetExecution(datasetSize);
				return buildCaseExecution(1);
			});

			return { capturedRunIndices, capturedInputs };
		};

		test('with no rowIndices, all rows run and createPendingBatch receives sequential indices', async () => {
			const { capturedRunIndices, capturedInputs } = setupRowIndicesMocks(5);

			await testRunnerService.runTest(USER as never, WORKFLOW_ID, 1);

			// All 5 rows should have run (1 dataset trigger + 5 cases).
			expect(workflowRunner.run).toHaveBeenCalledTimes(6);
			// createPendingBatch should have been called with [0, 1, 2, 3, 4].
			expect(capturedRunIndices[0]).toEqual([0, 1, 2, 3, 4]);
			// Each pending row is seeded with its dataset-row input up front, so the
			// compare view can show it while the case is still pending.
			expect(capturedInputs[0]).toEqual([
				{ caseId: 0 },
				{ caseId: 1 },
				{ caseId: 2 },
				{ caseId: 3 },
				{ caseId: 4 },
			]);
			expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
		});

		test('with rowIndices: [7], only dataset row 7 runs and its runIndex equals 7', async () => {
			// Dataset has 10 rows (indices 0–9). We only want row 7.
			const { capturedRunIndices, capturedInputs } = setupRowIndicesMocks(10);
			testRunRepository.createTestRun.mockResolvedValue(mock<TestRun>({ id: 'tr-subset' }));

			await testRunnerService
				.startTestRun(USER as never, WORKFLOW_ID, 1, {
					rowIndices: [7],
				})
				.then(async ({ finished }) => await finished);

			// Only 1 case run (+ 1 dataset trigger).
			expect(workflowRunner.run).toHaveBeenCalledTimes(2);
			// The pending batch must be seeded with exactly index 7 — not 0.
			expect(capturedRunIndices[0]).toEqual([7]);
			// ...and its seeded input must be dataset row 7, not row 0 — proving the
			// position→dataset-index mapping carries through to the seeded input.
			expect(capturedInputs[0]).toEqual([{ caseId: 7 }]);
			expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
		});

		test('with rowIndices: [2, 5], only those two rows run with correct runIndex values', async () => {
			const { capturedRunIndices } = setupRowIndicesMocks(8);
			testRunRepository.createTestRun.mockResolvedValue(mock<TestRun>({ id: 'tr-two-rows' }));

			await testRunnerService
				.startTestRun(USER as never, WORKFLOW_ID, 1, {
					rowIndices: [2, 5],
				})
				.then(async ({ finished }) => await finished);

			// 2 cases + 1 dataset trigger.
			expect(workflowRunner.run).toHaveBeenCalledTimes(3);
			expect(capturedRunIndices[0]).toEqual([2, 5]);
			expect(testRunRepository.markAsCompleted).toHaveBeenCalledTimes(1);
		});

		test('out-of-range indices are silently dropped', async () => {
			// Dataset has 3 rows; indices 1, 99 and -1 are passed. Only 1 is valid.
			const { capturedRunIndices } = setupRowIndicesMocks(3);
			testRunRepository.createTestRun.mockResolvedValue(mock<TestRun>({ id: 'tr-oor' }));

			await testRunnerService
				.startTestRun(USER as never, WORKFLOW_ID, 1, {
					rowIndices: [1, 99],
				})
				.then(async ({ finished }) => await finished);

			// Only row 1 is valid; 99 is out of range.
			expect(workflowRunner.run).toHaveBeenCalledTimes(2);
			expect(capturedRunIndices[0]).toEqual([1]);
		});

		test('empty rowIndices runs all rows (same as omitting rowIndices)', async () => {
			const { capturedRunIndices } = setupRowIndicesMocks(3);
			testRunRepository.createTestRun.mockResolvedValue(mock<TestRun>({ id: 'tr-empty-indices' }));

			await testRunnerService
				.startTestRun(USER as never, WORKFLOW_ID, 1, {
					rowIndices: [],
				})
				.then(async ({ finished }) => await finished);

			// All 3 rows should run.
			expect(workflowRunner.run).toHaveBeenCalledTimes(4);
			expect(capturedRunIndices[0]).toEqual([0, 1, 2]);
		});

		test('telemetry test_case_count reflects the subset count, not the total dataset size', async () => {
			setupRowIndicesMocks(10);
			testRunRepository.createTestRun.mockResolvedValue(mock<TestRun>({ id: 'tr-telem-subset' }));

			await testRunnerService
				.startTestRun(USER as never, WORKFLOW_ID, 1, {
					rowIndices: [0, 3, 9],
				})
				.then(async ({ finished }) => await finished);

			const payload = telemetry.track.mock.calls.find(
				([e]) => e === 'Test run finished',
			)?.[1] as Record<string, unknown>;
			// Only 3 of the 10 dataset rows were run.
			expect(payload.test_case_count).toBe(3);
		});
	});

	describe('cancelTestRun', () => {
		test('falls back to a DB cancel in one transaction when the run is not held locally', async () => {
			// No abort controller registered → `cancelTestRunLocally` returns
			// false → fallback path fires.
			testRunRepository.markAsCancelledIfActive.mockResolvedValue(true);

			await testRunnerService.cancelTestRun('tr-foreign');

			expect(testRunRepository.requestCancellation).toHaveBeenCalledWith('tr-foreign');
			expect(txRunner.run).toHaveBeenCalledTimes(1);
			expect(testRunRepository.markAsCancelledIfActive).toHaveBeenCalledWith(
				'tr-foreign',
				expect.objectContaining(TRX_CTX),
			);
			expect(testCaseExecutionRepository.markAllPendingAsCancelled).toHaveBeenCalledWith(
				'tr-foreign',
				expect.objectContaining(TRX_CTX),
			);
		});

		test('fallback update does not clobber a run that completed between requestCancellation and update', async () => {
			// Mirrors the collection-level race: between `requestCancellation`
			// (the DB-flag pass) and this fallback update, a foreign main can
			// finish the run naturally. The status-scoped guard reports no
			// flip, so the terminal state wins and no cases are swept.
			testRunRepository.markAsCancelledIfActive.mockResolvedValue(false);

			await testRunnerService.cancelTestRun('tr-just-finished');

			expect(testRunRepository.markAsCancelledIfActive).toHaveBeenCalledWith(
				'tr-just-finished',
				expect.anything(),
			);
			expect(testCaseExecutionRepository.markAllPendingAsCancelled).not.toHaveBeenCalled();
		});

		test('skips the DB fallback when the run is held locally', async () => {
			(
				testRunnerService as unknown as { abortControllers: Map<string, AbortController> }
			).abortControllers.set('tr-mine', new AbortController());

			await testRunnerService.cancelTestRun('tr-mine');

			expect(txRunner.run).not.toHaveBeenCalled();
			expect(testRunRepository.markAsCancelledIfActive).not.toHaveBeenCalled();
		});
	});
});
