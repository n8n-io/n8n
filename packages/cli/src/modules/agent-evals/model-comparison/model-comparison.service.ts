import type {
	ModelComparisonCaseRow,
	ModelComparisonReport,
	ModelComparisonStatus,
	ModelComparisonSummary,
} from '@n8n/api-types';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ConflictError, NotFoundError } from '@n8n/errors';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import { buildReport, threadsWithoutSavedGoal } from './comparison-report';
import { modelKeyOf } from './model-key';
import { assertAgentInProject } from '../agent-access';
import { ReadableSessions } from '../gold-case/readable-sessions';
import { ModelComparisonRunner } from './model-comparison-runner.service';
import { ReplaySessions } from './replay-sessions';
import {
	ModelComparisonRepository,
	type ComparisonRow,
} from '../repositories/model-comparison.repository';
import { GoldCaseRepository } from '../repositories/gold-case.repository';
import { ModelComparisonRunRepository } from '../repositories/model-comparison-run.repository';

/** Removes what a case shows of the content of its original session. */
const hideSessionContent = (row: ModelComparisonCaseRow): ModelComparisonCaseRow => ({
	...row,
	caseTitle: '',
	goal: null,
	byModel: Object.fromEntries(
		Object.entries(row.byModel).map(([modelKey, runs]) => [
			modelKey,
			runs.map((run) => ({ ...run, verdictReason: null })),
		]),
	),
});

const isUnfinished = (status: ModelComparisonStatus) => status === 'queued' || status === 'running';

/** The read side of model comparisons: the report, the list, and removing a comparison. */
@Service()
export class ModelComparisonService {
	constructor(
		private readonly comparisons: ModelComparisonRepository,
		private readonly runs: ModelComparisonRunRepository,
		private readonly runner: ModelComparisonRunner,
		private readonly agents: AgentRepository,
		private readonly readableSessions: ReadableSessions,
		private readonly goldCases: GoldCaseRepository,
		private readonly replaySessions: ReplaySessions,
	) {}

	/**
	 * A case title, a goal and a verdict reason come from the content of a session. The report leaves
	 * them out for a session that the user cannot open, as the gold case list does.
	 */
	async get(
		user: User,
		projectId: string,
		agentId: string,
		id: string,
	): Promise<ModelComparisonReport> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const comparison = await this.findOrThrow(agentId, id);
		const runs = await this.runs.listByComparison(id);
		// A run has the goal of its case from when the comparison started. Only the cases of older
		// comparisons, with no saved goal, read the current goal. The UI polls the report while a run is
		// live, so it reads only the goals of these sessions.
		const withoutGoal = threadsWithoutSavedGoal(runs);
		const goals =
			withoutGoal.length > 0
				? await this.goldCases.findGoalsByThreads(agentId, withoutGoal)
				: new Map<string, string>();
		const report = buildReport(comparison, runs, goals);
		const readable = await this.readableSessions.of(user.id, projectId, agentId, [
			...report.cases.map(({ originalThreadId }) => originalThreadId),
			...report.skipped.map(({ threadId }) => threadId),
		]);
		return {
			...report,
			cases: report.cases.map((row) =>
				readable.has(row.originalThreadId) ? row : hideSessionContent(row),
			),
			skipped: report.skipped.map((row) =>
				readable.has(row.threadId) ? row : { ...row, caseTitle: '' },
			),
		};
	}

	/** One query counts the runs of all comparisons. The list page polls it. */
	async list(projectId: string, agentId: string): Promise<ModelComparisonSummary[]> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const comparisons = await this.comparisons.listByAgent(agentId);
		const counts = await this.runs.countByComparisons(comparisons.map(({ id }) => id));
		return comparisons.map((comparison) => {
			const { total, finished, modelKeysWithRuns } = counts.get(comparison.id) ?? {
				total: 0,
				finished: 0,
				modelKeysWithRuns: [],
			};
			const modelKeys = comparison.models.map(modelKeyOf);
			return {
				id: comparison.id,
				status: comparison.status,
				trigger: comparison.trigger,
				createdAt: comparison.createdAt.toISOString(),
				baselineModelKey: modelKeyOf(comparison.baseline),
				modelKeys,
				modelKeysWithRuns: modelKeys.filter((key) => modelKeysWithRuns.includes(key)),
				replaying: isUnfinished(comparison.status) && comparison.replayedAt !== null,
				repeats: comparison.repeats,
				totalRuns: total,
				finishedRuns: finished,
			};
		});
	}

	/**
	 * Stops the job of a running comparison and waits for it to end, so that it writes no row after the
	 * delete. A comparison that is still unfinished after that is refused: its job did not end in time,
	 * or another main runs it. The runs and the recordings go with the row, and then the replay
	 * sessions of the runs.
	 */
	async remove(projectId: string, agentId: string, id: string): Promise<void> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const comparison = await this.findOrThrow(agentId, id);
		if (isUnfinished(comparison.status)) {
			await this.runner.stop(agentId, id);
			const after = await this.findOrThrow(agentId, id);
			if (isUnfinished(after.status)) {
				throw new ConflictError(
					'The comparison is still running. Cancel it, wait for it to end, then delete it.',
				);
			}
		}
		const sessionIds = (await this.runs.listByComparison(id)).map(({ sessionId }) => sessionId);
		await this.comparisons.remove(agentId, id);
		await this.replaySessions.delete(projectId, agentId, sessionIds);
	}

	/** `true` when a running job was stopped. */
	async cancel(projectId: string, agentId: string, id: string): Promise<boolean> {
		await assertAgentInProject(this.agents, projectId, agentId);
		return await this.runner.cancel(agentId, id);
	}

	private async findOrThrow(agentId: string, id: string): Promise<ComparisonRow> {
		const comparison = await this.comparisons.find(agentId, id);
		if (!comparison) throw new NotFoundError(`Comparison "${id}" not found`);
		return comparison;
	}
}
