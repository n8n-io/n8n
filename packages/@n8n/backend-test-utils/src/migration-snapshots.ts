import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomBytes } from 'node:crypto';
import { copyFile, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

import { getSqliteDatabasePath } from './test-db';

/**
 * Database states between migrations, shared by the test files of one run.
 * A snapshot holds the schema after the first `count` migrations.
 */
export interface MigrationSnapshots {
	/** Load the newest snapshot that has at most `count` migrations. */
	restore(count: number): Promise<void>;
	/** Save the current database as the snapshot for `count` migrations. */
	save(count: number): Promise<void>;
}

/** The global setup of the migration tests sets this to a directory for one run. */
const snapshotDir = () => process.env.N8N_TEST_MIGRATION_SNAPSHOT_DIR;

/** A Postgres snapshot takes about 20 MB and 0.2 s, so do not make one for each migration. */
const MIN_POSTGRES_GAP = 10;

const newest = (names: string[], prefix: string, count: number) =>
	names
		.filter((name) => name.startsWith(prefix))
		.map((name) => ({ name, count: Number.parseInt(name.slice(prefix.length), 10) }))
		.filter((snapshot) => snapshot.count <= count)
		.sort((a, b) => b.count - a.count)[0];

function sqliteSnapshots(dir: string, tablePrefix: string): MigrationSnapshots {
	const prefix = `${tablePrefix}snapshot_`;
	const databasePath = getSqliteDatabasePath();

	return {
		async restore(count) {
			// A test can leave a connection open, so make a new file instead of a change to the old one.
			for (const end of ['', '-wal', '-shm']) await rm(`${databasePath}${end}`, { force: true });
			const snapshot = newest(await readdir(dir), prefix, count);
			if (snapshot) await copyFile(path.join(dir, snapshot.name), databasePath);
		},
		async save(count) {
			const names = await readdir(dir);
			if (newest(names, prefix, count)?.count === count) return;
			// A rename is atomic, so another worker never reads a partial file.
			const partial = path.join(dir, `partial_${randomBytes(6).toString('hex')}`);
			await copyFile(databasePath, partial);
			await rename(partial, path.join(dir, `${prefix}${count}`));
		},
	};
}

function postgresSnapshots(tablePrefix: string): MigrationSnapshots {
	const prefix = `n8n_snapshot_${tablePrefix}_`;
	const { postgresdb } = Container.get(GlobalConfig).database;

	const asAdmin = async (run: (admin: DataSource, names: string[]) => Promise<void>) => {
		const admin = await new DataSource({
			type: 'postgres',
			host: postgresdb.host,
			port: postgresdb.port,
			username: postgresdb.user,
			password: postgresdb.password,
			database: 'postgres',
		}).initialize();
		try {
			const rows = await admin.query<Array<{ datname: string }>>('SELECT datname FROM pg_database');
			await run(
				admin,
				rows.map(({ datname }) => datname),
			);
		} finally {
			await admin.destroy();
		}
	};

	return {
		async restore(count) {
			await asAdmin(async (admin, names) => {
				const snapshot = newest(names, prefix, count);
				if (!snapshot) return;
				await admin.query(`DROP DATABASE "${postgresdb.database}"`);
				await admin.query(`CREATE DATABASE "${postgresdb.database}" TEMPLATE "${snapshot.name}"`);
			});
		},
		async save(count) {
			await asAdmin(async (admin, names) => {
				const name = `${prefix}${count}`;
				const nearest = newest(names, prefix, count);
				if (nearest && count - nearest.count < MIN_POSTGRES_GAP) return;
				// Another worker can save the same snapshot, so rename a private copy.
				const partial = `n8n_partial_${randomBytes(6).toString('hex')}`;
				await admin.query(`CREATE DATABASE "${partial}" TEMPLATE "${postgresdb.database}"`);
				try {
					await admin.query(`ALTER DATABASE "${partial}" RENAME TO "${name}"`);
				} catch {
					await admin.query(`DROP DATABASE "${partial}"`);
				}
			});
		},
	};
}

export function getMigrationSnapshots(): MigrationSnapshots | undefined {
	const dir = snapshotDir();
	if (!dir) return undefined;
	const { type, tablePrefix } = Container.get(GlobalConfig).database;
	return type === 'postgresdb' ? postgresSnapshots(tablePrefix) : sqliteSnapshots(dir, tablePrefix);
}
