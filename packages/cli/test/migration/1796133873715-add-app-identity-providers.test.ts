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
import { v7 as uuidv7 } from 'uuid';

const migrationName = 'AddAppIdentityProviders1796133873715';

type Row = Record<string, string | number | null>;

describe('AddAppIdentityProviders migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;
	let projectId: string;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const initial = createTestMigrationContext(dataSource);
		try {
			await initial.queryRunner.clearDatabase();
		} finally {
			await initial.queryRunner.release();
		}
		await initDbUpToMigration(migrationName);
		context = createTestMigrationContext(dataSource);
		projectId = uuidv7();
		await insertRow('project', { id: projectId, name: 'Sales', type: 'team' });
	});

	afterEach(async () => {
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	/** Releases the test connection while the migration runs: SQLite would wait on it. */
	async function migrate() {
		await context.queryRunner.release();
		await runSingleMigration(migrationName);
		context = createTestMigrationContext(dataSource);
	}

	async function revert() {
		await context.queryRunner.release();
		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);
	}

	const column = (name: string) => context.escape.columnName(name);

	async function insertRow(tableName: string, values: Row) {
		const names = Object.keys(values);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(tableName)} (${names.map(column).join(', ')})
			 VALUES (${names.map((name) => `:${name}`).join(', ')})`,
			values,
		);
	}

	async function insertAppWithVersion() {
		const appId = uuidv7();
		const auth = JSON.stringify({ provider: 'oidc', issuer: 'https://idp.example.com' });
		await insertRow('app', { id: appId, name: 'Sales', namespace: 'sales', projectId, auth });
		await insertRow('app_artifact', {
			id: 1,
			appId,
			storedAt: 'db',
			storageKey: 'source',
			sizeBytes: 1,
		});
		const versionId = uuidv7();
		await insertRow('app_version', { id: versionId, appId, sourceArtifactId: 1 });
		return { appId, versionId };
	}

	async function insertProvider() {
		const id = uuidv7();
		await insertRow('app_identity_provider', {
			id,
			name: 'Google',
			type: 'oidc',
			config: JSON.stringify({ issuer: 'https://accounts.google.com', clientId: 'client' }),
		});
		return id;
	}

	async function ids(tableName: string) {
		const rows = await context.runQuery<Array<{ id: string }>>(
			`SELECT ${column('id')} AS id FROM ${context.escape.tableName(tableName)}`,
		);
		return rows.map((row) => row.id);
	}

	async function appColumn() {
		const table = await context.queryRunner.getTable(`${context.tablePrefix}app`);
		return table?.findColumnByName('identityProviderId');
	}

	it('keeps existing apps and leaves them on n8n sign-in', async () => {
		const { appId, versionId } = await insertAppWithVersion();

		await migrate();

		const [app] = await context.runQuery<Row[]>(`SELECT * FROM ${context.escape.tableName('app')}`);
		expect(app.id).toBe(appId);
		expect(app.identityProviderId).toBeNull();
		expect(await ids('app_version')).toEqual([versionId]);
	});

	it('refuses to delete a provider that an app uses', async () => {
		const { appId } = await insertAppWithVersion();
		await migrate();
		const providerId = await insertProvider();
		await context.runQuery(
			`UPDATE ${context.escape.tableName('app')} SET ${column('identityProviderId')} = :providerId WHERE ${column('id')} = :appId`,
			{ providerId, appId },
		);

		await expect(
			context.runQuery(
				`DELETE FROM ${context.escape.tableName('app_identity_provider')} WHERE ${column('id')} = :providerId`,
				{ providerId },
			),
		).rejects.toThrow();
	});

	it('removes the schema on revert, keeps the apps, and adds it again', async () => {
		const { appId, versionId } = await insertAppWithVersion();
		await migrate();
		expect((await appColumn())?.isNullable).toBe(true);

		await revert();

		expect(await appColumn()).toBeUndefined();
		expect(await context.queryRunner.hasTable(`${context.tablePrefix}app_identity_provider`)).toBe(
			false,
		);
		expect(await ids('app')).toEqual([appId]);
		expect(await ids('app_version')).toEqual([versionId]);

		await migrate();
		expect(await appColumn()).toBeDefined();
	});
});
