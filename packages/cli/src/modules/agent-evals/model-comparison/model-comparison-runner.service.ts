import type {
	ModelComparisonTrigger,
	ModelRef,
	ReplayModelComparisonDto,
	SkippedCase,
	StartModelComparisonDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { TransactionRunner, type User } from '@n8n/db';
import { OnShutdown } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { BadRequestError, ConflictError, NotFoundError, UnexpectedError } from '@n8n/errors';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';
import pLimit from 'p-limit';

import { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';
import { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { ReplayRecording, ReplayStore } from '@/modules/mcp-guard/replay-store';

import { BUDGET_USED_UP, ComparisonBudget } from './comparison-budget';
import {
	ModelComparisonPlanner,
	noCaseToReplay,
	type ComparisonPlan,
	type PlannedCase,
} from './comparison-planner.service';
import {
	HEARTBEAT_INTERVAL_MS,
	MAX_PARALLEL_RUNS,
	MAX_RUNNING_COMPARISONS,
	SPEND_CAP_USED_UP,
	STALE_AFTER_MS,
	STOP_TIMEOUT_MS,
} from './constants';
import { modelKeyOf } from './model-key';
import { ReplaySessions } from './replay-sessions';
import { assertAgentInProject } from '../agent-access';
import type { StopReason } from '../gold-case/conversation';
import { GoldCaseConversationRunner } from '../gold-case/gold-case-conversation.service';
import { GoldCaseRepository } from '../repositories/gold-case.repository';
import {
	ModelComparisonRepository,
	type ComparisonRow,
} from '../repositories/model-comparison.repository';
import {
	ModelComparisonRunRepository,
	type NewRun,
	type RunPatch,
	type RunRow,
} from '../repositories/model-comparison-run.repository';
import { SessionGoalChecker } from '../session-goal/session-goal-checker.service';

interface Job {
	comparisonId: string;
	user: User;
	projectId: string;
	agentId: string;
	/** The cases still have no goal when it is not stored. The job finds them first. */
	plan: ComparisonPlan;
	candidatesByKey: Map<string, ModelRef>;
	signal: AbortSignal;
	/** Set when the monthly budget of the agent is used up. No run starts after that. */
	budgetUsedUp: boolean;
	trigger: ModelComparisonTrigger;
	/** The cap of a scheduled check. `null`: no cap. */
	spendCapUsd: number | null;
	/** Set when the runs of the comparison cost the cap. No run starts after that. */
	capUsedUp: boolean;
	/** Set when the job ended with the comparison `completed`. Only such a check replaces older ones. */
	completed: boolean;
	/**
	 * The known charges of each finished run of this job. A run with one unpriced part has no cost, but
	 * the cap still counts what it knows was spent.
	 */
	knownCostByRun: Map<string, number>;
}

/** How a comparison starts. A scheduled check has a cap, so unattended runs cannot spend without end. */
export interface StartOptions {
	trigger?: ModelComparisonTrigger;
	spendCapUsd?: number;
	/** A plan of this input that the caller already made, so the start does not plan again. */
	plan?: ComparisonPlan;
}

/** The stops that end a run as failed. Any other stop is a completed run, which the goal check grades. */
const FAILED_STOP_REASONS: ReadonlySet<StopReason> = new Set([
	'agent_error',
	'setup_error',
	'user_error',
]);

/** The job starts no other run: the monthly budget or the cap of the check is used up. */
const spentOut = (job: Job) => job.budgetUsedUp || job.capUsedUp;

interface RunningJob {
	controller: AbortController;
	/** Settles when the job has ended and has written its last row. */
	done: Promise<void>;
}

type ReadsMode = 'record' | 'replay';

export const NO_RECORDING_REASON =
	'Not run: the recording run of this case failed, so there are no recorded reads to replay.';

const sumKnown = (values: Array<number | null>): number | null => {
	const known = values.filter((value): value is number => value !== null);
	return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0);
};

/**
 * Replays the gold cases of an agent on the baseline and the candidate models, and stores a row for
 * each run. For each case the first baseline run records its reads (they go to the real service,
 * read only, through the guard). Every other run of the case replays them in a fresh gym tenant.
 * The job runs in this process and writes a heartbeat to its comparison. A comparison with no heartbeat
 * has no job (its instance stopped), and every instance ends such comparisons, see `sweepStale`.
 */
@Service()
export class ModelComparisonRunner {
	private readonly jobs = new Map<string, RunningJob>();

	/** The agents whose start is between its checks and its job. They count against the limits. */
	private readonly starting = new Set<string>();

	private sweepTimer: ReturnType<typeof setInterval> | undefined;

	constructor(
		private readonly logger: Logger,
		private readonly planner: ModelComparisonPlanner,
		private readonly comparisons: ModelComparisonRepository,
		private readonly runs: ModelComparisonRunRepository,
		private readonly conversation: GoldCaseConversationRunner,
		private readonly replayStore: ReplayStore,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly goalChecker: SessionGoalChecker,
		private readonly threads: AgentExecutionThreadRepository,
		private readonly budget: ComparisonBudget,
		private readonly goldCases: GoldCaseRepository,
		private readonly agents: AgentRepository,
		private readonly txRunner: TransactionRunner,
		private readonly replaySessions: ReplaySessions,
	) {}

	/**
	 * Checks the request, stores the comparison as `queued`, and starts its job. It makes no model call:
	 * the job finds the missing goals. It returns before the job ends.
	 */
	async start(
		user: User,
		projectId: string,
		agentId: string,
		input: StartModelComparisonDto,
		options: StartOptions = {},
	): Promise<{ id: string }> {
		return await this.withSlot(agentId, async () => {
			return await this.admit(user, projectId, agentId, input, options);
		});
	}

	/**
	 * Runs the tried models of a finished comparison again, on some of its examples (all of them when
	 * `goldCaseIds` is empty). The runs of the baseline stay: the new runs replay the reads that the
	 * baseline recorded, so they still compare with it. The old runs of the tried models on these
	 * examples are replaced. The comparison goes back to `running` until the new runs end.
	 */
	async replay(
		user: User,
		projectId: string,
		agentId: string,
		comparisonId: string,
		input: ReplayModelComparisonDto,
	): Promise<{ id: string }> {
		return await this.withSlot(agentId, async () => {
			return await this.admitReplay(user, projectId, agentId, comparisonId, input);
		});
	}

	/**
	 * Takes the place of one more job for this agent. The checks and the reservation have no `await`
	 * between them, so two requests on this instance cannot both pass. Across mains, the database claim
	 * (`createIfIdle`, `claimForReplay`) holds the lock of the agent.
	 */
	private async withSlot<T>(agentId: string, admit: () => Promise<T>): Promise<T> {
		if (this.starting.has(agentId)) throw this.agentBusy();
		if (this.jobs.size + this.starting.size >= MAX_RUNNING_COMPARISONS) {
			throw new ConflictError(
				'Too many model comparisons are running. Wait for one to end, then try again.',
			);
		}
		this.starting.add(agentId);
		try {
			return await admit();
		} finally {
			this.starting.delete(agentId);
		}
	}

	private agentBusy(): ConflictError {
		return new ConflictError(
			'This agent already has a model comparison running. Wait for it to end or cancel it.',
		);
	}

	private async admit(
		user: User,
		projectId: string,
		agentId: string,
		input: StartModelComparisonDto,
		options: StartOptions,
	): Promise<{ id: string }> {
		// A comparison that lost its job must not block the agent.
		await this.sweepStale();
		if (await this.comparisons.hasUnfinished(agentId)) throw this.agentBusy();
		const plan =
			options.plan ??
			(await this.planner.plan(user, projectId, agentId, input, { resolveGoals: false }));
		// The check above fails fast. This one holds the lock of the agent, so two mains cannot both start.
		const comparison = await this.comparisons.createIfIdle({
			agentId,
			createdBy: user.id,
			baseline: plan.baseline,
			models: plan.candidates,
			repeats: plan.repeats,
			skipped: [],
			trigger: options.trigger ?? 'manual',
			spendCapUsd: options.spendCapUsd ?? null,
		});
		if (!comparison) throw this.agentBusy();
		const controller = new AbortController();
		const done = this.runJob({
			comparisonId: comparison.id,
			user,
			projectId,
			agentId,
			plan,
			candidatesByKey: new Map(plan.candidates.map((ref) => [modelKeyOf(ref), ref])),
			signal: controller.signal,
			budgetUsedUp: false,
			trigger: options.trigger ?? 'manual',
			spendCapUsd: options.spendCapUsd ?? null,
			capUsedUp: false,
			completed: false,
			knownCostByRun: new Map(),
		}).finally(() => this.jobs.delete(comparison.id));
		this.jobs.set(comparison.id, { controller, done });
		return { id: comparison.id };
	}

	private async admitReplay(
		user: User,
		projectId: string,
		agentId: string,
		comparisonId: string,
		input: ReplayModelComparisonDto,
	): Promise<{ id: string }> {
		await assertAgentInProject(this.agents, projectId, agentId);
		await this.sweepStale();
		if (await this.comparisons.hasUnfinished(agentId)) throw this.agentBusy();
		const comparison = await this.comparisons.find(agentId, comparisonId);
		if (!comparison) throw new NotFoundError(`Comparison "${comparisonId}" not found`);
		// The claim comes before the checks below, which await. It holds the lock of the agent, so a second
		// replay or start of this agent, also on another main, fails and cannot share the budget or
		// delete the runs of this one.
		if (!(await this.comparisons.claimForReplay(agentId, comparisonId))) throw this.agentBusy();

		let plan: ComparisonPlan;
		try {
			plan = await this.planReplay(user, projectId, agentId, comparison, input);
		} catch (error) {
			// Nothing changed yet, so the comparison goes back to how it ended.
			await this.comparisons.update(comparisonId, {
				status: comparison.status,
				error: comparison.error,
				startedAt: comparison.startedAt,
				finishedAt: comparison.finishedAt,
				replayedAt: comparison.replayedAt,
			});
			throw error;
		}
		const controller = new AbortController();
		const done = this.runReplayJob({
			comparisonId,
			user,
			projectId,
			agentId,
			plan,
			candidatesByKey: new Map(plan.candidates.map((ref) => [modelKeyOf(ref), ref])),
			signal: controller.signal,
			budgetUsedUp: false,
			// A replay is a request of a user, so it has no cap and does not replace older checks.
			trigger: 'manual',
			spendCapUsd: null,
			capUsedUp: false,
			completed: false,
			knownCostByRun: new Map(),
		}).finally(() => this.jobs.delete(comparisonId));
		this.jobs.set(comparisonId, { controller, done });
		return { id: comparisonId };
	}

	/** The plan of a replay: the examples that the tried models ran on, limited to the ones asked for. */
	private async planReplay(
		user: User,
		projectId: string,
		agentId: string,
		comparison: ComparisonRow,
		input: ReplayModelComparisonDto,
	): Promise<ComparisonPlan> {
		const wanted = input.goldCaseIds?.length ? new Set(input.goldCaseIds) : undefined;
		const rows = await this.runs.listByComparison(comparison.id);
		const goldCaseIds = [
			...new Set(
				rows.flatMap((row) =>
					!row.isBaseline && row.goldCaseId && (!wanted || wanted.has(row.goldCaseId))
						? [row.goldCaseId]
						: [],
				),
			),
		];
		if (goldCaseIds.length === 0) {
			throw new BadRequestError('This comparison has no example to replay.');
		}
		// Without the recorded reads, every read would go to the real service at another time, and the
		// new runs would not compare with the baseline.
		for (const goldCaseId of goldCaseIds) {
			if (!(await this.replayStore.loadRecording(`${comparison.id}:${goldCaseId}`))) {
				throw new BadRequestError(
					'The recorded reads of an example are gone, so it cannot be replayed. Run the comparison again.',
				);
			}
		}
		return await this.planner.plan(
			user,
			projectId,
			agentId,
			{ models: comparison.models, repeats: comparison.repeats, goldCaseIds },
			{ resolveGoals: false, onlyCandidates: true },
		);
	}

	/** Aborts the job of a comparison of this agent. `false` when no such job is running. */
	async cancel(agentId: string, id: string): Promise<boolean> {
		if (!(await this.comparisons.find(agentId, id))) return false;
		const job = this.jobs.get(id);
		if (!job) return false;
		job.controller.abort();
		return true;
	}

	/**
	 * Aborts the job of a comparison and waits until it has written its last row, so that the rows can
	 * be deleted. A job that does not end within `STOP_TIMEOUT_MS` does not block the caller.
	 */
	async stop(agentId: string, id: string): Promise<void> {
		if (!(await this.cancel(agentId, id))) return;
		const job = this.jobs.get(id);
		if (!job) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<true>((resolve) => {
			timer = setTimeout(() => resolve(true), STOP_TIMEOUT_MS);
		});
		const result = await Promise.race([job.done.then(() => false as const), timedOut]);
		clearTimeout(timer);
		if (result) {
			this.logger.warn('[ModelComparison] A cancelled job did not end in time', {
				comparisonId: id,
			});
		}
	}

	/**
	 * Ends the comparisons that have no job any more, now and then every `STALE_AFTER_MS`. A restart, or
	 * an instance that stopped, leaves such a comparison `running`.
	 */
	async cleanupInterrupted(): Promise<void> {
		await this.sweepStale();
		this.sweepTimer ??= setInterval(() => {
			void this.sweepStale();
		}, STALE_AFTER_MS);
		this.sweepTimer.unref?.();
	}

	@OnShutdown()
	stopSweep(): void {
		if (this.sweepTimer) clearInterval(this.sweepTimer);
		this.sweepTimer = undefined;
	}

	/** Never rejects. */
	private async sweepStale(): Promise<void> {
		try {
			await this.comparisons.markStaleAsFailed(
				new Date(Date.now() - STALE_AFTER_MS),
				'The comparison stopped: the instance that ran it restarted or stopped.',
			);
		} catch (error) {
			this.logger.warn('[ModelComparison] The stale comparisons could not be ended', {
				error: getErrorMessage(error),
			});
		}
	}

	private startHeartbeat(comparisonId: string): ReturnType<typeof setInterval> {
		const timer = setInterval(() => {
			this.comparisons.touch(comparisonId).catch((error: unknown) => {
				this.logger.warn('[ModelComparison] The heartbeat was not written', {
					comparisonId,
					error: getErrorMessage(error),
				});
			});
		}, HEARTBEAT_INTERVAL_MS);
		timer.unref?.();
		return timer;
	}

	private runRows(comparisonId: string, plan: ComparisonPlan, onlyCandidates = false): NewRun[] {
		const models = [
			...(onlyCandidates ? [] : [{ ref: plan.baseline, isBaseline: true }]),
			...plan.candidates.map((ref) => ({ ref, isBaseline: false })),
		];
		return plan.cases.flatMap((planned) =>
			models.flatMap(({ ref, isBaseline }) =>
				Array.from({ length: plan.repeats }, (_, repeatIndex) => ({
					comparisonId,
					goldCaseId: planned.goldCaseId,
					originalThreadId: planned.threadId,
					caseTitle: planned.caseTitle,
					goal: planned.goal,
					userMessages: planned.userMessages,
					modelKey: modelKeyOf(ref),
					model: ref.model,
					isBaseline,
					repeatIndex,
				})),
			),
		);
	}

	/** Never rejects: a failure ends the comparison as `failed`. */
	private async runJob(job: Job): Promise<void> {
		const { comparisonId, user, projectId, agentId, signal } = job;
		const heartbeat = this.startHeartbeat(comparisonId);
		try {
			await this.comparisons.update(comparisonId, { status: 'running', startedAt: new Date() });
			// The runs are made when the goals are known, so a skipped case has no runs.
			const resolved = await this.planner.resolveGoals(user, projectId, agentId, job.plan.cases);
			const { cases } = resolved;
			const skipped = [...job.plan.skipped, ...resolved.skipped];
			if (skipped.length > 0) await this.comparisons.update(comparisonId, { skipped });
			// A cancel during the goal step ends the comparison as cancelled, below.
			if (cases.length === 0 && !signal.aborted) throw noCaseToReplay(skipped);
			const plan = { ...job.plan, cases };
			const rows = signal.aborted
				? []
				: await this.runs.insertMany(this.runRows(comparisonId, plan));
			for (const planned of plan.cases) {
				if (signal.aborted || spentOut(job)) break;
				const caseRows = rows.filter((row) => row.goldCaseId === planned.goldCaseId);
				const first = caseRows.find((row) => row.isBaseline && row.repeatIndex === 0);
				const others = caseRows.filter((row) => row !== first);
				// The other runs need the recording that the first baseline run saved. Without it, every
				// read goes to the real service at another time, so the runs do not compare.
				if (first && !(await this.executeRun(job, planned, first, 'record'))) {
					if (!signal.aborted && !spentOut(job)) {
						await this.cancelRuns(others, NO_RECORDING_REASON);
					}
					continue;
				}
				const limit = pLimit(MAX_PARALLEL_RUNS);
				await Promise.all(
					others.map(
						async (row) =>
							await limit(async () => {
								if (!signal.aborted && !spentOut(job)) {
									await this.executeRun(job, planned, row, 'replay');
								}
							}),
					),
				);
			}
			await this.settle(job);
		} catch (error) {
			await this.failJob(comparisonId, error);
		} finally {
			clearInterval(heartbeat);
		}
		// A failed or cancelled check keeps the last good one.
		if (job.trigger === 'schedule' && job.completed) await this.pruneScheduled(job);
	}

	/** The job of a replay: new runs of the tried models, which replay the reads of the baseline. */
	private async runReplayJob(job: Job): Promise<void> {
		const { comparisonId, projectId, agentId, signal } = job;
		const heartbeat = this.startHeartbeat(comparisonId);
		try {
			const existing = await this.runs.listByComparison(comparisonId);
			const { cases, skipped } = await this.replayCases(job, existing);
			// The old runs stay until here, so a replay that fails before has not lost them.
			if (cases.length === 0 && !signal.aborted) throw noCaseToReplay(skipped);
			const plan = { ...job.plan, cases };
			const caseIds = new Set(cases.map(({ goldCaseId }) => goldCaseId));
			const replaced = signal.aborted
				? []
				: existing.filter(
						(row) => !row.isBaseline && row.goldCaseId !== null && caseIds.has(row.goldCaseId),
					);
			const rows = signal.aborted
				? []
				: await this.txRunner.run({}, async (ctx) => {
						await this.runs.deleteCandidateRuns(comparisonId, [...caseIds], ctx);
						return await this.runs.insertMany(this.runRows(comparisonId, plan, true), ctx);
					});
			// After the commit: the old runs no longer point at their sessions.
			await this.replaySessions.delete(
				projectId,
				agentId,
				replaced.map(({ sessionId }) => sessionId),
			);
			for (const planned of plan.cases) {
				if (signal.aborted || spentOut(job)) break;
				const limit = pLimit(MAX_PARALLEL_RUNS);
				await Promise.all(
					rows
						.filter((row) => row.goldCaseId === planned.goldCaseId)
						.map(
							async (row) =>
								await limit(async () => {
									if (!signal.aborted && !spentOut(job)) {
										await this.executeRun(job, planned, row, 'replay');
									}
								}),
						),
				);
			}
			await this.settle(job);
		} catch (error) {
			await this.failJob(comparisonId, error);
		} finally {
			clearInterval(heartbeat);
		}
	}

	/**
	 * The cases of a replay. A case uses the goal, the user messages and the title saved on its runs when
	 * the comparison started, so the new runs and the baseline get the same inputs, also after a user
	 * changed the goal or continued the chat of the gold case. A case with no saved goal (a comparison
	 * from before the goal was saved) finds its goal again. A case with no saved messages uses the
	 * current messages of the gold case.
	 */
	private async replayCases(
		job: Job,
		existing: RunRow[],
	): Promise<{ cases: PlannedCase[]; skipped: SkippedCase[] }> {
		const saved = savedInputsByCase(existing);
		const withSaved = job.plan.cases.map((item) => {
			const inputs = saved.get(item.goldCaseId);
			if (!inputs) return item;
			return {
				...item,
				...(inputs.userMessages
					? { userMessages: inputs.userMessages, caseTitle: inputs.caseTitle }
					: {}),
				...(inputs.goal ? { goal: inputs.goal } : {}),
			};
		});
		const withoutGoal = withSaved.filter(({ goldCaseId }) => !saved.get(goldCaseId)?.goal);
		const resolved =
			withoutGoal.length > 0
				? await this.planner.resolveGoals(job.user, job.projectId, job.agentId, withoutGoal)
				: { cases: [], skipped: [] };
		const resolvedById = new Map(resolved.cases.map((item) => [item.goldCaseId, item]));
		const cases = withSaved.flatMap((item) => {
			if (saved.get(item.goldCaseId)?.goal) return [item];
			const found = resolvedById.get(item.goldCaseId);
			return found ? [found] : [];
		});
		return { cases, skipped: resolved.skipped };
	}

	/** Writes how a job ended: cancelled, out of budget, or completed. */
	private async settle(job: Job): Promise<void> {
		const { comparisonId, signal } = job;
		if (signal.aborted) {
			await this.cancelUnfinished(comparisonId);
			await this.comparisons.update(comparisonId, { status: 'cancelled', finishedAt: new Date() });
		} else if (job.capUsedUp && !job.budgetUsedUp) {
			// The finished runs still give numbers, so the comparison is completed. The error says why it
			// is short.
			await this.cancelUnfinished(comparisonId, SPEND_CAP_USED_UP);
			await this.comparisons.update(comparisonId, {
				status: 'completed',
				error: SPEND_CAP_USED_UP,
				finishedAt: new Date(),
			});
			job.completed = true;
		} else if (job.budgetUsedUp) {
			await this.cancelUnfinished(comparisonId, BUDGET_USED_UP);
			await this.comparisons.update(comparisonId, {
				status: 'failed',
				error: BUDGET_USED_UP,
				finishedAt: new Date(),
			});
		} else {
			await this.comparisons.update(comparisonId, { status: 'completed', finishedAt: new Date() });
			job.completed = true;
		}
	}

	/** Ends a comparison whose job threw. It never throws: a failure to store it is only logged. */
	private async failJob(comparisonId: string, error: unknown): Promise<void> {
		this.logger.error('[ModelComparison] The comparison failed', {
			comparisonId,
			error: getErrorMessage(error),
		});
		try {
			await this.cancelUnfinished(comparisonId);
			await this.comparisons.update(comparisonId, {
				status: 'failed',
				error: getErrorMessage(error),
				finishedAt: new Date(),
			});
		} catch (cause) {
			this.logger.error('[ModelComparison] The failure could not be stored', {
				comparisonId,
				error: getErrorMessage(cause),
			});
		}
	}

	private async cancelUnfinished(comparisonId: string, error?: string): Promise<void> {
		const rows = await this.runs.listByComparison(comparisonId);
		await this.cancelRuns(
			rows.filter((row) => row.status === 'queued' || row.status === 'running'),
			error,
		);
	}

	private async cancelRuns(rows: RunRow[], error?: string): Promise<void> {
		await Promise.all(
			rows.map(
				async (row) =>
					await this.runs.update(row.id, {
						status: 'cancelled',
						...(error ? { error } : {}),
						finishedAt: new Date(),
					}),
			),
		);
	}

	/**
	 * Runs one replay and stores its row. Returns `true` when the run completed and its reads are stored,
	 * so the other runs of the case can replay them.
	 */
	private async executeRun(
		job: Job,
		planned: PlannedCase,
		row: RunRow,
		mode: ReadsMode,
	): Promise<boolean> {
		const { agentId, projectId, user, comparisonId, signal } = job;
		const recordingId = `${comparisonId}:${planned.goldCaseId}`;
		let guardRunId: string | undefined;
		try {
			if (await this.budgetIsUsedUp(job)) {
				await this.cancelRuns([row], BUDGET_USED_UP);
				return false;
			}
			if (await this.capIsUsedUp(job)) {
				await this.cancelRuns([row], SPEND_CAP_USED_UP);
				return false;
			}
			const startedAt = new Date();
			await this.runs.update(row.id, { status: 'running', startedAt });
			if (!row.isBaseline) {
				// A replay replaces the runs, so the comparison keeps the first start of the candidate.
				await this.comparisons.recordCandidateStart(comparisonId, row.modelKey, startedAt);
			}
			const modelOverride = row.isBaseline ? undefined : job.candidatesByKey.get(row.modelKey);
			if (!row.isBaseline && !modelOverride) {
				throw new UnexpectedError(`No candidate model for ${row.modelKey}`);
			}
			const conversation = await this.conversation.run(
				{ goal: planned.goal, userMessages: planned.userMessages },
				{ agentId, projectId, user },
				{
					abortSignal: signal,
					...(modelOverride ? { modelOverride } : {}),
					// The value of the plan. A replay turn does not read the flag again.
					safeTestingEnabled: job.plan.safeTestingEnabled,
					// The guard run id is `${agentId}-${sessionId}`. Reads are recorded or replayed from here.
					beforeFirstTurn: async (sessionId) => {
						guardRunId = `${agentId}-${sessionId}`;
						// The report shows the session while the run goes on.
						await this.runs.update(row.id, { sessionId });
						await this.beginReads(guardRunId, mode, recordingId);
					},
					// The Sessions list leaves the replay out from its first turn on.
					afterFirstTurn: async (sessionId) => await this.labelSession(job, row, sessionId),
				},
			);
			if (signal.aborted) {
				await this.runs.update(row.id, {
					status: 'cancelled',
					sessionId: conversation.sessionId,
					finishedAt: new Date(),
				});
				return false;
			}

			const reads = await this.finishReads(guardRunId, mode, recordingId);
			const { knownCostUsd, ...usage } = await this.usageOf(conversation.sessionId);
			job.knownCostByRun.set(row.id, knownCostUsd);
			// Every run of a case is graded against the goal of the original session, so rates compare.
			const judged = conversation.session
				? await this.goalChecker.check(
						conversation.session,
						{ agentId, projectId, user },
						planned.goal,
					)
				: null;
			// A cancel can come while the goal check runs. A cancelled run is never written as completed.
			if (signal.aborted) {
				await this.runs.update(row.id, {
					status: 'cancelled',
					sessionId: conversation.sessionId,
					finishedAt: new Date(),
				});
				return false;
			}
			const failed = FAILED_STOP_REASONS.has(conversation.stopReason);
			// The budget stops a turn with an error. Such a run is not a failure of the model.
			if (failed && (await this.budgetIsUsedUp(job, true))) {
				await this.runs.update(row.id, {
					status: 'cancelled',
					stopReason: conversation.stopReason,
					sessionId: conversation.sessionId,
					error: BUDGET_USED_UP,
					finishedAt: new Date(),
				});
				return false;
			}
			await this.runs.update(row.id, {
				status: failed ? 'failed' : 'completed',
				stopReason: conversation.stopReason,
				sessionId: conversation.sessionId,
				turns: conversation.turns.length,
				...usage,
				...reads.counts,
				verdict: judged?.verdict ?? null,
				verdictReason: judged?.reason ?? null,
				judgeCostUsd: judged?.usage?.cost ?? null,
				error: failed ? (conversation.error ?? null) : reads.warning,
				finishedAt: new Date(),
			});
			return !failed && reads.warning === null;
		} catch (error) {
			const patch: RunPatch = signal.aborted
				? { status: 'cancelled', finishedAt: new Date() }
				: (await this.budgetIsUsedUp(job, true))
					? { status: 'cancelled', error: BUDGET_USED_UP, finishedAt: new Date() }
					: { status: 'failed', error: getErrorMessage(error), finishedAt: new Date() };
			await this.runs.update(row.id, patch);
			return false;
		} finally {
			if (guardRunId) {
				this.replayStore.stop(guardRunId);
				await this.endGuardRun(guardRunId);
			}
		}
	}

	/**
	 * `true` when the monthly budget of the agent is used up. Once it is, the job starts no other run.
	 * `quiet` is for a run that already failed: a failed read of the budget then keeps the failure.
	 */
	private async budgetIsUsedUp(job: Job, quiet = false): Promise<boolean> {
		if (job.budgetUsedUp) return true;
		try {
			// Runs check in parallel. A check that reads `false` must not undo another one that read `true`.
			if (await this.budget.isUsedUp(job.agentId, job.projectId)) job.budgetUsedUp = true;
		} catch (error) {
			if (!quiet) throw error;
			this.logger.warn('[ModelComparison] The budget of the agent was not read', {
				comparisonId: job.comparisonId,
				error: getErrorMessage(error),
			});
		}
		return job.budgetUsedUp;
	}

	/**
	 * `true` when the finished runs of a scheduled check cost its cap. A run with no complete price
	 * counts at the higher of its known charges and the cost of the original session of its case, so a
	 * model with no price cannot spend without end and a known charge is never ignored. A run that never
	 * started a session (cancelled before it ran) spent nothing.
	 */
	private async capIsUsedUp(job: Job): Promise<boolean> {
		if (job.capUsedUp) return true;
		if (job.spendCapUsd === null) return false;
		const caseCost = new Map(
			job.plan.cases.map(({ goldCaseId, originalCostUsd }) => [goldCaseId, originalCostUsd ?? 0]),
		);
		const rows = await this.runs.listByComparison(job.comparisonId);
		const spent = rows
			.filter((row) => row.status !== 'queued' && row.status !== 'running')
			.reduce(
				(sum, row) =>
					sum +
					(row.costUsd ??
						Math.max(
							job.knownCostByRun.get(row.id) ?? 0,
							row.sessionId && row.goldCaseId ? (caseCost.get(row.goldCaseId) ?? 0) : 0,
						)) +
					(row.judgeCostUsd ?? 0),
				0,
			);
		if (spent >= job.spendCapUsd) job.capUsedUp = true;
		return job.capUsedUp;
	}

	/**
	 * Deletes the scheduled comparisons of the agent that ended before this one, with their replay
	 * sessions, so the checks do not fill the sessions list. An older check is deleted only when it
	 * has the same baseline and this check ran each of its models as a candidate: a model that this
	 * check left out (its credential went away, or the
	 * run limit dropped it) keeps its older result, and a model that the cap stopped before it ran
	 * does too. A comparison that a replay claimed is not deleted, and a session that a gold case reads
	 * is kept. A failure is logged: the old comparison then stays until the next check.
	 */
	private async pruneScheduled(job: Job): Promise<void> {
		const { agentId, projectId, comparisonId } = job;
		try {
			const rows = await this.runs.listByComparison(comparisonId);
			// Only the candidates count: a model that ran as the baseline here is not a result for it.
			const ran = new Set(
				rows.flatMap((row) =>
					!row.isBaseline && (row.status === 'completed' || row.status === 'failed')
						? [row.modelKey]
						: [],
				),
			);
			const baselineKey = modelKeyOf(job.plan.baseline);
			for (const id of await this.comparisons.listScheduledIdsBefore(agentId, comparisonId)) {
				const old = await this.comparisons.find(agentId, id);
				// A check against another baseline holds other results, so it stays.
				if (!old || modelKeyOf(old.baseline) !== baselineKey) continue;
				if (old.models.some((model) => !ran.has(modelKeyOf(model)))) continue;
				const sessionIds = (await this.runs.listByComparison(id)).flatMap(({ sessionId }) =>
					sessionId ? [sessionId] : [],
				);
				// The delete checks the status, so a replay that started since the list keeps its rows.
				if (!(await this.comparisons.removeIfFinished(agentId, id))) continue;
				const goldThreadIds = await this.goldCases.findThreadIds(agentId, sessionIds);
				await this.replaySessions.delete(
					projectId,
					agentId,
					sessionIds.filter((sessionId) => !goldThreadIds.has(sessionId)),
				);
			}
		} catch (error) {
			this.logger.warn('[ModelComparison] The earlier scheduled checks were not deleted', {
				comparisonId,
				error: getErrorMessage(error),
			});
		}
	}

	/**
	 * Deletes the gym tenants of a replay. `stop` only clears the recording of the run in memory. Without
	 * this, a tenant that holds the recorded data stays in the gym until an idle sweep, hours later.
	 */
	private async endGuardRun(runId: string): Promise<void> {
		try {
			// The guard services are made when they are first used. Load them here, not at import.
			const [{ McpGuardService }, { HttpGuardService }] = await Promise.all([
				import('@/modules/mcp-guard/mcp-guard.service.js'),
				import('@/modules/mcp-guard/http-guard.service.js'),
			]);
			await Promise.all([
				Container.get(McpGuardService).endRun(runId),
				Container.get(HttpGuardService).endRun(runId),
			]);
		} catch (error) {
			this.logger.warn('[ModelComparison] The gym tenant of a replay was not deleted', {
				runId,
				error: getErrorMessage(error),
			});
		}
	}

	/**
	 * A replay is a real session. The mark lets the Sessions list leave it out, and the label tells it
	 * apart when the builder shows replays. A title that the user sets is kept over a generated one, so
	 * this holds in either order.
	 */
	private async labelSession(job: Job, row: RunRow, sessionId: string): Promise<void> {
		try {
			await this.threads.markReplay(sessionId);
			await this.threads.renameOwned(
				job.agentId,
				job.user.id,
				sessionId,
				`Replay: ${row.model} #${row.repeatIndex + 1}`,
				{},
			);
		} catch (error) {
			this.logger.warn('[ModelComparison] The replay session was not labelled', {
				sessionId,
				error: getErrorMessage(error),
			});
		}
	}

	private async beginReads(
		guardRunId: string,
		mode: ReadsMode,
		recordingId: string,
	): Promise<void> {
		if (mode === 'record') {
			this.replayStore.startRecording(guardRunId);
			return;
		}
		// A case with no recording replays an empty one: every read then goes to the real service.
		const recording = (await this.replayStore.loadRecording(recordingId)) ?? new ReplayRecording();
		this.replayStore.startReplay(guardRunId, recording);
	}

	private async finishReads(
		guardRunId: string | undefined,
		mode: ReadsMode,
		recordingId: string,
	): Promise<{
		counts: Pick<RunPatch, 'readsRecorded' | 'readsServed' | 'deviations'>;
		warning: string | null;
	}> {
		if (!guardRunId)
			return { counts: { readsRecorded: 0, readsServed: 0, deviations: 0 }, warning: null };
		if (mode === 'replay') {
			const report = this.replayStore.replayFor(guardRunId)?.report();
			return {
				counts: {
					readsRecorded: report?.recordedReads ?? 0,
					readsServed: report?.served ?? 0,
					deviations: report?.deviations ?? 0,
				},
				warning: null,
			};
		}
		const recording = this.replayStore.recordingFor(guardRunId);
		const counts = { readsRecorded: recording?.readCount() ?? 0, readsServed: 0, deviations: 0 };
		if (!recording) return { counts, warning: null };
		try {
			await this.replayStore.saveRecording(guardRunId, recordingId);
			return { counts, warning: null };
		} catch (error) {
			// The job then cancels the other runs of the case, see `NO_RECORDING_REASON`.
			this.logger.warn('[ModelComparison] The recording was not saved', {
				recordingId,
				error: getErrorMessage(error),
			});
			return { counts, warning: `The recording was not saved: ${getErrorMessage(error)}` };
		}
	}

	/**
	 * The usage of a replayed session: its turns and the delegated runs of those turns, as the usage
	 * readers of a session add them up. The cost is unknown when one row has no price, and the known
	 * charges are the sum of the rows that have one. The time is the
	 * time of the model: the time of each run without the time inside its tool calls. A tool can be
	 * slow for reasons that have nothing to do with the model, and a delegated run happens inside a
	 * tool call of its turn, so every run adds its own time.
	 */
	private async usageOf(sessionId: string): Promise<
		Pick<
			RunPatch,
			'costUsd' | 'promptTokens' | 'completionTokens' | 'totalTokens' | 'latencyMs'
		> & {
			knownCostUsd: number;
		}
	> {
		const turns = await this.executionRepository.findUsageByThreadId(sessionId);
		const children = await this.executionRepository.findChildUsageByParentIds(
			turns.map(({ id }) => id),
		);
		const all = [...turns, ...children];
		const toolTimes = await this.executionRepository.findToolCallTimeByIds(all.map(({ id }) => id));
		const knownCostUsd = all.reduce((sum, { cost }) => sum + (cost ?? 0), 0);
		return {
			costUsd: all.length === 0 || all.some(({ cost }) => cost === null) ? null : knownCostUsd,
			knownCostUsd,
			promptTokens: sumKnown(all.map(({ promptTokens }) => promptTokens)),
			completionTokens: sumKnown(all.map(({ completionTokens }) => completionTokens)),
			totalTokens: sumKnown(all.map(({ totalTokens }) => totalTokens)),
			latencyMs:
				turns.length === 0
					? null
					: all.reduce(
							(sum, { id, duration }) => sum + Math.max(0, duration - (toolTimes.get(id) ?? 0)),
							0,
						),
		};
	}
}

interface SavedCaseInputs {
	goal: string | null;
	userMessages: string[] | null;
	caseTitle: string;
}

/**
 * The inputs saved on the runs of each case. The runs of the baseline come first: the new runs must
 * get the same inputs as the runs that they compare with.
 */
function savedInputsByCase(rows: RunRow[]): Map<string, SavedCaseInputs> {
	const saved = new Map<string, SavedCaseInputs>();
	const ordered = [
		...rows.filter((row) => row.isBaseline),
		...rows.filter((row) => !row.isBaseline),
	];
	for (const row of ordered) {
		if (!row.goldCaseId) continue;
		const entry = saved.get(row.goldCaseId) ?? { goal: null, userMessages: null, caseTitle: '' };
		if (!entry.goal && row.goal?.trim()) entry.goal = row.goal;
		if (!entry.userMessages && Array.isArray(row.userMessages)) {
			entry.userMessages = row.userMessages;
			entry.caseTitle = row.caseTitle;
		}
		saved.set(row.goldCaseId, entry);
	}
	return saved;
}
