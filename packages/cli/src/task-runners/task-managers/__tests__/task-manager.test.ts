import type { EventService } from '@n8n/backend-services';
import type { GlobalConfig, TaskRunnersConfig } from '@n8n/config';
import { UserError } from '@n8n/errors';
import type { BrokerMessage } from '@n8n/task-runner';
import get from 'lodash/get';
import set from 'lodash/set';
import type { ErrorReporter } from 'n8n-core';
import type {
	EnvProviderState,
	IExecuteFunctions,
	INode,
	IRunExecutionData,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import assert from 'node:assert/strict';
import { mock } from 'vitest-mock-extended';

import type { NodeTypes } from '@/node-types';
import { TaskCancelledError } from '@/task-runners/errors/task-cancelled.error';
import { TaskRequestShutdownError } from '@/task-runners/errors/task-request-shutdown.error';
import { TaskRequestTimeoutError } from '@/task-runners/errors/task-request-timeout.error';
import type { Task } from '@/task-runners/task-managers/task-requester';
import { TaskRequester } from '@/task-runners/task-managers/task-requester';

class TestTaskRequester extends TaskRequester {
	sentMessages: unknown[] = [];

	sendMessage(message: unknown) {
		this.sentMessages.push(message);
	}
}

describe('TaskRequester', () => {
	let instance: TestTaskRequester;
	const mockNodeTypes = mock<NodeTypes>();
	const mockEventService = mock<EventService>();
	const mockTaskRunnersConfig = mock<TaskRunnersConfig>();
	const mockGlobalConfig = mock<GlobalConfig>();
	const mockErrorReporter = mock<ErrorReporter>();

	beforeEach(() => {
		instance = new TestTaskRequester(
			mockNodeTypes,
			mockEventService,
			mockTaskRunnersConfig,
			mockGlobalConfig,
			mockErrorReporter,
		);
	});

	describe('handleRpc', () => {
		test.each([
			['logNodeOutput', ['hello world']],
			['helpers.assertBinaryData', [0, 'propertyName']],
			['helpers.getBinaryDataBuffer', [0, 'propertyName']],
			['helpers.prepareBinaryData', [Buffer.from('data').toJSON(), 'filename', 'mimetype']],
			['helpers.setBinaryDataBuffer', [{ data: '123' }, Buffer.from('data').toJSON()]],
			['helpers.binaryToString', [Buffer.from('data').toJSON(), 'utf8']],
			['helpers.httpRequest', [{ url: 'http://localhost' }]],
			['helpers.request', [{ url: 'http://localhost' }]],
		])('should handle %s rpc call', async (methodName, args) => {
			const executeFunctions = set({}, methodName.split('.'), vi.fn());

			const mockTask = mock<Task>({
				taskId: 'taskId',
				data: {
					executeFunctions,
				},
			});
			instance.tasks.set('taskId', mockTask);

			await instance.handleRpc('taskId', 'callId', methodName, args);

			expect(instance.sentMessages).toEqual([
				{
					callId: 'callId',
					data: undefined,
					status: 'success',
					taskId: 'taskId',
					type: 'requester:rpcresponse',
				},
			]);
			expect(get(executeFunctions, methodName.split('.'))).toHaveBeenCalledWith(...args);
		});

		it('converts any serialized buffer arguments into buffers', async () => {
			const mockPrepareBinaryData = vi.fn().mockResolvedValue(undefined);
			const mockTask = mock<Task>({
				taskId: 'taskId',
				data: {
					executeFunctions: {
						helpers: {
							prepareBinaryData: mockPrepareBinaryData,
						},
					},
				},
			});
			instance.tasks.set('taskId', mockTask);

			await instance.handleRpc('taskId', 'callId', 'helpers.prepareBinaryData', [
				Buffer.from('data').toJSON(),
				'filename',
				'mimetype',
			]);

			expect(mockPrepareBinaryData).toHaveBeenCalledWith(
				Buffer.from('data'),
				'filename',
				'mimetype',
			);
		});

		it('converts base64 serialized buffer arguments into buffers', async () => {
			const mockPrepareBinaryData = vi.fn().mockResolvedValue(undefined);
			const mockTask = mock<Task>({
				taskId: 'taskId',
				data: { executeFunctions: { helpers: { prepareBinaryData: mockPrepareBinaryData } } },
			});
			instance.tasks.set('taskId', mockTask);

			await instance.handleRpc('taskId', 'callId', 'helpers.prepareBinaryData', [
				{ type: 'Buffer', base64: Buffer.from('data').toString('base64') },
				'filename',
			]);

			expect(mockPrepareBinaryData).toHaveBeenCalledWith(Buffer.from('data'), 'filename');
		});

		it('sends a buffer return value as base64', async () => {
			const buffer = Buffer.from([0, 255, 128, 10]);
			const mockTask = mock<Task>({
				taskId: 'taskId',
				data: {
					executeFunctions: {
						helpers: { getBinaryDataBuffer: vi.fn().mockResolvedValue(buffer) },
					},
				},
			});
			instance.tasks.set('taskId', mockTask);

			await instance.handleRpc('taskId', 'callId', 'helpers.getBinaryDataBuffer', [0, 'data']);

			expect(instance.sentMessages).toEqual([
				{
					type: 'requester:rpcresponse',
					taskId: 'taskId',
					callId: 'callId',
					status: 'success',
					data: { type: 'Buffer', base64: buffer.toString('base64') },
				},
			]);
		});

		it('sends a readable error when the buffer return value cannot be encoded', async () => {
			const buffer = Buffer.from('data');
			vi.spyOn(buffer, 'toString').mockImplementation(() => {
				throw Object.assign(new Error('Cannot create a string longer than 0x1fffffe8 characters'), {
					code: 'ERR_STRING_TOO_LONG',
				});
			});
			const mockTask = mock<Task>({
				taskId: 'taskId',
				data: {
					executeFunctions: {
						helpers: { getBinaryDataBuffer: vi.fn().mockResolvedValue(buffer) },
					},
				},
			});
			instance.tasks.set('taskId', mockTask);

			await instance.handleRpc('taskId', 'callId', 'helpers.getBinaryDataBuffer', [0, 'data']);

			expect(instance.sentMessages).toEqual([
				{
					type: 'requester:rpcresponse',
					taskId: 'taskId',
					callId: 'callId',
					status: 'error',
					data: 'Failed to encode RPC response: Cannot create a string longer than 0x1fffffe8 characters',
				},
			]);
		});

		describe('errors', () => {
			it('sends method not allowed error if method is not in the allow list', async () => {
				const mockTask = mock<Task>({
					taskId: 'taskId',
					data: {
						executeFunctions: {},
					},
				});
				instance.tasks.set('taskId', mockTask);

				await instance.handleRpc('taskId', 'callId', 'notAllowedMethod', []);

				expect(instance.sentMessages).toEqual([
					{
						callId: 'callId',
						data: 'Method not allowed',
						status: 'error',
						taskId: 'taskId',
						type: 'requester:rpcresponse',
					},
				]);
			});

			it('sends the error message if method throws', async () => {
				const error = new UserError('This binary data is not available to the current workflow.');
				const mockTask = mock<Task>({
					taskId: 'taskId',
					data: {
						executeFunctions: {
							helpers: {
								assertBinaryData: vi.fn().mockRejectedValue(error),
							},
						},
					},
				});
				instance.tasks.set('taskId', mockTask);

				await instance.handleRpc('taskId', 'callId', 'helpers.assertBinaryData', []);

				expect(instance.sentMessages).toEqual([
					{
						callId: 'callId',
						data: expect.objectContaining({
							message: 'This binary data is not available to the current workflow.',
							name: 'UserError',
						}),
						status: 'error',
						taskId: 'taskId',
						type: 'requester:rpcresponse',
					},
				]);
			});

			it('preserves a non-Error value if method rejects with one', async () => {
				const error = { code: 'ERR_TEST' };
				const mockTask = mock<Task>({
					taskId: 'taskId',
					data: {
						executeFunctions: {
							helpers: {
								assertBinaryData: vi.fn().mockRejectedValue(error),
							},
						},
					},
				});
				instance.tasks.set('taskId', mockTask);

				await instance.handleRpc('taskId', 'callId', 'helpers.assertBinaryData', []);

				expect(instance.sentMessages).toEqual([
					{
						callId: 'callId',
						data: error,
						status: 'error',
						taskId: 'taskId',
						type: 'requester:rpcresponse',
					},
				]);
			});
		});
	});

	describe('cancelTasks', () => {
		it('rejects pending tasks with TaskCancelledError when their execution is cancelled', async () => {
			const taskId = 'taskId';
			const executionId = 'executionId';

			const mockTask = mock<Task>({ taskId });
			instance.tasks.set(taskId, mockTask);

			let capturedRejection: unknown;
			const pending = new Promise((_, reject) => {
				instance.taskAcceptRejects.set(taskId, {
					accept: vi.fn(),
					reject: (reason) => {
						capturedRejection = reason;
						reject(reason);
					},
				});
			});

			(
				instance as unknown as { executionIdsToTaskIds: Map<string, Set<string>> }
			).executionIdsToTaskIds.set(executionId, new Set([taskId]));

			instance.cancelTasks(executionId);

			await expect(pending).rejects.toBeInstanceOf(TaskCancelledError);
			expect(capturedRejection).toBeInstanceOf(TaskCancelledError);
		});
	});

	describe('request expiry', () => {
		const expireRequest = async (
			reason: BrokerMessage.ToRequester.RequestExpired['reason'],
			{ taskType = 'javascript', deploymentType = 'default' } = {},
		) => {
			const requester = new TestTaskRequester(
				mockNodeTypes,
				mockEventService,
				mock<TaskRunnersConfig>({ taskRequestTimeout: 60 }),
				mock<GlobalConfig>({ deployment: { type: deploymentType } }),
				mockErrorReporter,
			);
			const task = requester.startTask(
				mock<IWorkflowExecuteAdditionalData>(),
				taskType,
				{},
				mock<IExecuteFunctions>(),
				{},
				mock<INode>(),
				mock<Workflow>(),
				mock<IRunExecutionData>(),
				0,
				0,
				'Code',
				[],
				{},
				'manual',
				mock<EnvProviderState>(),
			);
			const [{ requestId }] = requester.sentMessages as Array<{ requestId: string }>;

			requester.onMessage({ type: 'broker:requestexpired', requestId, reason });

			return await task.then(
				() => assert.fail('Expected the task to be rejected'),
				(error: TaskRequestTimeoutError) => error,
			);
		};

		const TIMEOUT_HINT = 'N8N_RUNNERS_TASK_REQUEST_TIMEOUT';

		it('reports instance shutdown when a request expires because n8n is draining', async () => {
			const requester = new TestTaskRequester(
				mockNodeTypes,
				mockEventService,
				mock<TaskRunnersConfig>({ taskRequestTimeout: 60 }),
				mock<GlobalConfig>({ deployment: { type: 'default' } }),
				mockErrorReporter,
			);
			const task = requester.startTask(
				mock<IWorkflowExecuteAdditionalData>(),
				'javascript',
				{},
				mock<IExecuteFunctions>(),
				{},
				mock<INode>(),
				mock<Workflow>(),
				mock<IRunExecutionData>(),
				0,
				0,
				'Code',
				[],
				{},
				'manual',
				mock<EnvProviderState>(),
			);
			const [{ requestId }] = requester.sentMessages as Array<{ requestId: string }>;

			requester.onMessage({ type: 'broker:requestexpired', requestId, reason: 'draining' });

			const error = await task.then(
				() => assert.fail('Expected the task to be rejected'),
				(rejection: unknown) => rejection,
			);

			expect(error).toBeInstanceOf(TaskRequestShutdownError);
			expect((error as TaskRequestShutdownError).message).toBe(
				'Task aborted because the n8n instance was shutting down',
			);
			expect((error as TaskRequestShutdownError).description).toContain('shutting down');
			expect((error as TaskRequestShutdownError).description).not.toContain(
				'N8N_RUNNERS_TASK_REQUEST_TIMEOUT',
			);
			expect(mockErrorReporter.error).not.toHaveBeenCalled();
		});

		it.each([
			{
				reason: 'no-runner',
				cause: 'No JavaScript task runner is connected',
				hasTimeoutHint: false,
			},
			{
				reason: 'runner-not-started',
				cause: "JavaScript task runner was starting for this task, but it wasn't ready in time",
				hasTimeoutHint: true,
			},
			{
				reason: 'at-capacity',
				cause: 'All connected JavaScript task runners were running other tasks',
				hasTimeoutHint: true,
			},
			{
				reason: 'not-picked-up',
				cause: "JavaScript task runner was connected, but it didn't take the task",
				hasTimeoutHint: true,
			},
		] as const)(
			'rejects the task with the cause of a `$reason` expiry',
			async ({ reason, cause, hasTimeoutHint }) => {
				const error = await expireRequest(reason);

				expect(error).toBeInstanceOf(TaskRequestTimeoutError);
				expect(error.message).toBe('Task request timed out');
				expect(error.description).toContain(cause);
				expect(error.description.includes(TIMEOUT_HINT)).toBe(hasTimeoutHint);
				expect(error.description.includes('space them out')).toBe(reason === 'at-capacity');
				expect(mockErrorReporter.error).toHaveBeenLastCalledWith(
					'Task request timed out',
					expect.objectContaining({ tags: { issue: 'task-runners-timeouts', reason } }),
				);
			},
		);

		it('names the language of the missing runner', async () => {
			const error = await expireRequest('no-runner', { taskType: 'python' });

			expect(error.description).toContain('No Python task runner is connected');
		});

		it('does not tell cloud users to change the instance', async () => {
			const error = await expireRequest('runner-not-started', { deploymentType: 'cloud' });

			expect(error.description).not.toContain(TIMEOUT_HINT);
			expect(error.description).not.toContain('logs');
			expect(error.description).toContain('contact support');
		});
	});
});
