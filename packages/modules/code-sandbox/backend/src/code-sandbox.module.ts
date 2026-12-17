import { Logger } from '@n8n/backend-common';
import { CodeExecutionBackend } from '@n8n/backend-services';
import { CodeSandboxConfig } from '@n8n/config';
import { Container, Service } from '@n8n/di';

import { CodeSandboxBackend } from './code-sandbox-backend';
import { ScopeClient } from './scope-client';
import { MAX_RESULT_BYTES } from './task-result';
import { validateCodeSandboxConfig } from './validate-code-sandbox-config';

/** The part of the module that deletes the code sandbox groups of executions that stop. */
export type CodeSandboxGroupDeletes = Pick<
	ScopeClient,
	'closeGloballyUniqueExecutionGroup' | 'waitForLastGroupDeletes'
>;

/**
 * Runs code tasks on the sandbox service. n8n starts either this module or
 * the task runner module, based on `N8N_CODE_TASKS_BACKEND`.
 */
@Service()
export class CodeSandboxModule {
	/** The part that deletes groups. It is set when that part starts. */
	private groupDeletes?: CodeSandboxGroupDeletes;

	constructor(
		private readonly logger: Logger,
		private readonly config: CodeSandboxConfig,
	) {}

	async start() {
		this.startGroupDeletes();

		Container.set(CodeExecutionBackend, Container.get(CodeSandboxBackend));
		// A static import registers the handler also in a process that does not start this module.
		await import('./code-sandbox-lifecycle-handler.js');

		this.logger.warn(
			`The code sandbox backend is experimental. It runs only JavaScript code, and a result over ${MAX_RESULT_BYTES / 1024 / 1024} MiB fails.`,
		);
	}

	/**
	 * Starts only the part that deletes groups, and nothing that runs code tasks. Returns that
	 * part. It can run more than once, also after `start`.
	 *
	 * @throws {InvalidCodeSandboxConfigError} when the sandbox settings are invalid
	 */
	startGroupDeletes(): CodeSandboxGroupDeletes {
		validateCodeSandboxConfig(this.config);
		this.groupDeletes = Container.get(ScopeClient);

		return this.groupDeletes;
	}

	/**
	 * Waits for the last deletes of groups, as `GroupDeleteSender.waitForUnfinishedDeletes`
	 * does. When the part that deletes groups did not start, it does nothing. Never rejects.
	 */
	async waitForLastGroupDeletes(): Promise<void> {
		await this.groupDeletes?.waitForLastGroupDeletes();
	}
}
