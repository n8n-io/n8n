import {
	BaseRepository,
	CustomFieldOption,
	generateNanoId,
	type OperationContext,
	TransactionRunner,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

class CustomFieldOptionTable extends BaseRepository<CustomFieldOption> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(CustomFieldOption, dataSource.manager, transactionRunner);
	}
}

export type NewCustomFieldOptionRow = Pick<
	CustomFieldOption,
	'definitionId' | 'label' | 'labelKey' | 'position'
>;

@Service()
export class CustomFieldOptionRepository {
	private readonly table: CustomFieldOptionTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new CustomFieldOptionTable(dataSource, transactionRunner);
	}

	async findByDefinitionIdAndLabelKeys(
		definitionId: string,
		labelKeys: string[],
		ctx: OperationContext,
	): Promise<CustomFieldOption[]> {
		if (labelKeys.length === 0) return [];
		return await this.table
			.managerFor(ctx)
			.findBy(CustomFieldOption, { definitionId, labelKey: In(labelKeys) });
	}

	/** Returns -1 when the definition has no options. */
	async findMaxPosition(definitionId: string, ctx: OperationContext): Promise<number> {
		const max = await this.table
			.managerFor(ctx)
			.maximum(CustomFieldOption, 'position', { definitionId });
		return max ?? -1;
	}

	/** `save`, not `insert`: the `@BeforeInsert` id generator runs only on an entity instance. */
	async insertRows(
		rows: NewCustomFieldOptionRow[],
		ctx: OperationContext,
	): Promise<CustomFieldOption[]> {
		if (rows.length === 0) return [];
		return await this.table.managerFor(ctx).save(
			CustomFieldOption,
			rows.map((row) => this.table.create(row)),
		);
	}

	/**
	 * Skips rows whose `labelKey` exists, so that requests at the same time do
	 * not fail on the unique index. `values` skips `@BeforeInsert`, so this
	 * method sets the ids. SQLite `INSERT OR IGNORE` also ignores `NOT NULL` and
	 * foreign key failures, so the caller must read the rows again.
	 */
	async insertRowsIfAbsent(rows: NewCustomFieldOptionRow[], ctx: OperationContext) {
		if (rows.length === 0) return;
		await this.table
			.managerFor(ctx)
			.createQueryBuilder()
			.insert()
			.into(CustomFieldOption)
			.values(rows.map((row) => ({ ...row, id: generateNanoId() })))
			.orIgnore()
			.execute();
	}

	async updateLabel(
		id: string,
		{ label, labelKey }: Pick<CustomFieldOption, 'label' | 'labelKey'>,
		ctx: OperationContext,
	): Promise<void> {
		await this.table.managerFor(ctx).update(CustomFieldOption, { id }, { label, labelKey });
	}

	/** The database deletes the values that reference the option. */
	async deleteById(id: string, ctx: OperationContext): Promise<void> {
		await this.table.managerFor(ctx).delete(CustomFieldOption, { id });
	}
}
