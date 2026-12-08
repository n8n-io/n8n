import type { EventService } from '@n8n/backend-services';
import type { GlobalConfig, TaskRunnersConfig } from '@n8n/config';
import { UserError } from '@n8n/errors';
import get from 'lodash/get';
import set from 'lodash/set';
import type { ErrorReporter } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { NodeTypes } from '@/node-types';
import { TaskCancelledError } from '@/task-runners/errors/task-cancelled.error';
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
		test.each<[string, unknown[], unknown[]]>([
			['logNodeOutput', ['hello world'], ['hello world']],
			['helpers.assertBinaryData', [0, 'propertyName'], [0, 'propertyName']],
			['helpers.getBinaryDataBuffer', [0, 'propertyName'], [0, 'propertyName']],
			[
				'helpers.prepareBinaryData',
				[Buffer.from('data').toJSON(), 'filename', 'mimetype'],
				[Buffer.from('data'), 'filename', 'mimetype'],
			],
			[
				'helpers.setBinaryDataBuffer',
				[{ data: '123' }, Buffer.from('data').toJSON()],
				[{ data: '123' }, Buffer.from('data')],
			],
			[
				'helpers.binaryToString',
				[Buffer.from('data').toJSON(), 'utf8'],
				[Buffer.from('data'), 'utf8'],
			],
			['helpers.httpRequest', [{ url: 'http://localhost' }], [{ url: 'http://localhost' }]],
			['helpers.request', [{ url: 'http://localhost' }], [{ url: 'http://localhost' }]],
		])('should handle %s rpc call', async (methodName, args, expectedArgs) => {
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
			expect(get(executeFunctions, methodName.split('.'))).toHaveBeenCalledWith(...expectedArgs);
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

		it('converts serialized buffers nested in arguments into buffers', async () => {
			const mockHttpRequest = vi.fn().mockResolvedValue(undefined);
			const mockTask = mock<Task>({
				taskId: 'taskId',
				data: { executeFunctions: { helpers: { httpRequest: mockHttpRequest } } },
			});
			instance.tasks.set('taskId', mockTask);

			const serialized = { type: 'Buffer', base64: Buffer.from('data').toString('base64') };
			const argument = {
				url: 'http://localhost',
				body: serialized,
				formData: { file: { value: serialized, options: { filename: 'a.bin' } } },
				list: [serialized],
			};

			await instance.handleRpc('taskId', 'callId', 'helpers.httpRequest', [argument]);

			const passed = mockHttpRequest.mock.calls[0][0] as typeof argument;
			expect(Buffer.isBuffer(passed.body)).toBe(true);
			expect(passed.body).toEqual(Buffer.from('data'));
			expect(Buffer.isBuffer(passed.formData.file.value)).toBe(true);
			expect(Buffer.isBuffer(passed.list[0])).toBe(true);

			// the caller's data is not mutated
			expect(argument.body).toEqual(serialized);
		});

		it('sends buffers nested in a return value as base64', async () => {
			const body = Buffer.from([0, 255, 128, 10]);
			const mockTask = mock<Task>({
				taskId: 'taskId',
				data: {
					executeFunctions: {
						helpers: {
							httpRequest: vi.fn().mockResolvedValue({
								statusCode: 200,
								headers: { 'content-type': 'application/octet-stream' },
								body: { data: body, list: [body] },
							}),
						},
					},
				},
			});
			instance.tasks.set('taskId', mockTask);

			await instance.handleRpc('taskId', 'callId', 'helpers.httpRequest', [
				{ url: 'http://localhost', encoding: 'arraybuffer', returnFullResponse: true },
			]);

			expect(instance.sentMessages).toEqual([
				{
					type: 'requester:rpcresponse',
					taskId: 'taskId',
					callId: 'callId',
					status: 'success',
					data: {
						statusCode: 200,
						headers: { 'content-type': 'application/octet-stream' },
						body: {
							data: { type: 'Buffer', base64: body.toString('base64') },
							list: [{ type: 'Buffer', base64: body.toString('base64') }],
						},
					},
				},
			]);
		});

		it('sends a readable error when a buffer nested in the return value cannot be encoded', async () => {
			const buffer = Buffer.from('data');
			vi.spyOn(buffer, 'toString').mockImplementation(() => {
				throw new Error('Cannot create a string longer than 0x1fffffe8 characters');
			});
			const mockTask = mock<Task>({
				taskId: 'taskId',
				data: {
					executeFunctions: {
						helpers: { httpRequest: vi.fn().mockResolvedValue({ body: buffer }) },
					},
				},
			});
			instance.tasks.set('taskId', mockTask);

			await instance.handleRpc('taskId', 'callId', 'helpers.httpRequest', [
				{ url: 'http://localhost' },
			]);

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
});
