import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'oauth_access_tokens';
const columnName = 'resource';

const resourceComment =
	'RFC 8707 resource indicator the token was minted for. NULL on rows created before this column existed';

/**
 * Records the protected resource on each OAuth access token so revoking a resource deletes its
 * access tokens immediately instead of waiting for them to expire.
 *
 * The column is nullable so existing rows survive and instances on the previous release keep
 * inserting without it during a rolling deploy.
 *
 * Raw `ALTER TABLE ADD COLUMN` / `DROP COLUMN` avoids rebuilding the table on SQLite.
 */
export class AddResourceToOAuthAccessTokens1796322430025 implements ReversibleMigration {
	async up({ escape, runQuery, isPostgres, schemaBuilder: { createIndex } }: MigrationContext) {
		const table = escape.tableName(tableName);
		const resource = escape.columnName(columnName);

		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${resource} VARCHAR`);

		if (isPostgres) {
			await runQuery(`COMMENT ON COLUMN ${table}.${resource} IS '${resourceComment}'`);
		}

		await createIndex(tableName, [columnName], false, undefined, `${resource} IS NOT NULL`);
	}

	async down({ escape, runQuery, schemaBuilder: { dropIndex } }: MigrationContext) {
		// Loses the stored resource on access tokens; the tokens themselves stay valid until expiry.
		await dropIndex(tableName, [columnName], { skipIfMissing: true });
		await runQuery(
			`ALTER TABLE ${escape.tableName(tableName)} DROP COLUMN ${escape.columnName(columnName)}`,
		);
	}
}
