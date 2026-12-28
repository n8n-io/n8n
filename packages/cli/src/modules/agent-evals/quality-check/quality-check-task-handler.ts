import type { QualityCheckOutcome } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { UserRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, ResponseError, UnexpectedError } from '@n8n/errors';
import type { ClaimedTask, DispatchDecision, DispatchReporter, TaskHandler } from '@n8n/scheduler';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { userHasScopes } from '@/permissions.ee/check-access';

import { fitCheck, tooManyRuns } from './fit-check';
import { QUALITY_CHECK_TASK_TYPE, isQualityCheckJobPayload } from './quality-check-job';
import { QualityCheckJobRegistrar } from './quality-check-job-registrar';
import { pickTriedModels } from './tried-models';
import { ModelComparisonPlanner } from '../model-comparison/comparison-planner.service';
import { modelKeyOf } from '../model-comparison/model-key';
import { ModelComparisonRunner } from '../model-comparison/model-comparison-runner.service';
import { ModelComparisonFlagGate } from '../model-comparison-flag-gate';
import { ModelComparisonRepository } from '../repositories/model-comparison.repository';
import {
	QualityCheckScheduleRepository,
	type QualityCheckScheduleRow,
} from '../repositories/quality-check-schedule.repository';

/** Why a due check did not start. The message goes to the schedule, for the Quality tab. */
class SkipCheck extends Error {
	constructor(
		readonly outcome: QualityCheckOutcome,
		message: string,
	) {
		super(message);
	}
}

/**
 * Runs a due quality check: a model comparison of the tried models, as the user who saved the
 * schedule, under the cap of the schedule. A check that cannot start records why and completes the
 * occurrence. The next occurrence is a fresh try.
 *
 * The handler does not wait for the comparison. The comparison runs for minutes, far longer than the
 * lease of the occurrence, and the runner already runs it in the background with its own heartbeat.
 */
@Service()
export class QualityCheckTaskHandler implements TaskHandler {
	readonly taskType = QUALITY_CHECK_TASK_TYPE;

	constructor(
		private logger: Logger,
		private readonly schedules: QualityCheckScheduleRepository,
		private readonly agents: AgentRepository,
		private readonly users: UserRepository,
		private readonly flagGate: ModelComparisonFlagGate,
		private readonly planner: ModelComparisonPlanner,
		private readonly runner: ModelComparisonRunner,
		private readonly registrar: QualityCheckJobRegistrar,
		private readonly comparisons: ModelComparisonRepository,
	) {
		this.logger = this.logger.scoped('scheduler');
	}

	async execute(task: ClaimedTask, report: DispatchReporter): Promise<DispatchDecision> {
		if (!isQualityCheckJobPayload(task.payload)) {
			throw new UnexpectedError('Quality-check payload is missing agentId', {
				extra: { taskId: task.id, jobId: task.jobId },
			});
		}
		const { agentId } = task.payload;

		const schedule = await this.schedules.find(agentId);
		if (!schedule || schedule.cadence === 'disabled') {
			// The job outlived its schedule. Remove it, so it does not fire again.
			this.selfHeal(agentId);
			return report.notDispatched();
		}

		const lastRunAt = new Date();
		let comparisonId: string;
		try {
			({ id: comparisonId } = await this.start(schedule));
		} catch (error) {
			const skip = toSkip(error);
			if (!skip) throw error;
			this.logger.debug('Skipped a quality check', { agentId, outcome: skip.outcome });
			await this.schedules.recordOutcome(agentId, {
				lastRunAt,
				lastOutcome: skip.outcome,
				lastError: skip.message,
			});
			return report.notDispatched();
		}

		// The check runs now. A throw here would make the scheduler retry and start a second check, so a
		// failed write is only logged.
		try {
			await this.schedules.recordOutcome(agentId, {
				lastRunAt,
				lastOutcome: 'started',
				lastError: null,
				lastComparisonId: comparisonId,
			});
		} catch (error) {
			this.logger.warn('Failed to record a started quality check', {
				agentId,
				comparisonId,
				error: getErrorMessage(error),
			});
		}
		return report.dispatched();
	}

	/**
	 * Removes the stale job behind this occurrence. Not awaited: the reconcile deletes the task that runs
	 * now, and the scheduler would report a lost lease.
	 */
	private selfHeal(agentId: string): void {
		void this.registrar.reconcile(agentId).catch((error) => {
			this.logger.warn('Failed to reconcile a quality check job with no schedule', {
				agentId,
				error: getErrorMessage(error),
			});
		});
	}

	private async start(schedule: QualityCheckScheduleRow): Promise<{ id: string }> {
		const { agentId, projectId } = schedule;
		if (!(await this.agents.findActiveVersionId(agentId))) {
			throw new SkipCheck('skipped-unpublished', 'The agent is not published.');
		}
		const user = await this.runAsUser(schedule);
		if (!(await this.flagGate.isEnabled(user))) {
			throw new SkipCheck(
				'skipped-flag',
				'Model comparisons are off for the user of the schedule.',
			);
		}

		// The models that are tried now, on the model of the agent now. A credential can go away.
		const baselineKey = modelKeyOf(await this.planner.baselineOf(agentId, projectId));
		const tried = pickTriedModels(await this.comparisons.listByAgent(agentId), baselineKey);
		const candidates = await this.planner.usableCandidates(user, projectId, agentId, tried.models);
		if (candidates.length === 0) {
			throw new SkipCheck('skipped-no-models', 'No tried model is left to check.');
		}

		// New gold cases since the save can push the check above the run limit.
		const cases = await this.planner.countCases(user, projectId, agentId);
		const input = fitCheck(candidates, Math.max(tried.repeats, 1), cases);
		if (!input) throw new SkipCheck('skipped-unavailable', tooManyRuns(cases));

		const plan = await this.planner.plan(user, projectId, agentId, input, {
			resolveGoals: false,
		});
		if (plan.estimatedCostUsd === null || plan.estimatedCostUsd > schedule.spendCapUsd) {
			throw new SkipCheck(
				'skipped-over-cap',
				plan.estimatedCostUsd === null
					? 'The cost of the check cannot be estimated.'
					: `The check would cost about $${plan.estimatedCostUsd.toFixed(2)}, more than the cap of $${schedule.spendCapUsd.toFixed(2)}.`,
			);
		}

		return await this.runner.start(user, projectId, agentId, input, {
			trigger: 'schedule',
			spendCapUsd: schedule.spendCapUsd,
			plan,
		});
	}

	private async runAsUser(schedule: QualityCheckScheduleRow): Promise<User> {
		const noUser = new SkipCheck(
			'skipped-no-user',
			'The user who saved the schedule cannot run this agent any more. Save the schedule again.',
		);
		if (!schedule.runAsUserId) throw noUser;
		const user = await this.users.findOne({
			where: { id: schedule.runAsUserId },
			relations: ['role'],
		});
		if (!user || user.disabled) throw noUser;
		const allowed = await userHasScopes(user, ['agent:execute'], false, {
			projectId: schedule.projectId,
		});
		if (!allowed) throw noUser;
		return user;
	}
}

/** A known refusal becomes a skip. Any other error is a bug or an outage, and the scheduler retries. */
function toSkip(error: unknown): SkipCheck | null {
	if (error instanceof SkipCheck) return error;
	if (error instanceof ConflictError) return new SkipCheck('skipped-busy', getErrorMessage(error));
	if (error instanceof ResponseError) {
		return new SkipCheck('skipped-unavailable', getErrorMessage(error));
	}
	return null;
}
