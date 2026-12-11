import { CodeExecutionConfig } from '@n8n/config';
import { Container, Service } from '@n8n/di';

import { EngineV2ExecutionStoppedListeners } from '@/services/engine-v2-execution-stopped-listeners.service';

/**
 * Closes the code sandbox group of each engine v2 execution that ends or starts
 * to wait in this process.
 */
@Service()
export class EngineCodeSandboxGroupCloser {
	constructor(
		private readonly codeExecutionConfig: CodeExecutionConfig,
		private readonly executionStoppedListeners: EngineV2ExecutionStoppedListeners,
	) {}

	/**
	 * Starts the close of the groups when the code backend is the sandbox service.
	 * With another backend, it does nothing.
	 *
	 * @throws {InvalidCodeSandboxConfigError} when the sandbox settings are invalid
	 */
	async start(): Promise<void> {
		if (this.codeExecutionConfig.backend === 'sandbox') {
			const { CodeSandboxModule } = await import('@n8n/backend-module-code-sandbox');
			const groupDrains = Container.get(CodeSandboxModule).startGroupDrains();
			// An engine v2 execution id is a UUID v7, so it is unique without the instance id.
			this.executionStoppedListeners.add(({ executionId }) =>
				groupDrains.closeGloballyUniqueExecutionGroup(executionId),
			);
		}
	}
}
