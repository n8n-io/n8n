import type { StartedTestContainer, StartedNetwork } from 'testcontainers';

import type { EngineMode } from './engine';
import type { PostgresTlsOptions } from './postgres';
import type { RedisAclOptions, RedisTlsOptions } from './redis';
import type { TlsProxyOptions } from './tls-proxy';

/** Hostname that containers use to reach the host machine (Docker Desktop built-in) */
export const EXTERNAL_HOST = 'host.docker.internal';

export const SERVICE_NAMES = [
	'postgres',
	'enginePostgres',
	'redis',
	'redisCluster',
	'mailpit',
	'gitea',
	'keycloak',
	'victoriaLogs',
	'victoriaMetrics',
	'vector',
	'tracing',
	'proxy',
	'mockServer',
	'taskRunner',
	'engineTaskRunner',
	'loadBalancer',
	'cloudflared',
	'kafka',
	'ngrok',
	'mysql',
	'localstack',
	'azurite',
	'vault',
	'kent',
	'gym',
	'postgresExporter',
	'cadvisor',
	'sandbox',
	'npmRegistry',
	'litellm',
] as const;

export type ServiceName = (typeof SERVICE_NAMES)[number];

export interface FileToMount {
	content: string;
	target: string;
}

export interface ServiceMeta {
	/**
	 * Files to mount into n8n containers. Use when n8n needs files that can't
	 * be passed via environment (e.g., NODE_EXTRA_CA_CERTS requires a file path).
	 * See keycloak.ts for usage example.
	 */
	n8nFilesToMount?: FileToMount[];
	/** Pin these hostnames to this service on the stack network. */
	n8nHostnames?: string[];
}

export interface ServiceResult<TMeta = unknown> {
	container: StartedTestContainer;
	meta: TMeta;
}

export interface StartContext {
	config: StackConfig;
	projectName: string;
	mains: number;
	workers: number;
	webhooks: number;
	isQueueMode: boolean;
	usePostgres: boolean;
	needsLoadBalancer: boolean;
	/** When true, services should target host.testcontainers.internal instead of Docker-internal hostnames */
	external: boolean;
	environment: Record<string, string>;
	serviceResults: Partial<Record<ServiceName, ServiceResult>>;
	allocatedPorts: { main?: number; loadBalancer?: number };
	baseUrl?: string;
	registerContainer?(container: StartedTestContainer): void;
	registerPath?(path: string): void;
}

export type LoadBalancerPolicy = 'first' | 'round_robin' | 'random' | 'least_conn' | 'ip_hash';

export interface StackConfig {
	/** Overall startup deadline and n8n readiness timeout override in milliseconds. */
	startupTimeoutMs?: number;
	/** Fail the start as soon as an n8n container exits during startup. Off by default. */
	abortOnContainerExit?: boolean;
	mains?: number;
	workers?: number;
	/** Dedicated `n8n webhook` procs. Forces queue mode when > 0. */
	webhooks?: number;
	postgres?: boolean;
	/**
	 * Opt-in PostgreSQL TLS configuration. Off by default.
	 * Pass `true` to generate an ephemeral private CA and require TLS on TCP connections,
	 * or pass an options object to supply a CA fixture, custom SANs, or `requireTls: false`
	 * (allows plaintext TCP alongside TLS).
	 * Incompatible with `postgres: false`. When `requireTls` is `true` (default), it also installs
	 * a `pg_hba.conf` requiring `hostssl` and is incompatible with `postgresExporter` and with
	 * `engine: 'in-process'` unless you provide `env.N8N_ENGINE_DATABASE_URL`.
	 */
	postgresTls?: boolean | PostgresTlsOptions;
	/**
	 * Opt-in standalone Redis TLS configuration. Off by default.
	 * Pass `true` to generate an ephemeral private CA and listen on TLS only (`--port 0`),
	 * or pass an options object to supply a CA fixture, port, or custom SANs.
	 * Incompatible with `redisCluster`, `keycloak` (both set `NODE_EXTRA_CA_CERTS`), and `external: true`.
	 * On non-queue stacks without `engine: 'container'`, this configures only the Redis cache; enable queue mode to exercise Bull queue connections.
	 */
	redisTls?: boolean | RedisTlsOptions;
	/**
	 * Opt-in standalone Redis ACL authentication configuration. Off by default.
	 * Pass `true` to disable the `default` user and create a named ACL user,
	 * or pass `{ username, password }` for custom credentials.
	 * Incompatible with `redisCluster`.
	 * On non-queue stacks without `engine: 'container'`, this configures only the Redis cache; enable queue mode to exercise Bull queue connections.
	 */
	redisAcl?: boolean | RedisAclOptions;
	/**
	 * Opt-in private-CA HTTPS target (Caddy). Off by default.
	 * Pass `true` to start an HTTPS endpoint signed by an ephemeral private CA (removed on `stack.stop()`),
	 * or pass an options object to reuse a CA fixture or set `mountCaCert: true` to mount the CA into
	 * `/opt/custom-certificates` on n8n containers.
	 * Never sets `NODE_EXTRA_CA_CERTS` or `NODE_TLS_REJECT_UNAUTHORIZED`.
	 */
	tlsProxy?: boolean | TlsProxyOptions;
	/**
	 * Opt-in PEM-encoded CA certificates to mount into `/opt/custom-certificates` on n8n containers.
	 * Off by default. Mounted from an ephemeral container-writable host directory so `c_rehash`
	 * succeeds at startup, and removed automatically on `stack.stop()`.
	 * Incompatible with `external: true`, `files` targeting `/opt/custom-certificates`, and tmpfs mounts that hide `/opt/custom-certificates`.
	 */
	customCaCerts?: readonly string[];
	/**
	 * Runs engine v2. `container` starts a data plane container next to the
	 * main; `in-process` hosts it in the main. Needs Postgres (`postgres: true`
	 * or a service that brings it) and no webhook procs. `in-process` also needs
	 * exactly one main and no workers.
	 */
	engine?: EngineMode;
	/**
	 * With `engine: 'container'`, starts one engine container per role (`api`,
	 * `orchestrator`, `step-worker`) instead of one with every role.
	 */
	splitEngineRoles?: boolean;
	/** Share one temporary storage directory across all n8n containers. */
	sharedStorage?: boolean;
	env?: Record<string, string>;
	/** Remove these keys after the stack merges the n8n environment. */
	unsetEnv?: string[];
	/** Copy these files into each main, worker, and webhook container. */
	files?: FileToMount[];
	projectName?: string;
	resourceQuota?: { memory?: number; cpu?: number };
	workerResourceQuota?: { memory?: number; cpu?: number };
	/** Resource quota for webhook procs. Falls back to `resourceQuota` if omitted. */
	webhookResourceQuota?: { memory?: number; cpu?: number };
	services?: readonly ServiceName[];
	/** When true, services target host machine instead of Docker-internal n8n */
	external?: boolean;
	/** When set, the Docker network uses this exact name instead of a random UUID. */
	networkName?: string;
	/**
	 * Start Caddy and serve n8n under an absolute subpath, such as `/n8n/`.
	 * Use with `n8n-playwright/containers` and relative paths; root-relative requests receive HTTP 404.
	 */
	pathPrefix?: string;
	/**
	 * Caddy upstream-selection policy. Applies when the stack starts Caddy.
	 * Defaults to `'first'` — sticky to main #1, useful for UI debuggability.
	 * Benchmarks should set `'round_robin'` to actually distribute load.
	 */
	lbPolicy?: LoadBalancerPolicy;
	/**
	 * When set, each n8n container collects Node V8 coverage: `NODE_V8_COVERAGE`
	 * is written to a per-container subdir of this host path (bind-mounted), reuse
	 * is disabled, and the stack stops gracefully so the process flushes on exit.
	 * Opt-in capability for the coverage pipeline; off by default.
	 */
	coverageHostDir?: string;
	/**
	 * Override the n8n image for this stack (default: the process-wide
	 * TEST_IMAGE_N8N resolution). `stack.replaceN8N()` can then swap to a
	 * different image on the same data — the upgrade/downgrade cycles.
	 */
	image?: string;
	/**
	 * Host dir bind-mounted as the n8n container's home (`/home/node`), so the
	 * user folder (settings file, sqlite database) outlives the container and
	 * `replaceN8N()` can boot another image on the same data. Single-main
	 * stacks only. Pair with `user` so the files stay owned by the host user.
	 */
	userHomeHostDir?: string;
	/** Run the n8n containers as this uid:gid (e.g. the host user for bind mounts). */
	user?: string;
	/** Container settings for the main, worker, and webhook processes. */
	n8nContainer?: {
		/** Fixed host mappings for the stack network. */
		extraHosts?: Array<{ host: string; ipAddress: string }>;
		/** Make the root filesystem read-only. Incompatible with copied files. */
		readOnlyRootfs?: boolean;
		/** Map from container paths to Docker tmpfs options. Keep copied files outside these paths. */
		tmpfs?: Record<string, string>;
		/** Docker platform, for example `linux/arm64`. Requires a matching local image. */
		platform?: string;
		/** Override the container entrypoint (Docker `Entrypoint`). */
		entrypoint?: string[];
		/** Override the container command (Docker `Cmd`). Worker and webhook roles append their subcommand. */
		command?: string[];
		/** Hard container memory limit in bytes (Docker `HostConfig.Memory`). Overrides `resourceQuota.memory`. */
		memoryBytes?: number;
		/** Total memory plus swap limit in bytes (Docker `HostConfig.MemorySwap`). Requires a memory limit; set equal to memory to disable swap, or `-1` for unlimited swap. */
		memorySwapBytes?: number;
	};
}

export interface Service<TResult extends ServiceResult = ServiceResult> {
	/** @example 'Redis' */
	readonly description: string;
	/** @example ['victoriaLogs'] // vector depends on victoriaLogs */
	readonly dependsOn?: readonly ServiceName[];
	/** @example (ctx) => ctx.isQueueMode // redis auto-starts in queue mode */
	shouldStart?(ctx: StartContext): boolean;
	/** @example (ctx) => ({ taskBrokerUri: `http://${ctx.projectName}-n8n:5679` }) */
	getOptions?(ctx: StartContext): unknown;
	/**
	 * Env for an already-deployed instance of this service, read from the host
	 * environment. Returning a value means the deployment stands in for the
	 * local containers: `start()` is skipped and this env is handed to n8n
	 * instead. Return `undefined` to fall back to the local stack.
	 *
	 * Implementations may probe the deployment before claiming it. They must
	 * resolve, never reject: an unreachable deployment is `undefined` (use the
	 * local stack), not an error that takes the whole stack down with it.
	 *
	 * @example async () => (await reachable()) ? { FOO_URL: process.env.FOO_URL } : undefined
	 */
	hostedEnv?(ctx?: StartContext): Promise<Record<string, string> | undefined>;
	/** Starts container, returns connection details for env() */
	start(
		network: StartedNetwork,
		projectName: string,
		options?: unknown,
		ctx?: StartContext,
	): Promise<TResult>;
	/** @param external When true, returns host-compatible values using mapped ports (for local dev) */
	env?(result: TResult, external?: boolean): Record<string, string>;
	/** @param external When true, returns host-compatible values using mapped ports (for local dev) */
	extraEnv?(result: TResult, external?: boolean): Record<string, string>;
	/** Verifies service is reachable from inside n8n containers */
	verifyFromN8n?(result: TResult, n8nContainers: StartedTestContainer[]): Promise<void>;
}

export interface HelperContext {
	containers: StartedTestContainer[];
	findContainer(pattern: RegExp): StartedTestContainer | undefined;
	serviceResults: Partial<Record<ServiceName, ServiceResult>>;
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ServiceHelpers {}

export type HelperFactory<T> = (ctx: HelperContext) => T;

export type HelperFactories = {
	[K in keyof ServiceHelpers]: HelperFactory<ServiceHelpers[K]>;
};
