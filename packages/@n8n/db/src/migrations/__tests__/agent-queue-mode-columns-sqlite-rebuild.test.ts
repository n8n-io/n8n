import { DataSource } from '@n8n/typeorm';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { IrreversibleMigration, Migration, MigrationContext } from '../migration-types';

/**
 * On SQLite the agent queue-mode migrations add their columns with a raw
 * `ALTER TABLE ... ADD COLUMN`, so the tables with incoming foreign keys are
 * not rebuilt. TypeORM does not see that statement. If its cached table stays
 * stale, a later migration in the same run that rebuilds the table from the
 * cache drops the new columns. A fresh install runs every migration in one run.
 */
describe('Agent queue-mode columns on SQLite', () => {
	let tempDir: string;
	let previousUserFolder: string | undefined;
	let previousDbType: string | undefined;
	let dataSource: DataSource | undefined;
	let migrations: Migration[];

	beforeAll(async () => {
		tempDir = mkdtempSync(join(tmpdir(), 'n8n-db-agent-queue-mode-'));
		previousUserFolder = process.env.N8N_USER_FOLDER;
		previousDbType = process.env.DB_TYPE;
		process.env.N8N_USER_FOLDER = tempDir;
		process.env.DB_TYPE = 'sqlite';

		// Load the helpers after env isolation, because they read GlobalConfig at import time.
		const { wrapMigration } = await import('../migration-helpers.js');
		const { AddAgentExecutionOwnerAndStopRequest1797952620000 } = await import(
			'../common/1797952620000-AddAgentExecutionOwnerAndStopRequest.js'
		);
		const { AddRuntimeRevisionToAgents1797952621000 } = await import(
			'../common/1797952621000-AddRuntimeRevisionToAgents.js'
		);

		/** Earlier migrations leave both tables in TypeORM's table cache. */
		class LoadAgentTables1797952619999 implements IrreversibleMigration {
			async up({ queryRunner, tablePrefix }: MigrationContext) {
				await queryRunner.getTables([`${tablePrefix}agents`, `${tablePrefix}agent_execution`]);
			}
		}

		/** A later migration that rebuilds both tables from the cache. */
		class RebuildAgentTables1797952629999 implements IrreversibleMigration {
			async up({ schemaBuilder: { addColumns, column } }: MigrationContext) {
				await addColumns('agents', [column('later').varchar(16)], { recreatesOnSqlite: true });
				await addColumns('agent_execution', [column('later').varchar(16)], {
					recreatesOnSqlite: true,
				});
			}
		}

		migrations = [
			LoadAgentTables1797952619999,
			AddAgentExecutionOwnerAndStopRequest1797952620000,
			AddRuntimeRevisionToAgents1797952621000,
			RebuildAgentTables1797952629999,
		];
		for (const migration of migrations) wrapMigration(migration);
		// The dynamic imports load the migration helpers and their config. Under a
		// full parallel test run that can take longer than the default 10 s.
	}, 60_000);

	afterEach(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
		dataSource = undefined;
	});

	afterAll(() => {
		if (previousUserFolder === undefined) delete process.env.N8N_USER_FOLDER;
		else process.env.N8N_USER_FOLDER = previousUserFolder;
		if (previousDbType === undefined) delete process.env.DB_TYPE;
		else process.env.DB_TYPE = previousDbType;
		rmSync(tempDir, { recursive: true, force: true });
	});

	async function columnsOf(ds: DataSource, table: string): Promise<string[]> {
		const rows = await ds.query<Array<{ name: string }>>(`PRAGMA table_info("${table}")`);
		return rows.map(({ name }) => name);
	}

	it('keeps ownerKey, stopRequest and runtimeRevision when a later migration rebuilds the tables', async () => {
		dataSource = new DataSource({
			type: 'sqlite-pooled',
			poolSize: 1,
			enableWAL: true,
			acquireTimeout: 10_000,
			destroyTimeout: 5_000,
			database: join(tempDir, 'rebuild.sqlite'),
			migrations,
			migrationsTableName: 'migrations',
			synchronize: false,
		});
		await dataSource.initialize();
		await dataSource.query(
			'CREATE TABLE "agents" ("id" varchar(36) PRIMARY KEY NOT NULL, "name" varchar(128) NOT NULL)',
		);
		await dataSource.query(
			'CREATE TABLE "agent_execution" ("id" varchar(36) PRIMARY KEY NOT NULL, "status" varchar(16) NOT NULL)',
		);

		await dataSource.runMigrations({ transaction: 'each' });

		expect(await columnsOf(dataSource, 'agents')).toEqual(
			expect.arrayContaining(['runtimeRevision', 'later']),
		);
		expect(await columnsOf(dataSource, 'agent_execution')).toEqual(
			expect.arrayContaining(['ownerKey', 'stopRequest', 'later']),
		);
	});
});
