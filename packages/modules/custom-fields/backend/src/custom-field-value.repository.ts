import {
	AgentCustomFieldValue,
	BaseRepository,
	type OperationContext,
	Person,
	TransactionRunner,
	WorkflowCustomFieldValue,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In, type EntityManager } from '@n8n/typeorm';

/** A resource that can have custom field values. */
export type CustomFieldResource = 'workflow' | 'agent';

/** Exactly one of the two is set. */
export type CustomFieldValueColumn = { optionId: number } | { userId: string };

/** A value row with the id of its workflow or agent as `resourceId`. */
export type CustomFieldValueRow = Pick<
	WorkflowCustomFieldValue,
	'definition' | 'option' | 'userId'
> & { resourceId: string };

const TABLES = {
	workflow: { entity: WorkflowCustomFieldValue, column: 'workflowId' },
	agent: { entity: AgentCustomFieldValue, column: 'agentId' },
} as const;

class CustomFieldValueTable extends BaseRepository<WorkflowCustomFieldValue> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(WorkflowCustomFieldValue, dataSource.manager, transactionRunner);
	}
}

/**
 * Reads and writes the rows of `workflow_custom_field_value` and `agent_custom_field_value`.
 * The two tables are the same, except for the name of the resource column.
 */
@Service()
export class CustomFieldValueRepository {
	private readonly table: CustomFieldValueTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new CustomFieldValueTable(dataSource, transactionRunner);
	}

	private target(resource: CustomFieldResource, ctx: OperationContext) {
		const { entity, column } = TABLES[resource];
		const manager: EntityManager = this.table.managerFor(ctx);
		const where = (resourceId: unknown, definitionId?: number) => ({
			[column]: resourceId,
			...(definitionId ? { definitionId } : {}),
		});
		return { entity, column, manager, where };
	}

	/** Loads the definition and the option of each value. */
	async findByResourceIds(
		resource: CustomFieldResource,
		resourceIds: string[],
		ctx: OperationContext,
	): Promise<CustomFieldValueRow[]> {
		if (resourceIds.length === 0) return [];
		const { entity, column, manager, where } = this.target(resource, ctx);
		const rows: Array<WorkflowCustomFieldValue | AgentCustomFieldValue> = await manager.find(
			entity,
			{ where: where(In(resourceIds)), relations: { definition: true, option: true } },
		);
		return rows.map((row) => ({
			resourceId: (row as unknown as Record<string, string>)[column],
			definition: row.definition,
			option: row.option,
			userId: row.userId,
		}));
	}

	/** Use the partial unique index for concurrent writes to a single-value field. */
	async upsertSingleValue(
		resource: CustomFieldResource,
		resourceId: string,
		definitionId: number,
		value: CustomFieldValueColumn,
		ctx: OperationContext,
	): Promise<void> {
		const { entity, column, manager } = this.target(resource, ctx);
		await manager
			.createQueryBuilder()
			.insert()
			.into(entity)
			.values({
				[column]: resourceId,
				definitionId,
				definitionType: 'optionId' in value ? 'single-select' : 'user',
				optionId: 'optionId' in value ? value.optionId : null,
				userId: 'userId' in value ? value.userId : null,
			})
			// SQLite supports a targetless upsert. PostgreSQL needs the partial index predicate.
			.orUpdate(
				['optionId', 'userId'],
				manager.connection.options.type === 'postgres' ? ['definitionId', column] : undefined,
				{ indexPredicate: '"definitionType" <> \'multi-select\'' },
			)
			.execute();
	}

	/** Replaces all options of a `multi-select` custom field. */
	async replaceMultiValues(
		resource: CustomFieldResource,
		resourceId: string,
		definitionId: number,
		optionIds: number[],
		ctx: OperationContext,
	): Promise<void> {
		await this.deleteValues(resource, resourceId, definitionId, ctx);
		if (optionIds.length === 0) return;
		const { entity, column, manager } = this.target(resource, ctx);
		await manager
			.createQueryBuilder()
			.insert()
			.into(entity)
			.values(
				optionIds.map((optionId) => ({
					[column]: resourceId,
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

	/** The people with the given emails. Emails match without case. */
	async findPeopleByEmails(emails: string[], ctx: OperationContext): Promise<Person[]> {
		if (emails.length === 0) return [];
		const lowerEmails = [...new Set(emails.map((email) => email.toLowerCase()))];
		return await this.table.managerFor(ctx).findBy(Person, { email: In(lowerEmails) });
	}

	/** The user of a `user` custom field on a resource, or `undefined` when it has no value. */
	async findUserId(
		resource: CustomFieldResource,
		resourceId: string,
		definitionId: number,
		ctx: OperationContext,
	): Promise<string | undefined> {
		const { entity, manager, where } = this.target(resource, ctx);
		const row = await manager.findOneBy(entity, where(resourceId, definitionId));
		return row?.userId ?? undefined;
	}

	async deleteValues(
		resource: CustomFieldResource,
		resourceId: string,
		definitionId: number,
		ctx: OperationContext,
	) {
		const { entity, manager, where } = this.target(resource, ctx);
		await manager.delete(entity, where(resourceId, definitionId));
	}
}
