import type { MigrationContext, ReversibleMigration } from '../migration-types';

const table = 'agents';
const columnName = 'runtimeRevision';

/**
 * Drop `agents.runtimeRevision`.
 *
 * The column was added in #48096 to detect stale cached agent runtimes across
 * processes; the runtime cache was removed in #48532, so nothing reads or
 * writes this column. No `n8n@` release contains this column, so dropping it in
 * one step does not break rolling deploys.
 */
export class DropRuntimeRevisionFromAgents1798037486342 implements ReversibleMigration {
	async up({
		isSqlite,
		escape,
		runQuery,
		queryRunner,
		tablePrefix,
		schemaBuilder: { dropColumns },
	}: MigrationContext) {
		// `agents` has incoming foreign keys. Drop the column in place on SQLite so
		// that the table is not rebuilt.
		if (isSqlite) {
			await runQuery(
				`ALTER TABLE ${escape.tableName(table)} DROP COLUMN ${escape.columnName(columnName)}`,
			);
			await queryRunner.getTable(`${tablePrefix}${table}`);
			return;
		}

		await dropColumns(table, [columnName], { recreatesOnSqlite: true });
	}

	async down({
		isSqlite,
		escape,
		runQuery,
		queryRunner,
		tablePrefix,
		schemaBuilder: { addColumns, column },
	}: MigrationContext) {
		// Restores the column with its default value 0; previous revision counts
		// are not preserved on rollback.
		if (isSqlite) {
			await runQuery(
				`ALTER TABLE ${escape.tableName(table)} ADD COLUMN ${escape.columnName(columnName)} integer NOT NULL DEFAULT 0`,
			);
			await queryRunner.getTable(`${tablePrefix}${table}`);
			return;
		}

		await addColumns(
			table,
			[
				column(columnName)
					.int.notNull.default(0)
					.comment('Advances on each change that makes cached agent runtimes stale'),
			],
			{ recreatesOnSqlite: true },
		);
	}
}
