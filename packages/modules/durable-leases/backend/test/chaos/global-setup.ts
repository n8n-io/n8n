import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TestProject } from 'vitest/node';

export interface PostgresTarget {
	host: string;
	port: number;
	user: string;
	password: string;
	template: string;
	containerId: string;
}

export interface Infra {
	worker: string;
	postgres: PostgresTarget;
	postgres16: PostgresTarget | undefined;
	sqliteTemplate: string;
}

declare module 'vitest' {
	export interface ProvidedContext {
		chaos: Infra;
	}
}

const ENCRYPTION_KEY = 'test_key';
const TEMPLATE = 'chaos_template';
const MODULE_ROOT = resolve(__dirname, '../..');

async function startPostgres(image: string): Promise<StartedPostgreSqlContainer> {
	const container = new PostgreSqlContainer(image).withCommand([
		'postgres',
		'-c',
		'track_commit_timestamp=on',
		'-c',
		'max_connections=200',
	]);
	return await container.start();
}

/** Each call builds one template with its own DI container, so one process can build several. */
async function withFreshContainer<T>(
	env: Record<string, string>,
	build: (testDb: typeof import('@n8n/backend-test-utils').testDb) => Promise<T>,
): Promise<T> {
	const saved = Object.keys(env).map((name) => [name, process.env[name]] as const);
	Object.assign(process.env, env);
	const [{ testDb }, { Container }] = await Promise.all([
		import('@n8n/backend-test-utils'),
		import('@n8n/di'),
	]);
	Container.reset();
	try {
		return await build(testDb);
	} finally {
		Container.reset();
		for (const [name, value] of saved) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
}

async function postgresTarget(
	container: StartedPostgreSqlContainer,
	userFolder: string,
): Promise<PostgresTarget> {
	const target: PostgresTarget = {
		host: container.getHost(),
		port: container.getPort(),
		user: container.getUsername(),
		password: container.getPassword(),
		template: TEMPLATE,
		containerId: container.getId(),
	};
	await withFreshContainer(
		{
			N8N_USER_FOLDER: userFolder,
			N8N_ENCRYPTION_KEY: ENCRYPTION_KEY,
			DB_TYPE: 'postgresdb',
			DB_POSTGRESDB_HOST: target.host,
			DB_POSTGRESDB_PORT: String(target.port),
			DB_POSTGRESDB_DATABASE: container.getDatabase(),
			DB_POSTGRESDB_USER: target.user,
			DB_POSTGRESDB_PASSWORD: target.password,
		},
		async (testDb) => await testDb.initTemplateDb(TEMPLATE),
	);
	return target;
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
	execFileSync('pnpm', ['exec', 'tsc', '-p', 'test/chaos/tsconfig.json'], {
		cwd: MODULE_ROOT,
		stdio: 'inherit',
	});

	const userFolder = mkdtempSync(join(tmpdir(), 'n8n-chaos-template-'));
	const settingsFolder = join(userFolder, '.n8n');
	mkdirSync(settingsFolder);
	writeFileSync(join(settingsFolder, 'config'), JSON.stringify({ encryptionKey: ENCRYPTION_KEY }), {
		encoding: 'utf-8',
		mode: 0o600,
	});

	const gate = process.env.CHAOS_PROFILE === 'gate';
	const major16 = postgresVersions.matrix.find((version) => version.major === 16);
	const images = [postgresVersions.primary, ...(gate && major16 ? [major16.image] : [])];
	const containers = await Promise.all(images.map(startPostgres));

	const postgres = await postgresTarget(containers[0], userFolder);
	let postgres16: PostgresTarget | undefined;
	if (containers.length > 1) postgres16 = await postgresTarget(containers[1], userFolder);

	// The entity column types depend on the database type at import time, so SQLite needs its own process.
	const compiled = join(MODULE_ROOT, 'node_modules/.cache/chaos/test/chaos');
	execFileSync(process.execPath, [join(compiled, 'sqlite-template.js'), settingsFolder], {
		stdio: 'inherit',
		env: {
			PATH: process.env.PATH,
			N8N_USER_FOLDER: userFolder,
			N8N_ENCRYPTION_KEY: ENCRYPTION_KEY,
			N8N_LOG_LEVEL: 'silent',
			DB_TYPE: 'sqlite',
			DB_SQLITE_DATABASE: 'database.sqlite',
		},
	});

	project.provide('chaos', {
		worker: join(compiled, 'worker.js'),
		postgres,
		postgres16,
		sqliteTemplate: join(settingsFolder, 'database.sqlite'),
	});

	return async () => {
		await Promise.all(containers.map(async (container) => await container.stop()));
		rmSync(userFolder, { recursive: true, force: true });
	};
}
