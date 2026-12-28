import { Logger } from '@n8n/backend-common';
import { CodeExecutionBackend } from '@n8n/backend-services';
import { CodeSandboxConfig } from '@n8n/config';
import { ModuleMetadata, type ModuleInterface } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';

import { CodeSandboxBackend } from './code-sandbox-backend';
import { MAX_RESULT_BYTES } from './task-result';
import { validateCodeSandboxConfig } from './validate-code-sandbox-config';

/**
 * Runs code tasks on the sandbox service. n8n starts either this module or
 * the task runner module, based on `N8N_CODE_TASKS_BACKEND`.
 */
@Service()
export class CodeSandboxModule implements ModuleInterface {
	constructor(
		private readonly logger: Logger,
		private readonly config: CodeSandboxConfig,
	) {}

	start() {
		validateCodeSandboxConfig(this.config);

		Container.set(CodeExecutionBackend, Container.get(CodeSandboxBackend));

		// The main process can import this package for system tasks without starting the backend.
		// Register it only on processes that run code.
		Container.get(ModuleMetadata).register('code-sandbox', { class: CodeSandboxModule });

		this.logger.warn(
			`The code sandbox backend is experimental. It runs only JavaScript code, and a result over ${MAX_RESULT_BYTES / 1024 / 1024} MiB fails.`,
		);
	}

	async prometheusMetrics() {
		const { PrometheusCodeSandboxMetricsService } = await import(
			'./code-sandbox-metrics.service.js'
		);
		return [PrometheusCodeSandboxMetricsService];
	}
}
