import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'workflow_published_version';
const COLUMN = 'publishedProjectId';

export class AddPublishedProjectIdToWorkflowPublishedVersion1797932540133
	implements ReversibleMigration
{
	/** A raw ADD COLUMN, because a SQLite table rebuild makes the stale CASCADE foreign keys win over the RESTRICT ones. */
	async up(context: MigrationContext) {
		const { escape, runQuery, isPostgres } = context;
		const table = escape.tableName(TABLE);
		const column = escape.columnName(COLUMN);
		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${column} VARCHAR(36)`);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${table}.${column} IS 'The project in which the leader applied the workflow. It can be behind the owner in shared_workflow: the difference is the signal to apply the workflow again as the owner. No foreign key, so a project delete keeps the value.'`,
			);
		}
		await this.backfillFromOwner(context);
	}

	/** A workflow with no owner row keeps an empty value; with two, the lowest project id wins. */
	private async backfillFromOwner({ escape, runQuery }: MigrationContext) {
		const table = escape.tableName(TABLE);
		const workflowId = escape.columnName('workflowId');
		await runQuery(
			`UPDATE ${table} SET ${escape.columnName(COLUMN)} = (
				SELECT MIN(sw.${escape.columnName('projectId')}) FROM ${escape.tableName('shared_workflow')} sw
				WHERE sw.${workflowId} = ${table}.${workflowId}
				  AND sw.${escape.columnName('role')} = 'workflow:owner'
			)`,
		);
	}

	async down({ escape, runQuery }: MigrationContext) {
		// Drops the applied project of each mapping row. A new up backfills it from the owner.
		await runQuery(
			`ALTER TABLE ${escape.tableName(TABLE)} DROP COLUMN ${escape.columnName(COLUMN)}`,
		);
	}
}
