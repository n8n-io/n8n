import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	type TestMigrationContext,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

const MIGRATION_NAME = 'CreateCustomFieldTables1797604361135';
const TABLES = [
	'custom_field_definition',
	'custom_field_option',
	'workflow_custom_field_value',
	'agent_custom_field_value',
];

type ValueTable = 'workflow_custom_field_value' | 'agent_custom_field_value';

type Value = {
	optionId?: string | null;
	userId?: string | null;
	singleValueKey?: string | null;
};

describe('CreateCustomFieldTables migration', () => {
	let dataSource: DataSource;

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);
		await runSingleMigration(MIGRATION_NAME);
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function withContext(fn: (context: TestMigrationContext) => Promise<void>) {
		const context = createTestMigrationContext(dataSource);
		try {
			await fn(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	const newId = () => randomUUID().slice(0, 16);

	async function insertWorkflow(context: TestMigrationContext) {
		const id = newId();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('workflow_entity')} ("id", "name", "active", "nodes", "connections", "versionId", "triggerCount") VALUES (:id, 'wf', false, '[]', '{}', :versionId, 0)`,
			{ id, versionId: randomUUID() },
		);
		return id;
	}

	async function insertAgent(context: TestMigrationContext) {
		const projectId = newId();
		const identityId = randomUUID();
		const id = newId();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('project')} ("id", "name", "type") VALUES (:id, 'p', 'team')`,
			{ id: projectId },
		);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('user')} ("id", "kind", "roleSlug") VALUES (:id, 'service', :roleSlug)`,
			{ id: identityId, roleSlug: 'global:agent' },
		);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('agents')} ("id", "name", "projectId", "identityId", "integrations", "tools", "skills") VALUES (:id, 'a', :projectId, :identityId, '[]', '{}', '{}')`,
			{ id, projectId, identityId },
		);
		return id;
	}

	async function insertResource(context: TestMigrationContext, table: ValueTable) {
		return table === 'workflow_custom_field_value'
			? await insertWorkflow(context)
			: await insertAgent(context);
	}

	async function insertUser(context: TestMigrationContext) {
		const id = randomUUID();
		const now = new Date();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('user')} ("id", "email", "firstName", "lastName", "password", "createdAt", "updatedAt") VALUES (:id, :email, 'A', 'B', 'x', :now, :now)`,
			{ id, email: `${id}@example.com`, now },
		);
		return id;
	}

	async function insertDefinition(
		context: TestMigrationContext,
		{ key = `key_${newId()}`, type = 'single-select' }: { key?: string; type?: string } = {},
	) {
		const id = newId();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('custom_field_definition')} ("id", "key", "label", "type", "appliesTo") VALUES (:id, :key, 'Label', :type, '["workflow","agent"]')`,
			{ id, key, type },
		);
		return id;
	}

	async function insertOption(context: TestMigrationContext, definitionId: string, label: string) {
		const id = newId();
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName('custom_field_option')} ("id", "definitionId", "label", "labelKey", "position") VALUES (:id, :definitionId, :label, :labelKey, 0)`,
			{ id, definitionId, label, labelKey: label.toLowerCase() },
		);
		return id;
	}

	async function insertValue(
		context: TestMigrationContext,
		table: ValueTable,
		resourceId: string,
		definitionId: string,
		{ optionId = null, userId = null, singleValueKey = null }: Value,
	) {
		const resourceColumn = table === 'workflow_custom_field_value' ? 'workflowId' : 'agentId';
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(table)} ("id", "definitionId", "${resourceColumn}", "optionId", "userId", "singleValueKey") VALUES (:id, :definitionId, :resourceId, :optionId, :userId, :singleValueKey)`,
			{ id: newId(), definitionId, resourceId, optionId, userId, singleValueKey },
		);
	}

	async function countRows(context: TestMigrationContext, table: string) {
		const [{ count }] = await context.runQuery<Array<{ count: number | string }>>(
			`SELECT COUNT(*) AS "count" FROM ${context.escape.tableName(table)}`,
		);
		return Number(count);
	}

	it.each([
		{
			table: 'workflow_custom_field_value',
			resourceColumn: 'workflowId',
			resourceTable: 'workflow_entity',
		},
		{ table: 'agent_custom_field_value', resourceColumn: 'agentId', resourceTable: 'agents' },
	])(
		'$table: has nullable value columns and cascading foreign keys',
		async ({ table, resourceColumn, resourceTable }) => {
			await withContext(async (context) => {
				const schema = await context.queryRunner.getTable(`${context.tablePrefix}${table}`);
				const nullable = Object.fromEntries(
					schema!.columns.map((column) => [column.name, column.isNullable]),
				);
				expect(nullable).toEqual({
					id: false,
					definitionId: false,
					[resourceColumn]: false,
					optionId: true,
					userId: true,
					singleValueKey: true,
				});

				const foreignKeys = schema!.foreignKeys.map((foreignKey) => ({
					column: foreignKey.columnNames[0],
					referencedTable: foreignKey.referencedTableName,
					onDelete: foreignKey.onDelete,
				}));
				expect(foreignKeys).toEqual(
					expect.arrayContaining(
						[
							['definitionId', 'custom_field_definition'],
							[resourceColumn, resourceTable],
							['optionId', 'custom_field_option'],
							['userId', 'user'],
						].map(([column, referencedTable]) => ({
							column,
							referencedTable: `${context.tablePrefix}${referencedTable}`,
							onDelete: 'CASCADE',
						})),
					),
				);
				expect(foreignKeys).toHaveLength(4);
			});
		},
	);

	it('rejects an uppercase key, a duplicate key and an unknown type', async () => {
		await withContext(async (context) => {
			await insertDefinition(context, { key: 'team' });

			await expect(insertDefinition(context, { key: 'team' })).rejects.toThrow();
			await expect(insertDefinition(context, { key: 'Team2' })).rejects.toThrow();
			await expect(insertDefinition(context, { type: 'text' })).rejects.toThrow();
		});
	});

	it('rejects a duplicate option label key in one definition', async () => {
		await withContext(async (context) => {
			const definitionId = await insertDefinition(context);
			await insertOption(context, definitionId, 'Finance');

			await expect(insertOption(context, definitionId, 'FINANCE')).rejects.toThrow();
			await insertOption(context, await insertDefinition(context), 'Finance');
		});
	});

	it.each<ValueTable>(['workflow_custom_field_value', 'agent_custom_field_value'])(
		'%s: holds exactly one of option and user',
		async (table) => {
			await withContext(async (context) => {
				const resourceId = await insertResource(context, table);
				const definitionId = await insertDefinition(context);
				const optionId = await insertOption(context, definitionId, 'One');
				const userDefinitionId = await insertDefinition(context, { type: 'user' });
				const userId = await insertUser(context);

				await expect(insertValue(context, table, resourceId, definitionId, {})).rejects.toThrow();
				await expect(
					insertValue(context, table, resourceId, definitionId, { optionId, userId }),
				).rejects.toThrow();

				await insertValue(context, table, resourceId, definitionId, { optionId });
				await insertValue(context, table, resourceId, userDefinitionId, {
					userId,
					singleValueKey: userDefinitionId,
				});
				expect(await countRows(context, table)).toBe(2);
			});
		},
	);

	it.each<ValueTable>(['workflow_custom_field_value', 'agent_custom_field_value'])(
		'%s: permits one value for each single-value definition and resource, and many with a NULL singleValueKey',
		async (table) => {
			await withContext(async (context) => {
				const resourceId = await insertResource(context, table);
				const otherResourceId = await insertResource(context, table);
				const single = await insertDefinition(context);
				const first = await insertOption(context, single, 'First');
				const second = await insertOption(context, single, 'Second');
				const multi = await insertDefinition(context, { type: 'multi-select' });
				const a = await insertOption(context, multi, 'A');
				const b = await insertOption(context, multi, 'B');

				await insertValue(context, table, resourceId, single, {
					optionId: first,
					singleValueKey: single,
				});
				await expect(
					insertValue(context, table, resourceId, single, {
						optionId: second,
						singleValueKey: single,
					}),
				).rejects.toThrow();
				await insertValue(context, table, otherResourceId, single, {
					optionId: second,
					singleValueKey: single,
				});

				await insertValue(context, table, resourceId, multi, { optionId: a });
				await insertValue(context, table, resourceId, multi, { optionId: b });
				await expect(
					insertValue(context, table, resourceId, multi, { optionId: a }),
				).rejects.toThrow();
				expect(await countRows(context, table)).toBe(4);
			});
		},
	);

	it.each<ValueTable>(['workflow_custom_field_value', 'agent_custom_field_value'])(
		'%s: rejects a singleValueKey of another definition and a user value without one',
		async (table) => {
			await withContext(async (context) => {
				const resourceId = await insertResource(context, table);
				const single = await insertDefinition(context);
				const optionId = await insertOption(context, single, 'One');
				const userDefinitionId = await insertDefinition(context, { type: 'user' });
				const userId = await insertUser(context);

				await expect(
					insertValue(context, table, resourceId, single, {
						optionId,
						singleValueKey: userDefinitionId,
					}),
				).rejects.toThrow();
				await expect(
					insertValue(context, table, resourceId, userDefinitionId, { userId }),
				).rejects.toThrow();
				expect(await countRows(context, table)).toBe(0);
			});
		},
	);

	it('deletes values with their option, definition, user and resource', async () => {
		await withContext(async (context) => {
			const workflowId = await insertWorkflow(context);
			const agentId = await insertAgent(context);
			const definitionId = await insertDefinition(context, { type: 'multi-select' });
			const kept = await insertOption(context, definitionId, 'Kept');
			const removed = await insertOption(context, definitionId, 'Removed');
			const userDefinitionId = await insertDefinition(context, { type: 'user' });
			const userId = await insertUser(context);

			await insertValue(context, 'workflow_custom_field_value', workflowId, definitionId, {
				optionId: kept,
			});
			await insertValue(context, 'workflow_custom_field_value', workflowId, definitionId, {
				optionId: removed,
			});
			await insertValue(context, 'agent_custom_field_value', agentId, definitionId, {
				optionId: kept,
			});
			await insertValue(context, 'agent_custom_field_value', agentId, userDefinitionId, {
				userId,
				singleValueKey: userDefinitionId,
			});

			await context.runQuery(
				`DELETE FROM ${context.escape.tableName('custom_field_option')} WHERE "id" = :id`,
				{ id: removed },
			);
			expect(await countRows(context, 'workflow_custom_field_value')).toBe(1);

			await context.runQuery(`DELETE FROM ${context.escape.tableName('user')} WHERE "id" = :id`, {
				id: userId,
			});
			expect(await countRows(context, 'agent_custom_field_value')).toBe(1);

			await context.runQuery(
				`DELETE FROM ${context.escape.tableName('workflow_entity')} WHERE "id" = :id`,
				{ id: workflowId },
			);
			expect(await countRows(context, 'workflow_custom_field_value')).toBe(0);

			await context.runQuery(
				`DELETE FROM ${context.escape.tableName('custom_field_definition')} WHERE "id" = :id`,
				{ id: definitionId },
			);
			expect(await countRows(context, 'custom_field_option')).toBe(0);
			expect(await countRows(context, 'agent_custom_field_value')).toBe(0);
		});
	});

	it('drops the tables on rollback and creates them again', async () => {
		await undoLastSingleMigration();
		await withContext(async (context) => {
			for (const table of TABLES) {
				expect(await context.queryRunner.hasTable(`${context.tablePrefix}${table}`)).toBe(false);
			}
		});

		await runSingleMigration(MIGRATION_NAME);
		await withContext(async (context) => {
			for (const table of TABLES) {
				expect(await context.queryRunner.hasTable(`${context.tablePrefix}${table}`)).toBe(true);
			}
		});
	});
});
