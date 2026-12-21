import getPort from 'get-port';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import type { StartedNetwork, StartedTestContainer, StoppedTestContainer } from 'testcontainers';
import { Network } from 'testcontainers';

import { CUSTOM_CERTIFICATES_CONTAINER_DIR, normalizeCustomCaCerts } from './helpers/tls-certs';
import {
	createElapsedLogger,
	pollContainerHttpEndpoint,
	waitForContainerLogMessages,
} from './helpers/utils';
import { observeNetwork } from './network-stabilization';
import { ResourceTracker, type CleanupReport } from './resource-tracker';
import {
	assertEngineSupported,
	createEngineTlsFiles,
	ENGINE_SHARED_STORAGE_PATH,
} from './services/engine';
import type { LoadBalancerResult } from './services/load-balancer';
import {
	buildN8nUrl,
	createN8NInstances,
	N8NStartupError,
	resolveN8nNativeHttps,
	type N8NInstancesResult,
	type N8nProtocol,
	type N8NStartupDiagnostics,
} from './services/n8n';
import { resolvePostgresTlsOptions, type PostgresHelper } from './services/postgres';
import { resolveRedisAclOptions, resolveRedisTlsOptions } from './services/redis';
import { assertCompatibleRedisServices } from './services/redis-cluster';
import { helperFactories, services } from './services/registry';
import type { TaskRunnerResult } from './services/task-runner';
import {
	resolveTlsProxyOptions,
	startTlsProxy,
	TlsProxyHelper,
	type TlsProxyResult,
} from './services/tls-proxy';
import type {
	FileToMount,
	HelperContext,
	HelperFactories,
	Service,
	ServiceHelpers,
	ServiceName,
	ServiceResult,
	StackConfig,
	StartContext,
} from './services/types';
import { findStackTemplate } from './stack-template';
import { StartupDeadline } from './startup-deadline';
import { recordStartupFailure } from './startup-diagnostics';
import { createTelemetryRecorder } from './telemetry';

const SERVICE_REGISTRY: Record<ServiceName, Service> = services;
const LIGHTWEIGHT_SERVICES = new Set<ServiceName>([
	'postgres',
	'redis',
	'taskRunner',
	'loadBalancer',
	'mailpit',
]);

export type N8NConfig = StackConfig;

export interface ReplaceN8NOptions {
	/** The image the replacement main boots. */
	image: string;
	/** Merged over the stack's original user env (e.g. a feature flag flip). */
	env?: Record<string, string>;
	/** Abort readiness polling immediately if the replacement container exits during startup. Off by default. */
	abortOnContainerExit?: boolean;
	/**
	 * Keep the stack's `/opt/custom-certificates` bind mount on the replacement main.
	 * Defaults to `true`. Set `false` to boot the replacement without custom CA certificates.
	 */
	mountCustomCaCerts?: boolean;
}

export interface N8NStack {
	attemptId: string;
	/** Includes the trailing slash when the stack serves n8n under a subpath. */
	baseUrl: string;
	projectName: string;
	stop: () => Promise<void>;
	containers: StartedTestContainer[];
	serviceResults: Partial<Record<ServiceName, ServiceResult>>;
	/**
	 * Env of the services a hosted deployment stood in for, so they started no
	 * containers and have no `serviceResults` entry. Keyed by service name.
	 */
	hostedServiceEnv: Partial<Record<ServiceName, Record<string, string>>>;
	services: ServiceHelpers;
	logs: ServiceHelpers['observability']['logs'];
	metrics: ServiceHelpers['observability']['metrics'];
	findContainers: (namePattern: string | RegExp) => StartedTestContainer[];
	stopContainer: (namePattern: string | RegExp) => Promise<StoppedTestContainer | null>;
	/**
	 * Stops the current n8n main and boots a replacement with the requested
	 * image, keeping the service containers, network, host port, protocol, and
	 * readiness/logging/cleanup behavior. Data survives the swap when it lives
	 * outside the replaced container: in the postgres service, or in a
	 * `userHomeHostDir` mount (the sqlite file and user folder). This requires
	 * a single main without a load balancer.
	 */
	replaceN8N: (options: ReplaceN8NOptions) => Promise<void>;
	/** The database engine v2 writes to. Present only when the stack runs engine v2. */
	engineDatabase?: PostgresHelper;
	/** Private-CA HTTPS target. Present only when `tlsProxy` is enabled. */
	tlsProxy?: TlsProxyHelper;
	/** Direct URLs to each main instance (bypasses load balancer). Index 0 = main-1, etc. */
	mainUrls: string[];
	/**
	 * Same mains addressed by their network alias, for callers running *inside* the
	 * stack's network — e.g. an HTTP Request node executed by a worker container,
	 * which cannot reach the host-mapped ports in `baseUrl`/`mainUrls`.
	 * Uses `https://` when native HTTPS is active because main listens only on HTTPS;
	 * pass `customCaCerts` if in-stack callers must verify a private-CA certificate.
	 */
	internalMainUrls: string[];
	/**
	 * Direct host-mapped URL of every n8n process (mains, workers, webhook procs),
	 * for per-process diagnostics such as `/metrics` and `/rest/e2e/internals`.
	 */
	processUrls: N8NProcessUrl[];
	startupDiagnostics: N8NStartupDiagnostics;
}

function logKeepalive(baseUrl: string, projectName: string): void {
	console.log('\n=== KEEPALIVE: Containers left running for debugging ===');
	console.log(`    URL: ${baseUrl}`);
	console.log(`    Project: ${projectName}`);
	console.log('    Cleanup: pnpm --filter n8n-containers stack:clean:all');
	console.log('=========================================================\n');
}

export interface N8NProcessUrl {
	role: 'main' | 'worker' | 'webhook';
	/** Container name, e.g. `<project>-n8n-worker-1`. */
	name: string;
	url: string;
}

export function n8nProcessRole(
	containerName: string,
	projectName: string,
): N8NProcessUrl['role'] | undefined {
	const name = containerName.replace(/^\//, '');
	if (name === `${projectName}-n8n` || name.startsWith(`${projectName}-n8n-main-`)) {
		return 'main';
	}
	if (name.startsWith(`${projectName}-n8n-worker-`)) return 'worker';
	if (name.startsWith(`${projectName}-n8n-webhook-`)) return 'webhook';
	return undefined;
}

/**
 * Validate that a `replaceN8N` environment keeps the stack's original protocol.
 * Keeps `baseUrl`, `mainUrls`, `internalMainUrls`, and `processUrls` consistent across swaps.
 */
export function assertReplacementN8nProtocol(
	currentProtocol: N8nProtocol,
	env: Readonly<Record<string, string | undefined>>,
	unsetEnv: readonly string[] = [],
): N8nProtocol {
	const replacementProtocol = resolveN8nNativeHttps(env, unsetEnv).protocol;
	if (replacementProtocol !== currentProtocol) {
		throw new Error(
			`replaceN8N cannot change protocol from "${currentProtocol}" to "${replacementProtocol}" (stack URLs keep the original "${currentProtocol}" scheme)`,
		);
	}
	return replacementProtocol;
}

function shouldServiceStart(name: ServiceName, service: Service, ctx: StartContext): boolean {
	// Explicitly requested services always start
	if (ctx.config.services?.includes(name)) return true;
	if (service.shouldStart) {
		return service.shouldStart(ctx);
	}
	return false;
}

function groupByDependencyLevel(serviceNames: ServiceName[]): ServiceName[][] {
	const levels: ServiceName[][] = [];
	const assigned = new Set<ServiceName>();

	while (assigned.size < serviceNames.length) {
		const currentLevel: ServiceName[] = [];
		for (const name of serviceNames) {
			if (assigned.has(name)) continue;
			const service = SERVICE_REGISTRY[name];
			const deps = service?.dependsOn ?? [];
			if (deps.every((dep) => !serviceNames.includes(dep) || assigned.has(dep))) {
				currentLevel.push(name);
			}
		}
		if (currentLevel.length === 0) {
			throw new Error('Circular dependency detected in services');
		}
		levels.push(currentLevel);
		currentLevel.forEach((name) => assigned.add(name));
	}

	return levels;
}

/** Lets the host remove nested directories that n8n wrote. */
async function openSharedStorage(
	storageContainers: Iterable<StartedTestContainer>,
	signal: AbortSignal,
): Promise<void> {
	for (const container of storageContainers) {
		if (signal.aborted) return;
		try {
			// The mount root is already writable and can belong to a different user.
			const { exitCode } = await container.exec([
				'find',
				ENGINE_SHARED_STORAGE_PATH,
				'-mindepth',
				'1',
				'-type',
				'd',
				'-exec',
				'chmod',
				'a+rwx',
				'{}',
				'+',
			]);
			if (exitCode === 0) return;
		} catch {
			// The container is stopped or gone: try the next one.
		}
	}
}

function normalizePathPrefix(value: string): string {
	const prefix = value.replace(/\/$/, '');
	const segments = prefix.slice(1).split('/');
	if (
		!prefix.startsWith('/') ||
		segments.some((segment) => !/^[\w.~-]+$/.test(segment) || segment === '.' || segment === '..')
	) {
		throw new Error('pathPrefix must be an absolute subpath, such as "/n8n/".');
	}
	return `${prefix}/`;
}

const NATIVE_HTTPS_INCOMPATIBLE_SERVICES = ['victoriaMetrics', 'ngrok', 'cloudflared'] as const;

function isPathAtOrBelow(path: string, directory: string): boolean {
	const relative = posix.relative(directory, path);
	return relative !== '..' && !relative.startsWith('../');
}

export function assertCompatibleStackTlsOptions(
	config: Pick<
		StackConfig,
		| 'mains'
		| 'webhooks'
		| 'pathPrefix'
		| 'postgres'
		| 'postgresTls'
		| 'redisTls'
		| 'redisAcl'
		| 'tlsProxy'
		| 'customCaCerts'
		| 'files'
		| 'services'
		| 'engine'
		| 'external'
		| 'env'
		| 'unsetEnv'
		| 'n8nContainer'
	>,
): void {
	const enabledServices = config.services ?? [];
	const postgresTls = resolvePostgresTlsOptions(config.postgresTls);
	const redisTls = resolveRedisTlsOptions(config.redisTls);
	const redisAcl = resolveRedisAclOptions(config.redisAcl);
	const tlsProxy = resolveTlsProxyOptions(config.tlsProxy);
	const customCaCerts = normalizeCustomCaCerts(config.customCaCerts);
	const nativeHttps = resolveN8nNativeHttps(config.env ?? {}, config.unsetEnv);

	if (config.postgres === false && postgresTls) {
		throw new Error('Cannot enable postgresTls when postgres is set to false');
	}

	if (postgresTls?.requireTls && enabledServices.includes('postgresExporter')) {
		throw new Error(
			'Cannot enable "postgresExporter" when postgresTls requires TLS (postgres-exporter connects with sslmode=disable)',
		);
	}

	if (
		postgresTls?.requireTls &&
		config.engine === 'in-process' &&
		!config.env?.N8N_ENGINE_DATABASE_URL?.trim()
	) {
		throw new Error(
			'Cannot enable engine "in-process" when postgresTls requires TLS without a caller-supplied env.N8N_ENGINE_DATABASE_URL (the default engine database URL does not configure TLS)',
		);
	}

	if (enabledServices.includes('redisCluster') && (redisTls || redisAcl)) {
		throw new Error(
			'Cannot configure standalone Redis TLS or ACL options together with "redisCluster"',
		);
	}

	if (
		enabledServices.includes('gym') &&
		(config.external ||
			redisTls ||
			enabledServices.some((name) => ['proxy', 'keycloak'].includes(name)))
	) {
		throw new Error(
			'Gym requires container routing and its own CA. Do not combine it with external mode, proxy, keycloak or redisTls.',
		);
	}

	if (redisTls && enabledServices.includes('keycloak')) {
		throw new Error(
			'Cannot enable redisTls together with "keycloak" (both services configure NODE_EXTRA_CA_CERTS)',
		);
	}

	if (config.external && redisTls) {
		throw new Error(
			'Cannot enable redisTls in external mode (Node reads NODE_EXTRA_CA_CERTS only at process startup)',
		);
	}

	const needsLoadBalancer =
		(config.mains ?? 1) > 1 ||
		(config.webhooks ?? 0) > 0 ||
		config.pathPrefix !== undefined ||
		enabledServices.includes('loadBalancer');
	if (nativeHttps.nativeHttps && needsLoadBalancer) {
		throw new Error(
			'Cannot enable native HTTPS (N8N_PROTOCOL=https with N8N_SSL_KEY and N8N_SSL_CERT) when the Caddy load balancer is active (mains > 1, webhooks > 0, pathPrefix, or services includes "loadBalancer")',
		);
	}

	const incompatibleHttpServices = NATIVE_HTTPS_INCOMPATIBLE_SERVICES.filter((service) =>
		enabledServices.includes(service),
	);
	if (nativeHttps.nativeHttps && incompatibleHttpServices.length > 0) {
		throw new Error(
			`Cannot enable native HTTPS (N8N_PROTOCOL=https with N8N_SSL_KEY and N8N_SSL_CERT) with HTTP-only service(s): ${incompatibleHttpServices.join(', ')}`,
		);
	}

	const mountsCustomCa = Boolean(tlsProxy?.mountCaCert) || customCaCerts.length > 0;
	if (config.external && mountsCustomCa) {
		throw new Error(
			'Cannot mount custom CA certificates into /opt/custom-certificates in external mode (no n8n container is started)',
		);
	}

	if (mountsCustomCa && config.files) {
		const hidden = config.files.find(({ target }) =>
			isPathAtOrBelow(posix.resolve('/', target), CUSTOM_CERTIFICATES_CONTAINER_DIR),
		);
		if (hidden) {
			throw new Error(
				`Cannot copy "${hidden.target}" when mounting custom CA certificates: the bind mount at "${CUSTOM_CERTIFICATES_CONTAINER_DIR}" hides this path. Pass additional CA certificates via customCaCerts instead.`,
			);
		}
	}

	if (mountsCustomCa && config.n8nContainer?.tmpfs) {
		for (const mountPath of Object.keys(config.n8nContainer.tmpfs)) {
			const mount = posix.resolve('/', mountPath);
			if (isPathAtOrBelow(CUSTOM_CERTIFICATES_CONTAINER_DIR, mount)) {
				throw new Error(
					`Cannot mount custom CA certificates at "${CUSTOM_CERTIFICATES_CONTAINER_DIR}": the tmpfs mount at "${mountPath}" hides this path`,
				);
			}
		}
	}
}

export async function createN8NStack(config: N8NConfig = {}): Promise<N8NStack> {
	const {
		mains = 1,
		workers = 0,
		webhooks = 0,
		postgres: usePostgresConfig = false,
		postgresTls,
		tlsProxy: tlsProxyConfig,
		customCaCerts: customCaCertsConfig,
		engine,
		splitEngineRoles,
		sharedStorage,
		env = {},
		unsetEnv,
		files: stackFiles,
		projectName,
		resourceQuota,
		workerResourceQuota,
		webhookResourceQuota,
		services: enabledServices = [],
		external = false,
		networkName,
		coverageHostDir,
		image,
		userHomeHostDir,
		user,
		n8nContainer: containerOptions,
		startupTimeoutMs,
		abortOnContainerExit,
	} = config;

	if (userHomeHostDir && (mains > 1 || workers > 0 || webhooks > 0)) {
		throw new Error('userHomeHostDir supports single-main stacks only (one shared home)');
	}

	assertCompatibleRedisServices(enabledServices);
	assertCompatibleStackTlsOptions(config);

	const log = createElapsedLogger('stack');

	const pathPrefix =
		config.pathPrefix === undefined ? undefined : normalizePathPrefix(config.pathPrefix);
	const isQueueMode = mains > 1 || workers > 0 || webhooks > 0;
	const needsLoadBalancer = mains > 1 || webhooks > 0 || pathPrefix !== undefined;
	const usePostgres =
		usePostgresConfig ||
		Boolean(postgresTls) ||
		isQueueMode ||
		enabledServices.includes('keycloak');

	assertEngineSupported({ engine, splitEngineRoles, mains, workers, webhooks, usePostgres });

	const uniqueProjectName = projectName ?? `n8n-stack-${Math.random().toString(36).substring(7)}`;
	// Derived from the project name, not random, so a rerun with the same name
	// reuses the engine and main containers instead of changing their env.
	const engineAuthSecret =
		engine === 'container'
			? createHash('sha256').update(`${uniqueProjectName}:engine-auth`).digest('hex')
			: undefined;
	// Once per stack, like the secret, so a replaced main still trusts the engine.
	const engineTlsFiles =
		engine === 'container' ? createEngineTlsFiles(uniqueProjectName, mains) : undefined;

	let allocatedMainPort: number | undefined;
	let allocatedLbPort: number | undefined;
	const resources = new ResourceTracker();
	const startupDeadlineMs = startupTimeoutMs ?? 300_000;
	const startupDeadline = new StartupDeadline(startupDeadlineMs);

	try {
		if (needsLoadBalancer) {
			allocatedLbPort = await startupDeadline.run(async () => await getPort());
		} else {
			allocatedMainPort = await startupDeadline.run(async () => await getPort());
		}
	} catch (error) {
		startupDeadline.dispose();
		throw error;
	}

	const containers: StartedTestContainer[] = [];
	const registerContainer = (container: StartedTestContainer) => {
		resources.trackContainer(container);
		if (!containers.includes(container)) containers.push(container);
	};
	const serviceResults: Record<string, ServiceResult> = {};
	const hostedServiceEnv: Partial<Record<ServiceName, Record<string, string>>> = {};
	let environment: Record<string, string> = {};

	log(`Starting: ${uniqueProjectName}`);

	const telemetry = createTelemetryRecorder(config);

	let network: StartedNetwork;
	let cleanupStarted = false;
	try {
		telemetry.startStage('network');
		const networkStart = performance.now();
		const uuid = networkName ? { nextUuid: () => networkName } : undefined;
		startupDeadline.throwIfAborted();
		const networkPromise = new Network(uuid).start();
		const trackedNetworkPromise = networkPromise.then(async (startedNetwork) => {
			if (cleanupStarted) {
				try {
					await startedNetwork.stop();
				} catch (error: unknown) {
					const message = error instanceof Error ? error.message : String(error);
					console.error(`[stack] Late network cleanup failed: ${message}`);
				}
				return startedNetwork;
			}
			resources.trackNetwork(startedNetwork);
			return startedNetwork;
		});
		network = await startupDeadline.run(async () => await trackedNetworkPromise);
		telemetry.recordNetwork(Math.round(performance.now() - networkStart));
		telemetry.finishStage();
	} catch (error) {
		telemetry.finishStage('failure', error);
		telemetry.setFailurePhase('network');
		const message = error instanceof Error ? error.message : String(error);
		telemetry.flush(false, `Network creation failed: ${message}`);
		cleanupStarted = true;
		const cleanup = await resources.dispose();
		attachCleanupReport(error, cleanup);
		startupDeadline.dispose();
		throw error;
	}

	try {
		const ctx: StartContext = {
			config: { ...config, postgres: usePostgres, pathPrefix },
			projectName: uniqueProjectName,
			mains,
			workers,
			webhooks,
			isQueueMode,
			usePostgres,
			needsLoadBalancer,
			external,
			environment,
			serviceResults,
			allocatedPorts: {
				main: allocatedMainPort,
				loadBalancer: allocatedLbPort,
			},
			registerContainer,
			registerPath: (path) => resources.trackPath(path),
		};

		// Step 1: Resolve dependencies before starting local services.
		const allServiceNames = Object.keys(SERVICE_REGISTRY) as ServiceName[];
		const requestedServices = allServiceNames.filter((name) =>
			shouldServiceStart(name, SERVICE_REGISTRY[name], ctx),
		);

		// A requested service that reports a healthy hosted deployment contributes its
		// env and starts nothing. A service that declines (no config, or the
		// deployment did not answer) falls through to its local containers below.
		for (const name of requestedServices) {
			telemetry.startStage(`hosted:${name}`, 'hosted');
			let hostedEnv: Record<string, string> | undefined;
			try {
				hostedEnv = await startupDeadline.run(
					async () => await (SERVICE_REGISTRY[name].hostedEnv?.(ctx) ?? Promise.resolve(undefined)),
				);
				startupDeadline.throwIfAborted();
				telemetry.finishStage();
			} catch (error) {
				telemetry.finishStage('failure', error);
				throw error;
			}
			if (!hostedEnv) continue;
			environment = { ...environment, ...hostedEnv };
			hostedServiceEnv[name] = hostedEnv;
		}
		const hostedServices = Object.keys(hostedServiceEnv) as ServiceName[];
		if (hostedServices.length > 0) {
			ctx.environment = environment;
			log(`Using hosted: ${hostedServices.map((n) => SERVICE_REGISTRY[n].description).join(', ')}`);
		}

		const servicesToStart = requestedServices.filter((name) => !(name in hostedServiceEnv));
		const dependencyLevels = groupByDependencyLevel(servicesToStart);

		const startService = async (name: ServiceName) => {
			const service = SERVICE_REGISTRY[name];
			const options = service.getOptions?.(ctx);
			const finish = telemetry.startService(name);
			const endAcquisition = resources.beginAcquisition();
			try {
				startupDeadline.throwIfAborted();
				const result = await service.start(network, uniqueProjectName, options, ctx);
				const serviceContainers =
					'containers' in result && Array.isArray(result.containers)
						? (result.containers as StartedTestContainer[])
						: [result.container];
				for (const container of serviceContainers) {
					registerContainer(container);
				}
				startupDeadline.throwIfAborted();
				finish('success');
				return { name, service, result };
			} catch (error) {
				finish('failure', error);
				const message = error instanceof Error ? error.message : String(error);
				throw new Error(`Service "${service.description}" (${name}) failed to start: ${message}`);
			} finally {
				endAcquisition();
			}
		};

		for (const level of dependencyLevels) {
			const levelNames = level.map((name) => SERVICE_REGISTRY[name].description).join(', ');

			// Overlap small services with initdb. Keep CPU-heavy services (e.g. Kafka
			// and Keycloak) sequential on 2-vCPU runners. Merge env in registry order.
			const parallel = level.filter((name) => LIGHTWEIGHT_SERVICES.has(name));
			const ready = new Map<ServiceName, Awaited<ReturnType<typeof startService>>>();
			const outcomes = await Promise.allSettled(parallel.map(startService));
			for (const outcome of outcomes) {
				if (outcome.status === 'rejected') throw outcome.reason;
				ready.set(outcome.value.name, outcome.value);
			}
			for (const name of level) {
				if (!ready.has(name)) ready.set(name, await startService(name));
			}

			for (const name of level) {
				const { service, result } = ready.get(name)!;
				serviceResults[name] = result;

				if (service.env) {
					environment = { ...environment, ...service.env(result) };
				}
				if (service.extraEnv) {
					environment = { ...environment, ...service.extraEnv(result) };
				}
			}

			ctx.environment = environment;
			ctx.serviceResults = serviceResults;

			log(`Services ready: ${levelNames}`);
		}

		let tlsProxyResult: TlsProxyResult | undefined;
		const tlsProxyOptions = resolveTlsProxyOptions(tlsProxyConfig);
		if (tlsProxyOptions) {
			const finish = telemetry.startService('tlsProxy');
			const endTlsProxyAcquisition = resources.beginAcquisition();
			try {
				startupDeadline.throwIfAborted();
				tlsProxyResult = await startTlsProxy(network, uniqueProjectName, tlsProxyOptions, ctx);
				startupDeadline.throwIfAborted();
				registerContainer(tlsProxyResult.container);
				finish('success');
				log(`Private-CA TLS proxy ready: ${tlsProxyResult.meta.internalUrl}`);
			} catch (error) {
				finish('failure', error);
				const message = error instanceof Error ? error.message : String(error);
				throw new Error(`Service "Private-CA TLS proxy" (tlsProxy) failed to start: ${message}`);
			} finally {
				endTlsProxyAcquisition();
			}
		}

		// Step 2: Start n8n. The first main initializes the database.
		const n8nProtocol = resolveN8nNativeHttps({ ...environment, ...env }, unsetEnv).protocol;
		const lbResult = serviceResults.loadBalancer as LoadBalancerResult | undefined;
		const baseUrl =
			lbResult?.meta.baseUrl ?? buildN8nUrl(n8nProtocol, 'localhost', allocatedMainPort!);
		if (pathPrefix) {
			environment.N8N_PATH = pathPrefix;
			environment.N8N_EDITOR_BASE_URL = baseUrl;
			// Keep the prefix if a tunnel supplies the public webhook URL.
			environment.WEBHOOK_URL = new URL(pathPrefix, environment.WEBHOOK_URL ?? baseUrl).href;
		}

		// Pin the address so a stopped Gym cannot fall back to public DNS.
		const gymAddress = serviceResults.gym?.container.getIpAddress(network.getName());
		const n8nContainer = gymAddress
			? {
					...containerOptions,
					extraHosts: [
						...(containerOptions?.extraHosts ?? []),
						{ host: 'slack.com', ipAddress: gymAddress },
						{ host: 'api.anthropic.com', ipAddress: gymAddress },
					],
				}
			: containerOptions;

		const filesToMount: FileToMount[] = Object.values(serviceResults).flatMap((result) => {
			const meta = result.meta as { n8nFilesToMount?: FileToMount[] } | undefined;
			return meta?.n8nFilesToMount ?? [];
		});

		const customCaCerts = normalizeCustomCaCerts([
			...(customCaCertsConfig ?? []),
			...(tlsProxyResult?.meta.mountCaCert ? [tlsProxyResult.meta.caCertPem] : []),
		]);
		let customCertificatesHostDir: string | undefined;
		if (customCaCerts.length > 0) {
			customCertificatesHostDir = mkdtempSync(join(tmpdir(), `${uniqueProjectName}-custom-ca-`));
			resources.trackPath(customCertificatesHostDir);
		}

		let binaryDataHostDir: string | undefined;
		const storageContainers = new Set<StartedTestContainer>();
		if (sharedStorage || engine === 'container') {
			binaryDataHostDir = mkdtempSync(join(tmpdir(), `${uniqueProjectName}-binary-data-`));
			resources.trackPath(binaryDataHostDir);
			resources.beforeStop(async (signal) => await openSharedStorage(storageContainers, signal));
		}
		const n8nContainers: StartedTestContainer[] = [];
		const registerN8NContainer = (container: StartedTestContainer) => {
			registerContainer(container);
			if (!n8nContainers.includes(container)) n8nContainers.push(container);
			if (binaryDataHostDir) storageContainers.add(container);
		};

		using networkMonitor = observeNetwork();
		// Earliest log line the readiness gate below may accept
		const n8nStartedAtSeconds = Math.floor(Date.now() / 1000);
		const n8nStartupStart = performance.now();
		telemetry.startStage('n8n-startup');
		let n8nResult: N8NInstancesResult;
		const endN8nAcquisition = resources.beginAcquisition();
		try {
			n8nResult = await createN8NInstances({
				attemptId: telemetry.attemptId,
				sqliteTemplate: usePostgres ? undefined : await findStackTemplate(config, 'sqlite'),
				mains,
				workers,
				webhooks,
				projectName: uniqueProjectName,
				network,
				serviceEnvironment: environment,
				userEnvironment: env,
				unsetEnv,
				usePostgres,
				engine,
				splitEngineRoles,
				engineAuthSecret,
				engineTlsFiles,
				baseUrl: needsLoadBalancer ? undefined : baseUrl,
				allocatedPort: needsLoadBalancer ? undefined : allocatedMainPort,
				resourceQuota,
				workerResourceQuota,
				webhookResourceQuota,
				filesToMount,
				stackFiles,
				coverageHostDir,
				registerContainer: registerN8NContainer,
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
			});
			startupDeadline.throwIfAborted();
			telemetry.finishStage();
		} catch (error) {
			telemetry.finishStage('failure', error);
			throw error;
		} finally {
			endN8nAcquisition();
		}
		telemetry.recordN8nStartup(
			Math.round(performance.now() - n8nStartupStart),
			n8nResult.containers.length,
		);
		log(`n8n ready: ${mains} main(s), ${webhooks} webhook(s), ${workers} worker(s)`);

		if (lbResult) {
			telemetry.startStage('load-balancer-readiness');
			try {
				await pollContainerHttpEndpoint(
					lbResult.container,
					new URL('healthz/readiness', baseUrl).pathname,
					startupDeadline.remainingMs,
					startupDeadline.signal,
				);
				telemetry.finishStage();
			} catch (error) {
				telemetry.finishStage('failure', error);
				throw error;
			}
			log('Load balancer ready');
		}

		// The runner container starts before the instance whose broker it dials, so it
		// can only register once that instance is up. Each launcher must have
		// registered before a test executes code, otherwise the first execution races
		// the registration. Which instance owns the broker varies by topology, so the
		// runner's own log is the one place the signal is observable. Match each
		// launcher separately, so one launcher reconnecting cannot stand in for the
		// other, and only from this run, since a reused container keeps its old logs.
		const runnerResults = [
			serviceResults.taskRunner as TaskRunnerResult | undefined,
			serviceResults.engineTaskRunner as TaskRunnerResult | undefined,
		].filter((result): result is TaskRunnerResult => result !== undefined);
		if (runnerResults.length > 0) {
			telemetry.startStage('task-runner-registration');
			try {
				await Promise.all(
					runnerResults.map(
						async (runnerResult) =>
							await waitForContainerLogMessages(
								runnerResult.container,
								[
									/\[launcher:js\].*Received message `broker:runnerregistered`/,
									/\[launcher:py\].*Received message `broker:runnerregistered`/,
								],
								{
									since: n8nStartedAtSeconds,
									timeoutMs: startupDeadline.remainingMs,
									signal: startupDeadline.signal,
								},
							),
					),
				);
				telemetry.finishStage();
			} catch (error) {
				telemetry.finishStage('failure', error);
				throw error;
			}
			log('Task runners registered with broker');
		}

		ctx.baseUrl = baseUrl;

		// Build direct main URLs (bypassing load balancer). `mainUrls` are host-mapped
		// and only reachable from the test process; `internalMainUrls` use the network
		// alias and are what other containers (workers running a node) must dial.
		const mainUrls: string[] = [];
		const internalMainUrls: string[] = [];
		for (let i = 1; i <= mains; i++) {
			const mainNameSuffix = mains > 1 ? `-n8n-main-${i}` : '-n8n';
			const mainName = `${uniqueProjectName}${mainNameSuffix}`;
			const mainContainer = n8nContainers.find((c) => c.getName().replace(/^\//, '') === mainName);
			if (mainContainer) {
				const mainPort = mainContainer.getMappedPort(5678);
				mainUrls.push(buildN8nUrl(n8nProtocol, 'localhost', mainPort));
				internalMainUrls.push(buildN8nUrl(n8nProtocol, mainName, 5678));
			}
		}
		log(`Direct main URLs: ${mainUrls.join(', ')}`);

		const processUrls: N8NProcessUrl[] = [];
		for (const container of n8nContainers) {
			const name = container.getName().replace(/^\//, '');
			const role = n8nProcessRole(name, uniqueProjectName);
			if (role) {
				const roleProtocol = role === 'worker' ? 'http' : n8nProtocol;
				processUrls.push({
					role,
					name,
					url: buildN8nUrl(roleProtocol, 'localhost', container.getMappedPort(5678)),
				});
			}
		}

		// Run verification hooks (e.g. keycloak connectivity check)
		const mainContainers = n8nContainers.filter(
			(c) => n8nProcessRole(c.getName(), uniqueProjectName) === 'main',
		);

		const verifications: string[] = [];
		for (const name of servicesToStart) {
			const service = SERVICE_REGISTRY[name];
			if (service.verifyFromN8n && serviceResults[name]) {
				telemetry.startStage(`verify:${name}`);
				try {
					await service.verifyFromN8n(serviceResults[name], mainContainers);
					telemetry.finishStage();
				} catch (error) {
					telemetry.finishStage('failure', error);
					throw error;
				}
				verifications.push(service.description);
			}
		}
		if (verifications.length > 0) {
			log(`Verified: ${verifications.join(', ')}`);
		}

		telemetry.startStage('network-quiet');
		try {
			await networkMonitor?.waitForQuiet(1000, startupDeadline.signal);
			startupDeadline.throwIfAborted();
			telemetry.finishStage();
		} catch (error) {
			telemetry.finishStage('failure', error);
			throw error;
		}
		telemetry.flush(true);

		const helperCtx: HelperContext = {
			containers,
			findContainer: (pattern: RegExp) => containers.find((c) => pattern.test(c.getName())),
			serviceResults,
		};
		const helperCache: Partial<ServiceHelpers> = {};

		const servicesProxy = new Proxy({} as ServiceHelpers, {
			get: <K extends keyof ServiceHelpers>(
				_target: ServiceHelpers,
				prop: K,
			): ServiceHelpers[K] => {
				if (prop in helperCache) {
					return helperCache[prop]!;
				}

				const factory = (helperFactories as HelperFactories)[prop];
				if (!factory) {
					throw new Error(
						`No helper factory found for service: ${String(prop)}. ` +
							`Available helpers: ${Object.keys(helperFactories).join(', ')}`,
					);
				}

				const helper = factory(helperCtx);
				helperCache[prop] = helper;
				return helper;
			},
			has: (_target, prop) => prop in helperFactories,
			ownKeys: () => Object.keys(helperFactories),
			getOwnPropertyDescriptor: (_target, prop) => {
				if (prop in helperFactories) {
					return { enumerable: true, configurable: true };
				}
				return undefined;
			},
		});

		return {
			attemptId: telemetry.attemptId,
			baseUrl,
			projectName: uniqueProjectName,
			stop: async () => {
				if (process.env.N8N_CONTAINERS_KEEPALIVE === 'true') {
					logKeepalive(baseUrl, uniqueProjectName);
					return;
				}
				const cleanup = await resources.dispose(coverageHostDir ? { timeout: 30_000 } : undefined);
				if (cleanup.failures.length > 0 || cleanup.remaining.length > 0) {
					throw new Error(cleanupDetails(cleanup));
				}
			},
			containers,
			serviceResults,
			hostedServiceEnv,
			services: servicesProxy,
			// The engine uses its own server when one is started, otherwise the shared one.
			engineDatabase: engine ? (servicesProxy.enginePostgres ?? servicesProxy.postgres) : undefined,
			tlsProxy: tlsProxyResult
				? new TlsProxyHelper(tlsProxyResult.container, tlsProxyResult.meta)
				: undefined,
			get logs() {
				return servicesProxy.observability.logs;
			},
			get metrics() {
				return servicesProxy.observability.metrics;
			},
			findContainers(namePattern: string | RegExp): StartedTestContainer[] {
				const regex = typeof namePattern === 'string' ? new RegExp(namePattern) : namePattern;
				return containers.filter((container) => regex.test(container.getName()));
			},
			async stopContainer(namePattern: string | RegExp): Promise<StoppedTestContainer | null> {
				const regex = typeof namePattern === 'string' ? new RegExp(namePattern) : namePattern;
				const container = containers.find((c) => regex.test(c.getName()));
				return container ? await container.stop() : null;
			},
			async replaceN8N(options: ReplaceN8NOptions): Promise<void> {
				if (mains > 1 || needsLoadBalancer) {
					throw new Error('replaceN8N requires a single main without a load balancer');
				}
				const replacementUserEnv = { ...env, ...options.env };
				assertReplacementN8nProtocol(
					n8nProtocol,
					{ ...environment, ...replacementUserEnv },
					unsetEnv,
				);
				const current = n8nContainers.find(
					(c) => c.getName().replace(/^\//, '') === `${uniqueProjectName}-n8n`,
				);
				if (current) {
					await current.stop();
					resources.untrackContainer(current);
					const allIndex = containers.indexOf(current);
					if (allIndex !== -1) containers.splice(allIndex, 1);
					const n8nIndex = n8nContainers.indexOf(current);
					if (n8nIndex !== -1) n8nContainers.splice(n8nIndex, 1);
					storageContainers.delete(current);
				}
				const keepCustomCaCerts = options.mountCustomCaCerts ?? true;
				const endAcquisition = resources.beginAcquisition();
				const replacementDeadline = new StartupDeadline(startupDeadlineMs);
				try {
					await createN8NInstances({
						mains: 1,
						workers: 0,
						projectName: uniqueProjectName,
						network,
						serviceEnvironment: environment,
						userEnvironment: replacementUserEnv,
						unsetEnv,
						usePostgres,
						// Without this the replacement main drops the engine-v2 module, and a
						// workflow that still asks for engine v2 fails far from the cause.
						engine,
						engineAuthSecret,
						engineTlsFiles,
						// The engine containers are not replaced: they keep running against
						// the new main.
						reuseEngine: true,
						baseUrl,
						// The same host port keeps `baseUrl` valid across the swap.
						allocatedPort: allocatedMainPort,
						resourceQuota,
						filesToMount,
						stackFiles,
						coverageHostDir,
						registerContainer: registerN8NContainer,
						startupDeadline: replacementDeadline,
						image: options.image,
						userHomeHostDir,
						// Keep the storage directory across the swap.
						binaryDataHostDir,
						customCertificatesHostDir: keepCustomCaCerts ? customCertificatesHostDir : undefined,
						customCaCerts: keepCustomCaCerts ? customCaCerts : undefined,
						user,
						n8nContainer,
						startupTimeoutMs,
						abortOnContainerExit: options.abortOnContainerExit,
						disableReuse: true,
					});
				} finally {
					replacementDeadline.dispose();
					endAcquisition();
				}
			},
			mainUrls,
			internalMainUrls,
			processUrls,
			startupDiagnostics: n8nResult.diagnostics,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (error instanceof N8NStartupError) {
			recordStartupFailure(
				uniqueProjectName,
				error.diagnostics,
				message,
				telemetry.failurePhaseValue,
			);
		}
		telemetry.setFailurePhase('stack-startup');
		telemetry.flush(false, message);
		const cleanup = await resources.dispose();
		attachCleanupReport(error, cleanup);
		throw error;
	} finally {
		startupDeadline.dispose();
	}
}

function attachCleanupReport(error: unknown, cleanup: CleanupReport): void {
	if (cleanup.failures.length === 0 && cleanup.remaining.length === 0) return;
	const details = cleanupDetails(cleanup);
	if (error instanceof Error) {
		error.message = `${error.message} Cleanup: ${details}`;
	} else {
		console.error(`Stack startup failed. Cleanup: ${details}`);
	}
}

function cleanupDetails(cleanup: CleanupReport): string {
	return [
		...cleanup.failures.map(({ resource, error: failure }) => `${resource}: ${failure.message}`),
		...cleanup.remaining.map((resource) => `${resource} remains`),
	].join('; ');
}
