import { UnexpectedError } from '@n8n/errors';

import {
	ExpandExecutionLimitAuditForPolicies1796769373677 as BaseMigration,
	POLICY_ENTITIES,
	PROJECT_ENTITIES,
	auditCheckNames,
	entityFieldCheck,
	fieldCheckBefore,
	projectCheckBefore,
	quoted,
	setOnlyFor,
} from '../common/1796769373677-ExpandExecutionLimitAuditForPolicies';
import type { MigrationContext } from '../migration-types';

const TABLE = 'execution_limit_audit';
const COPY = 'execution_limit_audit_copy';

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

/** SQLite cannot change a check, so each direction rebuilds the table one time. */
export class ExpandExecutionLimitAuditForPolicies1796769373677 extends BaseMigration {
	async up(context: MigrationContext) {
		const field = context.escape.columnName('field');

		await this.rebuild(context, {
			createTable: async () => await this.createTableAfter(context),
			kept: '',
			added: [
				[
					'entity',
					`CASE WHEN ${field} = 'projectMaxExecutions' THEN 'project_execution_limit' ELSE 'settings' END`,
				],
			],
		});
	}

	async down(context: MigrationContext) {
		const entity = context.escape.columnName('entity');

		// The checks before this migration reject the policy rows, so a revert loses them.
		await this.rebuild(context, {
			createTable: async () => await this.createTableBefore(context),
			kept: ` WHERE ${entity} NOT IN (${quoted(POLICY_ENTITIES)})`,
			added: [],
		});
	}

	private async rebuild(
		{ runQuery, escape, schemaBuilder }: MigrationContext,
		{
			createTable,
			kept,
			added,
		}: { createTable: () => Promise<void>; kept: string; added: Array<[string, string]> },
	) {
		const table = escape.tableName(TABLE);
		const copy = escape.tableName(COPY);
		const columns = COLUMNS_BEFORE.map((name) => escape.columnName(name));
		const targetColumns = [...columns, ...added.map(([name]) => escape.columnName(name))];
		const sourceValues = [...columns, ...added.map(([, value]) => value)];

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

	private async createTableAfter(context: MigrationContext) {
		const {
			schemaBuilder: { createTable, column },
			escape,
		} = context;
		const entity = escape.columnName('entity');
		const checks = auditCheckNames(context);

		await createTable(TABLE)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('entity').varchar(64).notNull.default("'settings'"),
				column('projectId').varchar(36),
				column('field').varchar(32).notNull,
				column('oldValue').json,
				column('newValue').json,
				column('updatedBy').uuid,
				column('loginId').varchar(255),
				column('policyId').uuid,
			)
			.withCreatedAt.withCheck(checks.field, entityFieldCheck(entity, escape.columnName('field')))
			.withCheck(
				checks.project,
				setOnlyFor(entity, PROJECT_ENTITIES, escape.columnName('projectId')),
			)
			.withCheck(checks.policy, setOnlyFor(entity, POLICY_ENTITIES, escape.columnName('policyId')))
			.withIndexOn(['policyId', 'createdAt'])
			.withIndexOn(['projectId', 'createdAt']);
	}

	private async createTableBefore(context: MigrationContext) {
		const {
			schemaBuilder: { createTable, column },
			escape,
		} = context;
		const checks = auditCheckNames(context);

		await createTable(TABLE)
			.withColumns(
				column('id').int.primary.autoGenerate2,
				column('projectId').varchar(36),
				column('field').varchar(32).notNull,
				column('oldValue').json,
				column('newValue').json,
				column('updatedBy').uuid,
				column('loginId').varchar(255),
			)
			.withCreatedAt.withCheck(checks.field, fieldCheckBefore(escape.columnName('field')))
			.withCheck(
				checks.project,
				projectCheckBefore(escape.columnName('field'), escape.columnName('projectId')),
			);
	}
}
