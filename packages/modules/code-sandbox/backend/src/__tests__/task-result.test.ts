import {
	CODE_TASK_CONTRACT_VERSION,
	InvalidCodeTaskFileError,
	type CodeTaskResult,
} from '@n8n/code-task-contract';
import { WrappedExecutionError } from '@n8n/errors';
import type { CodeTaskDoneEvent } from '@n8n/sandbox-client';
import { toResult } from '@n8n/utils/result';
import { InvalidExecutionMetadataError } from 'n8n-core';
import { createRunExecutionData, type Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	applyTaskResult,
	CodeTaskResultTooLargeError,
	MAX_INLINE_RESULT_BYTES,
	readTaskResult,
} from '../task-result';

const success: CodeTaskResult = {
	version: CODE_TASK_CONTRACT_VERSION,
	status: 'success',
	result: [{ json: { id: 1 } }],
	console: { entries: [] },
};

const done: CodeTaskDoneEvent = {
	type: 'done',
	taskId: 't1',
	result: success,
	outputs: [{ path: 'result.json', size: 120 }],
};

describe('readTaskResult', () => {
	it('returns the inline result', () => {
		expect(readTaskResult(done)).toEqual(success);
	});

	it.each([null, undefined])(
		'fails with the file size when a large inline result is %s',
		(result) => {
			const size = MAX_INLINE_RESULT_BYTES + 1;
			const large = { ...done, result, outputs: [{ path: 'result.json', size }] };

			const parsed = toResult(() => readTaskResult(large));

			expect(parsed).toEqual({
				ok: false,
				error: expect.any(CodeTaskResultTooLargeError),
			});
			expect(parsed).toHaveProperty('error.extra', {
				sizeBytes: size,
				maxBytes: MAX_INLINE_RESULT_BYTES,
			});
		},
	);

	it.each([120, MAX_INLINE_RESULT_BYTES])(
		'fails with an invalid file when the sandbox left a result of %i bytes out of the event',
		(size) => {
			const missing = { ...done, result: null, outputs: [{ path: 'result.json', size }] };

			expect(() => readTaskResult(missing)).toThrow(InvalidCodeTaskFileError);
		},
	);

	it('fails when the task has no inline result and no list of outputs', () => {
		const noOutputs = { ...done, result: null, outputs: null } as unknown as CodeTaskDoneEvent;

		expect(() => readTaskResult(noOutputs)).toThrow('The task has no result file.');
	});

	it('fails when the task has no inline result and no result file', () => {
		const empty = {
			...done,
			result: null,
			outputs: [{ path: 'other.bin', size: MAX_INLINE_RESULT_BYTES + 1 }],
		};

		expect(() => readTaskResult(empty)).toThrow(InvalidCodeTaskFileError);
	});

	it.each([
		['another version', { ...success, version: CODE_TASK_CONTRACT_VERSION + 1 }],
		['no console', { version: CODE_TASK_CONTRACT_VERSION, status: 'success', result: [] }],
		['an unknown status', { ...success, status: 'pending' }],
	])('fails when the inline result has %s', (_, result) => {
		expect(() => readTaskResult({ ...done, result })).toThrow(InvalidCodeTaskFileError);
	});
});

describe('applyTaskResult', () => {
	const newTarget = () => ({
		runExecutionData: createRunExecutionData(),
		workflow: mock<Workflow>(),
	});

	it('returns what the code returned', () => {
		expect(applyTaskResult(success, newTarget())).toEqual({ ok: true, result: success.result });
	});

	it('writes the custom data to the execution and keeps the other custom data', () => {
		const target = newTarget();
		target.runExecutionData.resultData.metadata = { before: 'kept', orderId: 'old' };

		applyTaskResult({ ...success, customData: { orderId: '42' } }, target);

		expect(target.runExecutionData.resultData.metadata).toEqual({ before: 'kept', orderId: '42' });
	});

	it.each([{ global: { lastId: 7 } }, {}])(
		'replaces the static data of the workflow with %j',
		(staticData) => {
			const target = newTarget();

			applyTaskResult({ ...success, staticData }, target);

			expect(target.workflow.overrideStaticData).toHaveBeenCalledExactlyOnceWith(staticData);
		},
	);

	it('leaves the execution as it is when the result has no custom data and no static data', () => {
		const target = newTarget();

		applyTaskResult(success, target);

		expect(target.runExecutionData.resultData.metadata).toBeUndefined();
		expect(target.workflow.overrideStaticData).not.toHaveBeenCalled();
	});

	it('returns the user error of a failed task and changes nothing', () => {
		const target = newTarget();
		target.runExecutionData.resultData.metadata = { before: 'kept' };
		const failed: CodeTaskResult = {
			version: CODE_TASK_CONTRACT_VERSION,
			status: 'error',
			error: { message: 'x is not defined [line 2]', lineNumber: 2 },
			console: { entries: [] },
		};

		const applied = applyTaskResult(failed, target);

		expect(applied.ok).toBe(false);
		expect(applied).toHaveProperty('error', expect.any(WrappedExecutionError));
		expect(applied).toHaveProperty('error.message', 'x is not defined [line 2]');
		expect(applied).toHaveProperty('error.lineNumber', 2);
		expect(target.runExecutionData.resultData.metadata).toEqual({ before: 'kept' });
		expect(target.workflow.overrideStaticData).not.toHaveBeenCalled();
	});

	it('rejects custom data with a key that the execution cannot store', () => {
		const target = newTarget();

		expect(() =>
			applyTaskResult({ ...success, customData: { 'not valid!': '1' } }, target),
		).toThrow(InvalidExecutionMetadataError);
		expect(target.runExecutionData.resultData.metadata).toEqual({});
	});

	it('replaces the static data also when the custom data is rejected', () => {
		const target = newTarget();
		const staticData = { global: { lastId: 7 } };

		expect(() =>
			applyTaskResult({ ...success, staticData, customData: { 'not valid!': '1' } }, target),
		).toThrow(InvalidExecutionMetadataError);
		expect(target.workflow.overrideStaticData).toHaveBeenCalledExactlyOnceWith(staticData);
	});

	it('keeps valid custom data when another entry is rejected', () => {
		const target = newTarget();
		target.runExecutionData.resultData.metadata = { before: 'kept' };

		expect(() =>
			applyTaskResult(
				{ ...success, customData: { first: '1', 'not valid!': '2', last: '3' } },
				target,
			),
		).toThrow(InvalidExecutionMetadataError);
		expect(target.runExecutionData.resultData.metadata).toEqual({
			before: 'kept',
			first: '1',
			last: '3',
		});
	});
});
