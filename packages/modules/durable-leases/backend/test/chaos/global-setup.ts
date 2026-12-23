import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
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
}

export interface Infra {
	worker: string;
	postgres: PostgresTarget;
}

declare module 'vitest' {
	export interface ProvidedContext {
		chaos: Infra;
	}
}

const ENCRYPTION_KEY = 'test_key';
const TEMPLATE = 'chaos_template';
const MODULE_ROOT = resolve(__dirname, '../..');

/** Runs the n8n migrations into the template database, with the connection settings set only for the build. */
async function buildTemplate(env: Record<string, string>): Promise<void> {
	const saved = Object.keys(env).map((name) => [name, process.env[name]] as const);
	Object.assign(process.env, env);
	try {
		const { testDb } = await import('@n8n/backend-test-utils');
		await testDb.initTemplateDb(TEMPLATE);
	} finally {
		for (const [name, value] of saved) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
	execFileSync('pnpm', ['exec', 'tsrs', '--fast', '-p', 'test/chaos/tsconfig.json'], {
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

	let container: StartedPostgreSqlContainer | undefined;
	const tearDown = async (): Promise<void> => {
		await container?.stop();
		rmSync(userFolder, { recursive: true, force: true });
	};

	try {
		container = await new PostgreSqlContainer(postgresVersions.primary)
			.withCommand(['postgres', '-c', 'track_commit_timestamp=on', '-c', 'max_connections=200'])
			.start();
		const postgres: PostgresTarget = {
			host: container.getHost(),
			port: container.getPort(),
			user: container.getUsername(),
			password: container.getPassword(),
			template: TEMPLATE,
		};
		await buildTemplate({
			N8N_USER_FOLDER: userFolder,
			N8N_ENCRYPTION_KEY: ENCRYPTION_KEY,
			DB_TYPE: 'postgresdb',
			DB_POSTGRESDB_HOST: postgres.host,
			DB_POSTGRESDB_PORT: String(postgres.port),
			DB_POSTGRESDB_DATABASE: container.getDatabase(),
			DB_POSTGRESDB_USER: postgres.user,
			DB_POSTGRESDB_PASSWORD: postgres.password,
		});

		project.provide('chaos', {
			worker: join(MODULE_ROOT, 'node_modules/.cache/chaos/test/chaos/worker.js'),
			postgres,
		});
	} catch (error) {
		await tearDown();
		throw error;
	}

	return tearDown;
}
