/**
 * Live progress of an engine v2 manual run (CET-553).
 *
 * The data plane publishes lifecycle events on the execution channel. The
 * control plane subscribes for the runs that an editor watches and relays the
 * events as push messages. Control-plane code can also wait for the end of a
 * run through these events. This test uses the in-memory channel of in-process
 * mode and a fake data plane that publishes events when a run starts.
 */

import { createWorkflow, mockInstance, testDb } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { LifecycleEvent, StartExecutionRequest } from '@n8n/engine';
import type { INode, IWorkflowExecutionDataProcess } from 'n8n-workflow';
import { MANUAL_TRIGGER_NODE_TYPE, NodeConnectionTypes } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import { Logger } from '@n8n/backend-common';

import { EngineV2LifecycleSubscriptions } from '@/modules/engine-v2/lifecycle-events/engine-lifecycle-event-subscriptions';
import { createInMemoryExecutionChannel } from '@/modules/engine-v2/execution-channel/in-memory-execution-channel';
import { ExecutionChannelReceiver } from '@/modules/engine-v2/execution-channel/execution-channel-receiver';
import { createLifecycleEventCodec } from '@/modules/engine-v2/execution-channel/lifecycle-event-frame';
import { LifecycleEventChannelSender } from '@/modules/engine-v2/execution-channel/lifecycle-event-sender';
import { Push } from '@/push';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2RunAwaiter } from '@/modules/engine-v2/engine-v2-run-awaiter.service';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import { Telemetry } from '@/telemetry';
import { WorkflowRunner } from '@/workflow-runner';

import { createOwner } from './shared/db/users';
import { initNodeTypes, setupTestServer } from './shared/utils';

mockInstance(Telemetry);

setupTestServer({ endpointGroups: ['workflows'] });

const TRIGGER_NAME = 'When clicking Execute';
const SET_NAME = 'Edit Fields';
const at = '2026-10-29T10:00:00.000Z';

const startExecution = vi.fn();
let lifecycleEventSender: LifecycleEventChannelSender;
let owner: User;

const manualTrigger = (): INode => ({
	id: randomUUID(),
	name: TRIGGER_NAME,
	type: MANUAL_TRIGGER_NODE_TYPE,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

const setNode = (): INode => ({
	id: randomUUID(),
	name: SET_NAME,
	type: 'n8n-nodes-base.set',
	typeVersion: 3.4,
	position: [220, 0],
	parameters: { options: {} },
});

/** The events the data plane publishes for a run of the trigger and one Set node. */
const runEvents = (
	executionId: string,
	workflowId: string,
	setNodeId: string,
): LifecycleEvent[] => [
	{ type: 'execution:started', executionId, workflowId, at, mode: 'manual', hostMode: 'manual' },
	{
		type: 'step:started',
		executionId,
		stepId: 'step-1',
		nodeId: setNodeId,
		nodeName: SET_NAME,
		iteration: 0,
		at,
	},
	{
		type: 'step:completed',
		executionId,
		stepId: 'step-1',
		nodeId: setNodeId,
		nodeName: SET_NAME,
		iteration: 0,
		at,
		outputs: [[{ json: { done: true } }]],
	},
	{ type: 'execution:completed', executionId, workflowId, at },
];

const manualRunData = async (pushRef?: string) => {
	const workflow = await createWorkflow(
		{
			active: false,
			nodes: [manualTrigger(), setNode()],
			connections: {
				[TRIGGER_NAME]: { main: [[{ node: SET_NAME, type: NodeConnectionTypes.Main, index: 0 }]] },
			},
			settings: { engineType: 'v2' },
		},
		owner,
	);
	const data: IWorkflowExecutionDataProcess = {
		executionMode: 'manual',
		workflowData: workflow,
		userId: owner.id,
		pushRef,
		triggerToStartFrom: { name: TRIGGER_NAME },
	};

	return { workflow, data };
};

const manualRun = async (pushRef?: string) => {
	const { workflow, data } = await manualRunData(pushRef);

	return { workflow, executionId: await Container.get(WorkflowRunner).run(data) };
};

/** The test server replaces `Push` with a mock. */
const pushSend = () => vi.mocked(Container.get(Push).send);

const sentMessages = () =>
	pushSend().mock.calls.map(([message, pushRef]) => ({ message, pushRef }));

beforeAll(async () => {
	await initNodeTypes();

	// `EngineV2Module.init` wires both endpoints at boot. This test does not load
	// the module, so it wires the same in-memory channel by hand.
	const logger = Container.get(Logger);
	const { publisher, subscriber } = createInMemoryExecutionChannel();
	Container.get(EngineV2LifecycleSubscriptions).useReceiver(
		new ExecutionChannelReceiver(subscriber, createLifecycleEventCodec(logger), logger),
	);
	lifecycleEventSender = new LifecycleEventChannelSender(publisher, logger);

	Container.get(EngineDataPlaneProxyService).registerProvider({
		startExecution,
		getExecution: vi.fn(),
		getExecutionProgress: vi.fn(),
		searchExecutions: vi.fn(),
		findLatestExecution: vi.fn(),
		cancelExecution: vi.fn(),
		locateResume: vi.fn(),
		resolveStep: vi.fn(),
		readApprovalCallback: vi.fn(),
		replaceHostMetadata: vi.fn(),
		findHostMetadata: vi.fn().mockResolvedValue([]),
		deleteHostMetadataValue: vi.fn(),
		countHostMetadataValues: vi.fn().mockResolvedValue([]),
	});
});

beforeEach(async () => {
	await testDb.truncate(['ExecutionEntity', 'SharedWorkflow', 'WorkflowEntity']);
	vi.clearAllMocks();

	// The fake data plane runs the whole workflow while it accepts the start.
	startExecution.mockImplementation(async (request: StartExecutionRequest) => {
		const setNodeId = request.graph.nodes.find((n) => n.name === SET_NAME)!.id;
		await lifecycleEventSender.send(
			runEvents(request.executionId, request.workflowId, setNodeId),
			new AbortController().signal,
		);
		return { executionId: request.executionId };
	});

	owner = await createOwner();
});

describe('lifecycle events of engine v2 runs', () => {
	test('relays the progress of a watched manual run to its editor', async () => {
		const { workflow, executionId } = await manualRun('push-1');

		expect(sentMessages()).toEqual([
			{
				message: expect.objectContaining({
					type: 'executionStarted',
					data: expect.objectContaining({
						executionId,
						workflowId: workflow.id,
						mode: 'manual',
						workflowName: workflow.name,
						// A full run starts from no run data.
						flattedRunData: '[{}]',
					}),
				}),
				pushRef: 'push-1',
			},
			{
				message: expect.objectContaining({
					type: 'nodeExecuteBefore',
					data: expect.objectContaining({ executionId, nodeName: TRIGGER_NAME }),
				}),
				pushRef: 'push-1',
			},
			{
				message: expect.objectContaining({
					type: 'nodeExecuteAfter',
					data: expect.objectContaining({ executionId, nodeName: TRIGGER_NAME }),
				}),
				pushRef: 'push-1',
			},
			expect.objectContaining({
				message: expect.objectContaining({ type: 'nodeExecuteAfterData' }),
			}),
			{
				message: expect.objectContaining({
					type: 'nodeExecuteBefore',
					data: expect.objectContaining({ executionId, nodeName: SET_NAME }),
				}),
				pushRef: 'push-1',
			},
			{
				message: expect.objectContaining({
					type: 'nodeExecuteAfter',
					data: expect.objectContaining({ executionId, nodeName: SET_NAME }),
				}),
				pushRef: 'push-1',
			},
			expect.objectContaining({
				message: expect.objectContaining({ type: 'nodeExecuteAfterData' }),
			}),
			{
				message: {
					type: 'executionFinished',
					data: { executionId, workflowId: workflow.id, status: 'success' },
				},
				pushRef: 'push-1',
			},
		]);
		// The terminal event ends the session, and the subscription with it.
		expect(Container.get(EngineV2PushRegistry).get(executionId)).toBeUndefined();
	});

	test('shows a step that waits as waiting, and as running again once it resumes', async () => {
		let setNodeId = '';
		startExecution.mockImplementation(async (request: StartExecutionRequest) => {
			const nodeId = request.graph.nodes.find((n) => n.name === SET_NAME)!.id;
			setNodeId = nodeId;
			const [started, stepStarted] = runEvents(request.executionId, request.workflowId, nodeId);
			const stepWaiting: LifecycleEvent = {
				type: 'step:waiting',
				executionId: request.executionId,
				stepId: 'step-1',
				nodeId,
				nodeName: SET_NAME,
				iteration: 0,
				at,
			};
			await lifecycleEventSender.send(
				[started, stepStarted, stepWaiting],
				new AbortController().signal,
			);
			return { executionId: request.executionId };
		});

		const { workflow, executionId } = await manualRun('push-1');

		expect(sentMessages().at(-1)).toEqual({
			message: expect.objectContaining({
				type: 'nodeExecuteAfter',
				data: expect.objectContaining({
					executionId,
					nodeName: SET_NAME,
					data: expect.objectContaining({ executionStatus: 'waiting' }),
				}),
			}),
			pushRef: 'push-1',
		});
		// The run is not over, so the editor keeps its session.
		expect(Container.get(EngineV2PushRegistry).get(executionId)).toBeDefined();

		const [firstStart] = sentMessages()
			.map(({ message }) => message)
			.filter((m) => m.type === 'nodeExecuteBefore' && m.data.nodeName === SET_NAME);
		const [, stepStarted, stepCompleted] = runEvents(executionId, workflow.id, setNodeId);
		pushSend().mockClear();

		await lifecycleEventSender.send([stepStarted, stepCompleted], new AbortController().signal);

		expect(sentMessages()).toEqual([
			{
				message: {
					type: 'nodeExecuteBefore',
					data: { ...firstStart.data, sequenceNumber: expect.any(Number) },
				},
				pushRef: 'push-1',
			},
			{
				message: expect.objectContaining({
					type: 'nodeExecuteAfter',
					data: expect.objectContaining({
						nodeName: SET_NAME,
						data: expect.objectContaining({ executionStatus: 'success' }),
					}),
				}),
				pushRef: 'push-1',
			},
			expect.objectContaining({
				message: expect.objectContaining({ type: 'nodeExecuteAfterData' }),
			}),
		]);
	});

	test('stops relaying once the run has finished', async () => {
		const { workflow, executionId } = await manualRun('push-1');
		pushSend().mockClear();

		await lifecycleEventSender.send(
			[{ type: 'execution:completed', executionId, workflowId: workflow.id, at }],
			new AbortController().signal,
		);

		expect(pushSend()).not.toHaveBeenCalled();
	});

	test('sends nothing for a run that no editor watches', async () => {
		await manualRun();

		expect(pushSend()).not.toHaveBeenCalled();
	});
});

describe('waiting for the end of an engine v2 run', () => {
	const runAndWait = async (pushRef?: string) => {
		const { data } = await manualRunData(pushRef);
		return await Container.get(EngineV2RunAwaiter).runAndWait(data, { timeoutMs: 5_000 });
	};

	test.each([
		['completes', 'execution:completed', 'success'],
		['fails', 'execution:failed', 'error'],
	] as const)(
		'runs a run without an editor, and resolves when it %s',
		async (_name, endType, status) => {
			startExecution.mockImplementation(async (request: StartExecutionRequest) => {
				const { executionId, workflowId } = request;
				const [started] = runEvents(executionId, workflowId, 'set-id');
				await lifecycleEventSender.send(
					[started, { type: endType, executionId, workflowId, at }],
					new AbortController().signal,
				);
				return { executionId };
			});

			const { executionId, outcome } = await runAndWait();

			expect(outcome).toEqual({ kind: 'finished', status });
			expect(startExecution).toHaveBeenCalledWith(
				expect.objectContaining({ executionId, lifecycleEventSubscription: { kind: 'all' } }),
			);
			expect(pushSend()).not.toHaveBeenCalled();
			expect(Container.get(EngineV2LifecycleSubscriptions).hasListener(executionId)).toBe(false);
		},
	);

	test('runs a run that an editor watches, relays it, and resolves when it completes', async () => {
		const { outcome } = await runAndWait('push-1');

		expect(outcome).toEqual({ kind: 'finished', status: 'success' });
		expect(sentMessages()).toContainEqual({
			message: expect.objectContaining({ type: 'executionFinished' }),
			pushRef: 'push-1',
		});
	});

	test.each([
		['a request', { awaitsRequest: true }],
		[
			'a deadline after the timeout',
			{ awaitsRequest: false, lastDeadline: '2026-10-29T11:00:00.000Z' },
		],
	])('runs a run that waits for %s, and resolves as paused', async (_name, wait) => {
		startExecution.mockImplementation(async (request: StartExecutionRequest) => {
			const { executionId, workflowId } = request;
			const [started] = runEvents(executionId, workflowId, 'set-id');
			await lifecycleEventSender.send(
				[started, { type: 'execution:waiting', executionId, workflowId, at, ...wait }],
				new AbortController().signal,
			);
			return { executionId };
		});

		const { executionId, outcome } = await runAndWait();

		expect(outcome).toEqual({ kind: 'paused' });
		expect(Container.get(EngineV2LifecycleSubscriptions).hasListener(executionId)).toBe(false);
	});
});
