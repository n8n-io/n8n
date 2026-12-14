import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sleep } from '@n8n/utils/sleep';
import { TEST_CONTAINER_IMAGES } from 'n8n-containers/test-containers';
import { parse, stringify } from 'yaml';
import { z } from 'zod/v3';

import {
	dedicatedServices,
	isSharedService,
	MAILPIT_SMTP_PORT,
	MAILPIT_UI_PORT,
	mailpitUiPort,
	requiredServices,
	SHARED_SERVICES_NAME,
	type ServiceName,
	type SharedServiceName,
	servicePort,
	sharedServices,
	type Topology,
} from '../config/env-yaml';
import { loadGlobalConfig, sharedServicePorts } from '../config/global-config';
import { dataDir, EnvPaths } from '../config/paths';
import {
	ENGINE_DATABASE,
	POSTGRES_DATABASE,
	POSTGRES_PASSWORD,
	POSTGRES_USER,
} from '../env/managed';
import { RigError } from '../errors';
import { RIG } from '../meta';
import { processComponents } from '../topology/components';
import { ui } from '../ui/output';
import { codeSandboxCompose, codeSandboxUrl } from './code-sandbox';
import {
	assertRuntimeRunning,
	type ContainerRuntime,
	containerRuntime,
	ensureContainerRuntime,
	runningContainerRuntime,
} from './runtime';
import { hostPort, sharedDatabase, sharedEngineDatabase, sharedRedisPrefixes } from './shared';
import {
	clearTunnelUrl,
	readTunnelUrl,
	TUNNEL_TOKEN_KEY,
	tunnelToken,
	waitForTunnel,
} from './tunnel';

export type { ServiceName };

/** For an instance after the first, `envName` is the instance key `<env>_<instance>`. */
export function projectName(envName: string): string {
	return `rig-${envName}`;
}

function image(configured: string, fallback: string): string {
	return configured === 'auto' ? fallback : configured;
}

/** Postgres 18 images keep data in a versioned directory under /var/lib/postgresql. */
export function postgresDataMount(postgresImage: string): string {
	const major = Number(/:(\d+)/.exec(postgresImage)?.[1]);
	return Number.isFinite(major) && major < 18 ? '/var/lib/postgresql/data' : '/var/lib/postgresql';
}

function postgresService(
	envName: string,
	postgresImage: string,
	port: number,
	database: string,
	initVolumes: string[],
): Record<string, unknown> {
	return {
		image: postgresImage,
		container_name: containerName(envName, 'postgres'),
		labels: { 'n8n-rig': envName },
		environment: {
			POSTGRES_USER,
			POSTGRES_PASSWORD,
			POSTGRES_DB: database,
		},
		ports: [`127.0.0.1:${port}:5432`],
		volumes: [`pgdata:${postgresDataMount(postgresImage)}`, ...initVolumes],
		healthcheck: {
			test: ['CMD-SHELL', `pg_isready -U ${POSTGRES_USER} -d ${database}`],
			interval: '1s',
			timeout: '3s',
			retries: 60,
		},
	};
}

function redisService(envName: string, redisImage: string, port: number): Record<string, unknown> {
	return {
		image: redisImage,
		container_name: containerName(envName, 'redis'),
		labels: { 'n8n-rig': envName },
		ports: [`127.0.0.1:${port}:6379`],
		healthcheck: {
			test: ['CMD', 'redis-cli', 'ping'],
			interval: '1s',
			timeout: '3s',
			retries: 60,
		},
	};
}

export function buildCompose(envName: string, topology: Topology): Record<string, unknown> {
	const services: Record<string, unknown> = {};
	const volumes: Record<string, unknown> = {};
	const labels = { 'n8n-rig': envName };
	const needed = dedicatedServices(topology);

	if (needed.includes('postgres')) {
		services.postgres = postgresService(
			envName,
			image(topology.services.postgres.image, TEST_CONTAINER_IMAGES.postgres),
			servicePort(topology, 'postgres'),
			POSTGRES_DATABASE,
			['./postgres-init.sql:/docker-entrypoint-initdb.d/rig-init.sql:ro'],
		);
		volumes.pgdata = { name: `${projectName(envName)}-pgdata`, labels };
	}

	if (needed.includes('redis')) {
		services.redis = redisService(
			envName,
			image(topology.services.redis.image, TEST_CONTAINER_IMAGES.redis),
			servicePort(topology, 'redis'),
		);
	}

	if (needed.includes('tunnel')) {
		const { tunnel } = topology;
		const target = processComponents(topology).find((c) => c.name === tunnel.target);
		const metricsPort = servicePort(topology, 'tunnel');
		const metrics = ['--metrics', `0.0.0.0:${metricsPort}`];
		services.tunnel = {
			image: image(tunnel.image, TEST_CONTAINER_IMAGES.cloudflared),
			container_name: containerName(envName, 'tunnel'),
			labels,
			// A named tunnel takes its routes from the Cloudflare dashboard. A quick tunnel gets one here.
			command: tunnel.hostname
				? ['tunnel', '--no-autoupdate', ...metrics, 'run']
				: [
						'tunnel',
						'--no-autoupdate',
						...metrics,
						'--url',
						`http://host.docker.internal:${target?.ports.http ?? 5678}`,
					],
			// rig passes the token in the environment of `compose`, so it stays out of this file.
			// The container env keeps it out of `ps`, but anyone with container runtime access
			// reads it with `docker inspect`. On Docker that access is root-equivalent already.
			...(tunnel.hostname ? { environment: [`TUNNEL_TOKEN=\${${TUNNEL_TOKEN_KEY}}`] } : {}),
			ports: [`127.0.0.1:${metricsPort}:${metricsPort}`],
			// Docker Desktop, OrbStack, and Podman define this host. Docker on Linux needs the mapping.
			extra_hosts: ['host.docker.internal:host-gateway'],
		};
	}

	if (needed.includes('mailpit')) {
		services.mailpit = {
			image: image(topology.mail.image, TEST_CONTAINER_IMAGES.mailpit),
			container_name: containerName(envName, 'mailpit'),
			labels,
			environment: {
				// The emails stay after a stop, like the Postgres data.
				MP_DATABASE: '/data/mailpit.db',
				// The Send Email node can use any SMTP credentials.
				MP_SMTP_AUTH_ACCEPT_ANY: 'true',
				MP_SMTP_AUTH_ALLOW_INSECURE: 'true',
			},
			ports: [
				`127.0.0.1:${servicePort(topology, 'mailpit')}:${MAILPIT_SMTP_PORT}`,
				`127.0.0.1:${mailpitUiPort(topology)}:${MAILPIT_UI_PORT}`,
			],
			volumes: ['mailpit:/data'],
			healthcheck: {
				test: ['CMD', '/mailpit', 'readyz'],
				interval: '1s',
				timeout: '3s',
				retries: 60,
			},
		};
		volumes.mailpit = { name: `${projectName(envName)}-mailpit`, labels };
	}

	if (needed.includes('sandbox-api')) {
		const codeSandbox = codeSandboxCompose(topology, {
			containerName: (service) => `${projectName(envName)}-${service}`,
			volumeName: (volume) => `${projectName(envName)}-${volume}`,
			labels,
		});
		Object.assign(services, codeSandbox.services);
		Object.assign(volumes, codeSandbox.volumes);
	}

	const compose: Record<string, unknown> = { name: projectName(envName), services };
	if (Object.keys(volumes).length > 0) compose.volumes = volumes;
	return compose;
}

export function writeCompose(envName: string, topology: Topology, paths: EnvPaths): void {
	writeFileSync(
		paths.compose,
		`# Generated by rig. Do not edit: rig writes this file again before each start.\n${stringify(buildCompose(envName, topology))}`,
	);
	writeFileSync(paths.postgresInit, `CREATE DATABASE ${ENGINE_DATABASE};\n`);
}

/** The compose file of the shared Postgres and Redis. */
export function sharedComposeFile(): string {
	return join(dataDir(), SHARED_SERVICES_NAME, 'compose.yaml');
}

interface SharedImages {
	postgres: string;
	redis: string;
}

/** One Postgres and one Redis for every shared environment. */
export function buildSharedCompose(
	ports: { postgres: number; redis: number },
	images: SharedImages,
): Record<string, unknown> {
	const name = SHARED_SERVICES_NAME;
	return {
		name: projectName(name),
		services: {
			postgres: postgresService(name, images.postgres, ports.postgres, 'postgres', []),
			redis: redisService(name, images.redis, ports.redis),
		},
		volumes: { pgdata: { name: `${projectName(name)}-pgdata`, labels: { 'n8n-rig': name } } },
	};
}

function sharedComposeArgs(args: string[]): string[] {
	return ['compose', '-p', projectName(SHARED_SERVICES_NAME), '-f', sharedComposeFile(), ...args];
}

function composeArgs(envName: string, paths: EnvPaths, args: string[]): string[] {
	return ['compose', '-p', projectName(envName), '-f', paths.compose, ...args];
}

export function containerName(envName: string, service: ServiceName): string {
	return `${projectName(envName)}-${service}`;
}

async function run(
	runtime: ContainerRuntime,
	args: string[],
	options: { env?: Record<string, string> } = {},
): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const child = spawn(runtime, args, {
			stdio: 'pipe',
			env: { ...process.env, ...options.env },
		});
		let output = '';
		child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()));
		child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()));
		child.on('error', reject);
		child.on('exit', (code) => {
			if (code === 0) resolve();
			else {
				reject(
					new RigError(
						`${runtime} ${args.join(' ')} failed with exit code ${code}.\n${output.trim()}`,
					),
				);
			}
		});
	});
}

const inspectSchema = z.array(
	z.object({
		State: z.object({
			Status: z.string(),
			// Docker names it Health. Older Podman versions name it Healthcheck.
			Health: z.object({ Status: z.string() }).nullish(),
			Healthcheck: z.object({ Status: z.string() }).nullish(),
		}),
	}),
);

export interface ServiceStatus {
	name: ServiceName;
	state: string;
	health: string;
}

/**
 * The state of one service container, from `inspect`. Docker and Podman print
 * the same fields, while `compose ps` differs between compose providers.
 */
function inspectService(
	runtime: ContainerRuntime,
	envName: string,
	service: ServiceName,
): ServiceStatus | undefined {
	const result = spawnSync(
		runtime,
		['inspect', '--type', 'container', containerName(envName, service)],
		{
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		},
	);
	if (result.status !== 0) return undefined;
	try {
		const parsed = inspectSchema.safeParse(JSON.parse(result.stdout));
		const state = parsed.success ? parsed.data[0]?.State : undefined;
		if (!state) return undefined;
		const health = state.Health?.Status ?? state.Healthcheck?.Status ?? '';
		return { name: service, state: state.Status, health };
	} catch {
		return undefined;
	}
}

const SERVICES_TIMEOUT_MS = 120_000;

/** Waits until every container runs and passes its health check, if it has one. */
async function waitForServices(
	runtime: ContainerRuntime,
	envName: string,
	services: ServiceName[],
): Promise<void> {
	const deadline = Date.now() + SERVICES_TIMEOUT_MS;
	let pending = services;
	while (Date.now() < deadline) {
		const statuses = pending.map((service) => ({
			service,
			status: inspectService(runtime, envName, service),
		}));
		for (const { service, status } of statuses) {
			if (
				status &&
				(status.state === 'exited' || status.state === 'dead' || status.health === 'unhealthy')
			) {
				throw new RigError(
					`The ${service} container is ${status.health === 'unhealthy' ? 'unhealthy' : status.state}.`,
					`Check its logs with \`${runtime} logs ${containerName(envName, service)}\`.`,
				);
			}
		}
		pending = statuses
			.filter(
				({ status }) =>
					!status ||
					status.state !== 'running' ||
					(status.health !== '' && status.health !== 'healthy'),
			)
			.map(({ service }) => service);
		if (pending.length === 0) return;
		await sleep(500);
	}
	throw new RigError(
		`${pending.join(', ')} did not become ready within ${SERVICES_TIMEOUT_MS / 1000} seconds.`,
		`Check the logs with \`${runtime} logs ${containerName(envName, pending[0])}\`.`,
	);
}

const sharedImagesSchema = z.object({
	services: z.object({
		postgres: z.object({ image: z.string() }),
		redis: z.object({ image: z.string() }),
	}),
});

/**
 * The images of the shared stack. The checkout that first creates it picks
 * them, and later starts keep them: environments of other checkouts use the
 * stack, and a new Postgres major version cannot read the data.
 */
function sharedImages(): SharedImages {
	const wanted = { postgres: TEST_CONTAINER_IMAGES.postgres, redis: TEST_CONTAINER_IMAGES.redis };
	const file = sharedComposeFile();
	if (!existsSync(file)) return wanted;
	let parsed: ReturnType<typeof sharedImagesSchema.safeParse>;
	try {
		parsed = sharedImagesSchema.safeParse(parse(readFileSync(file, 'utf8')));
	} catch {
		return wanted;
	}
	if (!parsed.success) return wanted;
	const pinned = {
		postgres: parsed.data.services.postgres.image,
		redis: parsed.data.services.redis.image,
	};
	for (const service of ['postgres', 'redis'] as const) {
		if (pinned[service] !== wanted[service]) {
			ui.warn(
				`The shared ${service} keeps ${pinned[service]}. This checkout uses ${wanted[service]} for a dedicated ${service}.`,
			);
		}
	}
	return pinned;
}

/** Starts the shared Postgres and Redis, when they do not run yet. */
async function sharedServicesUp(runtime: ContainerRuntime): Promise<void> {
	const images = sharedImages();
	const file = sharedComposeFile();
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(
		file,
		`# Generated by rig. Do not edit: rig writes this file again before each start.\n${stringify(buildSharedCompose(sharedServicePorts(loadGlobalConfig()), images))}`,
	);
	await run(runtime, sharedComposeArgs(['up', '-d', '--remove-orphans']));
	await waitForServices(runtime, SHARED_SERVICES_NAME, ['postgres', 'redis']);
}

/** The databases of an instance in the shared Postgres. */
function sharedDatabases(instanceKey: string, topology: Topology): string[] {
	const databases = [sharedDatabase(instanceKey)];
	if (topology.engine !== 'off') databases.push(sharedEngineDatabase(instanceKey));
	return databases;
}

function createDatabasesSql(databases: string[]): string {
	return databases
		.map(
			(database) =>
				`SELECT 'CREATE DATABASE "${database}"' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '${database}')\\gexec\n`,
		)
		.join('');
}

function sharedPsql(runtime: ContainerRuntime, sql: string): void {
	const container = containerName(SHARED_SERVICES_NAME, 'postgres');
	const result = spawnSync(
		runtime,
		[
			'exec',
			'-i',
			container,
			'psql',
			'-v',
			'ON_ERROR_STOP=1',
			'-q',
			'-U',
			POSTGRES_USER,
			'-d',
			'postgres',
		],
		{ input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
	);
	if (result.status !== 0) {
		throw new RigError(
			`The shared Postgres could not change the databases.\n${(result.stderr ?? '').trim()}`,
			`Check its logs with \`${runtime} logs ${container}\`.`,
		);
	}
}

const DELETE_KEYS_SCRIPT =
	"local keys = redis.call('KEYS', ARGV[1]) for _, key in ipairs(keys) do redis.call('DEL', key) end return #keys";

function deleteSharedKeys(runtime: ContainerRuntime, prefixes: string[]): void {
	const container = containerName(SHARED_SERVICES_NAME, 'redis');
	for (const prefix of prefixes) {
		const result = spawnSync(
			runtime,
			['exec', container, 'redis-cli', 'EVAL', DELETE_KEYS_SCRIPT, '0', `${prefix}:*`],
			{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
		);
		if (result.status !== 0 || result.stdout.startsWith('ERR')) {
			throw new RigError(
				`The shared Redis could not delete the keys of ${prefix}.\n${`${result.stdout}${result.stderr}`.trim()}`,
				`Check its logs with \`${runtime} logs ${container}\`.`,
			);
		}
	}
}

/**
 * Drops the databases and deletes the Redis keys of instances in the shared
 * services. With a topology, only in the services that it shares, and with
 * `recreate` it creates their databases again, empty. Without one, in both,
 * for a destroy after the mode changed. It starts the shared containers when
 * they do not run, and never stops them.
 */
export async function deleteSharedData(
	instanceKeys: string[],
	topology?: Topology,
	options: { recreate?: boolean } = {},
): Promise<void> {
	const shared: SharedServiceName[] = topology ? sharedServices(topology) : ['postgres', 'redis'];
	// No shared stack was ever created, so it holds no data.
	if (shared.length === 0 || !existsSync(sharedComposeFile())) return;
	const runtime = containerRuntime();
	assertRuntimeRunning(runtime);
	await sharedServicesUp(runtime);
	if (shared.includes('postgres')) {
		const drop = instanceKeys
			.flatMap((key) => [sharedDatabase(key), sharedEngineDatabase(key)])
			.map((database) => `DROP DATABASE IF EXISTS "${database}" WITH (FORCE);\n`)
			.join('');
		const create =
			topology && options.recreate
				? createDatabasesSql(instanceKeys.flatMap((key) => sharedDatabases(key, topology)))
				: '';
		sharedPsql(runtime, drop + create);
	}
	if (shared.includes('redis')) {
		deleteSharedKeys(
			runtime,
			instanceKeys.flatMap((key) => Object.values(sharedRedisPrefixes(key))),
		);
	}
}

export async function servicesUp(
	envName: string,
	topology: Topology,
	paths: EnvPaths,
): Promise<ServiceName[]> {
	const needed = requiredServices(topology);
	const own = dedicatedServices(topology);
	const shared = sharedServices(topology);
	if (own.length === 0) {
		await servicesDown(envName, paths);
		writeCompose(envName, topology, paths);
		clearTunnelUrl(paths);
	} else {
		writeCompose(envName, topology, paths);
	}
	if (needed.length === 0) return [];
	if (envName === SHARED_SERVICES_NAME) {
		throw new RigError(
			`The shared services use the containers of "${envName}".`,
			`Copy it with \`${RIG} clone ${envName} <name>\`, then delete it with \`${RIG} destroy ${envName}\`.`,
		);
	}
	const runtime = await ensureContainerRuntime();
	assertRuntimeRunning(runtime);
	if (shared.length > 0) {
		await sharedServicesUp(runtime);
		writeFileSync(paths.sharedServicesMarker, '');
		if (shared.includes('postgres')) {
			sharedPsql(runtime, createDatabasesSql(sharedDatabases(envName, topology)));
		}
	}
	if (own.length === 0) return needed;
	const token = tunnelToken(paths, topology);
	// No `--wait`: podman-compose does not have it. rig waits with `inspect`.
	await run(runtime, composeArgs(envName, paths, ['up', '-d', '--remove-orphans']), {
		env: token ? { [TUNNEL_TOKEN_KEY]: token } : {},
	});
	await waitForServices(runtime, envName, own);
	if (own.includes('tunnel')) await waitForTunnel(paths, topology, runtime);
	else clearTunnelUrl(paths);
	return needed;
}

/** The runtime for commands that only read or stop: no question, undefined when none runs. */
function runningRuntime(): ContainerRuntime | undefined {
	try {
		return runningContainerRuntime();
	} catch {
		return undefined;
	}
}

export async function servicesDown(
	envName: string,
	paths: EnvPaths,
	options: { volumes?: boolean } = {},
): Promise<void> {
	// An environment without services has no compose file.
	if (!existsSync(paths.compose)) return;
	// An environment from before the shared services can have their name, and so their containers.
	if (envName === SHARED_SERVICES_NAME && existsSync(sharedComposeFile())) return;
	let runtime: ContainerRuntime | undefined;
	if (options.volumes) {
		// A delete must not report success when the volumes are still there.
		try {
			runtime = containerRuntime();
		} catch {
			// No runtime is installed, so no volumes are left.
			return;
		}
		assertRuntimeRunning(runtime);
	} else {
		runtime = runningRuntime();
		if (!runtime) return;
	}
	const args = ['down', '--remove-orphans'];
	if (options.volumes) args.push('--volumes');
	// `down` reads the compose file, which names the token variable. An empty value is enough.
	await run(runtime, composeArgs(envName, paths, args), { env: { [TUNNEL_TOKEN_KEY]: '' } });
	// A quick tunnel gets a new URL when it starts again.
	clearTunnelUrl(paths);
}

/** Stops the shared Postgres and Redis. The data stays. False when no container of them exists. */
export async function sharedServicesDown(): Promise<boolean> {
	if (!existsSync(sharedComposeFile())) return false;
	const runtime = runningRuntime();
	if (!runtime) return false;
	const containers = spawnSync(
		runtime,
		[
			'ps',
			'-aq',
			'--filter',
			`label=com.docker.compose.project=${projectName(SHARED_SERVICES_NAME)}`,
		],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
	);
	if (containers.status === 0 && containers.stdout.trim() === '') return false;
	await run(runtime, sharedComposeArgs(['down', '--remove-orphans']));
	return true;
}

/** Whether a container of the project runs. Undefined when no container runtime runs to ask. */
export function projectRunning(envName: string, paths: EnvPaths): boolean | undefined {
	if (!existsSync(paths.compose)) return false;
	const runtime = runningRuntime();
	if (!runtime) return undefined;
	const result = spawnSync(
		runtime,
		['ps', '-q', '--filter', `label=com.docker.compose.project=${projectName(envName)}`],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
	);
	if (result.status !== 0) return undefined;
	return result.stdout.trim().length > 0;
}

/** Removes the containers of a project and keeps its volumes. False when no container runtime runs to do it. */
export function removeProjectContainers(envName: string, paths: EnvPaths): boolean {
	if (!existsSync(paths.compose)) return true;
	const runtime = runningRuntime();
	if (!runtime) return false;
	const result = spawnSync(runtime, composeArgs(envName, paths, ['down', '--remove-orphans']), {
		stdio: 'ignore',
		env: { ...process.env, [TUNNEL_TOKEN_KEY]: '' },
	});
	if (result.status !== 0) return false;
	clearTunnelUrl(paths);
	return true;
}

/** Whether an instance of the environment, also a retired one, has a compose file: it used services. */
function usedServices(paths: EnvPaths): boolean {
	if (existsSync(new EnvPaths(paths.root).compose)) return true;
	const instancesDir = join(paths.root, 'instances');
	return (
		existsSync(instancesDir) &&
		readdirSync(instancesDir).some((id) =>
			existsSync(new EnvPaths(paths.root, join(instancesDir, id)).compose),
		)
	);
}

export interface InstanceVolumes {
	runtime: ContainerRuntime;
	names: string[];
}

/**
 * The volumes of the later instances of an environment, also of instances that
 * rig no longer lists. Throws when the environment used services and they
 * cannot be listed, so a delete does not report success with volumes left.
 */
export function instanceVolumes(envName: string, paths: EnvPaths): InstanceVolumes | undefined {
	if (!usedServices(paths)) return undefined;
	let runtime: ContainerRuntime;
	try {
		runtime = containerRuntime();
	} catch {
		// No runtime is installed, so no volumes are left.
		return undefined;
	}
	assertRuntimeRunning(runtime);
	const prefix = `${projectName(envName)}_`;
	const result = spawnSync(runtime, ['volume', 'ls', '-q', '--filter', `name=${prefix}`], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'ignore'],
	});
	if (result.status !== 0) {
		throw new RigError(
			`Could not list the volumes of ${envName} with ${runtime}.`,
			'Check that the container runtime runs, then try again.',
		);
	}
	// The name filter matches anywhere in the name.
	const names = result.stdout
		.split('\n')
		.map((line) => line.trim())
		.filter((volume) => volume.startsWith(prefix));
	return { runtime, names };
}

export async function removeInstanceVolumes(volumes: InstanceVolumes | undefined): Promise<void> {
	if (!volumes || volumes.names.length === 0) return;
	const listed = spawnSync(volumes.runtime, ['volume', 'ls', '-q'], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'ignore'],
	});
	if (listed.error || listed.status !== 0) {
		throw new RigError(
			`Could not list the volumes with ${volumes.runtime}.`,
			'Check that the container runtime runs, then try again.',
		);
	}
	const existing = new Set(listed.stdout.split('\n').map((line) => line.trim()));
	const names = volumes.names.filter((volume) => existing.has(volume));
	if (names.length > 0) await run(volumes.runtime, ['volume', 'rm', ...names]);
}

/**
 * Removes the dedicated Postgres volume of each instance, which stays after
 * an instance switched to the shared services. Skips a volume that a container uses.
 */
export async function removeDedicatedPostgresVolumes(instanceKeys: string[]): Promise<void> {
	let runtime: ContainerRuntime;
	try {
		runtime = containerRuntime();
	} catch {
		// No runtime is installed, so no volumes are left.
		return;
	}
	assertRuntimeRunning(runtime);
	const listed = spawnSync(runtime, ['volume', 'ls', '-q'], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'ignore'],
	});
	if (listed.error || listed.status !== 0) {
		throw new RigError(
			`Could not list the volumes with ${runtime}.`,
			'Check that the container runtime runs, then try again.',
		);
	}
	const existing = new Set(listed.stdout.split('\n').map((line) => line.trim()));
	// The volume of an environment named like the shared services is theirs.
	for (const key of instanceKeys.filter((key) => key !== SHARED_SERVICES_NAME)) {
		const volume = `${projectName(key)}-pgdata`;
		if (!existing.has(volume)) continue;
		const users = spawnSync(runtime, ['ps', '-aq', '--filter', `volume=${volume}`], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		});
		if (users.status !== 0 || users.stdout.trim() !== '') continue;
		await run(runtime, ['volume', 'rm', volume]);
	}
}

export function servicesStatus(envName: string, topology: Topology): ServiceStatus[] {
	const runtime = runningRuntime();
	if (!runtime) return [];
	return requiredServices(topology)
		.map((service) =>
			inspectService(
				runtime,
				isSharedService(topology, service) ? SHARED_SERVICES_NAME : envName,
				service,
			),
		)
		.filter((status): status is ServiceStatus => status !== undefined);
}

/** Runs a command in a service container with the terminal attached. */
export function execInService(envName: string, service: ServiceName, command: string[]): number {
	const runtime = containerRuntime();
	assertRuntimeRunning(runtime);
	const tty = process.stdin.isTTY ? ['-it'] : ['-i'];
	const result = spawnSync(runtime, ['exec', ...tty, containerName(envName, service), ...command], {
		stdio: 'inherit',
	});
	return result.status ?? 1;
}

/** The URL of the Mailpit UI, where the emails of n8n show. */
export function mailpitUrl(topology: Topology): string {
	return `http://127.0.0.1:${mailpitUiPort(topology)}`;
}

/** Where a service answers: a local port, or the public URL of the tunnel. */
export function serviceAddress(
	topology: Topology,
	paths: EnvPaths,
	service: ServiceName,
	instanceKey = topology.name,
): string {
	if (isSharedService(topology, service)) {
		const prefixes = sharedRedisPrefixes(instanceKey);
		const scope =
			service === 'postgres'
				? `database ${sharedDatabase(instanceKey)}`
				: `key prefixes ${prefixes.bull}, ${prefixes.n8n}`;
		return `127.0.0.1:${hostPort(topology, service)} · shared, ${scope}`;
	}
	if (service === 'mailpit') {
		return `SMTP 127.0.0.1:${servicePort(topology, 'mailpit')} · UI ${mailpitUrl(topology)}`;
	}
	if (service === 'sandbox-api') return codeSandboxUrl(topology);
	if (service === 'sandbox-runner') return 'Docker in Docker, code sandboxes only';
	if (service !== 'tunnel') return `127.0.0.1:${servicePort(topology, service)}`;
	const url = readTunnelUrl(paths, topology);
	return `${url ?? 'no URL yet'} → ${topology.tunnel.target}`;
}
