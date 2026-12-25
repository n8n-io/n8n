import { ScheduledJobOwnerType } from '@n8n/constants';
import { ScheduledJobOwnerRegistry } from '@n8n/scheduler';

import type { AgentQualityCheckScheduledJobOwner } from './agent-quality-check-scheduled-job-owner';
import type { AgentScheduledJobOwner } from './agent-scheduled-job-owner';
import type { AgentSessionScheduledJobOwner } from './agent-session-scheduled-job-owner';
import type { SystemTaskScheduledJobOwner } from './system-tasks/system-task-scheduled-job-owner';
import type { WorkflowScheduledJobOwner } from './workflow-scheduled-job-owner';

/**
 * The one place an owner type is claimed: provisioning refuses a type this
 * manifest does not declare, and the reconciliation pass queries its resolvers.
 */
export function createScheduledJobOwnerRegistry(
	workflowOwner: WorkflowScheduledJobOwner,
	agentOwner: AgentScheduledJobOwner,
	systemTaskOwner: SystemTaskScheduledJobOwner,
	qualityCheckOwner: AgentQualityCheckScheduledJobOwner,
	agentSessionOwner?: AgentSessionScheduledJobOwner,
): ScheduledJobOwnerRegistry {
	const owners = new ScheduledJobOwnerRegistry();
	owners.register(ScheduledJobOwnerType.Workflow, workflowOwner);
	owners.register(ScheduledJobOwnerType.Agent, agentOwner);
	owners.register(ScheduledJobOwnerType.SystemTask, systemTaskOwner);
	owners.register(ScheduledJobOwnerType.AgentQualityCheck, qualityCheckOwner);
	if (agentSessionOwner) {
		owners.register(ScheduledJobOwnerType.AgentSession, agentSessionOwner);
		owners.register(ScheduledJobOwnerType.AgentWakeup, agentSessionOwner.standaloneResolver());
	}
	return owners;
}
