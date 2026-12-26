import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE_NAME = 'oauth_refresh_tokens';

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
 * Adds `consumedAt` for the time a token was rotated, which lets a later change
 * keep a rotated token as a consumed row instead of deleting it.
 *
 * `familyId` is NOT NULL with a database default that makes a new UUID for each
 * row. The default does two things: it gives each existing row its own family,
 * and it lets an instance of the previous release, which does not know the
 * column, still insert a refresh token during a rolling upgrade. A later
 * migration can drop the default once every writer sets the column.
 *
 * `oauth_refresh_tokens` has no incoming foreign keys, so recreating it on
 * SQLite cascades nothing. One `addColumns` call makes both columns, so SQLite
 * rebuilds the table once.
 */
export class TrackOAuthRefreshTokenRotation1796373669700 implements ReversibleMigration {
	async up({ isPostgres, schemaBuilder: { addColumns, column, createIndex } }: MigrationContext) {
		// The database evaluates the expression once for each row.
		const randomUuid = isPostgres ? 'gen_random_uuid()' : `(${sqliteRandomUuid})`;

		await addColumns(
			TABLE_NAME,
			[
				column('familyId')
					.uuid.notNull.default(randomUuid)
					.comment(
						'Shared by every refresh token rotated from one sign-in; a rotated token keeps the familyId of the token it replaced',
					),
				column('consumedAt').bigint.comment(
					'Unix timestamp in milliseconds when the token was rotated; NULL while the token is unused',
				),
			],
			{ recreatesOnSqlite: true },
		);
		await createIndex(TABLE_NAME, ['familyId']);
	}

	async down(context: MigrationContext) {
		const {
			schemaBuilder: { dropColumns, dropIndex },
		} = context;

		// Older code does not read `consumedAt`, so a consumed row would be a usable token again.
		await this.deleteConsumedTokens(context);
		await dropIndex(TABLE_NAME, ['familyId']);
		await dropColumns(TABLE_NAME, ['familyId', 'consumedAt'], { recreatesOnSqlite: true });
	}

	private async deleteConsumedTokens({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`DELETE FROM ${escape.tableName(TABLE_NAME)} WHERE ${escape.columnName('consumedAt')} IS NOT NULL`,
		);
	}
}
