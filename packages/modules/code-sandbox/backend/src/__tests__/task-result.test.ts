import {
	CODE_TASK_CONTRACT_VERSION,
	InvalidCodeTaskFileError,
	type CodeTaskResult,
} from '@n8n/code-task-contract';
import { WrappedExecutionError } from '@n8n/errors';
import type { CodeTaskDoneEvent } from '@n8n/sandbox-client';
import { InvalidExecutionMetadataError } from 'n8n-core';
import { createRunExecutionData, type Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	applyTaskResult,
	CodeTaskResultTooLargeError,
	MAX_INLINE_RESULT_BYTES,
	readTaskResult,
	type DownloadTaskOutput,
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
	const largeSize = MAX_INLINE_RESULT_BYTES + 1;
	const largeFile = { path: 'result.json', size: largeSize };
	const large: CodeTaskDoneEvent = { ...done, result: null, outputs: [largeFile] };
	const downloadOutput = vi.fn<DownloadTaskOutput>();

	beforeEach(() => {
		downloadOutput.mockReset().mockResolvedValue(Buffer.from(JSON.stringify(success)));
	});

	it('returns the inline result and downloads nothing', async () => {
		await expect(readTaskResult(done, downloadOutput)).resolves.toEqual(success);
		expect(downloadOutput).not.toHaveBeenCalled();
	});

	it.each([null, undefined])(
		'downloads the result file when a large inline result is %s',
		async (result) => {
			const otherFile = { path: 'bin/0', size: 7 };

			await expect(
				readTaskResult({ ...large, result, outputs: [otherFile, largeFile] }, downloadOutput),
			).resolves.toEqual(success);
			expect(downloadOutput).toHaveBeenCalledExactlyOnceWith(largeFile);
		},
	);

	it('downloads a result file of the max size', async () => {
		const maxFile = { path: 'result.json', size: 64 * 1024 * 1024 };

		await expect(readTaskResult({ ...large, outputs: [maxFile] }, downloadOutput)).resolves.toEqual(
			success,
		);
	});

	it('fails with the file size and downloads nothing when the result file is over the max size', async () => {
		const size = 64 * 1024 * 1024 + 1;
		const tooLarge = { ...large, outputs: [{ path: 'result.json', size }] };

		const error: unknown = await readTaskResult(tooLarge, downloadOutput).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(CodeTaskResultTooLargeError);
		expect(error).toHaveProperty('extra', { sizeBytes: size, maxBytes: 64 * 1024 * 1024 });
		expect(error).toHaveProperty(
			'description',
			'Return less data from the code. The max is 64 MiB.',
		);
		expect(downloadOutput).not.toHaveBeenCalled();
	});

	it.each([120, MAX_INLINE_RESULT_BYTES])(
		'fails and downloads nothing when the sandbox left a result of %i bytes out of the event',
		async (size) => {
			const missing = { ...done, result: null, outputs: [{ path: 'result.json', size }] };

			await expect(readTaskResult(missing, downloadOutput)).rejects.toThrow(
				'The task event has no inline result.',
			);
			expect(downloadOutput).not.toHaveBeenCalled();
		},
	);

	it.each([undefined, NaN, -1, 1.5, '2000000'])(
		'fails and downloads nothing when the result file has size %s',
		async (size) => {
			const noSize = { ...large, outputs: [{ path: 'result.json', size }] } as CodeTaskDoneEvent;

			await expect(readTaskResult(noSize, downloadOutput)).rejects.toThrow(
				'The result file has no valid size.',
			);
			expect(downloadOutput).not.toHaveBeenCalled();
		},
	);

	it('fails when the task has no inline result and no list of outputs', async () => {
		const noOutputs = { ...large, outputs: null } as unknown as CodeTaskDoneEvent;

		await expect(readTaskResult(noOutputs, downloadOutput)).rejects.toThrow(
			'The task has no result file.',
		);
	});

	it('fails when the task has no inline result and no result file', async () => {
		const empty = { ...large, outputs: [{ path: 'other.bin', size: largeSize }] };

		await expect(readTaskResult(empty, downloadOutput)).rejects.toThrow(
			'The task has no result file.',
		);
		expect(downloadOutput).not.toHaveBeenCalled();
	});

	it('fails when the downloaded result file is not JSON', async () => {
		downloadOutput.mockResolvedValue(Buffer.from('{"version":'));

		await expect(readTaskResult(large, downloadOutput)).rejects.toThrow(
			'The result file is not valid JSON.',
		);
	});

	it('fails when the downloaded result file has another version', async () => {
		const other = { ...success, version: CODE_TASK_CONTRACT_VERSION + 1 };
		downloadOutput.mockResolvedValue(Buffer.from(JSON.stringify(other)));

		await expect(readTaskResult(large, downloadOutput)).rejects.toThrow(InvalidCodeTaskFileError);
	});

	it('passes on a failed download', async () => {
		const failure = new Error('socket hang up');
		downloadOutput.mockRejectedValue(failure);

		await expect(readTaskResult(large, downloadOutput)).rejects.toBe(failure);
	});

	it.each([
		['another version', { ...success, version: CODE_TASK_CONTRACT_VERSION + 1 }],
		['no console', { version: CODE_TASK_CONTRACT_VERSION, status: 'success', result: [] }],
		['an unknown status', { ...success, status: 'pending' }],
	])('fails when the inline result has %s', async (_, result) => {
		await expect(readTaskResult({ ...done, result }, downloadOutput)).rejects.toThrow(
			InvalidCodeTaskFileError,
		);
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
