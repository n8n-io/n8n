import { mockInstance } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import { UUID_V7_PATTERN } from '@n8n/constants';
import { ConflictError, NotFoundError, NotImplementedError, UserError } from '@n8n/errors';
import type {
	INode,
	INodeExecutionData,
	INodeType,
	IPinData,
	IRunData,
	ITaskData,
	ITaskDataConnections,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
	StartNodeData,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { createRunExecutionData, NodeConnectionTypes } from 'n8n-workflow';
import { stringify } from 'flatted';
import { mock } from 'vitest-mock-extended';

import type { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import type { ResumableExecution } from '@/interfaces';
import { EngineV2LifecycleSubscriptions } from '@/modules/engine-v2/lifecycle-events/engine-lifecycle-event-subscriptions';
import type { NodeTypes } from '@/node-types';
import {
	EngineDidNotAdmitError,
	type EngineDataPlaneProxyService,
} from '@/services/engine-data-plane-proxy.service';
import { createExecutionIdV2 } from '@/executions/execution-id';
import { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import type {
	EngineV2ManualRunPlanner,
	ManualRunPlan,
} from '@/services/engine-v2-manual-run-planner';
import type { EngineV2PayloadFiles } from '@/services/engine-v2-payload-files.service';
import type { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';

const node = (id: string, name: string, type: string): INode => ({
	id,
	name,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

const MANUAL_TRIGGER = node('trigger-id', 'When clicking Execute', 'n8n-nodes-base.manualTrigger');
const WEBHOOK_TRIGGER = node('webhook-id', 'Webhook', 'n8n-nodes-base.webhook');
const SCHEDULE_TRIGGER = node('schedule-id', 'Schedule Trigger', 'n8n-nodes-base.scheduleTrigger');
const SET_NODE = node('set-id', 'Edit Fields', 'n8n-nodes-base.set');
const ERROR_TRIGGER_TYPE = 'n8n-nodes-base.errorTrigger';
const ERROR_TRIGGER = node('error-trigger-id', 'Error Trigger', ERROR_TRIGGER_TYPE);

function workflow(overrides: Partial<IWorkflowBase> = {}): IWorkflowBase {
	return {
		id: 'wf-1',
		name: 'My workflow',
		active: false,
		isArchived: false,
		activeVersionId: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		nodes: [MANUAL_TRIGGER, SET_NODE],
		connections: {
			[MANUAL_TRIGGER.name]: {
				main: [[{ node: SET_NODE.name, type: NodeConnectionTypes.Main, index: 0 }]],
			},
		},
		settings: { engineType: 'v2' },
		...overrides,
	};
}

const taskData = (main: ITaskDataConnections['main']): ITaskData => ({
	startTime: 0,
	executionIndex: 0,
	executionTime: 0,
	source: [],
	data: { main },
});

function runData(
	overrides: Partial<IWorkflowExecutionDataProcess> = {},
): IWorkflowExecutionDataProcess {
	return {
		executionMode: 'manual',
		workflowData: workflow(),
		triggerToStartFrom: { name: MANUAL_TRIGGER.name },
		...overrides,
	};
}

/** What `prepareExecutionData` hands the dispatcher: the fired trigger's output. */
function webhookRunData(
	main: Array<INodeExecutionData[] | null> = [[{ json: { body: 'hi' } }]],
	overrides: Partial<IWorkflowExecutionDataProcess> = {},
): IWorkflowExecutionDataProcess {
	return {
		executionMode: 'webhook',
		workflowData: workflow({
			nodes: [WEBHOOK_TRIGGER, SET_NODE],
			connections: {
				[WEBHOOK_TRIGGER.name]: {
					main: [[{ node: SET_NODE.name, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			},
		}),
		executionData: createRunExecutionData({
			executionData: {
				nodeExecutionStack: [{ node: WEBHOOK_TRIGGER, data: { main }, source: null }],
			},
		}),
		...overrides,
	};
}

/** What `WorkflowExecutionService.runWorkflow` hands the dispatcher for an active trigger. */
function triggerRunData(
	main: Array<INodeExecutionData[] | null> = [[{ json: { at: '2026-09-03T07:00:00.000Z' } }]],
	overrides: Partial<IWorkflowExecutionDataProcess> = {},
): IWorkflowExecutionDataProcess {
	return {
		executionMode: 'trigger',
		workflowData: workflow({
			nodes: [SCHEDULE_TRIGGER, SET_NODE],
			connections: {
				[SCHEDULE_TRIGGER.name]: {
					main: [[{ node: SET_NODE.name, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			},
		}),
		executionData: createRunExecutionData({
			executionData: {
				nodeExecutionStack: [{ node: SCHEDULE_TRIGGER, data: { main }, source: null }],
			},
		}),
		...overrides,
	};
}

/** What `WorkflowExecutionService.executeErrorWorkflow` hands the dispatcher. */
function errorRunData(
	settings: IWorkflowBase['settings'] = { engineType: 'v2' },
): IWorkflowExecutionDataProcess {
	const item = {
		execution: { id: 'failed-exec', error: { message: 'boom' }, mode: 'trigger' },
		workflow: { id: 'failed-wf', name: 'Failed' },
	};
	const parentExecution = {
		executionId: 'failed-exec',
		workflowId: 'failed-wf',
		shouldResume: false,
	};
	return {
		executionMode: 'error',
		workflowData: workflow({
			id: 'error-wf',
			nodes: [ERROR_TRIGGER, SET_NODE],
			connections: {
				[ERROR_TRIGGER.name]: {
					main: [[{ node: SET_NODE.name, type: NodeConnectionTypes.Main, index: 0 }]],
				},
			},
			settings,
		}),
		executionData: createRunExecutionData({
			executionData: {
				nodeExecutionStack: [
					{
						node: ERROR_TRIGGER,
						data: { main: [[{ json: item }]] },
						source: null,
						metadata: { parentExecution },
					},
				],
			},
			parentExecution,
		}),
		projectId: 'project-1',
	};
}

describe('EngineV2Dispatcher', () => {
	const proxy = mock<EngineDataPlaneProxyService>();
	const credentialsPermissionChecker = mock<CredentialsPermissionChecker>();
	const pushRegistry = mock<EngineV2PushRegistry>();
	const payloadFiles = mock<EngineV2PayloadFiles>();
	const manualRunPlanner = mock<EngineV2ManualRunPlanner>();
	const nodeTypes = mock<NodeTypes>();
	const lifecycleSubscriptions = mockInstance(EngineV2LifecycleSubscriptions);

	let dispatcher: EngineV2Dispatcher;

	beforeEach(() => {
		vi.clearAllMocks();
		lifecycleSubscriptions.subscribe.mockResolvedValue(undefined);
		lifecycleSubscriptions.hasListener.mockReturnValue(false);
		proxy.isAvailable.mockReturnValue(true);
		proxy.startExecution.mockResolvedValue({ executionId: 'dp-uuid' });
		payloadFiles.claimForExecution.mockResolvedValue(undefined);
		payloadFiles.discard.mockResolvedValue(undefined);
		manualRunPlanner.applies.mockReturnValue(false);
		manualRunPlanner.seedPinnedNodesWithoutEdges.mockReturnValue([]);
		// `clearAllMocks` keeps an implementation that a test set. Each test starts
		// with node types that declare no annotation.
		nodeTypes.getByNameAndVersion.mockImplementation(() =>
			mock<INodeType>({ description: { properties: [] } }),
		);
		dispatcher = new EngineV2Dispatcher(
			proxy,
			credentialsPermissionChecker,
			pushRegistry,
			payloadFiles,
			manualRunPlanner,
			nodeTypes,
			mock<GlobalConfig>({
				nodes: { errorTriggerType: ERROR_TRIGGER_TYPE },
				executions: { timeout: -1, maxTimeout: 3600 },
			}),
		);
	});

	describe('routesToEngineV2', () => {
		it('routes a manual run of a workflow that opted into engine v2', () => {
			expect(dispatcher.routesToEngineV2(runData())).toBe(true);
		});

		it.each([
			{ name: 'no engineType', settings: {} },
			{ name: 'engineType v1', settings: { engineType: 'v1' as const } },
		])('does not route a workflow with $name', ({ settings }) => {
			const data = runData({ workflowData: workflow({ settings }) });

			expect(dispatcher.routesToEngineV2(data)).toBe(false);
		});

		it('routes a webhook run of a workflow that opted into engine v2', () => {
			expect(dispatcher.routesToEngineV2(webhookRunData())).toBe(true);
		});

		it('routes an active trigger run of a workflow that opted into engine v2', () => {
			expect(dispatcher.routesToEngineV2(triggerRunData())).toBe(true);
		});

		it.each<WorkflowExecuteMode>(['retry', 'chat', 'evaluation'])(
			'does not route a %s run',
			(executionMode) => {
				expect(dispatcher.routesToEngineV2(runData({ executionMode }))).toBe(false);
			},
		);

		it('answers the same question for a workflow and a mode alone', () => {
			expect(dispatcher.handlesWorkflow(workflow(), 'webhook')).toBe(true);
			expect(dispatcher.handlesWorkflow(workflow({ settings: {} }), 'webhook')).toBe(false);
			expect(dispatcher.handlesWorkflow(workflow(), 'trigger')).toBe(true);
			expect(dispatcher.handlesWorkflow(workflow({ settings: {} }), 'trigger')).toBe(false);
		});

		it('routes an error run of a workflow that opted into engine v2', () => {
			expect(dispatcher.routesToEngineV2(errorRunData())).toBe(true);
		});

		it('does not route an error run of a workflow on engine v1', () => {
			expect(dispatcher.routesToEngineV2(errorRunData({ engineType: 'v1' }))).toBe(false);
		});

		it('does not route an error run on an instance without the data plane client', () => {
			proxy.isAvailable.mockReturnValue(false);

			expect(dispatcher.routesToEngineV2(errorRunData())).toBe(false);
		});

		it('still routes a manual run on an instance without the data plane client', () => {
			proxy.isAvailable.mockReturnValue(false);

			expect(dispatcher.routesToEngineV2(runData())).toBe(true);
		});

		it('does not route a polled run, which hands `run` its own execution row', () => {
			const existingExecution = mock<ResumableExecution>({ executionId: '42' });

			expect(dispatcher.routesToEngineV2(triggerRunData(), existingExecution)).toBe(false);
		});

		it('does not route a resumed execution', () => {
			const existingExecution = mock<ResumableExecution>({ executionId: '42' });

			expect(dispatcher.routesToEngineV2(runData(), existingExecution)).toBe(false);
		});
	});

	describe('start', () => {
		it('mints the execution id and sends it to the data plane', async () => {
			const executionId = await dispatcher.start(runData());

			expect(executionId).toMatch(UUID_V7_PATTERN);
			expect(proxy.startExecution).toHaveBeenCalledWith(
				expect.objectContaining({ executionId, workflowId: 'wf-1', mode: 'manual' }),
			);
		});

		it.each([
			['a manual run', runData()],
			['an active trigger run', triggerRunData()],
			['a webhook run that answers on receipt', webhookRunData()],
		])('tells the data plane that nobody listens for %s', async (_name, data) => {
			await dispatcher.start(data);

			expect(proxy.startExecution).toHaveBeenCalledWith(
				expect.objectContaining({ responseExpectation: { kind: 'none' } }),
			);
		});

		it.each([
			['lastNode', 'runEnd'],
			['responseNode', 'stepResponse'],
		] as const)(
			'runs under the caller id and expects %s to answer with %s',
			async (responseMode, kind) => {
				const executionId = createExecutionIdV2();

				const started = await dispatcher.start(
					webhookRunData(undefined, {
						engineV2ExecutionId: executionId,
						engineV2Response: { responseMode },
					}),
				);

				expect(started).toBe(executionId);
				expect(proxy.startExecution).toHaveBeenCalledWith(
					expect.objectContaining({ executionId, responseExpectation: { kind } }),
				);
			},
		);

		it.each([
			['no caller id', { minted: false, listened: false }],
			['a caller id that nobody listens to', { minted: true, listened: false }],
			['a caller id with a listener', { minted: true, listened: true }],
		])(
			'subscribes to lifecycle events for a run with a push ref and %s',
			async (_name, { minted, listened }) => {
				const callerId = minted ? createExecutionIdV2() : undefined;
				lifecycleSubscriptions.hasListener.mockImplementation((id) => listened && id === callerId);

				const executionId = await dispatcher.start(
					runData({ pushRef: 'push-1', engineV2ExecutionId: callerId }),
				);

				expect(proxy.startExecution).toHaveBeenCalledWith(
					expect.objectContaining({ lifecycleEventSubscription: { kind: 'all' } }),
				);
				expect(lifecycleSubscriptions.subscribe).toHaveBeenCalledWith(executionId);
			},
		);

		it('requests lifecycle events for a run with a listener and without a push ref', async () => {
			const executionId = createExecutionIdV2();
			lifecycleSubscriptions.hasListener.mockImplementation((id) => id === executionId);

			await dispatcher.start(runData({ engineV2ExecutionId: executionId }));

			expect(proxy.startExecution).toHaveBeenCalledWith(
				expect.objectContaining({ lifecycleEventSubscription: { kind: 'all' } }),
			);
			expect(pushRegistry.register).not.toHaveBeenCalled();
			expect(lifecycleSubscriptions.subscribe).not.toHaveBeenCalled();
		});

		it.each([
			['a manual run without a push ref', runData()],
			['an active trigger run', triggerRunData()],
			['a webhook run', webhookRunData()],
			[
				'a webhook run with a caller id that nobody listens to',
				webhookRunData(undefined, { engineV2ExecutionId: createExecutionIdV2() }),
			],
		])('does not subscribe to lifecycle events for %s', async (_name, data) => {
			await dispatcher.start(data);

			const [request] = proxy.startExecution.mock.calls[0];
			expect(request.lifecycleEventSubscription).toBeUndefined();
		});

		it('sends the workflow beside the graph, narrowed to what a read reports', async () => {
			const workflowData = workflow();

			await dispatcher.start(runData({ workflowData }));

			const { workflow: document } = proxy.startExecution.mock.calls[0][0];
			// Exactly the projection the execution read serves. Anything wider ships
			// the raw row to the data plane and back out to the editor.
			expect(Object.keys(document).sort()).toEqual([
				'connections',
				'id',
				'name',
				'nodeGroups',
				'nodes',
				'settings',
			]);
			expect(document).toMatchObject({
				id: 'wf-1',
				name: 'My workflow',
				nodes: workflowData.nodes,
				connections: workflowData.connections,
			});
		});

		it('stores the pin data of a manual run beside the workflow', async () => {
			const pinData = { [SET_NODE.name]: [{ json: { pinned: true } }] } as IPinData;

			await dispatcher.start(runData({ pinData }));

			const { workflow: document } = proxy.startExecution.mock.calls[0][0];
			expect(document.pinData).toEqual(pinData);
		});

		it('falls back to the pin data saved on the workflow for a manual run', async () => {
			const pinData = { [SET_NODE.name]: [{ json: { pinned: true } }] } as IPinData;

			await dispatcher.start(runData({ workflowData: workflow({ pinData }) }));

			const { workflow: document } = proxy.startExecution.mock.calls[0][0];
			expect(document.pinData).toEqual(pinData);
		});

		it('stores no pin data for a production run, as v1 ignores it there', async () => {
			const pinData = { [SET_NODE.name]: [{ json: { pinned: true } }] } as IPinData;

			const data = webhookRunData();
			data.workflowData.pinData = pinData;

			await dispatcher.start(data);

			const { workflow: document } = proxy.startExecution.mock.calls[0][0];
			expect(document).not.toHaveProperty('pinData');
		});

		it('passes the v1 mode and the caller to the data plane', async () => {
			await dispatcher.start(runData({ userId: 'user-1', projectId: 'project-1' }));

			expect(proxy.startExecution).toHaveBeenCalledWith(
				expect.objectContaining({
					callerContext: { hostMode: 'manual', userId: 'user-1', projectId: 'project-1' },
				}),
			);
		});

		it('converts the workflow to a graph', async () => {
			await dispatcher.start(runData());

			const { graph } = proxy.startExecution.mock.calls[0][0];
			expect(graph.nodes).toEqual([
				expect.objectContaining({
					id: MANUAL_TRIGGER.id,
					name: MANUAL_TRIGGER.name,
					type: 'trigger',
				}),
				expect.objectContaining({ id: SET_NODE.id, type: 'v1-node' }),
			]);
			expect(graph.edges).toEqual([
				{ from: MANUAL_TRIGGER.id, to: SET_NODE.id, outputIndex: 0, inputIndex: 0 },
			]);
		});

		it('marks a node as idempotent when its node type declares that annotation', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation((type) =>
				mock<INodeType>({
					description: {
						properties: [],
						annotations: type === SET_NODE.type ? { idempotent: true } : undefined,
					},
				}),
			);

			await dispatcher.start(runData());

			const { graph } = proxy.startExecution.mock.calls[0][0];
			expect(graph.nodes.find(({ id }) => id === SET_NODE.id)).toMatchObject({ idempotent: true });
		});

		it('leaves a node unmarked when its node type is not known', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation(() => {
				throw new Error('Unrecognized node type');
			});

			await dispatcher.start(runData());

			const { graph } = proxy.startExecution.mock.calls[0][0];
			expect(graph.nodes.find(({ id }) => id === SET_NODE.id)).not.toHaveProperty('idempotent');
		});

		it('converts only the branch of the selected manual trigger', async () => {
			const otherTrigger = node(
				'other-trigger-id',
				'When clicking Other Execute',
				'n8n-nodes-base.manualTrigger',
			);
			const otherSetNode = node('other-set-id', 'Other Edit Fields', 'n8n-nodes-base.set');
			const data = runData({
				workflowData: workflow({
					nodes: [MANUAL_TRIGGER, SET_NODE, otherTrigger, otherSetNode],
					connections: {
						[MANUAL_TRIGGER.name]: {
							main: [[{ node: SET_NODE.name, type: NodeConnectionTypes.Main, index: 0 }]],
						},
						[otherTrigger.name]: {
							main: [
								[
									{ node: SET_NODE.name, type: NodeConnectionTypes.Main, index: 0 },
									{ node: otherSetNode.name, type: NodeConnectionTypes.Main, index: 0 },
								],
							],
						},
					},
				}),
			});

			await dispatcher.start(data);

			const { graph } = proxy.startExecution.mock.calls[0][0];
			expect(graph.nodes).toEqual([
				expect.objectContaining({
					id: MANUAL_TRIGGER.id,
					name: MANUAL_TRIGGER.name,
					type: 'trigger',
				}),
				expect.objectContaining({ id: SET_NODE.id, type: 'v1-node' }),
			]);
			expect(graph.edges).toEqual([
				{ from: MANUAL_TRIGGER.id, to: SET_NODE.id, outputIndex: 0, inputIndex: 0 },
			]);
		});

		// The check asks the acting user for a credential the project does not carry,
		// so the dispatcher has to hand it over. Asserting the `undefined` case below
		// alone would pass even if `data.userId` were dropped.
		it('forwards the acting user to the credential check', async () => {
			await dispatcher.start(runData({ userId: 'user-1' }));

			expect(credentialsPermissionChecker.check).toHaveBeenCalledWith(
				'wf-1',
				[MANUAL_TRIGGER, SET_NODE],
				'user-1',
			);
		});

		it('checks credential permissions before converting', async () => {
			const failure = new UserError('Node "X" uses invalid credential');
			credentialsPermissionChecker.check.mockRejectedValueOnce(failure);

			await expect(dispatcher.start(runData())).rejects.toThrow(failure);

			expect(credentialsPermissionChecker.check).toHaveBeenCalledWith(
				'wf-1',
				[MANUAL_TRIGGER, SET_NODE],
				undefined,
			);
			expect(proxy.startExecution).not.toHaveBeenCalled();
		});

		it('lets the converter find the trigger when none was selected', async () => {
			await dispatcher.start(runData({ triggerToStartFrom: undefined }));

			const { graph } = proxy.startExecution.mock.calls[0][0];
			expect(graph.nodes).toEqual([
				expect.objectContaining({
					id: MANUAL_TRIGGER.id,
					name: MANUAL_TRIGGER.name,
					type: 'trigger',
				}),
				expect.objectContaining({ id: SET_NODE.id, type: 'v1-node' }),
			]);
		});

		describe('a webhook run', () => {
			it('starts a production run on the engine', async () => {
				const executionId = await dispatcher.start(webhookRunData());

				expect(proxy.startExecution).toHaveBeenCalledWith(
					expect.objectContaining({ executionId, workflowId: 'wf-1', mode: 'production' }),
				);
			});

			it('stays a manual run for a test webhook', async () => {
				await dispatcher.start(webhookRunData(undefined, { executionMode: 'manual' }));

				expect(proxy.startExecution.mock.calls[0][0].mode).toBe('manual');
			});

			it('roots the graph at the webhook node and makes it the trigger step', async () => {
				await dispatcher.start(webhookRunData());

				const { graph } = proxy.startExecution.mock.calls[0][0];
				expect(graph.nodes).toEqual([
					expect.objectContaining({
						id: WEBHOOK_TRIGGER.id,
						name: WEBHOOK_TRIGGER.name,
						type: 'trigger',
					}),
					expect.objectContaining({ id: SET_NODE.id, type: 'v1-node' }),
				]);
			});

			it('takes the payload from the webhook node output', async () => {
				await dispatcher.start(webhookRunData([[{ json: { body: 'hi' } }]]));

				expect(proxy.startExecution.mock.calls[0][0].triggerOutputs).toEqual([
					[{ json: { body: 'hi' } }],
				]);
			});

			it('keeps every output slot of a multi-method webhook', async () => {
				await dispatcher.start(webhookRunData([null, [{ json: { method: 'POST' } }]]));

				expect(proxy.startExecution.mock.calls[0][0].triggerOutputs).toEqual([
					null,
					[{ json: { method: 'POST' } }],
				]);
			});

			it('reports the webhook trigger to the editor', async () => {
				await dispatcher.start(webhookRunData(undefined, { pushRef: 'push-1' }));

				expect(pushRegistry.register.mock.calls[0][1].trigger).toEqual({
					nodeName: WEBHOOK_TRIGGER.name,
					outputs: [[{ json: { body: 'hi' } }]],
				});
			});

			it('prefers a named trigger over the seeded stack', async () => {
				const data = webhookRunData(undefined, {
					triggerToStartFrom: {
						name: MANUAL_TRIGGER.name,
						data: taskData([[{ json: { from: 'trigger' } }]]),
					},
					workflowData: workflow(),
				});

				await dispatcher.start(data);

				expect(proxy.startExecution.mock.calls[0][0].triggerOutputs).toEqual([
					[{ json: { from: 'trigger' } }],
				]);
			});

			it('ignores a seeded node that is not a trigger', async () => {
				const data = webhookRunData(undefined, {
					workflowData: workflow(),
					executionData: createRunExecutionData({
						executionData: {
							nodeExecutionStack: [
								{ node: SET_NODE, data: { main: [[{ json: { seeded: true } }]] }, source: null },
							],
						},
					}),
				});

				await dispatcher.start(data);

				expect(proxy.startExecution.mock.calls[0][0].triggerOutputs).toEqual([[{ json: {} }]]);
			});

			it('allows pinned data on the webhook trigger itself', async () => {
				const data = webhookRunData(undefined, {
					pinData: { [WEBHOOK_TRIGGER.name]: [{ json: { from: 'pin' } }] } as IPinData,
				});

				await expect(dispatcher.start(data)).resolves.toMatch(UUID_V7_PATTERN);
			});
		});

		describe('an active trigger run', () => {
			it('starts a production run on the engine', async () => {
				const executionId = await dispatcher.start(triggerRunData());

				expect(proxy.startExecution).toHaveBeenCalledWith(
					expect.objectContaining({ executionId, workflowId: 'wf-1', mode: 'production' }),
				);
			});

			it('roots the graph at the trigger node and makes it the trigger step', async () => {
				await dispatcher.start(triggerRunData());

				const { graph } = proxy.startExecution.mock.calls[0][0];
				expect(graph.nodes).toEqual([
					expect.objectContaining({
						id: SCHEDULE_TRIGGER.id,
						name: SCHEDULE_TRIGGER.name,
						type: 'trigger',
					}),
					expect.objectContaining({ id: SET_NODE.id, type: 'v1-node' }),
				]);
			});

			it('takes the payload from the trigger node output', async () => {
				await dispatcher.start(triggerRunData([[{ json: { at: 'now' } }]]));

				expect(proxy.startExecution.mock.calls[0][0].triggerOutputs).toEqual([
					[{ json: { at: 'now' } }],
				]);
			});

			it('registers no push session, because a production trigger run has no watcher', async () => {
				await dispatcher.start(triggerRunData());

				expect(pushRegistry.register).not.toHaveBeenCalled();
			});
		});

		describe('an error run', () => {
			it('starts a production run in the project of the failed workflow, with no user', async () => {
				const executionId = await dispatcher.start(errorRunData());

				expect(proxy.startExecution).toHaveBeenCalledWith(
					expect.objectContaining({
						executionId,
						workflowId: 'error-wf',
						mode: 'production',
						callerContext: { hostMode: 'error', userId: undefined, projectId: 'project-1' },
					}),
				);
			});

			it('roots the graph at the Error Trigger and passes the error item as its output', async () => {
				const data = errorRunData();
				await dispatcher.start(data);

				const { graph, triggerOutputs } = proxy.startExecution.mock.calls[0][0];
				expect(graph.nodes[0]).toEqual(
					expect.objectContaining({ id: ERROR_TRIGGER.id, type: 'trigger' }),
				);
				expect(triggerOutputs).toEqual(
					data.executionData?.executionData?.nodeExecutionStack[0].data.main,
				);
			});

			it('sends no link to the failed execution, which a caller over HTTP cannot set', async () => {
				await dispatcher.start(errorRunData());

				expect(proxy.startExecution.mock.calls[0][0]).not.toHaveProperty('errorSource');
			});
		});

		describe('resolveErrorWorkflowOnFailure', () => {
			const expected = () => proxy.startExecution.mock.calls[0][0].resolveErrorWorkflowOnFailure;
			const withErrorTrigger = (data: IWorkflowExecutionDataProcess) => {
				data.workflowData.nodes.push(ERROR_TRIGGER);
				return data;
			};
			const namingErrorWorkflow = (data: IWorkflowExecutionDataProcess, errorWorkflow: string) => {
				data.workflowData.settings = { ...data.workflowData.settings, errorWorkflow };
				return data;
			};

			it('is true for a production run whose settings name an error workflow', async () => {
				await dispatcher.start(namingErrorWorkflow(triggerRunData(), 'error-wf'));

				expect(expected()).toBe(true);
			});

			it('is true for a production run of a workflow with its own Error Trigger', async () => {
				await dispatcher.start(withErrorTrigger(webhookRunData()));

				expect(expected()).toBe(true);
			});

			it('is false for a production run with no error workflow', async () => {
				await dispatcher.start(triggerRunData());

				expect(expected()).toBe(false);
			});

			it.each(['DEFAULT', '={{ $json.id }}'])(
				'is false for a setting that names no workflow (%s)',
				async (errorWorkflow) => {
					await dispatcher.start(namingErrorWorkflow(triggerRunData(), errorWorkflow));

					expect(expected()).toBe(false);
				},
			);

			it('is false for a manual run, as v1 starts no error workflow for one', async () => {
				await dispatcher.start(namingErrorWorkflow(runData(), 'error-wf'));

				expect(expected()).toBe(false);
			});

			it('is false for a run whose caller suppressed the error workflow', async () => {
				const data = namingErrorWorkflow(triggerRunData(), 'error-wf');
				data.suppressErrorWorkflow = true;

				await dispatcher.start(data);

				expect(expected()).toBe(false);
			});

			it('reads the suppression kept in the manual data of the run', async () => {
				const data = namingErrorWorkflow(triggerRunData(), 'error-wf');
				data.executionData!.manualData = { suppressErrorWorkflow: true };

				await dispatcher.start(data);

				expect(expected()).toBe(false);
			});

			it('is true for an error run whose settings name another workflow', async () => {
				await dispatcher.start(errorRunData({ engineType: 'v2', errorWorkflow: 'other-wf' }));

				expect(expected()).toBe(true);
			});

			it('is false for an error run whose settings name the error workflow itself', async () => {
				await dispatcher.start(errorRunData({ engineType: 'v2', errorWorkflow: 'error-wf' }));

				expect(expected()).toBe(false);
			});

			it('is false for an error run that relies on its own Error Trigger', async () => {
				await dispatcher.start(errorRunData());

				expect(expected()).toBe(false);
			});
		});

		describe('a trigger that establishes an identity', () => {
			const hookedTrigger = {
				...node('hooked-id', 'Stripe Trigger', 'n8n-nodes-base.stripeTrigger'),
				parameters: { contextEstablishmentHooks: { hooks: [{ hookName: 'HttpHeaderExtractor' }] } },
			};

			const hookedWorkflow = () =>
				workflow({
					nodes: [hookedTrigger, SET_NODE],
					connections: {
						[hookedTrigger.name]: {
							main: [[{ node: SET_NODE.name, type: NodeConnectionTypes.Main, index: 0 }]],
						},
					},
				});

			// The context hooks mask the secret in the trigger item. The v2 path returns
			// before they run, so the raw value would reach the data plane.
			it.each([
				{ name: 'named by the caller', triggerName: hookedTrigger.name },
				{ name: 'the only trigger', triggerName: undefined },
			])('is refused when it is $name', async ({ triggerName }) => {
				const data = runData({
					workflowData: hookedWorkflow(),
					triggerToStartFrom: triggerName ? { name: triggerName } : undefined,
				});

				await expect(dispatcher.start(data)).rejects.toThrow(
					'Engine v2 cannot run the "Stripe Trigger" trigger yet, because it takes credentials from the request.',
				);
				expect(proxy.startExecution).not.toHaveBeenCalled();
			});

			it('is refused on the webhook path too', async () => {
				const data = webhookRunData(undefined, {
					workflowData: workflow({
						nodes: [{ ...WEBHOOK_TRIGGER, parameters: { authentication: 'n8nOAuth2' } }, SET_NODE],
						connections: {},
					}),
				});

				await expect(dispatcher.start(data)).rejects.toThrow(
					'because it takes credentials from the request',
				);
			});

			it('allows a trigger that configures no hooks', async () => {
				await expect(dispatcher.start(webhookRunData())).resolves.toMatch(UUID_V7_PATTERN);
			});
		});

		describe('rejections', () => {
			it('reports the module being off before a planner refusal', async () => {
				proxy.isAvailable.mockReturnValue(false);
				manualRunPlanner.applies.mockReturnValue(true);
				manualRunPlanner.plan.mockImplementation(() => {
					throw new NotImplementedError('planner refusal');
				});
				const data = runData({
					destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' as const },
				});

				await expect(dispatcher.start(data)).rejects.toThrow(
					'Engine v2 is not available. Enable the `engine-v2` module with N8N_ENABLED_MODULES.',
				);
				expect(manualRunPlanner.plan).not.toHaveBeenCalled();
			});

			it("ignores the editor's start nodes when the run has run data", async () => {
				const startNodes = [mock<StartNodeData>({ name: SET_NODE.name })];
				manualRunPlanner.applies.mockReturnValue(false);

				await dispatcher.start(runData({ startNodes, runData: {} }));

				expect(proxy.startExecution).toHaveBeenCalledTimes(1);
			});

			it.each([
				{
					name: 'a run that starts at a pinned node',
					data: {
						startNodes: [mock<StartNodeData>({ name: SET_NODE.name })],
						pinData: { [SET_NODE.name]: [{ json: { pinned: true } }] },
					},
					message:
						'Engine v2 cannot start a run at a pinned node yet. Run the workflow from the trigger instead.',
				},
				{
					name: 'an AI tool run',
					data: { agentRequest: { query: { [SET_NODE.name]: 'do it' }, tool: { name: 'tool' } } },
					message: 'Engine v2 cannot run a workflow as an AI tool yet.',
				},
			])('rejects $name', async ({ data, message }) => {
				const attempt = dispatcher.start(runData(data));

				await expect(attempt).rejects.toThrow(NotImplementedError);
				await expect(attempt).rejects.toThrow(message);
				expect(proxy.startExecution).not.toHaveBeenCalled();
			});

			it('rejects an AI tool run before the planner can hide the cause', async () => {
				manualRunPlanner.applies.mockReturnValue(true);
				manualRunPlanner.plan.mockImplementation(() => {
					throw new UserError("Connect a trigger and make sure it's enabled to run this node");
				});

				const attempt = dispatcher.start(
					runData({
						destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' },
						agentRequest: { query: { [SET_NODE.name]: 'do it' }, tool: { name: 'tool' } },
					}),
				);

				await expect(attempt).rejects.toThrow('Engine v2 cannot run a workflow as an AI tool yet.');
				expect(manualRunPlanner.plan).not.toHaveBeenCalled();
			});
		});

		describe('a planned manual run', () => {
			// Trigger -> Set, with Set already run: the planner roots at the trigger
			// and seeds Set.
			const plan: ManualRunPlan = {
				workflow: workflow(),
				triggerName: MANUAL_TRIGGER.name,
				triggerOutputs: [[{ json: { from: 'runData' } }]],
				seeded: [
					{ nodeId: SET_NODE.id, iteration: 0, outputs: [[{ json: { reused: true } }], []] },
				],
				runData: {},
			};

			beforeEach(() => {
				manualRunPlanner.applies.mockReturnValue(true);
				manualRunPlanner.plan.mockReturnValue(plan);
			});

			it('converts the planned workflow and sends its trigger payload and seeded steps', async () => {
				await dispatcher.start(
					runData({ destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' } }),
				);

				const request = proxy.startExecution.mock.calls[0][0];
				expect(request.graph.nodes.map(({ id }) => id)).toEqual([MANUAL_TRIGGER.id, SET_NODE.id]);
				expect(request.triggerOutputs).toEqual([[{ json: { from: 'runData' } }]]);
				// An empty slot collapses to a dead edge, as for any other step.
				expect(request.seededSteps).toEqual({
					[SET_NODE.id]: [[[{ json: { reused: true } }], null]],
				});
			});

			it('passes the pinned data of the workflow to the planner and sends the seeds it derives beside the planned ones', async () => {
				const pinData = { [SET_NODE.name]: [{ json: { pinned: true } }] } as IPinData;
				const data = runData({
					destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' },
					workflowData: workflow({ pinData }),
				});
				manualRunPlanner.seedPinnedNodesWithoutEdges.mockReturnValue([
					{ nodeId: 'tool-uuid', iteration: 0, outputs: [[{ json: { pinned: true } }]] },
				]);

				await dispatcher.start(data);

				const request = proxy.startExecution.mock.calls[0][0];
				expect(manualRunPlanner.seedPinnedNodesWithoutEdges).toHaveBeenCalledExactlyOnceWith(
					pinData,
					request.graph,
				);
				expect(request.seededSteps).toEqual({
					[SET_NODE.id]: [[[{ json: { reused: true } }], null]],
					'tool-uuid': [[[{ json: { pinned: true } }]]],
				});
			});

			it('sends every pass of a seeded node in iteration order', async () => {
				manualRunPlanner.plan.mockReturnValue({
					...plan,
					seeded: [
						{ nodeId: SET_NODE.id, iteration: 1, outputs: [[{ json: { pass: 1 } }]] },
						{ nodeId: SET_NODE.id, iteration: 0, outputs: [[{ json: { pass: 0 } }]] },
					],
				});

				await dispatcher.start(
					runData({ destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' } }),
				);

				expect(proxy.startExecution.mock.calls[0][0].seededSteps).toEqual({
					[SET_NODE.id]: [[[{ json: { pass: 0 } }]], [[{ json: { pass: 1 } }]]],
				});
			});

			it('keeps a seeded node whose id is an object property name', async () => {
				const ownKeyNode = { ...SET_NODE, id: 'constructor' };
				manualRunPlanner.plan.mockReturnValue({
					...plan,
					workflow: workflow({ nodes: [MANUAL_TRIGGER, ownKeyNode] }),
					seeded: [
						{ nodeId: ownKeyNode.id, iteration: 0, outputs: [[{ json: { reused: true } }]] },
					],
				});

				await dispatcher.start(
					runData({ destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' } }),
				);

				expect(proxy.startExecution.mock.calls[0][0].seededSteps).toEqual({
					constructor: [[[{ json: { reused: true } }]]],
				});
			});

			it('still reports the whole workflow beside the trimmed graph', async () => {
				manualRunPlanner.plan.mockReturnValue({
					...plan,
					workflow: workflow({ nodes: [MANUAL_TRIGGER], connections: {} }),
					seeded: [],
				});

				await dispatcher.start(
					runData({ destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' } }),
				);

				const request = proxy.startExecution.mock.calls[0][0];
				expect(request.graph.nodes).toHaveLength(1);
				expect(request.workflow.nodes).toHaveLength(2);
			});

			it('roots the graph at a non-trigger when the plan says so', async () => {
				manualRunPlanner.plan.mockReturnValue({
					...plan,
					workflow: workflow({ nodes: [SET_NODE], connections: {} }),
					triggerName: SET_NODE.name,
					seeded: [],
				});

				await dispatcher.start(
					runData({ destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' } }),
				);

				const request = proxy.startExecution.mock.calls[0][0];
				expect(request.graph.nodes).toEqual([
					expect.objectContaining({ id: SET_NODE.id, type: 'trigger' }),
				]);
			});

			it('sends no seeded steps for an unplanned run', async () => {
				manualRunPlanner.applies.mockReturnValue(false);

				await dispatcher.start(runData());

				expect(proxy.startExecution.mock.calls[0][0].seededSteps).toBeUndefined();
			});

			it('passes the pinned data of the workflow to the planner in an unplanned manual run and sends the seeds it derives', async () => {
				manualRunPlanner.applies.mockReturnValue(false);
				const pinData = { [SET_NODE.name]: [{ json: { pinned: true } }] } as IPinData;
				manualRunPlanner.seedPinnedNodesWithoutEdges.mockReturnValue([
					{ nodeId: 'tool-uuid', iteration: 0, outputs: [[{ json: { pinned: true } }]] },
				]);

				await dispatcher.start(runData({ workflowData: workflow({ pinData }) }));

				const request = proxy.startExecution.mock.calls[0][0];
				expect(manualRunPlanner.seedPinnedNodesWithoutEdges).toHaveBeenCalledExactlyOnceWith(
					pinData,
					request.graph,
				);
				expect(request.seededSteps).toEqual({ 'tool-uuid': [[[{ json: { pinned: true } }]]] });
			});

			it('sends no seeded steps for an unplanned manual run whose pinned nodes all have edges', async () => {
				manualRunPlanner.applies.mockReturnValue(false);
				const pinData = { [SET_NODE.name]: [{ json: { pinned: true } }] } as IPinData;

				await dispatcher.start(runData({ workflowData: workflow({ pinData }) }));

				expect(manualRunPlanner.seedPinnedNodesWithoutEdges).toHaveBeenCalledOnce();
				expect(proxy.startExecution.mock.calls[0][0].seededSteps).toBeUndefined();
			});

			it('does not ask the planner for seeds in an unplanned evaluation run with pinned data', async () => {
				manualRunPlanner.applies.mockReturnValue(false);
				const pinData = { [SET_NODE.name]: [{ json: { pinned: true } }] } as IPinData;
				manualRunPlanner.seedPinnedNodesWithoutEdges.mockReturnValue([
					{ nodeId: 'tool-uuid', iteration: 0, outputs: [[{ json: { pinned: true } }]] },
				]);

				await dispatcher.start(runData({ executionMode: 'evaluation', pinData }));

				expect(manualRunPlanner.seedPinnedNodesWithoutEdges).not.toHaveBeenCalled();
				expect(proxy.startExecution.mock.calls[0][0].seededSteps).toBeUndefined();
			});
		});

		describe('triggerOutputs', () => {
			const startedWith = () => proxy.startExecution.mock.calls[0][0].triggerOutputs;

			it('defaults to one slot with one empty item', async () => {
				await dispatcher.start(runData());

				expect(startedWith()).toEqual([[{ json: {} }]]);
			});

			it('passes the trigger payload through', async () => {
				const data = runData({
					triggerToStartFrom: {
						name: MANUAL_TRIGGER.name,
						data: taskData([[{ json: { from: 'trigger' } }]]),
					},
				});

				await dispatcher.start(data);

				expect(startedWith()).toEqual([[{ json: { from: 'trigger' } }]]);
			});

			it('uses pinned data on the start trigger', async () => {
				const data = runData({
					pinData: { [MANUAL_TRIGGER.name]: [{ json: { from: 'pin' } }] } as IPinData,
				});

				await dispatcher.start(data);

				expect(startedWith()).toEqual([[{ json: { from: 'pin' } }]]);
			});

			it('prefers the trigger payload over pinned data for the same trigger', async () => {
				const data = runData({
					triggerToStartFrom: {
						name: MANUAL_TRIGGER.name,
						data: taskData([[{ json: { from: 'trigger' } }]]),
					},
					pinData: { [MANUAL_TRIGGER.name]: [{ json: { from: 'pin' } }] } as IPinData,
				});

				await dispatcher.start(data);

				expect(startedWith()).toEqual([[{ json: { from: 'trigger' } }]]);
			});

			it('collapses an empty slot to a dead edge', async () => {
				const data = runData({
					triggerToStartFrom: {
						name: MANUAL_TRIGGER.name,
						data: taskData([[]]),
					},
				});

				await dispatcher.start(data);

				expect(startedWith()).toEqual([null]);
			});

			it('sends null rather than an empty array when there are no slots', async () => {
				const data = runData({
					triggerToStartFrom: {
						name: MANUAL_TRIGGER.name,
						data: taskData([]),
					},
				});

				await dispatcher.start(data);

				expect(startedWith()).toBeNull();
			});
		});

		describe('the push session', () => {
			it('records the run against the minted execution id', async () => {
				const executionId = await dispatcher.start(runData({ pushRef: 'push-1' }));

				expect(pushRegistry.register).toHaveBeenCalledExactlyOnceWith(executionId, {
					pushRef: 'push-1',
					workflowId: 'wf-1',
					trigger: { nodeName: MANUAL_TRIGGER.name, outputs: [[{ json: {} }]] },
					// A full run starts from no run data.
					start: { mode: 'manual', flattedRunData: stringify({}), workflowName: 'My workflow' },
				});
			});

			it('prepares executionStarted for a run the editor did not start over REST', async () => {
				await dispatcher.start(
					webhookRunData(undefined, { pushRef: 'push-1', source: 'instance_ai' }),
				);

				expect(pushRegistry.register.mock.calls[0][1].start).toEqual({
					mode: 'webhook',
					source: 'instance_ai',
					flattedRunData: stringify({}),
					workflowName: 'My workflow',
				});
			});

			describe('of a planned run', () => {
				const reused = { [SET_NODE.name]: [taskData([[{ json: { reused: true } }]])] };

				const planWith = (runData: IRunData): ManualRunPlan => ({
					workflow: workflow(),
					triggerName: MANUAL_TRIGGER.name,
					triggerOutputs: [[{ json: {} }]],
					seeded: [],
					runData,
				});

				beforeEach(() => {
					manualRunPlanner.applies.mockReturnValue(true);
				});

				it('prepares executionStarted with the run data the run starts from', async () => {
					manualRunPlanner.plan.mockReturnValue(planWith(reused));

					await dispatcher.start(runData({ pushRef: 'push-1' }));

					const { start, trigger } = pushRegistry.register.mock.calls[0][1];
					expect(start?.flattedRunData).toBe(stringify(reused));
					expect(trigger).toEqual({ nodeName: MANUAL_TRIGGER.name, outputs: [[{ json: {} }]] });
				});

				it('reports no run of a trigger the plan takes from the run data', async () => {
					// The editor shows the trigger's earlier run from the run data; a
					// second run would duplicate it. v1 reports none either.
					manualRunPlanner.plan.mockReturnValue(
						planWith({ ...reused, [MANUAL_TRIGGER.name]: [taskData([[{ json: {} }]])] }),
					);

					await dispatcher.start(runData({ pushRef: 'push-1' }));

					expect(pushRegistry.register.mock.calls[0][1].trigger).toBeUndefined();
				});

				it('reports the trigger run when a fresh payload came with the run data', async () => {
					// v1 runs the trigger from the payload, so it reports that run.
					manualRunPlanner.plan.mockReturnValue(
						planWith({ ...reused, [MANUAL_TRIGGER.name]: [taskData([[{ json: {} }]])] }),
					);
					const data = runData({
						pushRef: 'push-1',
						triggerToStartFrom: {
							name: MANUAL_TRIGGER.name,
							data: taskData([[{ json: { fresh: true } }]]),
						},
					});

					await dispatcher.start(data);

					expect(pushRegistry.register.mock.calls[0][1].trigger).toBeDefined();
				});
			});

			it('registers the push session with the user of the pushRef', async () => {
				await dispatcher.start(runData({ pushRef: 'push-1', userId: 'user-1' }));

				expect(pushRegistry.register.mock.calls[0][1].userId).toBe('user-1');
			});

			it('records the run before it dispatches, so no event can arrive first', async () => {
				let registeredBeforeDispatch = false;
				proxy.startExecution.mockImplementationOnce(async ({ executionId }) => {
					registeredBeforeDispatch = pushRegistry.register.mock.calls.some(
						([id]) => id === executionId,
					);
					return { executionId };
				});

				await dispatcher.start(runData({ pushRef: 'push-1' }));

				expect(registeredBeforeDispatch).toBe(true);
			});

			it('records the trigger payload the engine was given', async () => {
				const data = runData({
					pushRef: 'push-1',
					triggerToStartFrom: {
						name: MANUAL_TRIGGER.name,
						data: taskData([[{ json: { from: 'trigger' } }]]),
					},
				});

				await dispatcher.start(data);

				expect(pushRegistry.register.mock.calls[0][1].trigger).toEqual({
					nodeName: MANUAL_TRIGGER.name,
					outputs: [[{ json: { from: 'trigger' } }]],
				});
			});

			it('records nothing when nothing is watching the run', async () => {
				await dispatcher.start(runData());

				expect(pushRegistry.register).not.toHaveBeenCalled();
			});

			it('subscribes to the lifecycle events before it dispatches', async () => {
				const executionId = await dispatcher.start(runData({ pushRef: 'push-1' }));

				expect(lifecycleSubscriptions.subscribe).toHaveBeenCalledExactlyOnceWith(executionId);
				expect(lifecycleSubscriptions.subscribe.mock.invocationCallOrder[0]).toBeGreaterThan(
					pushRegistry.register.mock.invocationCallOrder[0],
				);
				expect(lifecycleSubscriptions.subscribe.mock.invocationCallOrder[0]).toBeLessThan(
					proxy.startExecution.mock.invocationCallOrder[0],
				);
			});

			it('does not subscribe when nothing is watching the run', async () => {
				await dispatcher.start(runData());

				expect(lifecycleSubscriptions.subscribe).not.toHaveBeenCalled();
			});

			it('does not start the run when the subscription fails', async () => {
				const failure = new Error('Redis is unavailable');
				lifecycleSubscriptions.subscribe.mockRejectedValueOnce(failure);
				const data = runData({
					pushRef: 'push-1',
					triggerToStartFrom: {
						name: MANUAL_TRIGGER.name,
						data: taskData([[{ json: { from: 'trigger' } }]]),
					},
				});

				await expect(dispatcher.start(data)).rejects.toBe(failure);

				const [executionId] = pushRegistry.register.mock.calls[0];
				expect(proxy.startExecution).not.toHaveBeenCalled();
				expect(pushRegistry.release).toHaveBeenCalledExactlyOnceWith(executionId);
				expect(payloadFiles.discard).toHaveBeenCalledExactlyOnceWith([
					[{ json: { from: 'trigger' } }],
				]);
			});

			it('releases the session when the data plane refused the run', async () => {
				proxy.startExecution.mockRejectedValueOnce(new Error('down'));

				await expect(dispatcher.start(runData({ pushRef: 'push-1' }))).rejects.toThrow('down');

				const [executionId] = pushRegistry.register.mock.calls[0];
				expect(pushRegistry.release).toHaveBeenCalledExactlyOnceWith(executionId);
			});
		});

		describe('the trigger files', () => {
			const outputs: INodeExecutionData[][] = [[{ json: { at: '2026-09-03T07:00:00.000Z' } }]];

			it('moves them under the execution before the data plane is called', async () => {
				const executionId = await dispatcher.start(triggerRunData(outputs));

				expect(payloadFiles.claimForExecution).toHaveBeenCalledExactlyOnceWith(
					outputs,
					executionId,
				);
				// The data plane reads the files under the execution path, so they must
				// be there when it starts.
				expect(payloadFiles.claimForExecution.mock.invocationCallOrder[0]).toBeLessThan(
					proxy.startExecution.mock.invocationCallOrder[0],
				);
				// The execution owns the files now.
				expect(payloadFiles.discard).not.toHaveBeenCalled();
			});

			it('deletes them when the data plane refused the run before saving it', async () => {
				const refusal = new EngineDidNotAdmitError('Engine did not admit the execution');
				proxy.startExecution.mockRejectedValueOnce(refusal);

				await expect(dispatcher.start(triggerRunData(outputs))).rejects.toBe(refusal);

				expect(payloadFiles.discard).toHaveBeenCalledExactlyOnceWith(outputs);
			});

			it('keeps them when the start fails in a way that can come after the save', async () => {
				// A server error or a lost response: the data plane can hold a run that
				// reads these files, and deleting that execution deletes them.
				proxy.startExecution.mockRejectedValueOnce(new Error('socket hang up'));

				await expect(dispatcher.start(triggerRunData(outputs))).rejects.toThrow('socket hang up');

				expect(payloadFiles.discard).not.toHaveBeenCalled();
			});

			it('deletes them when the run is refused before it is dispatched', async () => {
				proxy.isAvailable.mockReturnValue(false);

				await expect(dispatcher.start(triggerRunData(outputs))).rejects.toThrow(UserError);

				expect(payloadFiles.discard).toHaveBeenCalledExactlyOnceWith(outputs);
				expect(proxy.startExecution).not.toHaveBeenCalled();
			});

			it('deletes them when they cannot be moved, and does not dispatch', async () => {
				payloadFiles.claimForExecution.mockRejectedValueOnce(new Error('disk gone'));

				await expect(dispatcher.start(triggerRunData(outputs))).rejects.toThrow('disk gone');

				expect(payloadFiles.discard).toHaveBeenCalledExactlyOnceWith(outputs);
				expect(proxy.startExecution).not.toHaveBeenCalled();
			});

			it('deletes them when the planner refuses the run', async () => {
				manualRunPlanner.applies.mockReturnValue(true);
				manualRunPlanner.plan.mockImplementation(() => {
					throw new NotImplementedError('planner refusal');
				});

				await expect(
					dispatcher.start(triggerRunData(outputs, { executionMode: 'manual' })),
				).rejects.toThrow('planner refusal');

				expect(payloadFiles.discard).toHaveBeenCalledExactlyOnceWith(outputs);
			});

			it('leaves the reused files of a planned run alone when it is refused', async () => {
				// The plan roots the run at a node with run data from an earlier
				// execution, so its files are that execution's to keep.
				manualRunPlanner.applies.mockReturnValue(true);
				manualRunPlanner.plan.mockReturnValue({
					workflow: workflow(),
					triggerName: SET_NODE.name,
					triggerOutputs: [[{ json: { from: 'runData' } }]],
					seeded: [],
					runData: {},
				});
				payloadFiles.claimForExecution.mockRejectedValueOnce(new Error('disk gone'));
				const data = runData({
					destinationNode: { nodeName: SET_NODE.name, mode: 'inclusive' as const },
				});

				await expect(dispatcher.start(data)).rejects.toThrow('disk gone');

				// Only the run's own payload, which a manual run without a trigger
				// payload defaults to.
				expect(payloadFiles.discard).toHaveBeenCalledExactlyOnceWith([[{ json: {} }]]);
			});
		});
	});

	describe('resume', () => {
		const executionId = createExecutionIdV2();
		const engineResume = { stepId: 'step-1', token: 'token' };
		const existing: ResumableExecution = { executionId, expectedStatus: 'waiting', engineResume };

		/**
		 * What `prepareExecutionData` leaves on the stack after the node's `webhook()`
		 * ran. A plain object, not `mock()`: the items are compared by value.
		 */
		const resumeData = (main: Array<INodeExecutionData[] | null>) =>
			({
				workflowData: workflow(),
				userId: 'user-1',
				executionData: createRunExecutionData({
					executionData: {
						contextData: {},
						nodeExecutionStack: [
							{
								node: node('wait-id', 'Wait', 'n8n-nodes-base.wait'),
								data: { main },
								source: null,
							},
						],
						metadata: {},
						waitingExecution: {},
						waitingExecutionSource: null,
					},
				}),
			}) as unknown as IWorkflowExecutionDataProcess;

		beforeEach(() => {
			proxy.resolveStep.mockResolvedValue({ ok: true, value: { executionId, stepId: 'step-1' } });
		});

		it('ends the wait with the items the resume method produced, under the located step and token', async () => {
			await expect(
				dispatcher.resume(existing, resumeData([[{ json: { approved: true } }]])),
			).resolves.toBe(executionId);

			expect(proxy.resolveStep).toHaveBeenCalledWith('step-1', {
				token: 'token',
				outputs: [[{ json: { approved: true } }]],
			});
			expect(proxy.startExecution).not.toHaveBeenCalled();
		});

		it('checks the credential permissions before it reaches the data plane', async () => {
			credentialsPermissionChecker.check.mockRejectedValueOnce(new UserError('no access'));

			await expect(dispatcher.resume(existing, resumeData([[]]))).rejects.toThrow('no access');

			expect(proxy.resolveStep).not.toHaveBeenCalled();
		});

		it('answers a wait that is over with a conflict, as v1 does', async () => {
			proxy.resolveStep.mockResolvedValue({ ok: false, status: 409, error: 'not_waiting' });

			const resumed = dispatcher.resume(existing, resumeData([[]]));

			await expect(resumed).rejects.toThrow(ConflictError);
			await expect(resumed).rejects.toThrow(`The execution "${executionId}" is not waiting.`);
		});

		it('answers any other refusal of the data plane with a user error', async () => {
			proxy.resolveStep.mockResolvedValue({ ok: false, status: 501, error: 'unimplemented' });

			await expect(dispatcher.resume(existing, resumeData([[]]))).rejects.toThrow(UserError);
		});

		it('sends an empty slot of the resume payload as a dead edge', async () => {
			await dispatcher.resume(existing, resumeData([null, [{ json: {} }]]));

			expect(proxy.resolveStep).toHaveBeenCalledWith('step-1', {
				token: 'token',
				outputs: [null, [{ json: {} }]],
			});
		});

		it('fails when the stack carries no payload for the waiting node', async () => {
			const data = {
				workflowData: workflow(),
				userId: 'user-1',
			} as unknown as IWorkflowExecutionDataProcess;

			await expect(dispatcher.resume(existing, data)).rejects.toThrow('carries no payload');
		});

		describe('the files the resume method stored', () => {
			const main = [
				[
					{
						json: {},
						binary: { data: { data: '', mimeType: 'text/plain', id: 'filesystem-v2:file-1' } },
					},
				],
			];

			it('deletes them when the data plane refuses the resume', async () => {
				proxy.resolveStep.mockResolvedValue({ ok: false, status: 409, error: 'not_waiting' });

				await expect(dispatcher.resume(existing, resumeData(main))).rejects.toThrow(ConflictError);

				expect(payloadFiles.discard).toHaveBeenCalledExactlyOnceWith(main);
			});

			it('deletes them when the credential check refuses the resume', async () => {
				credentialsPermissionChecker.check.mockRejectedValueOnce(new UserError('no access'));

				await expect(dispatcher.resume(existing, resumeData(main))).rejects.toThrow('no access');

				expect(payloadFiles.discard).toHaveBeenCalledExactlyOnceWith(main);
			});

			it('keeps them when the data plane fails, since it may have accepted the step', async () => {
				proxy.resolveStep.mockRejectedValueOnce(new Error('engine down'));

				await expect(dispatcher.resume(existing, resumeData(main))).rejects.toThrow('engine down');

				expect(payloadFiles.discard).not.toHaveBeenCalled();
			});
		});

		it('answers a step that went away with its execution as a missing execution', async () => {
			proxy.resolveStep.mockResolvedValue({ ok: false, status: 401, error: 'invalid_token' });

			await expect(dispatcher.resume(existing, resumeData([[]]))).rejects.toThrow(NotFoundError);
		});

		it('refuses a resume that names no wait on the data plane', async () => {
			await expect(
				dispatcher.resume({ executionId, expectedStatus: 'waiting' }, resumeData([[]])),
			).rejects.toThrow('A v2 resume needs the step');

			expect(credentialsPermissionChecker.check).not.toHaveBeenCalled();
			expect(proxy.resolveStep).not.toHaveBeenCalled();
		});
	});
});
