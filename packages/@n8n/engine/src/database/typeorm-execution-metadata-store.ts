import { In, type EntityManager, type Repository } from '@n8n/typeorm';

import { WorkflowExecution, WorkflowExecutionMetadata } from './entities';
import { KEEP_UPDATED_AT } from './keep-updated-at';
import type {
	ExecutionMetadataEntry,
	ExecutionMetadataStore,
	MetadataScope,
	MetadataValueCount,
} from '../execution/execution-metadata-store';
import { ExecutionNotFoundError } from '../execution/execution-store';

/** TypeORM-backed `ExecutionMetadataStore` adapter. */
export class TypeOrmExecutionMetadataStore implements ExecutionMetadataStore {
	constructor(private readonly metadata: Repository<WorkflowExecutionMetadata>) {}

	async replaceHostMetadata(
		executionId: string,
		values: Readonly<Record<string, readonly string[]>>,
	): Promise<ExecutionMetadataEntry[]> {
		return await this.metadata.manager.transaction(async (manager) => {
			const [locked] = await this.lockExecutions(manager, [executionId]);
			if (!locked) throw new ExecutionNotFoundError(executionId);

			const keys = Object.keys(values);
			if (keys.length > 0) {
				await manager.delete(WorkflowExecutionMetadata, {
					executionId,
					scope: 'host',
					key: In(keys),
				});
			}
			const rows = keys.flatMap((key) =>
				[...new Set(values[key])].map((value) => ({
					executionId,
					scope: 'host' as const,
					key,
					value,
				})),
			);
			if (rows.length > 0) await manager.insert(WorkflowExecutionMetadata, rows);

			const remaining = await manager.find(WorkflowExecutionMetadata, {
				select: { executionId: true, key: true, value: true },
				where: { executionId, scope: 'host' },
				order: { key: 'ASC', value: 'ASC' },
			});
			await manager.update(
				WorkflowExecution,
				{ id: executionId },
				{ excludeFromPruning: remaining.length > 0, ...KEEP_UPDATED_AT },
			);

			return remaining.map(({ key, value }) => ({ executionId, key, value }));
		});
	}

	async findMetadata(
		executionIds: readonly string[],
		scope: MetadataScope,
	): Promise<ExecutionMetadataEntry[]> {
		if (executionIds.length === 0) return [];
		return await this.metadata.find({
			select: { executionId: true, key: true, value: true },
			where: { executionId: In([...executionIds]), scope },
			order: { executionId: 'ASC', key: 'ASC', value: 'ASC' },
		});
	}

	async deleteHostValue(key: string, value: string): Promise<number> {
		return await this.metadata.manager.transaction(async (manager) => {
			const holders: Array<{ execution_id: string }> = await manager.query(
				`SELECT DISTINCT execution_id FROM workflow_execution_metadata
				 WHERE scope = 'host' AND key = $1 AND value = $2`,
				[key, value],
			);
			if (holders.length === 0) return 0;

			// Only the locked executions: an execution that gets the value after the
			// read above keeps it, and the host ignores a value it no longer knows.
			const ids = await this.lockExecutions(
				manager,
				holders.map((row) => row.execution_id),
			);
			if (ids.length === 0) return 0;

			await manager.query(
				`DELETE FROM workflow_execution_metadata
				 WHERE scope = 'host' AND key = $1 AND value = $2 AND execution_id = ANY($3)`,
				[key, value, ids],
			);
			await manager.query(
				`UPDATE workflow_execution execution SET exclude_from_pruning = false
				 WHERE execution.id = ANY($1)
					AND NOT EXISTS (
						SELECT 1 FROM workflow_execution_metadata metadata
						WHERE metadata.execution_id = execution.id AND metadata.scope = 'host'
					)`,
				[ids],
			);
			return ids.length;
		});
	}

	async countHostValues(key: string): Promise<MetadataValueCount[]> {
		return await this.metadata
			.createQueryBuilder('metadata')
			.select('metadata.value', 'value')
			.addSelect('COUNT(*)::int', 'count')
			.where("metadata.scope = 'host'")
			.andWhere('metadata.key = :key', { key })
			.groupBy('metadata.value')
			.orderBy('metadata.value', 'ASC')
			.getRawMany<MetadataValueCount>();
	}

	/**
	 * Locks the execution rows, in id order so two writers cannot deadlock. A
	 * lock serializes the host writes of one execution, and makes a prune of
	 * the execution wait for the flag that the write sets.
	 *
	 * @returns the ids of the executions that exist.
	 */
	private async lockExecutions(manager: EntityManager, ids: string[]): Promise<string[]> {
		const rows: Array<{ id: string }> = await manager
			.createQueryBuilder(WorkflowExecution, 'execution')
			.select('execution.id', 'id')
			.where('execution.id IN (:...ids)', { ids })
			.orderBy('execution.id')
			.setLock('pessimistic_write')
			.getRawMany();
		return rows.map((row) => row.id);
	}
}
