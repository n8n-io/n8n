import { EventEmitter, once } from 'node:events';
import { chmodSync, createReadStream, mkdirSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { PortWithOptionalBinding, StartedNetwork, StartedTestContainer } from 'testcontainers';
import { GenericContainer, getContainerRuntimeClient } from 'testcontainers';

import { DockerImageNotFoundError } from '../docker-image-not-found-error';
import { CUSTOM_CERTIFICATES_CONTAINER_DIR, prepareCustomCaDir } from '../helpers/tls-certs';
import {
	createElapsedLogger,
	createReadinessProbe,
	createSilentLogConsumer,
} from '../helpers/utils';
import { N8nImagePullPolicy } from '../n8n-image-pull-policy';
import type { StartupDeadline } from '../startup-deadline';
import { TEST_CONTAINER_IMAGES } from '../test-containers';
import {
	applyEngineEnv,
	applySharedStorageEnv,
	ENGINE_PORT,
	ENGINE_SHARED_STORAGE_PATH,
	engineContainerEnv,
	engineContainers,
	type EngineMode,
} from './engine';
import type { FileToMount, StackConfig } from './types';

const N8N_IMAGE = TEST_CONTAINER_IMAGES.n8n;

// In-container path that NODE_V8_COVERAGE writes to when coverage collection is
// enabled (via StackConfig.coverageHostDir); bind-mounted to a host subdir.
const CONTAINER_COVERAGE_DIR = '/cov';
// Must match N8N_PORT / QUEUE_HEALTH_CHECK_PORT defaults.
const N8N_READINESS_PORT = 5678;
const N8N_STARTUP_TIMEOUT_MS = 60_000;
// withReadTimeout doubles as the poll interval (testcontainers IntervalRetry); the
// default 1000ms leaves up to a second of stale-poll latency after the process is ready.
const N8N_READ_TIMEOUT_MS = 250;

export interface N8NStartupDiagnostics {
	attemptId?: string;
	logs: Record<string, string>;
	readinessPayloads: Record<string, string | null>;
}

export class N8NStartupError extends Error {
	readonly diagnostics: N8NStartupDiagnostics;

	constructor(message: string, diagnostics: N8NStartupDiagnostics, cause?: unknown) {
		super(message);
		this.name = 'N8NStartupError';
		this.diagnostics = diagnostics;
		if (cause !== undefined) {
			(this as Error & { cause?: unknown }).cause = cause;
		}
	}
}

const BASE_ENV: Record<string, string> = {
	N8N_LOG_LEVEL: 'debug',
	N8N_ENCRYPTION_KEY: process.env.N8N_ENCRYPTION_KEY ?? 'test-encryption-key',
	E2E_TESTS: 'false',
	QUEUE_HEALTH_CHECK_ACTIVE: 'true',
	N8N_DIAGNOSTICS_ENABLED: 'false',
	N8N_METRICS: 'true',
	NODE_ENV: 'development',
	N8N_DYNAMIC_BANNERS_ENABLED: 'false',
	N8N_LICENSE_TENANT_ID: process.env.N8N_LICENSE_TENANT_ID ?? '1001',
	N8N_LICENSE_ACTIVATION_KEY: process.env.N8N_LICENSE_ACTIVATION_KEY ?? '',
	N8N_LICENSE_CERT: process.env.N8N_LICENSE_CERT ?? '',
	N8N_RUNNERS_MODE: 'external',
	N8N_RUNNERS_AUTH_TOKEN: 'test',
	N8N_RUNNERS_BROKER_LISTEN_ADDRESS: '0.0.0.0',
	// Expose V8 garbage collector for memory profiling in performance tests
	NODE_OPTIONS: '--expose-gc',
};

export interface N8NInstancesOptions {
	attemptId?: string;
	sqliteTemplate?: string;
	mains: number;
	workers: number;
	/** Dedicated `n8n webhook` procs. Forces queue mode when > 0. */
	webhooks?: number;
	projectName: string;
	network: StartedNetwork;
	serviceEnvironment: Record<string, string>;
	userEnvironment?: Record<string, string>;
	unsetEnv?: string[];
	usePostgres: boolean;
	engine?: EngineMode;
	/** One engine container per role. `container` engine mode only. */
	splitEngineRoles?: boolean;
	engineAuthSecret?: string;
	/** Per-plane TLS files from `createEngineTlsFiles`. `container` engine mode only. */
	engineTlsFiles?: Record<'main' | 'engine', FileToMount[]>;
	/**
	 * In `container` engine mode, do not start the engine containers: those from
	 * an earlier call are still running. `replaceN8N` sets this when it swaps the main.
	 */
	reuseEngine?: boolean;
	baseUrl?: string;
	allocatedPort?: number;
	resourceQuota?: { memory?: number; cpu?: number };
	workerResourceQuota?: { memory?: number; cpu?: number };
	/** Resource quota for webhook procs. Falls back to `resourceQuota` if omitted. */
	webhookResourceQuota?: { memory?: number; cpu?: number };
	filesToMount?: FileToMount[];
	stackFiles?: FileToMount[];
	coverageHostDir?: string;
	registerContainer?: (container: StartedTestContainer) => void;
	startupDeadline: StartupDeadline;
	/**
	 * Override the n8n image for these instances (default: the process-wide
	 * TEST_IMAGE_N8N resolution). Lets one process boot different releases in
	 * sequence — the upgrade/downgrade cycles swap images over the same data.
	 */
	image?: string;
	/**
	 * Host dir bind-mounted as the container's home (`/home/node`), so the
	 * user folder (settings file, sqlite database) outlives the container and
	 * a different image can boot on the same data. Disables container reuse.
	 * Pair with `user` so the files stay owned by the host user.
	 */
	userHomeHostDir?: string;
	/**
	 * Host directory to bind-mount at the same storage path in every container.
	 * Disables container reuse.
	 */
	binaryDataHostDir?: string;
	/**
	 * Host root directory for per-container `/opt/custom-certificates` mounts.
	 * Disables container reuse.
	 */
	customCertificatesHostDir?: string;
	/** Validated PEM certificates to place inside each container's `/opt/custom-certificates`. */
	customCaCerts?: readonly string[];
	/** Run the container as this uid:gid (e.g. the host user for bind mounts). */
	user?: string;
	n8nContainer?: StackConfig['n8nContainer'];
	/** Readiness timeout override; an old release migrating a fresh DB can exceed the default. */
	startupTimeoutMs?: number;
	/** Abort HTTP readiness polling immediately if the container exits during startup. Off by default. */
	abortOnContainerExit?: boolean;
	/** Disable Testcontainers container reuse for these instances. Off by default. */
	disableReuse?: boolean;
}

export interface N8NInstancesResult {
	containers: StartedTestContainer[];
	environment: Record<string, string>;
	diagnostics: N8NStartupDiagnostics;
}

interface ComputedEnvironment {
	/** Env of the mains, webhooks and workers. */
	environment: Record<string, string>;
	/** Env of the engine container. Set only in `container` engine mode. */
	engineEnvironment?: Record<string, string>;
}

function computeEnvironment(options: N8NInstancesOptions): ComputedEnvironment {
	const {
		mains,
		workers,
		webhooks = 0,
		usePostgres,
		engine,
		baseUrl,
		engineAuthSecret,
		projectName,
		serviceEnvironment,
		userEnvironment = {},
		binaryDataHostDir,
		unsetEnv = [],
	} = options;

	const isQueueMode = mains > 1 || workers > 0 || webhooks > 0;

	const env: Record<string, string> = {
		...BASE_ENV,
		...serviceEnvironment,
		...userEnvironment,
	};

	if (!usePostgres) {
		env.DB_TYPE = 'sqlite';
	}
	// Before `applyEngineEnv`: it removes the dedicated engine URL from the main.
	const engineEnvironment =
		engine === 'container'
			? engineContainerEnv(env, { projectName, mains, authSecret: engineAuthSecret ?? '' })
			: undefined;

	applyEngineEnv(env, {
		engine,
		authSecret: engineAuthSecret,
		mains,
		workers,
		webhooks,
		projectName,
	});

	if (binaryDataHostDir && engine !== 'container') {
		applySharedStorageEnv(env, env.N8N_DEFAULT_BINARY_DATA_MODE);
	}

	if (isQueueMode) {
		env.EXECUTIONS_MODE = 'queue';

		if (mains > 1) {
			if (!process.env.N8N_LICENSE_ACTIVATION_KEY && !process.env.N8N_LICENSE_CERT) {
				throw new Error(
					'N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT is required for multi-main instances',
				);
			}
			env.N8N_MULTI_MAIN_SETUP_ENABLED = 'true';
		}
	}

	if (mains === 1 && baseUrl && !serviceEnvironment.WEBHOOK_URL && !userEnvironment.WEBHOOK_URL) {
		env.WEBHOOK_URL = baseUrl;
		env.N8N_PORT = '5678';
	}

	if (engineEnvironment && env.WEBHOOK_URL) {
		// The engine builds the same webhook URLs the main hands to nodes.
		engineEnvironment.WEBHOOK_URL = env.WEBHOOK_URL;
	}

	for (const key of unsetEnv) {
		delete env[key];
		if (engineEnvironment) delete engineEnvironment[key];
	}

	return { environment: env, engineEnvironment };
}

export type N8nInstanceRole = 'main' | 'webhook' | 'worker' | 'engine';
export type N8nProtocol = 'http' | 'https';

export interface ResolvedN8nNativeHttps {
	/** Effective protocol n8n listens on for main and webhook traffic. */
	protocol: N8nProtocol;
	/** True only when `N8N_PROTOCOL=https` and both `N8N_SSL_KEY` and `N8N_SSL_CERT` are set. */
	nativeHttps: boolean;
	sslKey?: string;
	sslCert?: string;
}

export interface N8nReadinessProbeConfig {
	path: string;
	port: number;
	tls: boolean;
}

/**
 * Determine whether n8n serves native HTTPS based on its effective environment.
 * Matches `AbstractServer.init()`, which enables `https.createServer` only when
 * `N8N_PROTOCOL=https` and both `N8N_SSL_KEY` and `N8N_SSL_CERT` are configured.
 */
export function resolveN8nNativeHttps(
	env: Readonly<Record<string, string | undefined>> = {},
	unsetEnv: readonly string[] = [],
): ResolvedN8nNativeHttps {
	const unset = new Set(unsetEnv);
	const readRaw = (key: string): string | undefined => (unset.has(key) ? undefined : env[key]);
	const readPath = (key: string): string | undefined => {
		const value = readRaw(key);
		if (value === undefined) return undefined;
		const trimmed = value.trim();
		return trimmed.length > 0 ? trimmed : undefined;
	};

	const rawProtocol = readRaw('N8N_PROTOCOL');
	if (
		rawProtocol !== undefined &&
		rawProtocol !== '' &&
		rawProtocol !== 'http' &&
		rawProtocol !== 'https'
	) {
		throw new Error(`Invalid N8N_PROTOCOL "${rawProtocol}": expected "http" or "https"`);
	}

	const sslKey = readPath('N8N_SSL_KEY');
	const sslCert = readPath('N8N_SSL_CERT');

	if (rawProtocol === 'https' && Boolean(sslKey) !== Boolean(sslCert)) {
		throw new Error(
			'Native HTTPS requires both N8N_SSL_KEY and N8N_SSL_CERT when N8N_PROTOCOL=https',
		);
	}

	const nativeHttps = rawProtocol === 'https' && Boolean(sslKey) && Boolean(sslCert);
	return {
		protocol: nativeHttps ? 'https' : 'http',
		nativeHttps,
		...(nativeHttps ? { sslKey, sslCert } : {}),
	};
}

/** Resolve the health-check path, port, and TLS mode for an n8n container role. */
export function resolveN8nReadinessProbe(
	role: N8nInstanceRole,
	env: Readonly<Record<string, string | undefined>> = {},
	unsetEnv: readonly string[] = [],
): N8nReadinessProbeConfig {
	// The engine serves no REST API; its health route lives on the engine port over TLS.
	if (role === 'engine') {
		return { path: '/healthz', port: ENGINE_PORT, tls: true };
	}

	const { nativeHttps } = resolveN8nNativeHttps(env, unsetEnv);
	// WorkerServer always binds plain HTTP; only AbstractServer (main and webhook) serves HTTPS.
	const tls = role === 'worker' ? false : nativeHttps;
	return { path: '/healthz/readiness', port: N8N_READINESS_PORT, tls };
}

/** Build an n8n URL from a resolved protocol, host, and port. */
export function buildN8nUrl(protocol: N8nProtocol, host: string, port: number): string {
	return `${protocol}://${host}:${port}`;
}

type InstanceRole = N8nInstanceRole;

interface InstanceConfig {
	name: string;
	role: InstanceRole;
	instanceNumber: number;
	networkAlias?: string;
	hostPort?: number;
	command?: string[];
}

interface SharedConfig {
	sqliteTemplate?: string;
	projectName: string;
	environment: Record<string, string>;
	network: StartedNetwork;
	resourceQuota?: { memory?: number; cpu?: number };
	filesToMount?: FileToMount[];
	stackFiles?: FileToMount[];
	coverageHostDir?: string;
	registerContainer?: (container: StartedTestContainer) => void;
	startupDeadline: StartupDeadline;
	image?: string;
	userHomeHostDir?: string;
	binaryDataHostDir?: string;
	customCertificatesHostDir?: string;
	customCaCerts?: readonly string[];
	user?: string;
	n8nContainer?: StackConfig['n8nContainer'];
	startupTimeoutMs?: number;
	abortOnContainerExit?: boolean;
	disableReuse?: boolean;
}

interface ContainerStartResult {
	container: StartedTestContainer;
	getLogs: () => string;
	getLastReadinessBody: () => string | null;
}

const SERVICE_LABEL: Record<InstanceRole, string> = {
	main: 'n8n-main',
	webhook: 'n8n-webhook',
	worker: 'n8n-worker',
	engine: 'n8n-engine',
};

class N8NContainer extends GenericContainer {
	withReadOnlyRootfs(readOnly: boolean): this {
		this.hostConfig.ReadonlyRootfs = readOnly;
		return this;
	}

	withMemoryBytes(memoryBytes: number): this {
		this.hostConfig.Memory = memoryBytes;
		return this;
	}

	withMemorySwapBytes(memorySwapBytes: number): this {
		this.hostConfig.MemorySwap = memorySwapBytes;
		return this;
	}

	override async start(): Promise<StartedTestContainer> {
		const { platform } = this.createOpts;
		if (platform) {
			// Testcontainers pulls missing images. A platform-specific pull can change a shared tag.
			const { image } = await getContainerRuntimeClient();
			if (!(await image.exists(this.imageName))) {
				throw new Error(
					`Docker image '${this.imageName.string}' must be present locally for n8nContainer.platform '${platform}'. ` +
						'Build or pull a platform-specific image and set the stack image to that reference.',
				);
			}
		}
		return await super.start();
	}
}

function isAtOrBelow(path: string, directory: string): boolean {
	const relative = posix.relative(directory, path);
	return relative !== '..' && !relative.startsWith('../');
}

function resolveRunAlias(path: string): string {
	// n8n images link /var/run to /run.
	return path.replace(/^\/var\/run(?=\/|$)/, '/run');
}

function resolveContainerCommand(role: InstanceRole, command?: string[]): string[] | undefined {
	const roleSubcommand = role === 'main' ? undefined : role;
	if (command === undefined) {
		return roleSubcommand ? [roleSubcommand] : undefined;
	}
	return roleSubcommand ? [...command, roleSubcommand] : [...command];
}

export interface ResolvedContainerMemoryLimits {
	memoryBytes?: number;
	memorySwapBytes?: number;
}

export function resolveContainerMemoryLimits(
	containerName: string,
	options: {
		memoryBytes?: number;
		memorySwapBytes?: number;
		resourceQuotaMemoryGb?: number;
	},
): ResolvedContainerMemoryLimits {
	const { memoryBytes, memorySwapBytes, resourceQuotaMemoryGb } = options;

	if (memoryBytes !== undefined && (!Number.isSafeInteger(memoryBytes) || memoryBytes <= 0)) {
		throw new Error(
			`Container "${containerName}" requires n8nContainer.memoryBytes to be a positive integer, got ${memoryBytes}.`,
		);
	}

	if (
		memorySwapBytes !== undefined &&
		memorySwapBytes !== -1 &&
		(!Number.isSafeInteger(memorySwapBytes) || memorySwapBytes <= 0)
	) {
		throw new Error(
			`Container "${containerName}" requires n8nContainer.memorySwapBytes to be a positive integer or -1, got ${memorySwapBytes}.`,
		);
	}

	const effectiveMemoryBytes =
		memoryBytes ??
		(resourceQuotaMemoryGb !== undefined
			? Math.ceil(resourceQuotaMemoryGb * 1024 ** 3)
			: undefined);

	if (memorySwapBytes !== undefined) {
		if (effectiveMemoryBytes === undefined) {
			throw new Error(
				`Container "${containerName}" cannot set n8nContainer.memorySwapBytes without n8nContainer.memoryBytes or resourceQuota.memory.`,
			);
		}
		if (memorySwapBytes !== -1 && memorySwapBytes < effectiveMemoryBytes) {
			throw new Error(
				`Container "${containerName}" requires n8nContainer.memorySwapBytes (${memorySwapBytes}) to be >= memory limit (${effectiveMemoryBytes}) or -1.`,
			);
		}
	}

	return {
		memoryBytes,
		memorySwapBytes,
	};
}

/**
 * Validate that copied container files and tmpfs mounts do not conflict with the
 * `/opt/custom-certificates` bind mount when custom CA certificates are enabled.
 */
export function assertContainerCustomCaMount(
	containerName: string,
	options: {
		hasCustomCaCerts: boolean;
		filesToCopy?: ReadonlyArray<Pick<FileToMount, 'target'>>;
		tmpfs?: Record<string, string>;
	},
): void {
	if (!options.hasCustomCaCerts) return;

	const hiddenByCustomCaMount = (options.filesToCopy ?? []).find(({ target }) => {
		const file = posix.resolve('/', target);
		return isAtOrBelow(file, CUSTOM_CERTIFICATES_CONTAINER_DIR);
	});
	if (hiddenByCustomCaMount) {
		throw new Error(
			`Container "${containerName}" cannot copy "${hiddenByCustomCaMount.target}": the bind mount at "${CUSTOM_CERTIFICATES_CONTAINER_DIR}" hides this path. Pass additional CA certificates via customCaCerts instead.`,
		);
	}

	for (const mountPath of Object.keys(options.tmpfs ?? {})) {
		const mount = posix.resolve('/', mountPath);
		const resolvedMount = resolveRunAlias(mount);
		if (
			isAtOrBelow(CUSTOM_CERTIFICATES_CONTAINER_DIR, mount) ||
			isAtOrBelow(resolveRunAlias(CUSTOM_CERTIFICATES_CONTAINER_DIR), resolvedMount)
		) {
			throw new Error(
				`Container "${containerName}" cannot mount "${CUSTOM_CERTIFICATES_CONTAINER_DIR}": the tmpfs mount at "${mountPath}" hides this path.`,
			);
		}
	}
}

async function createContainer(
	instance: InstanceConfig,
	shared: SharedConfig,
	diagnostics: N8NStartupDiagnostics,
	onDatabaseReady?: () => void,
): Promise<ContainerStartResult> {
	const { name, role, instanceNumber, networkAlias, hostPort } = instance;
	const {
		projectName,
		environment,
		network,
		resourceQuota,
		filesToMount = [],
		stackFiles = [],
		coverageHostDir,
		registerContainer,
		startupDeadline,
		image,
		userHomeHostDir,
		binaryDataHostDir,
		customCertificatesHostDir,
		customCaCerts,
		user,
		n8nContainer: {
			extraHosts,
			readOnlyRootfs,
			tmpfs,
			platform,
			entrypoint,
			command,
			memoryBytes,
			memorySwapBytes,
		} = {},
		startupTimeoutMs,
		abortOnContainerExit,
		disableReuse,
	} = shared;
	if (entrypoint !== undefined && entrypoint.length === 0) {
		throw new Error(
			`Container "${name}" requires at least one element in n8nContainer.entrypoint.`,
		);
	}
	const memoryLimits = resolveContainerMemoryLimits(name, {
		memoryBytes,
		memorySwapBytes,
		resourceQuotaMemoryGb: resourceQuota?.memory,
	});
	const filesToCopy = [...stackFiles, ...filesToMount];
	if (filesToCopy.length > 0) {
		if (readOnlyRootfs) {
			throw new Error(
				`Container "${name}" cannot copy "${filesToCopy[0].target}" with n8nContainer.readOnlyRootfs enabled. Use a writable root filesystem to copy files.`,
			);
		}
		for (const mountPath of Object.keys(tmpfs ?? {})) {
			const mount = posix.resolve('/', mountPath);
			const resolvedMount = resolveRunAlias(mount);
			const hidden = filesToCopy.find(({ target }) => {
				const file = posix.resolve('/', target);
				return isAtOrBelow(file, mount) || isAtOrBelow(resolveRunAlias(file), resolvedMount);
			});
			if (hidden) {
				throw new Error(
					`Container "${name}" cannot copy "${hidden.target}": the tmpfs mount at "${mountPath}" hides this path.`,
				);
			}
		}
	}
	const hasCustomCaCerts = Boolean(
		customCertificatesHostDir && customCaCerts && customCaCerts.length > 0,
	);
	assertContainerCustomCaMount(name, {
		hasCustomCaCerts,
		filesToCopy,
		tmpfs,
	});
	const { consumer, throwWithLogs, getLogs } = createSilentLogConsumer();
	const readiness = resolveN8nReadinessProbe(role, environment);
	const { strategy: waitStrategy, getLastBody: getLastReadinessBody } = createReadinessProbe(
		readiness.path,
		readiness.port,
		{
			tls: readiness.tls,
			startupTimeoutMs: Math.min(
				startupTimeoutMs ?? N8N_STARTUP_TIMEOUT_MS,
				startupDeadline.remainingMs,
			),
			readTimeoutMs: N8N_READ_TIMEOUT_MS,
			abortOnContainerExit,
		},
	);

	const containerImage = image ?? N8N_IMAGE;
	let container = new N8NContainer(containerImage)
		.withEnvironment(environment)
		.withLabels({
			'com.docker.compose.project': projectName,
			'com.docker.compose.service': SERVICE_LABEL[role],
			instance: instanceNumber.toString(),
		})
		.withPullPolicy(new N8nImagePullPolicy(containerImage))
		.withName(name)
		.withLogConsumer((stream) => {
			consumer(stream);
			if (onDatabaseReady) {
				const onData = (chunk: Buffer | string) => {
					if (!chunk.toString().includes('Auth roles service init complete')) return;
					stream.off('data', onData);
					onDatabaseReady();
				};
				stream.on('data', onData);
			}
		})
		.withNetwork(network);

	if (extraHosts) container.withExtraHosts(extraHosts);

	const sqliteArchive = shared.sqliteTemplate && createReadStream(shared.sqliteTemplate);
	if (sqliteArchive) {
		// Keep the node user's ownership of the database file.
		container
			.withCopyArchivesToContainer([{ tar: sqliteArchive, target: '/home/node/.n8n' }])
			.withCopyToContainerOptions({ copyUIDGID: true });
	}

	if (user) {
		container = container.withUser(user);
	}
	if (readOnlyRootfs !== undefined) {
		container = container.withReadOnlyRootfs(readOnlyRootfs);
	}
	if (tmpfs) {
		container = container.withTmpFs(tmpfs);
	}
	if (platform) {
		container = container.withPlatform(platform);
	}
	if (entrypoint) {
		container = container.withEntrypoint([...entrypoint]);
	}

	// withBindMounts REPLACES the mount list, so all mounts go in one call.
	const bindMounts: Array<{ source: string; target: string; mode: 'rw' }> = [];

	if (userHomeHostDir) {
		// The whole home is mounted (not just ~/.n8n) so the settings file and
		// the sqlite database live on the host and a different image can boot
		// on the same data later.
		mkdirSync(userHomeHostDir, { recursive: true });
		bindMounts.push({ source: userHomeHostDir, target: '/home/node', mode: 'rw' });
	}

	if (coverageHostDir) {
		// Per-container host dir → /cov; n8n flushes V8 here on graceful stop.
		// Reuse must stay off so the process actually exits and flushes.
		const hostCoverageDir = join(coverageHostDir, name);
		mkdirSync(hostCoverageDir, { recursive: true });
		// The n8n container runs as `node` (uid 1000); on Linux CI the bind mount
		// is direct (no Docker Desktop uid mapping), so make the dir writable by
		// the container or NODE_V8_COVERAGE silently fails to flush.
		chmodSync(hostCoverageDir, 0o777);
		bindMounts.push({ source: hostCoverageDir, target: CONTAINER_COVERAGE_DIR, mode: 'rw' });
	}

	if (binaryDataHostDir) {
		// Make the directory writable by the container's `node` user.
		mkdirSync(binaryDataHostDir, { recursive: true });
		chmodSync(binaryDataHostDir, 0o777);
		bindMounts.push({
			source: binaryDataHostDir,
			target: ENGINE_SHARED_STORAGE_PATH,
			mode: 'rw',
		});
	}

	if (hasCustomCaCerts && customCertificatesHostDir && customCaCerts) {
		// Give each container its own writable directory so parallel `c_rehash`
		// runs in docker-entrypoint.sh never race on `<hash>.0` symlinks.
		const containerCertsDir = join(customCertificatesHostDir, name);
		rmSync(containerCertsDir, { recursive: true, force: true });
		prepareCustomCaDir(customCaCerts, { dir: containerCertsDir });
		bindMounts.push({
			source: containerCertsDir,
			target: CUSTOM_CERTIFICATES_CONTAINER_DIR,
			mode: 'rw',
		});
	}

	if (bindMounts.length > 0) {
		container = container.withBindMounts(bindMounts);
	}

	// Reuse stays off for a container with a host dir mounted: the process must
	// exit to flush coverage, cycle data belongs to the cycle, and a reused
	// container would keep the binary data dir of an earlier stack.
	// Testcontainers does not hash stack file contents or HostConfig settings.
	if (
		!disableReuse &&
		!coverageHostDir &&
		!userHomeHostDir &&
		!binaryDataHostDir &&
		!hasCustomCaCerts &&
		stackFiles.length === 0 &&
		!readiness.tls &&
		!readOnlyRootfs &&
		!tmpfs &&
		memoryLimits.memoryBytes === undefined &&
		memoryLimits.memorySwapBytes === undefined
	) {
		container = container.withReuse();
	}

	if (filesToCopy.length > 0) {
		container = container.withCopyContentToContainer(filesToCopy);
	}

	if (resourceQuota) {
		container = container.withResourcesQuota(resourceQuota);
	}
	if (memoryLimits.memoryBytes !== undefined) {
		container = container.withMemoryBytes(memoryLimits.memoryBytes);
	}
	if (memoryLimits.memorySwapBytes !== undefined) {
		container = container.withMemorySwapBytes(memoryLimits.memorySwapBytes);
	}

	if (networkAlias) {
		container = container.withNetworkAliases(networkAlias);
	}

	const ports: PortWithOptionalBinding[] = hostPort
		? [{ container: readiness.port, host: hostPort }]
		: [readiness.port];
	if (role === 'worker') {
		ports.push(5679);
	}

	container = container.withExposedPorts(...ports).withWaitStrategy(waitStrategy);

	const containerCommand = instance.command ?? resolveContainerCommand(role, command);
	if (containerCommand !== undefined) {
		container = container.withCommand(containerCommand);
	}

	try {
		startupDeadline.throwIfAborted();
		const started = await container.start();
		registerContainer?.(started);
		return { container: started, getLogs, getLastReadinessBody };
	} catch (error: unknown) {
		diagnostics.logs[name] = getLogs();
		diagnostics.readinessPayloads[name] = getLastReadinessBody();

		if (!platform && error instanceof Error && 'statusCode' in error && error.statusCode === 404) {
			throw new DockerImageNotFoundError(name, error);
		}
		console.error(`Container "${name}" failed to start:`, error);
		return throwWithLogs(error);
	} finally {
		// Testcontainers does not consume the stream when it reuses a running container.
		if (sqliteArchive) sqliteArchive.destroy();
	}
}

export async function createN8NInstances(
	options: N8NInstancesOptions,
): Promise<N8NInstancesResult> {
	const {
		attemptId,
		mains,
		workers,
		webhooks = 0,
		unsetEnv,
		projectName,
		network,
		allocatedPort,
		resourceQuota,
		workerResourceQuota,
		webhookResourceQuota,
		filesToMount,
		stackFiles,
		coverageHostDir,
		registerContainer,
		startupDeadline,
		image,
		userHomeHostDir,
		binaryDataHostDir,
		customCertificatesHostDir,
		customCaCerts,
		user,
		n8nContainer,
		startupTimeoutMs,
		abortOnContainerExit,
		disableReuse,
		engine,
		splitEngineRoles = false,
		engineTlsFiles,
		reuseEngine = false,
	} = options;

	const log = createElapsedLogger('n8n-instances');
	const { environment, engineEnvironment } = computeEnvironment(options);
	const containers: StartedTestContainer[] = [];
	const diagnostics: N8NStartupDiagnostics = { attemptId, logs: {}, readinessPayloads: {} };
	const withCoverageEnv = (env: Record<string, string>) =>
		coverageHostDir && !unsetEnv?.includes('NODE_V8_COVERAGE')
			? { ...env, NODE_V8_COVERAGE: CONTAINER_COVERAGE_DIR }
			: env;
	const environmentWithCoverage = withCoverageEnv(environment);

	const mainShared: SharedConfig = {
		sqliteTemplate: options.sqliteTemplate,
		projectName,
		environment: environmentWithCoverage,
		network,
		resourceQuota,
		filesToMount: [...(filesToMount ?? []), ...(engineTlsFiles?.main ?? [])],
		stackFiles,
		coverageHostDir,
		registerContainer,
		startupDeadline,
		image,
		userHomeHostDir,
		binaryDataHostDir,
		customCertificatesHostDir,
		customCaCerts,
		user,
		n8nContainer,
		startupTimeoutMs,
		abortOnContainerExit,
		disableReuse,
	};

	const workerShared: SharedConfig = {
		projectName,
		environment: environmentWithCoverage,
		network,
		resourceQuota: workerResourceQuota ?? resourceQuota,
		filesToMount,
		stackFiles,
		coverageHostDir,
		registerContainer,
		startupDeadline,
		image,
		binaryDataHostDir,
		customCertificatesHostDir,
		customCaCerts,
		user,
		n8nContainer,
		startupTimeoutMs,
		abortOnContainerExit,
		disableReuse,
	};

	const webhookShared: SharedConfig = {
		projectName,
		environment,
		network,
		resourceQuota: webhookResourceQuota ?? resourceQuota,
		filesToMount,
		stackFiles,
		registerContainer,
		startupDeadline,
		image,
		binaryDataHostDir,
		customCertificatesHostDir,
		customCaCerts,
		user,
		n8nContainer,
		startupTimeoutMs,
		abortOnContainerExit,
		disableReuse,
	};

	const engineShared: SharedConfig = {
		n8nContainer: { extraHosts: n8nContainer?.extraHosts },
		projectName,
		environment: withCoverageEnv(engineEnvironment ?? {}),
		network,
		resourceQuota,
		filesToMount: [...(filesToMount ?? []), ...(engineTlsFiles?.engine ?? [])],
		coverageHostDir,
		registerContainer,
		startupDeadline,
		image,
		binaryDataHostDir,
		customCertificatesHostDir,
		customCaCerts,
		user,
		startupTimeoutMs,
		abortOnContainerExit,
		disableReuse,
	};

	const sharedByRole: Record<InstanceRole, SharedConfig> = {
		main: mainShared,
		webhook: webhookShared,
		worker: workerShared,
		engine: engineShared,
	};

	const instances: InstanceConfig[] = [
		...Array.from({ length: mains }, (_, i): InstanceConfig => {
			const num = i + 1;
			const name = mains > 1 ? `${projectName}-n8n-main-${num}` : `${projectName}-n8n`;
			return {
				name,
				role: 'main',
				instanceNumber: num,
				networkAlias: name,
				hostPort: num === 1 ? allocatedPort : undefined,
			};
		}),
		...Array.from({ length: webhooks }, (_, i): InstanceConfig => {
			const num = i + 1;
			const name = `${projectName}-n8n-webhook-${num}`;
			return {
				name,
				role: 'webhook',
				instanceNumber: num,
				networkAlias: name,
			};
		}),
		...Array.from(
			{ length: workers },
			(_, i): InstanceConfig => ({
				name: `${projectName}-n8n-worker-${i + 1}`,
				role: 'worker',
				instanceNumber: i + 1,
			}),
		),
		...(engine === 'container' && !reuseEngine
			? engineContainers(projectName, splitEngineRoles).map(
					({ name, command }, i): InstanceConfig => ({
						name,
						role: 'engine',
						instanceNumber: i + 1,
						networkAlias: name,
						command,
					}),
				)
			: []),
	];

	if (instances.length === 0) {
		log('No n8n instances requested (service-only mode)');
		return { containers, environment, diagnostics };
	}

	const recordSuccess = (instance: InstanceConfig, result: ContainerStartResult) => {
		diagnostics.logs[instance.name] = result.getLogs();
		diagnostics.readinessPayloads[instance.name] = result.getLastReadinessBody();
	};
	options.startupDeadline.throwIfAborted();

	const rethrowWithDiagnostics = (error: unknown): never => {
		const message =
			error instanceof Error ? error.message : `n8n instances failed to start: ${String(error)}`;
		throw new N8NStartupError(message, diagnostics, error);
	};

	// The first main has migrated, seeded the keys and initialized the license
	// when it finishes role sync. Other processes can boot while it builds the UI.
	// On images without that debug line, wait for full HTTP readiness as before.
	const [main1, ...remaining] = instances;
	const start = async (instance: InstanceConfig, onDatabaseReady?: () => void) => {
		log(`Starting ${instance.role} ${instance.instanceNumber}: ${instance.name}`);
		const result = await createContainer(
			instance,
			sharedByRole[instance.role],
			diagnostics,
			onDatabaseReady,
		);
		recordSuccess(instance, result);
		log(`${instance.role} ${instance.instanceNumber} ready`);
		return result.container;
	};
	const boot = new EventEmitter();
	const overlap = remaining.length > 0 && !engine && main1.role === 'main' && options.usePostgres;
	const first = start(main1, overlap ? () => boot.emit('database-ready') : undefined);
	try {
		if (overlap) await Promise.race([first, once(boot, 'database-ready')]);
		else await first;
	} catch (error) {
		return rethrowWithDiagnostics(error);
	}
	// Drain all acquisitions before cleanup. Keep main 1 first even if a worker wins.
	const results = await Promise.allSettled([
		first,
		...remaining.map(async (instance) => await start(instance)),
	]);
	for (const result of results) {
		if (result.status === 'rejected') return rethrowWithDiagnostics(result.reason);
		containers.push(result.value);
	}

	return { containers, environment, diagnostics };
}
