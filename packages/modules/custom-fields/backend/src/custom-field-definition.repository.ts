import {
	BaseRepository,
	CustomFieldDefinition,
	type CustomFieldResourceType,
	type CustomFieldType,
	type OperationContext,
	TransactionRunner,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, In } from '@n8n/typeorm';

class CustomFieldDefinitionTable extends BaseRepository<CustomFieldDefinition> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(CustomFieldDefinition, dataSource.manager, transactionRunner);
	}
}

export type NewCustomFieldDefinitionRow = {
	key: string;
	label: string;
	type: CustomFieldType;
	required: boolean;
	appliesTo: CustomFieldResourceType[];
};

/** `key` and `type` are not in this type, because they are immutable. */
export type CustomFieldDefinitionChanges = Partial<
	Pick<CustomFieldDefinition, 'label' | 'required' | 'appliesTo'>
>;

@Service()
export class CustomFieldDefinitionRepository {
	private readonly table: CustomFieldDefinitionTable;

	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		this.table = new CustomFieldDefinitionTable(dataSource, transactionRunner);
	}

	async findAllWithOptions(ctx: OperationContext): Promise<CustomFieldDefinition[]> {
		return await this.table.managerFor(ctx).find(CustomFieldDefinition, {
			relations: { options: true },
			order: { createdAt: 'ASC', key: 'ASC', options: { position: 'ASC' } },
		});
	}

	async findByIdWithOptions(
		id: number,
		ctx: OperationContext,
	): Promise<CustomFieldDefinition | null> {
		return await this.table.managerFor(ctx).findOne(CustomFieldDefinition, {
			where: { id },
			relations: { options: true },
			order: { options: { position: 'ASC' } },
		});
	}

	async findByKeysWithOptions(
		keys: string[],
		ctx: OperationContext,
	): Promise<CustomFieldDefinition[]> {
		if (keys.length === 0) return [];
		return await this.table.managerFor(ctx).find(CustomFieldDefinition, {
			where: { key: In(keys) },
			relations: { options: true },
		});
	}

	async findById(id: number, ctx: OperationContext): Promise<CustomFieldDefinition | null> {
		return await this.table.managerFor(ctx).findOneBy(CustomFieldDefinition, { id });
	}

	async countAll(ctx: OperationContext): Promise<number> {
		return await this.table.managerFor(ctx).count(CustomFieldDefinition);
	}

	async existsByKey(key: string, ctx: OperationContext): Promise<boolean> {
		return await this.table.managerFor(ctx).existsBy(CustomFieldDefinition, { key });
	}

	async insertRow(
		row: NewCustomFieldDefinitionRow,
		ctx: OperationContext,
	): Promise<CustomFieldDefinition> {
		return await this.table.managerFor(ctx).save(CustomFieldDefinition, this.table.create(row));
	}

	/** Also sets `updatedAt`, so that an options-only change moves it too. */
	async updateById(
		id: number,
		changes: CustomFieldDefinitionChanges,
		ctx: OperationContext,
	): Promise<void> {
		await this.table
			.managerFor(ctx)
			.update(CustomFieldDefinition, { id }, { ...changes, updatedAt: new Date() });
	}

	/** The database deletes the options and the values of the definition. */
	async deleteById(id: number, ctx: OperationContext): Promise<boolean> {
		const result = await this.table.managerFor(ctx).delete(CustomFieldDefinition, { id });
		return (result.affected ?? 0) > 0;
	}
}
