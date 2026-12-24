import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * Existing notes get `false`: the old code did not record where a failure came
 * from, so a retry of such a note does not fire the publication lifecycle hooks.
 */
export class AddFromUserRequestToWorkflowPublicationRetryState1797262864209
	implements ReversibleMigration
{
	async up({ schemaBuilder: { addColumns, column } }: MigrationContext) {
		// No other table references this table, so the SQLite rebuild cascades nothing.
		await addColumns(
			'workflow_publication_retry_state',
			[
				column('fromUserRequest')
					.bool.notNull.default(false)
					.comment(
						'True when a user publish or unpublish of targetVersionId failed, so the retry that applies it fires the lifecycle hooks',
					),
			],
			{ recreatesOnSqlite: true },
		);
	}

	async down({ schemaBuilder: { dropColumns } }: MigrationContext) {
		// Loses the origin of open retries; their later success fires no lifecycle hook.
		await dropColumns('workflow_publication_retry_state', ['fromUserRequest'], {
			recreatesOnSqlite: true,
		});
	}
}
