import {
	BaseRepository,
	generateNanoId,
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
export type CustomFieldValueColumn = { optionId: string } | { userId: string };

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

	/**
	 * Sets the value of a `single-select` or `user` custom field. The unique index on
	 * `(singleValueKey, workflowId)` keeps one row, also for writes at the same time.
	 * `values` skips `@BeforeInsert`, so this method sets the id.
	 */
	async upsertSingleValue(
		workflowId: string,
		definitionId: string,
		value: CustomFieldValueColumn,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(WorkflowCustomFieldValue)
			.values({
				id: generateNanoId(),
				workflowId,
				definitionId,
				singleValueKey: definitionId,
				optionId: 'optionId' in value ? value.optionId : null,
				userId: 'userId' in value ? value.userId : null,
			})
			.orUpdate(['optionId', 'userId'], ['singleValueKey', 'workflowId'])
			.execute();
	}

	/** Replaces all options of a `multi-select` custom field. */
	async replaceMultiValues(
		workflowId: string,
		definitionId: string,
		optionIds: string[],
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
					id: generateNanoId(),
					workflowId,
					definitionId,
					optionId,
					userId: null,
					singleValueKey: null,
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
		definitionId: string,
		ctx: OperationContext,
	): Promise<string | undefined> {
		const row = await this.table
			.managerFor(ctx)
			.findOneBy(WorkflowCustomFieldValue, { workflowId, definitionId });
		return row?.userId ?? undefined;
	}

	async deleteValues(workflowId: string, definitionId: string, ctx: OperationContext) {
		await this.table.managerFor(ctx).delete(WorkflowCustomFieldValue, { workflowId, definitionId });
	}
}
