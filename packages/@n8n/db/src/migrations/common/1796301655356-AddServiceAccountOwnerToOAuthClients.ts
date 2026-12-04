import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'oauth_clients';
const indexName = 'oauth_clients_service_account';

const serviceAccountComment =
	'ID of the service account that owns the client. NULL for a client that is not of a service account, for example a client that registered itself';

/**
 * Gives a client of the OAuth server of n8n an optional owner: a service
 * account. A service account has at most one client at this server. Existing
 * clients get NULL and do not change.
 *
 * This table lists the clients that the server of n8n verifies. The
 * credentials that n8n presents as a service account at a trusted source are
 * in `service_account_client_credential`.
 *
 * The CHECK keeps the legacy plain-text `clientSecret` empty on an owned
 * client: the hashes of its credentials are in `oauth_client_credential`.
 *
 * Raw `ALTER TABLE ADD COLUMN`, not the `addColumns` DSL helper: the table has
 * incoming CASCADE FKs (codes, tokens, consents), and the DSL recreates the
 * table on SQLite. The column is nullable, so SQLite adds it in place.
 */
export class AddServiceAccountOwnerToOAuthClients1796301655356 implements ReversibleMigration {
	async up({
		escape,
		runQuery,
		isPostgres,
		tablePrefix,
		schemaBuilder: { createIndex },
	}: MigrationContext) {
		const table = escape.tableName(tableName);
		const serviceAccountId = escape.columnName('serviceAccountId');
		const serviceAccountFk = escape.columnName(`FK_${tablePrefix}oauth_clients_serviceAccountId`);
		const ownerCheck = escape.columnName(`CHK_${tablePrefix}oauth_clients_owner`);
		const ownerCheckExpression = `${serviceAccountId} IS NULL OR ${escape.columnName('clientSecret')} IS NULL`;

		// SQLite cannot add a table constraint to an existing table, so the CHECK is a
		// column constraint there. A column constraint can name other columns.
		await runQuery(
			`ALTER TABLE ${table} ADD COLUMN ${serviceAccountId} ${isPostgres ? 'UUID' : 'VARCHAR'} CONSTRAINT ${serviceAccountFk} REFERENCES ${escape.tableName('service_account_details')} (${escape.columnName('userId')}) ON DELETE CASCADE${isPostgres ? '' : ` CONSTRAINT ${ownerCheck} CHECK (${ownerCheckExpression})`}`,
		);

		if (isPostgres) {
			await runQuery(
				`ALTER TABLE ${table} ADD CONSTRAINT ${ownerCheck} CHECK (${ownerCheckExpression})`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${table}.${serviceAccountId} IS '${serviceAccountComment}'`,
			);
		}

		// Also serves the cascade from a deleted service account.
		await createIndex(
			tableName,
			['serviceAccountId'],
			true,
			`IDX_${tablePrefix}${indexName}`,
			`${serviceAccountId} IS NOT NULL`,
		);
	}

	async down({
		escape,
		runQuery,
		isPostgres,
		tablePrefix,
		schemaBuilder: { dropIndex },
	}: MigrationContext) {
		const table = escape.tableName(tableName);

		// Loses the owners of the clients. The owned clients stay, without an owner.
		await dropIndex(tableName, ['serviceAccountId'], {
			customIndexName: `IDX_${tablePrefix}${indexName}`,
			skipIfMissing: true,
		});
		if (isPostgres) {
			await runQuery(
				`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${escape.columnName(`CHK_${tablePrefix}oauth_clients_owner`)}`,
			);
		}
		// On SQLite, the CHECK and the FK belong to the column and go with it.
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${escape.columnName('serviceAccountId')}`);
	}
}
