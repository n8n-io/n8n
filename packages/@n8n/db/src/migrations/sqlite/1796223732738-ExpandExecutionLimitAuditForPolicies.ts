import { UnexpectedError } from '@n8n/errors';

import type { MigrationContext, ReversibleMigration } from '../migration-types';

const TABLE = 'execution_limit_audit';
const COPY = 'execution_limit_audit_copy';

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
const COLUMNS_BEFORE = [
	'id',
	'projectId',
	'field',
	'oldValue',
	'newValue',
	'updatedBy',
	'loginId',
	'createdAt',
];

const quoted = (values: string[]) => values.map((value) => `'${value}'`).join(', ');

/**
 * Lets the audit table record a change to one column of an execution limit policy or of
 * its assignments. SQLite cannot change a check, so this rebuilds the table one time.
 * Postgres has its own file.
 */
export class ExpandExecutionLimitAuditForPolicies1796223732738 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const field = context.escape.columnName('field');
		const entity = `CASE WHEN ${field} = 'projectMaxExecutions' THEN 'project_execution_limit' ELSE 'settings' END`;

		await this.rebuild(context, {
			kept: '',
			createTable: async () => await this.createTableAfter(context),
			extraColumns: [['entity', entity]],
		});
	}

	async down(context: MigrationContext) {
		const entity = context.escape.columnName('entity');

		// The table before this migration rejects the policy rows, so they are lost.
		await this.rebuild(context, {
			kept: ` WHERE ${entity} NOT IN (${quoted(POLICY_ENTITIES)})`,
			createTable: async () => await this.createTableBefore(context),
			extraColumns: [],
		});
	}

	private async rebuild(
		context: MigrationContext,
		{
			kept,
			createTable,
			extraColumns,
		}: {
			kept: string;
			createTable: () => Promise<void>;
			extraColumns: Array<[string, string]>;
		},
	) {
		const { runQuery, escape, schemaBuilder } = context;
		const table = escape.tableName(TABLE);
		const copy = escape.tableName(COPY);
		const columns = COLUMNS_BEFORE.map((name) => escape.columnName(name));
		const targetColumns = [...columns, ...extraColumns.map(([name]) => escape.columnName(name))];
		const sourceValues = [...columns, ...extraColumns.map(([, value]) => value)];

		await runQuery(`CREATE TABLE ${copy} AS SELECT * FROM ${table}${kept}`);
		await schemaBuilder.dropTable(TABLE);
		await createTable();
		await runQuery(
			`INSERT INTO ${table} (${targetColumns.join(', ')}) SELECT ${sourceValues.join(', ')} FROM ${copy}`,
		);

		const countRows = async (name: string) => {
			const [{ count }] = await runQuery<Array<{ count: number }>>(
				`SELECT COUNT(*) AS count FROM ${name}`,
			);
			return Number(count);
		};
		if ((await countRows(table)) !== (await countRows(copy))) {
			throw new UnexpectedError(`The rebuild of "${TABLE}" lost rows`);
		}
		await runQuery(`DROP TABLE ${copy}`);
	}

	private async createTableAfter({
		schemaBuilder: { createTable, column },
		escape,
		tablePrefix,
	}: MigrationContext) {
		const entity = escape.columnName('entity');

		await createTable(TABLE)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('entity').varchar(64).notNull,
				column('projectId').varchar(36),
				column('field').varchar(32).notNull,
				column('oldValue').json,
				column('newValue').json,
				column('updatedBy').uuid,
				column('loginId').varchar(255),
				column('policyId').uuid,
			)
			.withCreatedAt.withCheck(
				`CHK_${tablePrefix}${TABLE}_field`,
				entityFieldCheck(entity, escape.columnName('field')),
			)
			.withCheck(
				`CHK_${tablePrefix}${TABLE}_project_field`,
				setWhenIn(entity, PROJECT_ENTITIES, escape.columnName('projectId')),
			)
			.withCheck(
				`CHK_${tablePrefix}${TABLE}_policy_field`,
				setWhenIn(entity, POLICY_ENTITIES, escape.columnName('policyId')),
			)
			.withIndexOn(['policyId', 'createdAt'])
			.withIndexOn(['projectId', 'createdAt']);
	}

	private async createTableBefore({
		schemaBuilder: { createTable, column },
		escape,
		tablePrefix,
	}: MigrationContext) {
		const field = escape.columnName('field');
		const projectId = escape.columnName('projectId');

		await createTable(TABLE)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('projectId').varchar(36),
				column('field').varchar(32).notNull.withEnumCheck(FIELDS_BEFORE),
				column('oldValue').json,
				column('newValue').json,
				column('updatedBy').uuid,
				column('loginId').varchar(255),
			)
			.withCreatedAt.withCheck(
				`CHK_${tablePrefix}${TABLE}_project_field`,
				`(${field} = 'projectMaxExecutions' AND ${projectId} IS NOT NULL) OR (${field} <> 'projectMaxExecutions' AND ${projectId} IS NULL)`,
			);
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
