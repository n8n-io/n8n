import type { MigrationContext, ReversibleMigration } from '../migration-types';

const tableName = 'service_account_client_credential';

/**
 * The client credentials that n8n itself presents as a service account when it
 * logs in at a trusted source, for example for an agent. A service account has
 * at most one entry at each trusted source: the pair is the primary key.
 *
 * This is the client side. The clients that the OAuth server of n8n verifies
 * are in `oauth_clients`, with the hashes of their credentials in
 * `oauth_client_credential`.
 *
 * The secret is encrypted, not hashed, because n8n must present it. `type` has
 * no CHECK constraint on purpose: a new type, for example a key-based one,
 * must fit without a change of the schema. The application validates it.
 */
export class CreateServiceAccountClientCredentialTable1796301656056 implements ReversibleMigration {
	async up({ schemaBuilder: { createTable, column }, tablePrefix }: MigrationContext) {
		await createTable(tableName)
			.withColumns(
				column('serviceAccountId').uuid.primary.comment(
					'ID of the service account in service_account_details',
				),
				column('trustedSourceId')
					.varchar(36)
					.primary.comment('ID of the trusted source at which n8n logs in as the account'),
				column('clientId')
					.varchar()
					.notNull.comment('Client ID that n8n presents at the trusted source'),
				column('type')
					.varchar(32)
					.notNull.comment('Type of the credential. Possible values: client_secret'),
				column('secret').text.notNull.comment(
					'Secret that n8n presents, encrypted with the instance cipher',
				),
			)
			.withForeignKey('serviceAccountId', {
				tableName: 'service_account_details',
				columnName: 'userId',
				onDelete: 'CASCADE',
				name: `FK_${tablePrefix}service_account_client_credential_serviceAccountId`,
			})
			.withForeignKey('trustedSourceId', {
				tableName: 'trusted_source',
				columnName: 'id',
				onDelete: 'CASCADE',
				name: `FK_${tablePrefix}service_account_client_credential_trustedSourceId`,
			}).withTimestamps;
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Loses the credentials that n8n presents as service accounts.
		await dropTable(tableName);
	}
}
