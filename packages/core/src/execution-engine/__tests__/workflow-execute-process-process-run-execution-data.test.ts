import { UnexpectedError } from '@n8n/errors';
import type {
	IDataObject,
	IWorkflowExecuteAdditionalData,
	EngineRequest,
	EngineResponse,
	WorkflowExecuteMode,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeType,
	IRunExecutionData,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError, createRunExecutionData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { NodeTypes } from '@test/helpers';

vi.mock('node:fs', async (importActual) => ({
	...(await importActual()),
	existsSync: vi.fn().mockReturnValue(false),
	renameSync: vi.fn(),
	writeFileSync: vi.fn(),
}));

vi.mock('../execution-context', async (importActual) => {
	const actual = await importActual<typeof import('../execution-context')>();
	return { ...actual, establishExecutionContext: vi.fn(actual.establishExecutionContext) };
});

import { establishExecutionContext } from '../execution-context';
import { DirectedGraph } from '../partial-execution-utils';
import {
	types,
	nodeTypes,
	passThroughNode,
	nodeTypeArguments,
	modifyNode,
} from './mock-node-types';
import { createNodeData, toITaskData } from '../partial-execution-utils/__tests__/helpers';
import { WorkflowExecute } from '../workflow-execute';

type RunOptions = { mode?: WorkflowExecuteMode; restartExecutionId?: string };

describe('processRunExecutionData', () => {
	const runHook = vi.fn().mockResolvedValue(undefined);
	const additionalData = mock<IWorkflowExecuteAdditionalData>({
		hooks: { runHook },
		restartExecutionId: undefined,
		encryptedRunnerIdentity: undefined,
		webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
		formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
	});
	const executionMode: WorkflowExecuteMode = 'trigger';

	beforeEach(() => {
		vi.resetAllMocks();
		runHook.mockResolvedValue(undefined);
	});

	const hookNames = () => (runHook.mock.calls as Array<[string]>).map(([name]) => name);

	test('throws if execution-data is missing', () => {
		// ARRANGE
		const node = createNodeData({ name: 'passThrough', type: types.passThrough });
		const workflow = new DirectedGraph()
			.addNodes(node)
			.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

		const executionData = createRunExecutionData({
			startData: { startNodes: [{ name: node.name, sourceData: null }] },
		});
		delete executionData.executionData;

		const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

		// ACT & ASSERT
		// The function returns a Promise, but throws synchronously, so we can't await it.
		// eslint-disable-next-line @typescript-eslint/promise-function-async
		const execution = () => workflowExecute.processRunExecutionData(workflow);

		expect(execution).toThrow(UnexpectedError);
		expect(execution).toThrow('Failed to run workflow due to missing execution data');
	});

	test('returns input data verbatim', async () => {
		// ARRANGE
		const node = createNodeData({ name: 'node', type: types.passThrough });
		const workflow = new DirectedGraph()
			.addNodes(node)
			.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

		const taskDataConnection = { main: [[{ json: { foo: 1 } }]] };
		const executionData = createRunExecutionData({
			startData: { startNodes: [{ name: node.name, sourceData: null }] },
			executionData: { nodeExecutionStack: [{ data: taskDataConnection, node, source: null }] },
		});

		const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

		// ACT
		const result = await workflowExecute.processRunExecutionData(workflow);

		// ASSERT
		expect(result.data.resultData.runData).toMatchObject({ node: [{ data: taskDataConnection }] });
		expect(result.data.resultData.failedBeforeStart).toBeUndefined();
	});

	test('clears the failed-before-start flag carried over from the retried execution', async () => {
		const node = createNodeData({ name: 'node', type: types.passThrough });
		const workflow = new DirectedGraph()
			.addNodes(node)
			.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

		const executionData = createRunExecutionData({
			startData: { startNodes: [{ name: node.name, sourceData: null }] },
			resultData: { failedBeforeStart: 'startFailed' },
			executionData: {
				nodeExecutionStack: [{ data: { main: [[{ json: { foo: 1 } }]] }, node, source: null }],
			},
		});

		const result = await new WorkflowExecute(
			additionalData,
			'retry',
			executionData,
		).processRunExecutionData(workflow);

		expect(result.status).toBe('success');
		expect(result.data.resultData.failedBeforeStart).toBeUndefined();
	});

	describe('alwaysOutputData', () => {
		const multiOutputNode: INodeType = {
			...passThroughNode,
			description: { ...passThroughNode.description, outputs: ['main', 'main'] },
		};

		const runWorkflowWithNodeOutput = async (nodeType: INodeType) => {
			const trigger = createNodeData({ name: 'trigger', type: types.passThrough });
			const node = {
				...createNodeData({ name: 'node', type: 'multiOutput' }),
				alwaysOutputData: true,
			};
			const nodeTypes = NodeTypes({
				...nodeTypeArguments,
				multiOutput: { type: nodeType, sourcePath: '' },
			});
			const workflow = new DirectedGraph()
				.addNodes(trigger, node)
				.addConnections({ from: trigger, to: node })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: trigger.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [
						{ data: { main: [[{ json: { foo: 1 } }]] }, node: trigger, source: null },
					],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);
			const result = await workflowExecute.processRunExecutionData(workflow);
			return result.data.resultData.runData.node[0].data?.main;
		};

		test('does not add an empty item to the first output when another output has data', async () => {
			const nodeType = modifyNode(multiOutputNode)
				.return([[], [{ json: { routed: true } }]])
				.done();

			const main = await runWorkflowWithNodeOutput(nodeType);

			expect(main?.[0]).toEqual([]);
			expect(main?.[1]).toMatchObject([{ json: { routed: true } }]);
		});

		test('adds an empty item to the first output when every output is empty', async () => {
			const nodeType = modifyNode(multiOutputNode).return([[], []]).done();

			const main = await runWorkflowWithNodeOutput(nodeType);

			expect(main?.[0]).toMatchObject([{ json: {} }]);
			expect(main?.[1]).toEqual([]);
		});

		test('ignores a slot that the node returns but does not declare', async () => {
			// Like the Filter node, which returns its discarded items in a second slot.
			const nodeType = modifyNode(passThroughNode)
				.return([[], [{ json: { discarded: true } }]])
				.done();

			const main = await runWorkflowWithNodeOutput(nodeType);

			expect(main?.[0]).toMatchObject([{ json: {} }]);
		});

		test('adds an empty item when a single-output node returns no data', async () => {
			const nodeType = modifyNode(passThroughNode).return([[]]).done();

			const main = await runWorkflowWithNodeOutput(nodeType);

			expect(main?.[0]).toMatchObject([{ json: {} }]);
		});
	});

	test('calls the right hooks in the right order', async () => {
		// ARRANGE
		const node1 = createNodeData({ name: 'node1', type: types.passThrough });
		const node2 = createNodeData({ name: 'node2', type: types.passThrough });
		const workflow = new DirectedGraph()
			.addNodes(node1, node2)
			.addConnections({ from: node1, to: node2 })
			.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

		const taskDataConnection = { main: [[{ json: { foo: 1 } }]] };
		const executionData = createRunExecutionData({
			startData: { startNodes: [{ name: node1.name, sourceData: null }] },
			executionData: {
				nodeExecutionStack: [{ data: taskDataConnection, node: node1, source: null }],
			},
		});

		const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

		// ACT
		await workflowExecute.processRunExecutionData(workflow);

		// ASSERT
		expect(runHook).toHaveBeenCalledTimes(7);
		expect(runHook).toHaveBeenNthCalledWith(1, 'workflowExecuteStart', expect.any(Array));
		expect(runHook).toHaveBeenNthCalledWith(2, 'workflowExecuteBefore', expect.any(Array));
		expect(runHook).toHaveBeenNthCalledWith(3, 'nodeExecuteBefore', expect.any(Array));
		expect(runHook).toHaveBeenNthCalledWith(4, 'nodeExecuteAfter', expect.any(Array));
		expect(runHook).toHaveBeenNthCalledWith(5, 'nodeExecuteBefore', expect.any(Array));
		expect(runHook).toHaveBeenNthCalledWith(6, 'nodeExecuteAfter', expect.any(Array));
		expect(runHook).toHaveBeenNthCalledWith(7, 'workflowExecuteAfter', expect.any(Array));
	});

	describe('a handler that throws at workflowExecuteBefore', () => {
		const blocked = new UnexpectedError('blocked before the first node ran');
		const node = createNodeData({ name: 'node', type: types.passThrough });
		const workflow = new DirectedGraph()
			.addNodes(node)
			.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

		const runBlocked = async (
			executionData: IRunExecutionData,
			workflowToRun = workflow,
			{ mode = executionMode, restartExecutionId }: RunOptions = {},
		) => {
			runHook.mockImplementation(async (hookName: string) => {
				if (hookName === 'workflowExecuteBefore' || hookName === 'workflowExecuteResume') {
					throw blocked;
				}
			});

			const result = await new WorkflowExecute(
				{ ...additionalData, hooks: additionalData.hooks, restartExecutionId },
				mode,
				executionData,
			).processRunExecutionData(workflowToRun);

			return { result, hooks: hookNames() };
		};

		test('aborts the execution and keeps the error it was given', async () => {
			const { result, hooks } = await runBlocked(
				createRunExecutionData({
					startData: { startNodes: [{ name: node.name, sourceData: null }] },
					executionData: {
						nodeExecutionStack: [{ data: { main: [[{ json: { foo: 1 } }]] }, node, source: null }],
					},
				}),
			);

			expect(result.data.resultData.error?.message).toBe(blocked.message);
			expect(result.data.resultData.failedBeforeStart).toBe('contextHook');
			expect(hooks).toEqual([
				'workflowExecuteStart',
				'workflowExecuteBefore',
				'workflowExecuteAfter',
			]);
		});

		const blockedStartData = () =>
			createRunExecutionData({
				startData: { startNodes: [{ name: node.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [{ data: { main: [[{ json: { foo: 1 } }]] }, node, source: null }],
				},
			});

		test('marks the run as a policy refusal when the error carries the refusal marker', async () => {
			const refusal = Object.assign(new UnexpectedError('refused by policy'), {
				isPolicyRefusal: true,
			});
			runHook.mockImplementation(async (hookName: string) => {
				if (hookName === 'workflowExecuteBefore') throw refusal;
			});

			const result = await new WorkflowExecute(
				additionalData,
				executionMode,
				blockedStartData(),
			).processRunExecutionData(workflow);

			expect(result.data.resultData.failedBeforeStart).toBe('policy');
		});

		test('marks the run as start failed when the expression isolate cannot be acquired', async () => {
			vi.spyOn(workflow.expression, 'acquireIsolate').mockRejectedValueOnce(
				new Error('No isolate'),
			);

			const result = await new WorkflowExecute(
				additionalData,
				executionMode,
				blockedStartData(),
			).processRunExecutionData(workflow);

			expect(result.data.resultData.error?.message).toBe('No isolate');
			expect(result.data.resultData.failedBeforeStart).toBe('startFailed');
		});

		const withEarlierRunData = () =>
			createRunExecutionData({
				startData: { startNodes: [{ name: node.name, sourceData: null }] },
				resultData: { runData: { earlier: [toITaskData([{ data: { foo: 1 } }])] } },
				executionData: {
					nodeExecutionStack: [{ data: { main: [[{ json: { foo: 1 } }]] }, node, source: null }],
				},
			});

		test('flags a retry that carries the run data of the original execution', async () => {
			const { result } = await runBlocked(withEarlierRunData(), workflow, { mode: 'retry' });

			expect(result.data.resultData.failedBeforeStart).toBe('contextHook');
		});

		test('does not flag a resumed run whose nodes ran before it waited', async () => {
			const { result, hooks } = await runBlocked(withEarlierRunData(), workflow, {
				restartExecutionId: 'resumed-execution',
			});

			expect(hooks.slice(0, 2)).toEqual(['workflowExecuteStart', 'workflowExecuteResume']);
			expect(result.data.resultData.error?.message).toBe(blocked.message);
			expect(result.data.resultData.failedBeforeStart).toBeUndefined();
		});

		test('flags a resumed run when no node ran before it', async () => {
			const { result } = await runBlocked(
				createRunExecutionData({
					startData: { startNodes: [{ name: node.name, sourceData: null }] },
					executionData: {
						nodeExecutionStack: [{ data: { main: [[{ json: { foo: 1 } }]] }, node, source: null }],
					},
				}),
				workflow,
				{ restartExecutionId: 'claimed-execution' },
			);

			expect(result.data.resultData.failedBeforeStart).toBe('contextHook');
		});

		test('flags the run when establishing the execution context fails', async () => {
			vi.mocked(establishExecutionContext).mockRejectedValueOnce(new Error('No identity'));

			const result = await new WorkflowExecute(
				additionalData,
				executionMode,
				createRunExecutionData({
					startData: { startNodes: [{ name: node.name, sourceData: null }] },
					executionData: {
						nodeExecutionStack: [{ data: { main: [[{ json: { foo: 1 } }]] }, node, source: null }],
					},
				}),
			).processRunExecutionData(workflow);

			expect(result.data.resultData.error?.message).toBe('No identity');
			expect(result.data.resultData.failedBeforeStart).toBe('contextHook');
			expect(hookNames()).toEqual(['workflowExecuteAfter']);
		});

		// Empty for e.g. a Chat Trigger-only workflow, which used to mask the error with a TypeError.
		test('keeps the error when there is no node on the execution stack', async () => {
			const { result, hooks } = await runBlocked(
				createRunExecutionData({ executionData: { nodeExecutionStack: [] } }),
			);

			expect(result.data.resultData.error?.message).toBe(blocked.message);
			expect(result.data.resultData.failedBeforeStart).toBe('contextHook');
			expect(hooks).toEqual([
				'workflowExecuteStart',
				'workflowExecuteBefore',
				'workflowExecuteAfter',
			]);
		});

		test('is reported ahead of the workflow issues', async () => {
			const nodeWithIssues = createNodeData({
				name: 'node',
				type: types.testNodeWithRequiredProperty,
			});
			const { result } = await runBlocked(
				createRunExecutionData({
					startData: { startNodes: [{ name: nodeWithIssues.name, sourceData: null }] },
					executionData: {
						nodeExecutionStack: [
							{ data: { main: [[{ json: { foo: 1 } }]] }, node: nodeWithIssues, source: null },
						],
					},
				}),
				new DirectedGraph()
					.addNodes(nodeWithIssues)
					.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } }),
			);

			expect(result.data.resultData.error?.message).toBe(blocked.message);
		});
	});

	test('agent node emits nodeExecuteBefore only once when resuming after tool execution', async () => {
		// ARRANGE
		// Create agent node that returns EngineRequest, then resumes with tool results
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
			.return((response) => [[{ json: { result: 'agent completed', response } }]])
			.done();

		const trigger = createNodeData({ name: 'trigger', type: types.passThrough });
		const agent = createNodeData({ name: 'agent', type: 'agent' });
		const tool = createNodeData({ name: 'tool', type: types.passThrough });

		const nodeTypes = NodeTypes({
			...nodeTypeArguments,
			agent: { type: agentNodeType, sourcePath: '' },
		});

		const workflowInstance = new DirectedGraph()
			.addNodes(trigger, agent, tool)
			.addConnections(
				{ from: trigger, to: agent },
				{ from: tool, to: agent, type: NodeConnectionTypes.AiTool },
			)
			.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

		const taskDataConnection = { main: [[{ json: { foo: 1 } }]] };
		const executionData = createRunExecutionData({
			startData: { startNodes: [{ name: trigger.name, sourceData: null }] },
			executionData: {
				nodeExecutionStack: [{ data: taskDataConnection, node: trigger, source: null }],
			},
		});

		const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

		// ACT
		await workflowExecute.processRunExecutionData(workflowInstance);

		// ASSERT
		expect(
			(runHook.mock.calls as Array<[string, unknown[]]>).map((hook) => ({
				name: hook[0],
				node: typeof hook[1][0] === 'string' ? hook[1][0] : undefined,
			})),
		).toEqual([
			{ name: 'workflowExecuteStart' },
			{ name: 'workflowExecuteBefore' },
			{ name: 'nodeExecuteBefore', node: 'trigger' },
			{ name: 'nodeExecuteAfter', node: 'trigger' },
			{ name: 'nodeExecuteBefore', node: 'agent' },
			{ name: 'nodeExecuteBefore', node: 'tool' },
			{ name: 'nodeExecuteAfter', node: 'tool' },
			{ name: 'nodeExecuteAfter', node: 'agent' },
			{ name: 'workflowExecuteAfter' },
		]);
	});

	describe('runExecutionData.waitTill', () => {
		test('handles waiting state properly when waitTill is set', async () => {
			// ARRANGE
			const node = createNodeData({ name: 'waitingNode', type: types.passThrough });
			const workflow = new DirectedGraph()
				.addNodes(node)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const data: IDataObject = { foo: 1 };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: node.name, sourceData: null }] },
				resultData: {
					runData: { waitingNode: [toITaskData([{ data }], { executionStatus: 'waiting' })] },
					lastNodeExecuted: 'waitingNode',
				},
				executionData: {
					nodeExecutionStack: [{ data: { main: [[{ json: data }]] }, node, source: null }],
				},
				waitTill: new Date('2024-01-01'),
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			expect(result.waitTill).toBeUndefined();
			// The waiting state handler should have removed the last entry from
			// runData, but execution adds a new one, so we should have 1 entry.
			expect(result.data.resultData.runData.waitingNode).toHaveLength(1);
			// the status was `waiting` before
			expect(result.data.resultData.runData.waitingNode[0].executionStatus).toEqual('success');
		});

		test('restores dynamic-credential usage stashed on the resumed stack entry', async () => {
			// ARRANGE
			// The waiting task carrying the flags is popped on resume and the node re-runs
			// disabled, so the usage a sub-execution reported while this execution waited
			// rides on the stack entry metadata and must reach the freshly stamped task.
			const node = createNodeData({ name: 'waitingNode', type: types.passThrough });
			const workflow = new DirectedGraph()
				.addNodes(node)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const data: IDataObject = { foo: 1 };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: node.name, sourceData: null }] },
				resultData: {
					runData: {
						waitingNode: [
							toITaskData([{ data }], {
								executionStatus: 'waiting',
								usedDynamicCredentials: true,
							}),
						],
					},
					lastNodeExecuted: 'waitingNode',
				},
				executionData: {
					nodeExecutionStack: [
						{
							data: { main: [[{ json: data }]] },
							node,
							source: null,
							metadata: {
								dynamicCredentialsUsage: {
									usedDynamicCredentials: true,
									attemptedDynamicCredentials: true,
									dynamicCredentialsResolvedUserId: 'resolved-user',
								},
							},
						},
					],
					runtimeData: { version: 1, establishedAt: 0, source: 'trigger' },
				},
				waitTill: new Date('2024-01-01'),
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			const [taskData] = result.data.resultData.runData.waitingNode;
			expect(result.data.resultData.runData.waitingNode).toHaveLength(1);
			expect(taskData.executionStatus).toEqual('success');
			expect(taskData.usedDynamicCredentials).toBe(true);
			expect(taskData.attemptedDynamicCredentials).toBe(true);
			expect(result.data.executionData?.runtimeData?.executedByUserId).toBe('resolved-user');
			// The stash is transport-only and must not persist into the task metadata.
			expect(taskData.metadata?.dynamicCredentialsUsage).toBeUndefined();
		});

		test('stamps the credential ids a sub-execution reported on the task, for that node only', async () => {
			// ARRANGE
			// Credential usability redaction reads these ids from the calling node's task,
			// since the sub-workflow's credentials are not on this workflow's nodes.
			const waitingNode = createNodeData({ name: 'waitingNode', type: types.passThrough });
			const nextNode = createNodeData({ name: 'nextNode', type: types.passThrough });
			const workflow = new DirectedGraph()
				.addNodes(waitingNode, nextNode)
				.addConnections({ from: waitingNode, to: nextNode })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const data: IDataObject = { foo: 1 };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: waitingNode.name, sourceData: null }] },
				resultData: {
					runData: {
						waitingNode: [toITaskData([{ data }], { executionStatus: 'waiting' })],
					},
					lastNodeExecuted: 'waitingNode',
				},
				executionData: {
					nodeExecutionStack: [
						{
							data: { main: [[{ json: data }]] },
							node: waitingNode,
							source: null,
							metadata: {
								dynamicCredentialsUsage: { usedCredentialIds: ['child-cred'] },
							},
						},
					],
					runtimeData: { version: 1, establishedAt: 0, source: 'trigger' },
				},
				waitTill: new Date('2024-01-01'),
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			const [waitingTask] = result.data.resultData.runData.waitingNode;
			expect(waitingTask.usedCredentialIds).toEqual(['child-cred']);
			// Reset before each node, so the next node does not inherit them.
			const [nextTask] = result.data.resultData.runData.nextNode;
			expect(nextTask.usedCredentialIds).toBeUndefined();
		});

		test('restores an attempted-only stash without recording a resolved user', async () => {
			// ARRANGE
			const node = createNodeData({ name: 'waitingNode', type: types.passThrough });
			const workflow = new DirectedGraph()
				.addNodes(node)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const data: IDataObject = { foo: 1 };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: node.name, sourceData: null }] },
				resultData: {
					runData: { waitingNode: [toITaskData([{ data }], { executionStatus: 'waiting' })] },
					lastNodeExecuted: 'waitingNode',
				},
				executionData: {
					nodeExecutionStack: [
						{
							data: { main: [[{ json: data }]] },
							node,
							source: null,
							metadata: {
								dynamicCredentialsUsage: {
									attemptedDynamicCredentials: true,
									// Must be ignored: a resolved user requires a used flag.
									dynamicCredentialsResolvedUserId: 'resolved-user',
								},
							},
						},
					],
					runtimeData: { version: 1, establishedAt: 0, source: 'trigger' },
				},
				waitTill: new Date('2024-01-01'),
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			const [taskData] = result.data.resultData.runData.waitingNode;
			expect(taskData.attemptedDynamicCredentials).toBe(true);
			expect(taskData.usedDynamicCredentials).toBeUndefined();
			expect(result.data.executionData?.runtimeData?.executedByUserId).toBeUndefined();
		});
	});

	describe('workflow issues', () => {
		const node = createNodeData({ name: 'node', type: types.testNodeWithRequiredProperty });
		const workflow = new DirectedGraph()
			.addNodes(node)
			.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

		test('fails the run if workflow contains nodes with missing required properties', async () => {
			// ARRANGE
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: node.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [{ data: { main: [[{ json: { foo: 1 } }]] }, node, source: null }],
				},
			});

			// ACT
			const result = await new WorkflowExecute(
				additionalData,
				executionMode,
				executionData,
			).processRunExecutionData(workflow);

			// ASSERT
			expect(result.data.resultData.error?.name).toBe('WorkflowHasIssuesError');
			expect(result.data.resultData.error?.message).toMatch(
				/^The 'node' node has issues:\n- Parameter "Required Text" is required\.$/,
			);
			expect(result.data.resultData.failedBeforeStart).toBe('invalidWorkflow');
			expect(hookNames()).toEqual([
				'workflowExecuteStart',
				'workflowExecuteBefore',
				'workflowExecuteAfter',
			]);
		});

		test('does not complain about nodes with issue past the destination node', async () => {
			// ARRANGE
			const node1 = createNodeData({ name: 'node1', type: types.passThrough });
			const node2 = createNodeData({ name: 'node2', type: types.testNodeWithRequiredProperty });
			const workflow = new DirectedGraph()
				.addNodes(node1, node2)
				.addConnection({ from: node1, to: node2 })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const taskDataConnection = { main: [[{ json: { foo: 1 } }]] };
			const executionData = createRunExecutionData({
				startData: {
					startNodes: [{ name: node1.name, sourceData: null }],
					destinationNode: { nodeName: node1.name, mode: 'inclusive' },
				},
				executionData: {
					nodeExecutionStack: [{ data: taskDataConnection, node: node1, source: null }],
				},
			});

			// ACT
			const result = await new WorkflowExecute(
				additionalData,
				executionMode,
				executionData,
			).processRunExecutionData(workflow);

			// ASSERT
			expect(result.data.resultData.error).toBeUndefined();
		});
	});

	describe('waiting tools', () => {
		test('run() executes requested ai_tool actions when destination is an agent', async () => {
			// ARRANGE
			const triggerNode = createNodeData({ name: 'trigger', type: types.passThrough });
			const toolNode = createNodeData({ name: 'tool', type: types.passThrough });
			const toolInput = { query: 'test input' };

			const agentNodeType = modifyNode(passThroughNode)
				.return({
					actions: [
						{
							actionType: 'ExecutionNodeAction',
							nodeName: toolNode.name,
							input: toolInput,
							type: 'ai_tool',
							id: 'action_1',
							metadata: {},
						},
					],
					metadata: { requestId: 'test_request' },
				})
				.return((response?: EngineResponse) => {
					return [
						[
							{
								json: {
									result: 'agent completed',
									actionResponsesCount: response?.actionResponses.length ?? 0,
								},
							},
						],
					];
				})
				.done();

			const agentNode = createNodeData({ name: 'agent', type: 'agentNodeType' });
			const customNodeTypes = NodeTypes({
				...nodeTypeArguments,
				agentNodeType: { type: agentNodeType, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(triggerNode, agentNode, toolNode)
				.addConnections(
					{ from: triggerNode, to: agentNode, type: NodeConnectionTypes.Main },
					{ from: toolNode, to: agentNode, type: NodeConnectionTypes.AiTool },
				)
				.toWorkflow({
					name: '',
					active: false,
					nodeTypes: customNodeTypes,
					settings: { executionOrder: 'v1' },
				});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode);

			// ACT
			const result = await workflowExecute.run({
				workflow,
				startNode: triggerNode,
				destinationNode: { nodeName: agentNode.name, mode: 'inclusive' },
			});

			// ASSERT
			const runData = result.data.resultData.runData;
			expect(result.data.resultData.error).toBeUndefined();

			expect(Object.keys(runData)).toEqual(
				expect.arrayContaining([triggerNode.name, agentNode.name, toolNode.name]),
			);
			expect(runData[toolNode.name]).toBeDefined();
			expect(runData[toolNode.name]).toHaveLength(1);
			expect(runData[toolNode.name][0].inputOverride?.ai_tool?.[0]?.[0]?.json).toMatchObject(
				toolInput,
			);

			const agentRuns = runData[agentNode.name];
			const agentFinalOutput = agentRuns[agentRuns.length - 1].data?.main?.[0]?.[0]?.json;
			expect(agentFinalOutput?.actionResponsesCount).toBe(1);
		});

		test.each([
			{ maxIterations: 2, retryOnFail: true },
			{ maxIterations: 1, retryOnFail: false },
			{ maxIterations: 1, retryOnFail: true },
		])(
			'preserves agent tool context with maxIterations=$maxIterations and retryOnFail=$retryOnFail',
			async ({ maxIterations, retryOnFail }) => {
				const maxTries = 2;
				const errorMessage = `Max iterations (${maxIterations}) reached. The agent could not complete the task within the allowed number of iterations.`;
				const triggerNode = createNodeData({ name: 'trigger', type: types.passThrough });
				const toolNode = createNodeData({ name: 'tool', type: types.passThrough });
				const agentNode: INode = {
					...createNodeData({ name: 'agent', type: 'agentNodeType' }),
					retryOnFail,
					maxTries,
					waitBetweenTries: 1,
					onError: 'continueErrorOutput',
				};
				const request: EngineRequest = {
					actions: [
						{
							actionType: 'ExecutionNodeAction',
							nodeName: toolNode.name,
							input: { query: 'test input' },
							type: NodeConnectionTypes.AiTool,
							id: 'action_1',
							metadata: { itemIndex: 0 },
						},
					],
					metadata: {
						iterationCount: 1,
						previousRequests: [
							{ tool: toolNode.name, toolInput: { query: 'test input' }, toolCallId: 'action_1' },
						],
					},
				};
				const responses: Array<EngineResponse<{ iterationCount?: number }> | undefined> = [];
				let toolRequests = 0;
				const agentNodeType: INodeType = {
					...passThroughNode,
					async execute(
						this: IExecuteFunctions,
						response?: EngineResponse<{ iterationCount?: number }>,
					): Promise<INodeExecutionData[][] | EngineRequest> {
						responses.push(response);
						if ((response?.metadata?.iterationCount ?? 0) >= maxIterations) {
							// AGENT-832: V3 returns an error item at the limit when error continuation is enabled.
							const error = new NodeOperationError(this.getNode(), errorMessage);
							return [[{ json: { error: error.message }, pairedItem: { item: 0 } }]];
						}
						if (response?.actionResponses.length) {
							return [[{ json: { output: 'agent completed' } }]];
						}

						// Bound the test if lost context keeps starting new tool cycles.
						if (toolRequests === maxTries + 1) {
							return [[{ json: { output: 'stopped after repeated restarts' } }]];
						}
						toolRequests++;
						return request;
					},
				};
				const customNodeTypes = NodeTypes({
					...nodeTypeArguments,
					agentNodeType: { type: agentNodeType, sourcePath: '' },
				});
				const workflow = new DirectedGraph()
					.addNodes(triggerNode, agentNode, toolNode)
					.addConnections(
						{ from: triggerNode, to: agentNode },
						{ from: toolNode, to: agentNode, type: NodeConnectionTypes.AiTool },
					)
					.toWorkflow({
						name: '',
						active: false,
						nodeTypes: customNodeTypes,
						settings: { executionOrder: 'v1' },
					});

				const result = await new WorkflowExecute(additionalData, executionMode).run({
					workflow,
					startNode: triggerNode,
				});

				expect(result.data.resultData.error).toBeUndefined();
				expect(responses[1]).toMatchObject({
					metadata: request.metadata,
					actionResponses: [
						{
							action: request.actions[0],
							data: {
								data: {
									ai_tool: [[{ json: { query: 'test input', toolCallId: 'action_1' } }]],
								},
							},
						},
					],
				});
				for (const response of responses.slice(1)) {
					expect(response).toEqual(responses[1]);
				}
				expect(responses).toHaveLength(maxIterations === 1 && retryOnFail ? maxTries + 1 : 2);
				expect(toolRequests).toBe(1);
				const runData = result.data.resultData.runData;
				expect(runData[toolNode.name]).toHaveLength(1);
				const output = runData[agentNode.name][0].data?.main;
				if (maxIterations === 1) {
					expect(output?.[0]).toEqual([]);
					expect(output?.[1]?.[0].json).toMatchObject({ error: errorMessage });
				} else {
					expect(output?.[0]?.[0].json).toEqual({ output: 'agent completed' });
					expect(output?.[1]).toEqual([]);
				}
			},
		);

		test('handles Request objects with actions correctly', async () => {
			// ARRANGE
			let response: EngineResponse | undefined;

			const tool1Node = createNodeData({ name: 'tool1', type: types.passThrough });
			const tool2Node = createNodeData({ name: 'tool2', type: types.passThrough });
			const tool1Input = { query: 'test input' };
			const tool2Input = { data: 'another input' };
			const nodeTypeWithRequests = modifyNode(passThroughNode)
				.return({
					actions: [
						{
							actionType: 'ExecutionNodeAction',
							nodeName: tool1Node.name,
							input: tool1Input,
							type: 'ai_tool',
							id: 'action_1',
							metadata: { step: 1 },
						},
						{
							actionType: 'ExecutionNodeAction',
							nodeName: tool2Node.name,
							input: tool2Input,
							type: 'ai_tool',
							id: 'action_2',
							metadata: { step: 1 },
						},
					],
					metadata: { requestId: 'test_request_step1' },
				})
				.return((r) => {
					response = r;
					// Verify the response contains the expected action responses
					expect(r).toBeDefined();
					expect(r?.actionResponses).toHaveLength(2);

					// Return final result incorporating the response data
					return [
						[
							{
								json: {
									finalResult: 'Completed with response data',
									responseMetadata: r?.metadata as IDataObject,
									actionCount: r?.actionResponses?.length,
								},
							},
						],
					];
				})
				.done();
			const nodeWithRequests = createNodeData({
				name: 'nodeWithRequests',
				type: 'nodeWithRequests',
			});

			const nodeTypes = NodeTypes({
				...nodeTypeArguments,
				nodeWithRequests: { type: nodeTypeWithRequests, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(nodeWithRequests, tool1Node, tool2Node)
				.addConnections({ from: tool1Node, to: nodeWithRequests, type: 'ai_tool' })
				.addConnections({ from: tool2Node, to: nodeWithRequests, type: 'ai_tool' })
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const taskDataConnection = { main: [[{ json: { prompt: 'test prompt' } }]] };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: nodeWithRequests.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [
						{
							data: taskDataConnection,
							node: nodeWithRequests,
							source: { main: [{ previousNode: 'Start' }] },
						},
					],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			const runData = result.data.resultData.runData;

			// 1. Verify the Response object was passed to the second execution
			expect(response).toBeDefined();
			expect(response?.actionResponses).toHaveLength(2);
			expect(response?.metadata).toEqual({ requestId: 'test_request_step1' });

			// 2. Verify each action response contains the correct data and metadata
			const actionResponses = response?.actionResponses ?? [];
			const action1Response = actionResponses.find((r) => r.action.id === 'action_1');
			const action2Response = actionResponses.find((r) => r.action.id === 'action_2');

			expect(action1Response).toBeDefined();
			expect(action1Response?.action.metadata).toEqual({ step: 1 });
			expect(action1Response?.data.data?.ai_tool?.[0]?.[0]?.json).toMatchObject({
				query: 'test input',
				toolCallId: 'action_1',
			});

			expect(action2Response).toBeDefined();
			expect(action2Response?.action.metadata).toEqual({ step: 1 });
			expect(action2Response?.data.data?.ai_tool?.[0]?.[0]?.json).toMatchObject({
				data: 'another input',
				toolCallId: 'action_2',
			});

			// The agent should have been executed and returned a Request with actions
			expect(runData[nodeWithRequests.name]).toHaveLength(1);
			expect(runData[nodeWithRequests.name][0].metadata?.subNodeExecutionData).toBeDefined();

			// Tool nodes should have been added to runData with inputOverride
			expect(runData[tool1Node.name]).toHaveLength(1);

			expect(runData[tool1Node.name][0].inputOverride).toEqual({
				ai_tool: [
					[
						{
							json: { query: 'test input' },
							pairedItem: {
								input: 0,
								item: 0,
								sourceOverwrite: {
									previousNode: 'Start',
									previousNodeOutput: 0,
									previousNodeRun: 0,
								},
							},
						},
					],
				],
			});

			expect(runData[tool2Node.name]).toHaveLength(1);
			expect(runData[tool2Node.name][0].inputOverride).toEqual({
				ai_tool: [
					[
						{
							json: { data: 'another input' },
							pairedItem: {
								input: 0,
								item: 0,
								sourceOverwrite: {
									previousNode: 'Start',
									previousNodeOutput: 0,
									previousNodeRun: 0,
								},
							},
						},
					],
				],
			});

			// Tools should have executed successfully
			expect(runData[tool1Node.name][0].data).toBeDefined();
			expect(runData[tool1Node.name][0].executionStatus).toBe('success');
			expect(runData[tool2Node.name][0].data).toBeDefined();
			expect(runData[tool2Node.name][0].executionStatus).toBe('success');

			// 3. Verify the final node output includes response data
			expect(runData[nodeWithRequests.name][0].data).toBeDefined();
			expect(runData[nodeWithRequests.name][0].executionStatus).toBe('success');
			expect(runData[nodeWithRequests.name][0].data?.main?.[0]?.[0]?.json).toMatchObject({
				finalResult: 'Completed with response data',
				responseMetadata: { requestId: 'test_request_step1' },
				actionCount: 2,
			});
		});

		test.each(['v0', 'v1', undefined] as const)(
			'executes requested tools in request order before the requesting node resumes (executionOrder %s)',
			async (workflowExecutionOrder) => {
				// ARRANGE
				const executionOrder: string[] = [];
				let response: EngineResponse | undefined;

				const recordingTool = (name: string): INodeType => ({
					...passThroughNode,
					async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
						executionOrder.push(name);
						return [this.getInputData()];
					},
				});

				const toolNames = ['tool1', 'tool2', 'tool3'];
				const toolNodes = toolNames.map((name) => createNodeData({ name, type: `${name}Type` }));

				const nodeTypeWithRequests = modifyNode(passThroughNode)
					.return({
						actions: toolNames.map((nodeName, index) => ({
							actionType: 'ExecutionNodeAction',
							nodeName,
							input: { query: nodeName },
							type: 'ai_tool',
							id: `action_${index}`,
							metadata: { itemIndex: 0 },
						})),
						metadata: {},
					})
					.return((r) => {
						executionOrder.push('nodeWithRequests');
						// The engine keeps filling in the run data after this call, so copy what the node saw
						response = structuredClone(r);
						return [[{ json: { done: true } }]];
					})
					.done();

				const nodeWithRequests = createNodeData({
					name: 'nodeWithRequests',
					type: 'nodeWithRequests',
				});

				const nodeTypes = NodeTypes({
					...nodeTypeArguments,
					nodeWithRequests: { type: nodeTypeWithRequests, sourcePath: '' },
					...Object.fromEntries(
						toolNames.map((name) => [`${name}Type`, { type: recordingTool(name), sourcePath: '' }]),
					),
				});

				const graph = new DirectedGraph().addNodes(nodeWithRequests, ...toolNodes);
				for (const toolNode of toolNodes) {
					graph.addConnections({ from: toolNode, to: nodeWithRequests, type: 'ai_tool' });
				}
				const workflow = graph.toWorkflow({
					name: '',
					active: false,
					nodeTypes,
					settings: { executionOrder: workflowExecutionOrder },
				});

				const executionData = createRunExecutionData({
					startData: { startNodes: [{ name: nodeWithRequests.name, sourceData: null }] },
					executionData: {
						nodeExecutionStack: [
							{
								data: { main: [[{ json: { prompt: 'test prompt' } }]] },
								node: nodeWithRequests,
								source: { main: [{ previousNode: 'Start' }] },
							},
						],
					},
				});

				const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

				// ACT
				const result = await workflowExecute.processRunExecutionData(workflow);

				// ASSERT
				// Tools run in request order, and the requesting node resumes only after all of them
				expect(executionOrder).toEqual([...toolNames, 'nodeWithRequests']);

				// The responses handed back to the requesting node stay aligned with that order
				expect((response?.actionResponses ?? []).map((r) => r.action.nodeName)).toEqual(toolNames);

				// ...and so does what the logs panel sorts on
				const runData = result.data.resultData.runData;
				const executionIndexes = toolNames.map((name) => runData[name][0].executionIndex);
				expect(executionIndexes).toEqual([...executionIndexes].sort((a, b) => a - b));

				// Each response carries the output of a tool that ran, not its placeholder run
				expect(response?.actionResponses.every((r) => r.data.data !== undefined)).toBe(true);
			},
		);

		describe('queue entry of the resumed node', () => {
			const toolRequest = (id: string): EngineRequest => ({
				actions: [
					{
						actionType: 'ExecutionNodeAction',
						nodeName: 'tool',
						input: { query: 'test input' },
						type: 'ai_tool',
						id,
						metadata: {},
					},
				],
				metadata: {},
			});

			const agentAnswer = (response?: EngineResponse) => [
				[{ json: { toolCallIds: response?.actionResponses.map((r) => r.action.id) } }],
			];

			const tool = createNodeData({ name: 'tool', type: types.passThrough });
			const agent = createNodeData({ name: 'agent', type: 'agent' });

			test.each(['v0', 'v1'] as const)(
				'resumes a node without a parent after every tool round (%s)',
				async (executionOrder) => {
					const agentType = modifyNode(passThroughNode)
						.return(toolRequest('round_1'))
						.return(toolRequest('round_2'))
						.return(agentAnswer)
						.done();
					const workflow = new DirectedGraph()
						.addNodes(agent, tool)
						.addConnections({ from: tool, to: agent, type: NodeConnectionTypes.AiTool })
						.toWorkflow({
							name: '',
							active: false,
							nodeTypes: NodeTypes({
								...nodeTypeArguments,
								agent: { type: agentType, sourcePath: '' },
							}),
							settings: { executionOrder },
						});
					const executionData = createRunExecutionData({
						executionData: {
							nodeExecutionStack: [{ data: { main: [[{ json: {} }]] }, node: agent, source: null }],
						},
					});

					const result = await new WorkflowExecute(
						additionalData,
						executionMode,
						executionData,
					).processRunExecutionData(workflow);

					const { runData, lastNodeExecuted } = result.data.resultData;
					expect(result.status).toBe('success');
					expect(lastNodeExecuted).toBe('agent');
					expect(runData.tool.map((run) => run.executionStatus)).toEqual(['success', 'success']);
					expect(runData.agent).toHaveLength(1);
					expect(runData.agent[0].source).toEqual([]);
					expect(runData.agent[0].data?.main[0]?.[0].json).toEqual({ toolCallIds: ['round_2'] });
				},
			);

			test('keeps the source output, so later nodes resolve paired items', async () => {
				const agentType = modifyNode(passThroughNode)
					.return(toolRequest('round_1'))
					.return(agentAnswer)
					.done();
				const branchType = modifyNode(passThroughNode)
					.return([[], [{ json: {}, pairedItem: { item: 0 } }]])
					.done();
				const readerType = modifyNode(passThroughNode)
					.return(function (this: IExecuteFunctions) {
						const item = this.getWorkflowDataProxy(0).$('before').item as INodeExecutionData;
						return [[{ json: { fromBefore: item?.json.value } }]];
					})
					.done();
				const before = createNodeData({ name: 'before', type: types.passThrough });
				const branch = createNodeData({ name: 'branch', type: 'branch' });
				const reader = createNodeData({ name: 'reader', type: 'reader' });
				const workflow = new DirectedGraph()
					.addNodes(before, branch, agent, tool, reader)
					.addConnections(
						{ from: before, to: branch },
						{ from: branch, to: agent, outputIndex: 1 },
						{ from: agent, to: reader },
						{ from: tool, to: agent, type: NodeConnectionTypes.AiTool },
					)
					.toWorkflow({
						name: '',
						active: false,
						nodeTypes: NodeTypes({
							...nodeTypeArguments,
							agent: { type: agentType, sourcePath: '' },
							branch: { type: branchType, sourcePath: '' },
							reader: { type: readerType, sourcePath: '' },
						}),
						settings: { executionOrder: 'v1' },
					});
				const executionData = createRunExecutionData({
					executionData: {
						nodeExecutionStack: [
							{ data: { main: [[{ json: { value: 'original' } }]] }, node: before, source: null },
						],
					},
				});

				const result = await new WorkflowExecute(
					additionalData,
					executionMode,
					executionData,
				).processRunExecutionData(workflow);

				const { runData } = result.data.resultData;
				expect(runData.agent[0].source).toEqual([
					{ previousNode: 'branch', previousNodeOutput: 1, previousNodeRun: 0 },
				]);
				expect(runData.reader[0].data?.main[0]?.[0].json).toEqual({ fromBefore: 'original' });
			});
		});

		test('resets responses between different node executions', async () => {
			// ARRANGE
			let firstResponse: EngineResponse | undefined;
			let secondResponse: EngineResponse | undefined;

			// Create first node that returns Request with actions
			const firstNodeWithRequests = modifyNode(passThroughNode)
				.return({
					actions: [
						{
							actionType: 'ExecutionNodeAction',
							nodeName: 'tool1',
							input: { data: 'first node input' },
							type: 'ai_tool',
							id: 'first_action',
							metadata: {},
						},
					],
					metadata: { requestId: 'first_request' },
				})
				.return((response?: EngineResponse) => {
					firstResponse = response;
					return [[{ json: { result: 'first node completed' } }]];
				})
				.done();

			// Create second node that should NOT receive responses from the first node
			const secondNodeWithRequests = modifyNode(passThroughNode)
				.return((response?: EngineResponse) => {
					secondResponse = response;
					// This should receive an empty response, not the first node's responses
					return [[{ json: { result: 'second node completed' } }]];
				})
				.done();

			const tool1Node = createNodeData({ name: 'tool1', type: types.passThrough });
			const firstNode = createNodeData({ name: 'firstNode', type: 'firstNodeType' });
			const secondNode = createNodeData({ name: 'secondNode', type: 'secondNodeType' });

			const customNodeTypes = NodeTypes({
				...nodeTypeArguments,
				firstNodeType: { type: firstNodeWithRequests, sourcePath: '' },
				secondNodeType: { type: secondNodeWithRequests, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(firstNode, tool1Node, secondNode)
				.addConnections({ from: firstNode, to: secondNode })
				.toWorkflow({
					name: '',
					active: false,
					nodeTypes: customNodeTypes,
					settings: { executionOrder: 'v1' },
				});

			const taskDataConnection = { main: [[{ json: { input: 'start' } }]] };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: firstNode.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [
						{
							data: taskDataConnection,
							node: firstNode,
							source: { main: [{ previousNode: 'Start' }] },
						},
					],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			// 1. First node should receive responses from its tool execution
			expect(firstResponse).toBeDefined();
			expect(firstResponse?.actionResponses).toHaveLength(1);

			// 2. Second node should receive empty responses (not the first node's responses)
			expect(secondResponse).toBeDefined();
			expect(secondResponse?.actionResponses).toHaveLength(0); // This should be empty due to reset
			expect(secondResponse?.metadata).toEqual({}); // Empty metadata

			// 3. Both nodes should have completed successfully
			const runData = result.data.resultData.runData;
			expect(runData[firstNode.name]).toHaveLength(1);
			expect(runData[secondNode.name]).toHaveLength(1);
		});

		test('does not duplicate actionResponses when a resumed node retries on fail', async () => {
			const receivedCounts: number[] = [];

			const agentNodeType = modifyNode(passThroughNode)
				.return({
					actions: [
						{
							actionType: 'ExecutionNodeAction',
							nodeName: 'tool1',
							input: { query: 'test' },
							type: 'ai_tool',
							id: 'call_1',
							metadata: {},
						},
					],
					metadata: { iterationCount: 1 },
				})
				.return((response?: EngineResponse) => {
					receivedCounts.push(response?.actionResponses.length ?? 0);
					throw new Error('Transient failure on resumed agent turn');
				})
				.return((response?: EngineResponse) => {
					receivedCounts.push(response?.actionResponses.length ?? 0);
					return [[{ json: { output: 'ok' } }]];
				})
				.done();

			const tool1Node = createNodeData({ name: 'tool1', type: types.passThrough });
			const agentNode: INode = {
				...createNodeData({ name: 'agentNode', type: 'agentNodeType' }),
				retryOnFail: true,
				maxTries: 2,
				waitBetweenTries: 1,
			};

			const customNodeTypes = NodeTypes({
				...nodeTypeArguments,
				agentNodeType: { type: agentNodeType, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(agentNode, tool1Node)
				.addConnections({ from: tool1Node, to: agentNode, type: 'ai_tool' })
				.toWorkflow({
					name: '',
					active: false,
					nodeTypes: customNodeTypes,
					settings: { executionOrder: 'v1' },
				});

			const taskDataConnection = { main: [[{ json: { input: 'start' } }]] };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: agentNode.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [
						{
							data: taskDataConnection,
							node: agentNode,
							source: { main: [{ previousNode: 'Start' }] },
						},
					],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			const result = await workflowExecute.processRunExecutionData(workflow);

			expect(result.data.resultData.error).toBeUndefined();
			expect(receivedCounts).toEqual([1, 1]);
		});

		test('preserves inputOverride and sets error output when AI tool node fails', async () => {
			// ARRANGE
			// Create an error-throwing tool node
			const errorMessage = 'Tool execution failed with validation error';
			const errorThrowingNode: INodeType = {
				...passThroughNode,
				async execute(): Promise<INodeExecutionData[][]> {
					throw new Error(errorMessage);
				},
			};

			const toolNode = createNodeData({ name: 'errorTool', type: 'errorThrowingNode' });
			const toolInput = { query: 'test input that will fail' };

			const agentNodeType = modifyNode(passThroughNode)
				.return({
					actions: [
						{
							actionType: 'ExecutionNodeAction',
							nodeName: toolNode.name,
							input: toolInput,
							type: 'ai_tool',
							id: 'action_1',
							metadata: {},
						},
					],
					metadata: { requestId: 'test_request' },
				})
				.done();
			const agentNode = createNodeData({ name: 'agentNode', type: 'agentNodeType' });

			const customNodeTypes = NodeTypes({
				...nodeTypeArguments,
				agentNodeType: { type: agentNodeType, sourcePath: '' },
				errorThrowingNode: { type: errorThrowingNode, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(agentNode, toolNode)
				.addConnections({ from: toolNode, to: agentNode, type: 'ai_tool' })
				.toWorkflow({
					name: '',
					active: false,
					nodeTypes: customNodeTypes,
					settings: { executionOrder: 'v1' },
				});

			const taskDataConnection = { main: [[{ json: { prompt: 'test prompt' } }]] };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: agentNode.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [
						{
							data: taskDataConnection,
							node: agentNode,
							source: { main: [{ previousNode: 'Start' }] },
						},
					],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			const runData = result.data.resultData.runData;

			// Tool node should have exactly one entry (not two separate entries)
			expect(runData[toolNode.name]).toHaveLength(1);

			const toolRunData = runData[toolNode.name][0];

			// inputOverride should be preserved (set by requests-response.ts before execution)
			expect(toolRunData.inputOverride).toBeDefined();
			expect(toolRunData.inputOverride?.ai_tool).toBeDefined();
			expect(toolRunData.inputOverride?.ai_tool?.[0]?.[0]?.json).toMatchObject({
				query: 'test input that will fail',
			});

			// Error output should be set under the correct connection type (ai_tool)
			expect(toolRunData.data).toBeDefined();
			expect(toolRunData.data?.ai_tool).toBeDefined();
			expect(toolRunData.data?.ai_tool?.[0]?.[0]?.json).toMatchObject({
				error: errorMessage,
			});

			// Execution status should be error
			expect(toolRunData.executionStatus).toBe('error');

			// Error should be captured
			expect(toolRunData.error).toBeDefined();
			expect(toolRunData.error?.message).toContain(errorMessage);
		});
	});

	describe('lastNodeExecuted tracking', () => {
		test('sets lastNodeExecuted when node returns successful data', async () => {
			// ARRANGE
			const node = createNodeData({ name: 'successfulNode', type: types.passThrough });
			const workflow = new DirectedGraph()
				.addNodes(node)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const taskDataConnection = { main: [[{ json: { foo: 'bar' } }]] };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: node.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [{ data: taskDataConnection, node, source: null }],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			// When node returns data, lastNodeExecuted should be set (line 1919-1921 in workflow-execute.ts)
			expect(result.data.resultData.lastNodeExecuted).toBe('successfulNode');
		});

		test('does not set lastNodeExecuted when node returns no data', async () => {
			// ARRANGE
			const nodeReturningNull = modifyNode(passThroughNode).return(null).done();

			const node = createNodeData({ name: 'nodeReturningNull', type: 'nodeReturningNull' });

			const nodeTypes = NodeTypes({
				...nodeTypeArguments,
				nodeReturningNull: { type: nodeReturningNull, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(node)
				.toWorkflow({ name: '', active: false, nodeTypes, settings: { executionOrder: 'v1' } });

			const taskDataConnection = { main: [[{ json: { foo: 'bar' } }]] };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: node.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [{ data: taskDataConnection, node, source: null }],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			// ACT
			const result = await workflowExecute.processRunExecutionData(workflow);

			// ASSERT
			// When node returns null, lastNodeExecuted should NOT be set
			expect(result.data.resultData.lastNodeExecuted).toBeUndefined();
		});
	});

	describe('pairedItem sourceOverwrite handling', () => {
		test('preserves sourceOverwrite for tools to enable expression resolution', async () => {
			// Test: DataNode → AgentNode → ToolNode where ToolNode accesses DataNode via expressions
			const dataNodeOutput = { field: 'testValue', nested: { value: 42 } };
			const dataNode = createNodeData({ name: 'DataNode', type: types.passThrough });

			const toolNodeType = modifyNode(passThroughNode)
				.return(function (this: IExecuteFunctions, response?: EngineResponse) {
					try {
						const proxy = this.getWorkflowDataProxy(0);

						const dataNodeItem = proxy.$('DataNode').item as INodeExecutionData;
						const fieldValue = dataNodeItem?.json?.field;
						const nestedValue = (dataNodeItem?.json?.nested as IDataObject)?.value;

						return [
							[
								{
									json: {
										toolResult: 'Tool executed successfully',
										dataNodeField: fieldValue,
										dataNodeNested: nestedValue,
										response,
									},
								},
							],
						];
					} catch (error) {
						return [
							[
								{
									json: {
										toolResult: 'Failed to access DataNode',
										error: (error as Error).message,
										response,
									},
								},
							],
						];
					}
				})
				.done();
			const toolNode = createNodeData({ name: 'ToolNode', type: 'toolNodeType' });

			const agentNodeType = modifyNode(passThroughNode)
				.return({
					actions: [
						{
							actionType: 'ExecutionNodeAction',
							nodeName: toolNode.name,
							input: { query: 'test query' },
							type: 'ai_tool',
							id: 'tool_action_1',
							metadata: {},
						},
					],
					metadata: { requestId: 'test_agent_request' },
				})
				.return((response?: EngineResponse) => {
					return [[{ json: { agentResult: 'Agent completed', response } }]];
				})
				.done();
			const agentNode = createNodeData({ name: 'AgentNode', type: 'agentNodeType' });

			const customNodeTypes = NodeTypes({
				...nodeTypeArguments,
				agentNodeType: { type: agentNodeType, sourcePath: '' },
				toolNodeType: { type: toolNodeType, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(dataNode, agentNode, toolNode)
				.addConnections({ from: dataNode, to: agentNode })
				.addConnections({ from: toolNode, to: agentNode, type: 'ai_tool' })
				.toWorkflow({
					name: '',
					active: false,
					nodeTypes: customNodeTypes,
					settings: { executionOrder: 'v1' },
				});

			const taskDataConnection = { main: [[{ json: dataNodeOutput }]] };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: dataNode.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [{ data: taskDataConnection, node: dataNode, source: null }],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			const result = await workflowExecute.processRunExecutionData(workflow);
			const runData = result.data.resultData.runData;

			// Verify preserveSourceOverwrite metadata is set
			expect(runData[toolNode.name][0].metadata?.preserveSourceOverwrite).toBeDefined();

			// Verify sourceOverwrite points to DataNode
			const toolInput = runData[toolNode.name][0].inputOverride?.ai_tool?.[0]?.[0];
			expect(toolInput?.pairedItem).toBeDefined();
			if (typeof toolInput?.pairedItem === 'object' && !Array.isArray(toolInput.pairedItem)) {
				expect(toolInput.pairedItem.sourceOverwrite?.previousNode).toBe(dataNode.name);
			}

			// Verify tool successfully accessed DataNode data via sourceOverwrite
			const toolOutput = runData[toolNode.name][0].data?.ai_tool?.[0]?.[0]?.json;
			expect(toolOutput?.toolResult).toBe('Tool executed successfully');
			expect(toolOutput?.dataNodeField).toBe('testValue');
			expect(toolOutput?.dataNodeNested).toBe(42);
			expect(toolOutput).not.toHaveProperty('error');
		});

		test('sourceOverwrite works correctly in loop scenarios', async () => {
			// Test: TriggerNode → LoopNode → DataNode → IFNode
			// IFNode evaluates $('DataNode').item.json.email
			const triggerData = { email: 'test@example.com', name: 'Test User' };
			const triggerNode = createNodeData({ name: 'TriggerNode', type: types.passThrough });

			let loopIteration = 0;
			const loopNodeType = modifyNode(passThroughNode)
				.return(function (this: IExecuteFunctions) {
					const items = this.getInputData();
					loopIteration++;

					return [
						items.map((item, index) => ({
							json: item.json,
							pairedItem: {
								item: index,
								input: 0,
								sourceOverwrite: {
									previousNode: triggerNode.name,
									previousNodeOutput: 0,
									previousNodeRun: 0,
								},
							},
						})),
					];
				})
				.done();
			const loopNode = createNodeData({ name: 'LoopNode', type: 'loopNodeType' });
			const dataNode = createNodeData({ name: 'DataNode', type: types.passThrough });

			let expressionError: Error | undefined;
			const ifNodeType = modifyNode(passThroughNode)
				.return(function (this: IExecuteFunctions) {
					try {
						const proxy = this.getWorkflowDataProxy(0);

						const dataNodeItem = proxy.$('DataNode').item as INodeExecutionData;
						const email = dataNodeItem?.json?.email;

						return [
							[
								{
									json: {
										result: 'Expression resolved',
										email,
										iteration: loopIteration,
									},
								},
							],
						];
					} catch (error) {
						expressionError = error;
						throw error;
					}
				})
				.done();
			const ifNode = createNodeData({ name: 'IFNode', type: 'ifNodeType' });

			const customNodeTypes = NodeTypes({
				...nodeTypeArguments,
				loopNodeType: { type: loopNodeType, sourcePath: '' },
				ifNodeType: { type: ifNodeType, sourcePath: '' },
			});

			const workflow = new DirectedGraph()
				.addNodes(triggerNode, loopNode, dataNode, ifNode)
				.addConnections({ from: triggerNode, to: loopNode })
				.addConnections({ from: loopNode, to: dataNode })
				.addConnections({ from: dataNode, to: ifNode })
				.toWorkflow({
					name: '',
					active: false,
					nodeTypes: customNodeTypes,
					settings: { executionOrder: 'v1' },
				});

			const taskDataConnection = { main: [[{ json: triggerData }]] };
			const executionData = createRunExecutionData({
				startData: { startNodes: [{ name: triggerNode.name, sourceData: null }] },
				executionData: {
					nodeExecutionStack: [{ data: taskDataConnection, node: triggerNode, source: null }],
				},
			});

			const workflowExecute = new WorkflowExecute(additionalData, executionMode, executionData);

			await expect(workflowExecute.processRunExecutionData(workflow)).resolves.toBeTruthy();
			expect(expressionError).toBeUndefined();
		});
	});
});
