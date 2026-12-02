import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'oauth_clients';

const serviceAccountComment =
	'ID of the service account that owns the client. NULL for a client that is not of a service account, for example a client that registered itself';
const trustedSourceComment =
	'ID of the trusted source at which the client is registered. Set only for the client of a service account';

/**
 * Gives a client of the OAuth server an optional owner: a service account at a
 * trusted source. A service account has at most one client at each trusted
 * source. Existing clients get NULL in both columns and do not change.
 *
 * The CHECK keeps the two columns together, so that the unique index covers
 * each owned client. It also keeps the legacy plain-text `clientSecret` empty
 * on an owned client: its credentials are in `oauth_client_credential`.
 *
 * Raw `ALTER TABLE ADD COLUMN`, not the `addColumns` DSL helper: the table has
 * incoming CASCADE FKs (codes, tokens, consents), and the DSL recreates the
 * table on SQLite. The columns are nullable, so SQLite adds them in place.
 */
export class AddServiceAccountOwnerToOAuthClients1796219697237 implements ReversibleMigration {
	async up({
		escape,
		runQuery,
		isPostgres,
		tablePrefix,
		schemaBuilder: { createIndex },
	}: MigrationContext) {
		const table = escape.tableName(tableName);
		const serviceAccountId = escape.columnName('serviceAccountId');
		const trustedSourceId = escape.columnName('trustedSourceId');
		const clientSecret = escape.columnName('clientSecret');
		const serviceAccountFk = escape.columnName(`FK_${tablePrefix}oauth_clients_serviceAccountId`);
		const trustedSourceFk = escape.columnName(`FK_${tablePrefix}oauth_clients_trustedSourceId`);
		const ownerCheck = escape.columnName(`CHK_${tablePrefix}oauth_clients_owner`);
		const ownerCheckExpression = `(${serviceAccountId} IS NULL AND ${trustedSourceId} IS NULL) OR (${serviceAccountId} IS NOT NULL AND ${trustedSourceId} IS NOT NULL AND ${clientSecret} IS NULL)`;
		const uuidType = isPostgres ? 'UUID' : 'VARCHAR';

		await runQuery(
			`ALTER TABLE ${table} ADD COLUMN ${serviceAccountId} ${uuidType} CONSTRAINT ${serviceAccountFk} REFERENCES ${escape.tableName('service_account_details')} (${escape.columnName('userId')}) ON DELETE CASCADE`,
		);

		if (isPostgres) {
			await runQuery(
				`ALTER TABLE ${table} ADD COLUMN ${trustedSourceId} VARCHAR(36) CONSTRAINT ${trustedSourceFk} REFERENCES ${escape.tableName('trusted_source')} (${escape.columnName('id')}) ON DELETE CASCADE`,
			);
			await runQuery(
				`ALTER TABLE ${table} ADD CONSTRAINT ${ownerCheck} CHECK (${ownerCheckExpression})`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${table}.${serviceAccountId} IS '${serviceAccountComment}'`,
			);
			await runQuery(`COMMENT ON COLUMN ${table}.${trustedSourceId} IS '${trustedSourceComment}'`);
		} else {
			// SQLite cannot add a table constraint to an existing table. A column
			// constraint can name other columns, so the CHECK goes on the column
			// that is added last.
			await runQuery(
				`ALTER TABLE ${table} ADD COLUMN ${trustedSourceId} VARCHAR(36) CONSTRAINT ${trustedSourceFk} REFERENCES ${escape.tableName('trusted_source')} (${escape.columnName('id')}) ON DELETE CASCADE CONSTRAINT ${ownerCheck} CHECK (${ownerCheckExpression})`,
			);
		}

		// Also serves the cascade from a deleted service account.
		await createIndex(
			tableName,
			['serviceAccountId', 'trustedSourceId'],
			true,
			`IDX_${tablePrefix}oauth_clients_service_account_source`,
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
		await dropIndex(tableName, ['serviceAccountId', 'trustedSourceId'], {
			customIndexName: `IDX_${tablePrefix}oauth_clients_service_account_source`,
			skipIfMissing: true,
		});
		if (isPostgres) {
			await runQuery(
				`ALTER TABLE ${table} DROP CONSTRAINT IF EXISTS ${escape.columnName(`CHK_${tablePrefix}oauth_clients_owner`)}`,
			);
		}
		// On SQLite, the CHECK and the FK belong to the column and go with it.
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${escape.columnName('trustedSourceId')}`);
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${escape.columnName('serviceAccountId')}`);
	}
}
