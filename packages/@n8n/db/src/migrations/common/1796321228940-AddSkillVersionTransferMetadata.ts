import type { MigrationContext, ReversibleMigration } from '../migration-types';

export class AddSkillVersionTransferMetadata1796321228940 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres }: MigrationContext) {
		const table = escape.tableName('skill_version');
		const origin = escape.columnName('originVersionId');
		const versionNote = escape.columnName('versionNote');
		// Raw ALTER keeps SQLite from rebuilding a table that files and Agent pins reference.
		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${origin} ${isPostgres ? 'uuid' : 'varchar'}`);
		await runQuery(
			`ALTER TABLE ${table} ADD COLUMN ${versionNote} ${isPostgres ? 'json' : 'text'}`,
		);
		// Native and imported versions share one snapshot identity within each Skill.
		await runQuery(
			`CREATE UNIQUE INDEX ${escape.indexName('skill_version_snapshot_identity')} ON ${table} (${escape.columnName('skillId')}, COALESCE(${origin}, ${escape.columnName('id')}))`,
		);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${table}.${origin} IS 'Original snapshot UUID retained across imports. NULL for native versions and preservation copies. This ID can belong to another instance'`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${table}.${versionNote} IS 'Optional user text and a typed system explanation. Both can coexist. Excluded from content identity'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		await runQuery(`DROP INDEX ${escape.indexName('skill_version_snapshot_identity')}`);
		// Rollback discards transfer identities and notes. Saved content, files and pins stay.
		for (const name of ['versionNote', 'originVersionId']) {
			await runQuery(
				`ALTER TABLE ${escape.tableName('skill_version')} DROP COLUMN ${escape.columnName(name)}`,
			);
		}
	}
}
