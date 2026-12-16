import { ModuleRegistry } from '@n8n/backend-common';
import { ScheduledJobOwnerType } from '@n8n/constants';
import type { ScheduledJobOwner, ScheduledJobOwnerRef } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { ScheduledJobOwnerResolver } from '@n8n/scheduler';
import { UnexpectedError } from '@n8n/errors';

/** An agent has one check job, so its member id is fixed. */
const CHECK_MEMBER_ID = 'check';

/**
 * Marks an agent as the owner of the job that runs its scheduled quality checks. For reconciliation,
 * the agent exists while it has a schedule row, enabled or not. The handler skips a check of an
 * unpublished agent, so a publish needs no new job.
 *
 * The agent-evals module is optional, so this resolver loads the schedule repository on demand. When
 * the module is not active on this instance, the resolver throws, and the reconciliation sweep does
 * not touch the check jobs.
 */
@Service()
export class AgentQualityCheckScheduledJobOwner implements ScheduledJobOwnerResolver {
	readonly ownerType = ScheduledJobOwnerType.AgentQualityCheck;

	constructor(private readonly moduleRegistry: ModuleRegistry) {}

	owner(agentId: string): ScheduledJobOwner {
		return { ownerType: this.ownerType, ownerId: agentId, ownerMemberId: CHECK_MEMBER_ID };
	}

	ref(agentId: string): ScheduledJobOwnerRef {
		return { ownerType: this.ownerType, ownerId: agentId };
	}

	async findExisting(ownerIds: string[]): Promise<Set<string>> {
		if (!this.moduleRegistry.isActive('agent-evals')) {
			throw new UnexpectedError(
				'Cannot resolve quality check schedules: the agent-evals module is not active',
			);
		}

		const { QualityCheckScheduleRepository } = await import(
			'@/modules/agent-evals/repositories/quality-check-schedule.repository.js'
		);
		return await Container.get(QualityCheckScheduleRepository).findExistingAgentIds(ownerIds);
	}
}
