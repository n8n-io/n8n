import type { MigrationContext, ReversibleMigration } from '../migration-types';

const accessTokens = 'oauth_access_tokens';
const refreshTokens = 'oauth_refresh_tokens';

/** Each access token before this migration had this lifetime. */
const ACCESS_TOKEN_LIFETIME_MS = 60 * 60 * 1000;

const expiresAtComment =
	'Unix timestamp in milliseconds at which the token expires. NULL for a token that a version without this column wrote';

/**
 * Stores the expiry of each access token of the OAuth server of n8n, so that a
 * cleanup can find the expired tokens. Before, only the signed token text held
 * the expiry.
 *
 * Existing tokens get the time of this migration plus one hour. Each of them
 * had a lifetime of one hour, so no token is valid for longer than that.
 *
 * Raw `ALTER TABLE ADD COLUMN`, not the `addColumns` DSL helper: the DSL
 * recreates the table on SQLite. The column is nullable, so SQLite adds it in
 * place.
 *
 * Also creates the index on the expiry of the refresh tokens. The entity
 * declares it, but no earlier migration created it.
 */
export class AddExpiresAtToOAuthAccessTokens1796981402199 implements ReversibleMigration {
	async up({ schemaBuilder: { createIndex }, escape, isPostgres, runQuery }: MigrationContext) {
		const table = escape.tableName(accessTokens);
		const expiresAt = escape.columnName('expiresAt');
		const existingTokensExpireAt = Date.now() + ACCESS_TOKEN_LIFETIME_MS;

		if (isPostgres) {
			// A constant default changes only the catalog, so Postgres rewrites no row.
			// The default goes away again: a token without an expiry must get NULL.
			await runQuery(
				`ALTER TABLE ${table} ADD COLUMN ${expiresAt} BIGINT DEFAULT ${existingTokensExpireAt}`,
			);
			await runQuery(`ALTER TABLE ${table} ALTER COLUMN ${expiresAt} DROP DEFAULT`);
			await runQuery(`COMMENT ON COLUMN ${table}.${expiresAt} IS '${expiresAtComment}'`);
		} else {
			await runQuery(`ALTER TABLE ${table} ADD COLUMN ${expiresAt} BIGINT`);
			await runQuery(`UPDATE ${table} SET ${expiresAt} = ${existingTokensExpireAt}`);
		}

		// Both serve the cleanup, which deletes the tokens that expired before a cutoff.
		await createIndex(accessTokens, ['expiresAt']);
		await createIndex(refreshTokens, ['expiresAt']);
	}

	async down({ schemaBuilder: { dropIndex }, escape, runQuery }: MigrationContext) {
		await dropIndex(refreshTokens, ['expiresAt']);
		// Before the column: SQLite does not drop a column that an index uses.
		await dropIndex(accessTokens, ['expiresAt']);
		// Loses the stored expiry of each access token. The tokens stay.
		await runQuery(
			`ALTER TABLE ${escape.tableName(accessTokens)} DROP COLUMN ${escape.columnName('expiresAt')}`,
		);
	}
}
