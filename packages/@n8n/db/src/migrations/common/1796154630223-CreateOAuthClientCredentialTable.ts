import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'oauth_client_credential';

/**
 * The credentials with which a client of the OAuth server proves its
 * identity. A client can have several active credentials, so that a secret
 * can be rotated without downtime.
 *
 * The secret is encrypted, not hashed, because n8n must be able to read it
 * again. `type` has no CHECK constraint on purpose: a new type, for example a
 * key-based one, must fit without a change of the schema. The application
 * validates the value.
 */
export class CreateOAuthClientCredentialTable1796154630223 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column }, tablePrefix }: MigrationContext) {
		await createTable(tableName)
			.withColumns(
				column('id').uuid.primary.comment('UUIDv7 that the application generates'),
				column('clientId').varchar().notNull.comment('ID of the client in oauth_clients'),
				column('name').varchar(128).notNull.comment('Name that an admin gives the credential'),
				column('type')
					.varchar(32)
					.notNull.comment('Type of the credential. Possible values: client_secret'),
				column('secret').text.notNull.comment(
					'Secret of the credential, encrypted with the instance cipher',
				),
				column('expiresAt')
					.timestampTimezone()
					.comment('Time after which the credential is not valid. NULL means it does not expire'),
				column('createdById').uuid.comment(
					'ID of the user who created the credential. NULL when n8n created it, or when the user was deleted',
				),
				column('lastUsedAt')
					.timestampTimezone()
					.comment('Time of the last successful login with the credential. NULL if never used'),
			)
			.withIndexOn('clientId')
			.withIndexOn('createdById')
			.withForeignKey('clientId', {
				tableName: 'oauth_clients',
				columnName: 'id',
				onDelete: 'CASCADE',
				name: `FK_${tablePrefix}oauth_client_credential_clientId`,
			})
			.withForeignKey('createdById', {
				tableName: 'user',
				columnName: 'id',
				onDelete: 'SET NULL',
				name: `FK_${tablePrefix}oauth_client_credential_createdById`,
			}).withTimestamps;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Loses every credential. The clients stay, without credentials.
		await dropTable(tableName);
	}
}
