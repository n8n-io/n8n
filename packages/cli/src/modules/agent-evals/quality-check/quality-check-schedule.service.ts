import type { QualityCheckSchedule, SaveQualityCheckScheduleDto } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ForbiddenError } from '@n8n/errors';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { userHasScopes } from '@/permissions.ee/check-access';

import { fitCheck, tooManyRuns } from './fit-check';
import { QualityCheckJobRegistrar } from './quality-check-job-registrar';
import { pickTriedModels } from './tried-models';
import { assertAgentInProject } from '../agent-access';
import { ModelComparisonPlanner } from '../model-comparison/comparison-planner.service';
import { modelKeyOf } from '../model-comparison/model-key';
import { ModelComparisonRepository } from '../repositories/model-comparison.repository';
import {
	QualityCheckScheduleRepository,
	type QualityCheckScheduleRow,
} from '../repositories/quality-check-schedule.repository';

export const NOTHING_TRIED = 'Compare models once before you schedule checks.';

/**
 * The schedule of the quality checks of an agent. The checks run as the user who saves it, so that
 * user must be able to start a comparison. A check reads the tried models when it starts, so a model
 * that the user tries later is in the next check. A save checks that a check of the models of now can
 * start and fits the cap.
 */
@Service()
export class QualityCheckScheduleService {
	constructor(
		private readonly agents: AgentRepository,
		private readonly schedules: QualityCheckScheduleRepository,
		private readonly comparisons: ModelComparisonRepository,
		private readonly planner: ModelComparisonPlanner,
		private readonly registrar: QualityCheckJobRegistrar,
	) {}

	async get(projectId: string, agentId: string): Promise<QualityCheckSchedule | null> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const row = await this.schedules.find(agentId);
		return row ? await this.toSchedule(row) : null;
	}

	async save(
		user: User,
		projectId: string,
		agentId: string,
		input: SaveQualityCheckScheduleDto,
	): Promise<QualityCheckSchedule> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const { cadence, spendCapUsd } = input;

		// A disabled schedule needs no check of the models: it runs nothing, and keeps the cap.
		if (cadence !== 'disabled') await this.assertCanRun(user, projectId, agentId, spendCapUsd);

		const row = await this.schedules.upsert({
			agentId,
			projectId,
			cadence,
			spendCapUsd,
			runAsUserId: user.id,
		});
		await this.registrar.reconcile(agentId);
		return await this.toSchedule(row);
	}

	async remove(projectId: string, agentId: string): Promise<void> {
		await assertAgentInProject(this.agents, projectId, agentId);
		await this.schedules.remove(agentId);
		await this.registrar.reconcile(agentId);
	}

	/** Refuses a schedule whose check of the tried models of now cannot start or costs more than the cap. */
	private async assertCanRun(
		user: User,
		projectId: string,
		agentId: string,
		spendCapUsd: number,
	): Promise<void> {
		if (!this.registrar.isEnabled()) {
			throw new BadRequestError(
				'Scheduled checks need the durable scheduler. Turn it on and restart the instance.',
			);
		}
		if (!(await this.agents.findActiveVersionId(agentId))) {
			throw new BadRequestError('Publish the agent to schedule checks.');
		}
		// The checks run as the user who saves, so that user must be able to run the agent.
		if (!(await userHasScopes(user, ['agent:execute'], false, { projectId }))) {
			throw new ForbiddenError('You cannot run this agent, so you cannot schedule its checks.');
		}
		const baseline = await this.planner.baselineOf(agentId, projectId);
		const tried = pickTriedModels(
			await this.comparisons.listByAgent(agentId),
			modelKeyOf(baseline),
		);
		if (tried.models.length === 0) throw new BadRequestError(NOTHING_TRIED);
		// A model that another user tried with their own credential stays out, as in a check.
		const models = await this.planner.usableCandidates(user, projectId, agentId, tried.models);
		if (models.length === 0) {
			throw new BadRequestError(
				'You cannot use the credential of any tried model. Compare a model with your credential first.',
			);
		}
		const cases = await this.planner.countCases(user, projectId, agentId);
		const fitted = fitCheck(models, Math.max(tried.repeats, 1), cases);
		if (!fitted) throw new BadRequestError(tooManyRuns(cases));
		// The plan checks the guard, the credentials and the examples as a start would.
		const plan = await this.planner.plan(user, projectId, agentId, fitted, {
			resolveGoals: false,
		});
		if (plan.estimatedCostUsd === null) {
			throw new BadRequestError(
				'The cost of a check cannot be estimated: an example has no usage or no price. The spend cap needs an estimate.',
			);
		}
		// A cap below the estimate would skip every check, so the save says it now.
		if (plan.estimatedCostUsd > spendCapUsd) {
			throw new BadRequestError(
				`A check costs about $${plan.estimatedCostUsd.toFixed(2)}, more than the cap of $${spendCapUsd.toFixed(2)}. Raise the cap.`,
			);
		}
	}

	private async toSchedule(row: QualityCheckScheduleRow): Promise<QualityCheckSchedule> {
		const nextRunAt =
			row.cadence === 'disabled' ? null : await this.registrar.nextRunAt(row.agentId);
		return {
			agentId: row.agentId,
			cadence: row.cadence,
			spendCapUsd: row.spendCapUsd,
			runAsUserId: row.runAsUserId,
			nextRunAt: nextRunAt?.toISOString() ?? null,
			lastRunAt: row.lastRunAt?.toISOString() ?? null,
			lastOutcome: row.lastOutcome,
			lastError: row.lastError,
			lastComparisonId: row.lastComparisonId,
		};
	}
}
