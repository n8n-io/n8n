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

const MIGRATION_NAME = 'CreateServiceAccountClientCredentialTable1796301656056';

describe('CreateServiceAccountClientCredentialTable Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const serviceAccountId = uuidv7();
	const otherServiceAccountId = uuidv7();
	const systemSourceId = 'system-source';
	const externalSourceId = 'external-source';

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
		for (const id of [serviceAccountId, otherServiceAccountId]) {
			await context.runQuery(
				`INSERT INTO ${table('user')} (id, ${column('roleSlug')}, ${column('kind')}) VALUES (:id, :roleSlug, 'service')`,
				{ id, roleSlug: 'global:member' },
			);
			await context.runQuery(
				`INSERT INTO ${table('service_account_details')} (${column('userId')}, name) VALUES (:id, 'Agent')`,
				{ id },
			);
		}
		for (const id of [systemSourceId, externalSourceId]) {
			await context.runQuery(
				`INSERT INTO ${table('trusted_source')} (id, name, type, issuer, ${column('managedBy')}, status, ${column('configVersion')}, config)
				 VALUES (:id, :id, 'oauth2', :issuer, 'system', 'healthy', 1, '{}')`,
				{ id, issuer: `https://${id}.example.com` },
			);
		}
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);
	});

	afterEach(async () => {
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const table = (name: string) => context.escape.tableName(name);
	const column = (name: string) => context.escape.columnName(name);

	async function insertEntry(accountId: string, sourceId: string) {
		await context.runQuery(
			`INSERT INTO ${table('service_account_client_credential')} (${column('serviceAccountId')}, ${column('trustedSourceId')}, ${column('clientId')}, type, secret)
			 VALUES (:accountId, :sourceId, :clientId, 'client_secret', 'encrypted')`,
			{ accountId, sourceId, clientId: `client-${sourceId}` },
		);
	}

	async function selectEntries() {
		return await context.runQuery<Array<{ serviceAccountId: string; trustedSourceId: string }>>(
			`SELECT ${column('serviceAccountId')}, ${column('trustedSourceId')} FROM ${table('service_account_client_credential')} ORDER BY ${column('serviceAccountId')}, ${column('trustedSourceId')}`,
		);
	}

	type ColumnInfo = { name: string; type: string; nullable: boolean };

	/** Type and nullability of each column, in one notation for both engines. */
	async function columns(): Promise<ColumnInfo[]> {
		if (context.isSqlite) {
			const rows = await context.runQuery<Array<{ name: string; type: string; notnull: number }>>(
				`PRAGMA table_info(${table('service_account_client_credential')})`,
			);
			return rows
				.map((r) => ({ name: r.name, type: r.type.toLowerCase(), nullable: r.notnull === 0 }))
				.sort((a, b) => a.name.localeCompare(b.name));
		}
		const rows = await context.runQuery<
			Array<{
				column_name: string;
				data_type: string;
				character_maximum_length: number | null;
				datetime_precision: number | null;
				is_nullable: string;
			}>
		>(
			`SELECT column_name, data_type, character_maximum_length, datetime_precision, is_nullable
			 FROM information_schema.columns WHERE table_name = :name`,
			{ name: `${context.tablePrefix}service_account_client_credential` },
		);
		const typeOf = (r: (typeof rows)[number]) => {
			if (r.data_type === 'character varying') {
				return r.character_maximum_length ? `varchar(${r.character_maximum_length})` : 'varchar';
			}
			if (r.data_type === 'timestamp with time zone') return `timestamptz(${r.datetime_precision})`;
			return r.data_type;
		};
		return rows
			.map((r) => ({ name: r.column_name, type: typeOf(r), nullable: r.is_nullable === 'YES' }))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	async function foreignKeys() {
		if (context.isSqlite) {
			const rows = await context.runQuery<
				Array<{ from: string; table: string; to: string; on_delete: string }>
			>(`PRAGMA foreign_key_list(${table('service_account_client_credential')})`);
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
			{ name: `${context.tablePrefix}service_account_client_credential` },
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

	it('creates the table with every field of an entry', async () => {
		const timestamp = context.isSqlite ? 'datetime(3)' : 'timestamptz(3)';

		expect(await columns()).toEqual([
			{ name: 'clientId', type: 'varchar', nullable: false },
			{ name: 'createdAt', type: timestamp, nullable: false },
			{ name: 'secret', type: 'text', nullable: false },
			{ name: 'serviceAccountId', type: context.isSqlite ? 'varchar' : 'uuid', nullable: false },
			{ name: 'trustedSourceId', type: 'varchar(36)', nullable: false },
			{ name: 'type', type: 'varchar(32)', nullable: false },
			{ name: 'updatedAt', type: timestamp, nullable: false },
		]);
	});

	it('declares exactly the foreign keys to the account and to the trusted source', async () => {
		const prefix = context.tablePrefix;

		expect(await foreignKeys()).toEqual([
			{
				column: 'serviceAccountId',
				table: `${prefix}service_account_details`,
				references: 'userId',
				onDelete: 'CASCADE',
			},
			{
				column: 'trustedSourceId',
				table: `${prefix}trusted_source`,
				references: 'id',
				onDelete: 'CASCADE',
			},
		]);
	});

	it('stores one entry for each service account and trusted source', async () => {
		await insertEntry(serviceAccountId, systemSourceId);
		await insertEntry(serviceAccountId, externalSourceId);
		await insertEntry(otherServiceAccountId, systemSourceId);

		await expect(insertEntry(serviceAccountId, systemSourceId)).rejects.toThrow();
		expect(await selectEntries()).toHaveLength(3);
	});

	it('leaves no entry when the service account is deleted', async () => {
		await insertEntry(serviceAccountId, systemSourceId);
		await insertEntry(otherServiceAccountId, systemSourceId);

		await context.runQuery(`DELETE FROM ${table('user')} WHERE id = :serviceAccountId`, {
			serviceAccountId,
		});

		expect(await selectEntries()).toEqual([
			{ serviceAccountId: otherServiceAccountId, trustedSourceId: systemSourceId },
		]);
	});

	it('leaves no entry when the trusted source is deleted', async () => {
		await insertEntry(serviceAccountId, systemSourceId);
		await insertEntry(serviceAccountId, externalSourceId);

		await context.runQuery(`DELETE FROM ${table('trusted_source')} WHERE id = :externalSourceId`, {
			externalSourceId,
		});

		expect(await selectEntries()).toEqual([{ serviceAccountId, trustedSourceId: systemSourceId }]);
	});

	it('drops the table on down, keeps the accounts, and can run up again', async () => {
		await insertEntry(serviceAccountId, systemSourceId);
		await context.queryRunner.release();

		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);

		expect(
			await context.queryRunner.hasTable(`${context.tablePrefix}service_account_client_credential`),
		).toBe(false);
		const accounts = await context.runQuery<unknown[]>(
			`SELECT ${column('userId')} FROM ${table('service_account_details')}`,
		);
		expect(accounts).toHaveLength(2);
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);

		expect((await columns()).map((c) => c.name)).toContain('secret');
	});
});
