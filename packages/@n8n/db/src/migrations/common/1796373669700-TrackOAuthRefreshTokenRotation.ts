import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE_NAME = 'oauth_refresh_tokens';

const FAMILY_ID_COMMENT =
	'Shared by every refresh token rotated from one sign-in; a rotated token keeps the familyId of the token it replaced';
const CONSUMED_AT_COMMENT =
	'Unix timestamp in milliseconds when the token was rotated; NULL while the token is unused';

// SQLite has no UUID function. This builds a version 4 UUID from random bytes.
const sqliteRandomUuid = [
	'lower(hex(randomblob(4)))',
	"'-'",
	'lower(hex(randomblob(2)))',
	"'-4'",
	'substr(lower(hex(randomblob(2))), 2)',
	"'-'",
	"substr('89ab', 1 + (random() & 3), 1)",
	'substr(lower(hex(randomblob(2))), 2)',
	"'-'",
	'lower(hex(randomblob(6)))',
].join(' || ');

/**
 * Links every refresh token to its family: the tokens rotated from one sign-in.
 * Adds `consumedAt` for the time a token was rotated, which lets the service
 * keep a rotated token as a consumed row instead of deleting it.
 *
 * On Postgres and SQLite, `familyId` is NOT NULL with a database default that
 * makes a new UUID for each row. The default gives each existing row its own
 * family, and it lets an instance of the previous release, which does not know
 * the column, still insert a refresh token during a rolling upgrade.
 *
 * MySQL and MariaDB do not support this default on every supported version, so
 * the migration fills existing rows with `UUID()` and then sets NOT NULL. The
 * application always sets `familyId`.
 *
 * `oauth_refresh_tokens` has no incoming foreign keys, so recreating it on
 * SQLite cascades nothing. One `addColumns` call makes both columns, so SQLite
 * rebuilds the table once.
 */
export class TrackOAuthRefreshTokenRotation1796373669700 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const {
			isMysql,
			isPostgres,
			schemaBuilder: { addColumns, column, createIndex },
		} = context;

		if (isMysql) {
			await this.addColumnsOnMysql(context);
		} else {
			// The database evaluates the expression once for each row.
			const randomUuid = isPostgres ? 'gen_random_uuid()' : `(${sqliteRandomUuid})`;

			await addColumns(TABLE_NAME, [
				column('familyId').uuid.notNull.default(randomUuid).comment(FAMILY_ID_COMMENT),
				column('consumedAt').bigint.comment(CONSUMED_AT_COMMENT),
			]);
		}

		await createIndex(TABLE_NAME, ['familyId']);
	}

	async down(context: MigrationContext) {
		const {
			schemaBuilder: { dropColumns, dropIndex },
		} = context;

		// Older code does not read `consumedAt`, so a consumed row would be a usable token again.
		await this.deleteConsumedTokens(context);
		await dropIndex(TABLE_NAME, ['familyId']);
		await dropColumns(TABLE_NAME, ['familyId', 'consumedAt']);
	}

	private async addColumnsOnMysql({
		escape,
		runQuery,
		schemaBuilder: { addColumns, addNotNull, column },
	}: MigrationContext) {
		await addColumns(TABLE_NAME, [
			column('familyId').uuid.comment(FAMILY_ID_COMMENT),
			column('consumedAt').bigint.comment(CONSUMED_AT_COMMENT),
		]);
		// MySQL evaluates UUID() once for each row, so each existing token gets its own family.
		await runQuery(
			`UPDATE ${escape.tableName(TABLE_NAME)} SET ${escape.columnName('familyId')} = UUID()`,
		);
		await addNotNull(TABLE_NAME, 'familyId');
	}

	private async deleteConsumedTokens({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`DELETE FROM ${escape.tableName(TABLE_NAME)} WHERE ${escape.columnName('consumedAt')} IS NOT NULL`,
		);
	}
}
