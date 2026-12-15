import { BaseRepository, ExecutionEntity, type OperationContext, TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import { type BaseEntity, DataSource, In, QueryFailedError } from '@n8n/typeorm';

import { ModelUsageEntity } from '../entities/model-usage.entity';

/** About 15,500 parameters for each insert: below the limits of Postgres and SQLite. */
const INSERT_CHUNK_SIZE = 500;

type RequiredColumns = 'callId' | 'finishedAt' | 'callerType' | 'provider' | 'model';

/** A row to insert. Columns left out get NULL, or their default in the migration. */
export type NewModelUsageRow = Pick<ModelUsageEntity, RequiredColumns> &
	Partial<Omit<ModelUsageEntity, RequiredColumns | keyof BaseEntity>>;

/** The workflow version that an execution runs. */
export type WorkflowVersion = { workflowId: string; versionId: string };

/**
 * Whether the database refuses a row for good, such as a value too long for its column. Writing
 * it again fails again, so the row is dropped instead.
 */
export function isRefusedRow(error: unknown) {
	if (!(error instanceof QueryFailedError)) return false;
	const driverError: unknown = error.driverError;
	if (typeof driverError !== 'object' || driverError === null || !('code' in driverError)) {
		return false;
	}
	const { code } = driverError;
	if (typeof code !== 'string') return false;
	// Postgres: data exceptions (class 22) and constraint violations (class 23). SQLite: constraints.
	return code.startsWith('22') || code.startsWith('23') || code.startsWith('SQLITE_CONSTRAINT');
}

class ModelUsageTable extends BaseRepository<ModelUsageEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(ModelUsageEntity, dataSource.manager, transactionRunner);
	}
}

/** The only reader and writer of `model_usage`. */
@Service()
export class ModelUsageRepository {
	private readonly table: ModelUsageTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new ModelUsageTable(dataSource, transactionRunner);
	}

	/**
	 * Inserts the rows in chunks. A row whose `callId` is already stored is skipped, because
	 * two capture points that see the same call report the same `callId`.
	 */
	async insertIgnoringDuplicates(
		rows: readonly NewModelUsageRow[],
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);

		for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
			await manager
				.createQueryBuilder()
				.insert()
				.into(ModelUsageEntity)
				.values(rows.slice(offset, offset + INSERT_CHUNK_SIZE))
				// Both drivers render ON CONFLICT DO NOTHING, which skips unique conflicts only.
				.orIgnore()
				.updateEntity(false)
				.execute();
		}
	}

	/**
	 * The workflow version of each execution that has one. Deleted executions are included: a run
	 * that does not save its data is deleted when it ends, before its calls are written.
	 */
	async findWorkflowVersions(
		executionIds: readonly string[],
		ctx: OperationContext,
	): Promise<Map<string, WorkflowVersion>> {
		const versions = new Map<string, WorkflowVersion>();
		// Execution IDs are numbers in the database: another value would fail the whole query.
		const ids = executionIds.filter((id) => /^\d+$/.test(id));
		if (ids.length === 0) return versions;

		const executions = await this.table.managerFor(ctx).find(ExecutionEntity, {
			select: ['id', 'workflowId', 'workflowVersionId'],
			where: { id: In(ids) },
			withDeleted: true,
		});
		for (const { id, workflowId, workflowVersionId } of executions) {
			if (workflowVersionId) versions.set(id, { workflowId, versionId: workflowVersionId });
		}
		return versions;
	}
}
