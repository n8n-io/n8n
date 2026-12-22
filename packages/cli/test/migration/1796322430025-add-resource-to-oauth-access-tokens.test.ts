import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
	type TestMigrationContext,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

const migrationName = 'AddResourceToOAuthAccessTokens1796322430025';
const TABLE = 'oauth_access_tokens';

describe('AddResourceToOAuthAccessTokens migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;
	let userId: string;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();
		await initDbUpToMigration(migrationName);

		context = createTestMigrationContext(dataSource);
		userId = uuidv7();
		await context.runQuery(
			`INSERT INTO ${table('user')} (id, ${column('roleSlug')}, ${column('kind')}) VALUES (:id, :roleSlug, :kind)`,
			{ id: userId, roleSlug: 'global:member', kind: 'person' },
		);
		await context.runQuery(
			`INSERT INTO ${table('oauth_clients')} (id, name, ${column('redirectUris')}, ${column('grantTypes')}) VALUES ('client-1', 'Claude Code', '[]', '["authorization_code"]')`,
		);
		await context.runQuery(
			`INSERT INTO ${table(TABLE)} (token, ${column('clientId')}, ${column('userId')}) VALUES ('existing-token', 'client-1', :userId)`,
			{ userId },
		);
	});

	afterEach(async () => {
		if (!context.queryRunner.isReleased) await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const table = (name: string) => context.escape.tableName(name);
	const column = (name: string) => context.escape.columnName(name);

	async function migrate(run: () => Promise<void>) {
		await context.queryRunner.release();
		await run();
		context = createTestMigrationContext(dataSource);
	}

	it('adds a nullable resource column and partial index while preserving existing rows', async () => {
		await migrate(async () => await runSingleMigration(migrationName));

		const tableInfo = await context.queryRunner.getTable(`${context.tablePrefix}${TABLE}`);
		if (!tableInfo) throw new Error(`Table ${TABLE} not found`);

		const resourceColumn = tableInfo.findColumnByName('resource');
		expect(resourceColumn).toMatchObject({
			name: 'resource',
			type: context.isSqlite ? 'varchar' : 'character varying',
			isNullable: true,
		});

		const resourceIndex = tableInfo.indices.find(
			(index) => index.name === `IDX_${context.tablePrefix}${TABLE}_resource`,
		);
		expect(resourceIndex).toBeDefined();
		expect(resourceIndex?.columnNames).toEqual(['resource']);
		expect(resourceIndex?.isUnique).toBe(false);

		const existing = await context.runQuery<Array<{ token: string; resource: string | null }>>(
			`SELECT token, ${column('resource')} FROM ${table(TABLE)}`,
		);
		expect(existing).toEqual([{ token: 'existing-token', resource: null }]);

		await context.runQuery(
			`INSERT INTO ${table(TABLE)} (token, ${column('clientId')}, ${column('userId')}, ${column('resource')}) VALUES ('new-token', 'client-1', :userId, :resource)`,
			{ userId, resource: 'https://n8n.example.com/mcp-servers/sales' },
		);
		const rows = await context.runQuery<Array<{ token: string; resource: string | null }>>(
			`SELECT token, ${column('resource')} FROM ${table(TABLE)} WHERE ${column('resource')} = :resource`,
			{ resource: 'https://n8n.example.com/mcp-servers/sales' },
		);
		expect(rows).toEqual([
			{ token: 'new-token', resource: 'https://n8n.example.com/mcp-servers/sales' },
		]);
	});

	it('reverts cleanly without dropping existing tokens and can run again', async () => {
		await migrate(async () => await runSingleMigration(migrationName));
		await context.runQuery(
			`INSERT INTO ${table(TABLE)} (token, ${column('clientId')}, ${column('userId')}, ${column('resource')}) VALUES ('new-token', 'client-1', :userId, :resource)`,
			{ userId, resource: 'https://n8n.example.com/mcp-servers/sales' },
		);

		await migrate(async () => await undoLastSingleMigration());
		const afterUndo = await context.queryRunner.getTable(`${context.tablePrefix}${TABLE}`);
		expect(afterUndo?.findColumnByName('resource')).toBeUndefined();
		expect(
			afterUndo?.indices.find((i) => i.name === `IDX_${context.tablePrefix}${TABLE}_resource`),
		).toBeUndefined();

		const survivingTokens = await context.runQuery<Array<{ token: string }>>(
			`SELECT token FROM ${table(TABLE)} ORDER BY token`,
		);
		expect(survivingTokens.map((row) => row.token)).toEqual(['existing-token', 'new-token']);

		await migrate(async () => await runSingleMigration(migrationName));
		const afterRedo = await context.queryRunner.getTable(`${context.tablePrefix}${TABLE}`);
		expect(afterRedo?.findColumnByName('resource')).toBeDefined();
		expect(
			afterRedo?.indices.find((i) => i.name === `IDX_${context.tablePrefix}${TABLE}_resource`),
		).toBeDefined();
	});
});
