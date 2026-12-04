import type { ModelComparisonReport, ModelComparisonSummary } from '@n8n/api-types';
import { Service } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';

import { buildReport, countFinishedRuns } from './comparison-report';
import { modelKeyOf } from './model-key';
import { ModelComparisonRunner } from './model-comparison-runner.service';
import {
	ModelComparisonRepository,
	type ComparisonRow,
} from '../repositories/model-comparison.repository';
import { ModelComparisonRunRepository } from '../repositories/model-comparison-run.repository';

/** The read side of model comparisons: the report, the list, and removing a comparison. */
@Service()
export class ModelComparisonService {
	constructor(
		private readonly comparisons: ModelComparisonRepository,
		private readonly runs: ModelComparisonRunRepository,
		private readonly runner: ModelComparisonRunner,
	) {}

	async get(agentId: string, id: string): Promise<ModelComparisonReport> {
		const comparison = await this.findOrThrow(agentId, id);
		return buildReport(comparison, await this.runs.listByComparison(id));
	}

	/** One query for the runs of each comparison. The list of an agent is short. */
	async list(agentId: string): Promise<ModelComparisonSummary[]> {
		const comparisons = await this.comparisons.listByAgent(agentId);
		return await Promise.all(
			comparisons.map(async (comparison) => {
				const runs = await this.runs.listByComparison(comparison.id);
				return {
					id: comparison.id,
					status: comparison.status,
					createdAt: comparison.createdAt.toISOString(),
					baselineModelKey: modelKeyOf(comparison.baseline),
					modelKeys: comparison.models.map(modelKeyOf),
					repeats: comparison.repeats,
					totalRuns: runs.length,
					finishedRuns: countFinishedRuns(runs),
				};
			}),
		);
	}

	/** Stops the job of a running comparison first. The runs and the recordings go with the row. */
	async remove(agentId: string, id: string): Promise<void> {
		await this.findOrThrow(agentId, id);
		await this.runner.cancel(agentId, id);
		await this.comparisons.remove(agentId, id);
	}

	private async findOrThrow(agentId: string, id: string): Promise<ComparisonRow> {
		const comparison = await this.comparisons.find(agentId, id);
		if (!comparison) throw new NotFoundError(`Comparison "${id}" not found`);
		return comparison;
	}
}
