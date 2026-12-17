import { setN8nVersion } from '@n8n/backend-common';
import type { CodeTaskRequest } from '@n8n/backend-services';
import { CODE_TASK_CONTRACT_VERSION, type CodeTaskResult } from '@n8n/code-task-contract';
import { UserError, WrappedExecutionError } from '@n8n/errors';
import { SandboxServiceError, type CodeTaskErrorEvent } from '@n8n/sandbox-client';
import { createRunExecutionData, type IExecuteFunctions, type Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { CodeSandboxBackend } from '../code-sandbox-backend';
import type { ScopeClient } from '../scope-client';
import { buildTaskInput } from '../task-builder';
import { CodeSandboxUnavailableError } from '../task-error';
import type { CodeTaskDone } from '../task-outcome';

vi.mock('../task-builder');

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
		backend = new CodeSandboxBackend(scopeClient);
	});

	it('returns what the code returned', async () => {
		await expect(backend.runTask(newRequest())).resolves.toEqual({
			ok: true,
			result: success.result,
		});
	});

	it('runs the task in the scope of the execution, with the cancel signal', async () => {
		const { signal } = new AbortController();

		await backend.runTask(newRequest(signal));

		expect(scopeClient.runTask).toHaveBeenCalledExactlyOnceWith(
			{ value: 'e:42', singleUse: false, executionId: '42' },
			{ runtime: 'n8n-js', runtimeVersion: '2.42.0', maxConcurrency: 2, memoryMb: 512 },
			{ taskId: expect.any(String), taskInput, signal },
		);
	});

	it('runs the task of a globally unique execution id in a scope that says so', async () => {
		await backend.runTask({ ...newRequest(), hasGloballyUniqueExecutionId: true });

		expect(scopeClient.runTask.mock.calls[0][0]).toEqual({
			value: 'e:42',
			singleUse: false,
			executionId: '42',
			hasGloballyUniqueExecutionId: true,
		});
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
	});

	it.each(['javascript', 'python'])('reports %s as available', (taskType) => {
		expect(backend.getStatus(taskType)).toEqual({ available: true });
	});
});
