import { CodeSandboxConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import {
	SandboxClient,
	SandboxServiceError,
	type CodeSandbox,
	type CodeTaskEvent,
	type CreateCodeSandboxOptions,
} from '@n8n/sandbox-client';

import { CodeTaskOutcomeUnknownError, readTaskOutcome, type CodeTaskOutcome } from './task-outcome';
import { MAX_INLINE_RESULT_BYTES } from './task-result';

@Service()
export class CodeSandboxClient {
	private readonly client: SandboxClient;

	private readonly taskTimeoutMs: number;

	constructor(config: CodeSandboxConfig) {
		this.client = new SandboxClient({ baseUrl: config.url, apiKey: config.apiKey });
		this.taskTimeoutMs = config.taskTimeoutSeconds * Time.seconds.toMilliseconds;
	}

	async getOrCreateSandbox(options: CreateCodeSandboxOptions): Promise<CodeSandbox> {
		return await this.client.createCodeSandbox(options);
	}

	/** Deletes the sandbox and stops its tasks. A sandbox that does not exist is a success. */
	async deleteSandbox(sandboxId: string): Promise<void> {
		await this.client.deleteCodeSandbox(sandboxId);
	}

	/** Deletes all sandboxes of the name, draining ones too, and stops their tasks. A name with no sandbox is a success. */
	async deleteSandboxesByName(name: string): Promise<void> {
		await this.client.deleteCodeSandboxByName(name);
	}

	async runTask(
		sandboxId: string,
		taskId: string,
		taskInput: Buffer,
		signal?: AbortSignal,
	): Promise<CodeTaskOutcome> {
		let events: AsyncIterable<CodeTaskEvent>;
		try {
			events = await this.client.runCodeTask(sandboxId, {
				spec: {
					taskId,
					timeoutMs: this.taskTimeoutMs,
					inlineResultMaxBytes: MAX_INLINE_RESULT_BYTES,
				},
				taskInput,
				signal,
			});
		} catch (error) {
			// With no response, the sandbox may have received and run the task
			if (error instanceof SandboxServiceError && error.status === 0 && !signal?.aborted) {
				throw new CodeTaskOutcomeUnknownError(error);
			}
			throw error;
		}

		return await readTaskOutcome(events, signal);
	}
}
