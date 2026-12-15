import type { AgentTaskDto, CreateAgentTaskDto, UpdateAgentTaskDto } from '@n8n/api-types';
import { agentTaskSchema, isValidTimeZone } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { TransactionRunner, type User } from '@n8n/db';
import {
	OnLeaderStepdown,
	OnLeaderTakeover,
	OnPubSubEvent,
	OnShutdown,
	type PubSubCommandMap,
} from '@n8n/decorators';
import { Service } from '@n8n/di';
import { IsNull, Not } from '@n8n/typeorm';
import { randomUUID } from 'crypto';
import { DateTime } from 'luxon';
import { InstanceSettings, ScheduledTaskManager, type ScheduledTaskGroup } from 'n8n-core';

import { BadRequestError, NotFoundError } from '@n8n/errors';

import {
	type AgentMutationTelemetryContext,
	buildAgentMutationEvent,
} from './agent-modification-telemetry.service';
import { AgentDefinitionService } from './agent-definition.service';
import { AgentExecutionOrchestratorService } from './agent-execution-orchestrator.service';
import { AgentChangePublisher } from './agent-change-publisher.service';
import { AgentSaveCompletionService } from './agent-save-completion.service';
import { AgentSkillRefsService } from './agent-skill-refs.service';
import { AgentsSettingsService } from './agents-settings.service';
import { AgentTaskJobRegistrar } from './scheduling/agent-task-job-registrar';
import { knownTaskTimezone } from './scheduling/task-timezone';
import { isProjectAgent, type ProjectAgent } from './entities/agent.entity';
import { AgentTask } from './entities/agent-task.entity';
import type { AgentTaskSnapshot } from './entities/agent-task-snapshot.entity';
import { isValidCronExpression } from './integrations/cron-validation';
import { AgentRepository } from './repositories/agent.repository';
import { getAgentOrThrow } from './utils/get-agent-or-throw';
import { getAgentTaskBody } from './utils/agent-definition';
import { getAgentConfigHash } from './utils/agent-config-hash';
import { composeJsonConfig } from './json-config/agent-config-composition';
import type { AgentSkillRefs } from './json-config/agent-document';
import {
	type AgentTaskRunLockHandle,
	AgentTaskRunLockRepository,
} from './repositories/agent-task-run-lock.repository';
import { AgentTaskSnapshotRepository } from './repositories/agent-task-snapshot.repository';
import { AgentTaskRepository } from './repositories/agent-task.repository';
import { markAgentDraftDirty, saveAgentDraftFenced } from './utils/agent-draft.utils';
import { taskRunMemoryResourceId } from './utils/agent-memory-scope';
import { generateAgentResourceId } from './utils/agent-resource-id';

const TASK_RUN_LOCK_TTL_MS = 5 * 60 * 1000;
const TASK_RUN_LOCK_RENEW_MS = 60 * 1000;
const AGENT_TASK_SCHEDULE_GROUP_TYPE = 'agent-task';

const agentTaskScheduleGroup = (agentId: string): ScheduledTaskGroup => ({
	type: AGENT_TASK_SCHEDULE_GROUP_TYPE,
	id: agentId,
});

/**
 * The published snapshot determines the schedule, body and enabled state.
 * Deletion cancels one-time tasks immediately. Other changes take effect on
 * publication. Manual runs use the draft and do not claim scheduled runs.
 */
@Service()
export class AgentTaskService {
	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly taskRepository: AgentTaskRepository,
		private readonly taskSnapshotRepository: AgentTaskSnapshotRepository,
		private readonly taskRunLockRepository: AgentTaskRunLockRepository,
		private readonly agentRepository: AgentRepository,
		private readonly agentExecutionOrchestratorService: AgentExecutionOrchestratorService,
		private readonly instanceSettings: InstanceSettings,
		private readonly scheduledTaskManager: ScheduledTaskManager,
		private readonly changePublisher: AgentChangePublisher,
		private readonly durableJobRegistrar: AgentTaskJobRegistrar,
		private readonly saveCompletion: AgentSaveCompletionService,
		private readonly settingsService: AgentsSettingsService,
		private readonly transactionRunner: TransactionRunner,
		private readonly agentSkillRefs: AgentSkillRefsService,
		private readonly definitionService: AgentDefinitionService,
	) {}

	// ── CRUD ──────────────────────────────────────────────────────────────

	async list(agentId: string): Promise<AgentTaskDto[]> {
		const tasks = await this.taskRepository.findByAgentId(agentId);
		const lastRuns = tasks.some((task) => task.runAt)
			? await this.taskRepository.findLastRuns(agentId)
			: undefined;
		return tasks.map((task) => ({
			...this.toDto(task),
			lastRunAt: task.runAt ? (lastRuns?.get(task.id) ?? null) : null,
		}));
	}

	async findImportIdOwners(taskIds: string[]): Promise<Array<Pick<AgentTask, 'id' | 'agentId'>>> {
		return await this.taskRepository.findImportIdOwners(taskIds);
	}

	/**
	 * Create a task body and attach a `{ type:'task', id, enabled }` ref to the
	 * agent's draft config in one transaction. Does not register a cron job —
	 * scheduling follows the published config (see `registerEnabledForAgent`).
	 */
	async create(
		agentId: string,
		projectId: string,
		dto: CreateAgentTaskDto,
		context: AgentMutationTelemetryContext,
	): Promise<AgentTaskDto> {
		const { tasks } = await this.createTasksBatch(agentId, projectId, [dto], context);
		return tasks[0];
	}

	/**
	 * Create multiple task bodies and attach their `{ type:'task', id, enabled }`
	 * refs to the agent's draft config in one transaction. Scoped to
	 * `projectId` to match the builder tool's existing project check. Does not
	 * register cron jobs — scheduling follows the published config.
	 */
	async createTasks(
		agentId: string,
		projectId: string,
		dtos: CreateAgentTaskDto[],
		context: AgentMutationTelemetryContext,
	): Promise<{ tasks: AgentTaskDto[]; configHash: string | null }> {
		const { tasks, agent, skillRefs } = await this.createTasksBatch(
			agentId,
			projectId,
			dtos,
			context,
		);
		return { tasks, configHash: getAgentConfigHash(composeJsonConfig(agent, skillRefs)) };
	}

	/**
	 * Shared implementation behind `create` and `createTasks`. Rejects an empty
	 * batch before loading the agent. All-or-nothing: every cron is validated
	 * before any row is created, so an invalid item leaves the agent untouched.
	 *
	 * Task rows and the agent config refs are saved in one transaction.
	 */
	private async createTasksBatch(
		agentId: string,
		projectId: string,
		dtos: CreateAgentTaskDto[],
		context: AgentMutationTelemetryContext,
	): Promise<{ tasks: AgentTaskDto[]; agent: ProjectAgent; skillRefs: AgentSkillRefs }> {
		if (dtos.length === 0) {
			throw new BadRequestError('At least one task is required');
		}

		for (const dto of dtos) this.validateTask(dto, true);
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		this.assertAgentHasConfig(agent.schema !== null);

		const skillRefs = await this.agentSkillRefs.refsForDraft(agent, {});

		const tasks = dtos.map((dto) => {
			const taskId = generateAgentResourceId(
				'task',
				(agent.schema?.tasks ?? []).map((ref) => ref.id),
			);
			this.attachTaskRef(agent, taskId, dto.enabled ?? true);
			const body = getAgentTaskBody(dto);
			return this.taskRepository.create({
				id: taskId,
				agentId,
				...body,
				runAt: body.runAt !== undefined ? new Date(body.runAt) : null,
			});
		});

		markAgentDraftDirty(agent);

		await this.transactionRunner.run({}, async (ctx) => {
			await saveAgentDraftFenced(this.agentRepository, agent, ctx);
			await this.taskRepository.saveDefinitions(tasks, ctx);
			await this.definitionService.captureVersion(agent, context.user, ctx, context.modifiedBy);
		});
		await this.saveCompletion.taskSaved(
			buildAgentMutationEvent(agent, skillRefs, projectId, context, ['tasks']),
			context.pushRef,
		);

		this.logger.debug('[AgentTaskService] Created tasks', {
			agentId,
			taskIds: tasks.map((task) => task.id),
		});
		return { tasks: tasks.map((task) => this.toDto(task)), agent, skillRefs };
	}

	/**
	 * Update a task body (name/objective/cron/timezone) in the draft. Marks the agent draft
	 * dirty but does NOT touch live scheduling: scheduled runs read the published
	 * task snapshot rows, so any body edit only takes effect on the next
	 * (re)publish — the "republish to apply" contract. Manual "Run now" uses the
	 * draft body immediately.
	 */
	async update(
		agentId: string,
		projectId: string,
		taskId: string,
		dto: UpdateAgentTaskDto,
		context: AgentMutationTelemetryContext,
	): Promise<AgentTaskDto> {
		const { task } = await this.updateWithChange(agentId, projectId, taskId, dto, context);
		return task;
	}

	async updateWithChange(
		agentId: string,
		projectId: string,
		taskId: string,
		dto: UpdateAgentTaskDto,
		context: AgentMutationTelemetryContext,
	): Promise<{ task: AgentTaskDto; changed: boolean }> {
		// Read the revision before the task to detect concurrent replacements.
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);
		const task = await this.getOrThrow(agentId, taskId);

		const changed = this.applyTaskUpdates(task, dto);

		// Skip the draft version change and writes when no field changed.
		if (!changed) return { task: this.toDto(task), changed: false };

		const skillRefs = await this.agentSkillRefs.refsForDraft(agent, {});

		const saved = await this.transactionRunner.run({}, async (ctx) => {
			markAgentDraftDirty(agent);
			await saveAgentDraftFenced(this.agentRepository, agent, ctx);
			const [savedTask] = await this.taskRepository.saveDefinitions([task], ctx);
			await this.definitionService.captureVersion(agent, context.user, ctx, context.modifiedBy);
			return savedTask;
		});
		await this.saveCompletion.taskSaved(
			buildAgentMutationEvent(agent, skillRefs, projectId, context, ['tasks']),
			context.pushRef,
		);

		return { task: this.toDto(saved), changed: true };
	}

	/** Delete a task body and remove its config ref in one transaction. */
	async delete(
		agentId: string,
		projectId: string,
		taskId: string,
		context: AgentMutationTelemetryContext,
	): Promise<void> {
		await this.getOrThrow(agentId, taskId);
		const agent = await getAgentOrThrow(this.agentRepository, agentId, projectId);

		const skillRefs = await this.agentSkillRefs.refsForDraft(agent, {});

		if (agent.schema?.tasks) {
			agent.schema.tasks = agent.schema.tasks.filter((ref) => ref.id !== taskId);
		}
		markAgentDraftDirty(agent);

		await this.transactionRunner.run({}, async (ctx) => {
			await saveAgentDraftFenced(this.agentRepository, agent, ctx);
			await this.taskRepository.deleteForAgent(agentId, [taskId], ctx);
			await this.definitionService.captureVersion(agent, context.user, ctx, context.modifiedBy);
		});
		await this.saveCompletion.taskSaved(
			buildAgentMutationEvent(agent, skillRefs, projectId, context, ['tasks']),
			context.pushRef,
		);

		// Unlike a recurring cron, a deleted one-time task must stop immediately.
		if (agent.activeVersionId) {
			const snapshot = await this.taskSnapshotRepository.findByVersionAndTaskId(
				agent.activeVersionId,
				taskId,
			);
			if (snapshot?.runAt) {
				// The claim also checks for deletion if the scheduler is unavailable.
				await this.requestReconcile(agentId).catch((error) =>
					this.logger.warn('Failed to cancel a deleted task schedule', { agentId, taskId, error }),
				);
			}
		}
		this.logger.debug('[AgentTaskService] Deleted task', { agentId, taskId });
	}

	private attachTaskRef(agent: ProjectAgent, taskId: string, enabled: boolean): void {
		if (!agent.schema) throw new BadRequestError('Agent has no config yet');
		agent.schema.tasks = [
			...(agent.schema.tasks ?? []).filter((ref) => ref.id !== taskId),
			{ type: 'task', id: taskId, enabled },
		];
	}

	// ── Scheduling lifecycle ──────────────────────────────────────────────

	/**
	 * Reconcile an agent's task crons after a publish/unpublish/delete: apply the
	 * change locally when this main is leader and, in multi-main mode, broadcast
	 * so the leader picks it up even when a follower handled the HTTP request.
	 * `registerEnabledForAgent` is idempotent, so a self-delivered broadcast is
	 * harmless.
	 */
	async requestReconcile(agentId: string): Promise<void> {
		// Durable scheduling is database state. The main that handles the request
		// writes it directly. There is no cron to register and no peer to broadcast to.
		if (this.durableJobRegistrar.isEnabled()) {
			await this.durableJobRegistrar.reconcile(agentId);
			return;
		}

		await this.registerEnabledForAgent(agentId);
		this.broadcastTasksChanged(agentId);
	}

	/**
	 * Reconcile an agent's cron jobs against its PUBLISHED config. Registers
	 * enabled task snapshots and stops jobs that are no longer enabled/present on
	 * the leader; deregisters everything when the agent is unpublished or gone.
	 * Used by the local lifecycle path and the pubsub reconcile handler.
	 */
	async registerEnabledForAgent(agentId: string): Promise<void> {
		// With durable scheduling on, no main can hold in-memory crons. If the
		// leader registers them next to the durable jobs, every task runs twice
		// per tick.
		if (this.durableJobRegistrar.isEnabled()) return;

		const agent = await this.agentRepository.findOne({
			where: { id: agentId },
			relations: { activeVersion: true },
		});
		if (!agent?.activeVersionId || !isProjectAgent(agent)) {
			this.deregisterAgentTasks(agentId);
			return;
		}
		await this.reconcileAgent(agent);
	}

	/**
	 * Apply a peer main's task reconcile. In durable mode, a broadcast only comes
	 * from a peer on the legacy path (for example during a rolling upgrade), so
	 * reconcile the durable jobs of the agent instead of dropping the update. In
	 * legacy mode, registration is leader-only, so followers receive the event
	 * but do not own live task cron jobs.
	 */
	@OnPubSubEvent('agent-tasks-changed', { instanceType: 'main' })
	async handleTasksChanged(payload: PubSubCommandMap['agent-tasks-changed']): Promise<void> {
		if (this.durableJobRegistrar.isEnabled()) {
			await this.durableJobRegistrar.reconcile(payload.agentId);
			return;
		}

		await this.registerEnabledForAgent(payload.agentId);
	}

	/** Broadcast a task reconcile to peer mains (no-op outside multi-main). */
	private broadcastTasksChanged(agentId: string): void {
		void this.changePublisher.publish({ command: 'agent-tasks-changed', payload: { agentId } });
	}

	/** Stop all cron jobs belonging to an agent — called on unpublish/agent delete. */
	deregisterAgentTasks(agentId: string): void {
		const group = agentTaskScheduleGroup(agentId);
		const taskIds = this.scheduledTaskManager.getTargetIds(group);
		if (!this.scheduledTaskManager.deregisterGroup(group)) return;

		for (const taskId of taskIds) {
			this.logger.info('[AgentTaskService] Deregistered task', { taskId });
		}
	}

	@OnLeaderTakeover()
	async reconnectAll(): Promise<void> {
		// Durable jobs live in the database and survive leader changes. There is
		// nothing to rebuild on takeover.
		if (this.durableJobRegistrar.isEnabled()) return;

		const agents = (
			await this.agentRepository.find({
				where: { activeVersionId: Not(IsNull()) },
				relations: { activeVersion: true },
			})
		).filter(isProjectAgent);
		this.logger.debug('[AgentTaskService] Reconnecting published agents', { count: agents.length });
		for (const agent of agents) {
			try {
				await this.reconcileAgent(agent);
			} catch (error) {
				this.logger.error('[AgentTaskService] Failed to reconnect agent tasks', {
					agentId: agent.id,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}
	}

	@OnLeaderStepdown()
	@OnShutdown()
	stopAll(): void {
		this.scheduledTaskManager.deregisterGroups(AGENT_TASK_SCHEDULE_GROUP_TYPE);
	}

	/** Register the agent's published + enabled tasks; stop any that no longer qualify. */
	private async reconcileAgent(agent: ProjectAgent): Promise<void> {
		// Only the leader owns task crons — a cron firing on multiple mains would
		// run the agent twice per tick. Followers skip registration entirely; the
		// leader applies the change via the `agent-tasks-changed` pubsub reconcile.
		// A former leader drops its jobs via @OnLeaderStepdown/@OnShutdown.
		if (!this.instanceSettings.isLeader) return;

		if (!agent.activeVersionId) {
			this.deregisterAgentTasks(agent.id);
			return;
		}

		const snapshots = await this.taskSnapshotRepository.findEnabledByVersionId(
			agent.activeVersionId,
		);
		const enabledIds = new Set(snapshots.map((snapshot) => snapshot.taskId));

		for (const taskId of this.scheduledTaskManager.getTargetIds(agentTaskScheduleGroup(agent.id))) {
			if (!enabledIds.has(taskId)) this.deregister(agent.id, taskId);
		}

		if (enabledIds.size === 0) return;

		// Bodies come from PUBLISHED snapshot rows, so cron/name/objective/timezone
		// are all frozen at publish time; draft edits only apply on the next publish.
		for (const snapshot of snapshots) {
			this.registerOrRefresh(agent.id, snapshot);
		}
	}

	private registerOrRefresh(agentId: string, snapshot: AgentTaskSnapshot): void {
		const { taskId, cronExpression, runAt } = snapshot;
		const runAtIso = runAt ? runAt.toISOString() : undefined;
		this.deregister(agentId, taskId);
		const onTick = () => {
			void this.startScheduledRun(agentId, taskId, runAtIso).catch((error: unknown) => {
				this.logger.error('[AgentTaskService] Scheduled task claim failed', {
					taskId,
					agentId,
					error: error instanceof Error ? error.message : String(error),
				});
			});
		};
		if (runAt) {
			this.scheduledTaskManager.registerOnce(
				agentTaskScheduleGroup(agentId),
				taskId,
				runAt,
				onTick,
			);
			return;
		}
		if (!isValidCronExpression(cronExpression)) {
			this.logger.warn('[AgentTaskService] Skipping task with invalid cron', { taskId });
			return;
		}

		const timezone = this.resolveTaskTimezone(snapshot.timezone, taskId);
		const registered = this.scheduledTaskManager.register(
			{
				group: agentTaskScheduleGroup(agentId),
				targetId: taskId,
				expression: cronExpression,
				timezone,
			},
			onTick,
		);
		if (!registered) return;

		this.logger.info('[AgentTaskService] Registered task', {
			taskId,
			agentId,
			cronExpression,
			timezone,
		});
	}

	private deregister(agentId: string, taskId: string): void {
		const group = agentTaskScheduleGroup(agentId);
		if (!this.scheduledTaskManager.hasTarget(group, taskId)) return;

		this.scheduledTaskManager.deregisterTarget(group, taskId);
		this.logger.info('[AgentTaskService] Deregistered task', { taskId });
	}

	// ── Run ───────────────────────────────────────────────────────────────

	/**
	 * Checks that the task is still published and enabled, takes the run lock,
	 * and starts the task run in the background. Resolves as soon as the lock
	 * decision is made. Both schedulers enter here: the in-memory cron and the
	 * durable handler. The handler must report its dispatch decision within the
	 * lease of the occurrence, so it cannot wait for a run that takes minutes.
	 *
	 * A `stale` task drops its in-memory cron here; the durable handler removes
	 * its own job. A lock-acquisition error propagates to the caller. The
	 * background continuation logs run errors. It also renews the lock while the
	 * run lasts, and releases the lock after the run.
	 */
	async startScheduledRun(
		agentId: string,
		taskId: string,
		runAt?: string,
	): Promise<'started' | 'skipped-active' | 'skipped-disabled' | 'stale'> {
		if (!(await this.settingsService.getEnabled())) return 'skipped-disabled';

		// Body comes from the PUBLISHED snapshot row, so name/objective/cron
		// reflect publish time rather than live draft edits.
		const agent = await this.agentRepository.findOne({ where: { id: agentId } });
		const snapshot = agent?.activeVersionId
			? await this.taskSnapshotRepository.findByVersionAndTaskId(agent.activeVersionId, taskId)
			: null;
		if (!agent?.activeVersionId || !snapshot?.enabled || !isProjectAgent(agent)) {
			this.logger.warn('[AgentTaskService] Task fired but is no longer published and enabled', {
				taskId,
				agentId,
			});
			this.deregister(agentId, taskId);
			return 'stale';
		}

		// A queued occurrence can outlive a switch between schedule types.
		if (snapshot.runAt?.toISOString() !== runAt) return 'stale';
		if (runAt !== undefined) {
			const maxDelayMs = this.globalConfig.scheduler.misfireGraceSeconds * 1000;
			const delay = Date.now() - Date.parse(runAt);
			if (!(delay >= 0 && delay <= maxDelayMs)) {
				this.logger.warn('[AgentTaskService] Skipping one-time task outside misfire grace window', {
					taskId,
					agentId,
					runAt,
					delayMs: delay,
					maxDelayMs,
				});
				return 'stale';
			}
			// Commit before dispatch. Unlike a cron lock, this claim never expires.
			const claimed = await this.taskRepository.claimOneTime(
				agentId,
				taskId,
				runAt,
				agent.activeVersionId,
			);
			if (!claimed) return 'stale';
			void this.runScheduledTask(agent, snapshot);
			return 'started';
		}

		const holderId = randomUUID();
		const lock = await this.taskRunLockRepository.acquire(agentId, taskId, {
			holderId,
			ttlMs: TASK_RUN_LOCK_TTL_MS,
		});
		if (!lock) {
			this.logger.info('[AgentTaskService] Skipping task because previous run is still active', {
				taskId,
				agentId,
			});
			return 'skipped-active';
		}

		void this.runScheduledTask(agent, snapshot, lock);
		return 'started';
	}

	private startTaskRunLockRenewal(lock: AgentTaskRunLockHandle): ReturnType<typeof setInterval> {
		return setInterval(() => {
			void this.taskRunLockRepository
				.renew(lock, TASK_RUN_LOCK_TTL_MS)
				.then((renewed) => {
					if (!renewed) {
						this.logger.warn('[AgentTaskService] Failed to renew task run lock', {
							taskId: lock.taskId,
							agentId: lock.agentId,
						});
					}
				})
				.catch((error) => {
					this.logger.warn('[AgentTaskService] Failed to renew task run lock', {
						taskId: lock.taskId,
						agentId: lock.agentId,
						error: error instanceof Error ? error.message : String(error),
					});
				});
		}, TASK_RUN_LOCK_RENEW_MS);
	}

	private async runTask(agent: ProjectAgent, snapshot: AgentTaskSnapshot): Promise<void> {
		const { id: agentId, projectId } = agent;
		const { taskId } = snapshot;
		const { message, threadId } = this.buildTaskRunMessage(
			taskId,
			snapshot.objective,
			snapshot.timezone,
		);

		this.logger.info('[AgentTaskService] Task fired', {
			taskId,
			agentId,
			projectId,
			cronExpression: snapshot.cronExpression,
			timezone: snapshot.timezone,
		});

		await this.consumeTaskRun(
			'Task run',
			{ taskId, agentId, projectId },
			this.agentExecutionOrchestratorService.executeForTaskPublished({
				agentId,
				projectId,
				message,
				memory: { threadId, resourceId: taskRunMemoryResourceId(taskId) },
				taskId,
				taskVersionId: snapshot.versionId,
			}),
		);
	}

	/**
	 * Build the single unattended message the agent receives for a task run plus
	 * a fresh thread id. Shared by the scheduled path (published snapshot body)
	 * and the manual path (live draft body), so the wake-up format stays in sync.
	 */
	private buildTaskRunMessage(
		taskId: string,
		objective: string,
		taskTimezone: string | null,
	): { message: string; threadId: string } {
		return {
			message: this.formatTaskRunMessage(taskId, objective, taskTimezone),
			threadId: `task-${taskId}-${randomUUID()}`,
		};
	}

	/**
	 * The first message of a Preview session that tests a task. It has the same
	 * format as a scheduled run, with the saved timezone of the task.
	 */
	async buildTaskTestMessage(agentId: string, taskId: string, objective: string): Promise<string> {
		const task = await this.getOrThrow(agentId, taskId);
		return this.formatTaskRunMessage(task.id, objective, task.timezone);
	}

	private formatTaskRunMessage(
		taskId: string,
		objective: string,
		taskTimezone: string | null,
	): string {
		// Timestamped in the instance timezone so it agrees with the `get_environment`
		// tool the agent also reads "today" from; the schedule's own zone is named
		// instead of substituted, so the two can never contradict each other.
		const timezone = this.globalConfig.generic.timezone;
		const timestamp = DateTime.now().setZone(timezone).toISO() ?? new Date().toISOString();
		const scheduleTimezone = this.resolveTaskTimezone(taskTimezone, taskId);
		const scheduleNote =
			scheduleTimezone === timezone ? '' : `\nThis task is scheduled in ${scheduleTimezone}.`;
		return `${objective}\n\nCurrent date and time: ${timestamp} (timezone: ${timezone})${scheduleNote}`;
	}

	/**
	 * Drive a task-run stream to completion and log it. Shared by the scheduled
	 * and manual paths; the caller supplies the already-built stream and a log
	 * label.
	 */
	private async consumeTaskRun(
		kind: 'Task run' | 'Manual task run',
		context: Record<string, unknown>,
		stream: AsyncGenerator<unknown>,
	): Promise<void> {
		const startedAt = Date.now();
		try {
			let chunkCount = 0;
			for await (const _chunk of stream) {
				chunkCount += 1;
			}
			this.logger.info(`[AgentTaskService] ${kind} completed`, {
				...context,
				chunkCount,
				durationMs: Date.now() - startedAt,
			});
		} catch (error) {
			this.logger.error(`[AgentTaskService] ${kind} failed`, {
				...context,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * Execute a task immediately as the requesting user, ignoring publish/enabled
	 * state (runs the current draft config), for the "Execute task" action. The
	 * agent run can be long, so it is kicked off in the background and surfaces
	 * as a session; only the lookup is awaited so a missing task still 404s.
	 */
	async runNow(agentId: string, taskId: string, user: User): Promise<void> {
		const task = await this.getOrThrow(agentId, taskId);
		const agent = await this.agentRepository.findOne({ where: { id: agentId } });
		if (!agent || !isProjectAgent(agent)) {
			throw new NotFoundError(`Agent "${agentId}" not found`);
		}
		// The run starts in the background. Reject an archived agent before the request returns.
		if (agent.isArchived) {
			throw new BadRequestError('Agent is archived. Restore the agent before running it.');
		}

		void this.executeNow(task, agent.projectId, user);
	}

	private async executeNow(task: AgentTask, projectId: string, user: User): Promise<void> {
		const { message, threadId } = this.buildTaskRunMessage(task.id, task.objective, task.timezone);

		this.logger.info('[AgentTaskService] Manual task run started', {
			taskId: task.id,
			agentId: task.agentId,
			projectId,
		});

		await this.consumeTaskRun(
			'Manual task run',
			{ taskId: task.id, agentId: task.agentId, projectId },
			this.agentExecutionOrchestratorService.executeForTaskNow({
				agentId: task.agentId,
				projectId,
				user,
				message,
				memory: { threadId, resourceId: taskRunMemoryResourceId(task.id) },
				taskId: task.id,
			}),
		);
	}

	// ── Helpers ───────────────────────────────────────────────────────────

	private async getOrThrow(agentId: string, taskId: string): Promise<AgentTask> {
		const task = await this.taskRepository.findByIdAndAgentId(taskId, agentId);
		if (!task) {
			throw new NotFoundError(`Task "${taskId}" not found`);
		}
		return task;
	}

	validateTasks(tasks: UpdateAgentTaskDto[]): void {
		// Existing definitions can include expired tasks.
		for (const task of tasks) this.validateTask(task, false);
	}

	assertAgentHasConfig(hasConfig: boolean): void {
		if (!hasConfig) throw new BadRequestError('Agent has no config yet');
	}

	private validateTask(task: UpdateAgentTaskDto, requireFuture: boolean): void {
		const cronExpression = task.cronExpression ?? null;
		const runAt = task.runAt ?? null;
		if ((cronExpression === null) === (runAt === null)) {
			throw new BadRequestError('Provide exactly one of cronExpression or runAt.');
		}
		if (cronExpression !== null) this.assertValidCron(cronExpression);
		if (runAt !== null) {
			if (!agentTaskSchema.shape.runAt.safeParse(runAt).success) {
				throw new BadRequestError('runAt must be an ISO 8601 timestamp with Z or a UTC offset.');
			}
			if (requireFuture && Date.parse(runAt) <= Date.now()) {
				throw new BadRequestError('runAt must be in the future.');
			}
		}
		this.assertValidTimezone(task.timezone);
	}

	private assertValidCron(cronExpression: string): void {
		if (!isValidCronExpression(cronExpression)) {
			throw new BadRequestError('Invalid cron expression');
		}
	}

	private assertValidTimezone(timezone: string | null | undefined): void {
		if (timezone === null || timezone === undefined) return;
		if (!isValidTimeZone(timezone)) {
			throw new BadRequestError('Invalid timezone');
		}
	}

	private resolveTaskTimezone(taskTimezone: string | null | undefined, taskId: string): string {
		return (
			knownTaskTimezone(taskTimezone, taskId, this.logger) ?? this.globalConfig.generic.timezone
		);
	}

	private toDto(task: AgentTask): AgentTaskDto {
		return {
			id: task.id,
			name: task.name,
			objective: task.objective,
			cronExpression: task.cronExpression,
			runAt: task.runAt ? task.runAt.toISOString() : null,
			timezone: task.timezone,
			createdAt: task.createdAt.toISOString(),
			updatedAt: task.updatedAt.toISOString(),
		};
	}

	private applyTaskUpdates(task: AgentTask, dto: UpdateAgentTaskDto): boolean {
		// A supplied value replaces the other kind of schedule. Explicit null only
		// clears that field. Validate the result, not the partial request.
		const {
			cronExpression = dto.runAt ? null : task.cronExpression,
			runAt = dto.cronExpression ? null : (task.runAt?.toISOString() ?? null),
		} = dto;
		this.validateTask({ cronExpression, runAt, timezone: dto.timezone }, Boolean(dto.runAt));
		const instant = runAt ? new Date(runAt) : null;
		let changed =
			cronExpression !== task.cronExpression ||
			(instant?.getTime() ?? null) !== (task.runAt?.getTime() ?? null);
		task.cronExpression = cronExpression;
		task.runAt = instant;
		// `null` resets to the instance timezone; omitting the field keeps the
		// current one, so an older client can still update name/objective/cron.
		if (dto.timezone !== undefined) {
			const timezone = dto.timezone ?? null;
			if (timezone !== task.timezone) {
				task.timezone = timezone;
				changed = true;
			}
		}
		if (dto.name !== undefined && dto.name !== task.name) {
			task.name = dto.name;
			changed = true;
		}
		if (dto.objective !== undefined && dto.objective !== task.objective) {
			task.objective = dto.objective;
			changed = true;
		}

		return changed;
	}

	private async runScheduledTask(
		agent: ProjectAgent,
		snapshot: AgentTaskSnapshot,
		lock?: AgentTaskRunLockHandle,
	): Promise<void> {
		const agentId = agent.id;
		const taskId = snapshot.taskId;
		const renewInterval = lock && this.startTaskRunLockRenewal(lock);
		try {
			await this.runTask(agent, snapshot);
		} catch (error) {
			this.logger.error('[AgentTaskService] Scheduled task run failed', {
				taskId,
				agentId,
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			clearInterval(renewInterval);
			if (lock) {
				await this.taskRunLockRepository.release(lock).catch((error) => {
					this.logger.warn('[AgentTaskService] Failed to release task run lock', {
						taskId,
						agentId,
						error: error instanceof Error ? error.message : String(error),
					});
				});
			}
		}
	}
}
