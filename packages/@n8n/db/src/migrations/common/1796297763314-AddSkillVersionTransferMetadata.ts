import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddSkillVersionTransferMetadata1796297763314 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres, schemaBuilder: { createIndex } }: MigrationContext) {
		const table = escape.tableName('skill_version');
		const origin = escape.columnName('originVersionId');
		const versionNote = escape.columnName('versionNote');
		// Raw ALTER keeps SQLite from rebuilding a table that files and Agent pins reference.
		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${origin} ${isPostgres ? 'uuid' : 'varchar'}`);
		await runQuery(
			`ALTER TABLE ${table} ADD COLUMN ${versionNote} ${isPostgres ? 'json' : 'text'}`,
		);
		await createIndex(
			'skill_version',
			['skillId', 'originVersionId'],
			true,
			undefined,
			`${origin} IS NOT NULL`,
		);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${table}.${origin} IS 'Original snapshot UUID retained across imports. NULL for native versions and preservation copies. This ID can belong to another instance'`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${table}.${versionNote} IS 'Version explanation: user with text, imported, or import-kept-current with previousVersion. Excluded from content identity'`,
			);
		}
	}

	async down({ escape, runQuery, schemaBuilder: { dropIndex } }: MigrationContext) {
		await dropIndex('skill_version', ['skillId', 'originVersionId']);
		// Rollback discards transfer identities and notes. Saved content, files and pins stay.
		for (const name of ['versionNote', 'originVersionId']) {
			await runQuery(
				`ALTER TABLE ${escape.tableName('skill_version')} DROP COLUMN ${escape.columnName(name)}`,
			);
		}
	}
}
