import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { GenericContainer, Network, Wait } from 'testcontainers';

import { templateDirectory, templateRoot } from './stack-template';
import { TEST_CONTAINER_IMAGES } from './test-containers';

const exec = promisify(execFile);
const fromWorkspace = process.argv.includes('--from-workspace');

// Run only the migrations, before the server seeds deployment keys or a license.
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

// CI builds the CLI before Docker starts. Use its migrations while the image
// exports. Do not inherit database settings or files from the build agent.
async function migrateWorkspace(tmp: string, env: Record<string, string>) {
	const home = join(tmp, env.DB_TYPE);
	await mkdir(join(home, '.n8n'), { recursive: true });
	await exec(process.execPath, ['-e', migrate, 'bin/n8n'], {
		cwd: resolve(__dirname, '../../../cli'),
		env: { HOME: home, N8N_USER_FOLDER: home, NODE_ENV: 'production', ...env },
	});
	return join(home, '.n8n');
}

async function prepare() {
	if (TEST_CONTAINER_IMAGES.n8n !== 'n8nio/n8n:local' || process.env.TEST_IMAGE_POSTGRES) {
		throw new Error('Stack templates require the local n8n image and default PostgreSQL image');
	}
	// The consumer binds the templates to the image ID after docker load.
	const directory = fromWorkspace ? templateRoot : await templateDirectory();
	await mkdir(templateRoot, { recursive: true });
	const tmp = await mkdtemp(join(templateRoot, 'build-'));
	try {
		await using network = fromWorkspace ? undefined : await new Network().start();
		const migrateDatabase = async (env: Record<string, string>) => {
			if (!network) throw new Error('Image migrations require a Docker network');
			return await new GenericContainer(TEST_CONTAINER_IMAGES.n8n)
				.withNetwork(network)
				.withWorkingDir('/usr/local/lib/node_modules/n8n')
				.withEnvironment(env)
				.withEntrypoint(['node'])
				.withCommand(['-e', migrate, 'bin/n8n'])
				.withWaitStrategy(Wait.forOneShotStartup())
				.start();
		};

		const sqlite = async () => {
			if (fromWorkspace) {
				const cwd = await migrateWorkspace(tmp, { DB_TYPE: 'sqlite' });
				// The image runs as node (1000:1000). Copy only the checkpointed database.
				await exec(
					'tar',
					[
						'--owner=1000',
						'--group=1000',
						'--numeric-owner',
						'-cf',
						join(tmp, 'sqlite.tar'),
						'database.sqlite',
					],
					{ cwd },
				);
				return;
			}
			await using container = await migrateDatabase({ DB_TYPE: 'sqlite' });
			await pipeline(
				await container.copyArchiveFromContainer('/home/node/.n8n/database.sqlite'),
				createWriteStream(join(tmp, 'sqlite.tar')),
			);
		};
		const postgres = async () => {
			const server = new PostgreSqlContainer(TEST_CONTAINER_IMAGES.postgres)
				.withDatabase('n8n_db')
				.withUsername('n8n_user')
				.withTmpFs({ '/var/lib/postgresql': 'rw' });
			if (network) server.withNetwork(network).withNetworkAliases('postgres');
			await using pg = await server.start();
			const env = {
				DB_TYPE: 'postgresdb',
				DB_POSTGRESDB_USER: pg.getUsername(),
				DB_POSTGRESDB_PASSWORD: pg.getPassword(),
				DB_POSTGRESDB_DATABASE: pg.getDatabase(),
			};
			if (fromWorkspace) {
				await migrateWorkspace(tmp, {
					...env,
					DB_POSTGRESDB_HOST: pg.getHost(),
					DB_POSTGRESDB_PORT: String(pg.getPort()),
				});
			} else {
				await using _container = await migrateDatabase({ ...env, DB_POSTGRESDB_HOST: 'postgres' });
			}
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
