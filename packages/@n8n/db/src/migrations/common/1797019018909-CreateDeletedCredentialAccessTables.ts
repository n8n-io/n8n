import type { MigrationContext, ReversibleMigration } from '../migration-types';

const DELETED_CREDENTIAL_TABLE = 'deleted_credential';
const DELETED_CREDENTIAL_SHARING_TABLE = 'deleted_credential_sharing';
const PROJECT_TABLE = 'project';

/**
 * Who could use a credential when it was deleted: a copy of its `shared_credentials`
 * rows and its `isGlobal` flag. Execution redaction reads it to give the users who
 * could see an execution before the deletion the same access after it.
 */
export class CreateDeletedCredentialAccessTables1797019018909 implements ReversibleMigration {
	async up(context: MigrationContext) {
		await this.createDeletedCredentialTable(context);
		await this.createDeletedCredentialSharingTable(context);
	}

	async down({ schemaBuilder: { dropTable } }: MigrationContext) {
		// Drops the access records. Executions that used a credential deleted before the
		// revert fall back to the rule for credentials deleted without a record.
		await dropTable(DELETED_CREDENTIAL_SHARING_TABLE);
		await dropTable(DELETED_CREDENTIAL_TABLE);
	}

	private async createDeletedCredentialTable({
		schemaBuilder: { createTable, column },
	}: MigrationContext) {
		await createTable(DELETED_CREDENTIAL_TABLE).withColumns(
			column('credentialId')
				.varchar(36)
				.primary.comment(
					'The id of the deleted credential. No foreign key: the credential row no longer exists',
				),
			column('isGlobal').bool.notNull.default(false).comment('The credential was global'),
			column('deletedAt').timestampTimezone().notNull,
		);
	}

	private async createDeletedCredentialSharingTable({
		schemaBuilder: { createTable, column },
	}: MigrationContext) {
		await createTable(DELETED_CREDENTIAL_SHARING_TABLE)
			.withColumns(
				column('credentialId').varchar(36).primary,
				column('projectId').varchar(36).primary,
				column('role')
					.varchar(128)
					.notNull.comment(
						'The credential sharing role, copied from shared_credentials.role: credential:owner or credential:user. No check constraint: like the source column, so a new role cannot block a deletion',
					),
			)
			.withIndexOn('projectId')
			.withForeignKey('credentialId', {
				tableName: DELETED_CREDENTIAL_TABLE,
				columnName: 'credentialId',
				onDelete: 'CASCADE',
			})
			.withForeignKey('projectId', {
				tableName: PROJECT_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			});
	}
}
