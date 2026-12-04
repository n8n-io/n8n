import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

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
	modelKey: string;
	model: string;
	isBaseline: boolean;
	repeatIndex: number;
}

export type RunPatch = Partial<Omit<RunRow, 'id' | 'comparisonId' | 'createdAt' | 'updatedAt'>>;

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
				id: randomUUID(),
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

	async update(id: string, patch: RunPatch, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).update(AgentModelComparisonRun, { id }, patch);
	}

	async listByComparison(comparisonId: string, ctx: OperationContext = {}): Promise<RunRow[]> {
		return await this.table.managerFor(ctx).find(AgentModelComparisonRun, {
			where: { comparisonId },
			order: { createdAt: 'ASC', id: 'ASC' },
		});
	}
}
