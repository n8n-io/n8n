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

/** The baseline of a schedule that was turned off before the agent had a model. */
const NO_MODEL = { model: '', credential: '' };

/**
 * The schedule of the quality checks of an agent. A save copies the tried models and runs the checks
 * as the user who saves it, so that user must be able to start a comparison.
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

		let baseline;
		let tried;
		if (cadence === 'disabled') {
			// A disabled schedule keeps what it had, so the user can turn it on again.
			const existing = await this.schedules.find(agentId);
			if (existing) {
				baseline = existing.baseline;
				tried = { models: existing.models, repeats: existing.repeats };
			} else {
				// An agent with no model yet can still turn checks off. It has nothing tried.
				baseline = await this.planner.baselineOf(agentId, projectId).catch(() => NO_MODEL);
				tried =
					baseline === NO_MODEL
						? { models: [], repeats: 1 }
						: pickTriedModels(await this.comparisons.listByAgent(agentId), modelKeyOf(baseline));
			}
		} else {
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
			baseline = await this.planner.baselineOf(agentId, projectId);
			tried = pickTriedModels(await this.comparisons.listByAgent(agentId), modelKeyOf(baseline));
			if (tried.models.length === 0) throw new BadRequestError(NOTHING_TRIED);
			// A model that another user tried with their own credential stays out, as in a check.
			tried = {
				...tried,
				models: await this.planner.usableCandidates(user, projectId, agentId, tried.models),
			};
			if (tried.models.length === 0) {
				throw new BadRequestError(
					'You cannot use the credential of any tried model. Compare a model with your credential first.',
				);
			}
			const cases = await this.planner.countCases(user, projectId, agentId);
			const fitted = fitCheck(tried.models, tried.repeats, cases);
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

		const row = await this.schedules.upsert({
			agentId,
			projectId,
			cadence,
			spendCapUsd,
			runAsUserId: user.id,
			baseline,
			models: tried.models,
			repeats: Math.max(tried.repeats, 1),
		});
		await this.registrar.reconcile(agentId);
		return await this.toSchedule(row);
	}

	async remove(projectId: string, agentId: string): Promise<void> {
		await assertAgentInProject(this.agents, projectId, agentId);
		await this.schedules.remove(agentId);
		await this.registrar.reconcile(agentId);
	}

	private async toSchedule(row: QualityCheckScheduleRow): Promise<QualityCheckSchedule> {
		const nextRunAt =
			row.cadence === 'disabled' ? null : await this.registrar.nextRunAt(row.agentId);
		return {
			agentId: row.agentId,
			cadence: row.cadence,
			spendCapUsd: row.spendCapUsd,
			runAsUserId: row.runAsUserId,
			models: row.models,
			repeats: row.repeats,
			nextRunAt: nextRunAt?.toISOString() ?? null,
			lastRunAt: row.lastRunAt?.toISOString() ?? null,
			lastOutcome: row.lastOutcome,
			lastError: row.lastError,
			lastComparisonId: row.lastComparisonId,
		};
	}
}
