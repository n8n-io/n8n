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
				column('id').varchar(36).primary,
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

		await createTable(optionTable)
			.withColumns(
				column('id').varchar(36).primary,
				column('definitionId').varchar(36).notNull,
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

		for (const { tableName, shortName, resourceColumn, resourceTable } of valueTables) {
			const optionId = escape.columnName('optionId');
			const userId = escape.columnName('userId');
			const definitionId = escape.columnName('definitionId');
			const singleValueKey = escape.columnName('singleValueKey');

			await createTable(tableName)
				.withColumns(
					column('id').varchar(36).primary,
					column('definitionId').varchar(36).notNull,
					column(resourceColumn).varchar(36).notNull,
					column('optionId')
						.varchar(36)
						.comment('The option of a single-select or multi-select value, else NULL'),
					column('userId').uuid.comment('The user of a user value, else NULL'),
					column('singleValueKey')
						.varchar(36)
						.comment(
							'The definition id for a single-select or user value, NULL for a multi-select value',
						),
				)
				.withCheck(
					`CHK_${tablePrefix}${shortName}_one_value`,
					`(${optionId} IS NOT NULL AND ${userId} IS NULL) OR (${optionId} IS NULL AND ${userId} IS NOT NULL)`,
				)
				// A user value is always single-value, and the key is always its own definition id.
				.withCheck(
					`CHK_${tablePrefix}${shortName}_single_value_key`,
					`(${singleValueKey} IS NULL OR ${singleValueKey} = ${definitionId}) AND (${userId} IS NULL OR ${singleValueKey} IS NOT NULL)`,
				)
				.withForeignKey('definitionId', {
					tableName: definitionTable,
					columnName: 'id',
					onDelete: 'CASCADE',
					name: `FK_${tablePrefix}${shortName}_definitionId`,
				})
				.withForeignKey(resourceColumn, {
					tableName: resourceTable,
					columnName: 'id',
					onDelete: 'CASCADE',
					name: `FK_${tablePrefix}${shortName}_${resourceColumn}`,
				})
				.withForeignKey('optionId', {
					tableName: optionTable,
					columnName: 'id',
					onDelete: 'CASCADE',
					name: `FK_${tablePrefix}${shortName}_optionId`,
				})
				.withForeignKey('userId', {
					tableName: 'user',
					columnName: 'id',
					onDelete: 'CASCADE',
					name: `FK_${tablePrefix}${shortName}_userId`,
				});

			// Also serves the definition delete cascade, because `definitionId` leads.
			await createIndex(
				tableName,
				['definitionId', 'optionId', resourceColumn],
				true,
				`IDX_${tablePrefix}${shortName}_def_option_resource`,
			);
			await createIndex(
				tableName,
				['definitionId', 'userId', resourceColumn],
				true,
				`IDX_${tablePrefix}${shortName}_def_user_resource`,
			);
			// Multi-select values have a NULL `singleValueKey`, and NULLs do not collide.
			await createIndex(
				tableName,
				['singleValueKey', resourceColumn],
				true,
				`IDX_${tablePrefix}${shortName}_single_value_resource`,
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
