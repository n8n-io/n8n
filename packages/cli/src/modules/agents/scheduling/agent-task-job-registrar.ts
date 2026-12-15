import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { ScheduledJobMisfirePolicy } from '@n8n/constants';
import { ScheduledJobRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import type { DesiredJob } from '@n8n/scheduler';
import { computeFirstRunAt } from '@n8n/scheduler';

import { AgentScheduledJobOwner } from '@/scheduling/agent-scheduled-job-owner';
import { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';

import { AGENT_TASK_TASK_TYPE, agentTaskJobName, type AgentTaskJobPayload } from './agent-task-job';
import { knownTaskTimezone } from './task-timezone';
import type { AgentTaskSnapshot } from '../entities/agent-task-snapshot.entity';
import { isValidCronExpression } from '../integrations/cron-validation';
import { AgentTaskSnapshotRepository } from '../repositories/agent-task-snapshot.repository';
import { AgentRepository } from '../repositories/agent.repository';

/** Passes a reconcile makes before it stops chasing an active version that keeps changing. */
const MAX_RECONCILE_PASSES = 5;

/**
 * The write side of durable agent-task scheduling. It keeps the
 * `scheduled_job` rows of an agent in step with its published, enabled task
 * snapshots. Each task is one owner member, so the job of a task carries its
 * own payload. A task can be added or removed without a change to its siblings.
 *
 * Reconciles are plain database writes, so any main can apply one directly,
 * with no leader and no pubsub. The scheduler drops missed occurrences
 * (`skip`), the same as the in-memory scheduler that this replaces.
 */
@Service()
export class AgentTaskJobRegistrar {
	constructor(
		private logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly agentRepository: AgentRepository,
		private readonly taskSnapshotRepository: AgentTaskSnapshotRepository,
		private readonly scheduledJobRepository: ScheduledJobRepository,
		private readonly provisioner: DurableJobProvisioner,
		private readonly owner: AgentScheduledJobOwner,
	) {
		this.logger = this.logger.scoped('scheduler');
	}

	/** Whether the durable scheduler runs agent tasks on this instance. */
	isEnabled(): boolean {
		// oxlint-disable-next-line typescript/no-deprecated -- the in-memory scheduler will be removed in a future version
		const { enabled, enabledForAgentTasks } = this.globalConfig.scheduler;
		return enabled && enabledForAgentTasks;
	}

	/**
	 * Makes the durable jobs of an agent match its published config. Enabled
	 * snapshots of the active version become jobs. All other jobs are removed.
	 * An unpublished or deleted agent keeps no jobs. Callers gate on
	 * `isEnabled()`.
	 */
	async reconcile(agentId: string): Promise<void> {
		// Reconciles take no lock, so two can interleave: two publishes, or a
		// publish and a delete. The one that acted on a stale read can undo the
		// newer one. Each repeats until the version it applied is still the active
		// one, so the last writer always applies the current version. The bound
		// keeps a version that never settles from pinning startup, which awaits
		// this; the publish that moved it reconciles again on its own.
		let versionId = await this.agentRepository.findActiveVersionId(agentId);
		for (let pass = 1; pass <= MAX_RECONCILE_PASSES; pass++) {
			await this.applyVersion(agentId, versionId);
			const current = await this.agentRepository.findActiveVersionId(agentId);
			if (current === versionId) return;
			versionId = current;
		}
		this.logger.warn('Reconcile gave up, the active version changed on every pass', {
			agentId,
			passes: MAX_RECONCILE_PASSES,
		});
	}

	private async applyVersion(agentId: string, versionId: string | null): Promise<void> {
		// No active version (unpublished, deleted) means no desired jobs.
		const snapshots = versionId
			? await this.taskSnapshotRepository.findEnabledByVersionId(versionId)
			: [];
		const keptTaskIds = new Set<string>();
		for (const snapshot of snapshots) {
			const desired = await this.desiredJobFor(agentId, snapshot);
			const payload: AgentTaskJobPayload = { agentId, taskId: snapshot.taskId };
			if (snapshot.runAt !== null && Number.isFinite(snapshot.runAt.getTime())) {
				payload.runAt = snapshot.runAt.toISOString();
			}
			await this.provisioner.provision({
				owner: this.owner.member(agentId, snapshot.taskId),
				taskType: AGENT_TASK_TASK_TYPE,
				payload: { ...payload },
				desired: desired ? [desired] : [],
				misfirePolicy: ScheduledJobMisfirePolicy.Skip,
			});
			keptTaskIds.add(snapshot.taskId);
		}

		// Tasks that left the published config (removed, disabled, or the whole
		// version gone) can still hold jobs from an earlier reconcile. The loop
		// above did not touch their members.
		const memberIds = await this.scheduledJobRepository.findOwnerMemberIds(
			this.owner.ref(agentId),
			AGENT_TASK_TASK_TYPE,
		);
		for (const taskId of memberIds) {
			if (keptTaskIds.has(taskId)) continue;
			await this.provisioner.deprovisionOwnerMember(this.owner.member(agentId, taskId));
		}
	}

	/**
	 * Brings stored state in line with the flag at startup. Flag on: backfills
	 * jobs for every published agent, which covers the first flip and rows
	 * missed while this instance was down. Flag off while the scheduler runs:
	 * removes all agent jobs. The executor never claims an unregistered task
	 * type, so leftover rows collect pending occurrences that fire as a storm on
	 * a later flip. The removal is also the rollback path.
	 *
	 * Runs on every main. Provisioning reconciles in place, so concurrent
	 * startups converge.
	 */
	async reconcileAll(): Promise<void> {
		// oxlint-disable-next-line typescript/no-deprecated -- the in-memory scheduler will be removed in a future version
		if (!this.globalConfig.scheduler.enabled) return;

		if (!this.isEnabled()) {
			await this.deprovisionAllAgents();
			return;
		}

		const agentIds = await this.agentRepository.findPublishedAgentIds();
		this.logger.debug('Reconciling durable jobs of published agents', { count: agentIds.length });
		for (const agentId of agentIds) {
			try {
				await this.reconcile(agentId);
			} catch (error) {
				this.logger.error('Failed to reconcile an agent’s durable jobs', {
					agentId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	/**
	 * Walks every agent that owns jobs and removes its agent-task jobs, one page
	 * of owner ids at a time. Jobs of other task types that an agent may own are
	 * outside this flag and stay.
	 */
	private async deprovisionAllAgents(): Promise<void> {
		const pageSize = this.globalConfig.scheduler.ownerReconciliationBatchSize;
		let after: string | undefined;
		let removed = 0;
		for (;;) {
			const agentIds = await this.scheduledJobRepository.findOwnerIds(
				this.owner.ownerType,
				new Date(),
				pageSize,
				after,
			);
			if (agentIds.length === 0) break;

			for (const agentId of agentIds) {
				const result = await this.provisioner.deprovisionOwnerTaskType(
					this.owner.ref(agentId),
					AGENT_TASK_TASK_TYPE,
				);
				removed += result.removed;
			}
			after = agentIds[agentIds.length - 1];
		}

		if (removed > 0) {
			this.logger.info('Removed durable agent-task jobs because the feature is off', { removed });
		}
	}

	/**
	 * Maps one enabled snapshot to a desired job. A snapshot whose cron or
	 * timezone cannot be planned gives no job and a warning. The reconcile of
	 * the agent does not fail, the same as in the in-memory registration path.
	 */
	private async desiredJobFor(
		agentId: string,
		snapshot: AgentTaskSnapshot,
	): Promise<DesiredJob | null> {
		const { taskId, cronExpression, runAt } = snapshot;
		if (runAt !== null) {
			const fireAtMs = runAt instanceof Date ? runAt.getTime() : Date.parse(runAt);
			if (!Number.isFinite(fireAtMs)) return null;
			const fireAt = new Date(fireAtMs);
			const name = agentTaskJobName(agentId, taskId);
			const now = Date.now();
			if (fireAtMs > now) {
				return {
					name,
					schedule: { kind: 'one_off', fireAt },
					firstRunAt: fireAt,
				};
			}

			// Preserve an already-provisioned one-off job while its queued occurrence
			// is within the misfire grace window. Never create a new job for a past instant.
			const misfireGraceMs = this.globalConfig.scheduler.misfireGraceSeconds * 1000;
			if (now - fireAtMs <= misfireGraceMs) {
				const existing = await this.scheduledJobRepository.findManyByOwner(
					this.scheduledJobRepository.manager,
					this.owner.member(agentId, taskId),
				);
				const match = existing.find(
					(job) =>
						job.name === name && job.kind === 'one_off' && job.fireAt?.getTime() === fireAtMs,
				);
				if (match?.nextRunAt) {
					return {
						name,
						schedule: { kind: 'one_off', fireAt },
						firstRunAt: new Date(match.nextRunAt.getTime()),
					};
				}
			}
			return null;
		}

		// Also the type guard that narrows the stored string to a `CronExpression`.
		if (!isValidCronExpression(cronExpression)) {
			this.logger.warn('Skipping task with invalid cron', { taskId, agentId });
			return null;
		}

		const timezone = knownTaskTimezone(snapshot.timezone, taskId, this.logger);
		const schedule = { kind: 'cron' as const, cronExpression, timezone };

		try {
			const firstRunAt = computeFirstRunAt(
				{ ...schedule, timezone: timezone ?? this.globalConfig.generic.timezone },
				new Date(),
			);
			return { name: agentTaskJobName(agentId, taskId), schedule, firstRunAt };
		} catch (error) {
			this.logger.warn('Skipping task whose schedule cannot be planned', {
				taskId,
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
			return null;
		}
	}
}
