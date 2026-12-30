import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'oauth_access_tokens';

const credentialComment =
	'ID of the credential with which the client logged in to get the token. NULL for a token that no credential of a service account opened, for example a token from the authorization-code flow';

/**
 * Lets an access token of the OAuth server of n8n name the credential that
 * opened it. A revoke of one credential can then find the tokens of that
 * credential. Existing tokens get NULL and do not change.
 *
 * Raw `ALTER TABLE ADD COLUMN`, not the `addColumns` DSL helper: the DSL
 * recreates the table on SQLite. The column is nullable, so SQLite adds it in
 * place.
 */
export class AddCredentialToOAuthAccessTokens1796810781930 implements ReversibleMigration {
	async up({
		schemaBuilder: { createIndex },
		escape,
		tablePrefix,
		isPostgres,
		runQuery,
	}: MigrationContext) {
		const table = escape.tableName(tableName);
		const credentialId = escape.columnName('credentialId');
		const fk = escape.columnName(`FK_${tablePrefix}oauth_access_tokens_credentialId`);

		await runQuery(
			`ALTER TABLE ${table} ADD COLUMN ${credentialId} ${isPostgres ? 'UUID' : 'VARCHAR'} CONSTRAINT ${fk} REFERENCES ${escape.tableName('oauth_client_credential')} (${escape.columnName('id')}) ON DELETE CASCADE`,
		);

		if (isPostgres) {
			await runQuery(`COMMENT ON COLUMN ${table}.${credentialId} IS '${credentialComment}'`);
		}

		// Serves the cascade from a deleted credential, and the lookup of the tokens of one credential.
		// Partial: most tokens have no credential, and no lookup needs those rows.
		await createIndex(tableName, ['credentialId'], false, undefined, `${credentialId} IS NOT NULL`);
	}

	async down({ schemaBuilder: { dropIndex }, escape, runQuery }: MigrationContext) {
		await dropIndex(tableName, ['credentialId']);
		// Loses the link from each token to its credential. The tokens stay.
		// The foreign key belongs to the column and goes with it.
		await runQuery(
			`ALTER TABLE ${escape.tableName(tableName)} DROP COLUMN ${escape.columnName('credentialId')}`,
		);
	}
}
