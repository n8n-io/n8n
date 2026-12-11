import { CODE_TASK_CONTRACT_VERSION, type CodeTaskResult } from '@n8n/code-task-contract';
import type { CodeSandboxConfig } from '@n8n/config';
import {
	SandboxClient,
	SandboxServiceError,
	type CodeTaskDoneEvent,
	type CodeTaskEvent,
} from '@n8n/sandbox-client';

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

		await new CodeSandboxClient(config).deleteSandbox('sbx');

		expect(deleteCodeSandbox).toHaveBeenCalledExactlyOnceWith('sbx');
	});

	it('deletes the code sandboxes of a name', async () => {
		const deleteCodeSandboxByName = vi
			.spyOn(SandboxClient.prototype, 'deleteCodeSandboxByName')
			.mockResolvedValue();

		await new CodeSandboxClient(config).deleteSandboxesByName('scope-1');

		expect(deleteCodeSandboxByName).toHaveBeenCalledExactlyOnceWith('scope-1');
	});

	it('passes on a failed delete', async () => {
		const badGateway = new SandboxServiceError('runner did not delete the sandbox', 502);
		vi.spyOn(SandboxClient.prototype, 'deleteCodeSandbox').mockRejectedValue(badGateway);
		vi.spyOn(SandboxClient.prototype, 'deleteCodeSandboxByName').mockRejectedValue(badGateway);
		const client = new CodeSandboxClient(config);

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

	function mockTaskEvents(...taskEvents: CodeTaskEvent[]) {
		async function* events(): AsyncGenerator<CodeTaskEvent, void, undefined> {
			yield* taskEvents;
		}
		return vi.spyOn(SandboxClient.prototype, 'runCodeTask').mockResolvedValue(events());
	}

	it('asks the sandbox for the configured timeout and an inline result up to the max size that n8n reads', async () => {
		const runCodeTask = mockTaskEvents(inlineDone);

		await new CodeSandboxClient(config).runTask('sbx', 't1', taskInput);

		expect(runCodeTask).toHaveBeenCalledExactlyOnceWith(
			'sbx',
			expect.objectContaining({
				spec: { taskId: 't1', timeoutMs: 120_000, inlineResultMaxBytes: MAX_INLINE_RESULT_BYTES },
			}),
		);
	});

	it('returns the inline result of a finished task', async () => {
		mockTaskEvents(inlineDone);

		const outcome = await new CodeSandboxClient(config).runTask('sbx', 't1', taskInput);

		expect(outcome).toEqual({ type: 'done', result: success });
	});

	it('returns the error event of a failed task', async () => {
		const failure: CodeTaskEvent = {
			type: 'error',
			taskId: 't1',
			code: 'crashed',
			message: 'out of memory',
		};
		mockTaskEvents(failure);

		await expect(new CodeSandboxClient(config).runTask('sbx', 't1', taskInput)).resolves.toBe(
			failure,
		);
	});

	it('fails when the result of a finished task is not valid', async () => {
		mockTaskEvents({ ...inlineDone, result: { status: 'success' } });

		await expect(new CodeSandboxClient(config).runTask('sbx', 't1', taskInput)).rejects.toThrow(
			'Invalid code task result file',
		);
	});

	it('fails with an unknown outcome when the request gets no response', async () => {
		const lost = new SandboxServiceError('socket hang up', 0);
		vi.spyOn(SandboxClient.prototype, 'runCodeTask').mockRejectedValue(lost);

		const error: unknown = await new CodeSandboxClient(config)
			.runTask('sbx', 't1', taskInput)
			.catch((e: unknown) => e);

		expect(error).toBeInstanceOf(CodeTaskOutcomeUnknownError);
		expect(error).toHaveProperty('cause', lost);
	});

	it('passes on a response error, because the sandbox did not run the task', async () => {
		const full = new SandboxServiceError('sandbox is full', 429);
		vi.spyOn(SandboxClient.prototype, 'runCodeTask').mockRejectedValue(full);

		await expect(new CodeSandboxClient(config).runTask('sbx', 't1', taskInput)).rejects.toBe(full);
	});
});
