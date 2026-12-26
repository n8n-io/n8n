import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'execution_limit_audit';

/**
 * Replaces the audit table: one row for each action on a policy, no longer one row for each
 * changed field. The old rows are deleted and not converted. The execution limits module is off
 * by default and its routes are Preview, so no customer data is lost.
 */
export class ReplaceExecutionLimitAuditTable1796836889832 implements ReversibleMigration {
	async up({ schemaBuilder: { dropTable, createTable, column } }: MigrationContext) {
		await dropTable(TABLE);

		await createTable(TABLE)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				// No CHECK, like `assistant_usage_event.type`: on SQLite, each new action would
				// recreate the table. The one writer is typed, so the compiler rejects other values.
				column('action')
					.varchar(16)
					.notNull.comment(
						'What happened: created, updated, deleted, assigned or unassigned. See ExecutionLimitAuditAction',
					),
				column('policyId').uuid.notNull.comment(
					'Policy that the row is about. No foreign key, so the row stays when the policy is deleted',
				),
				column('projectId')
					.varchar(36)
					.comment(
						'Project of an assignment row, or project that owns the policy. NULL for a shared policy and for a scope. ' +
							'No foreign key, so the row stays when the project is deleted',
					),
				column('scope')
					.varchar(32)
					.comment(
						'Scope of an assignment row: newProjects, personalProjects or instance. NULL for a project and for a shared policy',
					),
				column('before').json.comment(
					'Name, periodUnit and maxExecutions of the policy before the write. NULL for created and assigned',
				),
				column('after').json.comment(
					'Name, periodUnit and maxExecutions of the policy after the write. NULL for deleted and unassigned',
				),
				column('updatedBy').uuid.comment(
					'User who made the change. NULL for a change that n8n made. ' +
						'No foreign key, so the row stays when the user is deleted',
				),
				column('loginId')
					.varchar(255)
					.comment(
						'Login that a service account used to make the change. NULL for a person and ' +
							'for a change that n8n made. No foreign key, so the row stays when the login is deleted',
					),
			)
			.withCreatedAt.withIndexOn(['policyId', 'createdAt'])
			.withIndexOn(['projectId', 'createdAt']);
	}

	async down(context: MigrationContext) {
		await context.schemaBuilder.dropTable(TABLE);
		await this.createPreviousTable(context);
	}

	// Copy of the table of CreateExecutionLimitAuditTable1795182805973. The new rows are lost.
	private async createPreviousTable({
		schemaBuilder: { createTable, column },
		escape,
		tablePrefix,
	}: MigrationContext) {
		const projectId = escape.columnName('projectId');
		const field = escape.columnName('field');

		await createTable(TABLE)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('projectId')
					.varchar(36)
					.comment(
						'Project whose execution limit changed. NULL for a change to the instance settings. ' +
							'No foreign key, so the row stays when the project is deleted',
					),
				column('field')
					.varchar(32)
					.notNull.withEnumCheck([
						'periodUnit',
						'instanceMaxExecutions',
						'defaultProjectMaxExecutions',
						'projectMaxExecutions',
					])
					.comment(
						'What changed. periodUnit, instanceMaxExecutions and defaultProjectMaxExecutions are ' +
							'the instance settings in features.executionLimits. projectMaxExecutions is the ' +
							'limit of the project in projectId',
					),
				column('oldValue').json.comment(
					'Value before the change: a period unit or a maximum number of executions. NULL for no limit',
				),
				column('newValue').json.comment(
					'Value after the change: a period unit or a maximum number of executions. NULL for no limit',
				),
				column('updatedBy').uuid.comment(
					'User who made the change. NULL for a change that n8n made. ' +
						'No foreign key, so the row stays when the user is deleted',
				),
				column('loginId')
					.varchar(255)
					.comment(
						'Login that a service account used to make the change. NULL for a person and ' +
							'for a change that n8n made. No foreign key, so the row stays when the login is deleted',
					),
			)
			.withCreatedAt.withCheck(
				`CHK_${tablePrefix}${TABLE}_project_field`,
				`(${field} = 'projectMaxExecutions' AND ${projectId} IS NOT NULL) OR (${field} <> 'projectMaxExecutions' AND ${projectId} IS NULL)`,
			);
	}
}
