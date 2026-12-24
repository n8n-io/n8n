import type {
	DismissModelDto,
	ModelDismissal,
	PublishDecision,
	QualityDecisions,
	UndoModelDismissalDto,
} from '@n8n/api-types';
import { UserRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, NotFoundError } from '@n8n/errors';

import { renderAuthor } from '@/modules/agents/repositories/agent-history.repository';
import { AgentPublishHistoryRepository } from '@/modules/agents/repositories/agent-publish-history.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

import { publishDecisions, type Activation, type TriedComparison } from './publish-decisions';
import { assertAgentInProject } from '../agent-access';
import { modelKeyOf } from '../model-comparison/model-key';
import { ModelComparisonRepository } from '../repositories/model-comparison.repository';
import { ModelComparisonRunRepository } from '../repositories/model-comparison-run.repository';
import { ModelDismissalRepository } from '../repositories/model-dismissal.repository';

/** The decisions of the users about the models of an agent: what they published and what they dismissed. */
@Service()
export class QualityDecisionService {
	constructor(
		private readonly agents: AgentRepository,
		private readonly dismissals: ModelDismissalRepository,
		private readonly comparisons: ModelComparisonRepository,
		private readonly runs: ModelComparisonRunRepository,
		private readonly publishHistory: AgentPublishHistoryRepository,
		private readonly users: UserRepository,
	) {}

	/** A publish of a model is newer than an older dismissal of that model, so the publish replaces it. */
	async list(projectId: string, agentId: string): Promise<QualityDecisions> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const [activationRows, candidateStarts, dismissalRows] = await Promise.all([
			this.publishHistory.listActivations(agentId),
			this.runs.listCandidateStartsByAgent(agentId),
			this.dismissals.listByAgent(agentId),
		]);

		const activations: Activation[] = activationRows.map((row) => ({
			userId: row.userId,
			author: row.author,
			at: row.createdAt,
			modelKey:
				row.model && row.credential
					? modelKeyOf({ model: row.model, credential: row.credential })
					: null,
		}));
		// A comparison tried a model only when a run of that model started. A comparison that was
		// cancelled before its runs started lists candidates that it never ran.
		const triedById = new Map<string, TriedComparison>();
		for (const row of candidateStarts) {
			const comparison = triedById.get(row.comparisonId) ?? {
				id: row.comparisonId,
				createdAt: row.comparisonCreatedAt,
				candidates: [],
			};
			comparison.candidates.push({ modelKey: row.modelKey, startedAt: row.startedAt });
			triedById.set(row.comparisonId, comparison);
		}
		// The ties of `publishDecisions` follow the input order, so the comparisons go oldest first.
		const tried = [...triedById.values()].sort(
			(a, b) => a.createdAt.getTime() - b.createdAt.getTime(),
		);
		const decisions = publishDecisions(activations, tried);

		// Any publish of the model supersedes an older dismissal, also a publish that is no decision.
		const publishedAtByModel = new Map<string, Date>();
		for (const { modelKey, at } of activations) {
			if (!modelKey) continue;
			const latest = publishedAtByModel.get(modelKey);
			if (!latest || latest < at) publishedAtByModel.set(modelKey, at);
		}
		const visibleDismissals = dismissalRows.filter((row) => {
			const publishedAt = publishedAtByModel.get(row.modelKey);
			return !publishedAt || publishedAt <= row.updatedAt;
		});

		const userIds = [
			...new Set(visibleDismissals.flatMap(({ userId }) => (userId ? [userId] : []))),
		];
		const people = userIds.length > 0 ? await this.users.findManyByIds(userIds) : [];
		const names = new Map(people.map((person) => [person.id, renderAuthor(person)]));

		const published: PublishDecision[] = decisions.map((row) => ({
			modelKey: row.modelKey,
			decision: row.decision,
			userId: row.userId,
			userName: row.userName,
			at: row.at.toISOString(),
			comparisonId: row.comparisonId,
		}));
		const dismissals: ModelDismissal[] = visibleDismissals.map((row) => ({
			baselineKey: row.baselineKey,
			modelKey: row.modelKey,
			userId: row.userId,
			userName: (row.userId && names.get(row.userId)) ?? null,
			at: row.updatedAt.toISOString(),
			comparisonId: row.comparisonId,
		}));
		return { published, dismissals };
	}

	/** The baseline of the dismissal is the baseline of the comparison that showed the model. */
	async dismiss(
		user: User,
		projectId: string,
		agentId: string,
		input: DismissModelDto,
	): Promise<void> {
		await assertAgentInProject(this.agents, projectId, agentId);
		const comparison = await this.comparisons.find(agentId, input.comparisonId);
		if (!comparison) throw new NotFoundError(`Comparison "${input.comparisonId}" not found`);
		if (!comparison.models.map(modelKeyOf).includes(input.modelKey)) {
			throw new BadRequestError('The model is not a candidate of this comparison.');
		}
		await this.dismissals.upsert({
			agentId,
			baselineKey: modelKeyOf(comparison.baseline),
			modelKey: input.modelKey,
			comparisonId: comparison.id,
			userId: user.id,
		});
	}

	async undoDismissal(
		projectId: string,
		agentId: string,
		input: UndoModelDismissalDto,
	): Promise<void> {
		await assertAgentInProject(this.agents, projectId, agentId);
		await this.dismissals.remove(agentId, input.baselineKey, input.modelKey);
	}
}
