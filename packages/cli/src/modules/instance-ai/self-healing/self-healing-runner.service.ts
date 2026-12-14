import { Time } from '@n8n/constants';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

import { SystemAgentConversationService } from '@/modules/agents/system-agents/system-agent-conversation.service';

import type { SelfHealingInvestigation } from './database/self-healing-investigation.entity';
import { SELF_HEALING_AGENT_ID } from './self-healing-run';

// A different main can read the claim before the producer has queued the turn.
const ADMISSION_GRACE_MS = 2 * Time.minutes.toMilliseconds;

@Service()
export class SelfHealingRunner {
	constructor(private readonly runtime: SystemAgentConversationService) {}

	async start(
		{ id, threadId, projectId, runId }: SelfHealingInvestigation,
		user: User,
	): Promise<void> {
		await this.runtime.startInternalTurn({
			agentId: SELF_HEALING_AGENT_ID,
			threadId,
			projectId,
			user,
			messageId: runId,
			options: { investigationId: id },
		});
	}

	async cancel(threadId: string): Promise<void> {
		await this.runtime.cancelInternalTurn(SELF_HEALING_AGENT_ID, threadId);
	}

	async isInterrupted({ threadId, createdAt }: SelfHealingInvestigation): Promise<boolean> {
		if (Date.now() - createdAt.getTime() < ADMISSION_GRACE_MS) return false;
		return !(await this.runtime.isInternalTurnActive(SELF_HEALING_AGENT_ID, threadId));
	}
}
