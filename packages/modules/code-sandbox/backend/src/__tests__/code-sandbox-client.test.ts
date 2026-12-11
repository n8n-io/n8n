import type { CodeSandboxConfig } from '@n8n/config';
import { SandboxClient, SandboxServiceError, type CodeTaskEvent } from '@n8n/sandbox-client';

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

	it('asks the sandbox for the configured timeout and an inline result up to the max size that n8n reads', async () => {
		const done: CodeTaskEvent = { type: 'done', taskId: 't1', result: null, outputs: [] };
		async function* events(): AsyncGenerator<CodeTaskEvent, void, undefined> {
			yield done;
		}
		const runCodeTask = vi
			.spyOn(SandboxClient.prototype, 'runCodeTask')
			.mockResolvedValue(events());

		await new CodeSandboxClient(config).runTask('sbx', 't1', taskInput);

		expect(runCodeTask).toHaveBeenCalledExactlyOnceWith(
			'sbx',
			expect.objectContaining({
				spec: { taskId: 't1', timeoutMs: 120_000, inlineResultMaxBytes: MAX_INLINE_RESULT_BYTES },
			}),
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
