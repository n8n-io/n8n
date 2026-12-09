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

const MIGRATION_NAME = 'CreateOAuthClientCredentialTable1796301656006';

describe('CreateOAuthClientCredentialTable Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const adminId = uuidv7();
	const serviceAccountId = uuidv7();
	const clientId = 'service-account-client';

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
		await insertUser(serviceAccountId, 'service');
		await context.runQuery(
			`INSERT INTO ${table('service_account_details')} (${column('userId')}, name) VALUES (:serviceAccountId, 'Deploy bot')`,
			{ serviceAccountId },
		);
		await context.runQuery(
			`INSERT INTO ${table('oauth_clients')} (id, name, ${column('redirectUris')}, ${column('grantTypes')}, ${column('serviceAccountId')})
			 VALUES (:clientId, 'Deploy bot', '[]', '["client_credentials"]', :serviceAccountId)`,
			{ clientId, serviceAccountId },
		);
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

	async function insertUser(id: string, kind: string) {
		await context.runQuery(
			`INSERT INTO ${table('user')} (id, ${column('roleSlug')}, ${column('kind')}) VALUES (:id, :roleSlug, :kind)`,
			{ id, roleSlug: 'global:member', kind },
		);
	}

	async function insertCredential(values: { id: string; name: string; createdById?: string }) {
		await context.runQuery(
			`INSERT INTO ${table('oauth_client_credential')} (id, ${column('clientId')}, name, type, verifier, ${column('expiresAt')}, ${column('createdById')})
			 VALUES (:id, :clientId, :name, 'client_secret', 'hash', :expiresAt, :createdById)`,
			{
				clientId,
				expiresAt: new Date('2027-01-01T00:00:00.000Z'),
				createdById: values.createdById ?? null,
				...values,
			},
		);
	}

	async function selectCredentials() {
		return await context.runQuery<Array<{ id: string; name: string; createdById: string | null }>>(
			`SELECT id, name, ${column('createdById')} FROM ${table('oauth_client_credential')} ORDER BY name`,
		);
	}

	type ColumnInfo = { name: string; type: string; nullable: boolean };

	/** Type and nullability of each column, in one notation for both engines. */
	async function columns(): Promise<ColumnInfo[]> {
		if (context.isSqlite) {
			const rows = await context.runQuery<Array<{ name: string; type: string; notnull: number }>>(
				`PRAGMA table_info(${table('oauth_client_credential')})`,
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
			{ name: `${context.tablePrefix}oauth_client_credential` },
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

	type ForeignKeyInfo = { column: string; table: string; references: string; onDelete: string };

	async function foreignKeys(): Promise<ForeignKeyInfo[]> {
		if (context.isSqlite) {
			const rows = await context.runQuery<
				Array<{ from: string; table: string; to: string; on_delete: string }>
			>(`PRAGMA foreign_key_list(${table('oauth_client_credential')})`);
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
			{ name: `${context.tablePrefix}oauth_client_credential` },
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

	it('creates the table with every field of a credential', async () => {
		const uuid = context.isSqlite ? 'varchar' : 'uuid';
		const timestamp = context.isSqlite ? 'datetime(3)' : 'timestamptz(3)';

		expect(await columns()).toEqual([
			{ name: 'clientId', type: 'varchar', nullable: false },
			{ name: 'createdAt', type: timestamp, nullable: false },
			{ name: 'createdById', type: uuid, nullable: true },
			{ name: 'expiresAt', type: timestamp, nullable: true },
			{ name: 'id', type: uuid, nullable: false },
			{ name: 'lastUsedAt', type: timestamp, nullable: true },
			{ name: 'name', type: 'varchar(128)', nullable: false },
			{ name: 'revokedAt', type: timestamp, nullable: true },
			{ name: 'revokedById', type: uuid, nullable: true },
			{ name: 'type', type: 'varchar(32)', nullable: false },
			{ name: 'updatedAt', type: timestamp, nullable: false },
			{ name: 'verifier', type: 'text', nullable: false },
		]);
	});

	it('declares exactly the foreign keys to the client, the creator and the revoker', async () => {
		const prefix = context.tablePrefix;

		expect(await foreignKeys()).toEqual([
			{
				column: 'clientId',
				table: `${prefix}oauth_clients`,
				references: 'id',
				onDelete: 'CASCADE',
			},
			{ column: 'createdById', table: `${prefix}user`, references: 'id', onDelete: 'SET NULL' },
			{ column: 'revokedById', table: `${prefix}user`, references: 'id', onDelete: 'SET NULL' },
		]);
	});

	it('stores several credentials for one client', async () => {
		await insertCredential({ id: uuidv7(), name: 'Old secret', createdById: adminId });
		await insertCredential({ id: uuidv7(), name: 'New secret', createdById: adminId });

		expect((await selectCredentials()).map((c) => c.name)).toEqual(['New secret', 'Old secret']);
	});

	it('refuses a credential for a client that does not exist', async () => {
		await expect(
			context.runQuery(
				`INSERT INTO ${table('oauth_client_credential')} (id, ${column('clientId')}, name, type, verifier)
				 VALUES (:id, 'missing-client', 'Secret', 'client_secret', 'hash')`,
				{ id: uuidv7() },
			),
		).rejects.toThrow();
	});

	it('keeps the credential without a creator when the creator is deleted', async () => {
		const id = uuidv7();
		await insertCredential({ id, name: 'Secret', createdById: adminId });

		await context.runQuery(`DELETE FROM ${table('user')} WHERE id = :adminId`, { adminId });

		expect(await selectCredentials()).toEqual([{ id, name: 'Secret', createdById: null }]);
	});

	it('keeps a revoked credential, and keeps its revocation when the revoker is deleted', async () => {
		const id = uuidv7();
		const revokedAt = new Date('2026-12-03T10:00:00.000Z');
		await insertCredential({ id, name: 'Secret', createdById: adminId });
		await context.runQuery(
			`UPDATE ${table('oauth_client_credential')} SET ${column('revokedAt')} = :revokedAt, ${column('revokedById')} = :adminId WHERE id = :id`,
			{ revokedAt, adminId, id },
		);

		await context.runQuery(`DELETE FROM ${table('user')} WHERE id = :adminId`, { adminId });

		const [row] = await context.runQuery<Array<{ revokedAt: unknown; revokedById: unknown }>>(
			`SELECT ${column('revokedAt')}, ${column('revokedById')} FROM ${table('oauth_client_credential')} WHERE id = :id`,
			{ id },
		);
		expect(row.revokedAt).not.toBeNull();
		expect(row.revokedById).toBeNull();
	});

	it('refuses a revoker without a time of revocation', async () => {
		const id = uuidv7();
		await insertCredential({ id, name: 'Secret' });

		await expect(
			context.runQuery(
				`UPDATE ${table('oauth_client_credential')} SET ${column('revokedById')} = :adminId WHERE id = :id`,
				{ adminId, id },
			),
		).rejects.toThrow();
	});

	it('leaves no client and no credential when the service account is deleted', async () => {
		await insertCredential({ id: uuidv7(), name: 'Secret', createdById: adminId });

		await context.runQuery(`DELETE FROM ${table('user')} WHERE id = :serviceAccountId`, {
			serviceAccountId,
		});

		expect(await selectCredentials()).toEqual([]);
		const clients = await context.runQuery<unknown[]>(`SELECT id FROM ${table('oauth_clients')}`);
		expect(clients).toEqual([]);
	});

	it('drops the table on down, keeps the client, and can run up again', async () => {
		await insertCredential({ id: uuidv7(), name: 'Secret' });
		await context.queryRunner.release();

		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);

		expect(
			await context.queryRunner.hasTable(`${context.tablePrefix}oauth_client_credential`),
		).toBe(false);
		const clients = await context.runQuery<Array<{ id: string }>>(
			`SELECT id FROM ${table('oauth_clients')}`,
		);
		expect(clients).toEqual([{ id: clientId }]);
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
		context = createTestMigrationContext(dataSource);

		expect((await columns()).map((c) => c.name)).toContain('verifier');
	});
});
