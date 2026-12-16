import type { QualityCheckSchedule, SaveQualityCheckScheduleDto } from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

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
			baseline = existing?.baseline ?? (await this.planner.baselineOf(agentId, projectId));
			tried = existing
				? { models: existing.models, repeats: existing.repeats }
				: pickTriedModels(await this.comparisons.listByAgent(agentId), modelKeyOf(baseline));
		} else {
			if (!this.registrar.isEnabled()) {
				throw new BadRequestError(
					'Scheduled checks need the durable scheduler. Turn it on and restart the instance.',
				);
			}
			if (!(await this.agents.findActiveVersionId(agentId))) {
				throw new BadRequestError('Publish the agent to schedule checks.');
			}
			baseline = await this.planner.baselineOf(agentId, projectId);
			tried = pickTriedModels(await this.comparisons.listByAgent(agentId), modelKeyOf(baseline));
			if (tried.models.length === 0) throw new BadRequestError(NOTHING_TRIED);
			// The plan checks the guard, the credentials and the examples as a start would.
			const plan = await this.planner.plan(user, projectId, agentId, tried, {
				resolveGoals: false,
			});
			if (plan.estimatedCostUsd === null) {
				throw new BadRequestError(
					'The cost of a check cannot be estimated: an example has no usage or no price. The spend cap needs an estimate.',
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
