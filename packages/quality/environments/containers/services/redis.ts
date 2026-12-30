import { RedisContainer } from '@testcontainers/redis';
import type { StartedNetwork, StartedTestContainer } from 'testcontainers';
import { GenericContainer, Wait } from 'testcontainers';

import {
	certFingerprint,
	createPrivateCa,
	normalizeSubjectAltNames,
	type PrivateCaFixture,
} from '../helpers/tls-certs';
import { createSilentLogConsumer } from '../helpers/utils';
import { TEST_CONTAINER_IMAGES } from '../test-containers';
import type { FileToMount, HelperContext, Service, ServiceResult, StartContext } from './types';

const HOSTNAME = 'redis';
const DEFAULT_REDIS_PORT = 6379;
const MAX_PORT = 65535;
const REDIS_TLS_DIR = '/etc/redis/tls';
const REDIS_TLS_CERT_PATH = `${REDIS_TLS_DIR}/server.crt`;
const REDIS_TLS_KEY_PATH = `${REDIS_TLS_DIR}/server.key`;
const REDIS_TLS_CA_PATH = `${REDIS_TLS_DIR}/ca.crt`;
const REDIS_ACL_FILE_PATH = '/etc/redis/users.acl';

export const DEFAULT_REDIS_TLS_PORT = 6380;
export const DEFAULT_REDIS_TLS_SANS = ['DNS:redis', 'DNS:localhost', 'IP:127.0.0.1'] as const;
export const DEFAULT_REDIS_ACL_USERNAME = 'n8n_acl';
export const DEFAULT_REDIS_ACL_PASSWORD = 'n8n_acl_test_password';

const ACL_USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const ACL_PASSWORD_PATTERN = /^[^\s"'\\]+$/;

function hasControlCharacter(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

export interface RedisTlsOptions {
	/**
	 * Existing private CA fixture to reuse or issue the `redis` server leaf certificate from.
	 * When omitted, an ephemeral CA is created and removed automatically on `stack.stop()`.
	 */
	ca?: PrivateCaFixture;
	/**
	 * Subject Alternative Names for the Redis server certificate.
	 * Replaces the default list `['DNS:redis', 'DNS:localhost', 'IP:127.0.0.1']`.
	 * Include `'DNS:redis'` unless you intentionally test a hostname mismatch or SNI override.
	 */
	subjectAltNames?: readonly string[];
	/**
	 * Internal Redis TLS port. Plaintext TCP is disabled (`--port 0`).
	 * Defaults to `6380`.
	 */
	port?: number;
}

export interface ResolvedRedisTlsOptions {
	ca?: PrivateCaFixture;
	subjectAltNames: readonly string[];
	hasExplicitSubjectAltNames: boolean;
	port: number;
}

export interface RedisAclOptions {
	/** ACL username. Cannot be `'default'`. Defaults to `'n8n_acl'`. */
	username?: string;
	/** ACL password. Defaults to `'n8n_acl_test_password'`. */
	password?: string;
}

export interface ResolvedRedisAclOptions {
	username: string;
	password: string;
}

export interface RedisStartOptions {
	tls?: ResolvedRedisTlsOptions;
	acl?: ResolvedRedisAclOptions;
}

export interface RedisTlsMeta {
	port: number;
	caCertFile: string;
	caCertPem: string;
	serverCertFile: string;
	serverKeyFile: string;
	n8nCaCertPath: string;
	containerCaCertPath: string;
	subjectAltNames: readonly string[];
}

export interface RedisAclMeta {
	username: string;
	password: string;
}

export interface RedisMeta {
	host: string;
	port: number;
	tls?: RedisTlsMeta;
	acl?: RedisAclMeta;
	n8nFilesToMount?: FileToMount[];
}

export interface RedisClientInfo {
	id: string;
	addr: string;
	laddr?: string;
	localPort?: number;
	name: string;
	user: string;
	cmd: string;
	flags: string;
	fields: Record<string, string>;
}

export type RedisResult = ServiceResult<RedisMeta>;

function validatePort(port: number, label: string): number {
	if (!Number.isInteger(port) || port <= 0 || port > MAX_PORT) {
		throw new Error(`Invalid ${label}: ${String(port)} (expected integer 1..${MAX_PORT})`);
	}
	return port;
}

function sameSubjectAltNames(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value) => b.includes(value));
}

/** Validate and normalize the opt-in `redisTls` stack option. Returns `undefined` when off. */
export function resolveRedisTlsOptions(
	option: boolean | RedisTlsOptions | undefined,
): ResolvedRedisTlsOptions | undefined {
	if (!option) return undefined;

	if (option === true) {
		return {
			subjectAltNames: [...DEFAULT_REDIS_TLS_SANS],
			hasExplicitSubjectAltNames: false,
			port: DEFAULT_REDIS_TLS_PORT,
		};
	}

	const port = validatePort(option.port ?? DEFAULT_REDIS_TLS_PORT, 'Redis TLS port');
	const hasExplicitSubjectAltNames = option.subjectAltNames !== undefined;
	const subjectAltNames = hasExplicitSubjectAltNames
		? normalizeSubjectAltNames(option.subjectAltNames!)
		: [...DEFAULT_REDIS_TLS_SANS];

	const existingLeaf = option.ca?.leaves[HOSTNAME];
	if (
		existingLeaf &&
		hasExplicitSubjectAltNames &&
		!sameSubjectAltNames(existingLeaf.subjectAltNames, subjectAltNames)
	) {
		throw new Error(
			`Provided CA already has a "${HOSTNAME}" leaf certificate with SANs [${existingLeaf.subjectAltNames.join(', ')}], which conflicts with requested SANs [${subjectAltNames.join(', ')}]`,
		);
	}

	return {
		ca: option.ca,
		subjectAltNames: existingLeaf ? existingLeaf.subjectAltNames : subjectAltNames,
		hasExplicitSubjectAltNames,
		port,
	};
}

/** Validate and normalize the opt-in `redisAcl` stack option. Returns `undefined` when off. */
export function resolveRedisAclOptions(
	option: boolean | RedisAclOptions | undefined,
): ResolvedRedisAclOptions | undefined {
	if (!option) return undefined;

	if (option === true) {
		return {
			username: DEFAULT_REDIS_ACL_USERNAME,
			password: DEFAULT_REDIS_ACL_PASSWORD,
		};
	}

	const username = option.username ?? DEFAULT_REDIS_ACL_USERNAME;
	const password = option.password ?? DEFAULT_REDIS_ACL_PASSWORD;

	if (!ACL_USERNAME_PATTERN.test(username) || username === 'default') {
		throw new Error(
			`Invalid Redis ACL username "${username}": use alphanumeric characters, ".", "_", or "-" and do not use "default"`,
		);
	}

	if (!ACL_PASSWORD_PATTERN.test(password) || hasControlCharacter(password)) {
		throw new Error(
			'Invalid Redis ACL password: must be non-empty without whitespace, quotes, backslashes, or control characters',
		);
	}

	return { username, password };
}

/**
 * Build a Redis ACL file that disables the `default` user and enables one
 * named user with full command, keyspace, and Pub/Sub channel permissions.
 */
export function buildRedisAclFile(acl: ResolvedRedisAclOptions): string {
	const validated = resolveRedisAclOptions(acl)!;
	return [
		'user default off',
		`user ${validated.username} on >${validated.password} ~* &* +@all`,
		'',
	].join('\n');
}

/** Build `redis-server` arguments for TLS and/or ACL standalone Redis containers. */
export function buildRedisServerCommand(
	options: {
		tls?: { port: number; certFile?: string; keyFile?: string; caCertFile?: string };
		aclFile?: string;
	} = {},
): string[] {
	const command = ['redis-server'];

	if (options.tls) {
		const tlsPort = validatePort(options.tls.port, 'Redis TLS port');
		command.push(
			'--port',
			'0',
			'--tls-port',
			String(tlsPort),
			'--tls-cert-file',
			options.tls.certFile ?? REDIS_TLS_CERT_PATH,
			'--tls-key-file',
			options.tls.keyFile ?? REDIS_TLS_KEY_PATH,
			'--tls-ca-cert-file',
			options.tls.caCertFile ?? REDIS_TLS_CA_PATH,
			'--tls-auth-clients',
			'no',
		);
	}

	if (options.aclFile) {
		command.push('--aclfile', options.aclFile);
	}

	return command;
}

/** Build a deterministic per-CA container path for mounting the Redis CA into n8n containers. */
export function buildRedisN8nCaPath(caCertPem: string): string {
	return `/tmp/redis-ca-${certFingerprint(caCertPem)}.crt`;
}

/** Build the Docker container name, using a distinct suffix when TLS/ACL disables container reuse. */
export function buildRedisContainerName(
	projectName: string,
	options: { tls?: boolean; acl?: boolean } = {},
): string {
	const suffixes: string[] = [];
	if (options.tls) suffixes.push('tls');
	if (options.acl) suffixes.push('acl');
	return suffixes.length > 0
		? `${projectName}-${HOSTNAME}-${suffixes.join('-')}`
		: `${projectName}-${HOSTNAME}`;
}

function selectRedisCliTlsHost(subjectAltNames: readonly string[]): string {
	if (subjectAltNames.includes('IP:127.0.0.1')) return '127.0.0.1';
	if (subjectAltNames.includes('DNS:localhost')) return 'localhost';
	return HOSTNAME;
}

/** Build `redis-cli` command arguments honoring the container's TLS and ACL settings. */
export function buildRedisCliArgs(
	meta: Pick<RedisMeta, 'port' | 'tls' | 'acl'>,
	commandArgs: readonly string[],
): string[] {
	const args = ['redis-cli'];

	if (meta.tls) {
		args.push(
			'-h',
			selectRedisCliTlsHost(meta.tls.subjectAltNames),
			'-p',
			String(meta.tls.port),
			'--tls',
			'--cacert',
			meta.tls.containerCaCertPath,
		);
	} else if (meta.port !== DEFAULT_REDIS_PORT) {
		args.push('-p', String(meta.port));
	}

	if (meta.acl) {
		args.push('--user', meta.acl.username, '-a', meta.acl.password, '--no-auth-warning');
	}

	args.push(...commandArgs);
	return args;
}

function parseEndpointPort(endpoint: string | undefined): number | undefined {
	if (!endpoint) return undefined;
	const match = /(?:\[[^\]]+\]|[^:\s]+):(\d+)$/.exec(endpoint);
	if (!match) return undefined;
	const port = Number.parseInt(match[1], 10);
	return port > 0 && port <= MAX_PORT ? port : undefined;
}

/** Parse Redis `CLIENT LIST` text output into structured client entries. */
export function parseRedisClientList(raw: string): RedisClientInfo[] {
	const clients: RedisClientInfo[] = [];

	for (const rawLine of raw.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;

		const fields: Record<string, string> = {};
		for (const token of line.split(/\s+/)) {
			const separator = token.indexOf('=');
			if (separator <= 0) continue;
			const key = token.slice(0, separator);
			const value = token.slice(separator + 1);
			fields[key] = value;
		}

		if (!fields.id) continue;

		clients.push({
			id: fields.id,
			addr: fields.addr ?? '',
			laddr: fields.laddr,
			localPort: parseEndpointPort(fields.laddr),
			name: fields.name ?? '',
			user: fields.user ?? '',
			cmd: fields.cmd ?? '',
			flags: fields.flags ?? '',
			fields,
		});
	}

	return clients;
}

export const redis: Service<RedisResult> = {
	description: 'Redis',
	// A remote data plane carries execution responses to the main over Redis.
	// Stay off when the stack explicitly requests Redis Cluster instead.
	shouldStart: (ctx) =>
		!ctx.config.services?.includes('redisCluster') &&
		(ctx.isQueueMode ||
			ctx.config.engine === 'container' ||
			Boolean(ctx.config.redisTls) ||
			Boolean(ctx.config.redisAcl)),

	getOptions(ctx): RedisStartOptions {
		return {
			tls: resolveRedisTlsOptions(ctx.config.redisTls),
			acl: resolveRedisAclOptions(ctx.config.redisAcl),
		};
	},

	async start(
		network: StartedNetwork,
		projectName: string,
		options?: unknown,
		ctx?: StartContext,
	): Promise<RedisResult> {
		const { tls: tlsOptions, acl: aclOptions } = (options as RedisStartOptions | undefined) ?? {};
		const { consumer, throwWithLogs } = createSilentLogConsumer();

		if (!tlsOptions && !aclOptions) {
			const builder = new RedisContainer(TEST_CONTAINER_IMAGES.redis)
				.withNetwork(network)
				.withNetworkAliases(HOSTNAME)
				.withLabels({
					'com.docker.compose.project': projectName,
					'com.docker.compose.service': HOSTNAME,
				})
				.withName(`${projectName}-${HOSTNAME}`)
				.withReuse()
				.withLogConsumer(consumer);

			try {
				const container = await builder.start();
				ctx?.registerContainer?.(container);
				return {
					container,
					meta: {
						host: HOSTNAME,
						port: DEFAULT_REDIS_PORT,
					},
				};
			} catch (error: unknown) {
				return throwWithLogs(error);
			}
		}

		let ownedCa: PrivateCaFixture | undefined;

		try {
			const port = tlsOptions ? tlsOptions.port : DEFAULT_REDIS_PORT;
			const builder = new GenericContainer(TEST_CONTAINER_IMAGES.redis)
				.withNetwork(network)
				.withNetworkAliases(HOSTNAME)
				.withExposedPorts(port)
				.withCommand(
					buildRedisServerCommand({
						tls: tlsOptions ? { port: tlsOptions.port } : undefined,
						aclFile: aclOptions ? REDIS_ACL_FILE_PATH : undefined,
					}),
				)
				.withWaitStrategy(
					Wait.forAll([
						Wait.forListeningPorts(),
						Wait.forLogMessage(/Ready to accept connections/),
					]).withStartupTimeout(60_000),
				)
				.withLabels({
					'com.docker.compose.project': projectName,
					'com.docker.compose.service': HOSTNAME,
				})
				.withName(
					buildRedisContainerName(projectName, {
						tls: Boolean(tlsOptions),
						acl: Boolean(aclOptions),
					}),
				)
				.withLogConsumer(consumer);

			let tlsMeta: RedisTlsMeta | undefined;
			let n8nFilesToMount: FileToMount[] | undefined;

			if (tlsOptions) {
				const ca =
					tlsOptions.ca ??
					createPrivateCa({
						tempDirPrefix: `${projectName}-redis-tls-`,
						leaves: { [HOSTNAME]: tlsOptions.subjectAltNames },
					});
				if (!tlsOptions.ca) {
					ownedCa = ca;
					ctx?.registerPath?.(ca.dir);
				}

				const leaf = ca.leaves[HOSTNAME] ?? ca.issueLeaf(HOSTNAME, tlsOptions.subjectAltNames);
				const n8nCaCertPath = buildRedisN8nCaPath(ca.caCertPem);

				builder.withCopyFilesToContainer([
					{ source: leaf.certFile, target: REDIS_TLS_CERT_PATH, mode: 0o644 },
					{ source: leaf.keyFile, target: REDIS_TLS_KEY_PATH, mode: 0o644 },
					{ source: ca.caCertFile, target: REDIS_TLS_CA_PATH, mode: 0o644 },
				]);

				tlsMeta = {
					port: tlsOptions.port,
					caCertFile: ca.caCertFile,
					caCertPem: ca.caCertPem,
					serverCertFile: leaf.certFile,
					serverKeyFile: leaf.keyFile,
					n8nCaCertPath,
					containerCaCertPath: REDIS_TLS_CA_PATH,
					subjectAltNames: leaf.subjectAltNames,
				};
				n8nFilesToMount = [{ content: ca.caCertPem, target: n8nCaCertPath }];
			}

			if (aclOptions) {
				builder.withCopyContentToContainer([
					{
						content: buildRedisAclFile(aclOptions),
						target: REDIS_ACL_FILE_PATH,
						mode: 0o644,
					},
				]);
			}

			const container = await builder.start();
			ctx?.registerContainer?.(container);

			return {
				container,
				meta: {
					host: HOSTNAME,
					port,
					...(tlsMeta ? { tls: tlsMeta } : {}),
					...(aclOptions ? { acl: aclOptions } : {}),
					...(n8nFilesToMount ? { n8nFilesToMount } : {}),
				},
			};
		} catch (error: unknown) {
			if (ownedCa && !ctx?.registerPath) {
				ownedCa.cleanup();
			}
			return throwWithLogs(error);
		}
	},

	env(result: RedisResult, external?: boolean): Record<string, string> {
		const host = external ? result.container.getHost() : HOSTNAME;
		const port = external
			? String(result.container.getMappedPort(result.meta.port))
			: String(result.meta.port);

		const env: Record<string, string> = {
			// In container mode, EXECUTIONS_MODE is set by the stack based on worker count.
			// In external/local mode, redis implies the user wants queue mode.
			...(external ? { EXECUTIONS_MODE: 'queue' } : {}),
			QUEUE_BULL_REDIS_HOST: host,
			QUEUE_BULL_REDIS_PORT: port,
			N8N_CACHE_ENABLED: 'true',
			N8N_CACHE_BACKEND: 'redis',
			N8N_CACHE_REDIS_HOST: host,
			N8N_CACHE_REDIS_PORT: port,
		};

		if (result.meta.tls) {
			env.QUEUE_BULL_REDIS_TLS = 'true';
			if (!external) {
				env.NODE_EXTRA_CA_CERTS = result.meta.tls.n8nCaCertPath;
			}
		}

		if (result.meta.acl) {
			env.QUEUE_BULL_REDIS_USERNAME = result.meta.acl.username;
			env.QUEUE_BULL_REDIS_PASSWORD = result.meta.acl.password;
		}

		return env;
	},
};

/** Runs Redis introspection commands via `redis-cli` inside the container, honoring TLS and ACL. */
export class RedisHelper {
	constructor(
		private readonly container: StartedTestContainer,
		readonly meta: RedisMeta,
	) {}

	/** Execute a `redis-cli` command inside the container and return stdout. */
	async execCli(args: readonly string[]): Promise<string> {
		const cliArgs = buildRedisCliArgs(this.meta, args);
		const result = await this.container.exec(cliArgs);
		if (result.exitCode !== 0) {
			throw new Error(`redis-cli ${args.join(' ')} failed (${result.exitCode}): ${result.output}`);
		}
		return result.stdout || result.output;
	}

	/** Query `CLIENT LIST` and return parsed client connection records. */
	async clientList(): Promise<RedisClientInfo[]> {
		const output = await this.execCli(['CLIENT', 'LIST']);
		return parseRedisClientList(output);
	}
}

export function createRedisHelper(ctx: HelperContext): RedisHelper {
	const result = ctx.serviceResults.redis as RedisResult | undefined;
	if (!result) {
		throw new Error('Redis service not found in context');
	}
	return new RedisHelper(result.container, result.meta);
}

declare module './types' {
	interface ServiceHelpers {
		redis: RedisHelper;
	}
}
