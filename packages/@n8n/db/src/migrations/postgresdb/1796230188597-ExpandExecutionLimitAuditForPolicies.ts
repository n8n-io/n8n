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
const PROJECT_ENTITIES = ['project_execution_limit', 'execution_limit_policy_assignment'];
const POLICY_ENTITIES = [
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
	field:
		'The column of the table in entity that changed. projectMaxExecutions is the limit of ' +
		'the project in projectId, from before policies',
	oldValue: 'Value of the column before the change. NULL for no value',
	newValue: 'Value of the column after the change. NULL for no value',
	projectId:
		'Project of the row in project_execution_limit or execution_limit_policy_assignment. ' +
		'NULL for the other tables. No foreign key, so the row stays when the project is deleted',
};

const quoted = (values: string[]) => values.map((value) => `'${value}'`).join(', ');

/**
 * Lets the audit table record a change to one column of an execution limit policy or of
 * its assignments. SQLite has its own file.
 */
export class ExpandExecutionLimitAuditForPolicies1796230188597 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const { runQuery, escape, schemaBuilder } = context;
		const table = escape.tableName(TABLE);
		const entity = escape.columnName('entity');
		const field = escape.columnName('field');
		const policyId = escape.columnName('policyId');
		const projectId = escape.columnName('projectId');

		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${entity} varchar(64)`);
		await runQuery(
			`UPDATE ${table} SET ${entity} = CASE WHEN ${field} = 'projectMaxExecutions' THEN 'project_execution_limit' ELSE 'settings' END`,
		);
		await runQuery(`ALTER TABLE ${table} ALTER COLUMN ${entity} SET NOT NULL`);
		await runQuery(
			`COMMENT ON COLUMN ${table}.${entity} IS 'Table that the row is about. settings is features.executionLimits'`,
		);
		await runQuery(`ALTER TABLE ${table} ADD COLUMN ${policyId} uuid`);
		await runQuery(
			`COMMENT ON COLUMN ${table}.${policyId} IS 'Policy that the row is about. NULL for settings and project_execution_limit. No foreign key, so the row stays when the policy is deleted'`,
		);

		const { fieldCheck, projectCheck, policyCheck } = this.checkNames(context);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${fieldCheck}`);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${projectCheck}`);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${fieldCheck} CHECK (${entityFieldCheck(entity, field)})`,
		);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${projectCheck} CHECK (${setWhenIn(entity, PROJECT_ENTITIES, projectId)})`,
		);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${policyCheck} CHECK (${setWhenIn(entity, POLICY_ENTITIES, policyId)})`,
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

		// The old checks reject these rows, so the policy history is lost.
		await runQuery(`DELETE FROM ${table} WHERE ${entity} IN (${quoted(POLICY_ENTITIES)})`);
		await schemaBuilder.dropIndex(TABLE, ['policyId', 'createdAt']);
		await schemaBuilder.dropIndex(TABLE, ['projectId', 'createdAt']);

		const { fieldCheck, projectCheck, policyCheck } = this.checkNames(context);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${policyCheck}`);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${fieldCheck}`);
		await runQuery(`ALTER TABLE ${table} DROP CONSTRAINT ${projectCheck}`);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${fieldCheck} CHECK (${field} IN (${quoted(FIELDS_BEFORE)}))`,
		);
		await runQuery(
			`ALTER TABLE ${table} ADD CONSTRAINT ${projectCheck} CHECK ((${field} = 'projectMaxExecutions' AND ${projectId} IS NOT NULL) OR (${field} <> 'projectMaxExecutions' AND ${projectId} IS NULL))`,
		);

		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${escape.columnName('policyId')}`);
		await runQuery(`ALTER TABLE ${table} DROP COLUMN ${entity}`);
		await this.comment(context, COMMENTS_BEFORE);
	}

	private checkNames({ escape, tablePrefix }: MigrationContext) {
		return {
			fieldCheck: escape.columnName(`CHK_${tablePrefix}${TABLE}_field`),
			projectCheck: escape.columnName(`CHK_${tablePrefix}${TABLE}_project_field`),
			policyCheck: escape.columnName(`CHK_${tablePrefix}${TABLE}_policy_field`),
		};
	}

	private async comment({ runQuery, escape }: MigrationContext, comments: typeof COMMENTS_AFTER) {
		const table = escape.tableName(TABLE);
		for (const [column, comment] of Object.entries(comments)) {
			await runQuery(`COMMENT ON COLUMN ${table}.${escape.columnName(column)} IS '${comment}'`);
		}
	}
}

/** Accepts a field only on the table that has it. */
function entityFieldCheck(entity: string, field: string): string {
	return Object.entries(ENTITY_FIELDS)
		.map(([name, fields]) => `(${entity} = '${name}' AND ${field} IN (${quoted(fields)}))`)
		.join(' OR ');
}

/** `column` is set when, and only when, the entity is one of `entities`. */
function setWhenIn(entity: string, entities: string[], column: string): string {
	const inEntities = `${entity} IN (${quoted(entities)})`;
	return `(${inEntities} AND ${column} IS NOT NULL) OR (NOT ${inEntities} AND ${column} IS NULL)`;
}
