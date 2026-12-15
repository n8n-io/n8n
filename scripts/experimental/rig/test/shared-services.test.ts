import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runCommand } from 'citty';
import { TEST_CONTAINER_IMAGES } from 'n8n-containers/test-containers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';

import { managedConflicts } from '../src/commands/layers';
import { createCommand, destroyCommand, resetCommand } from '../src/commands/lifecycle';
import { servicesCommand, stopCommand } from '../src/commands/running';
import { psqlCommand } from '../src/commands/tools';
import {
	dedicatedServices,
	loadTopology,
	parseTopology,
	saveTopology,
	sharedServices,
	type TopologyInput,
} from '../src/config/env-yaml';
import {
	getGlobalConfigValue,
	loadGlobalConfig,
	saveGlobalConfig,
	setGlobalConfigValue,
} from '../src/config/global-config';
import { EnvPaths, envsDir, globalConfigFile } from '../src/config/paths';
import { PRESETS } from '../src/config/presets';
import { resolveProcessEnv } from '../src/env/resolve';
import { envPaths, RigEnv } from '../src/environment';
import { allInstanceKeys } from '../src/instances';
import { type ComponentState, writeState } from '../src/runtime/state';
import {
	buildCompose,
	buildSharedCompose,
	servicesUp,
	sharedComposeFile,
} from '../src/services/compose';
import { sharedDatabase, sharedEngineDatabase, sharedRedisPrefixes } from '../src/services/shared';
import { processComponents } from '../src/topology/components';

let bin: string;

beforeEach(() => {
	bin = realpathSync(mkdtempSync(join(tmpdir(), 'rig-shared-')));
	vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(bin, { recursive: true, force: true });
	rmSync(envsDir(), { recursive: true, force: true });
	rmSync(dirname(sharedComposeFile()), { recursive: true, force: true });
	rmSync(globalConfigFile(), { force: true });
});

function fakeDocker(volumes: string[] = []): string {
	const log = join(bin, 'calls.log');
	const file = join(bin, 'docker');
	writeFileSync(
		file,
		`#!/bin/sh\necho "$@" >> "${log}"\ncase "$1" in\n  --version) echo docker;;\n  info) echo 9.9;;\n  inspect) echo '[{"State":{"Status":"running","Health":{"Status":"healthy"}}}]';;\n  ps) case "$*" in *volume=rig-used-pgdata*) echo 4d5e6f;; *volume=*) ;; *) echo 1a2b3c;; esac;;\n  volume) [ "$2" != ls ] || printf '%s\\n' ${volumes.join(' ')};;\n  exec) [ "$5" != -v ] || cat >> "${log}";;\nesac\n`,
	);
	chmodSync(file, 0o755);
	vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
	vi.stubEnv('RIG_CONTAINER_RUNTIME', 'docker');
	return log;
}

function saveEnv(name: string, input: Omit<TopologyInput, 'name'> = {}): RigEnv {
	const paths = envPaths(name);
	mkdirSync(paths.layersDir, { recursive: true });
	saveTopology(paths.envYaml, parseTopology({ name, ...input }));
	writeFileSync(paths.secrets, '');
	return new RigEnv(name, paths);
}

function createdSharedStack() {
	mkdirSync(dirname(sharedComposeFile()), { recursive: true });
	writeFileSync(sharedComposeFile(), '');
}

const queue = { ...PRESETS.queue.topology, services: 'shared' } satisfies Omit<
	TopologyInput,
	'name'
>;

describe('services setting', () => {
	it('should keep environments without the setting dedicated', () => {
		const topology = parseTopology({ name: 'old', ...PRESETS.queue.topology });
		expect(topology.services.mode).toBe('dedicated');
		expect(sharedServices(topology)).toEqual([]);
		expect(dedicatedServices(topology)).toEqual(['postgres', 'redis']);
	});

	it('should accept the short form and share only Postgres and Redis', () => {
		const topology = parseTopology({ name: 'q', ...queue, mail: 'mailpit' });
		expect(topology.services).toMatchObject({ mode: 'shared', postgres: { port: 5432 } });
		expect(sharedServices(topology)).toEqual(['postgres', 'redis']);
		expect(dedicatedServices(topology)).toEqual(['mailpit']);
	});

	it('should reserve the name of the shared services for a new environment', async () => {
		await expect(
			runCommand(createCommand, { rawArgs: ['shared', '--preset', 'sqlite'] }),
		).rejects.toThrow('The shared services use the name "shared".');
	});

	it('should load and destroy an older environment named shared without its containers', async () => {
		const env = saveEnv('shared', PRESETS.queue.topology);
		writeFileSync(env.paths.compose, '');
		createdSharedStack();
		const log = fakeDocker();

		expect(RigEnv.load('shared').topology.services.mode).toBe('dedicated');
		await expect(servicesUp('shared', env.topology, env.paths)).rejects.toThrow(
			'The shared services use the containers of "shared".',
		);
		await runCommand(destroyCommand, { rawArgs: ['shared', '--yes'] });

		expect(existsSync(env.paths.root)).toBe(false);
		expect(readFileSync(log, 'utf8')).not.toContain(`-f ${env.paths.compose} down`);
	});

	it.each(['dedicated', 'shared'] as const)(
		'should write the mode only when shared, round-tripping %s',
		(mode) => {
			const topology = parseTopology({ name: 'web', ...PRESETS.queue.topology, services: mode });
			const file = envPaths('web').envYaml;
			mkdirSync(dirname(file), { recursive: true });
			saveTopology(file, topology);

			expect('mode' in parse(readFileSync(file, 'utf8')).services).toBe(mode === 'shared');
			expect(loadTopology(file)).toEqual(topology);
		},
	);

	it('should write shared for an environment from create', async () => {
		await runCommand(createCommand, { rawArgs: ['lite', '--preset', 'sqlite'] });
		await runCommand(createCommand, {
			rawArgs: ['own', '--preset', 'sqlite', '--services', 'dedicated'],
		});

		expect(loadTopology(envPaths('lite').envYaml).services.mode).toBe('shared');
		expect(loadTopology(envPaths('own').envYaml).services.mode).toBe('dedicated');
	});
});

describe('shared compose', () => {
	it('should leave Postgres and Redis out of the compose project of a shared instance', () => {
		const compose = buildCompose('q', parseTopology({ name: 'q', ...queue, mail: 'mailpit' }));
		expect(Object.keys(compose.services as object)).toEqual(['mailpit']);
		expect(compose.volumes).toEqual({ mailpit: expect.anything() });
	});

	it('should run one Postgres and one Redis with the images of a dedicated environment', () => {
		expect(buildSharedCompose({ postgres: 5431, redis: 6378 }, TEST_CONTAINER_IMAGES)).toEqual({
			name: 'rig-shared',
			services: {
				postgres: expect.objectContaining({
					image: TEST_CONTAINER_IMAGES.postgres,
					container_name: 'rig-shared-postgres',
					labels: { 'n8n-rig': 'shared' },
					ports: ['127.0.0.1:5431:5432'],
					volumes: [expect.stringMatching(/^pgdata:\/var\/lib\/postgresql/)],
					healthcheck: expect.objectContaining({
						test: ['CMD-SHELL', 'pg_isready -U postgres -d postgres'],
					}),
				}),
				redis: expect.objectContaining({
					image: TEST_CONTAINER_IMAGES.redis,
					container_name: 'rig-shared-redis',
					ports: ['127.0.0.1:6378:6379'],
				}),
			},
			volumes: { pgdata: { name: 'rig-shared-pgdata', labels: { 'n8n-rig': 'shared' } } },
		});
	});
});

describe('shared images', () => {
	it('should keep the images of the shared stack when a checkout uses others', async () => {
		saveEnv('web', queue);
		createdSharedStack();
		writeFileSync(
			sharedComposeFile(),
			stringify(
				buildSharedCompose(
					{ postgres: 5431, redis: 6378 },
					{ postgres: 'postgres:16', redis: 'redis:6' },
				),
			),
		);
		fakeDocker();

		await runCommand(resetCommand, { rawArgs: ['--env', 'web', '--db', '--yes'] });

		const compose = readFileSync(sharedComposeFile(), 'utf8');
		expect(compose).toContain('image: postgres:16');
		expect(compose).toContain('image: redis:6');
		expect(console.log).toHaveBeenCalledWith(
			expect.stringContaining(
				`The shared postgres keeps postgres:16. This checkout uses ${TEST_CONTAINER_IMAGES.postgres} for a dedicated postgres.`,
			),
		);
	});

	it('should take the images of the checkout for a new shared stack', async () => {
		saveEnv('web', queue);
		createdSharedStack();
		fakeDocker();

		await runCommand(resetCommand, { rawArgs: ['--env', 'web', '--db', '--yes'] });

		expect(readFileSync(sharedComposeFile(), 'utf8')).toContain(
			`image: ${TEST_CONTAINER_IMAGES.postgres}`,
		);
	});
});

describe('shared names', () => {
	it('should give each instance its own database and key prefixes', () => {
		expect(sharedDatabase('web')).toBe('n8n_web');
		expect(sharedDatabase('web_feature-x')).toBe('n8n_web_feature-x');
		expect(sharedDatabase('web-feature_x')).not.toBe(sharedDatabase('web_feature-x'));
		expect(sharedEngineDatabase('web_b')).toBe('engine_web_b');
		expect(sharedRedisPrefixes('web_b')).toEqual({ bull: 'bull_web_b', n8n: 'n8n_web_b' });
	});

	it('should keep a long name within the Postgres limit, stable and unique', () => {
		const long = `${'a'.repeat(70)}_b`;
		const database = sharedDatabase(long);
		expect(database).toHaveLength(63);
		expect(database).toBe(sharedDatabase(long));
		expect(database).not.toBe(sharedDatabase(`${'a'.repeat(70)}_c`));
	});

	it('should list the first and later instances', () => {
		const paths = envPaths('web');
		mkdirSync(paths.root, { recursive: true });
		writeFileSync(
			paths.instancesFile,
			JSON.stringify({
				main: { checkout: '/a' },
				b: { checkout: '/b', slot: 3 },
			}),
		);
		expect(allInstanceKeys('web', paths)).toEqual(['web', 'web_b']);
	});
});

describe('shared env vars', () => {
	const paths = new EnvPaths('/tmp/web');

	it('should point an instance at its database, key prefixes, and the shared ports', () => {
		const topology = parseTopology({ name: 'web', ...queue, engine: 'remote' });
		const [main, worker, engine] = processComponents(topology);
		const ctx = { topology, paths, instanceKey: 'web_b' };

		const resolved = resolveProcessEnv(ctx, worker);
		expect(resolved.env).toMatchObject({
			DB_POSTGRESDB_PORT: '5431',
			DB_POSTGRESDB_DATABASE: 'n8n_web_b',
			QUEUE_BULL_REDIS_PORT: '6378',
			QUEUE_BULL_PREFIX: 'bull_web_b',
			N8N_REDIS_KEY_PREFIX: 'n8n_web_b',
		});
		expect(resolved.trace.get('QUEUE_BULL_PREFIX')?.at(-1)?.layer).toBe('managed');
		expect(resolveProcessEnv(ctx, main).env.N8N_REDIS_KEY_PREFIX).toBe('n8n_web_b');
		expect(resolveProcessEnv(ctx, engine).env).toMatchObject({
			N8N_ENGINE_DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:5431/engine_web_b',
			N8N_REDIS_KEY_PREFIX: 'n8n_web_b',
		});
	});

	it('should warn before a layer overrides the key prefixes', () => {
		const env = saveEnv('web', queue);

		expect(managedConflicts(env, 'shared', 'QUEUE_BULL_PREFIX')).toContainEqual({
			component: 'worker-1',
			value: 'bull_web',
		});
		expect(managedConflicts(env, 'shared', 'N8N_REDIS_KEY_PREFIX')).toContainEqual({
			component: 'main-1',
			value: 'n8n_web',
		});
	});

	it('should use the shared ports of the global config', () => {
		let config = setGlobalConfigValue(loadGlobalConfig(), 'shared.postgresPort', '15431');
		config = setGlobalConfigValue(config, 'shared.redisPort', '16378');
		saveGlobalConfig(config);
		const topology = parseTopology({ name: 'web', ...queue });

		const { env } = resolveProcessEnv({ topology, paths }, processComponents(topology)[0]);
		expect(env).toMatchObject({ DB_POSTGRESDB_PORT: '15431', QUEUE_BULL_REDIS_PORT: '16378' });
		expect(getGlobalConfigValue(loadGlobalConfig(), 'shared.postgresPort')).toBe('15431');
		expect(() => setGlobalConfigValue(config, 'shared.redisPort', 'x')).toThrow(
			'Invalid shared.redisPort',
		);
	});

	it('should leave the shared ports out of the saved global config while they are unset', () => {
		saveGlobalConfig(setGlobalConfigValue(loadGlobalConfig(), 'browser', 'chrome'));

		expect(parse(readFileSync(globalConfigFile(), 'utf8'))).not.toHaveProperty('shared');
	});

	it('should refuse the same port for the shared Postgres and Redis', () => {
		const config = setGlobalConfigValue(loadGlobalConfig(), 'shared.postgresPort', '6378');
		expect(() => saveGlobalConfig(config)).toThrow(
			'Invalid value for "shared": the shared Postgres and Redis need different ports',
		);
	});

	it('should keep dedicated environments as they are', () => {
		const topology = parseTopology({ name: 'web', ...PRESETS.queue.topology });
		const { env } = resolveProcessEnv({ topology, paths }, processComponents(topology)[0]);
		expect(env).toMatchObject({ DB_POSTGRESDB_DATABASE: 'n8n', DB_POSTGRESDB_PORT: '5432' });
		expect(env.QUEUE_BULL_PREFIX).toBeUndefined();
		expect(env.N8N_REDIS_KEY_PREFIX).toBeUndefined();
	});
});

describe('shared data', () => {
	it('should drop and recreate the database and delete the keys of the instance on reset', async () => {
		saveEnv('web', queue);
		createdSharedStack();
		const log = fakeDocker();

		await runCommand(resetCommand, { rawArgs: ['--env', 'web', '--db', '--yes'] });

		const calls = readFileSync(log, 'utf8');
		expect(calls).toContain('DROP DATABASE IF EXISTS "n8n_web" WITH (FORCE);');
		expect(calls).toContain('DROP DATABASE IF EXISTS "engine_web" WITH (FORCE);');
		expect(calls).toContain(
			"SELECT 'CREATE DATABASE \"n8n_web\"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'n8n_web')\\gexec",
		);
		expect(calls).toMatch(/exec rig-shared-redis redis-cli EVAL .* 0 bull_web:\*/);
		expect(calls).toMatch(/exec rig-shared-redis redis-cli EVAL .* 0 n8n_web:\*/);
		expect(calls).not.toContain('FLUSHALL');
		expect(calls).not.toMatch(/rig-shared .* down/);
	});

	it('should drop the databases and keys of every instance on destroy', async () => {
		const env = saveEnv('web', queue);
		writeFileSync(env.paths.instancesFile, JSON.stringify({ b: { checkout: '/gone', slot: 1 } }));
		writeFileSync(env.paths.sharedServicesMarker, '');
		createdSharedStack();
		const log = fakeDocker();

		await runCommand(destroyCommand, { rawArgs: ['web', '--yes'] });

		const calls = readFileSync(log, 'utf8');
		expect(calls).toContain('DROP DATABASE IF EXISTS "n8n_web" WITH (FORCE);');
		expect(calls).toContain('DROP DATABASE IF EXISTS "n8n_web_b" WITH (FORCE);');
		expect(calls).not.toContain('CREATE DATABASE');
		expect(calls).toMatch(/EVAL .* 0 bull_web_b:\*/);
		expect(calls).not.toMatch(/rig-shared .* down/);
	});

	it('should drop the shared data on destroy after the environment turned dedicated', async () => {
		const env = saveEnv('web', PRESETS.sqlite.topology);
		writeFileSync(env.paths.sharedServicesMarker, '');
		createdSharedStack();
		const log = fakeDocker();

		await runCommand(destroyCommand, { rawArgs: ['web', '--yes'] });

		const calls = readFileSync(log, 'utf8');
		expect(calls).toContain('DROP DATABASE IF EXISTS "n8n_web" WITH (FORCE);');
		expect(calls).toContain('DROP DATABASE IF EXISTS "engine_web" WITH (FORCE);');
		expect(calls).toMatch(/EVAL .* 0 bull_web:\*/);
		expect(calls).toMatch(/EVAL .* 0 n8n_web:\*/);
	});

	it('should remove the dedicated Postgres volume left after a switch to shared', async () => {
		const env = saveEnv('web', queue);
		writeFileSync(env.paths.compose, '');
		const log = fakeDocker(['rig-web-pgdata', 'rig-other-pgdata']);

		await runCommand(destroyCommand, { rawArgs: ['web', '--yes'] });

		const calls = readFileSync(log, 'utf8');
		expect(calls).toContain('volume rm rig-web-pgdata');
		expect(calls).not.toContain('volume rm rig-other-pgdata');
	});

	it('should remove the dedicated Postgres volume on reset of a shared instance', async () => {
		saveEnv('web', queue);
		const log = fakeDocker(['rig-web-pgdata']);

		await runCommand(resetCommand, { rawArgs: ['--env', 'web', '--db', '--yes'] });

		expect(readFileSync(log, 'utf8')).toContain('volume rm rig-web-pgdata');
	});

	it('should keep a dedicated Postgres volume that a container uses', async () => {
		const env = saveEnv('used', queue);
		writeFileSync(env.paths.compose, '');
		const log = fakeDocker(['rig-used-pgdata']);

		await runCommand(destroyCommand, { rawArgs: ['used', '--yes'] });

		expect(readFileSync(log, 'utf8')).not.toContain('volume rm');
	});

	it('should not start the shared stack on destroy of an environment that never used it', async () => {
		saveEnv('lite', PRESETS.sqlite.topology);
		createdSharedStack();
		const log = fakeDocker();

		await runCommand(destroyCommand, { rawArgs: ['lite', '--yes'] });

		expect(() => readFileSync(log, 'utf8')).toThrow();
	});

	it('should mark the environment when it starts the shared stack', async () => {
		const env = saveEnv('web', queue);
		fakeDocker();

		await servicesUp(env.instanceKey, env.topology, env.paths);

		expect(existsSync(env.paths.sharedServicesMarker)).toBe(true);
	});

	it('should not touch the container runtime when the shared stack never ran', async () => {
		saveEnv('web', queue);
		const log = fakeDocker();

		await runCommand(destroyCommand, { rawArgs: ['web', '--yes'] });

		expect(() => readFileSync(log, 'utf8')).toThrow();
	});

	it('should open psql in the shared container on the database of the instance', async () => {
		saveEnv('web', queue);
		const log = fakeDocker();

		await runCommand(psqlCommand, { rawArgs: ['--env', 'web'] });

		expect(readFileSync(log, 'utf8')).toContain(
			'exec -i rig-shared-postgres psql -U postgres -d n8n_web',
		);
	});
});

describe('services down --shared', () => {
	it('should refuse while components of a shared environment run, unless forced', async () => {
		const env = saveEnv('web', queue);
		createdSharedStack();
		const log = fakeDocker();
		const running: ComponentState = {
			component: 'main-1',
			pid: process.pid,
			ownerPid: null,
			ownerTty: null,
			startedAt: new Date().toISOString(),
			envHash: 'hash',
			ports: [],
			processStart: '',
			source: null,
		};
		writeState(env.paths, running);

		await expect(runCommand(servicesCommand, { rawArgs: ['down', '--shared'] })).rejects.toThrow(
			'Running components of web use the shared services.',
		);

		await runCommand(servicesCommand, { rawArgs: ['down', '--shared', '--force'] });
		expect(readFileSync(log, 'utf8')).toContain(
			`compose -p rig-shared -f ${sharedComposeFile()} down --remove-orphans`,
		);
	});

	it('should refuse while an environment cannot load, unless forced', async () => {
		const env = saveEnv('web', queue);
		writeFileSync(env.paths.envYaml, 'db: [');
		createdSharedStack();
		const log = fakeDocker();

		await expect(runCommand(servicesCommand, { rawArgs: ['down', '--shared'] })).rejects.toThrow(
			'Cannot load web, so rig cannot tell whether they use the shared services.',
		);

		await runCommand(servicesCommand, { rawArgs: ['down', '--shared', '--force'] });
		expect(readFileSync(log, 'utf8')).toContain(
			`compose -p rig-shared -f ${sharedComposeFile()} down --remove-orphans`,
		);
	});
});

describe('stop --all', () => {
	it('should stop the shared services when no environment exists', async () => {
		createdSharedStack();
		const log = fakeDocker();

		await runCommand(stopCommand, { rawArgs: ['--all'] });

		expect(readFileSync(log, 'utf8')).toContain(
			`compose -p rig-shared -f ${sharedComposeFile()} down --remove-orphans`,
		);
	});
});
