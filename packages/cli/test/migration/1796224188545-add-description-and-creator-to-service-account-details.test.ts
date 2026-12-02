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

const MIGRATION_NAME = 'AddDescriptionAndCreatorToServiceAccountDetails1796224188545';

type DetailsRow = Record<string, unknown> & { userId: string };

describe('AddDescriptionAndCreatorToServiceAccountDetails Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const adminId = uuidv7();
	const agentAccountId = uuidv7();
	const sourceId = 'system-source';
	const clientId = 'agent-client';

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);

		context = createTestMigrationContext(dataSource);
		await insertUser(adminId, 'person');
		// An existing service account, as an agent has before the migration, with a client
		// that references its details row.
		await insertUser(agentAccountId, 'service');
		await context.runQuery(
			`INSERT INTO ${table('service_account_details')} (${column('userId')}, name) VALUES (:agentAccountId, 'Agent')`,
			{ agentAccountId },
		);
		await context.runQuery(
			`INSERT INTO ${table('trusted_source')} (id, name, type, issuer, ${column('managedBy')}, status, ${column('configVersion')}, config)
			 VALUES (:sourceId, 'n8n', 'oauth2', 'https://n8n.example.com', 'system', 'healthy', 1, '{}')`,
			{ sourceId },
		);
		await context.runQuery(
			`INSERT INTO ${table('oauth_clients')} (id, name, ${column('redirectUris')}, ${column('grantTypes')}, ${column('serviceAccountId')}, ${column('trustedSourceId')})
			 VALUES (:clientId, 'Agent', '[]', '["client_credentials"]', :agentAccountId, :sourceId)`,
			{ clientId, agentAccountId, sourceId },
		);
	});

	afterEach(async () => {
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const table = (name: string) => context.escape.tableName(name);
	const column = (name: string) => context.escape.columnName(name);

	/** Release the connection: on SQLite the migration waits for its write lock. */
	async function migrate(run: () => Promise<void>) {
		await context.queryRunner.release();
		await run();
		context = createTestMigrationContext(dataSource);
	}

	async function insertUser(id: string, kind: string) {
		await context.runQuery(
			`INSERT INTO ${table('user')} (id, ${column('roleSlug')}, ${column('kind')}) VALUES (:id, :roleSlug, :kind)`,
			{ id, roleSlug: 'global:member', kind },
		);
	}

	async function selectDetails(): Promise<DetailsRow[]> {
		return await context.runQuery<DetailsRow[]>(
			`SELECT * FROM ${table('service_account_details')} ORDER BY ${column('userId')}`,
		);
	}

	type ColumnInfo = { name: string; type: string; nullable: boolean };

	/** Type and nullability of the new columns, in one notation for both engines. */
	async function newColumns(): Promise<ColumnInfo[]> {
		const added = ['createdById', 'description'];
		if (context.isSqlite) {
			const rows = await context.runQuery<Array<{ name: string; type: string; notnull: number }>>(
				`PRAGMA table_info(${table('service_account_details')})`,
			);
			return rows
				.filter((r) => added.includes(r.name))
				.map((r) => ({ name: r.name, type: r.type.toLowerCase(), nullable: r.notnull === 0 }))
				.sort((a, b) => a.name.localeCompare(b.name));
		}
		const rows = await context.runQuery<
			Array<{ column_name: string; data_type: string; is_nullable: string }>
		>(
			'SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = :name',
			{ name: `${context.tablePrefix}service_account_details` },
		);
		return rows
			.filter((r) => added.includes(r.column_name))
			.map((r) => ({ name: r.column_name, type: r.data_type, nullable: r.is_nullable === 'YES' }))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	async function foreignKeys(): Promise<
		Array<{ column: string; table: string; references: string; onDelete: string }>
	> {
		if (context.isSqlite) {
			const rows = await context.runQuery<
				Array<{ from: string; table: string; to: string; on_delete: string }>
			>(`PRAGMA foreign_key_list(${table('service_account_details')})`);
			return rows
				.map((r) => ({ column: r.from, table: r.table, references: r.to, onDelete: r.on_delete }))
				.sort((a, b) => a.column.localeCompare(b.column));
		}
		const rows = await context.runQuery<
			Array<{ column: string; table: string; references: string; on_delete: string }>
		>(
			`SELECT kcu.column_name AS column, ccu.table_name AS table, ccu.column_name AS references, rc.delete_rule AS on_delete
			 FROM information_schema.referential_constraints rc
			 JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = rc.constraint_name
			 JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = rc.constraint_name
			 WHERE kcu.table_name = :name`,
			{ name: `${context.tablePrefix}service_account_details` },
		);
		return rows
			.map((r) => ({
				column: r.column,
				table: r.table,
				references: r.references,
				onDelete: r.on_delete,
			}))
			.sort((a, b) => a.column.localeCompare(b.column));
	}

	describe('up', () => {
		it('adds a nullable description and a nullable creator', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await newColumns()).toEqual([
				{ name: 'createdById', type: context.isSqlite ? 'varchar' : 'uuid', nullable: true },
				{ name: 'description', type: 'text', nullable: true },
			]);
		});

		it('sets the creator to NULL when the creator is deleted', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));
			const prefix = context.tablePrefix;

			expect(await foreignKeys()).toEqual([
				{ column: 'createdById', table: `${prefix}user`, references: 'id', onDelete: 'SET NULL' },
				{ column: 'userId', table: `${prefix}user`, references: 'id', onDelete: 'CASCADE' },
			]);

			await context.runQuery(
				`UPDATE ${table('service_account_details')} SET ${column('createdById')} = :adminId`,
				{ adminId },
			);
			await context.runQuery(`DELETE FROM ${table('user')} WHERE id = :adminId`, { adminId });

			expect(await selectDetails()).toEqual([
				expect.objectContaining({ userId: agentAccountId, createdById: null }),
			]);
		});

		it('leaves existing accounts and their clients unchanged', async () => {
			const before = await selectDetails();

			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await selectDetails()).toEqual([
				{ ...before[0], description: null, createdById: null },
			]);
			const clients = await context.runQuery<Array<{ id: string }>>(
				`SELECT id FROM ${table('oauth_clients')}`,
			);
			expect(clients).toEqual([{ id: clientId }]);
		});
	});

	describe('down', () => {
		it('removes the columns, keeps the accounts and their clients, and can run up again', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));
			await context.runQuery(
				`UPDATE ${table('service_account_details')} SET ${column('description')} = 'Deploys', ${column('createdById')} = :adminId`,
				{ adminId },
			);

			await migrate(async () => await undoLastSingleMigration());

			expect(await newColumns()).toEqual([]);
			expect(await foreignKeys()).toEqual([
				{
					column: 'userId',
					table: `${context.tablePrefix}user`,
					references: 'id',
					onDelete: 'CASCADE',
				},
			]);
			expect((await selectDetails()).map(({ userId }) => userId)).toEqual([agentAccountId]);
			const clients = await context.runQuery<unknown[]>(`SELECT id FROM ${table('oauth_clients')}`);
			expect(clients).toHaveLength(1);

			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect((await newColumns()).map(({ name }) => name)).toEqual(['createdById', 'description']);
		});
	});
});
