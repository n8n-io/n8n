import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import type { ClaimedTask, DispatchDecision, DispatchReporter, TaskHandler } from '@n8n/scheduler';

import {
	AGENT_WAKEUP_TIMER_TASK_TYPE,
	isAgentWakeupTimerJobPayload,
} from './agent-wakeup-timer-job';
import { AgentWakeupTimerService } from './agent-wakeup-timer.service';

/**
 * Fires a due agent wakeup timer occurrence.
 *
 * Chat wakes (Preview, n8n Chat, System) enqueue onto the session message queue
 * and return immediately. Orchestrator wakes (external chat integrations and
 * non-preview drafts) await the wake turn.
 */
@Service()
export class AgentWakeupTimerTaskHandler implements TaskHandler {
	readonly taskType = AGENT_WAKEUP_TIMER_TASK_TYPE;

	constructor(
		private logger: Logger,
		private readonly wakeupTimerService: AgentWakeupTimerService,
	) {
		this.logger = this.logger.scoped('scheduler');
	}

	async execute(task: ClaimedTask, report: DispatchReporter): Promise<DispatchDecision> {
		if (!isAgentWakeupTimerJobPayload(task.payload)) {
			throw new UnexpectedError('Agent wakeup timer payload is missing required fields', {
				extra: { taskId: task.id, jobId: task.jobId },
			});
		}

		const { timerId, threadId, agentId } = task.payload;
		const outcome = await this.wakeupTimerService.handleScheduledFire(timerId);
		if (outcome === 'stale' || outcome === 'duplicate') {
			this.logger.debug('Skipped wakeup timer occurrence', {
				timerId,
				threadId,
				agentId,
				outcome,
			});
			return report.notDispatched();
		}

		this.logger.debug('Dispatched agent wakeup timer occurrence', {
			timerId,
			threadId,
			agentId,
		});
		return report.dispatched();
	}
}
