import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { ScheduledJobMisfirePolicy } from '@n8n/constants';
import { ScheduledJobRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { computeFirstRunAt } from '@n8n/scheduler';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import { AgentQualityCheckScheduledJobOwner } from '@/scheduling/agent-quality-check-scheduled-job-owner';
import { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';

import {
	QUALITY_CHECK_TASK_TYPE,
	qualityCheckCron,
	qualityCheckJobName,
} from './quality-check-job';
import { QualityCheckScheduleRepository } from '../repositories/quality-check-schedule.repository';

/**
 * Keeps the durable check job of an agent in step with its schedule row: one job for a weekly or
 * monthly schedule, no job for a disabled one or no row. Reconciles are plain database writes, so any
 * main can apply one. Missed checks (n8n was down) run once, late: a monthly check would
 * otherwise wait a month.
 */
@Service()
export class QualityCheckJobRegistrar {
	constructor(
		private logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly schedules: QualityCheckScheduleRepository,
		private readonly scheduledJobRepository: ScheduledJobRepository,
		private readonly provisioner: DurableJobProvisioner,
		private readonly owner: AgentQualityCheckScheduledJobOwner,
	) {
		this.logger = this.logger.scoped('scheduler');
	}

	/** Whether the durable scheduler runs on this instance. Checks have no scheduler of their own. */
	isEnabled(): boolean {
		// oxlint-disable-next-line typescript/no-deprecated -- the in-memory scheduler will be removed in a future version
		return this.globalConfig.scheduler.enabled;
	}

	async reconcile(agentId: string): Promise<void> {
		const schedule = await this.schedules.find(agentId);
		if (!schedule || schedule.cadence === 'disabled') {
			await this.provisioner.deprovisionOwnerMember(this.owner.owner(agentId));
			return;
		}
		const timezone = this.globalConfig.generic.timezone;
		const cronExpression = qualityCheckCron(schedule.cadence, agentId);
		const definition = { kind: 'cron' as const, cronExpression, timezone };
		await this.provisioner.provision({
			owner: this.owner.owner(agentId),
			taskType: QUALITY_CHECK_TASK_TYPE,
			payload: { agentId },
			desired: [
				{
					name: qualityCheckJobName(agentId),
					schedule: definition,
					firstRunAt: computeFirstRunAt(definition, new Date()),
				},
			],
			misfirePolicy: ScheduledJobMisfirePolicy.Coalesce,
		});
	}

	/**
	 * Brings the jobs in line with the schedules at startup. With the scheduler off, it removes every
	 * check job: the executor never claims them, and they would fire all at once on a later flip.
	 */
	async reconcileAll(): Promise<void> {
		if (!this.isEnabled()) {
			await this.deprovisionAll();
			return;
		}
		for (const { agentId } of await this.schedules.listActive()) {
			try {
				await this.reconcile(agentId);
			} catch (error) {
				this.logger.error('Failed to reconcile the quality check job of an agent', {
					agentId,
					error: getErrorMessage(error),
				});
			}
		}
	}

	/** When the next check of the agent runs. `null` when it has no job or the scheduler is off. */
	async nextRunAt(agentId: string): Promise<Date | null> {
		if (!this.isEnabled()) return null;
		const [job] = await this.scheduledJobRepository.findManyByOwner(
			this.scheduledJobRepository.manager,
			this.owner.owner(agentId),
		);
		return job?.nextRunAt ?? null;
	}

	private async deprovisionAll(): Promise<void> {
		const pageSize = this.globalConfig.scheduler.ownerReconciliationBatchSize;
		let after: string | undefined;
		for (;;) {
			const agentIds = await this.scheduledJobRepository.findOwnerIds(
				this.owner.ownerType,
				new Date(),
				pageSize,
				after,
			);
			if (agentIds.length === 0) break;
			for (const agentId of agentIds) {
				await this.provisioner.deprovisionOwnerTaskType(
					this.owner.ref(agentId),
					QUALITY_CHECK_TASK_TYPE,
				);
			}
			after = agentIds[agentIds.length - 1];
		}
	}
}
