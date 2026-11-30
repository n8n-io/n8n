import type { CommandResult, WorkspaceSandbox } from '@n8n/agents/sandbox';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import type {
	KnowledgeSandboxHandle,
	KnowledgeSandboxProvider,
} from '@/modules/knowledge/knowledge-sandbox-provider';
import { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';

import { AgentRuntimeCacheService } from './agent-runtime-cache.service';
import { AgentSandboxRuntimeService } from './agent-sandbox-runtime.service';
import { AgentRepository } from './repositories/agent.repository';

/**
 * The knowledge sandbox of an agent, as the knowledge module asks for it. Each call
 * hands the scope's project and agent ids to the sandbox runtime unchanged, so the
 * sandbox id derivation and lifecycle settings stay where they are. It also refreshes
 * the agents that a change in the knowledge module reaches. The agents module
 * registers it on `KnowledgeSandboxProviderProxy` on init.
 */
@Service()
export class AgentKnowledgeSandboxProvider implements KnowledgeSandboxProvider {
	constructor(
		private readonly agentSandboxRuntimeService: AgentSandboxRuntimeService,
		private readonly agentRepository: AgentRepository,
		private readonly runtimeCacheService: AgentRuntimeCacheService,
		private readonly knowledgeRetrievalService: KnowledgeRetrievalService,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('agents');
	}

	assertConfiguration(scope: KnowledgeConsumerScope): void {
		this.agentSandboxRuntimeService.assertSandboxConfiguration(scope.projectId, scope.agentId);
	}

	async acquire(scope: KnowledgeConsumerScope): Promise<KnowledgeSandboxHandle> {
		return await this.agentSandboxRuntimeService.acquireKnowledgeSandbox(
			scope.projectId,
			scope.agentId,
		);
	}

	async executeCommand(
		sandbox: WorkspaceSandbox,
		command: string,
		timeoutMs: number,
	): Promise<CommandResult> {
		return await this.agentSandboxRuntimeService.executeSandboxCommand(sandbox, command, timeoutMs);
	}

	async warm(scope: KnowledgeConsumerScope): Promise<void> {
		await this.agentSandboxRuntimeService.warmKnowledgeSandbox(scope.projectId, scope.agentId);
	}

	async destroy(scope: KnowledgeConsumerScope): Promise<void> {
		await this.agentSandboxRuntimeService.destroyKnowledgeSandbox(scope.projectId, scope.agentId);
	}

	/**
	 * The runtime clear runs in the request: it cannot fail, and it reaches the
	 * other mains through its own broadcast. The sandbox checks run in the
	 * background, one agent after another: a collection can be on many agents,
	 * and each agent left without a file to mirror costs remote calls. The
	 * change in the knowledge module has committed by now, so a failed check is
	 * logged, not thrown.
	 */
	async refreshAgents(agentIds: string[]): Promise<void> {
		for (const agentId of agentIds) {
			this.runtimeCacheService.clearRuntimes(agentId);
		}

		void this.destroySandboxesWithoutFiles(agentIds).catch((error: unknown) => {
			this.logger.warn('Failed to load the projects of refreshed agents', {
				agentIds,
				error: ensureError(error).message,
			});
		});
	}

	/**
	 * For each agent that still exists. One at a time, so a large collection does
	 * not flood the provider. A failed check skips only its agent: a brief database
	 * error must not leave the sandboxes of the other agents behind.
	 */
	private async destroySandboxesWithoutFiles(agentIds: string[]): Promise<void> {
		for (const agent of await this.agentRepository.findProjectIdsByIds(agentIds)) {
			const scope: KnowledgeConsumerScope = {
				kind: 'agent',
				projectId: agent.projectId,
				agentId: agent.id,
			};
			try {
				await this.knowledgeRetrievalService.destroySandboxWithoutFiles(scope);
			} catch (error) {
				this.logger.warn('Failed to check the knowledge sandbox of a refreshed agent', {
					agentId: agent.id,
					projectId: agent.projectId,
					error: ensureError(error).message,
				});
			}
		}
	}
}
