import { Logger } from '@n8n/backend-common';
import { CodeExecutionBackend } from '@n8n/backend-services';
import { CodeSandboxConfig } from '@n8n/config';
import { Container, Service } from '@n8n/di';

import { CodeSandboxBackend } from './code-sandbox-backend';
import { GroupDrainBatch } from './group-drain-batch';
import { ScopeClient } from './scope-client';
import { MAX_RESULT_BYTES } from './task-result';
import { validateCodeSandboxConfig } from './validate-code-sandbox-config';

/** The part of the module that sends group drains. */
export type CodeSandboxGroupDrains = Pick<ScopeClient, 'closeGloballyUniqueExecutionGroup'>;

/**
 * Runs code tasks on the sandbox service. n8n starts either this module or
 * the task runner module, based on `N8N_CODE_TASKS_BACKEND`.
 */
@Service()
export class CodeSandboxModule {
	/** The batch of the group drains. It is set when the module starts. */
	private groupDrainBatch?: GroupDrainBatch;

	constructor(
		private readonly logger: Logger,
		private readonly config: CodeSandboxConfig,
	) {}

	async start() {
		this.startGroupDrains();

		Container.set(CodeExecutionBackend, Container.get(CodeSandboxBackend));
		// A static import registers the handler also in a process that does not start this module.
		await import('./code-sandbox-lifecycle-handler.js');

		this.logger.warn(
			`The code sandbox backend is experimental. It runs only JavaScript code, and a result over ${MAX_RESULT_BYTES / 1024 / 1024} MiB fails.`,
		);
	}

	/**
	 * Starts only the part that sends group drains, and nothing that runs code tasks. Returns
	 * that part. It can run more than once, also after `start`.
	 *
	 * @throws {InvalidCodeSandboxConfigError} when the sandbox settings are invalid
	 */
	startGroupDrains(): CodeSandboxGroupDrains {
		validateCodeSandboxConfig(this.config);
		this.groupDrainBatch = Container.get(GroupDrainBatch);

		return Container.get(ScopeClient);
	}

	/**
	 * Sends the last group drains, as `GroupDrainBatch.sendLastGroups` does. When the module
	 * did not start, it does nothing. Never rejects.
	 */
	async sendLastGroupDrains(): Promise<void> {
		await this.groupDrainBatch?.sendLastGroups();
	}
}
