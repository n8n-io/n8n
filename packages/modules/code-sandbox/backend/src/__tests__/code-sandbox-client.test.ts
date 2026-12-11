import { mockLogger } from '@n8n/backend-test-utils';
import { CODE_TASK_CONTRACT_VERSION, type CodeTaskResult } from '@n8n/code-task-contract';
import type { CodeSandboxConfig } from '@n8n/config';
import {
	SandboxClient,
	SandboxServiceError,
	type CodeTaskDoneEvent,
	type CodeTaskEvent,
} from '@n8n/sandbox-client';
import type { MockInstance } from 'vitest';

import { CodeSandboxClient } from '../code-sandbox-client';
import { CodeTaskOutcomeUnknownError } from '../task-outcome';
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
	let logger: ReturnType<typeof mockLogger>;
	let deleteCodeTaskOutputs: MockInstance<SandboxClient['deleteCodeTaskOutputs']>;

	function mockTaskEvents(...taskEvents: CodeTaskEvent[]) {
		async function* events(): AsyncGenerator<CodeTaskEvent, void, undefined> {
			yield* taskEvents;
		}
		return vi.spyOn(SandboxClient.prototype, 'runCodeTask').mockResolvedValue(events());
	}

	beforeEach(() => {
		logger = mockLogger();
		deleteCodeTaskOutputs = vi
			.spyOn(SandboxClient.prototype, 'deleteCodeTaskOutputs')
			.mockResolvedValue();
	});

	it('asks the sandbox for the configured timeout and an inline result up to the max size that n8n reads', async () => {
		const runCodeTask = mockTaskEvents(inlineDone);

		await new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput);

		expect(runCodeTask).toHaveBeenCalledExactlyOnceWith(
			'sbx',
			expect.objectContaining({
				spec: { taskId: 't1', timeoutMs: 120_000, inlineResultMaxBytes: MAX_INLINE_RESULT_BYTES },
			}),
		);
	});

	it('returns the inline result of a finished task, and deletes the outputs', async () => {
		mockTaskEvents(inlineDone);

		const outcome = await new CodeSandboxClient(config, logger).runTask('sbx', 't1', taskInput);

		expect(outcome).toEqual({ type: 'done', result: success });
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
