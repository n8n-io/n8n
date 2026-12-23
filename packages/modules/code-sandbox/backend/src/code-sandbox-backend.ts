import {
	CodeExecutionBackend,
	EventService,
	type CodeExecutionBackendStatus,
	type CodeTaskRequest,
} from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { createResultError, type Result } from '@n8n/utils/result';
import { randomUUID } from 'node:crypto';

import { jsRuntime } from './code-runtime';
import { ScopeClient, type SandboxOptions } from './scope-client';
import { buildExecutionScopeKey } from './scope-key';
import { buildTaskInput } from './task-builder';
import { toServiceError } from './task-error';
import { TaskMetrics, taskOutcome } from './task-metrics';
import type { CodeTaskOutcome } from './task-outcome';
import { handleTaskOutcome } from './task-outcome-handler';

const SANDBOX_MAX_CONCURRENCY = 2;
const SANDBOX_MEMORY_MB = 512;

function jsSandboxOptions(): SandboxOptions {
	return {
		...jsRuntime(),
		maxConcurrency: SANDBOX_MAX_CONCURRENCY,
		memoryMb: SANDBOX_MEMORY_MB,
	};
}

/** Runs code tasks in code sandboxes of the sandbox service. */
@Service()
export class CodeSandboxBackend extends CodeExecutionBackend {
	constructor(
		private readonly scopeClient: ScopeClient,
		private readonly events: EventService,
	) {
		super();
	}

	async runTask<T, E = unknown>(request: CodeTaskRequest): Promise<Result<T, E>> {
		const metrics = new TaskMetrics();
		const signal = request.executeFunctions.getExecutionCancelSignal();

		let result: Result<T, E>;
		let outcome;
		try {
			const event = await this.runInSandbox(request, signal, metrics);
			result = handleTaskOutcome(event, request) as Result<T, E>;
			outcome = taskOutcome(event, signal);
		} catch (error) {
			outcome = metrics.failure(error, signal);
			result = createResultError(toServiceError(error, signal) as E);
		}
		this.events.emit('code-sandbox-task-finished', metrics.finish(outcome));
		return result;
	}

	getStatus(_taskType: string): CodeExecutionBackendStatus {
		return { available: true };
	}

	private async runInSandbox(
		request: CodeTaskRequest,
		signal: AbortSignal | undefined,
		metrics: TaskMetrics,
	): Promise<CodeTaskOutcome> {
		const taskId = randomUUID();
		const scope = buildExecutionScopeKey(request.additionalData.executionId, request.mode);
		const options = jsSandboxOptions();
		const taskInput = buildTaskInput(taskId, request, metrics);
		metrics.stop();

		return await this.scopeClient.runTask(scope, options, { taskId, taskInput, signal, metrics });
	}
}
