import { setN8nVersion } from '@n8n/backend-common';
import { EventService, type CodeTaskRequest } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import { CodeSandboxConfig } from '@n8n/config';
import { CODE_TASK_CONTRACT_VERSION, type CodeTaskResult } from '@n8n/code-task-contract';
import { UserError, WrappedExecutionError } from '@n8n/errors';
import {
	SandboxClient,
	SandboxServiceError,
	type CodeTaskEvent,
	type CodeTaskErrorEvent,
} from '@n8n/sandbox-client';
import { createRunExecutionData, type IExecuteFunctions, type Workflow } from 'n8n-workflow';
import { setTimeout as sleep } from 'node:timers/promises';
import { mock } from 'vitest-mock-extended';

import { CodeSandboxBackend } from '../code-sandbox-backend';
import { CodeSandboxClient } from '../code-sandbox-client';
import { ScopeClient } from '../scope-client';
import { buildTaskInput } from '../task-builder';
import { CodeSandboxUnavailableError } from '../task-error';
import type { CodeTaskDone } from '../task-outcome';

vi.mock('../task-builder');
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));

describe('CodeSandboxBackend', () => {
	const taskInput = Buffer.from('{}');
	const success: CodeTaskResult = {
		version: CODE_TASK_CONTRACT_VERSION,
		status: 'success',
		result: [{ json: { id: 1 } }],
		console: { entries: [] },
	};
	const done: CodeTaskDone = { type: 'done', result: success };

	let scopeClient: ReturnType<typeof mock<ScopeClient>>;
	let backend: CodeSandboxBackend;
	let events: EventService;
	const finished = vi.fn();

	function newRequest(signal?: AbortSignal) {
		const executeFunctions = mock<IExecuteFunctions>();
		executeFunctions.getExecutionCancelSignal.mockReturnValue(signal);

		return {
			additionalData: { executionId: '42' },
			mode: 'webhook',
			executeFunctions,
			runExecutionData: createRunExecutionData(),
			workflow: mock<Workflow>(),
		} as unknown as CodeTaskRequest;
	}

	beforeEach(() => {
		setN8nVersion('2.42.0');
		vi.mocked(buildTaskInput).mockReset().mockReturnValue(taskInput);
		scopeClient = mock<ScopeClient>();
		scopeClient.runTask.mockResolvedValue(done);
		events = new EventService();
		finished.mockClear();
		events.on('code-sandbox-task-finished', finished);
		backend = new CodeSandboxBackend(scopeClient, events);
	});

	it('returns what the code returned', async () => {
		await expect(backend.runTask(newRequest())).resolves.toEqual({
			ok: true,
			result: success.result,
		});
		expect(finished).toHaveBeenCalledExactlyOnceWith({
			outcome: 'success',
			retries: 0,
			durationMs: expect.any(Number),
			phasesMs: expect.objectContaining({ prepare: expect.any(Number) }),
		});
	});

	it('runs the task in the scope of the execution, with the cancel signal', async () => {
		const { signal } = new AbortController();

		await backend.runTask(newRequest(signal));

		expect(scopeClient.runTask).toHaveBeenCalledExactlyOnceWith(
			{ value: 'e:42', singleUse: false },
			{ runtime: 'n8n-js', runtimeVersion: '2.42.0', maxConcurrency: 2, memoryMb: 512 },
			expect.objectContaining({ taskId: expect.any(String), taskInput, signal }),
		);
	});

	it('writes the console entries of the task to the node console', async () => {
		const entries = [["'hello'"], ["'count'", '2']];
		scopeClient.runTask.mockResolvedValue({
			...done,
			result: { ...success, console: { entries } },
		});
		const request = newRequest();
		const logNodeOutput = vi.fn();
		Object.assign(request.executeFunctions, { logNodeOutput });

		await backend.runTask(request);

		expect(logNodeOutput.mock.calls).toEqual(entries);
	});

	it('writes the console entries of a failed task to the node console', async () => {
		const entries = [["'hello'"]];
		scopeClient.runTask.mockResolvedValue({
			type: 'error',
			taskId: 't1',
			code: 'user_error',
			message: 'boom',
			userError: { message: 'boom' },
			result: {
				version: CODE_TASK_CONTRACT_VERSION,
				status: 'error',
				error: { message: 'boom' },
				console: { entries },
			},
		});
		const request = newRequest();
		const logNodeOutput = vi.fn();
		Object.assign(request.executeFunctions, { logNodeOutput });

		await backend.runTask(request);

		expect(logNodeOutput.mock.calls).toEqual(entries);
	});

	it('returns the error of a failed task', async () => {
		const failure: CodeTaskErrorEvent = {
			type: 'error',
			taskId: 't1',
			code: 'user_error',
			message: 'boom',
			userError: { message: 'boom' },
		};
		scopeClient.runTask.mockResolvedValue(failure);

		await expect(backend.runTask(newRequest())).resolves.toEqual({
			ok: false,
			error: expect.any(WrappedExecutionError),
		});
		expect(finished).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ outcome: 'user_error', errorCode: 'user_error' }),
		);
	});

	it.each(['timeout', 'output_limit'] as const)('reports %s as a user error', async (code) => {
		scopeClient.runTask.mockResolvedValue({
			type: 'error',
			taskId: 't1',
			code,
			message: 'Limit exceeded',
		});

		await backend.runTask(newRequest());

		expect(finished).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ outcome: 'user_error', errorCode: code }),
		);
	});

	it('returns an unavailable error when the sandbox service fails', async () => {
		scopeClient.runTask.mockRejectedValue(new SandboxServiceError('bad gateway', 502));

		await expect(backend.runTask(newRequest())).resolves.toEqual({
			ok: false,
			error: expect.any(CodeSandboxUnavailableError),
		});
	});

	it('returns the error of a task input that it cannot build', async () => {
		const error = new UserError('The code sandbox cannot run python code yet');
		vi.mocked(buildTaskInput).mockImplementation(() => {
			throw error;
		});

		await expect(backend.runTask(newRequest())).resolves.toEqual({ ok: false, error });
		expect(scopeClient.runTask).not.toHaveBeenCalled();
		expect(finished).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ outcome: 'user_error', errorCode: 'user_error' }),
		);
	});

	describe('task measurements across attempts', () => {
		function useSandbox() {
			vi.useFakeTimers({ toFake: ['Date', 'performance'] });
			const logger = mockLogger();
			const config = new CodeSandboxConfig();
			config.url = 'http://sandbox';
			const client = new CodeSandboxClient(config, logger);
			backend = new CodeSandboxBackend(new ScopeClient(client, mock(), logger), events);
			vi.spyOn(SandboxClient.prototype, 'createCodeSandbox').mockImplementation(
				async ({ name }) => {
					vi.advanceTimersByTime(2);
					const limits = { maxConcurrency: 2, memoryMb: 512, idleTimeoutMs: 60_000 };
					return { id: 'sbx', name, created: true, state: 'ready', limits };
				},
			);
			return vi.spyOn(SandboxClient.prototype, 'runCodeTask');
		}

		afterEach(() => {
			vi.useRealTimers();
			vi.mocked(sleep).mockReset();
		});

		it('counts only actual retries when the deadline expires during backoff', async () => {
			useSandbox().mockRejectedValue(new SandboxServiceError('full', 429));
			vi.mocked(sleep).mockImplementation(async () => {
				vi.advanceTimersByTime(215);
				vi.setSystemTime(Date.now() + 31_000);
			});

			await backend.runTask(newRequest());

			expect(finished).toHaveBeenCalledExactlyOnceWith({
				outcome: 'system_error',
				errorCode: 'capacity_timeout',
				retries: 3,
				durationMs: 223,
				phasesMs: { prepare: 0, create: 8, send: 0, wait: 215 },
			});
		});

		it('excludes cancelled tasks from errors', async () => {
			useSandbox();
			await backend.runTask(newRequest(AbortSignal.abort()));
			expect(finished).toHaveBeenCalledExactlyOnceWith({
				outcome: 'cancelled',
				durationMs: 0,
				phasesMs: { prepare: 0 },
				retries: 0,
			});
		});

		it.each([
			['sandbox', { outcome: 'system_error', errorCode: 'cancelled' }],
			['n8n', { outcome: 'cancelled' }],
		] as const)('reports cancellation by %s without an outputs phase', async (source, expected) => {
			const controller = new AbortController();
			async function* stream(): AsyncGenerator<CodeTaskEvent> {
				yield { type: 'accepted', taskId: 't' };
				if (source === 'n8n') controller.abort();
				yield { type: 'error', taskId: 't', code: 'cancelled', message: 'cancelled' };
			}
			useSandbox().mockResolvedValue(stream());

			await backend.runTask(newRequest(controller.signal));

			expect(finished).toHaveBeenCalledExactlyOnceWith({
				...expected,
				durationMs: 2,
				phasesMs: { prepare: 0, create: 2, send: 0, run: 0 },
				retries: 0,
			});
		});

		it.each([
			[undefined, 'outcome_unknown'],
			[{ type: 'done', taskId: 't', result: null, outputs: [] }, 'output_error'],
			[{ type: 'error', taskId: 't', code: 'crashed', message: 'private' }, 'crashed'],
		] satisfies Array<[CodeTaskEvent | undefined, string]>)(
			'reports %s as %s',
			async (terminal, errorCode) => {
				async function* stream(): AsyncGenerator<CodeTaskEvent, void, undefined> {
					yield { type: 'accepted', taskId: 't' };
					if (terminal) yield terminal;
				}
				useSandbox().mockResolvedValue(stream());
				await backend.runTask(newRequest());
				expect(finished).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ outcome: 'system_error', errorCode }),
				);
			},
		);

		it('sums phases and only counts resubmissions after 429, not stale ID recovery', async () => {
			async function* stream(): AsyncGenerator<CodeTaskEvent, void, undefined> {
				vi.advanceTimersByTime(3);
				yield { type: 'accepted', taskId: 't' };
				vi.advanceTimersByTime(10);
				yield { type: 'done', taskId: 't', result: success, outputs: [] };
			}
			useSandbox()
				.mockImplementationOnce(async () => {
					vi.advanceTimersByTime(4);
					throw new SandboxServiceError('full', 429);
				})
				.mockRejectedValueOnce(new SandboxServiceError('gone', 410))
				.mockResolvedValue(stream());

			await backend.runTask(newRequest());

			expect(finished).toHaveBeenCalledExactlyOnceWith({
				outcome: 'success',
				durationMs: 23,
				retries: 1,
				phasesMs: { prepare: 0, create: 6, send: 7, run: 10, outputs: 0 },
			});
		});
	});

	it.each(['javascript', 'python'])('reports %s as available', (taskType) => {
		expect(backend.getStatus(taskType)).toEqual({ available: true });
	});
});
