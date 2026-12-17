import { mockLogger } from '@n8n/backend-test-utils';
import { CODE_TASK_CONTRACT_VERSION, type CodeTaskResult } from '@n8n/code-task-contract';
import type { CodeSandboxConfig } from '@n8n/config';
import {
	SandboxClient,
	SandboxServiceError,
	type CodeTaskDoneEvent,
	type CodeTaskEvent,
} from '@n8n/sandbox-client';
import { Readable } from 'node:stream';
import type { MockInstance } from 'vitest';

import { CodeSandboxClient } from '../code-sandbox-client';
import { CodeTaskOutcomeUnknownError } from '../task-outcome';
import { CodeTaskOutputDownloadError } from '../task-output-download';
import { MAX_INLINE_RESULT_BYTES } from '../task-result';

describe('CodeSandboxClient deletes', () => {
	const config = { url: 'http://sandbox', apiKey: 'key' } as CodeSandboxConfig;

	afterEach(() => vi.restoreAllMocks());

	it('deletes a code sandbox by id', async () => {
		const deleteCodeSandbox = vi
			.spyOn(SandboxClient.prototype, 'deleteCodeSandbox')
			.mockResolvedValue();

		await new CodeSandboxClient(config, mockLogger()).deleteSandbox('sbx');

		expect(deleteCodeSandbox).toHaveBeenCalledExactlyOnceWith('sbx');
	});

	it('deletes the code sandboxes of a name', async () => {
		const deleteCodeSandboxByName = vi
			.spyOn(SandboxClient.prototype, 'deleteCodeSandboxByName')
			.mockResolvedValue();

		await new CodeSandboxClient(config, mockLogger()).deleteSandboxesByName('scope-1');

		expect(deleteCodeSandboxByName).toHaveBeenCalledExactlyOnceWith('scope-1');
	});

	it('passes on a failed delete', async () => {
		const badGateway = new SandboxServiceError('runner did not delete the sandbox', 502);
		vi.spyOn(SandboxClient.prototype, 'deleteCodeSandbox').mockRejectedValue(badGateway);
		vi.spyOn(SandboxClient.prototype, 'deleteCodeSandboxByName').mockRejectedValue(badGateway);
		const client = new CodeSandboxClient(config, mockLogger());

		await expect(client.deleteSandbox('sbx')).rejects.toBe(badGateway);
		await expect(client.deleteSandboxesByName('scope-1')).rejects.toBe(badGateway);
	});
});

describe('CodeSandboxClient.deleteGroup', () => {
	const config = { url: 'http://sandbox', apiKey: 'key' } as CodeSandboxConfig;

	afterEach(() => vi.restoreAllMocks());

	it('deletes the code sandboxes of the group, with the grace period and the signal', async () => {
		const deleteCodeSandboxGroup = vi
			.spyOn(SandboxClient.prototype, 'deleteCodeSandboxGroup')
			.mockResolvedValue();
		const { signal } = new AbortController();

		await new CodeSandboxClient(config, mockLogger()).deleteGroup('g1', 150, signal);

		expect(deleteCodeSandboxGroup).toHaveBeenCalledExactlyOnceWith('g1', {
			gracePeriodSeconds: 150,
			signal,
		});
	});

	it('passes on a failed delete', async () => {
		const aborted = new SandboxServiceError('Request aborted', 0);
		vi.spyOn(SandboxClient.prototype, 'deleteCodeSandboxGroup').mockRejectedValue(aborted);
		const client = new CodeSandboxClient(config, mockLogger());

		await expect(client.deleteGroup('g1', 0, AbortSignal.abort())).rejects.toBe(aborted);
	});
});

describe('CodeSandboxClient.runTask', () => {
	const config = {
		url: 'http://sandbox',
		apiKey: 'key',
		taskTimeoutSeconds: 120,
	} as CodeSandboxConfig;
	const taskInput = Buffer.from('{}');

	afterEach(() => vi.restoreAllMocks());

	const success: CodeTaskResult = {
		version: CODE_TASK_CONTRACT_VERSION,
		status: 'success',
		result: [{ json: { id: 1 } }],
		console: { entries: [] },
	};
	const content = Buffer.from(JSON.stringify(success));
	const inlineDone: CodeTaskDoneEvent = {
		type: 'done',
		taskId: 't1',
		result: success,
		outputs: [{ path: 'result.json', size: content.length }],
	};
	const largeDone: CodeTaskDoneEvent = {
		type: 'done',
		taskId: 't1',
		result: null,
		outputs: [{ path: 'result.json', size: MAX_INLINE_RESULT_BYTES + 1 }],
	};
	const largeContent = Buffer.from(
		JSON.stringify({ ...success, result: [{ json: { text: 'x' } }] }).padEnd(
			MAX_INLINE_RESULT_BYTES + 1,
		),
	);

	let logger: ReturnType<typeof mockLogger>;
	let downloadCodeTaskOutput: MockInstance<SandboxClient['downloadCodeTaskOutput']>;
	let deleteCodeTaskOutputs: MockInstance<SandboxClient['deleteCodeTaskOutputs']>;

	function mockTaskEvents(...taskEvents: CodeTaskEvent[]) {
		async function* events(): AsyncGenerator<CodeTaskEvent, void, undefined> {
			yield* taskEvents;
		}
		return vi.spyOn(SandboxClient.prototype, 'runCodeTask').mockResolvedValue(events());
	}

	/** Mocks a download that sends no data, and that fails with `aborted` when its signal aborts. */
	function mockStalledDownload(aborted: Error) {
		downloadCodeTaskOutput.mockImplementation(async (_sandboxId, _taskId, _path, options) => {
			const stalled = new Readable({ read: () => {} });
			options?.signal?.addEventListener('abort', () => stalled.destroy(aborted));
			return stalled;
		});
	}

	beforeEach(() => {
		logger = mockLogger();
		downloadCodeTaskOutput = vi
			.spyOn(SandboxClient.prototype, 'downloadCodeTaskOutput')
			.mockImplementation(async () => Readable.from([largeContent]));
		deleteCodeTaskOutputs = vi
			.spyOn(SandboxClient.prototype, 'deleteCodeTaskOutputs')
			.mockResolvedValue();
	});

	it('asks the sandbox for the configured timeout and an inline result up to the max inline size', async () => {
		const runCodeTask = mockTaskEvents(inlineDone);

		await new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput);

		expect(runCodeTask).toHaveBeenCalledExactlyOnceWith(
			'sbx',
			expect.objectContaining({
				spec: { taskId: 't1', timeoutMs: 120_000, inlineResultMaxBytes: 1024 * 1024 },
			}),
		);
	});

	it('returns the inline result of a finished task without a download, and deletes the outputs', async () => {
		mockTaskEvents(inlineDone);

		const outcome = await new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput);

		expect(outcome).toEqual({ type: 'done', result: success });
		expect(downloadCodeTaskOutput).not.toHaveBeenCalled();
		expect(deleteCodeTaskOutputs).toHaveBeenCalledExactlyOnceWith('sbx', 't1');
	});

	it('downloads a result that is not inline, then deletes the outputs', async () => {
		mockTaskEvents(largeDone);

		const outcome = await new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput);

		expect(outcome).toEqual({
			type: 'done',
			result: { ...success, result: [{ json: { text: 'x' } }] },
		});
		expect(downloadCodeTaskOutput).toHaveBeenCalledExactlyOnceWith('sbx', 't1', 'result.json', {
			signal: expect.any(AbortSignal),
		});
		expect(deleteCodeTaskOutputs).toHaveBeenCalledExactlyOnceWith('sbx', 't1');
		expect(downloadCodeTaskOutput.mock.invocationCallOrder[0]).toBeLessThan(
			deleteCodeTaskOutputs.mock.invocationCallOrder[0],
		);
	});

	it('aborts the download and passes on the abort error when n8n cancels during the download', async () => {
		mockTaskEvents(largeDone);
		const controller = new AbortController();
		const aborted = new SandboxServiceError('Request aborted', 0);
		mockStalledDownload(aborted);

		const run = new CodeSandboxClient(config, logger)
			.runTask('sbx', 't1', taskInput, controller.signal)
			.catch((e: unknown) => e);
		await vi.waitFor(() => expect(downloadCodeTaskOutput).toHaveBeenCalled());
		controller.abort();

		expect(await run).toBe(aborted);
	});

	it.each([
		['with a cancel signal', new AbortController().signal],
		['without a cancel signal', undefined],
	])('fails when a download %s does not end in 60 seconds', async (_, signal) => {
		mockTaskEvents(largeDone);
		const timeout = new AbortController();
		const timeoutOf = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
		const aborted = new SandboxServiceError('Request aborted', 0);
		mockStalledDownload(aborted);

		const run = new CodeSandboxClient(config, logger)
			.runTask('sbx', 't1', taskInput, signal)
			.catch((e: unknown) => e);
		await vi.waitFor(() => expect(downloadCodeTaskOutput).toHaveBeenCalled());
		timeout.abort();
		const error: unknown = await run;

		expect(timeoutOf).toHaveBeenCalledExactlyOnceWith(60_000);
		expect(error).toBeInstanceOf(CodeTaskOutputDownloadError);
		expect(error).toHaveProperty('cause', aborted);
		expect(deleteCodeTaskOutputs).toHaveBeenCalledExactlyOnceWith('sbx', 't1');
	});

	it('returns the outcome before the delete of the outputs ends', async () => {
		mockTaskEvents(inlineDone);
		deleteCodeTaskOutputs.mockReturnValue(new Promise(() => {}));

		await expect(
			new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput),
		).resolves.toEqual({ type: 'done', result: success });
	});

	it('logs a failed delete of the outputs and returns the outcome', async () => {
		mockTaskEvents(inlineDone);
		const badGateway = new SandboxServiceError('bad gateway', 502);
		deleteCodeTaskOutputs.mockRejectedValue(badGateway);

		const outcome = await new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput);

		expect(outcome).toEqual({ type: 'done', result: success });
		await vi.waitFor(() =>
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to delete the outputs of a code task',
				{ sandboxId: 'sbx', taskId: 't1', error: badGateway },
			),
		);
	});

	it('deletes nothing when a finished task has no outputs', async () => {
		mockTaskEvents({ ...inlineDone, outputs: [] });

		await new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput);

		expect(deleteCodeTaskOutputs).not.toHaveBeenCalled();
	});

	it('returns the outcome and deletes nothing when a finished task has no list of outputs', async () => {
		mockTaskEvents({ ...inlineDone, outputs: null } as unknown as CodeTaskDoneEvent);
		const onUnhandledRejection = vi.fn();
		process.once('unhandledRejection', onUnhandledRejection);

		const outcome = await new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput);
		await new Promise((resolve) => setImmediate(resolve));
		process.off('unhandledRejection', onUnhandledRejection);

		expect(outcome).toEqual({ type: 'done', result: success });
		expect(onUnhandledRejection).not.toHaveBeenCalled();
		expect(deleteCodeTaskOutputs).not.toHaveBeenCalled();
	});

	it('returns the error event of a failed task, and deletes nothing', async () => {
		const failure: CodeTaskEvent = {
			type: 'error',
			taskId: 't1',
			code: 'crashed',
			message: 'out of memory',
		};
		mockTaskEvents(failure);

		await expect(
			new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput),
		).resolves.toBe(failure);
		expect(deleteCodeTaskOutputs).not.toHaveBeenCalled();
	});

	it.each([404, 410, 429, 502])(
		'hides status %i of a failed download, and deletes the outputs',
		async (status) => {
			mockTaskEvents(largeDone);
			const failure = new SandboxServiceError('download failed', status);
			downloadCodeTaskOutput.mockRejectedValue(failure);

			const error: unknown = await new CodeSandboxClient(config, logger)
				.runTask('sbx', 't1', taskInput)
				.catch((e: unknown) => e);

			expect(error).toBeInstanceOf(CodeTaskOutputDownloadError);
			expect(error).toHaveProperty('cause', failure);
			expect(deleteCodeTaskOutputs).toHaveBeenCalledExactlyOnceWith('sbx', 't1');
		},
	);

	it('fails when the download has more bytes than the sandbox reported', async () => {
		mockTaskEvents(largeDone);
		downloadCodeTaskOutput.mockImplementation(async () =>
			Readable.from([largeContent, Buffer.from(' ')]),
		);

		await expect(
			new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput),
		).rejects.toThrow(CodeTaskOutputDownloadError);
	});

	it('deletes the outputs when the result of a finished task is not valid', async () => {
		mockTaskEvents({ ...inlineDone, result: { status: 'success' } });

		await expect(
			new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput),
		).rejects.toThrow('Invalid code task result file');
		expect(deleteCodeTaskOutputs).toHaveBeenCalledExactlyOnceWith('sbx', 't1');
	});

	it('fails with an unknown outcome when the request gets no response', async () => {
		const lost = new SandboxServiceError('socket hang up', 0);
		vi.spyOn(SandboxClient.prototype, 'runCodeTask').mockRejectedValue(lost);

		const error: unknown = await new CodeSandboxClient(config, mockLogger())
			.runTask('sbx', 't1', taskInput)
			.catch((e: unknown) => e);

		expect(error).toBeInstanceOf(CodeTaskOutcomeUnknownError);
		expect(error).toHaveProperty('cause', lost);
	});

	it('passes on a response error, because the sandbox did not run the task', async () => {
		const full = new SandboxServiceError('sandbox is full', 429);
		vi.spyOn(SandboxClient.prototype, 'runCodeTask').mockRejectedValue(full);

		await expect(
			new CodeSandboxClient(config, mockLogger()).runTask('sbx', 't1', taskInput),
		).rejects.toBe(full);
	});
});
