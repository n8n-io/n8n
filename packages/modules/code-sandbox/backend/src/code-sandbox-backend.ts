import { getN8nVersion } from '@n8n/backend-common';
import {
	CodeExecutionBackend,
	type CodeExecutionBackendStatus,
	type CodeTaskRequest,
} from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { createResultError, type Result } from '@n8n/utils/result';
import { randomUUID } from 'node:crypto';

import { ExecutionRuns } from './execution-runs';
import { ScopeClient, type SandboxOptions } from './scope-client';
import { buildTaskInput } from './task-builder';
import { toServiceError } from './task-error';
import type { CodeTaskOutcome } from './task-outcome';
import { handleTaskOutcome } from './task-outcome-handler';

const SANDBOX_MAX_CONCURRENCY = 2;
const SANDBOX_MEMORY_MB = 512;

function jsSandboxOptions(): SandboxOptions {
	return {
		runtime: 'n8n-js',
		runtimeVersion: getN8nVersion(),
		maxConcurrency: SANDBOX_MAX_CONCURRENCY,
		memoryMb: SANDBOX_MEMORY_MB,
	};
}

/** Runs code tasks in code sandboxes of the sandbox service. */
@Service()
export class CodeSandboxBackend extends CodeExecutionBackend {
	constructor(
		private readonly scopeClient: ScopeClient,
		private readonly executionRuns: ExecutionRuns,
	) {
		super();
	}

	async runTask<T, E = unknown>(request: CodeTaskRequest): Promise<Result<T, E>> {
		const signal = request.executeFunctions.getExecutionCancelSignal();

		try {
			const outcome = await this.runInSandbox(request, signal);
			return handleTaskOutcome(outcome, request) as Result<T, E>;
		} catch (error) {
			return createResultError(toServiceError(error, signal) as E);
		}
	}

	getStatus(_taskType: string): CodeExecutionBackendStatus {
		return { available: true };
	}

	private async runInSandbox(
		request: CodeTaskRequest,
		signal: AbortSignal | undefined,
	): Promise<CodeTaskOutcome> {
		const taskId = randomUUID();

		return await this.scopeClient.runTask(
			this.executionRuns.scopeKeyOfTask(
				request.additionalData.executionId,
				request.mode,
				request.runExecutionData,
			),
			jsSandboxOptions(),
			{ taskId, taskInput: buildTaskInput(taskId, request), signal },
		);
	}
}
