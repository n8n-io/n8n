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

const MIGRATION_NAME = 'CreateOAuthClientCredentialTable1796154630223';

describe('CreateOAuthClientCredentialTable Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const adminId = uuidv7();
	const serviceAccountId = uuidv7();
	const sourceId = 'system-source';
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
			`INSERT INTO ${table('trusted_source')} (id, name, type, issuer, ${column('managedBy')}, status, ${column('configVersion')}, config)
			 VALUES (:sourceId, 'n8n', 'oauth2', 'https://n8n.example.com', 'system', 'healthy', 1, '{}')`,
			{ sourceId },
		);
		await context.runQuery(
			`INSERT INTO ${table('oauth_clients')} (id, name, ${column('redirectUris')}, ${column('grantTypes')}, ${column('serviceAccountId')}, ${column('trustedSourceId')})
			 VALUES (:clientId, 'Deploy bot', '[]', '["client_credentials"]', :serviceAccountId, :sourceId)`,
			{ clientId, serviceAccountId, sourceId },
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
			`INSERT INTO ${table('oauth_client_credential')} (id, ${column('clientId')}, name, type, secret, ${column('expiresAt')}, ${column('createdById')})
			 VALUES (:id, :clientId, :name, 'client_secret', 'encrypted', :expiresAt, :createdById)`,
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

	async function columnNames(): Promise<string[]> {
		if (context.isSqlite) {
			const rows = await context.runQuery<Array<{ name: string }>>(
				`PRAGMA table_info(${table('oauth_client_credential')})`,
			);
			return rows.map((r) => r.name);
		}
		const rows = await context.runQuery<Array<{ column_name: string }>>(
			'SELECT column_name FROM information_schema.columns WHERE table_name = :name',
			{ name: `${context.tablePrefix}oauth_client_credential` },
		);
		return rows.map((r) => r.column_name);
	}

	it('creates the table with every field of a credential', async () => {
		expect((await columnNames()).sort()).toEqual(
			[
				'clientId',
				'createdAt',
				'createdById',
				'expiresAt',
				'id',
				'lastUsedAt',
				'name',
				'secret',
				'type',
				'updatedAt',
			].sort(),
		);
	});

	it('stores several credentials for one client', async () => {
		await insertCredential({ id: uuidv7(), name: 'Old secret', createdById: adminId });
		await insertCredential({ id: uuidv7(), name: 'New secret', createdById: adminId });

		expect((await selectCredentials()).map((c) => c.name)).toEqual(['New secret', 'Old secret']);
	});

	it('refuses a credential for a client that does not exist', async () => {
		await expect(
			context.runQuery(
				`INSERT INTO ${table('oauth_client_credential')} (id, ${column('clientId')}, name, type, secret)
				 VALUES (:id, 'missing-client', 'Secret', 'client_secret', 'encrypted')`,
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

		expect(await columnNames()).toContain('secret');
	});
});
