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

/** The key of a recording: one gold case of one comparison. */
export interface RecordingKey {
	comparisonId: string;
	goldCaseId: string;
}

@Service()
export class ModelComparisonRecordingRepository {
	private readonly table: ModelComparisonRecordingTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelComparisonRecordingTable(dataSource, transactionRunner);
	}

	/** A second call with the same key replaces the entries. */
	async save(
		key: RecordingKey,
		entries: readonly RecordedOverlay[],
		readCount: number,
		ctx: OperationContext = {},
	): Promise<void> {
		// `save` inserts a new key and replaces the columns of a known key.
		const row = Object.assign(new AgentModelComparisonRecording(), {
			...key,
			entries: [...entries],
			readCount,
		});
		await this.table.managerFor(ctx).save(row);
	}

	async load(
		key: RecordingKey,
		ctx: OperationContext = {},
	): Promise<RecordedOverlay[] | undefined> {
		const row = await this.table.managerFor(ctx).findOneBy(AgentModelComparisonRecording, key);
		return row?.entries;
	}

	async remove(key: RecordingKey, ctx: OperationContext = {}): Promise<void> {
		await this.table.managerFor(ctx).delete(AgentModelComparisonRecording, key);
	}
}
