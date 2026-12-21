import type { MigrationContext, ReversibleMigration } from '../migration-types';

const definitionTable = 'custom_field_definition';
const optionTable = 'custom_field_option';

const valueTables = [
	{
		tableName: 'workflow_custom_field_value',
		shortName: 'wf_field_value',
		resourceColumn: 'workflowId',
		resourceTable: 'workflow_entity',
	},
	{
		tableName: 'agent_custom_field_value',
		shortName: 'agent_field_value',
		resourceColumn: 'agentId',
		resourceTable: 'agents',
	},
] as const;

export class CreateCustomFieldTables1797604361135 implements ReversibleMigration {
	async up({
		schemaBuilder: { createTable, createIndex, column },
		escape,
		tablePrefix,
	}: MigrationContext) {
		const key = escape.columnName('key');

		await createTable(definitionTable)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('key')
					.varchar(64)
					.notNull.comment('Stable key of the custom field: lowercase, unique and immutable'),
				column('label').varchar(128).notNull.comment('Display name of the custom field'),
				column('type')
					.varchar(32)
					.notNull.withEnumCheck(['single-select', 'multi-select', 'user'])
					.comment(
						'Value type of the custom field. Immutable, because the value rules depend on it',
					),
				column('required')
					.bool.notNull.default(false)
					.comment('Whether each resource that the custom field applies to must have a value'),
				column('appliesTo').json.notNull.comment(
					'Resource types that the custom field applies to, as a JSON array of "workflow" and "agent"',
				),
			)
			.withTimestamps.withCheck(
				`CHK_${tablePrefix}${definitionTable}_key`,
				`${key} = LOWER(${key})`,
			);
		await createIndex(definitionTable, ['key'], true, `IDX_${tablePrefix}${definitionTable}_key`);

		// Composite foreign keys need a unique target for each pair of columns.
		await createIndex(
			definitionTable,
			['id', 'type'],
			true,
			`IDX_${tablePrefix}${definitionTable}_id_type`,
		);
		await createTable(optionTable)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('definitionId').int.notNull,
				column('label').varchar(128).notNull.comment('Display name of the option'),
				column('labelKey')
					.varchar(128)
					.notNull.comment(
						'Lowercase label, for a case-insensitive unique label in each definition',
					),
				column('position').int.notNull.comment('Sort order of the option in its definition'),
			)
			.withForeignKey('definitionId', {
				tableName: definitionTable,
				columnName: 'id',
				onDelete: 'CASCADE',
				name: `FK_${tablePrefix}${optionTable}_definitionId`,
			});
		// Also serves the definition delete cascade, because `definitionId` leads.
		await createIndex(
			optionTable,
			['definitionId', 'labelKey'],
			true,
			`IDX_${tablePrefix}${optionTable}_definitionId_labelKey`,
		);

		await createIndex(
			optionTable,
			['id', 'definitionId'],
			true,
			`IDX_${tablePrefix}${optionTable}_id_definitionId`,
		);
		for (const { tableName, shortName, resourceColumn, resourceTable } of valueTables) {
			const optionId = escape.columnName('optionId');
			const userId = escape.columnName('userId');
			const definitionType = escape.columnName('definitionType');
			await createTable(tableName)
				.withColumns(
					column('id').int.primary.autoGenerate2,
					column('definitionId').int.notNull,
					column(resourceColumn).varchar(36).notNull,
					column('definitionType')
						.varchar(32)
						.notNull.comment('Must match the type of the definition'),
					column('optionId').int.comment(
						'The option of a single-select or multi-select value, else NULL',
					),
					column('userId').uuid.comment('The user of a user value, else NULL'),
				)
				.withCheck(
					`CHK_${tablePrefix}${shortName}_one_value`,
					`(${definitionType} = 'user' AND ${optionId} IS NULL AND ${userId} IS NOT NULL) OR (${definitionType} <> 'user' AND ${optionId} IS NOT NULL AND ${userId} IS NULL)`,
				)
				.withForeignKey(['definitionId', 'definitionType'], {
					tableName: definitionTable,
					columnName: ['id', 'type'],
					onDelete: 'CASCADE',
					name: `FK_${tablePrefix}${shortName}_definitionId`,
				})
				.withForeignKey(resourceColumn, {
					tableName: resourceTable,
					columnName: 'id',
					onDelete: 'CASCADE',
					name: `FK_${tablePrefix}${shortName}_${resourceColumn}`,
				})
				.withForeignKey(['optionId', 'definitionId'], {
					tableName: optionTable,
					columnName: ['id', 'definitionId'],
					onDelete: 'CASCADE',
					name: `FK_${tablePrefix}${shortName}_optionId`,
				})
				.withForeignKey('userId', {
					tableName: 'user',
					columnName: 'id',
					onDelete: 'CASCADE',
					name: `FK_${tablePrefix}${shortName}_userId`,
				});

			// Only multi-select fields can have more than one value per resource.
			await createIndex(
				tableName,
				['definitionId', resourceColumn],
				true,
				`IDX_${tablePrefix}${shortName}_single_value_resource`,
				`${definitionType} <> 'multi-select'`,
			);
			await createIndex(
				tableName,
				['definitionId', 'optionId', resourceColumn],
				true,
				`IDX_${tablePrefix}${shortName}_def_option_resource`,
				`${optionId} IS NOT NULL`,
			);
			// The definition cascade must also find rows outside the partial indexes.
			await createIndex(
				tableName,
				['definitionId'],
				false,
				`IDX_${tablePrefix}${shortName}_definitionId`,
			);
			await createIndex(tableName, ['optionId'], false, `IDX_${tablePrefix}${shortName}_optionId`);
			await createIndex(tableName, ['userId'], false, `IDX_${tablePrefix}${shortName}_userId`);
			await createIndex(
				tableName,
				[resourceColumn],
				false,
				`IDX_${tablePrefix}${shortName}_${resourceColumn}`,
			);
		}
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		for (const { tableName } of valueTables) {
			await dropTable(tableName);
		}
		await dropTable(optionTable);
		await dropTable(definitionTable);
	}
}
