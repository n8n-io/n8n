import { TableUnique } from '@n8n/typeorm';

import type { MigrationContext, ReversibleMigration } from '../migration-types';

const table = 'oauth_user_consents';
const oldUniqueColumns = ['userId', 'clientId'];
const newUniqueColumns = ['userId', 'clientId', 'isPublicApi'];
/** The derived name is too long for Postgres when the instance uses a table prefix. */
const uniqueIndexName = (tablePrefix: string) => `IDX_${tablePrefix}oauth_user_consents_grant`;

/**
 * Gives a user two consents for one client: one for the public API, and one for all other
 * resources. Until now one consent covered both, so its scopes were those of the last approval.
 */
export class SplitPublicApiOAuthConsents1798712889856 implements ReversibleMigration {
	async up(ctx: MigrationContext) {
		const { runQuery, escape, queryRunner, tablePrefix, schemaBuilder } = ctx;

		// Raw SQL, so that SQLite rebuilds the table only once, for the constraint below.
		await runQuery(
			`ALTER TABLE ${escape.tableName(table)} ADD COLUMN ${escape.columnName('isPublicApi')} BOOLEAN NOT NULL DEFAULT FALSE`,
		);

		const current = await queryRunner.getTable(`${tablePrefix}${table}`);
		const oldUnique = current?.uniques.find(
			({ columnNames }) =>
				columnNames.length === oldUniqueColumns.length &&
				oldUniqueColumns.every((name) => columnNames.includes(name)),
		);
		if (!current || !oldUnique) {
			throw new Error(`Unique constraint on ${table} (userId, clientId) not found`);
		}
		await queryRunner.dropUniqueConstraint(current, oldUnique);
		await schemaBuilder.createIndex(table, newUniqueColumns, true, uniqueIndexName(tablePrefix));

		await this.splitExistingConsents(ctx);
	}

	async down({
		runQuery,
		escape,
		queryRunner,
		tablePrefix,
		schemaBuilder: { dropIndex },
	}: MigrationContext) {
		const consents = escape.tableName(table);
		const [userId, clientId, isPublicApi] = newUniqueColumns.map((name) => escape.columnName(name));

		// Loses the public API consent of a client that also has the other one: the old table holds
		// one row for each user and client. The tokens stay, so the client keeps its access.
		await runQuery(
			`DELETE FROM ${consents} WHERE ${isPublicApi} = TRUE AND EXISTS (
				SELECT 1 FROM ${consents} other
				WHERE other.${userId} = ${consents}.${userId}
					AND other.${clientId} = ${consents}.${clientId}
					AND other.${isPublicApi} = FALSE
			)`,
		);

		await dropIndex(table, newUniqueColumns, { customIndexName: uniqueIndexName(tablePrefix) });
		// Before the column goes: on SQLite this rebuilds the table from the columns that the query
		// runner knows, and raw SQL does not update them.
		await queryRunner.createUniqueConstraint(
			`${tablePrefix}${table}`,
			new TableUnique({ columnNames: oldUniqueColumns }),
		);
		await runQuery(`ALTER TABLE ${consents} DROP COLUMN ${isPublicApi}`);
	}

	/**
	 * A consent does not say what it was for, but the tokens of its client do. A consent with no
	 * tokens left stays as it is.
	 */
	private async splitExistingConsents({ runQuery, escape }: MigrationContext) {
		const consents = escape.tableName(table);
		const refreshTokens = escape.tableName('oauth_refresh_tokens');
		const accessTokens = escape.tableName('oauth_access_tokens');
		const c = Object.fromEntries(
			[
				'userId',
				'clientId',
				'grantedAt',
				'scope',
				'lastUsedAt',
				'isPublicApi',
				'resource',
				'createdAt',
			].map((name) => [name, escape.columnName(name)]),
		);

		// The resource of the public API is `<instance URL>/<public API path>/v1`.
		const params = { publicApi: `%/${process.env.N8N_PUBLIC_API_ENDPOINT ?? 'api'}/v1` };
		const isPublicApi = `token.${c.resource} LIKE :publicApi`;
		const isOther = `(token.${c.resource} IS NULL OR token.${c.resource} NOT LIKE :publicApi)`;
		const ofConsent = `token.${c.userId} = ${consents}.${c.userId} AND token.${c.clientId} = ${consents}.${c.clientId}`;
		const hasToken = (tokens: string, condition: string) =>
			`EXISTS (SELECT 1 FROM ${tokens} token WHERE ${ofConsent} AND ${condition})`;
		const latestScope = (condition: string) =>
			`COALESCE((SELECT token.${c.scope} FROM ${refreshTokens} token WHERE ${ofConsent} AND ${condition} ORDER BY token.${c.createdAt} DESC LIMIT 1), ${consents}.${c.scope})`;

		// A client that used only the public API.
		await runQuery(
			`UPDATE ${consents} SET ${c.isPublicApi} = TRUE
			WHERE ${hasToken(refreshTokens, isPublicApi)}
				AND NOT ${hasToken(refreshTokens, isOther)}
				AND NOT ${hasToken(accessTokens, isOther)}`,
			params,
		);

		// A client that used the public API and another resource gets a second consent. Each one
		// takes the scopes of its own tokens. `lastUsedAt` never counted public API requests.
		await runQuery(
			`INSERT INTO ${consents} (${c.userId}, ${c.clientId}, ${c.grantedAt}, ${c.scope}, ${c.isPublicApi})
			SELECT ${c.userId}, ${c.clientId}, ${c.grantedAt}, ${latestScope(isPublicApi)}, TRUE
			FROM ${consents}
			WHERE ${c.isPublicApi} = FALSE AND ${hasToken(refreshTokens, isPublicApi)}`,
			params,
		);
		await runQuery(
			`UPDATE ${consents} SET ${c.scope} = ${latestScope(isOther)}
			WHERE ${c.isPublicApi} = FALSE AND ${hasToken(refreshTokens, isPublicApi)}`,
			params,
		);
	}
}
