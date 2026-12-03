import { createTeamProject, createWorkflow, testDb } from '@n8n/backend-test-utils';
import { ExecutionsConfig, GlobalConfig } from '@n8n/config';
import type { WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import type {
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	IWorkflowExecuteAdditionalData,
	IWorkflowExecutionDataProcess,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createRunExecutionData, ManualExecutionCancelledError } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExecutionStopService } from '@/scaling/execution-stop.service';
import { ScalingService } from '@/scaling/scaling.service';
import { WorkflowRunner } from '@/workflow-runner';

import * as utils from '../shared/utils';
import { loadNodesFromDist } from '../shared/utils/node-types-data';

const TRIGGER = 'Trigger';
const HTTP = 'HTTP Request';

/** A real HTTP Request node. Without a mock, the run would call this host. */
const httpWorkflowFixture = () => ({
	nodes: [
		{
			parameters: {},
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			id: uuid(),
			name: TRIGGER,
		},
		{
			parameters: { url: 'https://real-service.invalid/charge', options: {} },
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 4.2,
			position: [200, 0] as [number, number],
			id: uuid(),
			name: HTTP,
		},
	],
	connections: { [TRIGGER]: { main: [[{ node: HTTP, type: 'main' as const, index: 0 }]] } },
	pinData: {},
});

describe('A run with in-process hooks in queue mode', () => {
	let workflow: WorkflowEntity;
	let workflowRunner: WorkflowRunner;
	let activeExecutions: ActiveExecutions;
	const queue = mock<ScalingService>();

	beforeAll(async () => {
		await testDb.init();
		await utils.initNodeTypes(
			loadNodesFromDist(['n8n-nodes-base.manualTrigger', 'n8n-nodes-base.httpRequest']),
		);
		await utils.initBinaryDataService();

		Container.get(GlobalConfig).executions.mode = 'queue';
		Container.get(ExecutionsConfig).mode = 'queue';
		// Queue mode selects the Redis cache. This test has no Redis.
		Container.get(GlobalConfig).cache.backend = 'memory';
		Container.get(InstanceSettings).markAsLeader();
		// The queue the runner would enqueue on. No test here expects a job.
		Container.set(ScalingService, queue);

		workflowRunner = Container.get(WorkflowRunner);
		activeExecutions = Container.get(ActiveExecutions);
	});

	beforeEach(async () => {
		vi.clearAllMocks();
		await testDb.truncate(['WorkflowEntity', 'ExecutionEntity', 'Project']);
		workflow = await createWorkflow(httpWorkflowFixture(), await createTeamProject('Test Project'));
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	/** The run data a workflow tool builds: the trigger is pinned and starts the run. */
	const runData = (
		executionMode: WorkflowExecuteMode,
		configureAdditionalData: IWorkflowExecutionDataProcess['configureAdditionalData'],
	): IWorkflowExecutionDataProcess => {
		const triggerNode = workflow.nodes.find((node) => node.name === TRIGGER) as INode;
		const pinData = { [TRIGGER]: [{ json: { orderId: 7 } }] };
		return {
			executionMode,
			workflowData: workflow,
			startNodes: [{ name: TRIGGER, sourceData: null }],
			pinData,
			configureAdditionalData,
			executionData: createRunExecutionData({
				startData: {},
				resultData: { pinData, runData: {} },
				executionData: {
					contextData: {},
					metadata: {},
					nodeExecutionStack: [
						{ node: triggerNode, data: { main: [pinData[TRIGGER]] }, source: null },
					],
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			}),
		};
	};

	const mockHttpNode =
		(output: INodeExecutionData[][], seen: string[] = []) =>
		(additionalData: IWorkflowExecuteAdditionalData) => {
			additionalData.evalNodeMockHandler = async (context: IExecuteFunctions) => {
				const name = context.getNode().name;
				seen.push(name);
				return name === HTTP ? output : undefined;
			};
		};

	it.each(['manual', 'integrated'] as const)(
		'runs a %s run on this main with its mocks and never enqueues it',
		async (mode) => {
			const seen: string[] = [];
			const executionId = await workflowRunner.run(
				runData(mode, mockHttpNode([[{ json: { mocked: true } }]], seen)),
			);
			const run = await activeExecutions.getPostExecutePromise(executionId);

			expect(queue.setupQueue).not.toHaveBeenCalled();
			expect(queue.addJob).not.toHaveBeenCalled();
			expect(seen).toContain(HTTP);
			expect(run?.status).toBe('success');
			expect(run?.data.resultData.runData[HTTP][0].data?.main[0]).toEqual([
				expect.objectContaining({ json: { mocked: true } }),
			]);

			const stored = await Container.get(ExecutionPersistence).findSingleExecution(executionId, {
				includeData: true,
				unflattenData: true,
			});
			expect(stored).toMatchObject({ status: 'success', mode });
			expect(stored?.data.resultData.runData[HTTP][0].error).toBeUndefined();
			expect(activeExecutions.has(executionId)).toBe(false);
		},
	);

	it('stops the run when a stop request arrives from another main', async () => {
		const reached = createDeferredPromise();
		const release = createDeferredPromise();
		const executionId = await workflowRunner.run(
			runData('manual', (additionalData) => {
				additionalData.evalNodeMockHandler = async (context: IExecuteFunctions) => {
					if (context.getNode().name !== HTTP) return undefined;
					reached.resolve();
					await release.promise;
					return [[{ json: { mocked: true } }]];
				};
			}),
		);
		const finished = activeExecutions.getPostExecutePromise(executionId);
		await reached.promise;

		// The `stop-execution` broadcast that another main sends after its own stop request.
		Container.get(ExecutionStopService).handleStopExecutionOnMain({ executionId });
		release.resolve();

		await expect(finished).rejects.toBeInstanceOf(ManualExecutionCancelledError);
		expect(queue.addJob).not.toHaveBeenCalled();

		// The run saves its outcome after the promise rejects.
		await vi.waitFor(async () => {
			const stored = await Container.get(ExecutionPersistence).findSingleExecution(executionId);
			expect(stored?.status).toBe('canceled');
		});
	});
});
