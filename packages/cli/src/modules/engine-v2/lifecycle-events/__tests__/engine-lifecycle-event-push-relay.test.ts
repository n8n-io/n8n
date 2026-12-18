import type { Logger } from '@n8n/backend-common';
import type {
	ExecutionSnapshot,
	LifecycleEvent,
	StepDetail,
	StepJournalEntryDetail,
} from '@n8n/engine';
import type { PushMessage } from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';

import type { Push } from '@/push';
import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import type { EngineV2PushSession } from '@/services/engine-v2-push-session';

import { EngineLifecycleEventPushRelay } from '../engine-lifecycle-event-push-relay';

const EXECUTION_ID = 'exec-1';
const PUSH_REF = 'push-1';
const USER_ID = 'user-1';
const WORKFLOW_ID = 'wf-1';
const TRIGGER_NAME = 'When clicking Execute';

const stepFields = {
	executionId: EXECUTION_ID,
	stepId: 'step-1',
	nodeId: 'node-a',
	nodeName: 'Edit Fields',
	iteration: 0,
};

const executionStarted: LifecycleEvent = {
	type: 'execution:started',
	executionId: EXECUTION_ID,
	workflowId: WORKFLOW_ID,
	mode: 'manual',
	hostMode: 'manual',
	at: '2026-08-25T10:00:00.000Z',
};

const stepStarted: LifecycleEvent = {
	...stepFields,
	type: 'step:started',
	at: '2026-08-25T10:00:01.000Z',
};

const stepCompleted: LifecycleEvent = {
	...stepFields,
	type: 'step:completed',
	outputs: [[{ json: { greeting: 'hi' } }]],
	at: '2026-08-25T10:00:01.500Z',
};

const stepFailed: LifecycleEvent = {
	...stepFields,
	type: 'step:failed',
	at: '2026-08-25T10:00:01.500Z',
	error: {
		name: 'NodeOperationError',
		message: 'Node execution failed',
		details: { description: 'Check the credentials', context: { itemIndex: 2 } },
	},
};

const stepWaiting: LifecycleEvent = {
	...stepFields,
	type: 'step:waiting',
	at: '2026-08-25T10:00:01.200Z',
};

const stepResumed: LifecycleEvent = {
	...stepFields,
	type: 'step:started',
	at: '2026-08-25T10:00:01.300Z',
};

describe('EngineLifecycleEventPushRelay', () => {
	let push: Push;
	let dataPlane: EngineDataPlaneProxyService;
	let logger: Logger;
	let registry: EngineV2PushRegistry;
	let relay: EngineLifecycleEventPushRelay;

	/** Sent push messages, in order. */
	const sent = () => vi.mocked(push.send).mock.calls.map(([message]) => message);

	const sentOfType = <T extends PushMessage['type']>(type: T) =>
		sent().filter((message): message is Extract<PushMessage, { type: T }> => message.type === type);

	const register = (overrides: Partial<Pick<EngineV2PushSession, 'trigger' | 'start'>> = {}) =>
		registry.register(EXECUTION_ID, {
			pushRef: PUSH_REF,
			userId: USER_ID,
			workflowId: WORKFLOW_ID,
			...overrides,
		});

	beforeEach(() => {
		push = mock<Push>();
		dataPlane = mock<EngineDataPlaneProxyService>();
		logger = mock<Logger>();
		registry = new EngineV2PushRegistry();
		relay = new EngineLifecycleEventPushRelay(
			registry,
			push,
			dataPlane,
			mock<Logger>({ scoped: vi.fn().mockReturnValue(logger) }),
		);
	});

	it('sends nothing for an execution it has no session for', async () => {
		await relay.relay([executionStarted, stepStarted, stepCompleted]);

		expect(push.send).not.toHaveBeenCalled();
	});

	it('routes every message to the session that started the run', async () => {
		register();

		await relay.relay([stepStarted, stepCompleted]);

		for (const [, pushRef, userId] of vi.mocked(push.send).mock.calls) {
			expect([pushRef, userId]).toEqual([PUSH_REF, USER_ID]);
		}
	});

	describe('execution:started', () => {
		const start = {
			mode: 'webhook' as const,
			source: 'instance_ai' as const,
			workflowName: 'My workflow',
			flattedRunData: '[{"Edit Fields":"1"},[]]',
		};

		it('sends executionStarted from what the dispatcher prepared', async () => {
			register({ start });

			await relay.relay([executionStarted]);

			expect(sent()).toEqual([
				{
					type: 'executionStarted',
					data: {
						executionId: EXECUTION_ID,
						workflowId: WORKFLOW_ID,
						mode: 'webhook',
						source: 'instance_ai',
						workflowName: 'My workflow',
						startedAt: new Date(executionStarted.at),
						flattedRunData: start.flattedRunData,
					},
				},
			]);
		});

		it('sends it once, however often the event is redelivered', async () => {
			register({ start });

			await relay.relay([executionStarted, executionStarted]);

			expect(sentOfType('executionStarted')).toHaveLength(1);
		});
	});

	it('sends nothing for an execution that starts to wait, and keeps its session', async () => {
		register();

		await relay.relay([
			{
				type: 'execution:waiting',
				executionId: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				at: '2026-08-25T10:00:02.000Z',
				awaitsRequest: true,
			},
		]);

		expect(push.send).not.toHaveBeenCalled();
		expect(registry.get(EXECUTION_ID)).toBeDefined();
	});

	describe('the trigger', () => {
		const triggerOutputs = [[{ json: { first: true } }]];

		const registerWithTrigger = () =>
			registry.register(EXECUTION_ID, {
				pushRef: PUSH_REF,
				workflowId: WORKFLOW_ID,
				trigger: { nodeName: TRIGGER_NAME, outputs: triggerOutputs },
				start: { mode: 'manual', flattedRunData: '[{}]' },
			});

		it('reports its run after the run is announced, because the engine never announces it', async () => {
			registerWithTrigger();

			await relay.relay([executionStarted]);

			expect(sent().map((message) => message.type)).toEqual([
				'executionStarted',
				'nodeExecuteBefore',
				'nodeExecuteAfter',
				'nodeExecuteAfterData',
			]);
			const [before] = sentOfType('nodeExecuteBefore');
			expect(before.data.nodeName).toBe(TRIGGER_NAME);
			expect(before.data.data.executionIndex).toBe(0);
			expect(sentOfType('nodeExecuteAfterData')[0].data.data.data).toEqual({
				main: triggerOutputs,
			});
		});

		it('reports it only once, however often the update is redelivered', async () => {
			registerWithTrigger();

			await relay.relay([executionStarted, executionStarted]);

			expect(sentOfType('nodeExecuteBefore')).toHaveLength(1);
		});

		it('reports nothing when the run named no trigger', async () => {
			register();

			await relay.relay([executionStarted]);

			expect(push.send).not.toHaveBeenCalled();
		});
	});

	describe('step:started', () => {
		it('sends nodeExecuteBefore with the step start time', async () => {
			register();

			await relay.relay([stepStarted]);

			const [before] = sentOfType('nodeExecuteBefore');
			expect(before.data).toEqual({
				executionId: EXECUTION_ID,
				nodeName: 'Edit Fields',
				sequenceNumber: 0,
				data: {
					startTime: Date.parse(stepStarted.at),
					executionIndex: 0,
					source: [],
				},
			});
		});

		it('ignores a redelivered start', async () => {
			register();

			await relay.relay([stepStarted, stepStarted]);

			expect(sentOfType('nodeExecuteBefore')).toHaveLength(1);
		});
	});

	describe('step:completed', () => {
		it('sends nodeExecuteAfter without the data, then nodeExecuteAfterData with it', async () => {
			register();

			await relay.relay([stepStarted, stepCompleted]);

			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.data).not.toHaveProperty('data');
			expect(after.data.data.executionStatus).toBe('success');
			expect(after.data.itemCountByConnectionType).toEqual({ main: [1] });

			const [afterData] = sentOfType('nodeExecuteAfterData');
			expect(afterData.data.data.data).toEqual({ main: [[{ json: { greeting: 'hi' } }]] });
		});

		it('sends the output data as a binary frame', async () => {
			register();

			await relay.relay([stepStarted, stepCompleted]);

			const call = vi
				.mocked(push.send)
				.mock.calls.find(([message]) => message.type === 'nodeExecuteAfterData');
			expect(call?.[3]).toBe(true);
		});

		it('reuses the executionIndex allocated at the start, so the two messages pair up', async () => {
			register();

			await relay.relay([stepStarted, stepCompleted]);

			const [before] = sentOfType('nodeExecuteBefore');
			const [after] = sentOfType('nodeExecuteAfter');
			const [afterData] = sentOfType('nodeExecuteAfterData');
			expect(after.data.data.executionIndex).toBe(before.data.data.executionIndex);
			expect(afterData.data.data.executionIndex).toBe(before.data.data.executionIndex);
		});

		it('reports the time between the two updates', async () => {
			register();

			await relay.relay([stepStarted, stepCompleted]);

			expect(sentOfType('nodeExecuteAfter')[0].data.data.executionTime).toBe(500);
		});

		it('turns a slot the step did not fire into an empty branch', async () => {
			register();

			await relay.relay([stepStarted, { ...stepCompleted, outputs: [[{ json: { a: 1 } }], null] }]);

			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.itemCountByConnectionType).toEqual({ main: [1, 0] });
			expect(sentOfType('nodeExecuteAfterData')[0].data.data.data).toEqual({
				main: [[{ json: { a: 1 } }], []],
			});
		});

		it('reports success without data when the engine withheld the outputs', async () => {
			register();

			await relay.relay([
				stepStarted,
				{ ...stepFields, type: 'step:completed', at: '2026-08-25T10:00:01.500Z' },
			]);

			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.data.executionStatus).toBe('success');
			expect(after.data.data).not.toHaveProperty('error');
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
		});

		it('still reports the outcome when the start was lost', async () => {
			register();

			await relay.relay([stepCompleted]);

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(1);
		});

		it('ignores a redelivered completion', async () => {
			register();

			await relay.relay([stepStarted, stepCompleted, stepCompleted]);

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
		});

		it('reports the outcome on redelivery when the first send failed', async () => {
			register();
			vi.mocked(push.send).mockImplementationOnce(() => {
				throw new Error('socket gone');
			});

			await relay.relay([stepCompleted, stepCompleted]);

			// The failed attempt sent nothing, so only the redelivery reported the run.
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(1);
			// The retry reuses the run, so the editor replaces it instead of appending.
			const indexes = sentOfType('nodeExecuteAfter').map((m) => m.data.data.executionIndex);
			expect(indexes).toEqual([0, 0]);
		});

		it('gives each step its own executionIndex and a rising sequenceNumber', async () => {
			register();
			const second = { ...stepFields, stepId: 'step-2', nodeName: 'Edit Fields 2' };

			await relay.relay([
				stepStarted,
				stepCompleted,
				{ ...second, type: 'step:started', at: '2026-08-25T10:00:02.000Z' },
				{ ...second, type: 'step:completed', outputs: [[]], at: '2026-08-25T10:00:03.000Z' },
			]);

			expect(sentOfType('nodeExecuteBefore').map((m) => m.data.data.executionIndex)).toEqual([
				0, 1,
			]);
			expect(
				[
					...sentOfType('nodeExecuteBefore').map((m) => m.data.sequenceNumber),
					...sentOfType('nodeExecuteAfter').map((m) => m.data.sequenceNumber),
				].sort(),
			).toEqual([0, 1, 2, 3]);
		});
	});

	describe('step:failed', () => {
		it('marks the node failed and sends no data message', async () => {
			register();

			await relay.relay([stepStarted, stepFailed]);

			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.data.executionStatus).toBe('error');
			// The editor keys failure display on `error`, not the status.
			expect(after.data.data.error).toBeDefined();
			expect(after.data.itemCountByConnectionType).toEqual({});
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
		});

		it('sends the recorded error with its details, in a shape that survives the wire', async () => {
			// A plain `Error` would serialize to `{}`.
			register();

			await relay.relay([stepStarted, stepFailed]);

			const { error } = sentOfType('nodeExecuteAfter')[0].data.data;
			expect(error?.toJSON?.()).toMatchObject({
				name: 'NodeOperationError',
				message: 'Node execution failed',
				description: 'Check the credentials',
				context: { itemIndex: 2 },
			});
		});
	});

	describe('step:waiting', () => {
		it('marks the node waiting with the start executionIndex and sends no data message', async () => {
			register();

			await relay.relay([stepStarted, stepWaiting]);

			const [before] = sentOfType('nodeExecuteBefore');
			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.data.executionStatus).toBe('waiting');
			expect(after.data.data.executionIndex).toBe(before.data.data.executionIndex);
			expect(after.data.data.error).toBeUndefined();
			expect(after.data.itemCountByConnectionType).toEqual({});
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
		});

		it('still reports the outcome after the step resumes', async () => {
			register();

			await relay.relay([stepStarted, stepWaiting, stepResumed, stepCompleted]);

			const statuses = sentOfType('nodeExecuteAfter').map((m) => m.data.data.executionStatus);
			expect(statuses).toEqual(['waiting', 'success']);
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(1);
		});

		it('shows the node running again when the step resumes, with the first start', async () => {
			register();

			await relay.relay([stepStarted, stepWaiting, stepResumed]);

			const [first, resumed] = sentOfType('nodeExecuteBefore');
			expect(resumed.data.data).toEqual(first.data.data);
			expect(resumed.data.sequenceNumber).toBeGreaterThan(first.data.sequenceNumber);
		});

		it('shows the resumed run on redelivery when the first send failed', async () => {
			register();
			await relay.relay([stepStarted, stepWaiting]);
			vi.mocked(push.send).mockImplementationOnce(() => {
				throw new Error('socket gone');
			});

			await relay.relay([stepResumed, stepResumed]);

			// The first start, the failed attempt and the redelivery.
			expect(sentOfType('nodeExecuteBefore')).toHaveLength(3);
		});

		it('shows a second wait after the step resumes', async () => {
			register();

			await relay.relay([stepStarted, stepWaiting, stepResumed, stepWaiting]);

			const statuses = sentOfType('nodeExecuteAfter').map((m) => m.data.data.executionStatus);
			expect(statuses).toEqual(['waiting', 'waiting']);
		});

		it('ignores a redelivered wait, since the editor appends every waiting run', async () => {
			register();

			await relay.relay([stepStarted, stepWaiting, stepWaiting]);

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
		});

		it('still reports the wait when the start was lost', async () => {
			register();

			await relay.relay([stepWaiting]);

			expect(sentOfType('nodeExecuteAfter')[0].data.data.executionStatus).toBe('waiting');
		});
	});

	describe('the end of an execution', () => {
		it.each([
			['execution:completed', 'success'],
			['execution:failed', 'error'],
			['execution:cancelled', 'canceled'],
		] as const)('maps %s to executionFinished %s', async (type, status) => {
			register();

			await relay.relay([
				{
					type,
					executionId: EXECUTION_ID,
					workflowId: WORKFLOW_ID,
					at: '2026-08-25T10:00:04.000Z',
				},
			]);

			expect(sentOfType('executionFinished')[0].data).toEqual({
				executionId: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				status,
			});
		});

		it('releases the session, so later updates are ignored', async () => {
			register();

			await relay.relay([
				{
					type: 'execution:completed',
					executionId: EXECUTION_ID,
					workflowId: WORKFLOW_ID,
					at: '2026-08-25T10:00:04.000Z',
				},
				stepStarted,
			]);

			expect(registry.get(EXECUTION_ID)).toBeUndefined();
			expect(sentOfType('nodeExecuteBefore')).toHaveLength(0);
		});
	});

	it('keeps two concurrent runs apart', async () => {
		register();
		registry.register('exec-2', { pushRef: 'push-2', workflowId: 'wf-2' });

		await relay.relay([
			stepStarted,
			{ ...stepStarted, executionId: 'exec-2', stepId: 'other-step' },
		]);

		const refs = vi.mocked(push.send).mock.calls.map(([, pushRef]) => pushRef);
		expect(refs).toEqual([PUSH_REF, 'push-2']);
	});

	it('logs a failing update and relays the rest of the batch', async () => {
		register();
		vi.mocked(push.send).mockImplementationOnce(() => {
			throw new Error('socket gone');
		});

		await relay.relay([stepStarted, stepCompleted]);

		expect(logger.error).toHaveBeenCalledTimes(1);
		expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
	});
	describe('agent runs', () => {
		const at = (ms: number) => new Date(Date.parse('2026-08-25T10:00:00.000Z') + ms).toISOString();

		const step = (
			overrides: Partial<StepDetail> & Pick<StepDetail, 'id' | 'nodeId'>,
		): StepDetail => ({
			iteration: 0,
			kind: 'graph',
			declaringStepId: null,
			round: null,
			position: null,
			actionContext: null,
			status: 'completed',
			outputs: null,
			outputSources: null,
			error: null,
			createdAt: at(0),
			updatedAt: at(0),
			...overrides,
		});

		const agentStep = (status: StepDetail['status']) =>
			step({ id: 'agent', nodeId: 'a', status, createdAt: at(10), updatedAt: at(900) });

		/** One tool call of round 0, at its position. */
		const toolStep = (position: number, status: StepDetail['status']) =>
			step({
				id: `tool-${position}`,
				nodeId: 'calc',
				kind: 'spawned',
				declaringStepId: 'agent',
				round: 0,
				position,
				actionContext: {
					actionType: 'ExecutionNodeAction',
					id: `call-${position}`,
					nodeName: 'Calculator',
					type: 'ai_tool',
					input: { expression: `${position} + 1` },
					metadata: { itemIndex: 0 },
				},
				status,
				outputs: status === 'completed' ? [[{ json: { response: String(position + 1) } }]] : null,
				createdAt: at(100 + position),
				updatedAt: at(150 + position),
			});

		const modelCall = (
			id: string,
			round: number,
			startMs: number,
			stepId = 'agent',
		): StepJournalEntryDetail => ({
			id,
			stepId,
			attempt: 1,
			round,
			payload: {
				type: 'sub-node-run',
				node: 'Model',
				parentNode: 'AI Agent',
				connectionType: 'ai_languageModel',
				startTime: Date.parse(at(startMs)),
				executionTime: 40,
				status: 'success',
				output: [[{ json: { response: { generations: [] } } }]],
			},
			createdAt: at(startMs + 40),
		});

		const snapshot = (steps: StepDetail[], journal: StepJournalEntryDetail[]) =>
			({
				id: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				status: 'running',
				mode: 'manual',
				hostMode: 'manual',
				graph: {
					nodes: [
						{ id: 't', name: TRIGGER_NAME, type: 'trigger' },
						{ id: 'a', name: 'AI Agent', type: 'v1-node' },
						{ id: 'calc', name: 'Calculator', type: 'v1-node' },
					],
					edges: [{ from: 't', to: 'a', outputIndex: 0, inputIndex: 0 }],
					seeded: [],
				},
				parent: null,
				errorSource: null,
				createdAt: at(0),
				updatedAt: at(0),
				finishedAt: null,
				steps,
				journal,
			}) as unknown as ExecutionSnapshot;

		/** An event of the agent step. Each run wrote its model call to the journal. */
		const agentEvent = (
			type: 'step:started' | 'step:round-recorded' | 'step:completed',
			ms: number,
		): LifecycleEvent => {
			const fields = {
				executionId: EXECUTION_ID,
				stepId: 'agent',
				nodeId: 'a',
				nodeName: 'AI Agent',
				iteration: 0,
				at: at(ms),
			};
			if (type === 'step:started') return { type, ...fields };
			if (type === 'step:round-recorded') return { type, ...fields, round: 0, journaled: true };
			return { type, ...fields, outputs: [[{ json: { output: '3' } }]], journaled: true };
		};

		const toolEvent = (
			type: 'step:started' | 'step:completed',
			position: number,
		): LifecycleEvent => ({
			...(type === 'step:completed' ? { outputs: [[{ json: { response: '1' } }]] } : {}),
			type,
			executionId: EXECUTION_ID,
			stepId: `tool-${position}`,
			nodeId: 'calc',
			nodeName: 'Calculator',
			iteration: 0,
			at: at(200),
			spawnedBy: { stepId: 'agent', round: 0 },
		});

		/** Each message as its type and node, to check the order. */
		const timeline = () =>
			sent().map((message) =>
				'nodeName' in message.data ? `${message.type} ${message.data.nodeName}` : message.type,
			);

		it('reports a round with two tool calls under the agent, with the model calls and the tool input', async () => {
			register();
			const firstCall = modelCall('j1', 0, 30);
			const lastCall = modelCall('j2', 1, 300);
			vi.mocked(dataPlane.getExecution)
				// The spawned steps of the round do not exist yet when the round is recorded.
				.mockResolvedValueOnce(snapshot([agentStep('waiting')], [firstCall]))
				.mockResolvedValueOnce(
					snapshot(
						[agentStep('waiting'), toolStep(0, 'running'), toolStep(1, 'queued')],
						[firstCall],
					),
				)
				.mockResolvedValueOnce(
					snapshot(
						[agentStep('waiting'), toolStep(0, 'running'), toolStep(1, 'running')],
						[firstCall],
					),
				)
				.mockResolvedValueOnce(
					snapshot(
						[agentStep('waiting'), toolStep(0, 'completed'), toolStep(1, 'running')],
						[firstCall],
					),
				)
				.mockResolvedValueOnce(
					snapshot(
						[agentStep('waiting'), toolStep(0, 'completed'), toolStep(1, 'completed')],
						[firstCall],
					),
				)
				.mockResolvedValueOnce(
					snapshot(
						[agentStep('completed'), toolStep(0, 'completed'), toolStep(1, 'completed')],
						[firstCall, lastCall],
					),
				);

			await relay.relay([
				agentEvent('step:started', 10),
				agentEvent('step:round-recorded', 100),
				toolEvent('step:started', 0),
				toolEvent('step:started', 1),
				toolEvent('step:completed', 0),
				toolEvent('step:completed', 1),
				agentEvent('step:completed', 900),
			]);

			// The recorded round shows the model call, and keeps the agent running.
			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
				'nodeExecuteBefore Calculator',
				'nodeExecuteBefore Calculator',
				'nodeExecuteAfter Calculator',
				'nodeExecuteAfterData Calculator',
				'nodeExecuteAfter Calculator',
				'nodeExecuteAfterData Calculator',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
				'nodeExecuteAfter AI Agent',
				'nodeExecuteAfterData AI Agent',
			]);

			const toolStarts = sentOfType('nodeExecuteBefore').filter(
				(message) => message.data.nodeName === 'Calculator',
			);
			expect(toolStarts.map((message) => message.data.data.source)).toEqual([
				[{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 0 }],
				[{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 0 }],
			]);

			const toolData = sentOfType('nodeExecuteAfterData').filter(
				(message) => message.data.nodeName === 'Calculator',
			);
			expect(toolData.map((message) => message.data.data)).toEqual([
				expect.objectContaining({
					executionStatus: 'success',
					executionIndex: toolStarts[0].data.data.executionIndex,
					inputOverride: { ai_tool: [[{ json: { expression: '0 + 1' } }]] },
					data: { ai_tool: [[{ json: { response: '1' } }]] },
				}),
				expect.objectContaining({
					executionIndex: toolStarts[1].data.data.executionIndex,
					inputOverride: { ai_tool: [[{ json: { expression: '1 + 1' } }]] },
					data: { ai_tool: [[{ json: { response: '2' } }]] },
				}),
			]);

			const modelData = sentOfType('nodeExecuteAfterData').filter(
				(message) => message.data.nodeName === 'Model',
			);
			expect(modelData.map((message) => message.data.data)).toEqual([
				expect.objectContaining({
					source: [{ previousNode: 'AI Agent', previousNodeRun: 0 }],
					data: { ai_languageModel: [[{ json: { response: { generations: [] } } }]] },
				}),
				expect.objectContaining({ source: [{ previousNode: 'AI Agent', previousNodeRun: 0 }] }),
			]);

			const indexes = sentOfType('nodeExecuteBefore').map(
				(message) => message.data.data.executionIndex,
			);
			expect(new Set(indexes).size).toBe(indexes.length);
		});

		it('reads nothing for a graph step that wrote nothing to the journal', async () => {
			register();

			await relay.relay([agentEvent('step:started', 10), stepStarted, stepCompleted]);

			expect(dataPlane.getExecution).not.toHaveBeenCalled();
		});

		it('shows the model calls of an agent that fails before it declares actions', async () => {
			register();
			vi.mocked(dataPlane.getExecution).mockResolvedValue(
				snapshot([agentStep('failed')], [modelCall('j1', 0, 30)]),
			);

			await relay.relay([
				agentEvent('step:started', 10),
				{ ...stepFailed, stepId: 'agent', nodeId: 'a', nodeName: 'AI Agent', at: at(900) },
			]);

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
				'nodeExecuteAfter AI Agent',
			]);
		});

		it('reports a tool outcome with its input when the first read misses the tool', async () => {
			register();
			vi.mocked(dataPlane.getExecution)
				.mockResolvedValueOnce(snapshot([agentStep('waiting'), toolStep(0, 'running')], []))
				// The agent is queued again, so the read does not report its tools.
				.mockResolvedValueOnce(snapshot([agentStep('queued'), toolStep(0, 'completed')], []))
				.mockResolvedValueOnce(snapshot([agentStep('completed'), toolStep(0, 'completed')], []));

			await relay.relay([
				agentEvent('step:started', 10),
				toolEvent('step:started', 0),
				toolEvent('step:completed', 0),
			]);
			expect(timeline()).toEqual(['nodeExecuteBefore AI Agent', 'nodeExecuteBefore Calculator']);

			await relay.relay([agentEvent('step:completed', 900)]);

			const [toolData] = sentOfType('nodeExecuteAfterData').filter(
				(message) => message.data.nodeName === 'Calculator',
			);
			expect(toolData.data.data).toEqual(
				expect.objectContaining({
					inputOverride: { ai_tool: [[{ json: { expression: '0 + 1' } }]] },
					source: [{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 0 }],
				}),
			);
			expect(sentOfType('nodeExecuteAfter').map((message) => message.data.nodeName)).toEqual([
				'Calculator',
				'AI Agent',
			]);
		});

		it('reports a held tool outcome as is before the execution ends', async () => {
			register();
			vi.mocked(dataPlane.getExecution).mockResolvedValue(
				snapshot([agentStep('queued'), toolStep(0, 'completed')], []),
			);

			await relay.relay([
				agentEvent('step:started', 10),
				toolEvent('step:started', 0),
				toolEvent('step:completed', 0),
				{
					type: 'execution:cancelled',
					executionId: EXECUTION_ID,
					workflowId: WORKFLOW_ID,
					at: at(950),
				},
			]);

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteBefore Calculator',
				'nodeExecuteAfter Calculator',
				'nodeExecuteAfterData Calculator',
				'executionFinished',
			]);
		});

		it('sends nothing for events queued behind a read after the execution ends', async () => {
			register();
			vi.mocked(dataPlane.getExecution).mockResolvedValue(snapshot([agentStep('completed')], []));
			const completed: LifecycleEvent = {
				type: 'execution:completed',
				executionId: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				at: at(950),
			};

			await relay.relay([
				agentEvent('step:started', 10),
				agentEvent('step:completed', 900),
				completed,
				completed,
				stepStarted,
			]);

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteAfter AI Agent',
				'nodeExecuteAfterData AI Agent',
				'executionFinished',
			]);
		});

		it('does not report the calls of a step that did not start in the editor yet', async () => {
			register();
			const otherAgent = step({
				id: 'agent-b',
				nodeId: 'a',
				status: 'running',
				createdAt: at(800),
			});
			vi.mocked(dataPlane.getExecution).mockResolvedValue(
				snapshot([agentStep('completed'), otherAgent], [modelCall('j9', 0, 850, 'agent-b')]),
			);

			await relay.relay([agentEvent('step:started', 10), agentEvent('step:completed', 900)]);

			expect(timeline()).not.toContain('nodeExecuteBefore Model');
		});

		it('does not report the calls of a round that the step did not record yet', async () => {
			register();
			// The agent ran round 1 and wrote its call, but a later attempt can replace it.
			vi.mocked(dataPlane.getExecution).mockResolvedValue(
				snapshot(
					[agentStep('running'), toolStep(0, 'running')],
					[modelCall('j1', 0, 30), modelCall('j2', 1, 300)],
				),
			);

			await relay.relay([
				agentEvent('step:started', 10),
				agentEvent('step:round-recorded', 100),
				toolEvent('step:started', 0),
			]);

			expect(
				sentOfType('nodeExecuteBefore').filter((m) => m.data.nodeName === 'Model'),
			).toHaveLength(1);
		});

		it('starts every call under a nested agent before the nested agent ends', async () => {
			register();
			vi.mocked(dataPlane.getExecution)
				.mockResolvedValueOnce(snapshot([agentStep('waiting'), toolStep(0, 'running')], []))
				.mockResolvedValueOnce(
					snapshot(
						[agentStep('waiting'), toolStep(0, 'completed')],
						[modelCall('j1', 0, 120, 'tool-0')],
					),
				);

			await relay.relay([
				agentEvent('step:started', 10),
				toolEvent('step:started', 0),
				{ ...toolEvent('step:completed', 0), journaled: true } as LifecycleEvent,
			]);

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteBefore Calculator',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Calculator',
				'nodeExecuteAfterData Calculator',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
			]);
		});

		it('relays the event as before when the read fails', async () => {
			register();
			vi.mocked(dataPlane.getExecution).mockRejectedValueOnce(new Error('data plane is down'));

			await relay.relay([agentEvent('step:started', 10), agentEvent('step:completed', 900)]);

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteAfter AI Agent',
				'nodeExecuteAfterData AI Agent',
			]);
			expect(logger.error).toHaveBeenCalled();
		});

		it('keeps the order of the events when an event waits for a read', async () => {
			register();
			vi.mocked(dataPlane.getExecution).mockResolvedValueOnce(
				snapshot([agentStep('completed')], [modelCall('j1', 0, 30)]),
			);

			const relayed = relay.relay([
				agentEvent('step:started', 10),
				agentEvent('step:completed', 900),
			]);
			const finished = relay.relay([
				{
					type: 'execution:completed',
					executionId: EXECUTION_ID,
					workflowId: WORKFLOW_ID,
					at: at(950),
				},
			]);
			await Promise.all([relayed, finished]);

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
				'nodeExecuteAfter AI Agent',
				'nodeExecuteAfterData AI Agent',
				'executionFinished',
			]);
		});
	});
});
