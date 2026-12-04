import { BaseRepository, TransactionRunner, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import type { RecordedOverlay } from '@/modules/mcp-guard/replay-store';

import { AgentModelComparisonRecording } from '../entities/agent-model-comparison-recording.entity';

class ModelComparisonRecordingTable extends BaseRepository<AgentModelComparisonRecording> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(AgentModelComparisonRecording, dataSource.manager, transactionRunner);
	}
}

@Service()
export class ModelComparisonRecordingRepository {
	private readonly table: ModelComparisonRecordingTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelComparisonRecordingTable(dataSource, transactionRunner);
	}

	/** A second call with the same id replaces the entries. */
	async save(
		id: string,
		comparisonId: string,
		goldCaseId: string | null,
		entries: readonly RecordedOverlay[],
		readCount: number,
		ctx: OperationContext = {},
	): Promise<void> {
		// `save` inserts a new id and replaces the columns of a known id.
		const row = Object.assign(new AgentModelComparisonRecording(), {
			id,
			comparisonId,
			goldCaseId,
			entries: [...entries],
			readCount,
		});
		await this.table.managerFor(ctx).save(row);
	}

	async load(id: string, ctx: OperationContext = {}): Promise<RecordedOverlay[] | undefined> {
		const row = await this.table.managerFor(ctx).findOneBy(AgentModelComparisonRecording, { id });
		return row?.entries;
	}

	async remove(id: string, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentModelComparisonRecording, { id });
	}
}
