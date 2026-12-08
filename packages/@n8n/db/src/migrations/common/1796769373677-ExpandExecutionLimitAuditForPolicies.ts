import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'execution_limit_audit';

// The fields of each audited table. `settings` and `project_execution_limit` are from before policies.
const ENTITY_FIELDS: Record<string, string[]> = {
	settings: ['periodUnit', 'instanceMaxExecutions', 'defaultProjectMaxExecutions'],
	project_execution_limit: ['projectMaxExecutions'],
	execution_limit_policy: ['name', 'periodUnit', 'maxExecutions'],
	execution_limit_policy_assignment: ['policyId'],
	execution_limit_policy_scope_assignment: ['scope'],
};
export const PROJECT_ENTITIES = ['project_execution_limit', 'execution_limit_policy_assignment'];
export const POLICY_ENTITIES = [
	'execution_limit_policy',
	'execution_limit_policy_assignment',
	'execution_limit_policy_scope_assignment',
];

const FIELDS_BEFORE = [
	'periodUnit',
	'instanceMaxExecutions',
	'defaultProjectMaxExecutions',
	'projectMaxExecutions',
];

const COMMENTS_BEFORE = {
	field:
		'What changed. periodUnit, instanceMaxExecutions and defaultProjectMaxExecutions are ' +
		'the instance settings in features.executionLimits. projectMaxExecutions is the ' +
		'limit of the project in projectId',
	oldValue:
		'Value before the change: a period unit or a maximum number of executions. NULL for no limit',
	newValue:
		'Value after the change: a period unit or a maximum number of executions. NULL for no limit',
	projectId:
		'Project whose execution limit changed. NULL for a change to the instance settings. ' +
		'No foreign key, so the row stays when the project is deleted',
};
const COMMENTS_AFTER = {
	entity:
		'Table that the row is about. settings is features.executionLimits. ' +
		'Defaults to settings until the instance limit is a policy',
	policyId:
		'Policy that the row is about. NULL for settings and project_execution_limit. ' +
		'No foreign key, so the row stays when the policy is deleted',
	field:
		'The column of the table in entity that changed. projectMaxExecutions is the limit of ' +
		'the project in projectId, from before policies',
	oldValue: 'Value of the column before the change. NULL for no value',
	newValue: 'Value of the column after the change. NULL for no value',
	projectId:
		'Project of the row in project_execution_limit or execution_limit_policy_assignment. ' +
		'NULL for the other tables. No foreign key, so the row stays when the project is deleted',
};

export const quoted = (values: string[]) => values.map((value) => `'${value}'`).join(', ');

/** Accepts a field only on the table that has it. */
export function entityFieldCheck(entity: string, field: string): string {
	return Object.entries(ENTITY_FIELDS)
		.map(([name, fields]) => `(${entity} = '${name}' AND ${field} IN (${quoted(fields)}))`)
		.join(' OR ');
}

/** `column` is set when, and only when, the entity is one of `entities`. */
export function setOnlyFor(entity: string, entities: string[], column: string): string {
	const inEntities = `${entity} IN (${quoted(entities)})`;
	return `(${inEntities} AND ${column} IS NOT NULL) OR (NOT ${inEntities} AND ${column} IS NULL)`;
}

/** The field check before this migration. */
export function fieldCheckBefore(field: string): string {
	return `${field} IN (${quoted(FIELDS_BEFORE)})`;
}

/** The project check before this migration. */
export function projectCheckBefore(field: string, projectId: string): string {
	return `(${field} = 'projectMaxExecutions' AND ${projectId} IS NOT NULL) OR (${field} <> 'projectMaxExecutions' AND ${projectId} IS NULL)`;
}

export function auditCheckNames({ tablePrefix }: MigrationContext) {
	return {
		field: `CHK_${tablePrefix}${TABLE}_field`,
		project: `CHK_${tablePrefix}${TABLE}_project_field`,
		policy: `CHK_${tablePrefix}${TABLE}_policy_field`,
	};
}

/**
 * Lets the audit table record a change to one column of an execution limit policy or of
 * its assignments. SQLite cannot change a check, so its file rebuilds the table one time.
 */
export class ExpandExecutionLimitAuditForPolicies1796769373677 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const { runQuery, escape, schemaBuilder } = context;
		const table = escape.tableName(TABLE);
		const entity = escape.columnName('entity');
		const field = escape.columnName('field');
		const policyId = escape.columnName('policyId');
		const projectId = escape.columnName('projectId');

		// The default keeps the previous release working during a rolling upgrade:
		// it inserts instance rows with no entity.
		await runQuery(
			`ALTER TABLE ${table} ADD COLUMN ${entity} varchar(64) NOT NULL DEFAULT 'settings'`,
		);
		await runQuery(
			`UPDATE ${table} SET ${entity} = 'project_execution_limit' WHERE ${field} = 'projectMaxExecutions'`,
		);
		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${policyId} uuid`);

		const checks = this.escapedCheckNames(context);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${checks.field}`);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${checks.project}`);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${checks.field} CHECK (${entityFieldCheck(entity, field)})`,
		);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${checks.project} CHECK (${setOnlyFor(entity, PROJECT_ENTITIES, projectId)})`,
		);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${checks.policy} CHECK (${setOnlyFor(entity, POLICY_ENTITIES, policyId)})`,
		);

		await schemaBuilder.createIndex(TABLE, ['policyId', 'createdAt']);
		await schemaBuilder.createIndex(TABLE, ['projectId', 'createdAt']);
		await this.comment(context, COMMENTS_AFTER);
	}

	async down(context: MigrationContext) {
		const { runQuery, escape, schemaBuilder } = context;
		const table = escape.tableName(TABLE);
		const entity = escape.columnName('entity');
		const field = escape.columnName('field');
		const projectId = escape.columnName('projectId');

		// The checks before this migration reject these rows, so a revert loses the policy history.
		await runQuery(`DELETE FROM ${table} WHERE ${entity} IN (${quoted(POLICY_ENTITIES)})`);
		await schemaBuilder.dropIndex(TABLE, ['policyId', 'createdAt']);
		await schemaBuilder.dropIndex(TABLE, ['projectId', 'createdAt']);

		const checks = this.escapedCheckNames(context);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${checks.policy}`);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${checks.field}`);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${checks.project}`);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${checks.field} CHECK (${fieldCheckBefore(field)})`,
		);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${checks.project} CHECK (${projectCheckBefore(field, projectId)})`,
		);

		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${escape.columnName('policyId')}`);
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${entity}`);
		await this.comment(context, COMMENTS_BEFORE);
	}

	private escapedCheckNames(context: MigrationContext) {
		const { field, project, policy } = auditCheckNames(context);
		return {
			field: context.escape.columnName(field),
			project: context.escape.columnName(project),
			policy: context.escape.columnName(policy),
		};
	}

	private async comment({ runQuery, escape }: MigrationContext, comments: Record<string, string>) {
		const table = escape.tableName(TABLE);
		for (const [column, comment] of Object.entries(comments)) {
			await runQuery(`COMMENT ON COLUMN ${table}.${escape.columnName(column)} IS '${comment}'`);
		}
	}
}
