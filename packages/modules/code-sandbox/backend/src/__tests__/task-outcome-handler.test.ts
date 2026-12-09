import type { CodeTaskRequest } from '@n8n/backend-services';
import {
	CODE_TASK_CONTRACT_VERSION,
	InvalidCodeTaskFileError,
	type CodeTaskResult,
} from '@n8n/code-task-contract';
import { WrappedExecutionError } from '@n8n/errors';
import type { CodeTaskDoneEvent, CodeTaskErrorEvent } from '@n8n/sandbox-client';
import { createRunExecutionData, type Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { CodeSandboxCrashedError } from '../task-error';
import { handleTaskOutcome } from '../task-outcome-handler';

const entries = [["'hello'"], ["'count'", '2']];

const success: CodeTaskResult = {
	version: CODE_TASK_CONTRACT_VERSION,
	status: 'success',
	result: [{ json: { id: 1 } }],
	console: { entries },
};

const done: CodeTaskDoneEvent = {
	type: 'done',
	taskId: 't1',
	result: success,
	outputs: [{ path: 'result.json', size: 120 }],
};

const failure: CodeTaskErrorEvent = {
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
};

describe('handleTaskOutcome', () => {
	let logNodeOutput: ReturnType<typeof vi.fn>;
	let workflow: ReturnType<typeof mock<Workflow>>;
	let request: CodeTaskRequest;

	beforeEach(() => {
		logNodeOutput = vi.fn();
		workflow = mock<Workflow>();
		request = {
			executeFunctions: { logNodeOutput },
			runExecutionData: createRunExecutionData(),
			workflow,
		} as unknown as CodeTaskRequest;
	});

	it('returns what the code of a finished task returned', () => {
		expect(handleTaskOutcome(done, request)).toEqual({ ok: true, result: success.result });
	});

	it('writes the console entries of a finished task to the node console', () => {
		handleTaskOutcome(done, request);

		expect(logNodeOutput.mock.calls).toEqual(entries);
	});

	it('writes the static data of a finished task to the execution', () => {
		const staticData = { counter: 1 };

		handleTaskOutcome({ ...done, result: { ...success, staticData } }, request);

		expect(workflow.overrideStaticData).toHaveBeenCalledExactlyOnceWith(staticData);
	});

	it('fails and writes nothing when the result of a finished task is not valid', () => {
		const invalid = { ...done, result: { console: { entries } } };

		expect(() => handleTaskOutcome(invalid, request)).toThrow(InvalidCodeTaskFileError);
		expect(logNodeOutput).not.toHaveBeenCalled();
	});

	it('returns the error of a failed task', () => {
		expect(handleTaskOutcome(failure, request)).toEqual({
			ok: false,
			error: expect.any(WrappedExecutionError),
		});
	});

	it('writes the console entries of a failed task to the node console', () => {
		handleTaskOutcome(failure, request);

		expect(logNodeOutput.mock.calls).toEqual(entries);
	});

	it('returns the error and writes nothing when a failed task has no result', () => {
		const crashed: CodeTaskErrorEvent = {
			type: 'error',
			taskId: 't1',
			code: 'crashed',
			message: 'out of memory',
		};

		expect(handleTaskOutcome(crashed, request)).toEqual({
			ok: false,
			error: expect.any(CodeSandboxCrashedError),
		});
		expect(logNodeOutput).not.toHaveBeenCalled();
	});
});
