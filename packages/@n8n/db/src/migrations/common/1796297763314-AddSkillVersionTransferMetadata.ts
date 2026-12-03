import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddSkillVersionTransferMetadata1796297763314 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres, schemaBuilder: { createIndex } }: MigrationContext) {
		const table = escape.tableName('skill_version');
		const origin = escape.columnName('originVersionId');
		const notes = escape.columnName('notes');
		// Raw ALTER keeps SQLite from rebuilding a table that files and Agent pins reference.
		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${origin} ${isPostgres ? 'uuid' : 'varchar'}`);
		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${notes} ${isPostgres ? 'json' : 'text'}`);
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
				`COMMENT ON COLUMN ${table}.${notes} IS 'One import explanation: imported, or import-kept-current with the previous local version number. Excluded from content identity'`,
			);
		}
	}

	async down({ escape, runQuery, schemaBuilder: { dropIndex } }: MigrationContext) {
		await dropIndex('skill_version', ['skillId', 'originVersionId']);
		// Rollback discards transfer identities and notes. Saved content, files and pins stay.
		for (const name of ['notes', 'originVersionId']) {
			await runQuery(
				`ALTER TABLE ${escape.tableName('skill_version')} DROP COLUMN ${escape.columnName(name)}`,
			);
		}
	}
}
