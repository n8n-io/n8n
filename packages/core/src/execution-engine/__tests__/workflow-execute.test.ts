// NOTE: Diagrams in this file have been created with https://asciiflow.com/#/
// If you update the tests, please update the diagrams as well.
// If you add a test, please create a new diagram.
//
// Map
// 0  means the output has no run data
// 1  means the output has run data
// ►► denotes the node that the user wants to execute to
// XX denotes that the node is disabled
// DR denotes that the node is dirty
// PD denotes that the node has pinned data

import { TOOL_EXECUTOR_NODE_NAME } from '@n8n/constants';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import pick from 'lodash/pick';
import type {
	ExecutionBaseError,
	IConnection,
	IExecuteData,
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypes,
	IPinData,
	IRun,
	IRunData,
	IRunExecutionData,
	ITaskData,
	ITaskMetadata,
	ITriggerResponse,
	IWorkflowExecuteAdditionalData,
	WorkflowTestData,
	RelatedExecution,
	IExecuteFunctions,
	IDataObject,
	IDestinationNode,
} from 'n8n-workflow';
import {
	createRunExecutionData,
	Expression,
	NodeApiError,
	NodeConnectionTypes,
	NodeHelpers,
	NodeOperationError,
	Workflow,
	WorkflowDataProxy,
	BINARY_MODE_COMBINED,
} from 'n8n-workflow';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import assert from 'node:assert';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import * as Helpers from '@test/helpers';
import { legacyWorkflowExecuteTests, v1WorkflowExecuteTests } from '@test/helpers/constants';

import type { ExecutionLifecycleHooks } from '../execution-lifecycle-hooks';
import { DirectedGraph } from '../partial-execution-utils';
import * as partialExecutionUtils from '../partial-execution-utils';
import { createNodeData, toITaskData } from '../partial-execution-utils/__tests__/helpers';
import { WorkflowExecute } from '../workflow-execute';
import { modifyNode, nodeTypeArguments, passThroughNode, types } from './mock-node-types';

vi.mock('node:fs', async (importActual) => ({
	...(await importActual()),
	existsSync: vi.fn().mockReturnValue(false),
	renameSync: vi.fn(),
	writeFileSync: vi.fn(),
}));

const nodeTypes = Helpers.NodeTypes();

beforeEach(() => {
	vi.restoreAllMocks();
	vi.resetAllMocks();
});

describe('WorkflowExecute', () => {
	beforeEach(() => {
		// Test workflows are not fully configured and would fail validation.
		// Mock out the check so execution tests can focus on execution logic.
		vi.spyOn(
			WorkflowExecute.prototype as unknown as { checkForWorkflowIssues: () => void },
			'checkForWorkflowIssues',
		).mockImplementation(() => {});
	});

	describe('retryOnFail', () => {
		it('should not trigger retry when error field is null', async () => {
			const retryNode: INode = {
				...createNodeData({ name: 'retryNode' }),
				retryOnFail: true,
				maxTries: 3,
				waitBetweenTries: 1,
			};
			const workflow = new Workflow({
				id: 'test',
				nodes: [retryNode],
				connections: {},
				active: false,
				nodeTypes,
			});
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');
			const runNodeSpy = vi.spyOn(workflowExecute, 'runNode').mockResolvedValue({
				data: [[{ json: { error: null } }]],
			});

			await workflowExecute.run({ workflow, startNode: retryNode });
			const result = await waitPromise.promise;

			expect(result.finished).toBe(true);
			expect(runNodeSpy).toHaveBeenCalledTimes(1);
		});

		describe('when deciding whether a try failed', () => {
			const setup = (nodeOverrides: Partial<INode> = {}) => {
				const retryNode: INode = {
					...createNodeData({ name: 'retryNode' }),
					retryOnFail: true,
					maxTries: 3,
					waitBetweenTries: 1,
					...nodeOverrides,
				};
				const workflow = new Workflow({
					id: 'test',
					nodes: [retryNode],
					connections: {},
					active: false,
					nodeTypes,
				});
				const waitPromise = createDeferredPromise<IRun>();
				const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
				const workflowExecute = new WorkflowExecute(additionalData, 'manual');

				const run = async () => {
					await workflowExecute.run({ workflow, startNode: retryNode });
					return await waitPromise.promise;
				};

				return { workflowExecute, retryNode, run };
			};

			const outputOf = (result: IRun) =>
				result.data.resultData.runData.retryNode[0].data?.main[0]?.map((item) => item.json);

			it.each([
				{ error: 'upstream returned 403' },
				{ error: '' },
				{ error: 0 },
				{ error: true },
				{ error: { code: 0, message: '' } },
			])(
				'should not retry a node that stops on error when its output has the field %j',
				async (field) => {
					const { workflowExecute, run } = setup();
					const json = { url: 'https://example.com/a', ...field };
					const runNodeSpy = vi
						.spyOn(workflowExecute, 'runNode')
						.mockResolvedValue({ data: [[{ json }]] });

					const result = await run();

					expect(runNodeSpy).toHaveBeenCalledTimes(1);
					expect(result.finished).toBe(true);
					expect(result.data.resultData.error).toBeUndefined();
					expect(outputOf(result)).toEqual([json]);
				},
			);

			it('should not retry a node that stops on error when its output is shaped like an error item', async () => {
				const { workflowExecute, run } = setup({ onError: 'stopWorkflow' });
				const runNodeSpy = vi.spyOn(workflowExecute, 'runNode').mockResolvedValue({
					data: [[{ json: { error: 'upstream returned 403' } }]],
				});

				const result = await run();

				expect(runNodeSpy).toHaveBeenCalledTimes(1);
				expect(outputOf(result)).toEqual([{ error: 'upstream returned 403' }]);
			});

			it.each([
				{ onError: 'continueRegularOutput' as const },
				{ onError: 'continueErrorOutput' as const },
				{ continueOnFail: true },
			])(
				'should not retry a node with %j when its output is data that has an error field',
				async (nodeOverrides) => {
					const { workflowExecute, run } = setup(nodeOverrides);
					const json = {
						url: 'https://example.com/a',
						content: '',
						error: 'upstream returned 403',
					};
					const runNodeSpy = vi
						.spyOn(workflowExecute, 'runNode')
						.mockResolvedValue({ data: [[{ json }]] });

					const result = await run();

					expect(runNodeSpy).toHaveBeenCalledTimes(1);
					expect(outputOf(result)).toEqual([json]);
				},
			);

			it.each([
				{ onError: 'continueRegularOutput' as const },
				{ onError: 'continueErrorOutput' as const },
				{ continueOnFail: true },
			])('should retry a node with %j that returns an error item', async (nodeOverrides) => {
				const { workflowExecute, run } = setup(nodeOverrides);
				const runNodeSpy = vi.spyOn(workflowExecute, 'runNode').mockResolvedValue({
					data: [[{ json: { error: 'boom' }, pairedItem: { item: 0 } }]],
				});

				await run();

				expect(runNodeSpy).toHaveBeenCalledTimes(3);
			});

			it.each([
				{ error: { message: 'boom' }, details: { statusCode: 500 } },
				{ error: 'boom', message: 'Request failed' },
			])(
				'should retry a node that continues on error and returns the error item %j',
				async (json) => {
					const { workflowExecute, run } = setup({ onError: 'continueRegularOutput' });
					const runNodeSpy = vi
						.spyOn(workflowExecute, 'runNode')
						.mockResolvedValue({ data: [[{ json }]] });

					await run();

					expect(runNodeSpy).toHaveBeenCalledTimes(3);
				},
			);

			it('should retry a node that continues on error and sets the error on the item', async () => {
				const { workflowExecute, retryNode, run } = setup({ onError: 'continueRegularOutput' });
				const runNodeSpy = vi.spyOn(workflowExecute, 'runNode').mockResolvedValue({
					data: [
						[
							{
								json: { id: 1 },
								error: new NodeOperationError(retryNode, 'boom'),
								pairedItem: { item: 0 },
							},
						],
					],
				});

				await run();

				expect(runNodeSpy).toHaveBeenCalledTimes(3);
			});

			it('should return the first successful try of a node that continues on error', async () => {
				const { workflowExecute, run } = setup({ onError: 'continueRegularOutput' });
				const json = { url: 'https://example.com/a', error: 'upstream returned 403' };
				const runNodeSpy = vi
					.spyOn(workflowExecute, 'runNode')
					.mockResolvedValueOnce({ data: [[{ json: { error: 'boom' } }]] })
					.mockResolvedValue({ data: [[{ json }]] });

				const result = await run();

				expect(runNodeSpy).toHaveBeenCalledTimes(2);
				expect(outputOf(result)).toEqual([json]);
			});

			it('should keep the last error item when every try of a node that continues on error fails', async () => {
				const { workflowExecute, run } = setup({ onError: 'continueRegularOutput' });
				const runNodeSpy = vi
					.spyOn(workflowExecute, 'runNode')
					.mockResolvedValueOnce({ data: [[{ json: { error: 'first' } }]] })
					.mockResolvedValueOnce({ data: [[{ json: { error: 'second' } }]] })
					.mockResolvedValue({ data: [[{ json: { error: 'last' } }]] });

				const result = await run();

				expect(runNodeSpy).toHaveBeenCalledTimes(3);
				expect(outputOf(result)).toEqual([{ error: 'last' }]);
			});

			it('should retry a node that stops on error when it throws', async () => {
				const { workflowExecute, run } = setup();
				const runNodeSpy = vi
					.spyOn(workflowExecute, 'runNode')
					.mockRejectedValue(new Error('connect ECONNREFUSED'));

				const result = await run();

				expect(runNodeSpy).toHaveBeenCalledTimes(3);
				expect(result.data.resultData.error?.message).toBe('connect ECONNREFUSED');
			});

			it('should not inspect the output of a node without retry on fail', async () => {
				const { workflowExecute, run } = setup({
					retryOnFail: false,
					onError: 'continueRegularOutput',
				});
				const runNodeSpy = vi.spyOn(workflowExecute, 'runNode').mockResolvedValue({
					data: [[{ json: { error: 'boom' } }]],
				});

				await run();

				expect(runNodeSpy).toHaveBeenCalledTimes(1);
			});

			it('should not retry a node that continues on error when its first item has no json', async () => {
				const { workflowExecute, run } = setup({ onError: 'continueRegularOutput' });
				const runNodeSpy = vi
					.spyOn(workflowExecute, 'runNode')
					.mockResolvedValue({ data: [[{ json: undefined } as unknown as INodeExecutionData]] });

				await run();

				expect(runNodeSpy).toHaveBeenCalledTimes(1);
			});
		});

		describe('after the execution is cancelled', () => {
			const setup = (nodeOverrides: Partial<INode> = {}) => {
				const retryNode: INode = {
					...createNodeData({ name: 'retryNode' }),
					retryOnFail: true,
					maxTries: 3,
					waitBetweenTries: 1,
					...nodeOverrides,
				};
				const workflow = new Workflow({
					id: 'test',
					nodes: [retryNode],
					connections: {},
					active: false,
					nodeTypes,
				});
				const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
				const workflowExecute = new WorkflowExecute(additionalData, 'manual');

				return { workflowExecute, workflow, retryNode };
			};

			it('should not retry a node that throws', async () => {
				const { workflowExecute, workflow, retryNode } = setup();
				let execution: ReturnType<WorkflowExecute['run']> | undefined;
				const runNodeSpy = vi.spyOn(workflowExecute, 'runNode').mockImplementation(async () => {
					execution!.cancel();
					throw new Error('aborted');
				});

				execution = workflowExecute.run({ workflow, startNode: retryNode });
				const result = await execution;

				expect(runNodeSpy).toHaveBeenCalledTimes(1);
				expect(result.data.resultData.error?.message).toBe('aborted');
			});

			it('should not retry a node that continues on error', async () => {
				const { workflowExecute, workflow, retryNode } = setup({
					onError: 'continueRegularOutput',
				});
				let execution: ReturnType<WorkflowExecute['run']> | undefined;
				const runNodeSpy = vi.spyOn(workflowExecute, 'runNode').mockImplementation(async () => {
					execution!.cancel();
					return { data: [[{ json: { error: 'aborted' } }]] };
				});

				execution = workflowExecute.run({ workflow, startNode: retryNode });
				await execution;

				expect(runNodeSpy).toHaveBeenCalledTimes(1);
			});

			it('should stop waiting between tries', async () => {
				const { workflowExecute, workflow, retryNode } = setup({ waitBetweenTries: 5000 });
				let execution: ReturnType<WorkflowExecute['run']> | undefined;
				const runNodeSpy = vi.spyOn(workflowExecute, 'runNode').mockImplementation(async () => {
					setTimeout(() => execution!.cancel(), 10);
					throw new Error('failed');
				});

				const startedAt = Date.now();
				execution = workflowExecute.run({ workflow, startNode: retryNode });
				await execution;

				expect(runNodeSpy).toHaveBeenCalledTimes(1);
				expect(Date.now() - startedAt).toBeLessThan(1000);
			});
		});
	});

	describe('v0 execution order', () => {
		const tests: WorkflowTestData[] = legacyWorkflowExecuteTests;

		const executionMode = 'manual';

		for (const testData of tests) {
			test(testData.description, async () => {
				const workflowInstance = new Workflow({
					id: 'test',
					nodes: testData.input.workflowData.nodes,
					connections: testData.input.workflowData.connections,
					active: false,
					nodeTypes,
					settings: {
						executionOrder: 'v0',
					},
				});

				const waitPromise = createDeferredPromise<IRun>();
				const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);

				const workflowExecute = new WorkflowExecute(additionalData, executionMode);

				const executionData = await workflowExecute.run({ workflow: workflowInstance });

				const result = await waitPromise.promise;

				// Check if the data from WorkflowExecute is identical to data received
				// by the webhooks
				expect(executionData).toEqual(result);

				// Check if the output data of the nodes is correct
				for (const nodeName of Object.keys(testData.output.nodeData)) {
					if (result.data.resultData.runData[nodeName] === undefined) {
						throw new UnexpectedError('Data for node is missing', { extra: { nodeName } });
					}

					const resultData = result.data.resultData.runData[nodeName].map((nodeData) => {
						if (nodeData.data === undefined) {
							return null;
						}
						return nodeData.data.main[0]!.map((entry) => entry.json);
					});

					expect(resultData).toEqual(testData.output.nodeData[nodeName]);
				}

				// Check if the nodes did execute in the correct order
				const nodeExecutionOrder: string[] = [];
				Object.entries(result.data.resultData.runData).forEach(([nodeName, taskDataArr]) => {
					taskDataArr.forEach((taskData) => {
						nodeExecutionOrder[taskData.executionIndex] = nodeName;
					});
				});
				expect(nodeExecutionOrder).toEqual(testData.output.nodeExecutionOrder);

				// Check if other data has correct value
				expect(result.finished).toEqual(true);
				expect(result.data.executionData!.contextData).toEqual({});
				expect(result.data.executionData!.nodeExecutionStack).toEqual([]);
				// Check if execution context was established
				expect(result.data.executionData!.runtimeData).toBeDefined();
				expect(result.data.executionData!.runtimeData).toHaveProperty('version', 1);
				expect(result.data.executionData!.runtimeData).toHaveProperty('establishedAt');
				expect(result.data.executionData!.runtimeData).toHaveProperty('source');
				expect(result.data.executionData!.runtimeData!.source).toEqual('manual');
				expect(typeof result.data.executionData!.runtimeData!.establishedAt).toBe('number');
				expect(result.data.executionData!.runtimeData!.establishedAt).toBeGreaterThan(0);
			});
		}
	});

	describe('v1 execution order', () => {
		const tests: WorkflowTestData[] = v1WorkflowExecuteTests;

		const executionMode = 'manual';
		const nodeTypes = Helpers.NodeTypes();

		for (const testData of tests) {
			test(testData.description, async () => {
				const workflowInstance = new Workflow({
					id: 'test',
					nodes: testData.input.workflowData.nodes,
					connections: testData.input.workflowData.connections,
					active: false,
					nodeTypes,
					settings: {
						executionOrder: 'v1',
					},
				});

				const waitPromise = createDeferredPromise<IRun>();
				const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);

				const workflowExecute = new WorkflowExecute(additionalData, executionMode);

				const executionData = await workflowExecute.run({ workflow: workflowInstance });

				const result = await waitPromise.promise;

				// Check if the data from WorkflowExecute is identical to data received
				// by the webhooks
				expect(executionData).toEqual(result);

				// Check if the output data of the nodes is correct
				for (const nodeName of Object.keys(testData.output.nodeData)) {
					if (result.data.resultData.runData[nodeName] === undefined) {
						throw new UnexpectedError('Data for node is missing', { extra: { nodeName } });
					}

					const resultData = result.data.resultData.runData[nodeName].map((nodeData) => {
						if (nodeData.data === undefined) {
							return null;
						}
						const toMap = testData.output.testAllOutputs
							? nodeData.data.main
							: [nodeData.data.main[0]!];
						return toMap.map((data) => data!.map((entry) => entry.json));
					});

					// expect(resultData).toEqual(testData.output.nodeData[nodeName]);
					expect(resultData).toEqual(testData.output.nodeData[nodeName]);
				}

				// Check if the nodes did execute in the correct order
				const nodeExecutionOrder: string[] = [];
				Object.entries(result.data.resultData.runData).forEach(([nodeName, taskDataArr]) => {
					taskDataArr.forEach((taskData) => {
						nodeExecutionOrder[taskData.executionIndex] = nodeName;
					});
				});
				expect(nodeExecutionOrder).toEqual(testData.output.nodeExecutionOrder);

				// Check if other data has correct value
				expect(result.finished).toEqual(true);
				expect(result.data.executionData!.contextData).toEqual({});
				expect(result.data.executionData!.nodeExecutionStack).toEqual([]);

				// Check if execution context was established
				expect(result.data.executionData!.runtimeData).toBeDefined();
				expect(result.data.executionData!.runtimeData).toHaveProperty('version', 1);
				expect(result.data.executionData!.runtimeData).toHaveProperty('establishedAt');
				expect(result.data.executionData!.runtimeData).toHaveProperty('source');
				expect(result.data.executionData!.runtimeData!.source).toEqual('manual');
				expect(typeof result.data.executionData!.runtimeData!.establishedAt).toBe('number');
				expect(result.data.executionData!.runtimeData!.establishedAt).toBeGreaterThan(0);
			});
		}
	});

	describe('v0 hook order', () => {
		const executionMode = 'manual';
		const executionOrder = 'v0';
		const nodeTypes = Helpers.NodeTypes();

		test("don't run hooks for siblings of the destination node", async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });
			const workflowInstance = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: trigger, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
			const runHookSpy = vi.spyOn(additionalData.hooks!, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);

			// ACT
			await workflowExecute.run({
				workflow: workflowInstance,
				startNode: trigger,
				destinationNode: {
					nodeName: 'node1',
					mode: 'inclusive',
				},
			});

			// ASSERT
			const workflowHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'workflowExecuteBefore' || call[0] === 'workflowExecuteAfter',
			);
			const nodeHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'nodeExecuteBefore' || call[0] === 'nodeExecuteAfter',
			);

			expect(workflowHooks.map((hook) => hook[0])).toEqual([
				'workflowExecuteBefore',
				'workflowExecuteAfter',
			]);

			expect(nodeHooks.map((hook) => ({ name: hook[0], node: hook[1][0] }))).toEqual([
				{ name: 'nodeExecuteBefore', node: 'trigger' },
				{ name: 'nodeExecuteAfter', node: 'trigger' },
				{ name: 'nodeExecuteBefore', node: 'node1' },
				{ name: 'nodeExecuteAfter', node: 'node1' },
			]);
		});

		test("don't run hooks if a node does not have input data", async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const workflowInstance = new DirectedGraph()
				.addNodes(trigger)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
			const runHookSpy = vi.spyOn(additionalData.hooks!, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);
			vi.spyOn(workflowExecute, 'ensureInputData').mockReturnValue(false);

			// ACT
			await workflowExecute.run({ workflow: workflowInstance, startNode: trigger });

			// ASSERT
			const workflowHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'workflowExecuteBefore' || call[0] === 'workflowExecuteAfter',
			);
			const nodeHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'nodeExecuteBefore' || call[0] === 'nodeExecuteAfter',
			);

			expect(workflowHooks.map((hook) => hook[0])).toEqual([
				'workflowExecuteBefore',
				'workflowExecuteAfter',
			]);

			expect(nodeHooks).toHaveLength(0);
		});

		test("don't execute destination node when mode is exclusive", async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });
			const workflowInstance = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: node1, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
			const runHookSpy = vi.spyOn(additionalData.hooks!, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);

			// ACT
			await workflowExecute.run({
				workflow: workflowInstance,
				startNode: trigger,
				destinationNode: {
					nodeName: 'node2',
					mode: 'exclusive',
				},
			});

			// ASSERT
			const nodeHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'nodeExecuteBefore' || call[0] === 'nodeExecuteAfter',
			);

			expect(nodeHooks.map((hook) => ({ name: hook[0], node: hook[1][0] }))).toEqual([
				{ name: 'nodeExecuteBefore', node: 'trigger' },
				{ name: 'nodeExecuteAfter', node: 'trigger' },
				{ name: 'nodeExecuteBefore', node: 'node1' },
				{ name: 'nodeExecuteAfter', node: 'node1' },
				// node2 should NOT appear here because mode is 'exclusive'
			]);
		});
	});

	describe('v1 hook order', () => {
		const executionMode = 'manual';
		const executionOrder = 'v1';
		const nodeTypes = Helpers.NodeTypes();

		test("don't run hooks for siblings of the destination node", async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });
			const workflowInstance = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: trigger, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
			const runHookSpy = vi.spyOn(additionalData.hooks!, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);

			// ACT
			await workflowExecute.run({
				workflow: workflowInstance,
				startNode: trigger,
				destinationNode: {
					nodeName: 'node1',
					mode: 'inclusive',
				},
			});

			// ASSERT
			const workflowHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'workflowExecuteBefore' || call[0] === 'workflowExecuteAfter',
			);
			const nodeHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'nodeExecuteBefore' || call[0] === 'nodeExecuteAfter',
			);

			expect(workflowHooks.map((hook) => hook[0])).toEqual([
				'workflowExecuteBefore',
				'workflowExecuteAfter',
			]);

			expect(nodeHooks.map((hook) => ({ name: hook[0], node: hook[1][0] }))).toEqual([
				{ name: 'nodeExecuteBefore', node: 'trigger' },
				{ name: 'nodeExecuteAfter', node: 'trigger' },
				{ name: 'nodeExecuteBefore', node: 'node1' },
				{ name: 'nodeExecuteAfter', node: 'node1' },
			]);
		});

		test("don't run hooks if a node does not have input data", async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const workflowInstance = new DirectedGraph()
				.addNodes(trigger)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
			const runHookSpy = vi.spyOn(additionalData.hooks!, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);
			vi.spyOn(workflowExecute, 'ensureInputData').mockReturnValue(false);

			// ACT
			await workflowExecute.run({ workflow: workflowInstance, startNode: trigger });

			// ASSERT
			const workflowHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'workflowExecuteBefore' || call[0] === 'workflowExecuteAfter',
			);
			const nodeHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'nodeExecuteBefore' || call[0] === 'nodeExecuteAfter',
			);

			expect(workflowHooks.map((hook) => hook[0])).toEqual([
				'workflowExecuteBefore',
				'workflowExecuteAfter',
			]);

			expect(nodeHooks).toHaveLength(0);
		});

		test("don't execute destination node when mode is exclusive", async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });
			const workflowInstance = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: node1, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
			const runHookSpy = vi.spyOn(additionalData.hooks!, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);

			// ACT
			await workflowExecute.run({
				workflow: workflowInstance,
				startNode: trigger,
				destinationNode: {
					nodeName: 'node2',
					mode: 'exclusive',
				},
			});

			// ASSERT
			const nodeHooks = runHookSpy.mock.calls.filter(
				(call) => call[0] === 'nodeExecuteBefore' || call[0] === 'nodeExecuteAfter',
			);

			expect(nodeHooks.map((hook) => ({ name: hook[0], node: hook[1][0] }))).toEqual([
				{ name: 'nodeExecuteBefore', node: 'trigger' },
				{ name: 'nodeExecuteAfter', node: 'trigger' },
				{ name: 'nodeExecuteBefore', node: 'node1' },
				{ name: 'nodeExecuteAfter', node: 'node1' },
				// node2 should NOT appear here because mode is 'exclusive'
			]);
		});
	});

	describe('workflowExecuteResume hook', () => {
		const executionMode = 'manual';
		const executionOrder = 'v1';
		const nodeTypes = Helpers.NodeTypes();

		test('should call workflowExecuteResume instead of workflowExecuteBefore when restartExecutionId is set', async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const workflowInstance = new DirectedGraph()
				.addNodes(trigger, node1)
				.addConnections({ from: trigger, to: node1 })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
			// Set restartExecutionId to simulate a resumed execution
			additionalData.restartExecutionId = 'previous-execution-id';
			const runHookSpy = vi.spyOn(additionalData.hooks!, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);

			// ACT
			await workflowExecute.run({ workflow: workflowInstance, startNode: trigger });

			// ASSERT
			const workflowHooks = runHookSpy.mock.calls.filter(
				(call) =>
					call[0] === 'workflowExecuteBefore' ||
					call[0] === 'workflowExecuteAfter' ||
					call[0] === 'workflowExecuteResume',
			);

			// Should have workflowExecuteResume instead of workflowExecuteBefore
			expect(workflowHooks.map((hook) => hook[0])).toEqual([
				'workflowExecuteResume',
				'workflowExecuteAfter',
			]);
		});

		test('should call workflowExecuteBefore when restartExecutionId is not set', async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const workflowInstance = new DirectedGraph()
				.addNodes(trigger, node1)
				.addConnections({ from: trigger, to: node1 })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const additionalData = Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>());
			// restartExecutionId is undefined by default
			const runHookSpy = vi.spyOn(additionalData.hooks!, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);

			// ACT
			await workflowExecute.run({ workflow: workflowInstance, startNode: trigger });

			// ASSERT
			const workflowHooks = runHookSpy.mock.calls.filter(
				(call) =>
					call[0] === 'workflowExecuteBefore' ||
					call[0] === 'workflowExecuteAfter' ||
					call[0] === 'workflowExecuteResume',
			);

			// Should have workflowExecuteBefore, not workflowExecuteResume
			expect(workflowHooks.map((hook) => hook[0])).toEqual([
				'workflowExecuteBefore',
				'workflowExecuteAfter',
			]);
		});
	});

	describe('run() destination filtering', () => {
		const executionMode = 'manual';
		const executionOrder = 'v1';
		const nodeTypes = Helpers.NodeTypes();

		test('includes non-main parent nodes in runNodeFilter when destination node is set', async () => {
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const agent = createNodeData({ name: 'agent' });
			const tool = createNodeData({ name: 'tool' });

			const workflow = new DirectedGraph()
				.addNodes(trigger, agent, tool)
				.addConnections(
					{ from: trigger, to: agent, type: NodeConnectionTypes.Main },
					{ from: tool, to: agent, type: NodeConnectionTypes.AiTool },
				)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder } });

			const workflowExecute = new WorkflowExecute(
				Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>()),
				executionMode,
			);

			await workflowExecute.run({
				workflow,
				startNode: trigger,
				destinationNode: { nodeName: agent.name, mode: 'inclusive' },
			});

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const runNodeFilter: string[] | undefined = (workflowExecute as any).runExecutionData
				.startData?.runNodeFilter;
			expect(runNodeFilter).toBeDefined();
			expect(runNodeFilter).toContain(trigger.name);
			expect(runNodeFilter).toContain(agent.name);
			expect(runNodeFilter).toContain(tool.name);
		});

		test('runs the tool nodes of an agent upstream of the destination node', async () => {
			const agentNodeType = modifyNode(passThroughNode)
				.return({
					actions: [
						{
							actionType: 'ExecutionNodeAction',
							nodeName: 'tool',
							input: { query: 'test input' },
							type: 'ai_tool',
							id: 'action_1',
							metadata: {},
						},
					],
					metadata: {},
				})
				.return((response) => [
					[
						{
							json: {
								toolResult:
									response?.actionResponses[0]?.data.data?.ai_tool?.[0]?.[0]?.json ?? null,
							},
						},
					],
				])
				.done();

			const trigger = createNodeData({ name: 'trigger', type: types.passThrough });
			const agent = createNodeData({ name: 'agent', type: 'agent' });
			const merge = createNodeData({ name: 'merge', type: types.passThrough });
			const tool = createNodeData({ name: 'tool', type: types.passThrough });
			const customNodeTypes = Helpers.NodeTypes({
				...nodeTypeArguments,
				agent: { type: agentNodeType, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(trigger, agent, merge, tool)
				.addConnections(
					{ from: trigger, to: agent, type: NodeConnectionTypes.Main },
					{ from: agent, to: merge, type: NodeConnectionTypes.Main },
					{ from: tool, to: agent, type: NodeConnectionTypes.AiTool },
				)
				.toWorkflow({
					name: '',
					active: false,
					nodeTypes: customNodeTypes,
					settings: { executionOrder },
				});

			const workflowExecute = new WorkflowExecute(
				Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>()),
				executionMode,
			);

			const result = await workflowExecute.run({
				workflow,
				startNode: trigger,
				destinationNode: { nodeName: merge.name, mode: 'inclusive' },
			});

			const runData = result.data.resultData.runData;
			expect(runData[tool.name][0].executionStatus).toBe('success');

			const agentRuns = runData[agent.name];
			expect(agentRuns[agentRuns.length - 1].data?.main?.[0]?.[0]?.json.toolResult).toMatchObject({
				query: 'test input',
				toolCallId: 'action_1',
			});
		});
	});

	it('preserves binary data grants when it reconstructs a full execution', async () => {
		const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
		const workflow = new DirectedGraph()
			.addNodes(trigger)
			.toWorkflow({ name: '', active: false, nodeTypes });
		const workflowExecute = new WorkflowExecute(
			Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>()),
			'manual',
			createRunExecutionData({ binaryDataAccess: ['binary-1'] }),
		);
		vi.spyOn(workflowExecute, 'processRunExecutionData').mockImplementationOnce(vi.fn());

		await workflowExecute.run({ workflow, startNode: trigger });

		expect(workflowExecute.getFullRunData(new Date()).data.binaryDataAccess).toEqual(['binary-1']);
	});

	describe('runPartialWorkflow2', () => {
		//                Dirty         ►
		// ┌───────┐1     ┌─────┐1     ┌─────┐
		// │trigger├──────►node1├──────►node2│
		// └───────┘      └─────┘      └─────┘
		test("deletes dirty nodes' run data", async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: node1, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes });
			const pinData: IPinData = {};
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { name: trigger.name } }])],
				[node1.name]: [toITaskData([{ data: { name: node1.name } }])],
				[node2.name]: [toITaskData([{ data: { name: node2.name } }])],
			};
			const dirtyNodeNames = [node1.name];
			const destinationNode: IDestinationNode = { nodeName: node2.name, mode: 'inclusive' };

			vi.spyOn(workflowExecute, 'processRunExecutionData').mockImplementationOnce(vi.fn());

			// ACT
			await workflowExecute.runPartialWorkflow2(
				workflow,
				runData,
				pinData,
				dirtyNodeNames,
				destinationNode,
			);

			// ASSERT
			const fullRunData = workflowExecute.getFullRunData(new Date());
			expect(fullRunData.data.resultData.runData).toHaveProperty(trigger.name);
			expect(fullRunData.data.resultData.runData).not.toHaveProperty(node1.name);
		});

		test('records the trigger that the partial execution reuses', async () => {
			const workflowExecute = new WorkflowExecute(
				Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>()),
				'manual',
			);
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, node1)
				.addConnections({ from: trigger, to: node1 })
				.toWorkflow({ name: '', active: false, nodeTypes });
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { name: trigger.name } }])],
			};
			vi.spyOn(workflowExecute, 'processRunExecutionData').mockImplementationOnce(vi.fn());

			await workflowExecute.runPartialWorkflow2(workflow, runData, {}, [], {
				nodeName: node1.name,
				mode: 'inclusive',
			});

			expect(workflowExecute.getFullRunData(new Date()).data.startData?.triggerNodeType).toBe(
				'n8n-nodes-base.manualTrigger',
			);
		});

		it('preserves binary data grants when it reconstructs a partial execution', async () => {
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const destination = createNodeData({ name: 'destination' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, destination)
				.addConnections({ from: trigger, to: destination })
				.toWorkflow({ name: '', active: false, nodeTypes });
			const workflowExecute = new WorkflowExecute(
				Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>()),
				'manual',
				createRunExecutionData({ binaryDataAccess: ['binary-1'] }),
			);
			vi.spyOn(workflowExecute, 'processRunExecutionData').mockImplementationOnce(vi.fn());

			await workflowExecute.runPartialWorkflow2(
				workflow,
				{ [trigger.name]: [toITaskData([{ data: { name: trigger.name } }])] },
				{},
				[],
				{ nodeName: destination.name, mode: 'inclusive' },
			);

			expect(workflowExecute.getFullRunData(new Date()).data.binaryDataAccess).toEqual([
				'binary-1',
			]);
		});

		//
		// ┌───────┐1  ┌────┐1
		// │trigger├───►set1├─┐ ┌─────┐    ►►
		// └───────┘   └────┘ └─►     │1  ┌───────────┐
		//              DR      │merge├───►destination│
		//             ┌────┐1┌─►     │   └───────────┘
		//             │set2├─┘ └─────┘
		//             └────┘
		test('deletes run data of children of dirty nodes as well', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');
			vi.spyOn(workflowExecute, 'processRunExecutionData').mockImplementationOnce(vi.fn());

			const recreateNodeExecutionStackSpy = vi.spyOn(
				partialExecutionUtils,
				'recreateNodeExecutionStack',
			);

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const set1 = createNodeData({ name: 'set1' });
			const set2 = createNodeData({ name: 'set2' });
			const merge = createNodeData({ name: 'merge' });
			const destination = createNodeData({ name: 'destination' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, set1, set2, merge, destination)
				.addConnections(
					{ from: trigger, to: set1 },
					{ from: trigger, to: set2 },
					{ from: set1, to: merge, inputIndex: 0 },
					{ from: set2, to: merge, inputIndex: 1 },
					{ from: merge, to: destination },
				)
				.toWorkflow({ name: '', active: false, nodeTypes });
			const pinData: IPinData = {};
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { node: 'trigger' } }])],
				[set1.name]: [toITaskData([{ data: { node: 'set1' } }])],
				[set2.name]: [toITaskData([{ data: { node: 'set2' } }])],
				[merge.name]: [toITaskData([{ data: { node: 'merge' } }])],
				[destination.name]: [toITaskData([{ data: { node: 'destination' } }])],
			};
			const dirtyNodeNames = [set2.name];
			const destinationNode: IDestinationNode = { nodeName: destination.name, mode: 'inclusive' };

			// ACT
			await workflowExecute.runPartialWorkflow2(
				workflow,
				runData,
				pinData,
				dirtyNodeNames,
				destinationNode,
			);

			// ASSERT
			expect(recreateNodeExecutionStackSpy).toHaveBeenCalledTimes(1);
			expect(recreateNodeExecutionStackSpy).toHaveBeenCalledWith(
				expect.any(DirectedGraph),
				new Set([merge, set2]),
				pick(runData, [trigger.name, set1.name]),
				pinData,
			);
		});

		//                 XX           ►►
		// ┌───────┐1     ┌─────┐1     ┌─────┐
		// │trigger├──────►node1├──────►node2│
		// └───────┘      └─────┘      └─────┘
		test('removes disabled nodes from the runNodeFilter, but not the graph', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1', disabled: true });
			const node2 = createNodeData({ name: 'node2' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: node1, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes });
			const pinData: IPinData = {};
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { name: trigger.name } }])],
				[node1.name]: [toITaskData([{ data: { name: node1.name } }])],
				[node2.name]: [toITaskData([{ data: { name: node2.name } }])],
			};
			const dirtyNodeNames: string[] = [];
			const destinationNode: IDestinationNode = { nodeName: node2.name, mode: 'inclusive' };

			const processRunExecutionDataSpy = vi
				.spyOn(workflowExecute, 'processRunExecutionData')
				.mockImplementationOnce(vi.fn());

			// ACT
			await workflowExecute.runPartialWorkflow2(
				workflow,
				runData,
				pinData,
				dirtyNodeNames,
				destinationNode,
			);

			// ASSERT
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const runNodeFilter: string[] = (workflowExecute as any).runExecutionData.startData
				?.runNodeFilter;
			expect(runNodeFilter).toContain(trigger.name);
			expect(runNodeFilter).toContain(node2.name);
			expect(runNodeFilter).not.toContain(node1.name);
			expect(processRunExecutionDataSpy).toHaveBeenCalledTimes(1);
			const nodes = Object.keys(processRunExecutionDataSpy.mock.calls[0][0].nodes);
			expect(nodes).toContain(trigger.name);
			expect(nodes).toContain(node2.name);
			expect(nodes).toContain(node1.name);
		});

		//                             ►►
		//                ┌────┐0     ┌─────────┐
		// ┌───────┐1     │    ├──────►afterLoop│
		// │trigger├───┬──►loop│1     └─────────┘
		// └───────┘   │  │    ├─┐
		//             │  └────┘ │
		//             │         │ ┌──────┐1
		//             │         └─►inLoop├─┐
		//             │           └──────┘ │
		//             └────────────────────┘
		test('passes filtered run data to `recreateNodeExecutionStack`', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const loop = createNodeData({ name: 'loop', type: 'n8n-nodes-base.splitInBatches' });
			const inLoop = createNodeData({ name: 'inLoop' });
			const afterLoop = createNodeData({ name: 'afterLoop' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, loop, inLoop, afterLoop)
				.addConnections(
					{ from: trigger, to: loop },
					{ from: loop, to: afterLoop },
					{ from: loop, to: inLoop, outputIndex: 1 },
					{ from: inLoop, to: loop },
				)
				.toWorkflow({ name: '', active: false, nodeTypes });

			const pinData: IPinData = {};
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { value: 1 } }])],
				[loop.name]: [toITaskData([{ data: { nodeName: loop.name }, outputIndex: 1 }])],
				[inLoop.name]: [toITaskData([{ data: { nodeName: inLoop.name } }])],
			};
			const dirtyNodeNames: string[] = [];

			vi.spyOn(workflowExecute, 'processRunExecutionData').mockImplementationOnce(vi.fn());
			const recreateNodeExecutionStackSpy = vi.spyOn(
				partialExecutionUtils,
				'recreateNodeExecutionStack',
			);

			// ACT
			await workflowExecute.runPartialWorkflow2(workflow, runData, pinData, dirtyNodeNames, {
				nodeName: afterLoop.name,
				mode: 'inclusive',
			});

			// ASSERT
			expect(recreateNodeExecutionStackSpy).toHaveBeenNthCalledWith(
				1,
				expect.any(DirectedGraph),
				expect.any(Set),
				// The run data should only contain the trigger node because the loop
				// node has no data on the done branch. That means we have to rerun the
				// whole loop, because we don't know how many iterations would be left.
				pick(runData, trigger.name),
				expect.any(Object),
			);
		});

		// ┌───────┐    ┌─────┐
		// │trigger├┬──►│node1│
		// └───────┘│   └─────┘
		//          │   ┌─────┐
		//          └──►│node2│
		//              └─────┘
		test('passes subgraph to `cleanRunData`', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: trigger, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes });

			const pinData: IPinData = {};
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { value: 1 } }])],
				[node1.name]: [toITaskData([{ data: { nodeName: node1.name } }])],
				[node2.name]: [toITaskData([{ data: { nodeName: node2.name } }])],
			};
			const dirtyNodeNames: string[] = [];

			vi.spyOn(workflowExecute, 'processRunExecutionData').mockImplementationOnce(vi.fn());
			const cleanRunDataSpy = vi.spyOn(partialExecutionUtils, 'cleanRunData');

			// ACT
			await workflowExecute.runPartialWorkflow2(workflow, runData, pinData, dirtyNodeNames, {
				nodeName: node1.name,
				mode: 'inclusive',
			});

			// ASSERT
			const subgraph = new DirectedGraph()
				.addNodes(trigger, node1)
				.addConnections({ from: trigger, to: node1 });
			expect(cleanRunDataSpy).toHaveBeenCalledTimes(2);
			expect(cleanRunDataSpy).toHaveBeenNthCalledWith(
				1,
				runData,
				subgraph,
				// first call with the dirty nodes, which are an empty set in this case
				new Set(),
			);
			expect(cleanRunDataSpy).toHaveBeenNthCalledWith(
				2,
				pick(runData, [trigger.name, node1.name]),
				subgraph,
				// second call with start nodes, which is the destination node in this
				// case
				new Set([node1]),
			);
		});

		//  DR          ►►              DR
		// ┌───────┐   ┌───────────┐   ┌─────────┐
		// │trigger├───►destination├───►dirtyNode│
		// └───────┘   └───────────┘   └─────────┘
		test('passes pruned dirty nodes to `cleanRunData`', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const destination = createNodeData({ name: 'destination' });
			const dirtyNode = createNodeData({ name: 'dirtyNode' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, destination, dirtyNode)
				.addConnections({ from: trigger, to: destination }, { from: destination, to: dirtyNode })
				.toWorkflow({ name: '', active: false, nodeTypes });

			const pinData: IPinData = {};
			const runData: IRunData = {};
			const dirtyNodeNames: string[] = [trigger.name, dirtyNode.name];

			vi.spyOn(workflowExecute, 'processRunExecutionData').mockImplementationOnce(vi.fn());
			const cleanRunDataSpy = vi.spyOn(partialExecutionUtils, 'cleanRunData');

			// ACT
			await workflowExecute.runPartialWorkflow2(workflow, runData, pinData, dirtyNodeNames, {
				nodeName: destination.name,
				mode: 'inclusive',
			});

			// ASSERT
			const subgraph = new DirectedGraph()
				.addNodes(trigger, destination)
				.addConnections({ from: trigger, to: destination });
			expect(cleanRunDataSpy).toHaveBeenCalledTimes(2);
			expect(cleanRunDataSpy).toHaveBeenNthCalledWith(
				1,
				runData,
				subgraph,
				// first call with the dirty nodes, which are an empty set in this case
				new Set([trigger]),
			);
		});

		//  ┌───────┐     ┌───────────┐
		//  │trigger├────►│agentNode  │
		//  └───────┘     └───────────┘
		//                       │ ┌──────┐
		//                       └─│ Tool │
		//                         └──────┘
		it('rewires graph for partial execution of tools', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');
			const nodeTypes = Helpers.NodeTypes();

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const tool = createNodeData({ name: 'tool', type: 'n8n-nodes-base.toolTest' });
			const agentNode = createNodeData({ name: 'agent' });

			const workflow = new DirectedGraph()
				.addNodes(trigger, tool, agentNode)
				.addConnections(
					{ from: trigger, to: agentNode },
					{ from: tool, to: agentNode, type: NodeConnectionTypes.AiTool },
				)
				.toWorkflow({ name: '', active: false, nodeTypes });
			const pinData: IPinData = {};
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { value: 1 } }])],
			};
			const dirtyNodeNames: string[] = [];

			const processRunExecutionDataSpy = vi
				.spyOn(workflowExecute, 'processRunExecutionData')
				.mockImplementationOnce(vi.fn());

			const expectedToolExecutor: INode = {
				name: 'PartialExecutionToolExecutor',
				disabled: false,
				type: '@n8n/n8n-nodes-langchain.toolExecutor',
				parameters: {
					query: {},
					toolName: '',
				},
				id: agentNode.id,
				typeVersion: 0,
				position: [0, 0],
			};

			const expectedTool = {
				...tool,
				rewireOutputLogTo: NodeConnectionTypes.AiTool,
			};

			const expectedGraph = new DirectedGraph()
				.addNodes(trigger, expectedToolExecutor, expectedTool)
				.addConnections({ from: trigger, to: expectedToolExecutor })
				.addConnections({
					from: expectedTool,
					to: expectedToolExecutor,
					type: NodeConnectionTypes.AiTool,
				})
				.toWorkflow({ ...workflow });

			// ACT
			await workflowExecute.runPartialWorkflow2(workflow, runData, pinData, dirtyNodeNames, {
				nodeName: tool.name,
				mode: 'inclusive',
			});

			// ASSERT
			expect(processRunExecutionDataSpy).toHaveBeenCalledTimes(1);
			expect(processRunExecutionDataSpy).toHaveBeenCalledWith(expectedGraph);
		});

		//                             ►►
		// ┌───────┐1     ┌─────┐1     ┌─────┐
		// │trigger├──────►node1├──────►node2│
		// └───────┘      └─────┘      └─────┘
		test('increments partial execution index starting with max index of previous runs', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			additionalData.hooks = mock<ExecutionLifecycleHooks>();
			// Touch the proxy property so vi.spyOn can find it.
			void additionalData.hooks.runHook;
			vi.spyOn(additionalData.hooks, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: node1, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes });
			const pinData: IPinData = {};
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { name: trigger.name } }], { executionIndex: 0 })],
				[node1.name]: [
					toITaskData([{ data: { name: node1.name } }], { executionIndex: 3 }),
					toITaskData([{ data: { name: node1.name } }], { executionIndex: 4 }),
				],
				[node2.name]: [toITaskData([{ data: { name: node2.name } }], { executionIndex: 2 })],
			};
			const dirtyNodeNames: string[] = [];
			const destinationNode = node2.name;

			const processRunExecutionDataSpy = vi.spyOn(workflowExecute, 'processRunExecutionData');

			// ACT
			await workflowExecute.runPartialWorkflow2(workflow, runData, pinData, dirtyNodeNames, {
				nodeName: destinationNode,
				mode: 'inclusive',
			});

			// ASSERT
			expect(processRunExecutionDataSpy).toHaveBeenCalledTimes(1);
			expect(additionalData.hooks?.runHook).toHaveBeenCalledWith('nodeExecuteBefore', [
				node2.name,
				expect.objectContaining({ executionIndex: 5 }),
			]);
		});

		//                ►►
		// ┌───────┐1     ┌─────┐1
		// │trigger├──────►node1|
		// └───────┘      └─────┘
		test('increments partial execution index starting with max index of 0 of previous runs', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			additionalData.hooks = mock<ExecutionLifecycleHooks>();
			// Touch the proxy property so vi.spyOn can find it.
			void additionalData.hooks.runHook;
			vi.spyOn(additionalData.hooks, 'runHook');

			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const workflow = new DirectedGraph()
				.addNodes(trigger, node1)
				.addConnections({ from: trigger, to: node1 })
				.toWorkflow({ name: '', active: false, nodeTypes });
			const pinData: IPinData = {};
			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { name: trigger.name } }], { executionIndex: 0 })],
				[node1.name]: [
					toITaskData([{ data: { name: node1.name } }], { executionIndex: 3 }),
					toITaskData([{ data: { name: node1.name } }], { executionIndex: 4 }),
				],
			};
			const dirtyNodeNames: string[] = [];
			const destinationNode = node1.name;

			const processRunExecutionDataSpy = vi.spyOn(workflowExecute, 'processRunExecutionData');

			// ACT
			await workflowExecute.runPartialWorkflow2(workflow, runData, pinData, dirtyNodeNames, {
				nodeName: destinationNode,
				mode: 'inclusive',
			});

			// ASSERT
			expect(processRunExecutionDataSpy).toHaveBeenCalledTimes(1);
			expect(additionalData.hooks?.runHook).toHaveBeenCalledWith('nodeExecuteBefore', [
				node1.name,
				expect.objectContaining({ executionIndex: 1 }),
			]);
		});

		//                    ►►
		// ┌─────┐1     ┌─────┐
		// │node1├──────►node2│
		// └─────┘      └─────┘
		test('should find closest parent with run data when no trigger exists', async () => {
			// ARRANGE
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });
			const workflow = new DirectedGraph()
				.addNodes(node1, node2)
				.addConnections({ from: node1, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes });

			const pinData: IPinData = {};
			const runData: IRunData = {
				[node1.name]: [toITaskData([{ data: { name: node1.name } }])],
			};
			const dirtyNodeNames: string[] = [];
			const destinationNode = node2.name;

			const processRunExecutionDataSpy = vi
				.spyOn(workflowExecute, 'processRunExecutionData')
				.mockImplementationOnce(vi.fn());

			// ACT
			await workflowExecute.runPartialWorkflow2(workflow, runData, pinData, dirtyNodeNames, {
				nodeName: destinationNode,
				mode: 'inclusive',
			});

			// ASSERT
			expect(processRunExecutionDataSpy).toHaveBeenCalledTimes(1);
		});

		//   XX                       ►►
		// ┌──────────┐1     ┌─────────────┐
		// │  source  ├─────►│ destination │
		// └──────────┘      └─────────────┘
		// `source` is the destination's only parent and it is disabled. The start-node
		// fallback skips it and finds no enabled parent with run data, so it throws a
		// UserError. Before the fix the disabled `source` (it has run data) was elected as
		// the start node and the subgraph search tripped a membership assertion.
		test('throws a user error when the only resolvable start node is disabled', async () => {
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const source = createNodeData({ name: 'source', disabled: true });
			const destination = createNodeData({ name: 'destination' });
			const workflow = new DirectedGraph()
				.addNodes(source, destination)
				.addConnections({ from: source, to: destination })
				.toWorkflow({ name: '', active: false, nodeTypes });

			const runData: IRunData = {
				[source.name]: [toITaskData([{ data: { name: source.name } }])],
			};

			// runPartialWorkflow2 is non-async; the user error is thrown synchronously.
			let error: unknown;
			try {
				await workflowExecute.runPartialWorkflow2(workflow, runData, {}, [], {
					nodeName: destination.name,
					mode: 'inclusive',
				});
			} catch (e) {
				error = e;
			}
			expect(error).toBeInstanceOf(UserError);
		});

		//   XX PD                            ►►
		// ┌─────────┐1   ┌────────┐1   ┌─────────────┐
		// │disabled1├───►│enabled1├───►│ destination │
		// └─────────┘    └────────┘    └─────────────┘
		// The fallback skips the disabled parent and walks up to `enabled1`, the closest
		// enabled parent with run data, so the run still starts from there.
		test('picks the closest enabled parent with run data, skipping disabled ones', async () => {
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');
			const processRunExecutionDataSpy = vi
				.spyOn(workflowExecute, 'processRunExecutionData')
				.mockImplementationOnce(vi.fn());
			const recreateNodeExecutionStackSpy = vi.spyOn(
				partialExecutionUtils,
				'recreateNodeExecutionStack',
			);

			const disabled1 = createNodeData({ name: 'disabled1', disabled: true });
			const enabled1 = createNodeData({ name: 'enabled1' });
			const destination = createNodeData({ name: 'destination' });
			const workflow = new DirectedGraph()
				.addNodes(disabled1, enabled1, destination)
				.addConnections({ from: disabled1, to: enabled1 }, { from: enabled1, to: destination })
				.toWorkflow({ name: '', active: false, nodeTypes });

			const runData: IRunData = {
				[disabled1.name]: [toITaskData([{ data: { name: disabled1.name } }])],
				[enabled1.name]: [toITaskData([{ data: { name: enabled1.name } }])],
			};
			const pinData: IPinData = {
				[disabled1.name]: [{ json: { name: disabled1.name } }],
			};

			await workflowExecute.runPartialWorkflow2(workflow, runData, pinData, [], {
				nodeName: destination.name,
				mode: 'inclusive',
			});

			// The subgraph is built from the enabled parent, not the disabled one.
			expect(processRunExecutionDataSpy).toHaveBeenCalledTimes(1);
			const subgraph = recreateNodeExecutionStackSpy.mock.calls[0][0];
			expect(subgraph.hasNode(enabled1.name)).toBe(true);
			expect(subgraph.hasNode(disabled1.name)).toBe(false);
		});

		//                       ►► XX
		// ┌─────────────┐1   ┌─────────────┐
		// │manualTrigger├───►│ destination │
		// └─────────────┘    └─────────────┘
		// The destination itself is disabled. The guard detects this before the subgraph
		// search and throws a UserError; without it the search would trip a membership
		// assertion on the (filtered-out) destination.
		test('throws a user error when the destination node is disabled', async () => {
			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const destination = createNodeData({ name: 'destination', disabled: true });
			const workflow = new DirectedGraph()
				.addNodes(trigger, destination)
				.addConnections({ from: trigger, to: destination })
				.toWorkflow({ name: '', active: false, nodeTypes });

			const runData: IRunData = {
				[trigger.name]: [toITaskData([{ data: { name: trigger.name } }])],
			};

			let error: unknown;
			try {
				await workflowExecute.runPartialWorkflow2(workflow, runData, {}, [], {
					nodeName: destination.name,
					mode: 'inclusive',
				});
			} catch (e) {
				error = e;
			}
			expect(error).toBeInstanceOf(UserError);
		});

		describe('gives a merge node the same inputs as a full run', () => {
			const append = { mode: 'append' };
			const chooseBranch = {
				mode: 'chooseBranch',
				chooseBranchMode: 'waitForAll',
				output: 'specifiedInput',
				useDataOfInput: 1,
			};

			function createMerge(parameters: INode['parameters']): INode {
				return {
					...createNodeData({ name: 'merge', type: 'n8n-nodes-base.merge', parameters }),
					typeVersion: 3,
				};
			}

			//                 ┌────┐ PD
			//            ┌───►│set1├─────┐
			//┌───────┐1  │    └────┘     │   ┌─────┐ ►►
			//│trigger├───┤               ├──►│merge│
			//└───────┘   │    ┌────┐     │   └─────┘
			//            └───►│set2├─────┘
			//                 └────┘
			function pinnedSibling(parameters: INode['parameters']) {
				const merge = createMerge(parameters);
				const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
				const set1 = createNodeData({ name: 'set1' });
				const set2 = createNodeData({ name: 'set2' });
				return new DirectedGraph()
					.addNodes(trigger, set1, set2, merge)
					.addConnections(
						{ from: trigger, to: set1 },
						{ from: trigger, to: set2 },
						{ from: set1, to: merge, inputIndex: 0 },
						{ from: set2, to: merge, inputIndex: 1 },
					);
			}

			//                      PD
			//┌───────┐1  ┌─────────────────┐0         ┌─────┐ ►►
			//│trigger├──►│http (error out.)├─────────►│merge│
			//└───────┘   └────────┬────────┘       ┌─►│     │
			//                    1│  ┌───────────┐ │  └─────┘
			//                     └─►│handleError├─┘
			//                        └───────────┘
			function pinnedErrorOutput(parameters: INode['parameters']) {
				const merge = createMerge(parameters);
				const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
				const http: INode = { ...createNodeData({ name: 'http' }), onError: 'continueErrorOutput' };
				const handleError = createNodeData({ name: 'handleError' });
				return new DirectedGraph()
					.addNodes(trigger, http, handleError, merge)
					.addConnections(
						{ from: trigger, to: http },
						{ from: http, to: merge, outputIndex: 0, inputIndex: 0 },
						{ from: http, to: handleError, outputIndex: 1 },
						{ from: handleError, to: merge, inputIndex: 1 },
					);
			}

			//┌───────┐1  ┌──┐1                ┌─────┐ ►►
			//│trigger├──►│if├────────────────►│merge│
			//└───────┘   └┬─┘            ┌───►│     │
			//            0│  ┌───────┐0  │    └─────┘
			//             └─►│onFalse├───┘
			//                └───────┘
			function unusedIfBranch(parameters: INode['parameters']) {
				const merge = createMerge(parameters);
				const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
				const ifNode = createNodeData({
					name: 'if',
					type: 'n8n-nodes-base.if',
					parameters: { conditions: { boolean: [{ value1: true, value2: true }] } },
				});
				const onFalse = createNodeData({ name: 'onFalse' });
				return new DirectedGraph()
					.addNodes(trigger, ifNode, onFalse, merge)
					.addConnections(
						{ from: trigger, to: ifNode },
						{ from: ifNode, to: merge, outputIndex: 0, inputIndex: 0 },
						{ from: ifNode, to: onFalse, outputIndex: 1 },
						{ from: onFalse, to: merge, inputIndex: 1 },
					);
			}

			test.each<{
				case: string;
				graph: DirectedGraph;
				pinData: IPinData;
				nodesRunBefore: string[];
				mergeRuns: boolean;
			}>([
				{
					case: 'a pinned input and an input that did not run yet, append',
					graph: pinnedSibling(append),
					pinData: { set1: [{ json: { name: 'set1' } }] },
					nodesRunBefore: ['trigger'],
					mergeRuns: true,
				},
				{
					case: 'a pinned input and an input that did not run yet, choose branch',
					graph: pinnedSibling(chooseBranch),
					pinData: { set1: [{ json: { name: 'set1' } }] },
					nodesRunBefore: ['trigger'],
					mergeRuns: true,
				},
				{
					case: 'an input pinned with no items, choose branch',
					graph: pinnedSibling(chooseBranch),
					pinData: { set1: [] },
					nodesRunBefore: ['trigger'],
					mergeRuns: false,
				},
				{
					case: 'the error output of a pinned node, append',
					graph: pinnedErrorOutput(append),
					pinData: { http: [{ json: { name: 'http' } }] },
					nodesRunBefore: ['trigger', 'http'],
					mergeRuns: true,
				},
				{
					case: 'the error output of a pinned node, choose branch',
					graph: pinnedErrorOutput(chooseBranch),
					pinData: { http: [{ json: { name: 'http' } }] },
					nodesRunBefore: ['trigger', 'http'],
					mergeRuns: false,
				},
				{
					case: 'an IF branch that had no items in the last run, append',
					graph: unusedIfBranch(append),
					pinData: {},
					nodesRunBefore: ['trigger', 'if'],
					mergeRuns: true,
				},
			])('$case', async ({ graph, pinData, nodesRunBefore, mergeRuns }) => {
				// ARRANGE
				const toWorkflow = () =>
					graph.toWorkflow({
						name: '',
						active: false,
						nodeTypes,
						settings: { executionOrder: 'v1' },
					});
				const fullRunPromise = createDeferredPromise<IRun>();
				const fullRunWorkflow = toWorkflow();
				await new WorkflowExecute(
					Helpers.WorkflowExecuteAdditionalData(fullRunPromise),
					'manual',
				).run({
					workflow: fullRunWorkflow,
					startNode: fullRunWorkflow.getNode('trigger')!,
					pinData,
				});
				const fullRunData = (await fullRunPromise.promise).data.resultData.runData;

				// ACT
				const partialRunPromise = createDeferredPromise<IRun>();
				await new WorkflowExecute(
					Helpers.WorkflowExecuteAdditionalData(partialRunPromise),
					'manual',
				).runPartialWorkflow2(
					toWorkflow(),
					structuredClone(pick(fullRunData, nodesRunBefore)),
					pinData,
					[],
					{ nodeName: 'merge', mode: 'inclusive' },
				);
				const partialRunData = (await partialRunPromise.promise).data.resultData.runData;

				// ASSERT
				const executedNodes = (runData: IRunData) =>
					Object.keys(runData)
						.filter((name) => !(name in pinData))
						.sort();
				expect(fullRunData.merge !== undefined).toBe(mergeRuns);
				expect(executedNodes(partialRunData)).toEqual(executedNodes(fullRunData));
				expect(partialRunData.merge?.[0]?.data).toEqual(fullRunData.merge?.[0]?.data);
			});

			test('runs a merge node that gets data on one input only when expressions run in the vm engine', async () => {
				// ARRANGE
				await Expression.initExpressionEngine({
					engine: 'vm',
					bridgeTimeout: 1000,
					bridgeMemoryLimit: 128,
					poolSize: 1,
					maxCodeCacheSize: 10,
				});

				try {
					const waitPromise = createDeferredPromise<IRun>();
					const workflow = unusedIfBranch(append).toWorkflow({
						name: '',
						active: false,
						nodeTypes,
						settings: { executionOrder: 'v1' },
					});
					const item = { json: { value: 1 } };
					const runData: IRunData = {
						trigger: [toITaskData([{ data: { value: 1 } }])],
						if: [{ ...toITaskData([]), data: { main: [[item], []] } }],
					};

					// ACT
					await new WorkflowExecute(
						Helpers.WorkflowExecuteAdditionalData(waitPromise),
						'manual',
					).runPartialWorkflow2(workflow, runData, {}, [], {
						nodeName: 'merge',
						mode: 'inclusive',
					});
					const result = await waitPromise.promise;

					// ASSERT
					expect(result.data.resultData.error).toBeUndefined();
					const mergeOutput = result.data.resultData.runData.merge?.[0]?.data?.main?.[0];
					expect(mergeOutput?.map(({ json }) => json)).toEqual([item.json]);
				} finally {
					await Expression.disposeExpressionEngine();
				}
			});
		});
	});

	describe('checkReadyForExecution', () => {
		const disabledNode = mock<INode>({ name: 'Disabled Node', disabled: true });
		const startNode = mock<INode>({ name: 'Start Node' });
		const unknownNode = mock<INode>({ name: 'Unknown Node', type: 'unknownNode' });

		let nodeParamIssuesSpy: MockInstance;

		const nodeTypes = mock<INodeTypes>();

		beforeEach(() => {
			nodeParamIssuesSpy = vi.spyOn(NodeHelpers, 'getNodeParametersIssues');
			nodeTypes.getByNameAndVersion.mockImplementation((type) => {
				// TODO: getByNameAndVersion signature needs to be updated to allow returning undefined
				if (type === 'unknownNode') return undefined as unknown as INodeType;
				return mock<INodeType>({
					description: {
						properties: [],
					},
				});
			});
		});
		const workflowExecute = new WorkflowExecute(
			mock<IWorkflowExecuteAdditionalData>({
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			}),
			'manual',
		);

		it('should return null if there are no nodes', () => {
			const workflow = new Workflow({
				nodes: [],
				connections: {},
				active: false,
				nodeTypes,
			});

			const issues = workflowExecute.checkReadyForExecution(workflow);
			expect(issues).toBe(null);
			expect(nodeTypes.getByNameAndVersion).not.toHaveBeenCalled();
			expect(nodeParamIssuesSpy).not.toHaveBeenCalled();
		});

		it('should return null if there are no enabled nodes', () => {
			const workflow = new Workflow({
				nodes: [disabledNode],
				connections: {},
				active: false,
				nodeTypes,
			});

			const issues = workflowExecute.checkReadyForExecution(workflow, {
				startNode: disabledNode.name,
			});
			expect(issues).toBe(null);
			expect(nodeTypes.getByNameAndVersion).toHaveBeenCalledTimes(1);
			expect(nodeParamIssuesSpy).not.toHaveBeenCalled();
		});

		it('should return typeUnknown for unknown nodes', () => {
			const workflow = new Workflow({
				nodes: [unknownNode],
				connections: {},
				active: false,
				nodeTypes,
			});

			const issues = workflowExecute.checkReadyForExecution(workflow, {
				startNode: unknownNode.name,
			});
			expect(issues).toEqual({ [unknownNode.name]: { typeUnknown: true } });
			expect(nodeTypes.getByNameAndVersion).toHaveBeenCalledTimes(2);
			expect(nodeParamIssuesSpy).not.toHaveBeenCalled();
		});

		it('should return issues for regular nodes', () => {
			const workflow = new Workflow({
				nodes: [startNode],
				connections: {},
				active: false,
				nodeTypes,
			});
			nodeParamIssuesSpy.mockReturnValue({ execution: false });

			const issues = workflowExecute.checkReadyForExecution(workflow, {
				startNode: startNode.name,
			});
			expect(issues).toEqual({ [startNode.name]: { execution: false } });
			expect(nodeTypes.getByNameAndVersion).toHaveBeenCalledTimes(2);
			expect(nodeParamIssuesSpy).toHaveBeenCalled();
		});

		it('should name the node when checking its parameters throws', () => {
			const workflow = new Workflow({
				nodes: [startNode],
				connections: {},
				active: false,
				nodeTypes,
			});
			const regexTimeout = new Error('Regular expression execution timed out');
			nodeParamIssuesSpy.mockImplementation(() => {
				throw regexTimeout;
			});

			expect(() =>
				workflowExecute.checkReadyForExecution(workflow, { startNode: startNode.name }),
			).toThrow(
				expect.objectContaining({
					message:
						'Could not check the parameters of node "Start Node": Regular expression execution timed out',
					cause: regexTimeout,
					level: 'error',
				}),
			);
		});

		it('should keep the level of a warning-level error when checking parameters throws', () => {
			const workflow = new Workflow({
				nodes: [startNode],
				connections: {},
				active: false,
				nodeTypes,
			});
			nodeParamIssuesSpy.mockImplementation(() => {
				throw new OperationalError('Regular expression execution timed out');
			});

			expect(() =>
				workflowExecute.checkReadyForExecution(workflow, { startNode: startNode.name }),
			).toThrow(expect.objectContaining({ level: 'warning' }));
		});

		it('should check destination node when mode is inclusive', () => {
			const trigger = mock<INode>({ name: 'trigger' });
			const node1 = mock<INode>({ name: 'node1' });
			const destination = mock<INode>({ name: 'destination' });

			const workflow = new Workflow({
				nodes: [trigger, node1, destination],
				connections: {
					trigger: { main: [[{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 }]] },
					node1: { main: [[{ node: 'destination', type: NodeConnectionTypes.Main, index: 0 }]] },
				},
				active: false,
				nodeTypes,
			});

			nodeParamIssuesSpy.mockReturnValue(null);
			nodeTypes.getByNameAndVersion.mockClear();
			nodeParamIssuesSpy.mockClear();

			const issues = workflowExecute.checkReadyForExecution(workflow, {
				destinationNode: { nodeName: 'destination', mode: 'inclusive' },
			});

			expect(issues).toBe(null);
			// Should check: trigger, node1, destination (3 nodes = 3 calls to getByNameAndVersion)
			expect(nodeTypes.getByNameAndVersion).toHaveBeenCalledTimes(3);
			expect(nodeParamIssuesSpy).toHaveBeenCalledTimes(3);
		});

		it('should not check destination node when mode is exclusive', () => {
			const trigger = mock<INode>({ name: 'trigger' });
			const node1 = mock<INode>({ name: 'node1' });
			const destination = mock<INode>({ name: 'destination' });

			const workflow = new Workflow({
				nodes: [trigger, node1, destination],
				connections: {
					trigger: { main: [[{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 }]] },
					node1: { main: [[{ node: 'destination', type: NodeConnectionTypes.Main, index: 0 }]] },
				},
				active: false,
				nodeTypes,
			});

			nodeParamIssuesSpy.mockReturnValue(null);
			nodeTypes.getByNameAndVersion.mockClear();
			nodeParamIssuesSpy.mockClear();

			const issues = workflowExecute.checkReadyForExecution(workflow, {
				destinationNode: { nodeName: 'destination', mode: 'exclusive' },
			});

			expect(issues).toBe(null);
			// Should check: trigger, node1 only (2 nodes = 2 calls to getByNameAndVersion)
			expect(nodeTypes.getByNameAndVersion).toHaveBeenCalledTimes(2);
			expect(nodeParamIssuesSpy).toHaveBeenCalledTimes(2);
		});

		it('should skip TOOL_EXECUTOR_NODE_NAME when node is undefined in destinationNode check', () => {
			const trigger = mock<INode>({ name: 'trigger' });
			const node1 = mock<INode>({ name: 'node1' });

			const workflow = new Workflow({
				nodes: [trigger, node1],
				connections: {
					trigger: { main: [[{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 }]] },
				},
				active: false,
				nodeTypes,
			});

			nodeParamIssuesSpy.mockReturnValue(null);
			nodeTypes.getByNameAndVersion.mockClear();
			nodeParamIssuesSpy.mockClear();

			// When TOOL_EXECUTOR_NODE_NAME is passed as destinationNode but doesn't exist in workflow.nodes,
			// it will be added to checkNodes (via getParentNodes + push), but should be skipped
			const issues = workflowExecute.checkReadyForExecution(workflow, {
				destinationNode: { nodeName: TOOL_EXECUTOR_NODE_NAME, mode: 'inclusive' },
			});

			expect(issues).toBe(null);
			expect(nodeTypes.getByNameAndVersion).not.toHaveBeenCalled();
			expect(nodeParamIssuesSpy).not.toHaveBeenCalled();
		});

		it('should skip TOOL_EXECUTOR_NODE_NAME when node is undefined in startNode check', () => {
			const trigger = mock<INode>({ name: 'trigger' });
			const node1 = mock<INode>({ name: 'node1' });

			const workflow = new Workflow({
				nodes: [trigger, node1],
				connections: {
					trigger: { main: [[{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 }]] },
				},
				active: false,
				nodeTypes,
			});

			nodeParamIssuesSpy.mockReturnValue(null);
			nodeTypes.getByNameAndVersion.mockClear();
			nodeParamIssuesSpy.mockClear();

			// When TOOL_EXECUTOR_NODE_NAME is passed as startNode but doesn't exist in workflow.nodes,
			// it will be added to checkNodes (via getChildNodes + push), but should be skipped
			const issues = workflowExecute.checkReadyForExecution(workflow, {
				startNode: TOOL_EXECUTOR_NODE_NAME,
			});

			expect(issues).toBe(null);
			expect(nodeTypes.getByNameAndVersion).not.toHaveBeenCalled();
			expect(nodeParamIssuesSpy).not.toHaveBeenCalled();
		});

		it('should skip undefined nodes', () => {
			const trigger = mock<INode>({ name: 'trigger' });
			const node1 = mock<INode>({ name: 'node1' });

			const workflow = new Workflow({
				nodes: [trigger, node1],
				connections: {
					trigger: { main: [[{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 }]] },
				},
				active: false,
				nodeTypes,
			});

			nodeParamIssuesSpy.mockReturnValue(null);
			nodeTypes.getByNameAndVersion.mockClear();
			nodeParamIssuesSpy.mockClear();

			// Test with a destination node that doesn't exist in the workflow
			// This will be added to checkNodes but should be skipped via the !node check
			const issues = workflowExecute.checkReadyForExecution(workflow, {
				destinationNode: { nodeName: 'nonexistentNode', mode: 'inclusive' },
			});

			expect(issues).toBe(null);
			expect(nodeTypes.getByNameAndVersion).not.toHaveBeenCalled();
			expect(nodeParamIssuesSpy).not.toHaveBeenCalled();
		});

		it('should check other nodes when TOOL_EXECUTOR_NODE_NAME is in checkNodes but skip it', () => {
			const trigger = mock<INode>({ name: 'trigger' });
			const node1 = mock<INode>({ name: 'node1' });
			const destination = mock<INode>({ name: 'destination' });

			const workflow = new Workflow({
				nodes: [trigger, node1, destination],
				connections: {
					trigger: { main: [[{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 }]] },
					node1: { main: [[{ node: 'destination', type: NodeConnectionTypes.Main, index: 0 }]] },
				},
				active: false,
				nodeTypes,
			});

			// Mock workflow.getParentNodes to include TOOL_EXECUTOR_NODE_NAME in the path
			// This simulates a scenario where TOOL_EXECUTOR_NODE_NAME would be in checkNodes
			// but doesn't exist in the workflow.nodes (e.g., dynamically added during execution)
			const originalGetParentNodes = workflow.getParentNodes.bind(workflow);
			vi.spyOn(workflow, 'getParentNodes').mockImplementation((nodeName) => {
				if (nodeName === 'destination') {
					// Return parent nodes including TOOL_EXECUTOR_NODE_NAME that doesn't exist in workflow.nodes
					return [TOOL_EXECUTOR_NODE_NAME, 'node1', 'trigger'];
				}
				return originalGetParentNodes(nodeName);
			});

			nodeParamIssuesSpy.mockReturnValue(null);
			nodeTypes.getByNameAndVersion.mockClear();
			nodeParamIssuesSpy.mockClear();

			const issues = workflowExecute.checkReadyForExecution(workflow, {
				destinationNode: { nodeName: 'destination', mode: 'inclusive' },
			});

			// Should not throw and should check other nodes but skip TOOL_EXECUTOR_NODE_NAME
			expect(issues).toBe(null);
			// Should check: node1, trigger, destination (3 nodes, skipping TOOL_EXECUTOR_NODE_NAME)
			expect(nodeTypes.getByNameAndVersion).toHaveBeenCalledTimes(3);
			expect(nodeParamIssuesSpy).toHaveBeenCalledTimes(3);
			// Verify TOOL_EXECUTOR_NODE_NAME was not checked (no call with TOOL_EXECUTOR_NODE_NAME as node type)
			const calledWithToolExecutor = nodeTypes.getByNameAndVersion.mock.calls.some(
				(call) => call[0] === TOOL_EXECUTOR_NODE_NAME,
			);
			expect(calledWithToolExecutor).toBe(false);
		});
	});

	describe('runNode', () => {
		const nodeTypes = mock<INodeTypes>();
		const triggerNode = mock<INode>();
		const closeFunctionSpy = vi.fn();
		const triggerResponse = mock<ITriggerResponse>({
			closeFunction: closeFunctionSpy,
			// This node should never trigger, or return
			manualTriggerFunction: async () => await new Promise(() => {}),
		});
		const triggerNodeType = mock<INodeType>({
			description: {
				properties: [],
			},
			execute: undefined,
			poll: undefined,
			webhook: undefined,
			async trigger() {
				return triggerResponse;
			},
		});

		beforeEach(() => {
			nodeTypes.getByNameAndVersion.mockReturnValue(triggerNodeType);
		});

		const workflow = new Workflow({
			nodeTypes,
			nodes: [triggerNode],
			connections: {},
			active: false,
		});

		const executionData = mock<IExecuteData>();
		const runExecutionData = mock<IRunExecutionData>();
		const additionalData = mock<IWorkflowExecuteAdditionalData>({
			webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
			formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
		});
		const abortController = new AbortController();
		const workflowExecute = new WorkflowExecute(additionalData, 'manual');

		test('should call closeFunction when manual trigger is aborted', async () => {
			const runPromise = workflowExecute.runNode(
				workflow,
				executionData,
				runExecutionData,
				0,
				additionalData,
				'manual',
				abortController.signal,
			);
			// Yield back to the event-loop to let async parts of `runNode` execute
			await new Promise((resolve) => setImmediate(resolve));

			let isSettled = false;
			void runPromise.then(() => {
				isSettled = true;
			});
			expect(isSettled).toBe(false);
			expect(abortController.signal.aborted).toBe(false);
			expect(closeFunctionSpy).not.toHaveBeenCalled();

			abortController.abort();
			await new Promise((resolve) => setImmediate(resolve));
			expect(closeFunctionSpy).toHaveBeenCalled();
		});
	});

	describe('continueErrorOutput pairedItem', () => {
		// Runs a node with the error output enabled on two input items. The node
		// returns `output` without pairing it, like a declarative node or a
		// programmatic node on its continue-on-fail path.
		const runWithErrorOutput = async (output: INodeExecutionData[]) => {
			// A modified node returns its predetermined output once, so build it per run.
			const nodeTypes = Helpers.NodeTypes({
				...nodeTypeArguments,
				twoItems: {
					type: modifyNode(passThroughNode)
						.return([[{ json: { city: 'a' } }, { json: { city: 'b' } }]])
						.done(),
					sourcePath: '',
				},
				unpaired: { type: modifyNode(passThroughNode).return([output]).done(), sourcePath: '' },
			});
			const trigger = createNodeData({ name: 'trigger', type: 'twoItems' });
			const node = {
				...createNodeData({ name: 'node', type: 'unpaired' }),
				onError: 'continueErrorOutput' as const,
			};
			const workflow = new DirectedGraph()
				.addNodes(trigger, node)
				.addConnections({ from: trigger, to: node, type: NodeConnectionTypes.Main })
				.toWorkflow({ name: '', active: false, nodeTypes });

			const workflowExecute = new WorkflowExecute(
				Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>()),
				'manual',
			);

			const result = await workflowExecute.run({ workflow, startNode: trigger });
			return result.data.resultData.runData[node.name][0].data!.main;
		};

		test('should pair success and error items with their input items', async () => {
			const [successOutput, errorOutput] = await runWithErrorOutput([
				{ json: { ok: true } },
				{ json: { error: 'boom' } },
			]);

			expect(successOutput).toEqual([{ json: { ok: true }, pairedItem: { item: 0 } }]);
			expect(errorOutput).toEqual([
				{ json: { city: 'b', error: 'boom' }, pairedItem: { item: 1 } },
			]);
		});

		test('should pair a single error item for several inputs with the first input', async () => {
			// Same rule as on the regular output: N inputs and one output item pair to item 0.
			const [successOutput, errorOutput] = await runWithErrorOutput([
				{ json: { error: 'whole batch failed' } },
			]);

			expect(successOutput).toEqual([]);
			expect(errorOutput).toEqual([
				{ json: { city: 'a', error: 'whole batch failed' }, pairedItem: { item: 0 } },
			]);
		});

		test.each([5, -1, NaN, null, undefined] as number[])(
			'should route an error item to the error output when its input item %s cannot be resolved',
			async (item) => {
				const [successOutput, errorOutput] = await runWithErrorOutput([
					{ json: { error: 'boom' }, pairedItem: { item } },
				]);

				expect(successOutput).toEqual([]);
				expect(errorOutput).toEqual([{ json: { error: 'boom' }, pairedItem: { item } }]);
			},
		);
	});

	describe('handleNodeErrorOutput', () => {
		const testNode: INode = {
			id: '1',
			name: 'Node1',
			type: 'test.set',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};

		const nodeType = mock<INodeType>({
			description: {
				name: 'test',
				displayName: 'test',
				defaultVersion: 1,
				properties: [],
				inputs: [{ type: NodeConnectionTypes.Main }],
				outputs: [
					{ type: NodeConnectionTypes.Main },
					{ type: NodeConnectionTypes.Main, category: 'error' },
				],
			},
		});

		const nodeTypes = mock<INodeTypes>();

		const workflow = new Workflow({
			id: 'test',
			nodes: [testNode],
			connections: {},
			active: false,
			nodeTypes,
		});

		const executionData = {
			node: workflow.nodes.Node1,
			data: {
				main: [
					[
						{
							json: { data: 'test' },
							pairedItem: { item: 0, input: 0 },
						},
					],
				],
			},
			source: {
				[NodeConnectionTypes.Main]: [
					{
						previousNode: 'previousNode',
						previousNodeOutput: 0,
						previousNodeRun: 0,
					},
				],
			},
		};

		const runExecutionData: IRunExecutionData = createRunExecutionData({
			resultData: {
				runData: {
					previousNode: [
						{
							data: {
								main: [[{ json: { someData: 'test' } }]],
							},
							source: [],
							startTime: 0,
							executionIndex: 0,
							executionTime: 0,
						},
					],
				},
			},
		});

		let workflowExecute: WorkflowExecute;

		beforeEach(() => {
			vi.clearAllMocks();

			nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);

			workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
				runExecutionData,
			);
		});

		test('should handle undefined error data input correctly', () => {
			const nodeSuccessData: INodeExecutionData[][] = [
				[undefined as unknown as INodeExecutionData],
			];
			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);
			expect(nodeSuccessData[0]).toEqual([]);
			expect(nodeSuccessData[1]).toEqual([]);
		});

		test('should handle empty input', () => {
			const nodeSuccessData: INodeExecutionData[][] = [[]];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			expect(nodeSuccessData[0]).toHaveLength(0);
			expect(nodeSuccessData[1]).toHaveLength(0);
		});

		test('should route error items to last output', () => {
			const nodeSuccessData: INodeExecutionData[][] = [
				[
					{
						json: { error: 'Test error', additionalData: 'preserved' },
						pairedItem: { item: 0, input: 0 },
					},
					{
						json: { regularData: 'success' },
						pairedItem: { item: 1, input: 0 },
					},
				],
			];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			expect(nodeSuccessData[0]).toEqual([
				{
					json: { additionalData: 'preserved', error: 'Test error' },
					pairedItem: { item: 0, input: 0 },
				},
				{ json: { regularData: 'success' }, pairedItem: { item: 1, input: 0 } },
			]);
			expect(nodeSuccessData[1]).toEqual([]);
		});

		test('should handle error in json with message property', () => {
			const nodeSuccessData: INodeExecutionData[][] = [
				[
					{
						json: {
							error: 'Error occurred',
							message: 'Error details',
						},
						pairedItem: { item: 0, input: 0 },
					},
				],
			];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			expect(nodeSuccessData[0]).toEqual([]);
			expect(nodeSuccessData[1]).toEqual([
				{
					json: {
						error: 'Error occurred',
						message: 'Error details',
						someData: 'test',
					},
					pairedItem: { item: 0, input: 0 },
				},
			]);
		});

		test.each([
			{
				name: 'details',
				json: { error: 'Error occurred', details: { httpCode: '500' } },
			},
			{
				name: 'message and details',
				json: {
					error: 'Error occurred',
					message: 'Error details',
					details: { httpCode: '500' },
				},
			},
		])('should handle error in json with $name properties', ({ json }) => {
			const nodeSuccessData: INodeExecutionData[][] = [
				[
					{
						json,
						pairedItem: { item: 0, input: 0 },
					},
				],
			];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			expect(nodeSuccessData[0]).toEqual([]);
			expect(nodeSuccessData[1]).toEqual([
				{
					json: {
						...json,
						someData: 'test',
					},
					pairedItem: { item: 0, input: 0 },
				},
			]);
		});

		test('should preserve pairedItem data when routing errors', () => {
			const nodeSuccessData: INodeExecutionData[][] = [
				[
					{
						json: { error: 'Test error' },
						pairedItem: [
							{ item: 0, input: 0 },
							{ item: 1, input: 1 },
						],
					},
				],
			];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			expect(nodeSuccessData[0]).toEqual([]);
			expect(nodeSuccessData[1]).toEqual([
				{
					json: { someData: 'test', error: 'Test error' },
					pairedItem: [
						{ item: 0, input: 0 },
						{ item: 1, input: 1 },
					],
				},
			]);
		});

		test('should route multiple error items correctly', () => {
			const nodeSuccessData: INodeExecutionData[][] = [
				[
					{
						json: { error: 'Error 1', data: 'preserved1' },
						pairedItem: { item: 0, input: 0 },
					},
					{
						json: { error: 'Error 2', data: 'preserved2' },
						pairedItem: { item: 1, input: 0 },
					},
				],
			];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			expect(nodeSuccessData[1]).toEqual([]);
			expect(nodeSuccessData[0]).toEqual([
				{
					json: { error: 'Error 1', data: 'preserved1' },
					pairedItem: { item: 0, input: 0 },
				},
				{
					json: { error: 'Error 2', data: 'preserved2' },
					pairedItem: { item: 1, input: 0 },
				},
			]);
		});

		test('should handle complex pairedItem data correctly', () => {
			const nodeSuccessData: INodeExecutionData[][] = [
				[
					{
						json: { error: 'Test error' },
						pairedItem: [
							{ item: 0, input: 0 },
							{ item: 1, input: 1 },
						],
					},
				],
			];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			expect(nodeSuccessData[0]).toEqual([]);
			expect(nodeSuccessData[1]).toEqual([
				{
					json: { someData: 'test', error: 'Test error' },
					pairedItem: [
						{ item: 0, input: 0 },
						{ item: 1, input: 1 },
					],
				},
			]);
		});

		test('should store plain input data in the error item of a Code node', () => {
			const codeNode: INode = { ...testNode, name: 'Code', type: 'n8n-nodes-base.code' };
			const codeWorkflow = new Workflow({
				id: 'test',
				nodes: [codeNode],
				connections: {},
				active: false,
				nodeTypes,
			});
			const inputItem = { json: { headers: { host: 'localhost' }, tags: ['a'] } };
			const codeExecutionData = {
				...executionData,
				node: codeWorkflow.nodes.Code,
				data: { main: [[inputItem]] },
			};
			workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
				createRunExecutionData({
					resultData: {
						runData: {
							previousNode: [
								{
									data: { main: [[inputItem]] },
									source: [],
									startTime: 0,
									executionIndex: 0,
									executionTime: 0,
								},
							],
						},
					},
				}),
			);
			const nodeSuccessData: INodeExecutionData[][] = [
				[{ json: { error: 'Test error' }, pairedItem: { item: 0, input: 0 } }],
			];

			workflowExecute.handleNodeErrorOutput(codeWorkflow, codeExecutionData, nodeSuccessData, 0);

			const [errorItem] = nodeSuccessData[1];
			expect(structuredClone(errorItem)).toEqual({
				json: { headers: { host: 'localhost' }, tags: ['a'], error: 'Test error' },
				pairedItem: { item: 0, input: 0 },
			});
		});

		test('should keep the input data of a node without proxies unchanged in the error item', () => {
			const inputJson: IDataObject = JSON.parse('{"constructor":"a","prototype":"b","list":[1]}');
			(inputJson.list as unknown[]).push(inputJson.list);
			workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
				createRunExecutionData({
					resultData: {
						runData: {
							previousNode: [
								{
									data: { main: [[{ json: inputJson }]] },
									source: [],
									startTime: 0,
									executionIndex: 0,
									executionTime: 0,
								},
							],
						},
					},
				}),
			);
			const nodeSuccessData: INodeExecutionData[][] = [
				[{ json: { error: 'Test error' }, pairedItem: { item: 0, input: 0 } }],
			];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			const [errorItem] = nodeSuccessData[1];
			expect(Object.keys(errorItem.json)).toEqual(['constructor', 'prototype', 'list', 'error']);
			expect(errorItem.json.list).toBe(inputJson.list);
		});

		test('should route an error item undecorated when its source points at a missing output', () => {
			const mismatchedSource = {
				...executionData,
				source: {
					[NodeConnectionTypes.Main]: [
						{ previousNode: 'previousNode', previousNodeOutput: 1, previousNodeRun: 0 },
					],
				},
			};
			const nodeSuccessData: INodeExecutionData[][] = [
				[{ json: { error: 'Test error' }, pairedItem: { item: 0, input: 0 } }],
			];

			workflowExecute.handleNodeErrorOutput(workflow, mismatchedSource, nodeSuccessData, 0);

			expect(nodeSuccessData[0]).toEqual([]);
			expect(nodeSuccessData[1]).toEqual([
				{ json: { error: 'Test error' }, pairedItem: { item: 0, input: 0 } },
			]);
		});

		test.each([
			{
				name: 'throws',
				getPairedItem: () => {
					throw new Error('paired item not found');
				},
			},
			{ name: 'returns null', getPairedItem: () => null as unknown as INodeExecutionData },
			{
				name: 'returns undefined',
				getPairedItem: () => undefined as unknown as INodeExecutionData,
			},
		])(
			'should route an error item undecorated when the paired item lookup $name',
			({ getPairedItem }) => {
				vi.spyOn(WorkflowDataProxy.prototype, 'resolvePairedItem').mockImplementation(
					getPairedItem,
				);
				const nodeSuccessData: INodeExecutionData[][] = [
					[{ json: { error: 'Test error' }, pairedItem: { item: 0, input: 0 } }],
				];

				workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

				expect(nodeSuccessData[0]).toEqual([]);
				expect(nodeSuccessData[1]).toEqual([
					{ json: { error: 'Test error' }, pairedItem: { item: 0, input: 0 } },
				]);
			},
		);

		test('should handle top-level error property correctly', () => {
			const nodeSuccessData: INodeExecutionData[][] = [
				[{ json: {}, error: { message: 'Test error' } as NodeApiError }],
			];

			workflowExecute.handleNodeErrorOutput(workflow, executionData, nodeSuccessData, 0);

			expect(nodeSuccessData[0]).toEqual([]);
			expect(nodeSuccessData[1]).toEqual([
				{ json: {}, error: { message: 'Test error' } as NodeApiError },
			]);
		});
	});

	describe('AI tool continue-on-fail default', () => {
		// Runs an AI tool node (rewireOutputLogTo === ai_tool) whose execute() throws,
		// wired to a downstream node that consumes its output (mirroring the agent that
		// reads the tool result), then returns the finished run for assertions.
		async function runFailingAiTool(nodeOverrides: Partial<INode> = {}) {
			const toolNodeTypes = mock<INodeTypes>();
			const toolNode: INode = {
				...createNodeData({ name: 'My Tool', type: 'test.tool' }),
				rewireOutputLogTo: NodeConnectionTypes.AiTool,
				...nodeOverrides,
			};
			const consumer = createNodeData({ name: 'Consumer', type: 'test.consumer' });

			const throwingType = mock<INodeType>({
				description: {
					name: 'test.tool',
					displayName: 'Test Tool',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute() {
					throw new NodeOperationError(toolNode, 'boom');
				},
			});
			const successType = mock<INodeType>({
				description: {
					name: 'test.consumer',
					displayName: 'Test Consumer',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute() {
					return [[{ json: { consumed: true } }]];
				},
			});
			toolNodeTypes.getByNameAndVersion.mockImplementation((type) =>
				type === 'test.tool' ? throwingType : successType,
			);

			const workflow = new DirectedGraph()
				.addNodes(toolNode, consumer)
				.addConnections({ from: toolNode, to: consumer })
				.toWorkflow({ name: '', active: false, nodeTypes: toolNodeTypes });

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [{ node: toolNode, data: { main: [[{ json: {} }]] }, source: null }],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: null,
				},
			});
			// @ts-expect-error private data
			workflowExecute.runExecutionData = runExecutionData;

			return await workflowExecute.processRunExecutionData(workflow);
		}

		it('continues the workflow and surfaces the error on the ai_tool channel by default', async () => {
			const result = await runFailingAiTool();

			// Workflow did not halt: the downstream consumer still ran.
			expect(result.finished).toBe(true);
			expect(result.data.resultData.error).toBeUndefined();
			expect(result.data.resultData.runData.Consumer).toBeDefined();

			// The tool run is recorded as an error (canvas shows red)...
			const toolRun = result.data.resultData.runData['My Tool'][0];
			expect(toolRun.executionStatus).toBe('error');
			expect(toolRun.error?.message).toBe('boom');

			// ...and the error is surfaced on the ai_tool channel for the agent.
			expect(toolRun.data?.[NodeConnectionTypes.AiTool]).toEqual([[{ json: { error: 'boom' } }]]);
		});

		it("halts the workflow when onError is explicitly 'stopWorkflow'", async () => {
			const result = await runFailingAiTool({ onError: 'stopWorkflow' });

			// Explicit opt-out wins: the workflow stops as it did before the default changed.
			expect(result.finished).not.toBe(true);
			expect(result.data.resultData.error?.message).toBe('boom');
		});
	});

	describe('resuming Execute Workflow node after sub-workflow error', () => {
		// With Execute Workflow nodes, if the sub errors after it resumes
		// the resume must fail the node via the node's normal onError
		// handling instead of resuming as a success with input passthrough.
		// The sub-workflow error is carried onto the stack entry as `metadata.resumeError`.
		const SUB_ERROR = 'Sub-workflow error';
		const SUB_NODE = 'Execute Sub-workflow';
		const SUB_EXECUTION = { executionId: 'child-execution-id', workflowId: 'child-workflow-id' };

		// Plain object (not a mock) so `description.outputs` stays a real array for
		// NodeHelpers.getNodeOutputs (used when routing the error output). The node must
		// NOT run on resume — returning passthrough data is the very bug the fix prevents.
		const nodeType = (name: string) =>
			({
				description: {
					name,
					displayName: name,
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				execute: async () => [[{ json: { ran: true } }]],
			}) as unknown as INodeType;

		async function runResumedSubError(
			nodeOverrides: Partial<INode> = {},
			metadataExtras: ITaskMetadata = {},
		): Promise<{ result: IRun; runNodeCalls: number }> {
			const subNode: INode = {
				...createNodeData({ name: SUB_NODE, type: 'sub' }),
				...nodeOverrides,
			};
			const afterNode = createNodeData({ name: 'After', type: 'after' });

			const nodeTypes = mock<INodeTypes>();
			nodeTypes.getByNameAndVersion.mockImplementation((type) => nodeType(type));

			const workflow = new DirectedGraph()
				.addNodes(subNode, afterNode)
				.addConnections({ from: subNode, to: afterNode })
				.toWorkflow({ name: '', active: false, nodeTypes });

			const workflowExecute = new WorkflowExecute(
				Helpers.WorkflowExecuteAdditionalData(createDeferredPromise<IRun>()),
				'manual',
			);

			const runNodeSpy = vi.spyOn(
				workflowExecute as unknown as { runNode: WorkflowExecute['runNode'] },
				'runNode',
			);

			const runExecutionData = createRunExecutionData({
				resultData: { runData: { [SUB_NODE]: [mock<ITaskData>()] }, lastNodeExecuted: SUB_NODE },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: subNode,
							data: { main: [[{ json: { in: 1 } }]] },
							source: null,
							metadata: {
								resumeError: { name: 'NodeOperationError', message: SUB_ERROR },
								subExecution: SUB_EXECUTION,
								...metadataExtras,
							},
						} as unknown as IExecuteData,
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: null,
				},
			});

			// Mark as a resumed waiting execution so `handleWaitingState` runs.
			runExecutionData.waitTill = new Date('3000-01-01T00:00:00.000Z');
			// @ts-expect-error private data
			workflowExecute.runExecutionData = runExecutionData;

			const result = await workflowExecute.processRunExecutionData(workflow);
			return { result, runNodeCalls: runNodeSpy.mock.calls.length };
		}

		const lastRun = (result: IRun) => result.data.resultData.runData[SUB_NODE].at(-1)!;

		it('runs a waiting node again when the resume mode requires execution', async () => {
			// The waiting node must execute again instead of passing its input through.
			const { result } = await runResumedSubError(
				{},
				{ resumeError: undefined, resumeMode: 'reexecute' },
			);
			expect(result.status).toBe('success');
			expect(lastRun(result).data?.main?.[0]?.[0]?.json).toEqual({ ran: true });
		});

		it('should halt the parent execution when onError = stopWorkflow', async () => {
			const { result } = await runResumedSubError({ onError: 'stopWorkflow' });

			expect(result.status).toBe('error');
			expect(result.data.resultData.error?.message).toBe(SUB_ERROR);
			expect(lastRun(result).executionStatus).toBe('error');
		});

		it('should not re-run the sub-workflow when the node has retryOnFail', async () => {
			const { result, runNodeCalls } = await runResumedSubError({
				onError: 'stopWorkflow',
				retryOnFail: true,
				maxTries: 2,
				waitBetweenTries: 0,
			});

			expect(result.status).toBe('error');
			expect(result.data.resultData.error?.message).toBe(SUB_ERROR);
			// The error already happened in sub-workflow, so the node must run
			// exactly once; retryOnFail must not re-execute it.
			expect(runNodeCalls).toBe(1);
		});

		it('should route the error to the error output onError = continueErrorOutput', async () => {
			const { result } = await runResumedSubError({ onError: 'continueErrorOutput' });

			expect(result.status).toBe('success');
			expect(result.data.resultData.error).toBeUndefined();
			expect(lastRun(result).data?.main?.[0] ?? []).toEqual([]);
			// Error gets added to `json.error` with no other node output
			expect(lastRun(result).data?.main?.[1]?.[0]?.json?.error).toBe(SUB_ERROR);
		});

		// `continueRegularOutput` and `continueOnFail` both continue the
		// workflow with an error item in `json.error`.
		it.each([{ onError: 'continueRegularOutput' as const }, { continueOnFail: true }])(
			'should emit an error item in `json.error` and continues with %o',
			async (nodeOverrides) => {
				const { result } = await runResumedSubError(nodeOverrides);

				expect(result.status).toBe('success');
				expect(result.data.resultData.error).toBeUndefined();
				const errorItem = lastRun(result).data?.main?.[0]?.[0];
				expect(errorItem?.json?.error).toBe(SUB_ERROR);
				// The error item must keep item lineage (one entry per input item) and
				// link to the failed child execution, like a live node failure would.
				expect(errorItem?.pairedItem).toEqual([{ item: 0 }]);
				expect(errorItem?.metadata).toEqual({ subExecution: SUB_EXECUTION });
			},
		);

		it('should restore a dynamic-credential stash also when the resume carries a sub-workflow error', async () => {
			const { result } = await runResumedSubError(
				{ onError: 'continueRegularOutput' },
				{ dynamicCredentialsUsage: { attemptedDynamicCredentials: true } },
			);

			expect(result.status).toBe('success');
			const run = lastRun(result);
			expect(run.attemptedDynamicCredentials).toBe(true);
			expect(run.usedDynamicCredentials).toBeUndefined();
		});
	});

	describe('prepareWaitingToExecution', () => {
		let runExecutionData: IRunExecutionData;
		let workflowExecute: WorkflowExecute;

		beforeEach(() => {
			runExecutionData = createRunExecutionData();
			workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
				runExecutionData,
			);
		});

		test('should initialize waitingExecutionSource if undefined', () => {
			runExecutionData.executionData!.waitingExecutionSource = null;
			const nodeName = 'testNode';
			const numberOfConnections = 2;
			const runIndex = 0;

			workflowExecute.prepareWaitingToExecution(nodeName, numberOfConnections, runIndex);

			expect(runExecutionData.executionData?.waitingExecutionSource).toBeDefined();
		});

		test('should create arrays of correct length with null values', () => {
			const nodeName = 'testNode';
			const numberOfConnections = 3;
			const runIndex = 0;
			runExecutionData.executionData!.waitingExecution[nodeName] = {};

			workflowExecute.prepareWaitingToExecution(nodeName, numberOfConnections, runIndex);

			const nodeWaiting = runExecutionData.executionData!.waitingExecution[nodeName];
			const nodeWaitingSource = runExecutionData.executionData!.waitingExecutionSource![nodeName];

			expect(nodeWaiting[runIndex].main).toHaveLength(3);
			expect(nodeWaiting[runIndex].main).toEqual([null, null, null]);
			expect(nodeWaitingSource[runIndex].main).toHaveLength(3);
			expect(nodeWaitingSource[runIndex].main).toEqual([null, null, null]);
		});

		test('should work with zero connections', () => {
			const nodeName = 'testNode';
			const numberOfConnections = 0;
			const runIndex = 0;
			runExecutionData.executionData!.waitingExecution[nodeName] = {};

			workflowExecute.prepareWaitingToExecution(nodeName, numberOfConnections, runIndex);

			expect(
				runExecutionData.executionData!.waitingExecution[nodeName][runIndex].main,
			).toHaveLength(0);
			expect(
				runExecutionData.executionData!.waitingExecutionSource![nodeName][runIndex].main,
			).toHaveLength(0);
		});

		test('should handle multiple run indices', () => {
			const nodeName = 'testNode';
			const numberOfConnections = 2;
			runExecutionData.executionData!.waitingExecution[nodeName] = {};

			workflowExecute.prepareWaitingToExecution(nodeName, numberOfConnections, 0);
			workflowExecute.prepareWaitingToExecution(nodeName, numberOfConnections, 1);

			const nodeWaiting = runExecutionData.executionData!.waitingExecution[nodeName];
			const nodeWaitingSource = runExecutionData.executionData!.waitingExecutionSource![nodeName];

			expect(nodeWaiting[0].main).toHaveLength(2);
			expect(nodeWaiting[1].main).toHaveLength(2);
			expect(nodeWaitingSource[0].main).toHaveLength(2);
			expect(nodeWaitingSource[1].main).toHaveLength(2);
		});
	});

	describe('prepareConnectionInputData', () => {
		// Legacy (v0) order with the first input dead-padded: data delivered
		// through a loop-back edge is used, data from upstream keeps the drop.
		const workflow = new Workflow({
			id: 'test',
			nodes: [
				{
					parameters: {},
					id: 'uuid-1',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0],
				},
				{
					parameters: {},
					id: 'uuid-2',
					name: 'Loop',
					type: 'n8n-nodes-base.merge',
					typeVersion: 2.1,
					position: [200, 0],
				},
			],
			connections: {
				Start: { main: [[{ node: 'Loop', type: NodeConnectionTypes.Main, index: 0 }]] },
				Loop: { main: [[{ node: 'Loop', type: NodeConnectionTypes.Main, index: 1 }]] },
			},
			active: false,
			nodeTypes: Helpers.NodeTypes(),
			settings: { executionOrder: 'v0' },
		});
		const node = workflow.getNode('Loop')!;
		const nodeType = workflow.nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
		const workflowExecute = new WorkflowExecute(mock<IWorkflowExecuteAdditionalData>(), 'manual');
		const loopBackItems = [{ json: { attempt: 1 } }];

		const prepare = (previousNode: string) =>
			// @ts-expect-error private method
			workflowExecute.prepareConnectionInputData(
				workflow,
				nodeType,
				undefined,
				node,
				{ main: [[], loopBackItems] },
				{ main: [null, { previousNode }] },
			);

		test('should use data a node sent to a later input of itself', () => {
			expect(prepare('Loop')).toEqual(loopBackItems);
		});

		test('should skip the run when the data came from an upstream node', () => {
			expect(prepare('Start')).toBeNull();
		});
	});

	describe('incomingConnectionIsEmpty', () => {
		let workflowExecute: WorkflowExecute;

		beforeEach(() => {
			workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
			);
		});

		test('should return true when there are no input connections', () => {
			const result = workflowExecute.incomingConnectionIsEmpty({}, [], 0);
			expect(result).toBe(true);
		});

		test('should return true when all input connections have no data', () => {
			const runData: IRunData = {
				node1: [
					{
						source: [],
						data: { main: [[], []] },
						startTime: 0,
						executionIndex: 0,
						executionTime: 0,
					},
				],
			};

			const inputConnections: IConnection[] = [
				{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 },
				{ node: 'node1', type: NodeConnectionTypes.Main, index: 1 },
			];

			const result = workflowExecute.incomingConnectionIsEmpty(runData, inputConnections, 0);
			expect(result).toBe(true);
		});

		test('should return true when input connection node does not exist in runData', () => {
			const runData: IRunData = {};
			const inputConnections: IConnection[] = [
				{ node: 'nonexistentNode', type: NodeConnectionTypes.Main, index: 0 },
			];

			const result = workflowExecute.incomingConnectionIsEmpty(runData, inputConnections, 0);
			expect(result).toBe(true);
		});

		test('should return false when any input connection has data', () => {
			const runData: IRunData = {
				node1: [
					{
						source: [],
						data: {
							main: [[{ json: { data: 'test' } }], []],
						},
						startTime: 0,
						executionIndex: 0,
						executionTime: 0,
					},
				],
			};

			const inputConnections: IConnection[] = [
				{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 },
				{ node: 'node1', type: NodeConnectionTypes.Main, index: 1 },
			];

			const result = workflowExecute.incomingConnectionIsEmpty(runData, inputConnections, 0);
			expect(result).toBe(false);
		});

		test('should check correct run index', () => {
			const runData: IRunData = {
				node1: [
					{
						source: [],
						data: {
							main: [[]],
						},
						startTime: 0,
						executionIndex: 0,
						executionTime: 0,
					},
					{
						source: [],
						data: {
							main: [[{ json: { data: 'test' } }]],
						},
						startTime: 0,
						executionIndex: 1,
						executionTime: 0,
					},
				],
			};

			const inputConnections: IConnection[] = [
				{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 },
			];

			expect(workflowExecute.incomingConnectionIsEmpty(runData, inputConnections, 0)).toBe(true);
			expect(workflowExecute.incomingConnectionIsEmpty(runData, inputConnections, 1)).toBe(false);
		});

		test('should handle undefined data in runData correctly', () => {
			const runData: IRunData = {
				node1: [
					{
						source: [],
						startTime: 0,
						executionIndex: 0,
						executionTime: 0,
					},
				],
			};

			const inputConnections: IConnection[] = [
				{ node: 'node1', type: NodeConnectionTypes.Main, index: 0 },
			];

			const result = workflowExecute.incomingConnectionIsEmpty(runData, inputConnections, 0);
			expect(result).toBe(true);
		});
	});

	describe('moveNodeMetadata', () => {
		let runExecutionData: IRunExecutionData;
		let workflowExecute: WorkflowExecute;
		const parentExecution = mock<RelatedExecution>();

		beforeEach(() => {
			runExecutionData = createRunExecutionData();
			workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
				runExecutionData,
			);
		});

		test('should do nothing when there is no metadata', () => {
			runExecutionData.resultData.runData = {
				node1: [{ startTime: 0, executionTime: 0, source: [], executionIndex: 0 }],
			};

			workflowExecute.moveNodeMetadata();

			expect(runExecutionData.resultData.runData.node1[0].metadata).toBeUndefined();
		});

		test('should merge metadata into runData for single node', () => {
			runExecutionData.resultData.runData = {
				node1: [{ startTime: 0, executionTime: 0, source: [], executionIndex: 0 }],
			};
			runExecutionData.executionData!.metadata = {
				node1: [{ parentExecution }],
			};

			workflowExecute.moveNodeMetadata();

			expect(runExecutionData.resultData.runData.node1[0].metadata).toEqual({ parentExecution });
		});

		test('should merge metadata into runData for multiple nodes', () => {
			runExecutionData.resultData.runData = {
				node1: [{ startTime: 0, executionTime: 0, source: [], executionIndex: 0 }],
				node2: [{ startTime: 0, executionTime: 0, source: [], executionIndex: 1 }],
			};
			runExecutionData.executionData!.metadata = {
				node1: [{ parentExecution }],
				node2: [{ subExecutionsCount: 4 }],
			};

			workflowExecute.moveNodeMetadata();

			const { runData } = runExecutionData.resultData;
			expect(runData.node1[0].metadata).toEqual({ parentExecution });
			expect(runData.node2[0].metadata).toEqual({ subExecutionsCount: 4 });
		});

		test('should preserve existing metadata when merging', () => {
			runExecutionData.resultData.runData = {
				node1: [
					{
						startTime: 0,
						executionIndex: 0,
						executionTime: 0,
						source: [],
						metadata: { subExecutionsCount: 4 },
					},
				],
			};
			runExecutionData.executionData!.metadata = {
				node1: [{ parentExecution }],
			};

			workflowExecute.moveNodeMetadata();

			expect(runExecutionData.resultData.runData.node1[0].metadata).toEqual({
				parentExecution,
				subExecutionsCount: 4,
			});
		});

		test('should handle multiple run indices', () => {
			runExecutionData.resultData.runData = {
				node1: [
					{ startTime: 0, executionTime: 0, source: [], executionIndex: 0 },
					{ startTime: 0, executionTime: 0, source: [], executionIndex: 1 },
				],
			};
			runExecutionData.executionData!.metadata = {
				node1: [{ parentExecution }, { subExecutionsCount: 4 }],
			};

			workflowExecute.moveNodeMetadata();

			const { runData } = runExecutionData.resultData;
			expect(runData.node1[0].metadata).toEqual({ parentExecution });
			expect(runData.node1[1].metadata).toEqual({ subExecutionsCount: 4 });
		});
	});

	describe('getFullRunData', () => {
		afterAll(() => {
			vi.useRealTimers();
		});

		test('should return complete IRun object with all properties correctly set', () => {
			const runExecutionData = mock<IRunExecutionData>();

			const workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
				runExecutionData,
			);

			const startedAt = new Date('2023-01-01T00:00:00.000Z');
			vi.useFakeTimers().setSystemTime(startedAt);

			const result1 = workflowExecute.getFullRunData(startedAt);

			expect(result1).toEqual({
				data: runExecutionData,
				mode: 'manual',
				startedAt,
				stoppedAt: startedAt,
				storedAt: 'db',
				status: 'new',
			});

			const stoppedAt = new Date('2023-01-01T00:00:10.000Z');
			vi.setSystemTime(stoppedAt);
			// @ts-expect-error read-only property
			workflowExecute.status = 'running';

			const result2 = workflowExecute.getFullRunData(startedAt);

			expect(result2).toEqual({
				data: runExecutionData,
				mode: 'manual',
				startedAt,
				stoppedAt,
				storedAt: 'db',
				status: 'running',
			});
		});
	});

	describe('processSuccessExecution', () => {
		const startedAt: Date = new Date('2023-01-01T00:00:00.000Z');
		const workflow = new Workflow({
			id: 'test',
			nodes: [],
			connections: {},
			active: false,
			nodeTypes: mock<INodeTypes>(),
		});

		let runExecutionData: IRunExecutionData;
		let workflowExecute: WorkflowExecute;
		let additionalData: IWorkflowExecuteAdditionalData;

		beforeEach(() => {
			runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: null,
				},
			});
			additionalData = mock();
			additionalData.hooks = mock<ExecutionLifecycleHooks>();

			workflowExecute = new WorkflowExecute(additionalData, 'manual', runExecutionData);

			// Touch the proxy property so vi.spyOn can find it.
			void additionalData.hooks.runHook;
			vi.spyOn(additionalData.hooks, 'runHook').mockResolvedValue(undefined);
			vi.spyOn(workflowExecute, 'moveNodeMetadata').mockImplementation(() => {});
		});

		test('should handle different workflow completion scenarios', async () => {
			// Test successful execution
			const successResult = await workflowExecute.processSuccessExecution(startedAt, workflow);
			expect(successResult.status).toBe('success');
			expect(successResult.finished).toBe(true);

			// Test execution with wait
			runExecutionData.waitTill = new Date('2024-01-01');
			const waitResult = await workflowExecute.processSuccessExecution(startedAt, workflow);
			expect(waitResult.status).toBe('waiting');
			expect(waitResult.waitTill).toEqual(runExecutionData.waitTill);

			// Test execution with error
			const testError = new Error('Test error') as ExecutionBaseError;

			// Reset the status since it was changed by previous tests
			// @ts-expect-error read-only property
			workflowExecute.status = 'new';
			runExecutionData.waitTill = undefined;

			const errorResult = await workflowExecute.processSuccessExecution(
				startedAt,
				workflow,
				testError,
			);

			expect(errorResult.data.resultData.error).toBeDefined();
			expect(errorResult.data.resultData.error?.message).toBe('Test error');

			// Test canceled execution
			const cancelError = new Error('Workflow execution canceled') as ExecutionBaseError;
			const cancelResult = await workflowExecute.processSuccessExecution(
				startedAt,
				workflow,
				cancelError,
			);
			expect(cancelResult.data.resultData.error).toBeDefined();
			expect(cancelResult.data.resultData.error?.message).toBe('Workflow execution canceled');
		});

		test('should handle static data, hooks, and cleanup correctly', async () => {
			// Mock static data change
			workflow.staticData.__dataChanged = true;
			workflow.staticData.testData = 'changed';

			// Mock cleanup function that's actually a promise
			let cleanupCalled = false;
			const mockCleanupPromise = new Promise<void>((resolve) => {
				setTimeout(() => {
					cleanupCalled = true;
					resolve();
				}, 0);
			});

			const result = await workflowExecute.processSuccessExecution(
				startedAt,
				workflow,
				undefined,
				mockCleanupPromise,
			);

			// Verify static data handling
			expect(result).toBeDefined();
			expect(workflowExecute.moveNodeMetadata).toHaveBeenCalled();
			expect(additionalData.hooks?.runHook).toHaveBeenCalledWith('workflowExecuteAfter', [
				result,
				workflow.staticData,
			]);

			// Verify cleanup was called
			await mockCleanupPromise;
			expect(cleanupCalled).toBe(true);
		});

		test('should capture stoppedAt timestamp after all processing completes', async () => {
			const startedAt = new Date('2023-01-01T00:00:00.000Z');

			let cleanupExecuted = false;
			let cleanupTimestamp: Date | null = null;
			const closeFunction = new Promise<void>((resolve) => {
				setTimeout(() => {
					cleanupExecuted = true;
					cleanupTimestamp = new Date();
					resolve();
				}, 50);
			});

			const result = await workflowExecute.processSuccessExecution(
				startedAt,
				workflow,
				undefined,
				closeFunction,
			);

			// Verify cleanup was executed
			expect(cleanupExecuted).toBe(true);
			// Verify stoppedAt is after cleanup completed
			expect(result.stoppedAt!.getTime()).toBeGreaterThanOrEqual(cleanupTimestamp!.getTime());
			// Verify stoppedAt is after startedAt
			expect(result.stoppedAt!.getTime()).toBeGreaterThan(result.startedAt.getTime());
		});

		test('should use explicit stoppedAt when provided to getFullRunData', () => {
			const startedAt = new Date('2023-01-01T00:00:00.000Z');
			const explicitStoppedAt = new Date('2023-01-01T00:00:05.500Z');

			const result = workflowExecute.getFullRunData(startedAt, explicitStoppedAt);

			expect(result.startedAt).toEqual(startedAt);
			expect(result.stoppedAt).toEqual(explicitStoppedAt);
			expect(result.stoppedAt!.getTime() - result.startedAt.getTime()).toBe(5500);
		});

		test('should default to current time when stoppedAt not provided to getFullRunData', () => {
			const startedAt = new Date('2023-01-01T00:00:00.000Z');
			const currentTime = new Date('2023-01-01T00:00:03.250Z');
			vi.useFakeTimers().setSystemTime(currentTime);

			const result = workflowExecute.getFullRunData(startedAt);

			expect(result.startedAt).toEqual(startedAt);
			expect(result.stoppedAt).toEqual(currentTime);

			vi.useRealTimers();
		});
	});

	describe('assignPairedItems', () => {
		let workflowExecute: WorkflowExecute;

		beforeEach(() => {
			workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
			);
		});

		test('should handle undefined node output', () => {
			const result = workflowExecute.assignPairedItems(
				undefined,
				mock<IExecuteData>({ data: { main: [] } }),
			);
			expect(result).toBeNull();
		});

		test('should auto-fix pairedItem for single input/output scenario', () => {
			const nodeOutput = [[{ json: { test: true } }]];
			const executionData = mock<IExecuteData>({ data: { main: [[{ json: { input: true } }]] } });

			const result = workflowExecute.assignPairedItems(nodeOutput, executionData);

			expect(result?.[0][0].pairedItem).toEqual({ item: 0 });
		});

		test('should auto-fix pairedItem when number of items match', () => {
			const nodeOutput = [[{ json: { test: 1 } }, { json: { test: 2 } }]];
			const executionData = mock<IExecuteData>({
				data: { main: [[{ json: { input: 1 } }, { json: { input: 2 } }]] },
			});

			const result = workflowExecute.assignPairedItems(nodeOutput, executionData);

			expect(result?.[0][0].pairedItem).toEqual({ item: 0 });
			expect(result?.[0][1].pairedItem).toEqual({ item: 1 });
		});

		test('should not modify existing pairedItem data', () => {
			const existingPairedItem = { item: 5, input: 2 };
			const nodeOutput = [[{ json: { test: true }, pairedItem: existingPairedItem }]];
			const executionData = mock<IExecuteData>({ data: { main: [[{ json: { input: true } }]] } });

			const result = workflowExecute.assignPairedItems(nodeOutput, executionData);

			expect(result?.[0][0].pairedItem).toEqual(existingPairedItem);
		});

		test('should process multiple output branches correctly', () => {
			const nodeOutput = [[{ json: { test: 1 } }], [{ json: { test: 2 } }]];
			const executionData = mock<IExecuteData>({ data: { main: [[{ json: { input: true } }]] } });

			const result = workflowExecute.assignPairedItems(nodeOutput, executionData);

			expect(result?.[0][0].pairedItem).toEqual({ item: 0 });
			expect(result?.[1][0].pairedItem).toEqual({ item: 0 });
		});

		test('should auto-fix pairedItem for single output from multiple inputs', () => {
			// Simulates aggregating multiple items into one (e.g., Code node combining data)
			const nodeOutput = [[{ json: { combined: 'result' } }]];
			const executionData = mock<IExecuteData>({
				data: { main: [[{ json: { a: 1 } }, { json: { b: 2 } }, { json: { c: 3 } }]] },
			});

			const result = workflowExecute.assignPairedItems(nodeOutput, executionData);

			expect(result?.[0][0].pairedItem).toEqual({ item: 0 });
		});

		test('should not auto-fix when output count differs from input count (except single output)', () => {
			// 2 inputs → 3 outputs: ambiguous, cannot auto-fix
			const nodeOutput = [[{ json: { x: 1 } }, { json: { y: 2 } }, { json: { z: 3 } }]];
			const executionData = mock<IExecuteData>({
				data: { main: [[{ json: { a: 1 } }, { json: { b: 2 } }]] },
			});

			const result = workflowExecute.assignPairedItems(nodeOutput, executionData);

			// pairedItem should remain undefined (not auto-fixed)
			expect(result?.[0][0].pairedItem).toBeUndefined();
			expect(result?.[0][1].pairedItem).toBeUndefined();
			expect(result?.[0][2].pairedItem).toBeUndefined();
		});

		test('should fill empty output slots with empty arrays', () => {
			// Execute Sub-workflow < v1.3 with "Continue" on error writes successful items to
			// output 0 and the error for item i to output i, so earlier slots stay empty.
			const nodeOutput: INodeExecutionData[][] = [];
			nodeOutput[0] = [
				{ json: { n: 1 }, pairedItem: { item: 0 } },
				{ json: { n: 2 }, pairedItem: { item: 1 } },
			];
			nodeOutput[2] = [{ json: { error: 'Item 3 failed' }, pairedItem: { item: 2 } }];
			const executionData = mock<IExecuteData>({
				data: { main: [[{ json: { n: 1 } }, { json: { n: 2 } }, { json: { n: 3 } }]] },
			});

			const result = workflowExecute.assignPairedItems(nodeOutput, executionData);

			expect(result).toEqual([
				[
					{ json: { n: 1 }, pairedItem: { item: 0 } },
					{ json: { n: 2 }, pairedItem: { item: 1 } },
				],
				[],
				[{ json: { error: 'Item 3 failed' }, pairedItem: { item: 2 } }],
			]);
		});
	});

	describe('ensureInputData', () => {
		const node: INode = {
			id: '1',
			name: 'TestNode',
			type: 'test.set',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};
		const parentNode: INode = {
			id: '2',
			name: 'ParentNode',
			type: 'test.set',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};
		const runExecutionData = mock<IRunExecutionData>({
			executionData: {
				nodeExecutionStack: [],
			},
		});
		const workflow = new Workflow({
			id: 'test',
			nodes: [],
			connections: {},
			active: false,
			nodeTypes: mock(),
		});

		let executionData: IExecuteData;
		let workflowExecute: WorkflowExecute;
		beforeEach(() => {
			executionData = {
				node,
				data: {},
				source: null,
			};
			workflowExecute = new WorkflowExecute(
				mock<IWorkflowExecuteAdditionalData>({
					webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
					formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				}),
				'manual',
				runExecutionData,
			);
			vi.resetAllMocks();
		});

		test('should return true when node has no input connections', () => {
			workflow.nodes = {};
			workflow.setConnections({});

			const hasInputData = workflowExecute.ensureInputData(workflow, node, executionData);

			expect(hasInputData).toBe(true);
		});

		test('should return false when execution data does not have main connection', () => {
			workflow.nodes = {
				[node.name]: node,
				[parentNode.name]: parentNode,
			};

			workflow.setConnections({
				[parentNode.name]: {
					main: [[{ node: node.name, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			});

			const hasInputData = workflowExecute.ensureInputData(workflow, node, executionData);

			expect(hasInputData).toBe(false);
			expect(runExecutionData.executionData?.nodeExecutionStack).toContain(executionData);
		});

		test('should return true when input data is available for force input node execution', () => {
			workflow.nodes = {
				[node.name]: node,
				[parentNode.name]: parentNode,
			};

			workflow.setConnections({
				[parentNode.name]: {
					main: [[{ node: node.name, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			});

			executionData.data = { main: [[{ json: { test: 'data' } }]] };

			const hasInputData = workflowExecute.ensureInputData(workflow, node, executionData);

			expect(hasInputData).toBe(true);
		});

		test('should return false when input data is not available for force input node execution', () => {
			workflow.nodes = {
				[node.name]: node,
				[parentNode.name]: parentNode,
			};

			workflow.setConnections({
				[parentNode.name]: {
					main: [[{ node: node.name, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			});

			executionData.data = { main: [null] };

			const hasInputData = workflowExecute.ensureInputData(workflow, node, executionData);

			expect(hasInputData).toBe(false);
			expect(runExecutionData.executionData?.nodeExecutionStack).toContain(executionData);
		});
	});

	describe('customOperations', () => {
		const nodeTypes = mock<INodeTypes>();

		const runExecutionData = mock<IRunExecutionData>();
		const additionalData = mock<IWorkflowExecuteAdditionalData>({
			webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
			formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
		});
		const workflowExecute = new WorkflowExecute(additionalData, 'manual');

		const testCases: Array<{
			title: string;
			parameters?: INode['parameters'];
			forceCustomOperation?: INode['forceCustomOperation'];
			expectedOutput: IDataObject | undefined;
		}> = [
			{
				title: 'only parameters are set',
				parameters: { resource: 'test', operation: 'test1' },
				forceCustomOperation: undefined,
				expectedOutput: { data: [[{ json: { customOperationsRun: 1 } }]], hints: [] },
			},
			{
				title: 'both parameters and forceCustomOperation are set',
				parameters: { resource: 'test', operation: 'test1' },
				forceCustomOperation: { resource: 'test', operation: 'test2' },
				expectedOutput: { data: [[{ json: { customOperationsRun: 2 } }]], hints: [] },
			},
			{
				title: 'only forceCustomOperation is set',
				parameters: undefined,
				forceCustomOperation: { resource: 'test', operation: 'test1' },
				expectedOutput: { data: [[{ json: { customOperationsRun: 1 } }]], hints: [] },
			},
			{
				title: 'neither option is set',
				parameters: undefined,
				forceCustomOperation: undefined,
				expectedOutput: { data: undefined },
			},
			{
				title: 'non relevant parameters are set',
				parameters: { test: 1 },
				forceCustomOperation: undefined,
				expectedOutput: { data: undefined },
			},
			{
				title: 'only parameter.resource is set',
				parameters: { resource: 'test' },
				forceCustomOperation: undefined,
				expectedOutput: { data: undefined },
			},
			{
				title: 'only parameter.operation is set',
				parameters: { operation: 'test1' },
				forceCustomOperation: undefined,
				expectedOutput: { data: undefined },
			},
			{
				title: 'unknown parameter.resource is set',
				parameters: { resource: 'unknown', operation: 'test1' },
				forceCustomOperation: undefined,
				expectedOutput: { data: undefined },
			},
			{
				title: 'unknown parameter.operation is set',
				parameters: { resource: 'test', operation: 'unknown' },
				forceCustomOperation: undefined,
				expectedOutput: { data: undefined, hints: [] },
			},
		];
		testCases.forEach(({ title, parameters, forceCustomOperation, expectedOutput }) => {
			test(`should execute customOperations - ${title}`, async () => {
				const testNode = mock<INode>({
					name: 'nodeName',
					parameters,
					forceCustomOperation,
				});

				const workflow = new Workflow({
					nodeTypes,
					nodes: [testNode],
					connections: {},
					active: false,
				});

				const executionData: IExecuteData = {
					node: testNode,
					data: { main: [[{ json: {} }]] },
					source: null,
				};

				const nodeType = mock<INodeType>({
					description: {
						properties: [],
					},
					execute: undefined,
					customOperations: {
						test: {
							async test1(this: IExecuteFunctions) {
								return [[{ json: { customOperationsRun: 1 } }]];
							},
							async test2(this: IExecuteFunctions) {
								return [[{ json: { customOperationsRun: 2 } }]];
							},
						},
					},
				});

				nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);

				const runPromise = workflowExecute.runNode(
					workflow,
					executionData,
					runExecutionData,
					0,
					additionalData,
					'manual',
				);

				const result = await runPromise;

				expect(result).toEqual(expectedOutput);
			});
		});
	});

	describe('error chunk handling', () => {
		const nodeTypes = mock<INodeTypes>();
		let workflowExecute: WorkflowExecute;
		let additionalData: IWorkflowExecuteAdditionalData;
		let runExecutionData: IRunExecutionData;
		let mockHooks: ExecutionLifecycleHooks;

		beforeEach(() => {
			runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: null,
				},
			});

			mockHooks = mock<ExecutionLifecycleHooks>();
			additionalData = mock<IWorkflowExecuteAdditionalData>({
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				encryptedRunnerIdentity: undefined,
			});
			additionalData.hooks = mockHooks;
			additionalData.currentNodeExecutionIndex = 0;

			workflowExecute = new WorkflowExecute(additionalData, 'manual', runExecutionData);

			// Touch the proxy property so vi.spyOn can find it.
			void mockHooks.runHook;
			vi.spyOn(mockHooks, 'runHook').mockResolvedValue(undefined);
		});

		test('should send error chunk when workflow execution fails', async () => {
			// ARRANGE
			const errorNode: INode = {
				id: '1',
				name: 'ErrorNode',
				type: 'test.error',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			const nodeOperationError = new NodeOperationError(errorNode, 'Node execution failed');
			nodeOperationError.description = 'A detailed error description';

			const errorNodeType = mock<INodeType>({
				description: {
					name: 'test.error',
					displayName: 'Test Error Node',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute() {
					throw nodeOperationError;
				},
			});

			nodeTypes.getByNameAndVersion.mockReturnValue(errorNodeType);

			const workflow = new Workflow({
				id: 'test',
				nodes: [errorNode],
				connections: {},
				active: false,
				nodeTypes,
			});

			const waitPromise = createDeferredPromise<IRun>();
			const testAdditionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			testAdditionalData.hooks = mockHooks;

			// ACT
			try {
				await workflowExecute.run({ workflow, startNode: errorNode });
			} catch {
				// Expected to throw
			}

			// ASSERT
			expect(mockHooks.runHook).toHaveBeenCalledWith('sendChunk', [
				{
					type: 'error',
					content: 'A detailed error description',
					metadata: {
						nodeId: errorNode.id,
						nodeName: errorNode.name,
						runIndex: 0,
						itemIndex: 0,
					},
				},
			]);
		});

		test('should send error chunk when workflow execution fails with NodeApiError', async () => {
			// ARRANGE
			const errorNode: INode = {
				id: 'error-node-id',
				name: 'ErrorNode',
				type: 'test.error',
				typeVersion: 1,
				position: [100, 200],
				parameters: {},
			};

			const nodeApiError = new NodeApiError(errorNode, { message: 'API request failed' });
			nodeApiError.description = 'The API returned an error';

			const errorNodeType = mock<INodeType>({
				description: {
					name: 'test.error',
					displayName: 'Test Error Node',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute() {
					throw nodeApiError;
				},
			});

			nodeTypes.getByNameAndVersion.mockReturnValue(errorNodeType);

			const workflow = new Workflow({
				id: 'test',
				nodes: [errorNode],
				connections: {},
				active: false,
				nodeTypes,
			});

			const waitPromise = createDeferredPromise<IRun>();
			const testAdditionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			testAdditionalData.hooks = mockHooks;

			// ACT
			try {
				await workflowExecute.run({ workflow, startNode: errorNode });
			} catch {
				// Expected to throw
			}

			// ASSERT
			expect(mockHooks.runHook).toHaveBeenCalledWith('sendChunk', [
				{
					type: 'error',
					content: 'The API returned an error',
					metadata: {
						nodeId: errorNode.id,
						nodeName: errorNode.name,
						runIndex: 0,
						itemIndex: 0,
					},
				},
			]);
		});

		test('should not send error chunk when workflow execution succeeds', async () => {
			// ARRANGE
			const successNode: INode = {
				id: '1',
				name: 'SuccessNode',
				type: 'test.success',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			const successNodeType = mock<INodeType>({
				description: {
					name: 'test.success',
					displayName: 'Test Success Node',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute() {
					return [[{ json: { success: true } }]];
				},
			});

			nodeTypes.getByNameAndVersion.mockReturnValue(successNodeType);

			const workflow = new Workflow({
				id: 'test',
				nodes: [successNode],
				connections: {},
				active: false,
				nodeTypes,
			});

			const waitPromise = createDeferredPromise<IRun>();
			const testAdditionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			testAdditionalData.hooks = mockHooks;

			// ACT
			await workflowExecute.run({ workflow, startNode: successNode });

			// ASSERT
			expect(mockHooks.runHook).not.toHaveBeenCalledWith('sendChunk', expect.anything());
		});

		test('should send error chunk when workflow execution fails with NodeOperationError', async () => {
			// ARRANGE
			const errorNode: INode = {
				id: '1',
				name: 'ErrorNode',
				type: 'test.error',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			const nodeOperationError = new NodeOperationError(errorNode, 'Operation failed');
			nodeOperationError.description = 'Custom error description';

			const errorNodeType = mock<INodeType>({
				description: {
					name: 'test.error',
					displayName: 'Test Error Node',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute() {
					throw nodeOperationError;
				},
			});

			nodeTypes.getByNameAndVersion.mockReturnValue(errorNodeType);

			const workflow = new Workflow({
				id: 'test',
				nodes: [errorNode],
				connections: {},
				active: false,
				nodeTypes,
			});

			const waitPromise = createDeferredPromise<IRun>();
			const testAdditionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			testAdditionalData.hooks = mockHooks;

			// ACT
			try {
				await workflowExecute.run({ workflow, startNode: errorNode });
			} catch {
				// Expected to throw
			}

			// ASSERT
			expect(mockHooks.runHook).toHaveBeenCalledWith('sendChunk', [
				{
					type: 'error',
					content: 'Custom error description',
					metadata: {
						nodeId: errorNode.id,
						nodeName: errorNode.name,
						runIndex: 0,
						itemIndex: 0,
					},
				},
			]);
		});

		test('should send error chunk with undefined content when error has no description', async () => {
			// ARRANGE
			const errorNode: INode = {
				id: '1',
				name: 'ErrorNode',
				type: 'test.error',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			const simpleError = new Error('Simple error message');

			const errorNodeType = mock<INodeType>({
				description: {
					name: 'test.error',
					displayName: 'Test Error Node',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute() {
					throw simpleError;
				},
			});

			nodeTypes.getByNameAndVersion.mockReturnValue(errorNodeType);

			const workflow = new Workflow({
				id: 'test',
				nodes: [errorNode],
				connections: {},
				active: false,
				nodeTypes,
			});

			const waitPromise = createDeferredPromise<IRun>();
			const testAdditionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			testAdditionalData.hooks = mockHooks;

			// ACT
			try {
				await workflowExecute.run({ workflow, startNode: errorNode });
			} catch {
				// Expected to throw
			}

			// ASSERT
			expect(mockHooks.runHook).toHaveBeenCalledWith('sendChunk', [
				{
					type: 'error',
					content: undefined, // When no description is available, content should be undefined
					metadata: {
						nodeId: errorNode.id,
						nodeName: errorNode.name,
						runIndex: 0,
						itemIndex: 0,
					},
				},
			]);
		});
	});

	describe('convertBinaryData integration', () => {
		test('should call convertBinaryData with workflow settings during node execution', async () => {
			// ARRANGE
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const nodeWithBinary = createNodeData({ name: 'nodeWithBinary' });

			const binaryData = {
				data: Buffer.from('test').toString('base64'),
				mimeType: 'text/plain',
				fileName: 'test.txt',
			};

			const nodeType = mock<INodeType>({
				description: {
					name: 'test',
					displayName: 'test',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute() {
					return [[{ json: { result: 'success' }, binary: { file: binaryData } }]];
				},
			});

			const nodeTypes = mock<INodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);

			const workflow = new DirectedGraph()
				.addNodes(trigger, nodeWithBinary)
				.addConnections({ from: trigger, to: nodeWithBinary })
				.toWorkflow({
					id: 'test-workflow-id',
					name: 'test-workflow',
					nodeTypes,
					active: false,
					settings: {
						executionOrder: 'v1',
						binaryMode: BINARY_MODE_COMBINED,
					},
				});

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			additionalData.executionId = 'test-execution-id';

			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			// Spy on convertBinaryData
			const convertBinaryDataModule = await import('../../utils/convert-binary-data.js');
			const convertBinaryDataSpy = vi.spyOn(convertBinaryDataModule, 'convertBinaryData');

			// ACT
			await workflowExecute.run({
				workflow,
				startNode: trigger,
				destinationNode: { nodeName: nodeWithBinary.name, mode: 'inclusive' },
			});
			await waitPromise.promise;

			// ASSERT
			// convertBinaryData is called multiple times during execution (once per node)
			// Verify it was called with the correct workflow ID, execution ID, and binary mode
			expect(convertBinaryDataSpy).toHaveBeenCalled();

			// Check that at least one call had the binary data before transformation
			const callsWithBinary = convertBinaryDataSpy.mock.calls.filter(
				(call) =>
					call[0] === 'test-workflow-id' &&
					call[1] === 'test-execution-id' &&
					call[3] === BINARY_MODE_COMBINED,
			);

			expect(callsWithBinary.length).toBeGreaterThan(0);
			expect(callsWithBinary[0][0]).toBe('test-workflow-id');
			expect(callsWithBinary[0][1]).toBe('test-execution-id');
			expect(callsWithBinary[0][3]).toBe(BINARY_MODE_COMBINED);
		});
	});

	describe('Cancellation', () => {
		test('should update only running task statuses to cancelled when workflow is cancelled', () => {
			// Arrange - create a workflow with some nodes
			const startNode = createNodeData({ name: 'Start' });
			const processingNode = createNodeData({ name: 'Processing' });
			const completedNode = createNodeData({ name: 'Completed' });

			const workflow = new Workflow({
				id: 'test-workflow',
				nodes: [startNode, processingNode, completedNode],
				connections: {},
				active: false,
				nodeTypes,
			});

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			// Create run execution data with tasks in various statuses
			const runExecutionData: IRunExecutionData = createRunExecutionData({
				startData: { startNodes: [{ name: 'Start', sourceData: null }] },
				resultData: {
					runData: {
						Start: [toITaskData([{ data: { test: 'data' } }], { executionStatus: 'success' })],
						Processing: [toITaskData([{ data: { test: 'data' } }], { executionStatus: 'running' })],
						Completed: [
							toITaskData([{ data: { test: 'data1' } }], { executionStatus: 'error' }),
							toITaskData([{ data: { test: 'data2' } }], { executionStatus: 'running' }),
							toITaskData([{ data: { test: 'data3' } }], { executionStatus: 'waiting' }),
						],
					},
					lastNodeExecuted: 'Processing',
				},
				executionData: {
					runtimeData: { version: 1, establishedAt: 1763723652184, source: 'manual' },
				},
			});

			// Set the run execution data on the workflow execute instance
			// @ts-expect-error private data
			workflowExecute.runExecutionData = runExecutionData;

			assert(additionalData.hooks);
			const runHook = vi.fn();
			additionalData.hooks.runHook = runHook;

			const promise = workflowExecute.processRunExecutionData(workflow);
			promise.cancel('reason');

			const updatedExecutionData = {
				data: {
					version: 1,
					startData: { startNodes: [{ name: 'Start', sourceData: null }] },
					resultData: {
						runData: {
							Start: [toITaskData([{ data: { test: 'data' } }], { executionStatus: 'success' })],
							Processing: [
								toITaskData([{ data: { test: 'data' } }], { executionStatus: 'canceled' }),
							],
							Completed: [
								toITaskData([{ data: { test: 'data1' } }], { executionStatus: 'error' }),
								toITaskData([{ data: { test: 'data2' } }], { executionStatus: 'canceled' }),
								toITaskData([{ data: { test: 'data3' } }], { executionStatus: 'waiting' }),
							],
						},
						lastNodeExecuted: 'Processing',
					},
					executionData: {
						contextData: {},
						nodeExecutionStack: [],
						metadata: {},
						waitingExecution: {},
						waitingExecutionSource: {},
						runtimeData: { version: 1, establishedAt: 1763723652184, source: 'manual' },
					},
					resumeToken: runHook.mock.lastCall![1][0].data?.resumeToken,
				},
			};

			expect(runHook.mock.lastCall![0]).toEqual('workflowExecuteAfter');
			expect(JSON.stringify(runHook.mock.lastCall![1][0].data)).toBe(
				JSON.stringify(updatedExecutionData.data),
			);
			expect(runHook.mock.lastCall![1][0].status).toEqual('canceled');
		});

		test('should set status to canceled when execution timeout is reached', async () => {
			// Arrange - create a workflow with multiple nodes
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const node1 = createNodeData({ name: 'node1' });
			const node2 = createNodeData({ name: 'node2' });

			const workflow = new DirectedGraph()
				.addNodes(trigger, node1, node2)
				.addConnections({ from: trigger, to: node1 }, { from: node1, to: node2 })
				.toWorkflow({
					name: 'test-workflow',
					nodeTypes,
					active: false,
				});

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);

			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			// Create initial execution data with nodes queued to execute
			const runExecutionData: IRunExecutionData = createRunExecutionData({
				startData: {},
				resultData: {
					runData: {},
				},
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: node1,
							data: {
								main: [[{ json: { value: 1 } }]],
							},
							source: null,
						},
						{
							node: node2,
							data: {
								main: [[{ json: { value: 2 } }]],
							},
							source: null,
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			// @ts-expect-error private data
			workflowExecute.runExecutionData = runExecutionData;

			// Set execution timeout to a time in the past to trigger immediate timeout on first loop iteration
			additionalData.executionTimeoutTimestamp = Date.now() - 1000;

			// Act - run the workflow
			const promise = workflowExecute.processRunExecutionData(workflow);
			const result = await promise;

			// Assert - verify status was set to canceled and timedOut flag was set
			// @ts-expect-error private data
			expect(workflowExecute.status).toBe('canceled');
			expect(workflowExecute.timedOut).toBe(true);
			expect(result.status).toBe('canceled');
			expect(result.data.resultData.error?.name).toBe('TimeoutExecutionCancelledError');
		});
	});

	describe('resolveSourceOverwrite integration', () => {
		test('should preserve sourceOverwrite when metadata.preserveSourceOverwrite is true and item has sourceOverwrite', async () => {
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const toolNode = createNodeData({ name: 'tool' });

			const sourceOverwriteData = {
				previousNode: 'OriginalNode',
				previousNodeOutput: 1,
				previousNodeRun: 2,
			};

			const inputData: INodeExecutionData[] = [
				{
					json: { data: 'test' },
					pairedItem: {
						item: 0,
						sourceOverwrite: sourceOverwriteData,
					},
				},
			];

			const nodeType = mock<INodeType>({
				description: {
					name: 'test',
					displayName: 'test',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute(this: IExecuteFunctions) {
					const items = this.getInputData();
					expect(items[0].pairedItem).toHaveProperty('sourceOverwrite');
					return [[{ json: { result: 'success' } }]];
				},
			});

			const nodeTypes = mock<INodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);

			const workflow = new DirectedGraph()
				.addNodes(trigger, toolNode)
				.addConnections({ from: trigger, to: toolNode })
				.toWorkflow({ name: 'test', nodeTypes, active: false });

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: toolNode,
							data: { main: [inputData] },
							source: {
								main: [{ previousNode: 'trigger', previousNodeOutput: 0, previousNodeRun: 0 }],
							},
							metadata: {
								preserveSourceOverwrite: true,
							},
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: null,
				},
			});

			// @ts-expect-error private data
			workflowExecute.runExecutionData = runExecutionData;

			await workflowExecute.processRunExecutionData(workflow);
			const result = await waitPromise.promise;

			expect(result.finished).toBe(true);
		});

		test('should use preservedSourceOverwrite from metadata when present', async () => {
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const toolNode = createNodeData({ name: 'tool' });

			const preservedSourceData = {
				previousNode: 'PreservedNode',
				previousNodeOutput: 3,
				previousNodeRun: 4,
			};

			const inputData: INodeExecutionData[] = [
				{
					json: { data: 'test' },
					pairedItem: {
						item: 0,
						sourceOverwrite: {
							previousNode: 'DifferentNode',
							previousNodeOutput: 0,
							previousNodeRun: 0,
						},
					},
				},
			];

			const nodeType = mock<INodeType>({
				description: {
					name: 'test',
					displayName: 'test',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute(this: IExecuteFunctions) {
					const items = this.getInputData();
					const pairedItem = items[0].pairedItem;
					if (typeof pairedItem === 'object' && 'sourceOverwrite' in pairedItem) {
						expect(pairedItem.sourceOverwrite).toEqual(preservedSourceData);
					}
					return [[{ json: { result: 'success' } }]];
				},
			});

			const nodeTypes = mock<INodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);

			const workflow = new DirectedGraph()
				.addNodes(trigger, toolNode)
				.addConnections({ from: trigger, to: toolNode })
				.toWorkflow({ name: 'test', nodeTypes, active: false });

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: toolNode,
							data: { main: [inputData] },
							source: {
								main: [{ previousNode: 'trigger', previousNodeOutput: 0, previousNodeRun: 0 }],
							},
							metadata: {
								preserveSourceOverwrite: true,
								preservedSourceOverwrite: preservedSourceData,
							},
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: null,
				},
			});

			// @ts-expect-error private data
			workflowExecute.runExecutionData = runExecutionData;

			await workflowExecute.processRunExecutionData(workflow);
			const result = await waitPromise.promise;

			expect(result.finished).toBe(true);
		});

		test('should not preserve sourceOverwrite when preserveSourceOverwrite is false', async () => {
			const trigger = createNodeData({ name: 'trigger', type: 'n8n-nodes-base.manualTrigger' });
			const regularNode = createNodeData({ name: 'regular' });

			const inputData: INodeExecutionData[] = [
				{
					json: { data: 'test' },
					pairedItem: {
						item: 0,
						sourceOverwrite: {
							previousNode: 'SomeNode',
							previousNodeOutput: 1,
							previousNodeRun: 1,
						},
					},
				},
			];

			const nodeType = mock<INodeType>({
				description: {
					name: 'test',
					displayName: 'test',
					defaultVersion: 1,
					properties: [],
					inputs: [{ type: NodeConnectionTypes.Main }],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				async execute(this: IExecuteFunctions) {
					const items = this.getInputData();
					const pairedItem = items[0].pairedItem;
					if (typeof pairedItem === 'object') {
						expect(pairedItem).not.toHaveProperty('sourceOverwrite');
					}
					return [[{ json: { result: 'success' } }]];
				},
			});

			const nodeTypes = mock<INodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);

			const workflow = new DirectedGraph()
				.addNodes(trigger, regularNode)
				.addConnections({ from: trigger, to: regularNode })
				.toWorkflow({ name: 'test', nodeTypes, active: false });

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = Helpers.WorkflowExecuteAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			const runExecutionData = createRunExecutionData({
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					nodeExecutionStack: [
						{
							node: regularNode,
							data: { main: [inputData] },
							source: {
								main: [{ previousNode: 'trigger', previousNodeOutput: 0, previousNodeRun: 0 }],
							},
							metadata: {
								preserveSourceOverwrite: false,
							},
						},
					],
					metadata: {},
					waitingExecution: {},
					waitingExecutionSource: null,
				},
			});

			// @ts-expect-error private data
			workflowExecute.runExecutionData = runExecutionData;

			await workflowExecute.processRunExecutionData(workflow);
			const result = await waitPromise.promise;

			expect(result.finished).toBe(true);
		});
	});
});
