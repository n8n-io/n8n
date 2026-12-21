import {
	BaseRepository,
	type OperationContext,
	Person,
	TransactionRunner,
	WorkflowCustomFieldValue,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

class WorkflowCustomFieldValueTable extends BaseRepository<WorkflowCustomFieldValue> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowCustomFieldValue, dataSource.manager, transactionRunner);
	}
}

/** Exactly one of the two is set. */
export type CustomFieldValueColumn = { optionId: number } | { userId: string };

@Service()
export class WorkflowCustomFieldValueRepository {
	private readonly table: WorkflowCustomFieldValueTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new WorkflowCustomFieldValueTable(dataSource, transactionRunner);
	}

	/** Loads the definition and the option of each value. */
	async findByWorkflowIds(
		workflowIds: string[],
		ctx: OperationContext,
	): Promise<WorkflowCustomFieldValue[]> {
		if (workflowIds.length === 0) return [];
		return await this.table.managerFor(ctx).find(WorkflowCustomFieldValue, {
			where: { workflowId: In(workflowIds) },
			relations: { definition: true, option: true },
		});
	}

	/** Use the partial unique index for concurrent writes to a single-value field. */
	async upsertSingleValue(
		workflowId: string,
		definitionId: number,
		value: CustomFieldValueColumn,
		ctx: OperationContext,
	): Promise<void> {
		const manager = this.table.managerFor(ctx);
		await manager
			.createQueryBuilder()
			.insert()
			.into(WorkflowCustomFieldValue)
			.values({
				workflowId,
				definitionId,
				definitionType: 'optionId' in value ? 'single-select' : 'user',
				optionId: 'optionId' in value ? value.optionId : null,
				userId: 'userId' in value ? value.userId : null,
			})
			// SQLite supports a targetless upsert. PostgreSQL needs the partial index predicate.
			.orUpdate(
				['optionId', 'userId'],
				manager.connection.options.type === 'postgres' ? ['definitionId', 'workflowId'] : undefined,
				{ indexPredicate: '"definitionType" <> \'multi-select\'' },
			)
			.execute();
	}

	/** Replaces all options of a `multi-select` custom field. */
	async replaceMultiValues(
		workflowId: string,
		definitionId: number,
		optionIds: number[],
		ctx: OperationContext,
	): Promise<void> {
		await this.deleteValues(workflowId, definitionId, ctx);
		if (optionIds.length === 0) return;
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(WorkflowCustomFieldValue)
			.values(
				optionIds.map((optionId) => ({
					workflowId,
					definitionId,
					optionId,
					userId: null,
					definitionType: 'multi-select' as const,
				})),
			)
			.execute();
	}

	/** The people that user values reference. Service accounts are not in the result. */
	async findPeople(userIds: string[], ctx: OperationContext): Promise<Person[]> {
		if (userIds.length === 0) return [];
		return await this.table.managerFor(ctx).findBy(Person, { id: In(userIds) });
	}

	/** The user of a `user` custom field on a workflow, or `undefined` when it has no value. */
	async findUserId(
		workflowId: string,
		definitionId: number,
		ctx: OperationContext,
	): Promise<string | undefined> {
		const row = await this.table
			.managerFor(ctx)
			.findOneBy(WorkflowCustomFieldValue, { workflowId, definitionId });
		return row?.userId ?? undefined;
	}

	async deleteValues(workflowId: string, definitionId: number, ctx: OperationContext) {
		await this.table.managerFor(ctx).delete(WorkflowCustomFieldValue, { workflowId, definitionId });
	}
}
