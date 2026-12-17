import { Logger } from '@n8n/backend-common';
import { CodeSandboxConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import {
	SandboxClient,
	SandboxServiceError,
	type CodeSandbox,
	type CodeTaskDoneEvent,
	type CodeTaskEvent,
	type CodeTaskOutput,
	type CreateCodeSandboxOptions,
} from '@n8n/sandbox-client';

import {
	CodeTaskOutcomeUnknownError,
	readTaskOutcome,
	type CodeTaskDone,
	type CodeTaskOutcome,
} from './task-outcome';
import { CodeTaskOutputDownloadError, readOutputContent } from './task-output-download';
import { MAX_INLINE_RESULT_BYTES, readTaskResult, taskOutputsOf } from './task-result';

/** The max time to download an output file. The sandbox client sets no time limit on a download. */
const OUTPUT_DOWNLOAD_TIMEOUT_MS = 60 * Time.seconds.toMilliseconds;

/** Returns a signal that aborts when `signal` aborts, or when the download timeout ends. */
function withDownloadTimeout(signal?: AbortSignal): AbortSignal {
	const timeout = AbortSignal.timeout(OUTPUT_DOWNLOAD_TIMEOUT_MS);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

@Service()
export class CodeSandboxClient {
	private readonly client: SandboxClient;

	private readonly taskTimeoutMs: number;

	constructor(
		config: CodeSandboxConfig,
		private readonly logger: Logger,
	) {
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

	/**
	 * Deletes all sandboxes of the group. With a grace period of 0, resolves when the service
	 * deleted them, which stops their tasks. Above 0, resolves when the service accepted the
	 * delete: the tasks that run get this time to finish, and the sandboxes take no new task.
	 * A group with no sandbox is a success. `signal` stops the request and its retries.
	 */
	async deleteGroup(group: string, gracePeriodSeconds: number, signal: AbortSignal): Promise<void> {
		await this.client.deleteCodeSandboxGroup(group, { gracePeriodSeconds, signal });
	}

	/**
	 * Runs the task and returns its outcome. A finished task has the valid content of its
	 * result file, and its outputs are deleted from the sandbox.
	 *
	 * @throws {CodeTaskOutcomeUnknownError} when the sandbox may have run the task, but sent no outcome
	 * @throws {CodeTaskOutputDownloadError} when the download of the result file fails
	 * @throws {CodeTaskResultTooLargeError} when the result file exceeds the download limit
	 * @throws {InvalidCodeTaskFileError} when the result file is missing or not valid
	 */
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

		const event = await readTaskOutcome(events, signal);
		return event.type === 'done' ? await this.collectResult(sandboxId, event, signal) : event;
	}

	/** Returns the finished task with the valid content of its result file, and starts the delete of its outputs. */
	private async collectResult(
		sandboxId: string,
		done: CodeTaskDoneEvent,
		signal?: AbortSignal,
	): Promise<CodeTaskDone> {
		try {
			const result = await readTaskResult(
				done,
				async (file) => await this.downloadOutput(sandboxId, done.taskId, file, signal),
			);
			return { type: 'done', result };
		} finally {
			void this.deleteOutputs(sandboxId, done);
		}
	}

	/**
	 * @throws {CodeTaskOutputDownloadError} when the download fails. The error hides the status
	 * of the response, because a status of the download says nothing about the sandbox.
	 */
	private async downloadOutput(
		sandboxId: string,
		taskId: string,
		file: CodeTaskOutput,
		signal?: AbortSignal,
	): Promise<Buffer> {
		try {
			const stream = await this.client.downloadCodeTaskOutput(sandboxId, taskId, file.path, {
				signal: withDownloadTimeout(signal),
			});
			return await readOutputContent(stream, file.size);
		} catch (error) {
			if (signal?.aborted) {
				throw error; // n8n cancelled, so the result does not matter
			}
			throw new CodeTaskOutputDownloadError(error);
		}
	}

	/**
	 * Deletes the outputs that the sandbox keeps for a finished task. A failed delete is
	 * only logged, because the sandbox deletes the outputs when they expire.
	 */
	private async deleteOutputs(sandboxId: string, done: CodeTaskDoneEvent): Promise<void> {
		try {
			if (taskOutputsOf(done).length > 0) {
				await this.client.deleteCodeTaskOutputs(sandboxId, done.taskId);
			}
		} catch (error) {
			this.logger.warn('Failed to delete the outputs of a code task', {
				sandboxId,
				taskId: done.taskId,
				error,
			});
		}
	}
}
