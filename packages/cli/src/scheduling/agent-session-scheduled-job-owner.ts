import { ModuleRegistry } from '@n8n/backend-common';
import { ScheduledJobOwnerType } from '@n8n/constants';
import type { ScheduledJobOwner, ScheduledJobOwnerRef } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import type { ScheduledJobOwnerResolver } from '@n8n/scheduler';

/**
 * Marks an agent session thread as the owner of durable wakeup timer jobs,
 * and provides a separate `AgentWakeup` owner namespace for standalone
 * agent-scoped wakeups so thread IDs and agent IDs cannot collide.
 */
@Service()
export class AgentSessionScheduledJobOwner implements ScheduledJobOwnerResolver {
	readonly ownerType = ScheduledJobOwnerType.AgentSession;

	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	/** The owner of one thread-bound wakeup timer job. */
	member(threadId: string, timerId: string): ScheduledJobOwner {
		return { ownerType: this.ownerType, ownerId: threadId, ownerMemberId: timerId };
	}

	/** The owner of all thread-bound wakeup timer jobs for one session thread. */
	ref(threadId: string): ScheduledJobOwnerRef {
		return { ownerType: this.ownerType, ownerId: threadId };
	}

	/** The owner of one standalone wakeup timer job scoped to an agent. */
	standaloneMember(agentId: string, timerId: string): ScheduledJobOwner {
		return {
			ownerType: ScheduledJobOwnerType.AgentWakeup,
			ownerId: agentId,
			ownerMemberId: timerId,
		};
	}

	/** The owner of all standalone wakeup timer jobs scoped to an agent. */
	standaloneRef(agentId: string): ScheduledJobOwnerRef {
		return { ownerType: ScheduledJobOwnerType.AgentWakeup, ownerId: agentId };
	}

	/** Separate resolver for standalone agent wakeups (`ScheduledJobOwnerType.AgentWakeup`). */
	standaloneResolver(): ScheduledJobOwnerResolver {
		return {
			findExisting: async (agentIds: string[]): Promise<Set<string>> => {
				this.assertAgentsActive();
				const { AgentRepository } = await import(
					'@/modules/agents/repositories/agent.repository.js'
				);
				return await Container.get(AgentRepository).findExistingIds(agentIds);
			},
		};
	}

	async findExisting(threadIds: string[]): Promise<Set<string>> {
		this.assertAgentsActive();
		const { AgentExecutionThreadRepository } = await import(
			'@/modules/agents/repositories/agent-execution-thread.repository.js'
		);
		return await Container.get(AgentExecutionThreadRepository).findExistingIds(threadIds);
	}

	private assertAgentsActive(): void {
		if (!this.moduleRegistry.isActive('agents')) {
			throw new UnexpectedError(
				'Cannot resolve agent session liveness: the agents module is not active',
			);
		}
	}
}
