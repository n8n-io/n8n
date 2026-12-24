import type { ModelComparisonRunStatus } from '@n8n/api-types';
import { BaseRepository, parseDbTime, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { AgentModelComparison } from '../entities/agent-model-comparison.entity';
import { AgentModelComparisonRun } from '../entities/agent-model-comparison-run.entity';

class ModelComparisonRunTable extends BaseRepository<AgentModelComparisonRun> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentModelComparisonRun, dataSource.manager, transactionRunner);
	}
}

export type RunRow = AgentModelComparisonRun;

export interface NewRun {
	comparisonId: string;
	goldCaseId: string | null;
	originalThreadId: string;
	caseTitle: string;
	/** The goal of the case when the comparison started. A replay and the report use this copy. */
	goal: string;
	/** The user messages of the case when the comparison started. A replay uses this copy. */
	userMessages: string[];
	modelKey: string;
	model: string;
	isBaseline: boolean;
	repeatIndex: number;
}

export type RunPatch = Partial<Omit<RunRow, 'id' | 'comparisonId' | 'createdAt' | 'updatedAt'>>;

/** A run in one of these states is over. The list and the report count progress with it. */
export const FINISHED_RUN_STATUSES: ReadonlyArray<ModelComparisonRunStatus> = [
	'completed',
	'failed',
	'cancelled',
];

/** A run in one of these states has numbers: a row of the model shows them. */
const RUN_STATUSES_WITH_NUMBERS: ReadonlyArray<ModelComparisonRunStatus> = ['completed', 'failed'];

export interface RunCounts {
	total: number;
	finished: number;
	/** The models with at least one completed or failed run. */
	modelKeysWithRuns: string[];
}

/** A tried model of a comparison and the time that its first run started. */
export interface CandidateStart {
	comparisonId: string;
	comparisonCreatedAt: Date;
	modelKey: string;
	startedAt: Date;
}

/** Keeps one INSERT below the bound-parameter limit of SQLite (each row has about 30 columns). */
const INSERT_BATCH_SIZE = 50;

@Service()
export class ModelComparisonRunRepository {
	private readonly table: ModelComparisonRunTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelComparisonRunTable(dataSource, transactionRunner);
	}

	/** Inserts the runs as `queued` and returns them with their ids, in the order given. */
	async insertMany(rows: NewRun[], ctx: OperationContext = {}): Promise<RunRow[]> {
		const manager = this.table.managerFor(ctx);
		const ids: string[] = [];
		for (let start = 0; start < rows.length; start += INSERT_BATCH_SIZE) {
			const batch = rows.slice(start, start + INSERT_BATCH_SIZE).map((row) => ({
				id: uuidv7(),
				...row,
				status: 'queued' as const,
			}));
			await manager.insert(AgentModelComparisonRun, batch);
			ids.push(...batch.map((row) => row.id));
		}
		const saved = new Map<string, RunRow>();
		for (let start = 0; start < ids.length; start += INSERT_BATCH_SIZE) {
			const found = await manager.findBy(AgentModelComparisonRun, {
				id: In(ids.slice(start, start + INSERT_BATCH_SIZE)),
			});
			for (const row of found) saved.set(row.id, row);
		}
		return ids.flatMap((id) => {
			const row = saved.get(id);
			return row ? [row] : [];
		});
	}

	/** Deletes the runs of the tried models on these cases. The runs of the baseline stay. */
	async deleteCandidateRuns(
		comparisonId: string,
		goldCaseIds: string[],
		ctx: OperationContext = {},
	): Promise<void> {
		if (goldCaseIds.length === 0) return;
		await this.table.managerFor(ctx).delete(AgentModelComparisonRun, {
			comparisonId,
			isBaseline: false,
			goldCaseId: In(goldCaseIds),
		});
	}

	async update(id: string, patch: RunPatch, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).update(AgentModelComparisonRun, { id }, patch);
	}

	/** The number of runs and of finished runs of each comparison, in one query. No runs: no entry. */
	async countByComparisons(
		comparisonIds: string[],
		ctx: OperationContext = {},
	): Promise<Map<string, RunCounts>> {
		if (comparisonIds.length === 0) return new Map();
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(AgentModelComparisonRun, 'run')
			.select('run.comparisonId', 'comparisonId')
			.addSelect('run.modelKey', 'modelKey')
			.addSelect('COUNT(*)', 'total')
			.addSelect('SUM(CASE WHEN run.status IN (:...finished) THEN 1 ELSE 0 END)', 'finished')
			.addSelect('SUM(CASE WHEN run.status IN (:...withNumbers) THEN 1 ELSE 0 END)', 'withNumbers')
			.where('run.comparisonId IN (:...comparisonIds)', { comparisonIds })
			.setParameter('finished', FINISHED_RUN_STATUSES)
			.setParameter('withNumbers', RUN_STATUSES_WITH_NUMBERS)
			.groupBy('run.comparisonId')
			.addGroupBy('run.modelKey')
			.getRawMany<{
				comparisonId: string;
				modelKey: string;
				total: number | string;
				finished: number | string;
				withNumbers: number | string;
			}>();
		const counts = new Map<string, RunCounts>();
		for (const row of rows) {
			const entry = counts.get(row.comparisonId) ?? {
				total: 0,
				finished: 0,
				modelKeysWithRuns: [],
			};
			// Postgres gives the counts as strings.
			entry.total += Number(row.total);
			entry.finished += Number(row.finished);
			if (Number(row.withNumbers) > 0) entry.modelKeysWithRuns.push(row.modelKey);
			counts.set(row.comparisonId, entry);
		}
		return counts;
	}

	/**
	 * The tried models of each comparison of the agent, with the time that the first run of each model
	 * started. A model with no started run is left out: the comparison did not try it. One query.
	 */
	async listCandidateStartsByAgent(
		agentId: string,
		ctx: OperationContext = {},
	): Promise<CandidateStart[]> {
		const rows = await this.table
			.managerFor(ctx)
			.createQueryBuilder(AgentModelComparisonRun, 'run')
			.innerJoin(AgentModelComparison, 'comparison', 'comparison.id = run.comparisonId')
			.select('run.comparisonId', 'comparisonId')
			.addSelect('comparison.createdAt', 'comparisonCreatedAt')
			.addSelect('run.modelKey', 'modelKey')
			.addSelect('MIN(run.startedAt)', 'startedAt')
			.where('comparison.agentId = :agentId', { agentId })
			.andWhere('run.isBaseline = :isBaseline', { isBaseline: false })
			.andWhere('run.startedAt IS NOT NULL')
			.groupBy('run.comparisonId')
			.addGroupBy('comparison.createdAt')
			.addGroupBy('run.modelKey')
			.getRawMany<{
				comparisonId: string;
				comparisonCreatedAt: Date | string;
				modelKey: string;
				startedAt: Date | string;
			}>();
		// SQLite gives the times as text.
		return rows.map((row) => ({
			comparisonId: row.comparisonId,
			comparisonCreatedAt: parseDbTime(row.comparisonCreatedAt),
			modelKey: row.modelKey,
			startedAt: parseDbTime(row.startedAt),
		}));
	}

	async listByComparison(comparisonId: string, ctx: OperationContext = {}): Promise<RunRow[]> {
		return await this.table.managerFor(ctx).find(AgentModelComparisonRun, {
			where: { comparisonId },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}
}
