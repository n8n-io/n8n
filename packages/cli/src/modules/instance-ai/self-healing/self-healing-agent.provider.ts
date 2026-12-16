import { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError } from '@n8n/errors';

import type {
	SystemAgentProvider,
	SystemAgentTurn,
	SystemAgentTurnHandle,
	SystemAgentWorkspaceSource,
} from '@/modules/agents/system-agents/system-agent.types';

import { SELF_HEALING_BILLING_USER_ID } from '../instance-ai-credit.service';
import {
	AssistantSandboxWorkspaceSource,
	type AssistantSandboxLease,
} from '../assistant-agent/assistant-workspace-source';
import { AssistantTurnEnvironmentFactory } from '../turn-setup/assistant-turn-environment.factory';
import { SelfHealingAgentService } from './self-healing-agent.service';
import { SelfHealingConfigurationService } from './self-healing-configuration.service';
import { SelfHealingInvestigationService } from './self-healing-investigation.service';
import { SELF_HEALING_AGENT_ID } from './self-healing-run';

/** One background turn per admitted investigation. Not registered for chat. */
@Service()
export class SelfHealingAgentProvider implements SystemAgentProvider<AssistantSandboxLease> {
	readonly visibility = 'internal';
	readonly agentId = SELF_HEALING_AGENT_ID;
	readonly name = 'Self-healing';

	constructor(
		private readonly investigations: SelfHealingInvestigationService,
		private readonly configurations: SelfHealingConfigurationService,
		private readonly agent: SelfHealingAgentService,
		private readonly environment: AssistantTurnEnvironmentFactory,
		private readonly source: AssistantSandboxWorkspaceSource,
		logger: Logger,
	) {
		this.workspace = {
			acquire: async (scope) => await source.acquire(scope),
			release: async (scope) => {
				await source.release(scope);
				void source
					.destroy({
						agentId: scope.agentId,
						threadId: scope.threadId,
						userId: scope.user.id,
					})
					.catch((error: unknown) => {
						logger.warn('Could not destroy the self-healing sandbox.', {
							threadId: scope.threadId,
							error,
						});
					});
			},
			destroy: async (scope) => await source.destroy(scope),
		};
	}

	readonly workspace: SystemAgentWorkspaceSource<AssistantSandboxLease>;

	async authorizeUser(user: User) {
		// Availability gates new investigations, not work already in the queue.
		return !user.disabled;
	}

	async authorize() {
		// The runtime checks project access. Only the claim identifies the workflow.
		return await this.configurations.hasAssistantSetup();
	}

	async chatTurnOptions(): Promise<never> {
		throw new ForbiddenError('Self-healing does not accept chat messages.');
	}

	async prepareTurn(turn: SystemAgentTurn<AssistantSandboxLease>): Promise<SystemAgentTurnHandle> {
		if (turn.type !== 'start' || !turn.executionId || turn.attachments.length > 0) {
			throw new ForbiddenError('Self-healing requires an internal investigation.');
		}

		const { thread, user, abortSignal } = turn;
		const { investigationId } = turn.options;

		const hasInvestigationId = typeof investigationId === 'string' && investigationId.length > 0;

		const ownsThread =
			thread.agentId === this.agentId &&
			thread.accessScope === 'user' &&
			thread.ownerId === user.id;

		if (!hasInvestigationId || !ownsThread || user.disabled) {
			throw new ForbiddenError('Self-healing requires an internal investigation.');
		}

		const { input, lifecycle } = await this.investigations.loadClaim({
			investigationId,
			threadId: thread.id,
			projectId: thread.projectId,
			userId: user.id,
		});

		return await this.agent.prepareHostedTurn(
			input,
			{
				...lifecycle,
				signal: abortSignal,
				getWorkspace: async (context) =>
					turn.workspace ? await this.source.getWorkspace(turn.workspace, context) : undefined,
				assertCreditsAvailable: async () =>
					await this.environment.assertAssistantCreditsAvailable(input.user),
				createProxyRunConfig: async () =>
					await this.environment.createProxyRunConfig({ id: SELF_HEALING_BILLING_USER_ID }),
				getAbortReason: () => 'cancelled',
			},
			{ memory: turn.memory, checkpointStore: turn.checkpointStore },
		);
	}
}
