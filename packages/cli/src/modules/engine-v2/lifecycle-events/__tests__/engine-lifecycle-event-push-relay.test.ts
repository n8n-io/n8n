import type { Logger } from '@n8n/backend-common';
import type { LifecycleEvent } from '@n8n/engine';
import type { PushMessage } from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';

import type { Push } from '@/push';
import { PublicExecutionPushHooksService } from '@/hooks-api/v2/public-execution-push-hooks.service';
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
	let logger: Logger;
	let registry: EngineV2PushRegistry;
	let pushHooks: PublicExecutionPushHooksService;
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
		logger = mock<Logger>();
		registry = new EngineV2PushRegistry();
		pushHooks = new PublicExecutionPushHooksService(logger);
		relay = new EngineLifecycleEventPushRelay(
			registry,
			push,
			mock<Logger>({ scoped: vi.fn().mockReturnValue(logger) }),
			pushHooks,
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
						// Non-manual mode withholds unredacted flattedRunData fail-closed.
						flattedRunData: '{}',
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

	describe('ExecutionPushHooksV2 (CET-295 fail-closed redaction)', () => {
		it('passes viewerUserId to mock redaction hook and emits redacted nodeExecuteAfterData', async () => {
			let seenViewerUserId: string | undefined;
			pushHooks.onBeforeNodeAfterPush(async (ctx, taskData) => {
				seenViewerUserId = ctx.viewerUserId;
				return {
					action: 'redact',
					taskData: { ...taskData, data: { main: [[{ json: { greeting: '[REDACTED]' } }]] } },
					sendDataFrame: true,
				};
			});

			register();
			const session = registry.get(EXECUTION_ID)!;

			relay.relay([stepStarted, stepCompleted]);
			await session.relayQueue;

			expect(seenViewerUserId).toBe(USER_ID);
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(1);
			expect(sentOfType('nodeExecuteAfterData')[0].data.data.data).toEqual({
				main: [[{ json: { greeting: '[REDACTED]' } }]],
			});
		});

		it('fails closed and suppresses nodeExecuteAfterData when mock redaction hook throws', async () => {
			pushHooks.onBeforeNodeAfterPush(async () => {
				throw new Error('redaction failure');
			});

			register();
			const session = registry.get(EXECUTION_ID)!;

			relay.relay([stepStarted, stepCompleted]);
			await session.relayQueue;

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
		});

		it('preserves frame ordering and sequenceNumber across async push hooks and executionFinished', async () => {
			pushHooks.onBeforeNodeAfterPush(async (_ctx, taskData) => {
				await new Promise((resolve) => setTimeout(resolve, 10));
				return { action: 'allow', taskData };
			});

			register();
			const session = registry.get(EXECUTION_ID)!;

			relay.relay([
				stepStarted,
				stepCompleted,
				{
					type: 'execution:completed',
					executionId: EXECUTION_ID,
					workflowId: WORKFLOW_ID,
					at: '2026-08-25T10:00:04.000Z',
				},
			]);
			await session.relayQueue;

			expect(sent().map((m) => m.type)).toEqual([
				'nodeExecuteBefore',
				'nodeExecuteAfter',
				'nodeExecuteAfterData',
				'executionFinished',
			]);
			expect(sentOfType('nodeExecuteBefore')[0].data.sequenceNumber).toBe(0);
			expect(sentOfType('nodeExecuteAfter')[0].data.sequenceNumber).toBe(1);
		});

		it('redacts trigger outputs on execution:started through ExecutionPushHooksV2', async () => {
			pushHooks.onBeforeNodeAfterPush(async (_ctx, taskData) => ({
				action: 'redact',
				taskData: { ...taskData, data: { main: [[{ json: { secret: '[REDACTED]' } }]] } },
				sendDataFrame: true,
			}));

			registry.register(EXECUTION_ID, {
				pushRef: PUSH_REF,
				userId: USER_ID,
				workflowId: WORKFLOW_ID,
				trigger: { nodeName: TRIGGER_NAME, outputs: [[{ json: { secret: 'canary' } }]] },
				start: { mode: 'manual', flattedRunData: '[{}]' },
			});
			const session = registry.get(EXECUTION_ID)!;

			relay.relay([executionStarted]);
			await session.relayQueue;

			expect(sentOfType('nodeExecuteAfterData')[0].data.data.data).toEqual({
				main: [[{ json: { secret: '[REDACTED]' } }]],
			});
		});

		it('fails closed in production mode when no push redaction hook is registered', () => {
			registry.register(EXECUTION_ID, {
				pushRef: PUSH_REF,
				userId: USER_ID,
				workflowId: WORKFLOW_ID,
				mode: 'trigger',
			});

			relay.relay([stepStarted, stepCompleted]);

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(1);
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
			expect(JSON.stringify(sent())).not.toContain('hi');
		});

		it('withholds flattedRunData on executionStarted in production mode', () => {
			registry.register(EXECUTION_ID, {
				pushRef: PUSH_REF,
				userId: USER_ID,
				workflowId: WORKFLOW_ID,
				mode: 'trigger',
				start: {
					mode: 'trigger',
					flattedRunData: '["SENSITIVE_START_TOKEN"]',
					workflowName: 'Prod WF',
				},
			});

			relay.relay([executionStarted]);

			const started = sentOfType('executionStarted')[0];
			expect(started).toBeDefined();
			expect(JSON.stringify(started)).not.toContain('SENSITIVE_START_TOKEN');
		});

		it('drops in-flight push frames if the session is released before async hooks settle', async () => {
			let releaseHook!: () => void;
			pushHooks.onBeforeNodeAfterPush(
				async (_ctx, taskData) =>
					await new Promise((resolve) => {
						releaseHook = () => resolve({ action: 'allow', taskData });
					}),
			);

			register();
			const session = registry.get(EXECUTION_ID)!;

			relay.relay([stepCompleted]);
			await new Promise((resolve) => setTimeout(resolve, 5));
			registry.release(EXECUTION_ID);
			releaseHook();
			await session.relayQueue;

			expect(sentOfType('nodeExecuteAfter')).toHaveLength(0);
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
		});

		it('filters ephemeral step:stream-chunk through onBeforeStreamChunkPush fail-closed', async () => {
			pushHooks.onBeforeStreamChunkPush(async (_ctx, chunk) => ({
				action: 'redact',
				chunk: chunk.replace('canary', '[REDACTED]'),
			}));

			register();
			const session = registry.get(EXECUTION_ID)!;
			const emitted: string[] = [];

			relay.relayStreamChunk(
				{
					executionId: EXECUTION_ID,
					stepId: 'step-1',
					nodeName: 'AI Agent',
					round: 1,
					chunk: 'token=canary',
				},
				(chunk) => emitted.push(chunk),
			);
			await session.relayQueue;

			expect(emitted).toEqual(['token=[REDACTED]']);
		});

		it('fails closed in manual mode when securityContext enforces manual redaction', () => {
			registry.register('exec-manual-redacted', {
				pushRef: PUSH_REF,
				workflowId: 'wf-1',
				mode: 'manual',
				securityContext: Object.freeze({
					actor: Object.freeze({ kind: 'user' as const, id: 'user-1' }),
					authMethod: 'session' as const,
					projectId: 'proj-1',
					redactionFloor: Object.freeze({
						version: 2 as const,
						production: true,
						manual: true,
						source: 'instance' as const,
					}),
					trustSource: 'local' as const,
				}),
				start: {
					mode: 'manual',
					workflowName: 'Secret Manual Flow',
					flattedRunData: JSON.stringify({ secret: 'TOP-SECRET-RUN-DATA' }),
				},
			});

			relay.relay([
				{
					type: 'execution:started',
					executionId: 'exec-manual-redacted',
					workflowId: 'wf-1',
					mode: 'manual',
					hostMode: 'manual',
					at: '2026-08-25T10:00:00.000Z',
				},
				{
					...stepCompleted,
					executionId: 'exec-manual-redacted',
					outputs: [[{ json: { apiKey: 'sk-live-secret-manual-leak-9999' } }]],
				},
			]);

			const leakedChunks: string[] = [];
			relay.relayStreamChunk(
				{
					executionId: 'exec-manual-redacted',
					stepId: 'step-1',
					nodeName: 'AgentNode',
					chunk: 'Bearer super-secret-stream-token',
				},
				(chunk) => leakedChunks.push(chunk),
			);

			const allSent = JSON.stringify(vi.mocked(push.send).mock.calls);
			expect(allSent).not.toContain('TOP-SECRET-RUN-DATA');
			expect(allSent).not.toContain('sk-live-secret-manual-leak-9999');
			expect(sentOfType('nodeExecuteAfterData')).toHaveLength(0);
			expect(leakedChunks).toHaveLength(0);
		});
	});
});
