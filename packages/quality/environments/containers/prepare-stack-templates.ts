import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GenericContainer, Network, Wait } from 'testcontainers';

import { templateDirectory, templateRoot } from './stack-template';
import { TEST_CONTAINER_IMAGES } from './test-containers';

// Run only the image's migrations, before the server seeds deployment keys or a license.
const migrate = `
require('reflect-metadata');
require('./dist/config');
const { Container } = require('@n8n/di');
const { DbConnection } = require('@n8n/db');
(async () => {
	const db = Container.get(DbConnection);
	await db.init();
	await db.migrate();
	if (process.env.DB_TYPE === 'sqlite') {
		await Container.get(require('@n8n/typeorm').DataSource).query('PRAGMA wal_checkpoint(TRUNCATE)');
	}
	await db.close();
})().catch((error) => { console.error(error); process.exit(1); });`;

async function prepare() {
	if (TEST_CONTAINER_IMAGES.n8n !== 'n8nio/n8n:local' || process.env.TEST_IMAGE_POSTGRES) {
		throw new Error('Stack templates require the local n8n image and default PostgreSQL image');
	}
	const directory = await templateDirectory();
	await mkdir(templateRoot, { recursive: true });
	const tmp = await mkdtemp(join(templateRoot, 'build-'));
	try {
		await using network = await new Network().start();
		const migrateDatabase = async (env: Record<string, string>) =>
			await new GenericContainer(TEST_CONTAINER_IMAGES.n8n)
				.withNetwork(network)
				.withWorkingDir('/usr/local/lib/node_modules/n8n')
				.withEnvironment(env)
				.withEntrypoint(['node'])
				.withCommand(['-e', migrate, 'bin/n8n'])
				.withWaitStrategy(Wait.forOneShotStartup())
				.start();

		const sqlite = async () => {
			await using container = await migrateDatabase({ DB_TYPE: 'sqlite' });
			await pipeline(
				await container.copyArchiveFromContainer('/home/node/.n8n/database.sqlite'),
				createWriteStream(join(tmp, 'sqlite.tar')),
			);
		};
		const postgres = async () => {
			await using pg = await new PostgreSqlContainer(TEST_CONTAINER_IMAGES.postgres)
				.withNetwork(network)
				.withNetworkAliases('postgres')
				.withDatabase('n8n_db')
				.withUsername('n8n_user')
				.withTmpFs({ '/var/lib/postgresql': 'rw' })
				.start();
			await using _container = await migrateDatabase({
				DB_TYPE: 'postgresdb',
				DB_POSTGRESDB_HOST: 'postgres',
				DB_POSTGRESDB_USER: pg.getUsername(),
				DB_POSTGRESDB_PASSWORD: pg.getPassword(),
				DB_POSTGRESDB_DATABASE: pg.getDatabase(),
			});
			const dump = await pg.exec([
				'pg_dump',
				'-U',
				pg.getUsername(),
				'-d',
				pg.getDatabase(),
				'--no-owner',
				'--no-privileges',
			]);
			if (dump.exitCode !== 0) throw new Error(dump.stderr);
			await writeFile(join(tmp, 'postgres.sql'), `BEGIN;\n${dump.stdout}\nCOMMIT;\n`);
		};
		const results = await Promise.allSettled([sqlite(), postgres()]);
		for (const result of results) if (result.status === 'rejected') throw result.reason;
		await mkdir(directory, { recursive: true });
		for (const file of ['sqlite.tar', 'postgres.sql']) {
			await rename(join(tmp, file), join(directory, file));
		}
	} finally {
		await rm(tmp, { recursive: true, force: true });
	}
}

void prepare().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
