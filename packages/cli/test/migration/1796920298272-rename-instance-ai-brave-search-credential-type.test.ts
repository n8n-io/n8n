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

const MIGRATION_NAME = 'RenameInstanceAiBraveSearchCredentialType1796920298272';

describe('RenameInstanceAiBraveSearchCredentialType migration', () => {
	let dataSource: DataSource;

	async function withContext<T>(fn: (context: TestMigrationContext) => Promise<T>): Promise<T> {
		const context = createTestMigrationContext(dataSource);
		try {
			return await fn(context);
		} finally {
			await context.queryRunner.release();
		}
	}

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await withContext(async (context) => await context.queryRunner.clearDatabase());
		await initDbUpToMigration(MIGRATION_NAME);
		await seedCredential('instance-brave', 'braveSearchApi', 'instance');
		await seedCredential('project-brave', 'braveSearchApi', 'project');
		await seedCredential('project-searxng', 'searXngApi', 'project');
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	async function seedCredential(id: string, type: string, usageScope: 'project' | 'instance') {
		const now = new Date();
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName('credentials_entity')}
				   (${['id', 'name', 'data', 'type', 'usageScope', 'createdAt', 'updatedAt'].map(escape.columnName).join(', ')})
				 VALUES (:id, :id, 'encrypted', :type, :usageScope, :now, :now)`,
				{ id, type, usageScope, now },
			);
		});
	}

	async function installBraveSearchPackage() {
		await withContext(async ({ escape, runQuery }) => {
			await runQuery(
				`INSERT INTO ${escape.tableName('installed_packages')} (${escape.columnName('packageName')}, ${escape.columnName('installedVersion')})
				 VALUES ('@brave/n8n-nodes-brave-search', '1.1.9')`,
			);
		});
	}

	async function credentialTypes(): Promise<Record<string, string>> {
		return await withContext(async ({ escape, runQuery }) => {
			const rows = await runQuery<Array<{ id: string; type: string }>>(
				`SELECT ${escape.columnName('id')}, ${escape.columnName('type')} FROM ${escape.tableName('credentials_entity')}`,
			);
			return Object.fromEntries(rows.map(({ id, type }) => [id, type]));
		});
	}

	it('renames every Brave Search credential when the Brave Search package is not installed', async () => {
		await runSingleMigration(MIGRATION_NAME);

		expect(await credentialTypes()).toEqual({
			'instance-brave': 'instanceAiBraveSearchApi',
			'project-brave': 'instanceAiBraveSearchApi',
			'project-searxng': 'searXngApi',
		});
	});

	it('renames only instance credentials when the Brave Search package is installed', async () => {
		await installBraveSearchPackage();

		await runSingleMigration(MIGRATION_NAME);

		expect(await credentialTypes()).toEqual({
			'instance-brave': 'instanceAiBraveSearchApi',
			'project-brave': 'braveSearchApi',
			'project-searxng': 'searXngApi',
		});
	});

	it('restores the old type on rollback and renames again on a new run', async () => {
		await runSingleMigration(MIGRATION_NAME);
		await undoLastSingleMigration();

		expect(await credentialTypes()).toEqual({
			'instance-brave': 'braveSearchApi',
			'project-brave': 'braveSearchApi',
			'project-searxng': 'searXngApi',
		});

		await runSingleMigration(MIGRATION_NAME);

		expect(await credentialTypes()).toEqual({
			'instance-brave': 'instanceAiBraveSearchApi',
			'project-brave': 'instanceAiBraveSearchApi',
			'project-searxng': 'searXngApi',
		});
	});
});
