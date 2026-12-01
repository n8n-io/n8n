import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Adds the identity providers that admins set up once and that apps reuse for sign-in.
 * The apps feature is unreleased, so the per-app OIDC settings in `app.auth` are not copied:
 * the apps that had them sign in with n8n again.
 */
export class AddAppIdentityProviders1796133873715 implements ReversibleMigration {
	async up({
		schemaBuilder: { createTable, column, createIndex },
		escape,
		runQuery,
		isPostgres,
	}: MigrationContext) {
		await createTable('app_identity_provider')
			.withColumns(
				column('id').uuid.primary,
				column('name').varchar(64).notNull,
				column('type')
					.varchar(32)
					.notNull.withEnumCheck(['oidc'])
					.comment('Protocol of the provider: oidc'),
				column('config').json.notNull.comment(
					'Connection settings: issuer, clientId, and an encrypted clientSecret',
				),
			)
			.withTimestamps.withIndexOn('name', true);

		// Raw `ADD COLUMN` for a nullable column, so SQLite does not rebuild `app`,
		// which other tables reference.
		const app = escape.tableName('app');
		const providerId = escape.columnName('identityProviderId');
		await runQuery(
			`ALTER TABLE ${app} ADD COLUMN ${providerId} ${isPostgres ? 'uuid' : 'varchar'} REFERENCES ${escape.tableName('app_identity_provider')}(${escape.columnName('id')}) ON DELETE RESTRICT`,
		);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${app}.${providerId} IS 'Identity provider that visitors sign in with; NULL for n8n'`,
			);
			await runQuery(
				`COMMENT ON COLUMN ${app}.${escape.columnName('auth')} IS 'Access policy of an app with an identity provider: allowed email domains and preview sign-in'`,
			);
		}
		await createIndex('app', ['identityProviderId']);
	}

	async down({
		schemaBuilder: { dropColumns, dropIndex, dropTable },
		escape,
		runQuery,
		isPostgres,
	}: MigrationContext) {
		const app = escape.tableName('app');
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${app}.${escape.columnName('auth')} IS 'Sign-in provider of the app: NULL for n8n, or an OIDC config with an encrypted client secret'`,
			);
		}
		await dropIndex('app', ['identityProviderId']);
		// Apps that use a provider sign in with n8n again.
		await dropColumns('app', ['identityProviderId'], { recreatesOnSqlite: true });
		await dropTable('app_identity_provider');
	}
}
