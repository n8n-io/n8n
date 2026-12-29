import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'oauth_client_credential';

/**
 * The credentials with which a client proves its identity to the OAuth server
 * of n8n. A client can have several active credentials, so that a secret can
 * be rotated without downtime.
 *
 * The server only verifies a credential, so it stores a verifier, not the
 * secret: for a client secret, its SHA-256 hash. A key-based type would store
 * its public key. `type` has no CHECK constraint on purpose: a new type must
 * fit without a change of the schema. The application validates the value.
 *
 * An admin revokes a credential without deleting it, so that audit can still
 * name it. Revocation is final: a revoked or expired credential cannot log in.
 * The rows go only with their client, for example when its service account
 * is deleted.
 *
 * The secrets that n8n itself presents as a service account are in
 * `service_account_client_credential`.
 */
export class CreateOAuthClientCredentialTable1796301656006 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column }, tablePrefix }: MigrationContext) {
		await createTable(tableName)
			.withColumns(
				column('id').uuid.primary.comment('UUIDv7 that the application generates'),
				column('clientId').varchar().notNull.comment('ID of the client in oauth_clients'),
				column('name').varchar(128).notNull.comment('Name that an admin gives the credential'),
				column('type')
					.varchar(32)
					.notNull.comment('Type of the credential. Possible values: client_secret'),
				column('verifier').text.notNull.comment(
					'What the server checks a presented credential against. For client_secret, the hex SHA-256 hash of the secret',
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
				column('revokedAt')
					.timestampTimezone()
					.comment('Time when the credential was revoked. NULL means it is not revoked'),
				column('revokedById').uuid.comment(
					'ID of the user who revoked the credential. NULL when it is not revoked, when n8n revoked it, or when the user was deleted',
				),
			)
			.withIndexOn('clientId')
			.withIndexOn('createdById')
			.withIndexOn('revokedById')
			// A revoker without a time of revocation is not a valid state.
			.withCheck(
				`CHK_${tablePrefix}oauth_client_credential_revoked`,
				'"revokedById" IS NULL OR "revokedAt" IS NOT NULL',
			)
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
			})
			.withForeignKey('revokedById', {
				tableName: 'user',
				columnName: 'id',
				onDelete: 'SET NULL',
				name: `FK_${tablePrefix}oauth_client_credential_revokedById`,
			}).withTimestamps;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Loses every credential. The clients stay, without credentials.
		await dropTable(tableName);
	}
}
