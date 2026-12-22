import type { Logger } from '@n8n/backend-common';
import type { LifecycleEvent, StepJournalEntryDetail } from '@n8n/engine';
import type { PushMessage } from '@n8n/api-types';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';

import type { Push } from '@/push';
import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import type { EngineV2PushSession } from '@/services/engine-v2-push-session';

import { EngineLifecycleEventPushRelay } from '../engine-lifecycle-event-push-relay';
import { EngineV2RunMessages } from '../engine-v2-run-messages';
import { StepJournalReporter } from '../step-journal-reporter';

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
		const scopedLogger = mock<Logger>({ scoped: vi.fn().mockReturnValue(logger) });
		const messages = new EngineV2RunMessages(push);
		relay = new EngineLifecycleEventPushRelay(
			registry,
			push,
			messages,
			new StepJournalReporter(registry, dataPlane, messages, scopedLogger),
			scopedLogger,
		);
	});

	it('sends nothing for an execution it has no session for', () => {
		relay.relay([executionStarted, stepStarted, stepCompleted]);

		expect(push.send).not.toHaveBeenCalled();
	});

	it('routes every message to the session that started the run', () => {
		register();

		relay.relay([stepStarted, stepCompleted]);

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

		it('sends executionStarted from what the dispatcher prepared', () => {
			register({ start });

			relay.relay([executionStarted]);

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

		it('sends it once, however often the event is redelivered', () => {
			register({ start });

			relay.relay([executionStarted, executionStarted]);

			expect(sentOfType('executionStarted')).toHaveLength(1);
		});
	});

	it('sends nothing for an execution that starts to wait, and keeps its session', () => {
		register();

		relay.relay([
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

		it('reports its run after the run is announced, because the engine never announces it', () => {
			registerWithTrigger();

			relay.relay([executionStarted]);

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

		it('reports it only once, however often the update is redelivered', () => {
			registerWithTrigger();

			relay.relay([executionStarted, executionStarted]);

			expect(sentOfType('nodeExecuteBefore')).toHaveLength(1);
		});

		it('reports nothing when the run named no trigger', () => {
			register();

			relay.relay([executionStarted]);

			expect(push.send).not.toHaveBeenCalled();
		});
	});

	describe('step:started', () => {
		it('sends nodeExecuteBefore with the step start time', () => {
			register();

			relay.relay([stepStarted]);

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

		it('ignores a redelivered start', () => {
			register();

			relay.relay([stepStarted, stepStarted]);

			expect(sentOfType('nodeExecuteBefore')).toHaveLength(1);
		});
	});

	describe('step:completed', () => {
		it('sends nodeExecuteAfter without the data, then nodeExecuteAfterData with it', () => {
			register();

			relay.relay([stepStarted, stepCompleted]);

			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.data).not.toHaveProperty('data');
			expect(after.data.data.executionStatus).toBe('success');
			expect(after.data.itemCountByConnectionType).toEqual({ main: [1] });

			const [afterData] = sentOfType('nodeExecuteAfterData');
			expect(afterData.data.data.data).toEqual({ main: [[{ json: { greeting: 'hi' } }]] });
		});

		it('sends the output data as a binary frame', () => {
			register();

			relay.relay([stepStarted, stepCompleted]);

			const call = vi
				.mocked(push.send)
				.mock.calls.find(([message]) => message.type === 'nodeExecuteAfterData');
			expect(call?.[3]).toBe(true);
		});

		it('reuses the executionIndex allocated at the start, so the two messages pair up', () => {
			register();

			relay.relay([stepStarted, stepCompleted]);

			const [before] = sentOfType('nodeExecuteBefore');
			const [after] = sentOfType('nodeExecuteAfter');
			const [afterData] = sentOfType('nodeExecuteAfterData');
			expect(after.data.data.executionIndex).toBe(before.data.data.executionIndex);
			expect(afterData.data.data.executionIndex).toBe(before.data.data.executionIndex);
		});

		it('reports the time between the two updates', () => {
			register();

			relay.relay([stepStarted, stepCompleted]);

			expect(sentOfType('nodeExecuteAfter')[0].data.data.executionTime).toBe(500);
		});

		it('turns a slot the step did not fire into an empty branch', () => {
			register();

			relay.relay([stepStarted, { ...stepCompleted, outputs: [[{ json: { a: 1 } }], null] }]);

			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.itemCountByConnectionType).toEqual({ main: [1, 0] });
			expect(sentOfType('nodeExecuteAfterData')[0].data.data.data).toEqual({
				main: [[{ json: { a: 1 } }], []],
			});
		});

		it('reports success without data when the engine withheld the outputs', () => {
			register();

			relay.relay([
				stepStarted,
				{ ...stepFields, type: 'step:completed', at: '2026-08-25T10:00:01.500Z' },
			]);

			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.data.executionStatus).toBe('success');
			expect(after.data.data).not.toHaveProperty('error');
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
		});

		it('still reports the outcome when the start was lost', () => {
			register();

			relay.relay([stepCompleted]);

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(1);
		});

		it('ignores a redelivered completion', () => {
			register();

			relay.relay([stepStarted, stepCompleted, stepCompleted]);

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
		});

		it('reports the outcome on redelivery when the first send failed', () => {
			register();
			vi.mocked(push.send).mockImplementationOnce(() => {
				throw new Error('socket gone');
			});

			relay.relay([stepCompleted, stepCompleted]);

			// The failed attempt sent nothing, so only the redelivery reported the run.
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(1);
			// The retry reuses the run, so the editor replaces it instead of appending.
			const indexes = sentOfType('nodeExecuteAfter').map((m) => m.data.data.executionIndex);
			expect(indexes).toEqual([0, 0]);
		});

		it('gives each step its own executionIndex and a rising sequenceNumber', () => {
			register();
			const second = { ...stepFields, stepId: 'step-2', nodeName: 'Edit Fields 2' };

			relay.relay([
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
		it('marks the node failed and sends no data message', () => {
			register();

			relay.relay([stepStarted, stepFailed]);

			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.data.executionStatus).toBe('error');
			// The editor keys failure display on `error`, not the status.
			expect(after.data.data.error).toBeDefined();
			expect(after.data.itemCountByConnectionType).toEqual({});
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
		});

		it('sends the recorded error with its details, in a shape that survives the wire', () => {
			// A plain `Error` would serialize to `{}`.
			register();

			relay.relay([stepStarted, stepFailed]);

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
		it('marks the node waiting with the start executionIndex and sends no data message', () => {
			register();

			relay.relay([stepStarted, stepWaiting]);

			const [before] = sentOfType('nodeExecuteBefore');
			const [after] = sentOfType('nodeExecuteAfter');
			expect(after.data.data.executionStatus).toBe('waiting');
			expect(after.data.data.executionIndex).toBe(before.data.data.executionIndex);
			expect(after.data.data.error).toBeUndefined();
			expect(after.data.itemCountByConnectionType).toEqual({});
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
		});

		it('still reports the outcome after the step resumes', () => {
			register();

			relay.relay([stepStarted, stepWaiting, stepResumed, stepCompleted]);

			const statuses = sentOfType('nodeExecuteAfter').map((m) => m.data.data.executionStatus);
			expect(statuses).toEqual(['waiting', 'success']);
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(1);
		});

		it('shows the node running again when the step resumes, with the first start', () => {
			register();

			relay.relay([stepStarted, stepWaiting, stepResumed]);

			const [first, resumed] = sentOfType('nodeExecuteBefore');
			expect(resumed.data.data).toEqual(first.data.data);
			expect(resumed.data.sequenceNumber).toBeGreaterThan(first.data.sequenceNumber);
		});

		it('shows the resumed run on redelivery when the first send failed', () => {
			register();
			relay.relay([stepStarted, stepWaiting]);
			vi.mocked(push.send).mockImplementationOnce(() => {
				throw new Error('socket gone');
			});

			relay.relay([stepResumed, stepResumed]);

			// The first start, the failed attempt and the redelivery.
			expect(sentOfType('nodeExecuteBefore')).toHaveLength(3);
		});

		it('shows a second wait after the step resumes', () => {
			register();

			relay.relay([stepStarted, stepWaiting, stepResumed, stepWaiting]);

			const statuses = sentOfType('nodeExecuteAfter').map((m) => m.data.data.executionStatus);
			expect(statuses).toEqual(['waiting', 'waiting']);
		});

		it('ignores a redelivered wait, since the editor appends every waiting run', () => {
			register();

			relay.relay([stepStarted, stepWaiting, stepWaiting]);

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
		});

		it('still reports the wait when the start was lost', () => {
			register();

			relay.relay([stepWaiting]);

			expect(sentOfType('nodeExecuteAfter')[0].data.data.executionStatus).toBe('waiting');
		});
	});

	describe('the end of an execution', () => {
		it.each([
			['execution:completed', 'success'],
			['execution:failed', 'error'],
			['execution:cancelled', 'canceled'],
		] as const)('maps %s to executionFinished %s', (type, status) => {
			register();

			relay.relay([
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

		it('releases the session, so later updates are ignored', () => {
			register();

			relay.relay([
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

	it('keeps two concurrent runs apart', () => {
		register();
		registry.register('exec-2', { pushRef: 'push-2', workflowId: 'wf-2' });

		relay.relay([stepStarted, { ...stepStarted, executionId: 'exec-2', stepId: 'other-step' }]);

		const refs = vi.mocked(push.send).mock.calls.map(([, pushRef]) => pushRef);
		expect(refs).toEqual([PUSH_REF, 'push-2']);
	});

	it('logs a failing update and relays the rest of the batch', () => {
		register();
		vi.mocked(push.send).mockImplementationOnce(() => {
			throw new Error('socket gone');
		});

		relay.relay([stepStarted, stepCompleted]);

		expect(logger.error).toHaveBeenCalledTimes(1);
		expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
	});

	describe('agent runs', () => {
		const at = (ms: number) => new Date(Date.parse('2026-08-25T10:00:00.000Z') + ms).toISOString();

		const modelCall = (
			id: string,
			round: number,
			startMs: number,
			{ stepId = 'agent', parentNode = 'AI Agent' } = {},
		): StepJournalEntryDetail => ({
			id,
			stepId,
			attempt: 1,
			round,
			payload: {
				type: 'sub-node-run',
				node: 'Model',
				parentNode,
				connectionType: 'ai_languageModel',
				startTime: Date.parse(at(startMs)),
				executionTime: 40,
				status: 'success',
				output: [[{ json: { response: { generations: [] } } }]],
			},
			createdAt: at(startMs + 40),
		});

		/** Makes the data plane hold these journal entries. */
		const holds = (journal: StepJournalEntryDetail[]) => {
			vi.mocked(dataPlane.getStepJournal).mockImplementation(
				async (_id, stepId, { attempt, round }) =>
					journal.filter(
						(entry) =>
							entry.stepId === stepId &&
							entry.attempt === attempt &&
							(round === undefined || entry.round === round),
					),
			);
		};

		/** Lets the journal reads that have their entries end. */
		const journalReads = async () => await new Promise((resolve) => setImmediate(resolve));

		const relayWithJournal = async (events: LifecycleEvent[]) => {
			relay.relay(events);
			await journalReads();
		};

		const agentFields = {
			executionId: EXECUTION_ID,
			stepId: 'agent',
			nodeId: 'a',
			nodeName: 'AI Agent',
			iteration: 0,
		};

		const agentStarted: LifecycleEvent = { ...agentFields, type: 'step:started', at: at(10) };

		/** The agent recorded round 0, and the model call of the round is in the journal. */
		const roundRecorded: LifecycleEvent = {
			...agentFields,
			type: 'step:round-recorded',
			at: at(100),
			round: 0,
			journalRef: { attempt: 1, round: 0 },
		};

		/** The agent completed, and the model call of round 1 is in the journal. */
		const agentCompleted: LifecycleEvent = {
			...agentFields,
			type: 'step:completed',
			at: at(900),
			outputs: [[{ json: { output: '3' } }]],
			journalRef: { attempt: 1, round: 1 },
		};

		const executionCompleted: LifecycleEvent = {
			type: 'execution:completed',
			executionId: EXECUTION_ID,
			workflowId: WORKFLOW_ID,
			at: at(950),
		};

		const toolFields = (position: number) => ({
			executionId: EXECUTION_ID,
			stepId: `tool-${position}`,
			nodeId: 'calc',
			nodeName: 'Calculator',
			iteration: 0,
			at: at(200 + position),
			spawnedBy: { stepId: 'agent' },
		});

		/** The start of one tool call of round 0, with its action. */
		const toolStarted = (position: number, approvalNode?: string): LifecycleEvent => ({
			...toolFields(position),
			type: 'step:started',
			actionContext: {
				actionType: 'ExecutionNodeAction',
				id: `call-${position}`,
				nodeName: 'Calculator',
				type: 'ai_tool',
				input: { expression: `${position} + 1` },
				metadata: approvalNode ? { itemIndex: 0, parentNodeName: approvalNode } : { itemIndex: 0 },
			},
		});

		const toolCompleted = (position: number): LifecycleEvent => ({
			...toolFields(position),
			type: 'step:completed',
			outputs: [[{ json: { response: String(position + 1) } }]],
		});

		/** Each message as its type and node, to check the order. */
		const timeline = () =>
			sent().map((message) =>
				'nodeName' in message.data ? `${message.type} ${message.data.nodeName}` : message.type,
			);

		const dataOf = (nodeName: string) =>
			sentOfType('nodeExecuteAfterData')
				.filter((message) => message.data.nodeName === nodeName)
				.map((message) => message.data.data);

		const startsOf = (nodeName: string) =>
			sentOfType('nodeExecuteBefore').filter((message) => message.data.nodeName === nodeName);

		it('reports a round with two tool calls under the agent, with the model calls and the tool input', async () => {
			register();
			holds([modelCall('j1', 0, 30), modelCall('j2', 1, 300)]);

			await relayWithJournal([agentStarted, roundRecorded]);
			await relayWithJournal([
				toolStarted(0),
				toolStarted(1),
				toolCompleted(0),
				toolCompleted(1),
				agentCompleted,
			]);
			await relayWithJournal([executionCompleted]);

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
				'nodeExecuteAfter AI Agent',
				'nodeExecuteAfterData AI Agent',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
				'executionFinished',
			]);

			const toolSource = [{ previousNode: 'AI Agent', previousNodeOutput: 0, previousNodeRun: 0 }];
			const toolStarts = startsOf('Calculator');
			expect(toolStarts.map((message) => message.data.data.source)).toEqual([
				toolSource,
				toolSource,
			]);
			expect(dataOf('Calculator')).toEqual([
				expect.objectContaining({
					executionStatus: 'success',
					executionIndex: toolStarts[0].data.data.executionIndex,
					source: toolSource,
					inputOverride: { ai_tool: [[{ json: { expression: '0 + 1' } }]] },
					data: { ai_tool: [[{ json: { response: '1' } }]] },
				}),
				expect.objectContaining({
					executionIndex: toolStarts[1].data.data.executionIndex,
					inputOverride: { ai_tool: [[{ json: { expression: '1 + 1' } }]] },
					data: { ai_tool: [[{ json: { response: '2' } }]] },
				}),
			]);

			expect(dataOf('Model')).toEqual([
				expect.objectContaining({
					source: [{ previousNode: 'AI Agent', previousNodeRun: 0 }],
					data: { ai_languageModel: [[{ json: { response: { generations: [] } } }]] },
				}),
				expect.objectContaining({ source: [{ previousNode: 'AI Agent', previousNodeRun: 0 }] }),
			]);
			expect(dataPlane.getStepJournal).toHaveBeenCalledWith(EXECUTION_ID, 'agent', {
				attempt: 1,
				round: 0,
			});

			const indexes = sentOfType('nodeExecuteBefore').map(
				(message) => message.data.data.executionIndex,
			);
			expect(new Set(indexes).size).toBe(indexes.length);
		});

		it('reads nothing for a graph step or a tool call that wrote nothing to the journal', () => {
			register();

			relay.relay([agentStarted, stepStarted, stepCompleted, toolStarted(0), toolCompleted(0)]);

			expect(dataPlane.getStepJournal).not.toHaveBeenCalled();
		});

		it('reads every entry of the failed attempt, and does not send an entry again', async () => {
			register();
			holds([modelCall('j1', 0, 30), modelCall('j2', 1, 300)]);

			await relayWithJournal([
				agentStarted,
				roundRecorded,
				{ ...stepFailed, ...agentFields, at: at(900), journalRef: { attempt: 1 } },
			]);

			expect(dataPlane.getStepJournal).toHaveBeenLastCalledWith(EXECUTION_ID, 'agent', {
				attempt: 1,
			});
			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteAfter AI Agent',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
			]);
		});

		it('logs a failed journal read and still relays the event', async () => {
			register();
			vi.mocked(dataPlane.getStepJournal).mockRejectedValueOnce(new Error('data plane is down'));

			await relayWithJournal([agentStarted, agentCompleted]);

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteAfter AI Agent',
				'nodeExecuteAfterData AI Agent',
			]);
			expect(logger.error).toHaveBeenCalled();
		});

		it('reports a tool call as a plain step when its start has no action', () => {
			register();
			const { actionContext: _dropped, ...started } = toolStarted(0) as Extract<
				LifecycleEvent,
				{ type: 'step:started' }
			>;

			relay.relay([agentStarted, started, toolCompleted(0)]);

			const [start] = startsOf('Calculator');
			expect(start.data.data.source).toEqual([]);
			expect(dataOf('Calculator')).toEqual([
				expect.objectContaining({ source: [], data: { main: [[{ json: { response: '1' } }]] } }),
			]);
			expect(dataOf('Calculator')[0]).not.toHaveProperty('inputOverride');
		});

		it('reports a tool call whose outputs the engine withheld as success without data, as for a graph step', () => {
			register();
			const { outputs: _dropped, ...completed } = toolCompleted(0) as Extract<
				LifecycleEvent,
				{ type: 'step:completed' }
			>;

			relay.relay([agentStarted, toolStarted(0), completed]);

			const after = sentOfType('nodeExecuteAfter').find((m) => m.data.nodeName === 'Calculator');
			expect(after?.data.data.executionStatus).toBe('success');
			expect(dataOf('Calculator')).toEqual([]);
		});

		it('shows a tool behind an approval node under the approval node', () => {
			register();

			relay.relay([agentStarted, toolStarted(0, 'Approve')]);

			expect(startsOf('Calculator')[0].data.data.source).toEqual([
				{ previousNode: 'Approve', previousNodeOutput: 0, previousNodeRun: 0 },
			]);
		});

		it('shows the calls of a nested agent under its tool run', async () => {
			register();
			holds([modelCall('j1', 0, 220, { stepId: 'tool-1', parentNode: 'Calculator' })]);

			await relayWithJournal([
				agentStarted,
				toolStarted(0),
				toolStarted(1),
				{ ...toolCompleted(1), journalRef: { attempt: 1, round: 0 } } as LifecycleEvent,
			]);

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteBefore Calculator',
				'nodeExecuteBefore Calculator',
				'nodeExecuteAfter Calculator',
				'nodeExecuteAfterData Calculator',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
			]);
			expect(dataOf('Model')).toEqual([
				expect.objectContaining({ source: [{ previousNode: 'Calculator', previousNodeRun: 1 }] }),
			]);
		});

		it('reports the calls of a step whose start was lost', async () => {
			register();
			holds([modelCall('j2', 1, 300)]);

			await relayWithJournal([agentCompleted]);

			expect(timeline()).toEqual([
				'nodeExecuteAfter AI Agent',
				'nodeExecuteAfterData AI Agent',
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
			]);
		});

		it('relays later events while a journal read is open, and sends the calls when it ends', async () => {
			register();
			const read = createDeferredPromise<StepJournalEntryDetail[]>();
			vi.mocked(dataPlane.getStepJournal).mockReturnValueOnce(read.promise);
			const relayedFirst = [
				'nodeExecuteBefore AI Agent',
				'nodeExecuteBefore Calculator',
				'nodeExecuteAfter Calculator',
				'nodeExecuteAfterData Calculator',
			];

			relay.relay([agentStarted, roundRecorded, toolStarted(0), toolCompleted(0)]);

			expect(timeline()).toEqual(relayedFirst);

			read.resolve([modelCall('j1', 0, 30)]);
			await journalReads();

			expect(timeline()).toEqual([
				...relayedFirst,
				'nodeExecuteBefore Model',
				'nodeExecuteAfter Model',
				'nodeExecuteAfterData Model',
			]);
		});

		it('drops the calls when the execution ends before the journal read', async () => {
			register();
			const read = createDeferredPromise<StepJournalEntryDetail[]>();
			vi.mocked(dataPlane.getStepJournal).mockReturnValueOnce(read.promise);

			relay.relay([agentStarted, agentCompleted, executionCompleted]);
			read.resolve([modelCall('j2', 1, 300)]);
			await journalReads();

			expect(timeline()).toEqual([
				'nodeExecuteBefore AI Agent',
				'nodeExecuteAfter AI Agent',
				'nodeExecuteAfterData AI Agent',
				'executionFinished',
			]);
		});
	});
});
