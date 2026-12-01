import type { MigrationContext, ReversibleMigration } from '../migration-types';

const POLICY_TABLE = 'execution_limit_policy';
const ASSIGNMENT_TABLE = 'execution_limit_policy_assignment';
const SCOPE_ASSIGNMENT_TABLE = 'execution_limit_policy_scope_assignment';

/**
 * Execution limit policies. A named policy applies to the projects and the scopes that it is
 * assigned to. A policy with no name holds the own limits of one project.
 */
export class CreateExecutionLimitPolicyTables1796115296126 implements ReversibleMigration {
	async up(context: MigrationContext) {
		await this.createPolicyTable(context);
		await this.createAssignmentTable(context);
		await this.createScopeAssignmentTable(context);
	}

	async down(context: MigrationContext) {
		const { dropTable } = context.schemaBuilder;

		await dropTable(SCOPE_ASSIGNMENT_TABLE);
		await dropTable(ASSIGNMENT_TABLE);
		await dropTable(POLICY_TABLE);
	}

	private async createPolicyTable({
		schemaBuilder: { createTable, column },
		escape,
		tablePrefix,
	}: MigrationContext) {
		const name = escape.columnName('name');
		const projectId = escape.columnName('projectId');

		await createTable(POLICY_TABLE)
			.withColumns(
				column('id').uuid.primary.comment('UUIDv7, made by the application'),
				column('name')
					.varchar(128)
					.comment('NULL for the policy that holds the own limits of one project'),
				column('projectId')
					.varchar(36)
					.comment('The project that owns this policy. NULL for a named policy'),
				column('periodUnit')
					.varchar(16)
					.notNull.withEnumCheck(['day', 'week', 'month'])
					.comment('The period over which the policy counts executions'),
				column('maxExecutions').int.comment(
					'Maximum number of executions for each project of the policy in one period. NULL for no limit',
				),
			)
			.withTimestamps.withIndexOn('name', true)
			.withIndexOn('projectId', true)
			.withForeignKey('projectId', {
				tableName: 'project',
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withCheck(
				`CHK_${tablePrefix}${POLICY_TABLE}_max_executions_positive`,
				`${escape.columnName('maxExecutions')} > 0`,
			)
			.withCheck(
				`CHK_${tablePrefix}${POLICY_TABLE}_name_or_project`,
				`(${name} IS NULL AND ${projectId} IS NOT NULL) OR (${name} IS NOT NULL AND ${projectId} IS NULL)`,
			);
	}

	private async createAssignmentTable({
		schemaBuilder: { createTable, column },
	}: MigrationContext) {
		await createTable(ASSIGNMENT_TABLE)
			.withColumns(column('policyId').uuid.primary, column('projectId').varchar(36).primary)
			.withCreatedAt.withIndexOn('projectId')
			.withForeignKey('policyId', {
				tableName: POLICY_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			})
			.withForeignKey('projectId', {
				tableName: 'project',
				columnName: 'id',
				onDelete: 'CASCADE',
			});
	}

	private async createScopeAssignmentTable({
		schemaBuilder: { createTable, column },
	}: MigrationContext) {
		await createTable(SCOPE_ASSIGNMENT_TABLE)
			.withColumns(
				column('policyId').uuid.primary,
				column('scope')
					.varchar(32)
					.primary.withEnumCheck(['instance', 'newProjects', 'personalProjects'])
					.comment(
						'Where the policy applies. instance counts all executions together. newProjects is each new team project. personalProjects is each personal project',
					),
			)
			.withCreatedAt.withForeignKey('policyId', {
				tableName: POLICY_TABLE,
				columnName: 'id',
				onDelete: 'CASCADE',
			});
	}
}
