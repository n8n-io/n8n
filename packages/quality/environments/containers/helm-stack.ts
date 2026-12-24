import { K3sContainer, type StartedK3sContainer } from '@testcontainers/k3s';
import {
	exec as execCallback,
	execFile as execFileCallback,
	execFileSync,
} from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

import {
	buildComponentNodePortServiceManifest,
	buildHelmSetFlags,
	buildHelmUpgradeArgs,
	buildLocalStackManifest,
	buildMainPodServiceManifest,
	DEFAULT_CHART_REF,
	DEFAULT_CHART_REPO,
	DEFAULT_HELM_RELEASE_NAME,
	DEFAULT_STARTUP_TIMEOUT_MS,
	deriveRunnersImage,
	getExposedNodePorts,
	isLocalStackS3Healthy,
	LICENSE_SECRET_NAME,
	LOCALSTACK_NODE_PORT,
	LOCALSTACK_S3_CREDENTIALS,
	LOCALSTACK_S3_REGION,
	LOCALSTACK_S3_SERVICE_HOST,
	MAIN_POD_NODE_PORT_BASE,
	N8N_NODE_PORT,
	parsePodStatuses,
	resolveChartFiles,
	resolveHelmStackOptions,
	resolveHelmWaitTimeout,
	S3_SECRET_NAME,
	WEBHOOK_NODE_PORT,
	writeProfileValuesFile,
	type HelmMainPodEndpoint,
	type HelmS3Config,
	type HelmStack,
	type HelmStackConfig,
} from './helm-helpers';
import { S3Client } from './services/localstack';
import { StartupDeadline } from './startup-deadline';
import { TEST_CONTAINER_IMAGES } from './test-containers';

export type {
	HelmMainPodEndpoint,
	HelmProfileName,
	HelmS3Config,
	HelmStack,
	HelmStackConfig,
	HelmStackInfo,
} from './helm-helpers';

export interface UpgradeHelmReleaseOptions {
	/** Path to the cluster kubeconfig */
	kubeConfigPath: string;
	/** Main n8n NodePort base URL to verify readiness against after upgrade */
	baseUrl: string;
	/** Candidate n8n Docker image to upgrade to (runners image is derived automatically) */
	targetImage: string;
	/** Helm release name (default: 'n8n') */
	releaseName?: string;
	/** Git repo URL for the Helm chart (default: n8n-io/n8n-hosting) */
	helmChartRepo?: string;
	/** Git ref for the Helm chart (default: the pinned tag) */
	helmChartRef?: string;
	/** Optional webhook processor NodePort URL to verify readiness against after upgrade */
	webhookUrl?: string;
	/** Total upgrade timeout in ms (default: 300_000) */
	timeoutMs?: number;
	/** Optional abort signal */
	signal?: AbortSignal;
}

const execAsync = promisify(execCallback);
const execFileAsync = promisify(execFileCallback);

const HEALTH_POLL_INTERVAL_MS = 2_000;
const POLL_REQUEST_TIMEOUT_MS = 10_000;
const CONTAINERD_READY_TIMEOUT_MS = 30_000;
const K3S_STARTUP_TIMEOUT_MS = 120_000;
const CANCELLED_START_CLEANUP_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_MS = 600_000;

function createPollRequestSignal(remainingMs: number, signal?: AbortSignal): AbortSignal {
	const timeoutSignal = AbortSignal.timeout(
		Math.max(1, Math.min(remainingMs, POLL_REQUEST_TIMEOUT_MS)),
	);
	return signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
}

// -- Logging ------------------------------------------------------------------

function log(message: string) {
	const timestamp = new Date().toISOString().slice(11, 19);
	console.log(`[helm-stack ${timestamp}] ${message}`);
}

// -- Host command execution ---------------------------------------------------

/** Execute a shell command on the host with the given environment. Returns stdout or throws with stderr. */
async function execOnHost(
	cmd: string,
	env: NodeJS.ProcessEnv,
	description: string,
	deadline: StartupDeadline,
): Promise<string> {
	deadline.throwIfAborted();
	try {
		const { stdout } = await execAsync(cmd, {
			env,
			encoding: 'utf-8',
			timeout: Math.min(COMMAND_TIMEOUT_MS, Math.max(1, deadline.remainingMs)),
			signal: deadline.signal,
		});
		deadline.throwIfAborted();
		return stdout;
	} catch (error: unknown) {
		const stderr = (error as { stderr?: string }).stderr ?? '';
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`${description} failed:\n${stderr || message}`);
	}
}

/** Execute a binary on the host without shell interpolation. */
async function execFileOnHost(
	file: string,
	args: string[],
	env: NodeJS.ProcessEnv,
	description: string,
	deadline: StartupDeadline,
	options: { cwd?: string; input?: string } = {},
): Promise<string> {
	deadline.throwIfAborted();
	try {
		const promise = execFileAsync(file, args, {
			env,
			cwd: options.cwd,
			encoding: 'utf-8',
			maxBuffer: 20 * 1024 * 1024,
			timeout: Math.min(COMMAND_TIMEOUT_MS, Math.max(1, deadline.remainingMs)),
			signal: deadline.signal,
		});
		if (options.input !== undefined && promise.child.stdin) {
			promise.child.stdin.on('error', () => {
				// Ignore EPIPE when the child exits before consuming stdin; execFileAsync reports the exit error.
			});
			promise.child.stdin.end(options.input);
		}
		const { stdout } = await promise;
		deadline.throwIfAborted();
		return stdout;
	} catch (error: unknown) {
		const stderr = (error as { stderr?: string }).stderr ?? '';
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`${description} failed:\n${stderr || message}`);
	}
}

async function kubectlApplyManifest(
	manifest: string,
	env: NodeJS.ProcessEnv,
	description: string,
	deadline: StartupDeadline,
): Promise<void> {
	await execFileOnHost('kubectl', ['apply', '-f', '-'], env, description, deadline, {
		input: manifest,
	});
}

async function exposeComponentNodePort(
	serviceName: string,
	component: 'main' | 'webhook-processor',
	nodePort: number,
	env: NodeJS.ProcessEnv,
	deadline: StartupDeadline,
	releaseName = DEFAULT_HELM_RELEASE_NAME,
): Promise<void> {
	log(`Exposing ${component} pods via NodePort Service ${serviceName} (${nodePort})...`);
	const manifest = buildComponentNodePortServiceManifest({
		name: serviceName,
		component,
		nodePort,
		releaseName,
	});
	await kubectlApplyManifest(manifest, env, `Expose ${serviceName} NodePort service`, deadline);
}

async function dumpClusterDiagnostics(
	env: NodeJS.ProcessEnv,
	options: { localstackS3?: boolean; releaseName?: string; signal?: AbortSignal } = {},
): Promise<void> {
	const debugDeadline = new StartupDeadline(30_000, options.signal);
	try {
		if (options.releaseName) {
			const helmHistory = await execFileOnHost(
				'helm',
				['history', options.releaseName],
				env,
				'debug helm history',
				debugDeadline,
			).catch(() => '');
			if (helmHistory.trim()) {
				console.error('\n--- Helm History ---');
				console.error(helmHistory);
			}
		}

		const podStatus = await execOnHost(
			'kubectl get pods -o wide 2>/dev/null || true',
			env,
			'debug',
			debugDeadline,
		);
		console.error('\n--- Pod Status ---');
		console.error(podStatus);

		const podLogs = await execOnHost(
			'kubectl logs -l app.kubernetes.io/name=n8n --all-containers --tail=50 2>/dev/null || true',
			env,
			'debug',
			debugDeadline,
		);
		if (podLogs.trim()) {
			console.error('\n--- Pod Logs ---');
			console.error(podLogs);
		}

		if (options.localstackS3) {
			const localstackLogs = await execOnHost(
				'kubectl logs -l app=localstack --all-containers --tail=50 2>/dev/null || true',
				env,
				'debug',
				debugDeadline,
			);
			if (localstackLogs.trim()) {
				console.error('\n--- LocalStack Logs ---');
				console.error(localstackLogs);
			}
		}

		const events = await execOnHost(
			'kubectl get events --sort-by=.lastTimestamp 2>/dev/null || true',
			env,
			'debug',
			debugDeadline,
		);
		console.error('\n--- Events ---');
		console.error(events);
		console.error('----------------\n');
	} catch {
		// Best-effort debugging output
	} finally {
		debugDeadline.dispose();
	}
}

// -- Image preloading (must run inside K3s containerd) ------------------------

async function preloadImage(
	container: StartedK3sContainer,
	imageName: string,
	deadline: StartupDeadline,
): Promise<void> {
	// Try crictl pull first (fast for public registry images like GHCR).
	// Falls back to docker save + ctr import for local-only images (e.g. n8nio/n8n:local).
	log(`Pulling ${imageName} inside K3s...`);
	const pullResult = await deadline.run(
		async () => await container.exec(['crictl', 'pull', imageName]),
	);
	if (pullResult.exitCode !== 0) {
		log('Registry pull failed, importing from local Docker...');
		const tarPath = join(
			tmpdir(),
			`n8n-helm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tar`,
		);
		try {
			await execFileOnHost(
				'docker',
				['save', imageName, '-o', tarPath],
				process.env,
				`Save ${imageName}`,
				deadline,
			);
			await execFileOnHost(
				'docker',
				['cp', tarPath, `${container.getId()}:/tmp/n8n-image.tar`],
				process.env,
				`Copy ${imageName}`,
				deadline,
			);

			const importResult = await deadline.run(
				async () =>
					await container.exec([
						'ctr',
						'--namespace',
						'k8s.io',
						'images',
						'import',
						'/tmp/n8n-image.tar',
					]),
			);
			if (importResult.exitCode !== 0) {
				throw new Error(`ctr import failed: ${importResult.output}`);
			}
			await deadline.run(async () => await container.exec(['rm', '-f', '/tmp/n8n-image.tar']));
		} finally {
			try {
				unlinkSync(tarPath);
			} catch (cleanupError: unknown) {
				log(
					`Warning: failed to clean up temp file ${tarPath}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
				);
			}
		}
	}

	const { output } = await deadline.run(async () => await container.exec(['crictl', 'images']));
	log(`Available images after preload:\n${output}`);
}

// -- Chart download -----------------------------------------------------------

async function cloneChartToHost(
	repo: string,
	ref: string,
	deadline: StartupDeadline,
): Promise<string> {
	log(`Downloading chart from ${repo} @ ${ref}...`);
	const dir = mkdtempSync(join(tmpdir(), 'n8n-chart-'));
	let archiveDir: string | undefined;
	const repoPath = repo.replace('https://github.com/', '').replace('.git', '');
	const tarUrl = `https://github.com/${repoPath}/archive/${ref}.tar.gz`;

	try {
		archiveDir = mkdtempSync(join(tmpdir(), 'n8n-chart-archive-'));
		const archivePath = join(archiveDir, 'chart.tar.gz');
		await execFileOnHost(
			'curl',
			['-fsSL', '-o', archivePath, tarUrl],
			process.env,
			'Download Helm chart',
			deadline,
		);
		await execFileOnHost(
			'tar',
			['xzf', archivePath, '-C', dir, '--strip-components=1'],
			process.env,
			'Extract Helm chart',
			deadline,
		);
	} catch (error) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// Best-effort cleanup.
		}
		throw error;
	} finally {
		if (archiveDir) {
			try {
				rmSync(archiveDir, { recursive: true, force: true });
			} catch {
				// Best-effort cleanup.
			}
		}
	}
	log('Chart downloaded');
	return dir;
}

// -- Cluster secret & fixture helpers -----------------------------------------

/**
 * Create or update the `n8n-license` Secret from files on disk so license
 * credentials never appear in CLI arguments or process listings.
 */
async function syncLicenseSecret(
	license: {
		activationKey?: string;
		cert?: string;
		tenantId?: string;
		chartManagesLicense?: boolean;
	},
	env: NodeJS.ProcessEnv,
	deadline: StartupDeadline,
): Promise<void> {
	if (
		!license.chartManagesLicense &&
		!license.activationKey &&
		!license.cert &&
		!license.tenantId
	) {
		return;
	}
	const secretDir = mkdtempSync(join(tmpdir(), 'n8n-helm-license-'));
	try {
		const args = ['create', 'secret', 'generic', LICENSE_SECRET_NAME];
		const keyPath = join(secretDir, 'license-key');
		writeFileSync(keyPath, license.activationKey ?? '', { mode: 0o600 });
		args.push(`--from-file=license-key=${keyPath}`);

		// Always include tenant-id (empty string when cleared) so chart secretKeyRef mounts without
		// optional: true never fail with CreateContainerConfigError.
		const tenantPath = join(secretDir, 'tenant-id');
		writeFileSync(tenantPath, license.tenantId ?? '', { mode: 0o600 });
		args.push(`--from-file=tenant-id=${tenantPath}`);

		if (license.cert) {
			const certPath = join(secretDir, 'license-cert');
			writeFileSync(certPath, license.cert, { mode: 0o600 });
			args.push(`--from-file=license-cert=${certPath}`);
		}

		args.push('--dry-run=client', '-o', 'yaml');
		const manifest = await execFileOnHost(
			'kubectl',
			args,
			env,
			`Render ${LICENSE_SECRET_NAME} secret`,
			deadline,
		);
		await kubectlApplyManifest(manifest, env, `Apply ${LICENSE_SECRET_NAME} secret`, deadline);
	} finally {
		rmSync(secretDir, { recursive: true, force: true });
	}
}

async function syncLocalStackS3Secret(
	env: NodeJS.ProcessEnv,
	deadline: StartupDeadline,
): Promise<void> {
	const manifest = await execFileOnHost(
		'kubectl',
		[
			'create',
			'secret',
			'generic',
			S3_SECRET_NAME,
			`--from-literal=secret-access-key=${LOCALSTACK_S3_CREDENTIALS.secretAccessKey}`,
			'--dry-run=client',
			'-o',
			'yaml',
		],
		env,
		`Render ${S3_SECRET_NAME} secret`,
		deadline,
	);
	await kubectlApplyManifest(manifest, env, `Apply ${S3_SECRET_NAME} secret`, deadline);
}

async function pollLocalStackS3Ready(
	endpoint: string,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<void> {
	const url = `${endpoint}/_localstack/health`;
	const deadline = Date.now() + timeoutMs;

	while (Date.now() < deadline) {
		signal?.throwIfAborted();
		const remainingMs = deadline - Date.now();
		if (remainingMs <= 0) break;
		try {
			const response = await fetch(url, { signal: createPollRequestSignal(remainingMs, signal) });
			if (response.status === 200) {
				const body = await response.text();
				if (isLocalStackS3Healthy(body)) {
					return;
				}
			} else {
				await response.body?.cancel().catch(() => undefined);
			}
		} catch {
			if (signal?.aborted) signal.throwIfAborted();
		}
		const waitMs = Math.min(HEALTH_POLL_INTERVAL_MS, Math.max(0, deadline - Date.now()));
		if (waitMs > 0) {
			await wait(waitMs, { signal });
		}
	}

	throw new Error(
		`LocalStack S3 health check at ${url} did not report ready within ${timeoutMs / 1000}s`,
	);
}

async function startLocalStackInK3s(
	s3Endpoint: string,
	bucket: string,
	env: NodeJS.ProcessEnv,
	deadline: StartupDeadline,
): Promise<HelmS3Config> {
	log(`Deploying LocalStack S3 (${TEST_CONTAINER_IMAGES.localstack}) inside K3s...`);
	await syncLocalStackS3Secret(env, deadline);

	const manifest = buildLocalStackManifest({
		image: TEST_CONTAINER_IMAGES.localstack,
		nodePort: LOCALSTACK_NODE_PORT,
		region: LOCALSTACK_S3_REGION,
	});
	await kubectlApplyManifest(manifest, env, 'Deploy LocalStack S3', deadline);
	await execFileOnHost(
		'kubectl',
		['rollout', 'status', 'deployment/localstack', '--timeout=180s'],
		env,
		'Wait for LocalStack rollout',
		deadline,
	);
	await pollLocalStackS3Ready(s3Endpoint, Math.min(deadline.remainingMs, 120_000), deadline.signal);

	const credentials = { ...LOCALSTACK_S3_CREDENTIALS };
	const s3Client = new S3Client(s3Endpoint, { region: LOCALSTACK_S3_REGION, credentials });
	try {
		await deadline.run(async (signal) => {
			const bucketSignal = AbortSignal.any([
				signal,
				AbortSignal.timeout(Math.max(1, Math.min(deadline.remainingMs, 30_000))),
			]);
			await s3Client.createBucket(bucket, { abortSignal: bucketSignal });
		});
	} finally {
		s3Client.destroy();
	}
	log(`LocalStack S3 ready at ${s3Endpoint} (bucket: ${bucket})`);

	return {
		endpoint: s3Endpoint,
		bucket,
		region: LOCALSTACK_S3_REGION,
		credentials,
	};
}

async function exposeIndividualMainPods(
	k3s: StartedK3sContainer,
	expectedCount: number,
	env: NodeJS.ProcessEnv,
	deadline: StartupDeadline,
): Promise<HelmMainPodEndpoint[]> {
	const rawPodsJson = await execFileOnHost(
		'kubectl',
		[
			'get',
			'pods',
			'-l',
			'app.kubernetes.io/name=n8n,app.kubernetes.io/component=main',
			'-o',
			'json',
		],
		env,
		'List n8n-main pods',
		deadline,
	);
	const podNames = parsePodStatuses(rawPodsJson)
		.filter((pod) => pod.ready)
		.map((pod) => pod.name);
	if (podNames.length < expectedCount) {
		throw new Error(
			`Expected at least ${expectedCount} n8n-main pods to expose, found ${podNames.length}: ${podNames.join(', ')}`,
		);
	}

	const endpoints: HelmMainPodEndpoint[] = [];
	for (let index = 0; index < expectedCount; index++) {
		const podName = podNames[index];
		const nodePort = MAIN_POD_NODE_PORT_BASE + index;
		await execFileOnHost(
			'kubectl',
			['label', 'pod', podName, `n8n.helm/main-index=${index}`, '--overwrite'],
			env,
			`Label main pod ${podName}`,
			deadline,
		);
		const manifest = buildMainPodServiceManifest({ index, nodePort });
		await kubectlApplyManifest(manifest, env, `Create service for ${podName}`, deadline);

		const hostPort = k3s.getMappedPort(nodePort);
		const url = `http://localhost:${hostPort}`;
		await pollHealthEndpoint(url, Math.min(deadline.remainingMs, 60_000), deadline.signal);
		log(`Exposed main pod ${podName} at ${url} (NodePort ${nodePort} -> host ${hostPort})`);
		endpoints.push({ name: podName, url });
	}
	return endpoints;
}

// -- Health check -------------------------------------------------------------

export async function pollHealthEndpoint(
	baseUrl: string,
	timeoutMs: number,
	signal?: AbortSignal,
	pollIntervalMs = HEALTH_POLL_INTERVAL_MS,
): Promise<void> {
	const url = `${baseUrl}/healthz/readiness`;
	const deadline = Date.now() + timeoutMs;

	while (Date.now() < deadline) {
		signal?.throwIfAborted();
		const remainingMs = deadline - Date.now();
		if (remainingMs <= 0) break;
		try {
			const response = await fetch(url, { signal: createPollRequestSignal(remainingMs, signal) });
			await response.body?.cancel().catch(() => undefined);
			if (response.status === 200) {
				return;
			}
		} catch {
			if (signal?.aborted) signal.throwIfAborted();
		}
		const waitMs = Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()));
		if (waitMs > 0) {
			await wait(waitMs, { signal });
		}
	}

	throw new Error(`n8n health check at ${url} did not return 200 within ${timeoutMs / 1000}s`);
}

/**
 * Race a non-abortable container `start()` call against `deadline`.
 * If cancelled before `start()` settles, run best-effort immediate cleanup and
 * stop the container if the start promise resolves later.
 */
export async function startContainerWithDeadline<T extends { stop: () => Promise<unknown> }>(
	start: () => Promise<T>,
	deadline: StartupDeadline,
	onCancelled?: () => Promise<void>,
): Promise<T> {
	deadline.throwIfAborted();
	let startPromise: Promise<T> | undefined;
	try {
		return await deadline.run(async () => {
			startPromise = start();
			return await startPromise;
		});
	} catch (error) {
		if (startPromise && deadline.signal.aborted) {
			void startPromise.then(
				async (lateContainer) => {
					try {
						await lateContainer.stop();
					} catch (stopError: unknown) {
						log(
							`Warning: failed to stop K3s after cancelled startup: ${stopError instanceof Error ? stopError.message : String(stopError)}`,
						);
					}
				},
				() => undefined,
			);
			try {
				await onCancelled?.();
			} catch {
				// Best-effort cleanup.
			}
		}
		throw error;
	}
}

// -- Main entry point ---------------------------------------------------------

export async function createHelmStack(config: HelmStackConfig = {}): Promise<HelmStack> {
	const resolved = resolveHelmStackOptions(config);
	const startupDeadline = new StartupDeadline(resolved.startupTimeoutMs, config.signal);

	const {
		profile,
		stackLabel,
		example,
		n8nImage,
		upgradeTargetImage,
		k3sImage,
		helmChartRef,
		helmChartRepo,
		extraValuesFiles,
		profileDefaultValues,
		runPreHook,
		localstackS3,
		s3Bucket,
		exposeMainPods,
		mainReplicaCount,
		exposeWebhookProcessor,
		usesChartLicenseSecret,
		license: resolvedLicense,
		envOverrides,
	} = resolved;

	const containerName = `n8n-helm-${stackLabel}-${Date.now().toString(36)}`;
	const { repository, tag, runnersRepository, runnersImage } = deriveRunnersImage(n8nImage);
	const upgradeTarget = upgradeTargetImage ? deriveRunnersImage(upgradeTargetImage) : undefined;
	const exposedPorts = getExposedNodePorts(resolved);

	log('Starting K3s + Helm stack');
	if (profile) log(`  Profile: ${profile}`);
	log(`  Example: ${example}`);
	log(`  Container: ${containerName}`);
	log(`  n8n image: ${n8nImage}`);
	log(`  Runners image: ${runnersImage}`);
	if (upgradeTargetImage && upgradeTarget) {
		log(`  Upgrade target image: ${upgradeTargetImage}`);
		log(`  Upgrade target runners image: ${upgradeTarget.runnersImage}`);
	}
	if (localstackS3)
		log(`  LocalStack S3: ${TEST_CONTAINER_IMAGES.localstack} (bucket: ${s3Bucket})`);
	log(`  K3s image: ${k3sImage}`);
	log(`  Chart: ${helmChartRepo} @ ${helmChartRef}`);

	let chartDir = '';
	let valuesFiles: string[];
	let preHookPath: string | undefined;
	let k3s: StartedK3sContainer;
	try {
		// Step 1: Download the chart and validate all files/requirements before starting K3s
		chartDir = await cloneChartToHost(helmChartRepo, helmChartRef, startupDeadline);
		const profileValuesFile =
			profile && profileDefaultValues
				? writeProfileValuesFile(chartDir, profile, profileDefaultValues)
				: undefined;
		const chartFiles = resolveChartFiles(chartDir, example, extraValuesFiles, profileValuesFile);
		valuesFiles = chartFiles.valuesFiles;
		preHookPath = chartFiles.preHookPath;

		// Step 2: Start K3s with NodePorts exposed (bypasses flaky kubectl port-forward)
		// Ryuk is disabled so the container survives process exit — clean up via stack:helm:clean.
		log('Starting K3s container (privileged)...');
		k3s = await startContainerWithDeadline(
			async () =>
				await new K3sContainer(k3sImage)
					.withName(containerName)
					.withLabels({
						'n8n.helm': 'true',
						'n8n.helm.example': example,
						...(profile ? { 'n8n.helm.profile': profile } : {}),
					})
					.withExposedPorts(...exposedPorts)
					.withStartupTimeout(
						Math.min(K3S_STARTUP_TIMEOUT_MS, Math.max(1, startupDeadline.remainingMs)),
					)
					.start(),
			startupDeadline,
			async () => {
				await execFileAsync('docker', ['rm', '-f', containerName], {
					timeout: CANCELLED_START_CLEANUP_TIMEOUT_MS,
				});
			},
		);
	} catch (error) {
		if (chartDir) {
			try {
				rmSync(chartDir, { recursive: true, force: true });
			} catch {
				/* ignore */
			}
		}
		startupDeadline.dispose();
		throw error;
	}

	let kubeConfigPath: string | undefined;
	let env: NodeJS.ProcessEnv | undefined;

	try {
		startupDeadline.throwIfAborted();

		const hostPort = k3s.getMappedPort(N8N_NODE_PORT);
		const baseUrl = `http://localhost:${hostPort}`;
		const webhookUrl = exposeWebhookProcessor
			? `http://localhost:${k3s.getMappedPort(WEBHOOK_NODE_PORT)}`
			: undefined;
		const localstackEndpoint = localstackS3
			? `http://localhost:${k3s.getMappedPort(LOCALSTACK_NODE_PORT)}`
			: undefined;
		log(`K3s started (NodePort ${N8N_NODE_PORT} -> host ${hostPort})`);

		// Step 3: Write kubeconfig to a stable path and merge into ~/.kube/config
		const kubeDir = join(homedir(), '.kube');
		mkdirSync(kubeDir, { recursive: true });
		const contextName = `n8n-helm-${stackLabel}`;
		const resolvedKubeConfigPath = join(kubeDir, `${contextName}.yaml`);

		// K3s names everything 'default' — rename to avoid clashing with existing contexts
		const rawKubeconfig = k3s.getKubeConfig();
		const namedKubeconfig = rawKubeconfig
			.replace(/\bname: default\b/g, `name: ${contextName}`)
			.replace(/\bcurrent-context: default\b/, `current-context: ${contextName}`)
			.replace(/\bcluster: default\b/g, `cluster: ${contextName}`)
			.replace(/\buser: default\b/g, `user: ${contextName}`);
		writeFileSync(resolvedKubeConfigPath, namedKubeconfig);
		kubeConfigPath = resolvedKubeConfigPath;

		// Merge into ~/.kube/config so kubectl works without KUBECONFIG env var
		const defaultKubeconfig = join(kubeDir, 'config');
		if (existsSync(defaultKubeconfig)) {
			copyFileSync(defaultKubeconfig, `${defaultKubeconfig}.bak`);
		}
		try {
			const merged = execFileSync('kubectl', ['config', 'view', '--flatten'], {
				env: {
					...process.env,
					KUBECONFIG: existsSync(defaultKubeconfig)
						? `${resolvedKubeConfigPath}:${defaultKubeconfig}`
						: resolvedKubeConfigPath,
				},
				stdio: 'pipe',
				encoding: 'utf-8',
			});
			writeFileSync(defaultKubeconfig, merged);
			execFileSync('kubectl', ['config', 'use-context', contextName], {
				env: { ...process.env, KUBECONFIG: defaultKubeconfig },
				stdio: 'pipe',
			});
			log(`Kubeconfig merged into ~/.kube/config (context: ${contextName})`);
		} catch {
			log(`Warning: could not merge kubeconfig — use: export KUBECONFIG=${resolvedKubeConfigPath}`);
		}

		const clusterEnv: NodeJS.ProcessEnv = { ...process.env, KUBECONFIG: resolvedKubeConfigPath };
		env = clusterEnv;

		// Step 4: Wait for containerd readiness
		log('Waiting for containerd...');
		const deadline = Date.now() + CONTAINERD_READY_TIMEOUT_MS;
		while (Date.now() < deadline) {
			startupDeadline.throwIfAborted();
			const result = await startupDeadline.run(async () => await k3s.exec(['crictl', 'images']));
			if (result.exitCode === 0) break;
			await wait(HEALTH_POLL_INTERVAL_MS, { signal: startupDeadline.signal });
		}

		// Step 5: Preload n8n, runner, and optional upgrade target / LocalStack images into K3s containerd
		await preloadImage(k3s, n8nImage, startupDeadline);
		await preloadImage(k3s, runnersImage, startupDeadline);
		if (upgradeTargetImage && upgradeTarget) {
			await preloadImage(k3s, upgradeTargetImage, startupDeadline);
			await preloadImage(k3s, upgradeTarget.runnersImage, startupDeadline);
		}
		if (localstackS3) {
			await preloadImage(k3s, TEST_CONTAINER_IMAGES.localstack, startupDeadline);
		}
		log('Images preloaded');

		// Step 6: Run the chart's own CI preparation script, so this stack follows the chart
		log('Creating Secrets and starting the Postgres and Redis fixtures...');
		const {
			ACTIVATION_KEY: _ambientActivationKey,
			TENANT_ID: _ambientTenantId,
			...cleanPrepareEnv
		} = clusterEnv;
		const prepareEnv: NodeJS.ProcessEnv = {
			...cleanPrepareEnv,
			...(resolvedLicense.activationKey ? { ACTIVATION_KEY: resolvedLicense.activationKey } : {}),
			...(resolvedLicense.tenantId ? { TENANT_ID: resolvedLicense.tenantId } : {}),
		};
		await execFileOnHost(
			'bash',
			['charts/n8n/ci/prepare-cluster.sh'],
			prepareEnv,
			'Prepare cluster',
			startupDeadline,
			{ cwd: chartDir },
		);

		// Ensure `n8n-license` includes license-key, tenant-id, and license-cert as needed
		// (prepare-cluster.sh only creates it when ACTIVATION_KEY and TENANT_ID are both set).
		await syncLicenseSecret(
			{ ...resolvedLicense, chartManagesLicense: usesChartLicenseSecret },
			clusterEnv,
			startupDeadline,
		);

		// Step 6b: Start LocalStack S3 inside K3s or run the chart's pre-install hook
		let s3: HelmS3Config | undefined;
		if (localstackS3 && localstackEndpoint && s3Bucket) {
			s3 = await startLocalStackInK3s(localstackEndpoint, s3Bucket, clusterEnv, startupDeadline);
		}

		if (runPreHook && preHookPath) {
			log(`Running chart pre-install hook: ${preHookPath}...`);
			await execFileOnHost(
				'bash',
				[preHookPath],
				clusterEnv,
				`Pre-install hook for ${example}`,
				startupDeadline,
				{ cwd: chartDir },
			);
			log('Pre-install hook complete');
		}

		// Step 7: Install the chart with the example, overlay, profile defaults, custom values, and dynamic overrides
		log('Installing Helm chart (this may take a few minutes)...');
		const valuesArgs = valuesFiles.flatMap((file) => ['-f', file]);
		const setFlags = buildHelmSetFlags({
			image: { repository, tag, runnersRepository },
			baseUrl,
			webhookUrl,
			localstackS3:
				localstackS3 && s3Bucket
					? {
							bucket: s3Bucket,
							region: LOCALSTACK_S3_REGION,
							host: LOCALSTACK_S3_SERVICE_HOST,
							accessKeyId: LOCALSTACK_S3_CREDENTIALS.accessKeyId,
						}
					: undefined,
			license: {
				...resolvedLicense,
				chartManagesLicense: usesChartLicenseSecret,
			},
			envOverrides,
		});
		log(`Using values files: ${valuesFiles.join(', ')}`);
		const helmOutput = await execFileOnHost(
			'helm',
			[
				'install',
				DEFAULT_HELM_RELEASE_NAME,
				join(chartDir, 'charts', 'n8n'),
				...valuesArgs,
				...setFlags,
				'--wait',
				'--timeout',
				'5m',
			],
			clusterEnv,
			'Helm install',
			startupDeadline,
		);
		log(`Helm install complete:\n${helmOutput.trim()}`);

		// Chart files are unused after helm install; remove chartDir now so CLI runs do not leak tmp dirs.
		try {
			rmSync(chartDir, { recursive: true, force: true });
			chartDir = '';
		} catch {
			/* ignore */
		}

		// Step 8: Expose n8n components via dedicated NodePort Services so traffic goes through K3s's
		// exposed ports without mutating Helm-managed Services (which conflicts with Helm v4 server-side apply).
		await exposeComponentNodePort(
			'n8n-main-nodeport',
			'main',
			N8N_NODE_PORT,
			clusterEnv,
			startupDeadline,
		);

		if (exposeWebhookProcessor && webhookUrl) {
			await exposeComponentNodePort(
				'n8n-webhook-processor-nodeport',
				'webhook-processor',
				WEBHOOK_NODE_PORT,
				clusterEnv,
				startupDeadline,
			);
		}

		// Step 9: Poll health endpoints and expose individual main pods if requested
		log(`Polling ${baseUrl}/healthz/readiness...`);
		await pollHealthEndpoint(
			baseUrl,
			Math.min(startupDeadline.remainingMs, 120_000),
			startupDeadline.signal,
		);
		log(`n8n main is ready at ${baseUrl}`);

		if (exposeWebhookProcessor && webhookUrl) {
			log(`Polling ${webhookUrl}/healthz/readiness...`);
			await pollHealthEndpoint(
				webhookUrl,
				Math.min(startupDeadline.remainingMs, 120_000),
				startupDeadline.signal,
			);
			log(`n8n webhook processor is ready at ${webhookUrl}`);
		}

		const mainPods = exposeMainPods
			? await exposeIndividualMainPods(k3s, mainReplicaCount, clusterEnv, startupDeadline)
			: [];
		const mainUrls = mainPods.map((pod) => pod.url);

		startupDeadline.dispose();

		return {
			baseUrl,
			kubeConfigPath: resolvedKubeConfigPath,
			example,
			profile,
			mainUrls,
			mainPods,
			webhookUrl,
			s3,
			n8nImage,
			upgradeTargetImage,
			helmChartRepo,
			helmChartRef,
			stop: async () => {
				log('Shutting down...');
				try {
					unlinkSync(resolvedKubeConfigPath);
				} catch {
					/* ignore */
				}
				if (chartDir) {
					try {
						rmSync(chartDir, { recursive: true, force: true });
					} catch {
						/* ignore */
					}
				}
				await k3s.stop();
				log('K3s stopped');
			},
		};
	} catch (error) {
		if (env && !config.signal?.aborted) {
			await dumpClusterDiagnostics(env, { localstackS3, signal: config.signal });
		}

		if (kubeConfigPath) {
			try {
				unlinkSync(kubeConfigPath);
			} catch {
				/* ignore */
			}
		}
		if (chartDir) {
			try {
				rmSync(chartDir, { recursive: true, force: true });
			} catch {
				/* ignore */
			}
		}
		try {
			await k3s.stop();
		} catch (stopError: unknown) {
			log(
				`Warning: failed to stop K3s during startup cleanup: ${stopError instanceof Error ? stopError.message : String(stopError)}`,
			);
		}
		startupDeadline.dispose();
		throw error;
	}
}

/**
 * Upgrade an installed n8n Helm release to a candidate n8n (and matching task-runner) image
 * while preserving existing release values and PersistentVolumeClaims, then wait for rollout readiness.
 */
export async function upgradeHelmRelease(options: UpgradeHelmReleaseOptions): Promise<void> {
	const releaseName = options.releaseName?.trim() || DEFAULT_HELM_RELEASE_NAME;
	const helmChartRepo = options.helmChartRepo?.trim() || DEFAULT_CHART_REPO;
	const helmChartRef = options.helmChartRef?.trim() || DEFAULT_CHART_REF;
	const deadline = new StartupDeadline(
		options.timeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
		options.signal,
	);
	const clusterEnv: NodeJS.ProcessEnv = { ...process.env, KUBECONFIG: options.kubeConfigPath };
	let chartDir = '';

	try {
		const { runnersImage } = deriveRunnersImage(options.targetImage);
		log(
			`Upgrading Helm release "${releaseName}" to ${options.targetImage} (runners: ${runnersImage})...`,
		);
		chartDir = await cloneChartToHost(helmChartRepo, helmChartRef, deadline);
		const upgradeArgs = buildHelmUpgradeArgs({
			releaseName,
			chartPath: join(chartDir, 'charts', 'n8n'),
			targetImage: options.targetImage,
			timeout: resolveHelmWaitTimeout(deadline.remainingMs),
		});

		const helmOutput = await execFileOnHost(
			'helm',
			upgradeArgs,
			clusterEnv,
			'Helm upgrade',
			deadline,
		);
		log(`Helm upgrade complete:\n${helmOutput.trim()}`);

		await execFileOnHost(
			'kubectl',
			['rollout', 'status', 'deployment/n8n-main', '--timeout=180s'],
			clusterEnv,
			'Wait for n8n-main rollout after upgrade',
			deadline,
		);

		log(`Polling ${options.baseUrl}/healthz/readiness after upgrade...`);
		await pollHealthEndpoint(
			options.baseUrl,
			Math.min(deadline.remainingMs, 120_000),
			deadline.signal,
		);
		log(`Upgraded n8n main is ready at ${options.baseUrl}`);

		if (options.webhookUrl) {
			log(`Polling ${options.webhookUrl}/healthz/readiness after upgrade...`);
			await pollHealthEndpoint(
				options.webhookUrl,
				Math.min(deadline.remainingMs, 120_000),
				deadline.signal,
			);
		}
	} catch (error) {
		if (!options.signal?.aborted) {
			await dumpClusterDiagnostics(clusterEnv, { releaseName, signal: options.signal });
		}
		throw error;
	} finally {
		if (chartDir) {
			try {
				rmSync(chartDir, { recursive: true, force: true });
			} catch {
				/* ignore */
			}
		}
		deadline.dispose();
	}
}
