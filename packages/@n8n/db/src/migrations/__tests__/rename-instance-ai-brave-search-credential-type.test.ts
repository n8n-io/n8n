import { DataSource } from '@n8n/typeorm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RenameInstanceAiBraveSearchCredentialType1796920298272 } from '../common/1796920298272-RenameInstanceAiBraveSearchCredentialType';
import type { MigrationContext } from '../migration-types';

// The full migration test against SQLite and Postgres is in
// packages/cli/test/migration. This test runs the migration on a minimal schema.
describe('RenameInstanceAiBraveSearchCredentialType1796920298272', () => {
	const migration = new RenameInstanceAiBraveSearchCredentialType1796920298272();
	let tempDir: string;
	let dataSource: DataSource;
	let context: MigrationContext;

	beforeEach(async () => {
		tempDir = mkdtempSync(join(tmpdir(), 'n8n-db-rename-brave-'));
		dataSource = new DataSource({
			type: 'sqlite-pooled',
			poolSize: 1,
			enableWAL: true,
			acquireTimeout: 10_000,
			destroyTimeout: 5_000,
			database: join(tempDir, 'database.sqlite'),
		});
		await dataSource.initialize();
		await dataSource.query(
			'CREATE TABLE "credentials_entity" ("id" varchar PRIMARY KEY, "type" varchar NOT NULL, "usageScope" varchar NOT NULL)',
		);
		await dataSource.query('CREATE TABLE "installed_packages" ("packageName" varchar PRIMARY KEY)');
		for (const [id, type, usageScope] of [
			['instance-brave', 'braveSearchApi', 'instance'],
			['project-brave', 'braveSearchApi', 'project'],
			['project-searxng', 'searXngApi', 'project'],
		]) {
			await dataSource.query(
				'INSERT INTO "credentials_entity" ("id", "type", "usageScope") VALUES (?, ?, ?)',
				[id, type, usageScope],
			);
		}

		context = {
			escape: {
				tableName: (name: string) => `"${name}"`,
				columnName: (name: string) => `"${name}"`,
			},
			runQuery: async (sql: string): Promise<unknown> => await dataSource.query(sql),
		} as unknown as MigrationContext;
	});

	afterEach(async () => {
		await dataSource.destroy();
		rmSync(tempDir, { recursive: true, force: true });
	});

	async function credentialTypes() {
		const rows = await dataSource.query<Array<{ id: string; type: string }>>(
			'SELECT "id", "type" FROM "credentials_entity" ORDER BY "id"',
		);
		return Object.fromEntries(rows.map(({ id, type }) => [id, type]));
	}

	it('renames all Brave Search credentials when the Brave Search package is not installed', async () => {
		await migration.up(context);

		expect(await credentialTypes()).toEqual({
			'instance-brave': 'instanceAiBraveSearchApi',
			'project-brave': 'instanceAiBraveSearchApi',
			'project-searxng': 'searXngApi',
		});
	});

	it('keeps project Brave Search credentials when the Brave Search package is installed', async () => {
		await dataSource.query(
			'INSERT INTO "installed_packages" ("packageName") VALUES (\'@brave/n8n-nodes-brave-search\')',
		);

		await migration.up(context);

		expect(await credentialTypes()).toEqual({
			'instance-brave': 'instanceAiBraveSearchApi',
			'project-brave': 'braveSearchApi',
			'project-searxng': 'searXngApi',
		});
	});

	it('restores the old credential type on down', async () => {
		await migration.up(context);
		await migration.down(context);

		expect(await credentialTypes()).toEqual({
			'instance-brave': 'braveSearchApi',
			'project-brave': 'braveSearchApi',
			'project-searxng': 'searXngApi',
		});
	});
});
