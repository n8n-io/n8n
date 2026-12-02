import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'service_account_details';

const descriptionComment = 'What the service account is for, as an admin describes it';
const createdByComment =
	'ID of the user who created the service account. NULL when n8n created it, or when the user was deleted';

/**
 * Adds the description and the creator of a service account. Existing rows get
 * NULL in both columns: they belong to agents, which n8n created.
 *
 * Raw `ALTER TABLE ADD COLUMN`, not the `addColumns` DSL helper: `oauth_clients`
 * references this table with a CASCADE FK, and the DSL recreates the table on
 * SQLite. The columns are nullable, so SQLite adds them in place.
 */
export class AddDescriptionAndCreatorToServiceAccountDetails1796224188545
	implements ReversibleMigration
{
	async up({
		escape,
		runQuery,
		isPostgres,
		tablePrefix,
		schemaBuilder: { createIndex },
	}: MigrationContext) {
		const table = escape.tableName(tableName);
		const description = escape.columnName('description');
		const createdById = escape.columnName('createdById');
		const createdByFk = escape.columnName(`FK_${tablePrefix}service_account_details_createdById`);

		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${description} TEXT`);
		await runQuery(
			`ALTER TABLE ${table} ADD COLUMN ${createdById} ${isPostgres ? 'UUID' : 'VARCHAR'} CONSTRAINT ${createdByFk} REFERENCES ${escape.tableName('user')} (${escape.columnName('id')}) ON DELETE SET NULL`,
		);

		if (isPostgres) {
			await runQuery(`COMMENT ON COLUMN ${table}.${description} IS '${descriptionComment}'`);
			await runQuery(`COMMENT ON COLUMN ${table}.${createdById} IS '${createdByComment}'`);
		}

		// Serves the SET NULL when a user is deleted.
		await createIndex(tableName, ['createdById']);
	}

	async down({ escape, runQuery, schemaBuilder: { dropIndex } }: MigrationContext) {
		const table = escape.tableName(tableName);

		// Loses the descriptions and the creators of the service accounts.
		await dropIndex(tableName, ['createdById'], { skipIfMissing: true });
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${escape.columnName('createdById')}`);
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${escape.columnName('description')}`);
	}
}
