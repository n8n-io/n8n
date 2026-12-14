import { Service } from '@n8n/di';

import { DurableEventLog } from '../event-bus/durable-event-log';
import { InterruptedRunSweeper } from '../event-bus/interrupted-run-sweeper';
import { InstanceAiService } from '../instance-ai.service';
import { InstanceAiEventLogRepository } from '../repositories/instance-ai-event-log.repository';
import type { SelfHealingInvestigation } from './database/self-healing-investigation.entity';
import type { SelfHealingRunInput, SelfHealingRunLifecycle } from './self-healing-run';

/** Keep the Assistant lifecycle out of investigation and configuration decisions. */
@Service()
export class SelfHealingRunner {
	constructor(
		private readonly runtime: InstanceAiService,
		private readonly events: InstanceAiEventLogRepository,
		private readonly eventLog: DurableEventLog,
		private readonly sweeper: InterruptedRunSweeper,
	) {}

	async start(input: SelfHealingRunInput, lifecycle: SelfHealingRunLifecycle): Promise<void> {
		await this.runtime.startSelfHealingRun(input, lifecycle);
	}

	async cancel(threadId: string): Promise<void> {
		await this.runtime.routeCancelRun(threadId);
	}

	/** Check the owning process and its durable events before releasing a claim. */
	async isInterrupted({
		threadId,
		runId,
		createdAt,
	}: Pick<SelfHealingInvestigation, 'threadId' | 'runId' | 'createdAt'>): Promise<boolean> {
		if (this.runtime.isRunLive(threadId, runId)) return false;
		// Another main can still be starting the run before its first event is saved.
		if (Date.now() - createdAt.getTime() < InterruptedRunSweeper.LIVENESS_GRACE_MS) return false;
		if (!(await this.events.lastFactAt(threadId, runId, {}))) return true;

		await this.sweeper.sweepRun(threadId, runId);
		await this.eventLog.flush(threadId);
		return Boolean(await this.events.getRunFinish(threadId, runId, {}));
	}
}
