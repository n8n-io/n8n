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
 * Each existing row starts its own family, so the migration backfills `familyId`
 * with a random UUID for each row before the column becomes NOT NULL.
 *
 * `oauth_refresh_tokens` has no incoming foreign keys, so recreating it on
 * SQLite cascades nothing.
 */
export class TrackOAuthRefreshTokenRotation1796131390111 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const {
			schemaBuilder: { addColumns, addNotNull, column, createIndex },
		} = context;

		await addColumns(
			TABLE_NAME,
			[
				column('familyId').uuid.comment(
					'Shared by every refresh token rotated from one sign-in; a rotated token keeps the familyId of the token it replaced',
				),
				column('consumedAt').bigint.comment(
					'Unix timestamp in milliseconds when the token was rotated; NULL while the token is unused',
				),
			],
			{ recreatesOnSqlite: true },
		);
		await this.backfillFamilyIds(context);
		await addNotNull(TABLE_NAME, 'familyId', { recreatesOnSqlite: true });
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

	private async backfillFamilyIds({ escape, isPostgres, runQuery }: MigrationContext) {
		const familyId = escape.columnName('familyId');
		// The database evaluates each expression once for each row.
		const randomUuid = isPostgres ? 'gen_random_uuid()' : sqliteRandomUuid;
		await runQuery(
			`UPDATE ${escape.tableName(TABLE_NAME)} SET ${familyId} = ${randomUuid} WHERE ${familyId} IS NULL`,
		);
	}

	private async deleteConsumedTokens({ escape, runQuery }: MigrationContext) {
		await runQuery(
			`DELETE FROM ${escape.tableName(TABLE_NAME)} WHERE ${escape.columnName('consumedAt')} IS NOT NULL`,
		);
	}
}
