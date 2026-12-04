import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Adds a monotonic session generation counter to the `user` table. An
 * increment ends every earlier session of the user.
 *
 * Raw ALTER TABLE avoids SQLite table recreation, which would copy the table
 * and fire incoming foreign-key CASCADE rules.
 */
export class AddSessionGenerationToUser1796302969000 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres, queryRunner, tablePrefix }: MigrationContext) {
		// A renamed file reruns on instances that ran the old name. Skip, do not fail.
		if (await queryRunner.hasColumn(`${tablePrefix}user`, 'sessionGeneration')) return;

		const table = escape.tableName('user');
		const column = escape.columnName('sessionGeneration');

		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${column} integer NOT NULL DEFAULT 0`);

		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${table}.${column} IS 'Monotonic counter in the session hash. An increment ends every earlier session of the user'`,
			);
		}
	}

	async down({ escape, runQuery }: MigrationContext) {
		const table = escape.tableName('user');
		const column = escape.columnName('sessionGeneration');

		// Dropping the column removes each user's stored session generation counter.
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${column}`);
	}
}
