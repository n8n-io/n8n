import type { CodeSandboxGroupDeletes, ExecutionStop } from '@n8n/backend-module-code-sandbox';
import { CodeExecutionConfig } from '@n8n/config';
import { Container, Service } from '@n8n/di';
import type { LifecycleEvent, LifecycleEventPublisher } from '@n8n/engine';

/**
 * Returns how the execution stopped, or `undefined` when the event closes no code sandbox.
 * A wait that only the engine ends, for a sub-execution or for the actions of a round, closes
 * none: the execution goes on without a resume, so it keeps its sandboxes.
 */
function executionStopOf(event: LifecycleEvent): ExecutionStop | undefined {
	switch (event.type) {
		case 'execution:completed':
		case 'execution:failed':
		case 'execution:cancelled':
			return 'ended';
		case 'execution:waiting':
			return event.awaitsRequest || event.lastDeadline !== undefined ? 'waiting' : undefined;
		default:
			return undefined;
	}
}

/**
 * Closes the code sandbox group of each engine v2 execution that stops in this process. Its
 * stop waits for the last deletes, and it still closes groups after that.
 */
class CodeSandboxGroupClosePublisher implements LifecycleEventPublisher {
	constructor(private readonly groupDeletes: CodeSandboxGroupDeletes) {}

	publish(event: LifecycleEvent): void {
		const stop = executionStopOf(event);
		if (stop) {
			// An engine v2 execution id is a UUID v7, so it is unique without the instance id.
			this.groupDeletes.closeGloballyUniqueExecutionGroup(event.executionId, stop);
		}
	}

	async stop(): Promise<void> {
		await this.groupDeletes.waitForLastGroupDeletes();
	}
}

/** Builds the lifecycle event publisher that closes the code sandbox groups of engine v2 executions. */
@Service()
export class EngineCodeSandboxGroupCloser {
	constructor(private readonly codeExecutionConfig: CodeExecutionConfig) {}

	/**
	 * Returns the publisher when the code backend is the sandbox service, and starts the part
	 * of the code sandbox module that deletes groups. With another backend, it starts nothing
	 * and returns `undefined`.
	 *
	 * @throws {InvalidCodeSandboxConfigError} when the sandbox settings are invalid
	 */
	async createPublisher(): Promise<LifecycleEventPublisher | undefined> {
		return this.codeExecutionConfig.backend === 'sandbox'
			? new CodeSandboxGroupClosePublisher(await this.startGroupDeletes())
			: undefined;
	}

	private async startGroupDeletes(): Promise<CodeSandboxGroupDeletes> {
		const { CodeSandboxModule } = await import('@n8n/backend-module-code-sandbox');
		return Container.get(CodeSandboxModule).startGroupDeletes();
	}
}
