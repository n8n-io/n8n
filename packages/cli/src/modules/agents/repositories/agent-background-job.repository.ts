import type { AgentPlanTaskRef, AgentToolOutputFile, AgentToolSkippedFile } from '@n8n/api-types';
import { BaseRepository, chunkIds, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, IsNull, LessThan, Not, type EntityManager } from '@n8n/typeorm';
import { OperationalError, UserError } from '@n8n/errors';

import { APPROVAL_EXPIRED_ERROR } from '../approval/approval-expiry';
import {
	AgentBackgroundJob,
	type AgentBackgroundJobKind,
	type AgentBackgroundJobStatus,
} from '../entities/agent-background-job.entity';
import { AgentCheckpoint } from '../entities/agent-checkpoint.entity';
import { AgentExecution } from '../entities/agent-execution.entity';
import { AgentExecutionThreadRepository } from './agent-execution-thread.repository';
import { AgentPlanRepository } from './agent-plan.repository';

type NewAgentBackgroundJobBase = {
	sourceExecutionId?: string;
	planTask?: AgentPlanTaskRef;
	id: string;
	parentAgentId: string;
	parentThreadId: string;
	parentResourceId: string;
	parentPrincipalHash: string;
	title: string;
};

export type NewSubAgentJob = NewAgentBackgroundJobBase & {
	validatePlanTask?: boolean;
	inheritedPlanTask?: boolean;
	kind: 'subagent';
	subAgentId: string;
	childThreadId: string;
	timeoutAt: Date;
};

export type NewWorkflowJob = NewAgentBackgroundJobBase & {
	kind: 'workflow' | 'approval';
	parentRunId?: string;
	callerExecutionId?: string;
	workflowId: string;
	childExecutionId: string;
	timeoutAt?: Date;
};

export type AgentBackgroundJobSettlement = {
	status: Exclude<AgentBackgroundJobStatus, 'running' | 'suspended' | 'paused'>;
	result?: string | null;
	error?: string | null;
	files?: AgentToolOutputFile[] | null;
	skippedFiles?: AgentToolSkippedFile[] | null;
	/** When the outcome happened. Defaults to now. */
	settledAt?: Date;
};

export type ExpectedBackgroundJobState = {
	status: 'running' | 'suspended' | 'paused';
	timeoutAt?: Date | null;
	pauseRequestId?: string | null;
};

export type BackgroundJobGroupItem = Pick<
	AgentBackgroundJob,
	| 'id'
	| 'kind'
	| 'subAgentId'
	| 'childThreadId'
	| 'title'
	| 'status'
	| 'createdAt'
	| 'updatedAt'
	| 'settledAt'
	| 'notifiedAt'
	| 'pauseRequestId'
	| 'planId'
	| 'planTaskId'
	| 'files'
>;

class AgentBackgroundJobTable extends BaseRepository<AgentBackgroundJob> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentBackgroundJob, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentBackgroundJobRepository {
	private readonly table: AgentBackgroundJobTable;

	constructor(
		dataSource: DataSource,
		transactionRunner: TransactionRunner,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly plans: AgentPlanRepository,
	) {
		this.table = new AgentBackgroundJobTable(dataSource, transactionRunner);
	}

	async insertSubAgentJobIfCapacity(
		job: NewSubAgentJob,
		limit: number,
		ctx: OperationContext,
	): Promise<boolean> {
		return await this.table.runInTransaction(ctx, async (manager, txCtx) => {
			if (!(await this.threadRepository.lockById(job.parentThreadId, txCtx))) {
				throw new UserError('Session not found');
			}

			if ((await this.countActiveSubAgentsByParentThread(job.parentThreadId, txCtx)) >= limit)
				return false;

			const { planTask, validatePlanTask, inheritedPlanTask, ...stored } = job;

			if (validatePlanTask || planTask)
				await this.plans.validateTask(job.parentThreadId, planTask, txCtx, inheritedPlanTask);

			await manager.insert(AgentBackgroundJob, { ...stored, ...planTask, status: 'running' });

			if (planTask) await this.plans.bindJob(job.parentThreadId, planTask, job.id, txCtx);

			return true;
		});
	}

	/**
	 * Insert a workflow job, or read back the job already tracking the same
	 * execution.
	 */
	async insertWorkflowJobOrGetExisting(
		job: NewWorkflowJob,
		ctx: OperationContext,
	): Promise<{ inserted: true } | { inserted: false; existing: AgentBackgroundJob }> {
		await this.table.runInTransaction(ctx, async (manager, txCtx) => {
			await this.threadRepository.lockById(job.parentThreadId, txCtx);

			const { planTask, ...stored } = job;

			if (
				planTask &&
				!(await manager.existsBy(AgentBackgroundJob, { childExecutionId: job.childExecutionId }))
			)
				await this.plans.validateTask(job.parentThreadId, planTask, txCtx, true);

			await manager
				.createQueryBuilder()
				.insert()
				.into(AgentBackgroundJob)
				.values({ ...stored, ...planTask, status: 'running' })
				.orIgnore()
				.execute();

			if (planTask && (await manager.existsBy(AgentBackgroundJob, { id: job.id })))
				await this.plans.bindJob(job.parentThreadId, planTask, job.id, txCtx);

			// The service stops late workflow receipts before returning them to the caller.
		});

		const manager = this.table.managerFor(ctx);
		const inserted = await manager.existsBy(AgentBackgroundJob, { id: job.id });

		if (inserted) return { inserted: true };

		const existing = await manager.findOne(AgentBackgroundJob, {
			where: { childExecutionId: job.childExecutionId },
		});

		if (existing) return { inserted: false, existing };

		throw new OperationalError('Failed to register workflow background job');
	}

	/** Suspended children still occupy a job slot. */
	async countActiveSubAgentsByParentThread(
		parentThreadId: string,
		ctx: OperationContext,
	): Promise<number> {
		return await this.table.managerFor(ctx).count(AgentBackgroundJob, {
			where: { parentThreadId, kind: 'subagent', status: In(['running', 'suspended']) },
		});
	}

	async findByParentThread(
		parentThreadId: string,
		ids: string[] | undefined,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: ids?.length ? { parentThreadId, id: In(ids) } : { parentThreadId },
			order: { createdAt: 'ASC' },
		});
	}

	async findGroupCandidates(
		parentAgentId: string,
		parentThreadId: string,
		ctx: OperationContext,
	): Promise<BackgroundJobGroupItem[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: { parentAgentId, parentThreadId },
			select: [
				'id',
				'kind',
				'subAgentId',
				'childThreadId',
				'title',
				'status',
				'createdAt',
				'updatedAt',
				'settledAt',
				'notifiedAt',
				'pauseRequestId',
				'planId',
				'planTaskId',
				'files',
			],
			order: { createdAt: 'ASC' },
		});
	}

	async findById(id: string, ctx: OperationContext): Promise<AgentBackgroundJob | null> {
		return await this.table.managerFor(ctx).findOneBy(AgentBackgroundJob, { id });
	}

	async findWorkflowJobByExecutionId(
		executionId: string,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob | null> {
		return await this.table
			.managerFor(ctx)
			.findOneBy(AgentBackgroundJob, { childExecutionId: executionId });
	}

	async findUnconsumedApprovalsForAgent(
		agentId: string,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: { kind: 'approval', parentAgentId: agentId, notifiedAt: IsNull() },
		});
	}

	/** Mark the settled approval receipts with these ids as consumed. Active receipts stay unconsumed. */
	async consumeSettledApprovals(ids: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);
		for (const batch of chunkIds(ids)) {
			await manager.update(
				AgentBackgroundJob,
				{
					id: In(batch),
					kind: 'approval',
					status: In(['completed', 'failed', 'cancelled']),
					notifiedAt: IsNull(),
				},
				{ notifiedAt: new Date() },
			);
		}
	}

	async findExecutionIdsRetainedForApproval(ctx: OperationContext): Promise<string[]> {
		const jobs = await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			select: ['childExecutionId', 'callerExecutionId'],
			where: { kind: 'approval', notifiedAt: IsNull() },
		});
		return [
			...new Set(
				jobs.flatMap(({ childExecutionId, callerExecutionId }) =>
					[childExecutionId, callerExecutionId].filter(
						(id): id is string => typeof id === 'string',
					),
				),
			),
		];
	}

	async findUnconsumedSettledApprovals(
		parent: { runId: string; agentId: string } | { threadId: string } | undefined,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: {
				kind: 'approval',
				status: In(['completed', 'failed', 'cancelled']),
				notifiedAt: IsNull(),
				...(parent &&
					('threadId' in parent
						? { parentThreadId: parent.threadId }
						: { parentRunId: parent.runId, parentAgentId: parent.agentId })),
			},
		});
	}

	async consumeApprovalJob(executionId: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).update(
			AgentBackgroundJob,
			{
				childExecutionId: executionId,
				kind: 'approval',
				status: In(['completed', 'failed', 'cancelled']),
			},
			{ notifiedAt: new Date() },
		);
	}

	/** Results and approval requests that still need delivery. */
	async findWakeableUnconsumed(
		parentThreadId: string,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		const manager = this.table.managerFor(ctx);
		return await manager
			.createQueryBuilder(AgentBackgroundJob, 'job')
			.where('job.parentThreadId = :parentThreadId', { parentThreadId })
			.andWhere("job.kind <> 'approval'")
			.andWhere("job.status <> 'running'")
			.andWhere('job.notifiedAt IS NULL')
			.andWhere(`(job.pauseRequestId IS NULL OR NOT EXISTS ${this.activePauseGroup(manager)})`)
			.orderBy('COALESCE(job.settledAt, job.updatedAt)', 'ASC')
			.addOrderBy('job.createdAt', 'ASC')
			.getMany();
	}

	private activePauseGroup(manager: EntityManager): string {
		return manager
			.createQueryBuilder()
			.subQuery()
			.select('1')
			.from(AgentBackgroundJob, 'member')
			.leftJoin(
				AgentExecution,
				'execution',
				"execution.threadId = member.childThreadId AND execution.status = 'running'",
			)
			.where('member.pauseRequestId = job.pauseRequestId')
			.andWhere('member.parentThreadId = job.parentThreadId')
			.andWhere("(member.status IN ('running', 'suspended') OR execution.id IS NOT NULL)")
			.getQuery();
	}

	async markMailConsumed(
		parentThreadId: string,
		ids: string[],
		includePauseReports: boolean,
		ctx: OperationContext,
	): Promise<number> {
		if (ids.length === 0) return 0;

		const query = this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentBackgroundJob)
			.set({ notifiedAt: new Date(), wakeAttemptId: null })
			.where({ parentThreadId, id: In(ids) })
			.andWhere('settledAt IS NOT NULL')
			.andWhere('notifiedAt IS NULL');

		if (!includePauseReports) query.andWhere('pauseRequestId IS NULL');

		const result = await query.execute();

		return result.affected ?? 0;
	}

	/**
	 * Link unconsumed results to a wake attempt before the agent runs. Throws
	 * when a result changed after selection, so the wake does not start.
	 */
	async claimForWake(
		parentThreadId: string,
		ids: string[],
		wakeAttemptId: string,
		ctx: OperationContext,
	): Promise<void> {
		const result = await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.update(AgentBackgroundJob)
			// Keep updatedAt. The wake failure brake must see the same result version.
			.set({ wakeAttemptId, updatedAt: () => '"updatedAt"' })
			.where({ parentThreadId, id: In(ids) })
			.andWhere('settledAt IS NOT NULL')
			.andWhere('notifiedAt IS NULL')
			.andWhere('wakeAttemptId IS NULL')
			.execute();
		if (result.affected !== ids.length) {
			throw new OperationalError('Background job results changed before the wake started');
		}
	}

	/** Make results of a wake attempt that did not reach the agent eligible again. */
	async releaseWakeClaim(
		parentThreadId: string,
		wakeAttemptId: string,
		ctx: OperationContext,
	): Promise<void> {
		// The thread filter uses the parentThreadId indexes.
		await this.table
			.managerFor(ctx)
			.update(
				AgentBackgroundJob,
				{ parentThreadId, wakeAttemptId, notifiedAt: IsNull() },
				{ wakeAttemptId: null, updatedAt: () => '"updatedAt"' },
			);
	}

	async markApprovalDelivered(
		id: string,
		runId: string,
		state: string,
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		await manager
			.createQueryBuilder()
			.update(AgentBackgroundJob)
			.set({ notifiedAt: new Date() })
			.where({ id, status: 'suspended', notifiedAt: IsNull() })
			.andWhere(this.matchCheckpoint(manager), { runId, state, expired: false })
			.execute();
	}

	private matchCheckpoint(manager: EntityManager): string {
		const checkpoint = manager
			.createQueryBuilder()
			.subQuery()
			.select('1')
			.from(AgentCheckpoint, 'checkpoint')
			.where('checkpoint.runId = :runId')
			.andWhere('checkpoint.state = :state')
			.andWhere('checkpoint.expired = :expired')
			.getQuery();

		return `EXISTS ${checkpoint}`;
	}

	/** Threads with results or approvals that still need delivery. */
	async findThreadsWithUnconsumedMail(ctx: OperationContext): Promise<string[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(AgentBackgroundJob, 'job')
			.select('DISTINCT job.parentThreadId', 'parentThreadId')
			.where("job.status <> 'running'")
			.andWhere("job.kind <> 'approval'")
			.andWhere('job.notifiedAt IS NULL')
			.getRawMany<{ parentThreadId: string }>();

		return rows.map(({ parentThreadId }) => parentThreadId);
	}

	async findRunningWorkflowJobByExecutionId(
		executionId: string,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob | null> {
		return await this.table.managerFor(ctx).findOne(AgentBackgroundJob, {
			where: {
				kind: In(['workflow', 'approval']),
				status: 'running',
				childExecutionId: executionId,
			},
		});
	}

	/** Sub-agent jobs that wait on a suspended call: suspended, or paused by a stop. */
	async findWaitingSubAgentJobs(ctx: OperationContext): Promise<AgentBackgroundJob[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: { status: In(['suspended', 'paused']), kind: 'subagent' },
		});
	}

	async findRunningJobs(
		kind: AgentBackgroundJobKind | undefined,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: kind ? { status: 'running', kind } : { status: 'running' },
		});
	}

	async findRequestedPauses(
		parentThreadId: string | undefined,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: {
				kind: 'subagent',
				pauseRequestId: Not(IsNull()),
				status: In(['running', 'suspended', 'paused']),
				...(parentThreadId ? { parentThreadId } : {}),
			},
		});
	}

	async hasRequestedStop(
		parentThreadId: string,
		parentResourceId: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const scope = { parentThreadId, parentResourceId, pauseRequestId: Not(IsNull()) };
		return await this.table.managerFor(ctx).existsBy(AgentBackgroundJob, [
			{ ...scope, kind: 'subagent', status: In(['running', 'suspended', 'paused']) },
			{ ...scope, kind: 'workflow', notifiedAt: IsNull() },
		]);
	}

	async findRequestedStopIds(
		parentThreadId: string,
		parentResourceId: string,
		ctx: OperationContext,
	): Promise<string[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(AgentBackgroundJob, 'job')
			.select('DISTINCT job.pauseRequestId', 'pauseRequestId')
			.where('job.parentThreadId = :parentThreadId', { parentThreadId })
			.andWhere('job.parentResourceId = :parentResourceId', { parentResourceId })
			.andWhere('job.pauseRequestId IS NOT NULL')
			.andWhere(
				"((job.kind = 'subagent' AND job.status IN ('running', 'suspended', 'paused')) OR (job.kind = 'workflow' AND job.notifiedAt IS NULL))",
			)
			.getRawMany<{ pauseRequestId: string | null }>();

		return rows
			.map(({ pauseRequestId }) => pauseRequestId)
			.filter((id): id is string => id !== null)
			.sort();
	}

	async findSettledSubAgentsWithCheckpoints(ctx: OperationContext): Promise<AgentBackgroundJob[]> {
		const manager = this.table.managerFor(ctx);
		// Use EXISTS, not a join with DISTINCT: Postgres cannot compare the json columns.
		const checkpoint = manager
			.createQueryBuilder()
			.subQuery()
			.select('1')
			.from(AgentCheckpoint, 'checkpoint')
			.where('checkpoint.agentId = job.subAgentId')
			.andWhere('checkpoint.threadId = job.childThreadId')
			.andWhere('checkpoint.state IS NOT NULL')
			.getQuery();
		return await manager
			.createQueryBuilder(AgentBackgroundJob, 'job')
			.where("job.kind = 'subagent'")
			.andWhere("job.status NOT IN ('running', 'suspended', 'paused')")
			.andWhere(`EXISTS ${checkpoint}`)
			.getMany();
	}

	async findPausedWithoutCheckpoint(
		updatedAfter: Date,
		parentThreadId: string | undefined,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		const manager = this.table.managerFor(ctx);
		const checkpoint = manager
			.createQueryBuilder()
			.subQuery()
			.select('1')
			.from(AgentCheckpoint, 'checkpoint')
			.where('checkpoint.agentId = job.subAgentId')
			.andWhere('checkpoint.threadId = job.childThreadId')
			.andWhere('checkpoint.expired = :expired')
			.andWhere('checkpoint.state IS NOT NULL')
			.andWhere('checkpoint.updatedAt > :updatedAfter')
			.getQuery();

		const query = manager
			.createQueryBuilder(AgentBackgroundJob, 'job')
			.where({ kind: 'subagent', status: 'paused' })
			.andWhere(`NOT EXISTS ${checkpoint}`, { expired: false, updatedAfter });

		if (parentThreadId) query.andWhere('job.parentThreadId = :parentThreadId', { parentThreadId });

		return await query.getMany();
	}

	/** Active jobs whose execution or approval deadline has passed. */
	async findActivePastTimeout(now: Date, ctx: OperationContext): Promise<AgentBackgroundJob[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: { status: In(['running', 'suspended']), timeoutAt: LessThan(now) },
		});
	}

	async findUnconsumedApprovalsPastTimeout(
		now: Date,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		return await this.table.managerFor(ctx).find(AgentBackgroundJob, {
			where: [
				{
					kind: 'approval',
					status: 'running',
					timeoutAt: LessThan(now),
					notifiedAt: IsNull(),
				},
				{
					kind: 'approval',
					status: 'failed',
					error: APPROVAL_EXPIRED_ERROR,
					timeoutAt: LessThan(now),
					notifiedAt: IsNull(),
				},
			],
		});
	}

	async suspendIfRunning(
		id: string,
		timeoutAt: Date,
		runId: string,
		state: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const manager = this.table.managerFor(ctx);
		const result = await manager
			.createQueryBuilder()
			.update(AgentBackgroundJob)
			.set({ status: 'suspended', timeoutAt, notifiedAt: null })
			.where({ id, status: 'running' })
			.andWhere(this.matchCheckpoint(manager), { runId, state, expired: false })
			.execute();

		return result.affected === 1;
	}

	async resumeIfSuspended(id: string, timeoutAt: Date, ctx: OperationContext): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(
				AgentBackgroundJob,
				{ id, status: 'suspended', pauseRequestId: IsNull() },
				{ status: 'running', timeoutAt, notifiedAt: null },
			);

		return result.affected === 1;
	}

	async requestPauseForActiveJobs(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId: string,
		pauseRequestId: string,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.runInTransaction(ctx, async (manager, txCtx) => {
			await this.threadRepository.lockById(parentThreadId, txCtx);

			await manager
				.createQueryBuilder()
				.update(AgentBackgroundJob)
				.set({ pauseRequestId, notifiedAt: null })
				.where({
					parentAgentId,
					parentThreadId,
					parentResourceId,
				})
				.andWhere("status IN ('running', 'suspended')")
				// Keep the existing Stop group until its notification is delivered.
				.andWhere('(pauseRequestId IS NULL OR notifiedAt IS NOT NULL)')
				.execute();
		});
	}

	async requestPauseForCapturedJobs(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId: string,
		pauseRequestId: string,
		jobIds: string[],
		ctx: OperationContext,
	): Promise<void> {
		await this.table.runInTransaction(ctx, async (manager, txCtx) => {
			await this.threadRepository.lockById(parentThreadId, txCtx);

			await manager
				.createQueryBuilder()
				.update(AgentBackgroundJob)
				.set({ pauseRequestId, notifiedAt: null })
				.where({ parentAgentId, parentThreadId, parentResourceId, id: In(jobIds) })
				// Include unreported results from jobs that finished after capture.
				.andWhere("(status IN ('running', 'suspended') OR notifiedAt IS NULL)")
				.execute();
		});
	}

	async pauseIfRequested(
		job: AgentBackgroundJob,
		resultText: string,
		runId: string,
		state: string,
		ctx: OperationContext,
	): Promise<boolean> {
		const manager = this.table.managerFor(ctx);
		const running = manager
			.createQueryBuilder()
			.subQuery()
			.select('1')
			.from(AgentExecution, 'execution')
			.where('execution.threadId = :childThreadId')
			.andWhere("execution.status = 'running'")
			.getQuery();
		const result = await manager
			.createQueryBuilder()
			.update(AgentBackgroundJob)
			.set({
				status: 'paused',
				result: resultText,
				timeoutAt: null,
				settledAt: new Date(),
				notifiedAt: null,
			})
			.where({ id: job.id, status: In(['running', 'suspended']), pauseRequestId: Not(IsNull()) })
			.andWhere('notifiedAt IS NULL')
			.andWhere(this.matchCheckpoint(manager), { runId, state, expired: false })
			.andWhere(`NOT EXISTS ${running}`, { childThreadId: job.childThreadId })
			.execute();
		return result.affected === 1;
	}

	async resumeIfPaused(
		id: string,
		pauseRequestId: string,
		status: 'running' | 'suspended',
		timeoutAt: Date,
		reservationTimeoutAt: Date | undefined,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table.managerFor(ctx).update(
			AgentBackgroundJob,
			{
				id,
				status: reservationTimeoutAt ? 'suspended' : 'paused',
				pauseRequestId,
				notifiedAt: Not(IsNull()),
				...(reservationTimeoutAt ? { timeoutAt: reservationTimeoutAt } : {}),
			},
			{ status, pauseRequestId: null, timeoutAt, settledAt: null, notifiedAt: null, result: null },
		);
		return result.affected === 1;
	}

	async reservePausedGroup(
		parentThreadId: string,
		pauseRequestId: string,
		ids: string[],
		timeoutAt: Date,
		limit: number,
		ctx: OperationContext,
	): Promise<'reserved' | 'limit-reached' | 'changed'> {
		return await this.table.runInTransaction(ctx, async (manager, txCtx) => {
			if (!(await this.threadRepository.lockById(parentThreadId, txCtx))) return 'changed';
			const requested = await manager.find(AgentBackgroundJob, {
				where: { parentThreadId, pauseRequestId: Not(IsNull()) },
			});
			const jobs = requested.filter(
				(job) =>
					job.kind === 'subagent' &&
					job.pauseRequestId === pauseRequestId &&
					job.status === 'paused',
			);
			const first = jobs[0];
			if (
				!first ||
				jobs.length !== ids.length ||
				jobs.some((job) => !ids.includes(job.id)) ||
				requested.some(
					(job) =>
						job.parentAgentId === first.parentAgentId &&
						job.parentResourceId === first.parentResourceId &&
						(job.status === 'running' || job.status === 'suspended' || !job.notifiedAt),
				)
			)
				return 'changed';
			if (
				(await this.countActiveSubAgentsByParentThread(parentThreadId, txCtx)) + jobs.length >
				limit
			)
				return 'limit-reached';
			await manager.update(
				AgentBackgroundJob,
				{ id: In(ids), parentThreadId, status: 'paused', pauseRequestId },
				{ status: 'suspended', timeoutAt },
			);
			return 'reserved';
		});
	}

	async reservePlanJobs(
		threadId: string,
		stopId: string,
		ids: string[],
		timeoutAt: Date,
		limit: number,
		ctx: OperationContext,
	) {
		return await this.table.runInTransaction(ctx, async (manager, txCtx) => {
			await this.threadRepository.lockById(threadId, txCtx);

			const stop = await this.threadRepository.findTaskStop(threadId, txCtx);

			if (stop?.pause.id !== stopId || !stop.pause.resumedAt) return 'changed' as const;

			if (!ids.length) return 'reserved' as const;

			const jobs = await manager.find(AgentBackgroundJob, { where: { id: In(ids) } });

			if (
				jobs.length !== ids.length ||
				jobs.some((job) => job.status !== 'paused' || !job.pauseRequestId || !job.notifiedAt)
			)
				return 'changed' as const;

			for (const parentThreadId of new Set(jobs.map((job) => job.parentThreadId))) {
				const selected = jobs.filter((job) => job.parentThreadId === parentThreadId).length;

				if (
					(await this.countActiveSubAgentsByParentThread(parentThreadId, txCtx)) + selected >
					limit
				)
					return 'limit-reached' as const;
			}

			await manager.update(AgentBackgroundJob, { id: In(ids) }, { status: 'suspended', timeoutAt });

			return 'reserved' as const;
		});
	}

	async releasePausedResume(
		id: string,
		pauseRequestId: string,
		timeoutAt: Date,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table
			.managerFor(ctx)
			.update(
				AgentBackgroundJob,
				{ id, status: 'suspended', pauseRequestId, timeoutAt, notifiedAt: Not(IsNull()) },
				{ status: 'paused', timeoutAt: null },
			);
		return result.affected === 1;
	}

	async retainLatestStopGroup(
		parentAgentId: string,
		parentThreadId: string,
		parentResourceId: string,
		replacementNotice: string,
		ctx: OperationContext,
	): Promise<AgentBackgroundJob[]> {
		return await this.table.runInTransaction(ctx, async (manager, txCtx) => {
			await this.threadRepository.lockById(parentThreadId, txCtx);
			const scope = { parentAgentId, parentThreadId, parentResourceId };
			const latest = await manager
				.createQueryBuilder(AgentBackgroundJob, 'job')
				.where({ ...scope, pauseRequestId: Not(IsNull()) })
				.andWhere(`NOT EXISTS ${this.activePauseGroup(manager)}`)
				.orderBy(
					"CASE WHEN SUBSTR(CAST(job.pauseRequestId AS text), 15, 1) = '7' THEN 1 ELSE 0 END",
					'DESC',
				)
				.addOrderBy('job.pauseRequestId', 'DESC')
				.getOne();
			if (!latest?.pauseRequestId) return [];
			const latestId = latest.pauseRequestId;
			const older = (
				await manager.find(AgentBackgroundJob, {
					where: { ...scope, kind: 'subagent', status: 'paused', pauseRequestId: Not(IsNull()) },
				})
			).filter((job) => {
				if (job.planId || !job.pauseRequestId || job.pauseRequestId === latestId) return false;

				if (job.pauseRequestId[14] !== '7') return true;
				return latestId[14] === '7' && job.pauseRequestId < latestId;
			});

			if (older.length === 0) return [];
			await manager.update(
				AgentBackgroundJob,
				{ id: In(older.map((job) => job.id)), status: 'paused' },
				{
					status: 'cancelled',
					result: null,
					error: replacementNotice,
					settledAt: new Date(),
					notifiedAt: () => 'COALESCE("notifiedAt", CURRENT_TIMESTAMP)',
				},
			);
			if (!latest.result?.includes(replacementNotice)) {
				await manager.update(
					AgentBackgroundJob,
					{ id: latest.id, status: latest.status, pauseRequestId: latestId },
					{ result: `${latest.result ?? ''}\n${replacementNotice}` },
				);
			}
			return older;
		});
	}

	/**
	 * Settle the job if it is still active. Every writer that ends a job —
	 * child settle, cancel, timeout, sweeper reconciliation — funnels through
	 * this guarded update, so the first writer wins and the rest are no-ops.
	 */
	async settleIfActive(
		id: string,
		settlement: AgentBackgroundJobSettlement,
		expected: ExpectedBackgroundJobState | undefined,
		ctx: OperationContext,
	): Promise<boolean> {
		const result = await this.table.managerFor(ctx).update(
			AgentBackgroundJob,
			{
				id,
				status: expected?.status ?? In(['running', 'suspended', 'paused']),
				...(expected?.timeoutAt !== undefined ? { timeoutAt: expected.timeoutAt ?? IsNull() } : {}),
				...(expected?.pauseRequestId !== undefined
					? { pauseRequestId: expected.pauseRequestId ?? IsNull() }
					: {}),
			},
			{
				status: settlement.status,
				result: settlement.result ?? (settlement.status === 'cancelled' ? () => '"result"' : null),
				error: settlement.error ?? null,
				files: settlement.files ?? null,
				skippedFiles: settlement.skippedFiles ?? null,
				settledAt: settlement.settledAt ?? new Date(),
				notifiedAt:
					settlement.status === 'cancelled' || expected?.status === 'paused'
						? () =>
								'CASE WHEN "status" = \'paused\' OR "pauseRequestId" IS NOT NULL THEN "notifiedAt" ELSE NULL END'
						: null,
			},
		);

		return result.affected === 1;
	}

	async preserveLateCompletedResult(
		id: string,
		result: string,
		ctx: OperationContext,
	): Promise<void> {
		// A confirmed output remains useful even when cancellation won the terminal-state race.
		await this.table
			.managerFor(ctx)
			.update(AgentBackgroundJob, { id, status: 'cancelled', result: IsNull() }, { result });
	}

	/** Delete settled jobs older than the cutoff only if their results are marked as delivered. */
	async deleteSettledBefore(cutoff: Date, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentBackgroundJob, {
			status: In(['completed', 'failed', 'cancelled']),
			settledAt: LessThan(cutoff),
			planId: IsNull(),
			notifiedAt: Not(IsNull()),
		});
	}

	async deleteByParentThreadIds(parentThreadIds: string[], ctx: OperationContext): Promise<void> {
		const manager = this.table.managerFor(ctx);
		for (const batch of chunkIds(parentThreadIds)) {
			await manager.delete(AgentBackgroundJob, { parentThreadId: In(batch) });
		}
	}
}
