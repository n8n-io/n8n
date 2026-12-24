import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import type { JsonObject } from 'n8n-workflow';

import { BaseRepository } from './base-repository';
import { AgentEvalRating, AgentEvalResult } from '../entities';
import type { AgentEvalVote } from '../entities/agent-eval-rating.ee';
import { type OperationContext, TransactionRunner } from '../services/transaction';

// Mirrors the seeding chunk size, for the driver's bound parameter limit.
const ID_LOOKUP_CHUNK_SIZE = 100;

type CreateAgentEvalRatingAttrs = {
	resultId: string;
	vote: AgentEvalVote;
	comment?: string | null;
	correction?: JsonObject | null;
	ratedById?: string | null;
};

class AgentEvalRatingTable extends BaseRepository<AgentEvalRating> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentEvalRating, dataSource.manager, transactionRunner);
	}
}

@Service()
export class AgentEvalRatingRepository {
	private readonly table: AgentEvalRatingTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new AgentEvalRatingTable(dataSource, transactionRunner);
	}

	async createRating(
		attrs: CreateAgentEvalRatingAttrs,
		ctx: OperationContext,
	): Promise<AgentEvalRating> {
		const manager = this.table.managerFor(ctx);
		const rating = manager.create(AgentEvalRating, {
			resultId: attrs.resultId,
			vote: attrs.vote,
			comment: attrs.comment ?? null,
			correction: attrs.correction ?? null,
			ratedById: attrs.ratedById ?? null,
		});

		return await manager.save(AgentEvalRating, rating);
	}

	async findByResultId(resultId: string, ctx: OperationContext): Promise<AgentEvalRating[]> {
		return await this.table
			.managerFor(ctx)
			.find(AgentEvalRating, { where: { resultId }, order: { createdAt: 'DESC' } });
	}

	/**
	 * Newest rating per result in a run. Reduced here, not in SQL: `DISTINCT ON` is
	 * Postgres-only and `MAX(createdAt)` returns both rows on a millisecond tie.
	 *
	 * The trailing `rating.id` tiebreak buys reproducibility, not recency: ids are
	 * random nanoids, so on a same-millisecond tie the winner is arbitrary but at
	 * least stable across calls. Picking the later one needs a monotonic column.
	 */
	async findLatestByRunId(runId: string, ctx: OperationContext): Promise<AgentEvalRating[]> {
		const manager = this.table.managerFor(ctx);
		// Ids only — whole rows would load every superseded `correction` just to drop it.
		const rows = await manager
			.createQueryBuilder(AgentEvalRating, 'rating')
			.select('rating.id', 'id')
			.addSelect('rating.resultId', 'resultId')
			.innerJoin(AgentEvalResult, 'result', 'result.id = rating.resultId')
			.where('result.runId = :runId', { runId })
			.orderBy('rating.resultId', 'ASC')
			.addOrderBy('rating.createdAt', 'DESC')
			.addOrderBy('rating.id', 'DESC')
			.getRawMany<{ id: string; resultId: string }>();

		const seen = new Set<string>();
		const latestIds = rows
			.filter((row) => {
				if (seen.has(row.resultId)) return false;
				seen.add(row.resultId);
				return true;
			})
			.map((row) => row.id);
		if (latestIds.length === 0) return [];

		// Fetch the winners, then restore the id order the query established.
		const found: AgentEvalRating[] = [];
		for (let i = 0; i < latestIds.length; i += ID_LOOKUP_CHUNK_SIZE) {
			const chunk = latestIds.slice(i, i + ID_LOOKUP_CHUNK_SIZE);
			found.push(...(await manager.find(AgentEvalRating, { where: { id: In(chunk) } })));
		}

		const byId = new Map(found.map((rating) => [rating.id, rating]));
		return latestIds
			.map((id) => byId.get(id))
			.filter((rating): rating is AgentEvalRating => rating !== undefined);
	}
}
