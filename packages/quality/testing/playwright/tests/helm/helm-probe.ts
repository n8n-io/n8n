import { isRecord } from '@n8n/utils/is-record';
import { sleep } from '@n8n/utils/sleep';
import { test } from '@playwright/test';
import {
	createHelmStack,
	evaluatePodReplacement,
	parsePodStatuses,
	pollHealthEndpoint,
	S3Client,
	type HelmMainPodEndpoint,
	type HelmPodStatus,
	type HelmProfileName,
	type HelmS3Config,
	type HelmStack,
	type HelmStackInfo,
} from 'n8n-containers';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';

import { INSTANCE_OWNER_CREDENTIALS } from '../../config/test-users';
import { DeploymentProbe, type BinaryRoundTripWorkflow } from '../deployment/probe';

const execFileAsync = promisify(execFile);

export type HelmBinaryRoundTripWorkflow = BinaryRoundTripWorkflow;

export interface HelmPodSummary {
	name: string;
	uid: string;
	containers: Record<string, string>;
}

export interface HelmPodReplacementResult {
	deletedPod: HelmPodSummary;
	replacementPod: HelmPodSummary;
	/** Elapsed ms from delete request until Kubernetes created a replacement pod. */
	replacementCreatedMs: number;
	/** Elapsed ms from delete request until the replacement pod reached Running + Ready. */
	podReadyMs: number;
	/** Elapsed ms from delete request until the deleted pod exited the cluster. */
	oldPodTerminatedMs: number;
	/**
	 * Elapsed ms from delete request until full recovery: replacement pod Ready,
	 * deleted pod terminated, and optional HTTP readiness endpoint returning 200.
	 */
	readinessDurationMs: number;
}

export interface HelmProfileContext {
	info: HelmStackInfo;
	probe: DeploymentProbe;
	version: string;
}

export function extractBinaryDataId(
	runData: Record<string, unknown>,
	nodeName: string,
	binaryPropertyName: string,
): string {
	const nodeRuns = runData[nodeName];
	const firstRun = Array.isArray(nodeRuns) ? nodeRuns[0] : null;
	const data = isRecord(firstRun) && isRecord(firstRun.data) ? firstRun.data : null;
	const main = data && Array.isArray(data.main) ? data.main : null;
	const firstBranch = main && Array.isArray(main[0]) ? main[0] : null;
	const firstItem = firstBranch && isRecord(firstBranch[0]) ? firstBranch[0] : null;
	const binary = firstItem && isRecord(firstItem.binary) ? firstItem.binary : null;
	const prop = binary && isRecord(binary[binaryPropertyName]) ? binary[binaryPropertyName] : null;
	const id = prop && typeof prop.id === 'string' ? prop.id : '';
	if (!id) {
		throw new Error(
			`No binary data id found at runData["${nodeName}"][0].data.main[0][0].binary["${binaryPropertyName}"]`,
		);
	}
	return id;
}

// -- Kubernetes helpers -------------------------------------------------------

async function kubectl(
	kubeConfigPath: string,
	args: string[],
	timeoutMs = 30_000,
): Promise<string> {
	const { stdout } = await execFileAsync('kubectl', args, {
		env: { ...process.env, KUBECONFIG: kubeConfigPath },
		encoding: 'utf8',
		maxBuffer: 20 * 1024 * 1024,
		timeout: timeoutMs,
	});
	return stdout;
}

async function helmCli(
	kubeConfigPath: string,
	args: string[],
	timeoutMs = 30_000,
): Promise<string> {
	const { stdout } = await execFileAsync('helm', args, {
		env: { ...process.env, KUBECONFIG: kubeConfigPath },
		encoding: 'utf8',
		maxBuffer: 20 * 1024 * 1024,
		timeout: timeoutMs,
	});
	return stdout;
}

/** Return Running, Ready, non-terminating pods matching `selector` with their UID and container images. */
export async function getReadyPodDetails(
	kubeConfigPath: string,
	selector: string,
): Promise<HelmPodSummary[]> {
	const raw = await kubectl(kubeConfigPath, ['get', 'pods', '-l', selector, '-o', 'json']);
	return parsePodStatuses(raw)
		.filter((pod) => pod.ready)
		.map(({ name, uid, containers }) => ({ name, uid, containers }));
}

/**
 * Delete a pod and wait until Kubernetes creates a ready replacement pod,
 * terminates the deleted pod, and (when provided) serves HTTP 200 on `readinessUrl`.
 */
export async function deletePodAndWaitForReplacement(
	kubeConfigPath: string,
	options: {
		selector: string;
		pod: HelmPodSummary;
		initialPodUids: ReadonlySet<string>;
		readinessUrl?: string;
		timeoutMs?: number;
		pollMs?: number;
	},
): Promise<HelmPodReplacementResult> {
	const timeoutMs = options.timeoutMs ?? 180_000;
	const pollMs = options.pollMs ?? 500;
	const deleteStartedAt = Date.now();
	const deadline = deleteStartedAt + timeoutMs;

	await kubectl(
		kubeConfigPath,
		['delete', 'pod', options.pod.name, '--wait=false'],
		Math.min(30_000, timeoutMs),
	);

	let replacementCreatedAt: number | undefined;
	let podReadyAt: number | undefined;
	let oldPodTerminatedAt: number | undefined;
	let readyReplacementPod: HelmPodStatus | undefined;
	let lastPods: HelmPodStatus[] = [];
	let lastError: string | undefined;

	while (Date.now() < deadline) {
		const remainingMs = deadline - Date.now();
		if (remainingMs <= 0) break;
		try {
			const raw = await kubectl(
				kubeConfigPath,
				['get', 'pods', '-l', options.selector, '-o', 'json'],
				Math.min(30_000, Math.max(1_000, remainingMs)),
			);
			const now = Date.now();
			lastPods = parsePodStatuses(raw);
			lastError = undefined;

			const state = evaluatePodReplacement(lastPods, options.pod.uid, options.initialPodUids);
			if (state.replacementPod && replacementCreatedAt === undefined) {
				replacementCreatedAt = now;
			}
			if (state.readyReplacementPod) {
				podReadyAt ??= now;
			} else {
				podReadyAt = undefined;
			}
			if (state.oldPodPresent) {
				oldPodTerminatedAt = undefined;
			} else {
				oldPodTerminatedAt ??= now;
			}

			if (state.readyReplacementPod && !state.oldPodPresent) {
				readyReplacementPod = state.readyReplacementPod;
				break;
			}
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}

		const waitMs = Math.min(pollMs, Math.max(0, deadline - Date.now()));
		if (waitMs > 0) {
			await sleep(waitMs);
		}
	}

	if (!readyReplacementPod || podReadyAt === undefined || oldPodTerminatedAt === undefined) {
		const podSummary = lastPods
			.map(
				(pod) =>
					`${pod.name} (uid=${pod.uid}, phase=${pod.phase}, ready=${pod.ready}, terminating=${pod.terminating})`,
			)
			.join('; ');
		const errorDetail = lastError ? ` Last kubectl error: ${lastError}` : '';
		throw new Error(
			`Replacement for pod ${options.pod.name} (selector "${options.selector}") did not become ready and replace the deleted pod within ${timeoutMs}ms. Pods: [${podSummary}].${errorDetail}`,
		);
	}

	if (options.readinessUrl) {
		const remainingMs = deadline - Date.now();
		if (remainingMs <= 0) {
			throw new Error(
				`Timed out before checking readiness endpoint ${options.readinessUrl}/healthz/readiness after pod ${options.pod.name} replacement`,
			);
		}
		await pollHealthEndpoint(options.readinessUrl, remainingMs, undefined, pollMs);
	}

	const readyCompleteAt = Date.now();

	return {
		deletedPod: options.pod,
		replacementPod: {
			name: readyReplacementPod.name,
			uid: readyReplacementPod.uid,
			containers: readyReplacementPod.containers,
		},
		replacementCreatedMs: (replacementCreatedAt ?? podReadyAt) - deleteStartedAt,
		podReadyMs: podReadyAt - deleteStartedAt,
		oldPodTerminatedMs: oldPodTerminatedAt - deleteStartedAt,
		readinessDurationMs: readyCompleteAt - deleteStartedAt,
	};
}

/** Record pod replacement and readiness durations in Playwright test annotations and output. */
export function recordPodReplacementMetrics(
	component: 'worker' | 'webhook-processor',
	result: HelmPodReplacementResult,
): void {
	test.info().annotations.push(
		{ type: `${component}-deleted-pod`, description: result.deletedPod.name },
		{ type: `${component}-replacement-pod`, description: result.replacementPod.name },
		{
			type: `${component}-replacement-created-ms`,
			description: String(result.replacementCreatedMs),
		},
		{
			type: `${component}-pod-ready-ms`,
			description: String(result.podReadyMs),
		},
		{
			type: `${component}-old-pod-terminated-ms`,
			description: String(result.oldPodTerminatedMs),
		},
		{
			type: `${component}-readiness-duration-ms`,
			description: String(result.readinessDurationMs),
		},
	);
	console.log(
		`[helm-replacement] component=${component} deleted=${result.deletedPod.name} replacement=${result.replacementPod.name} replacementCreatedMs=${result.replacementCreatedMs} podReadyMs=${result.podReadyMs} oldPodTerminatedMs=${result.oldPodTerminatedMs} readinessDurationMs=${result.readinessDurationMs}`,
	);
}

/** Return the UID of a PersistentVolumeClaim in the active namespace. */
export async function getPvcUid(kubeConfigPath: string, pvcName: string): Promise<string> {
	return (
		await kubectl(kubeConfigPath, ['get', 'pvc', pvcName, '-o', 'jsonpath={.metadata.uid}'])
	).trim();
}

/** Return the current Helm release revision number (e.g. 1 after install, 2 after upgrade). */
export async function getHelmReleaseRevision(
	kubeConfigPath: string,
	releaseName = 'n8n',
): Promise<number> {
	const raw = await helmCli(kubeConfigPath, ['status', releaseName, '-o', 'json']);
	const parsed: unknown = JSON.parse(raw);
	if (!isRecord(parsed) || typeof parsed.version !== 'number') {
		throw new Error(`Unexpected helm status output for "${releaseName}": ${raw.slice(0, 300)}`);
	}
	return parsed.version;
}

/** Match an execution log message for an exact execution ID (and optional Bull job ID). */
export function executionLogPattern(
	prefix: 'Enqueued execution' | 'Worker started execution' | 'Worker finished execution',
	executionId: string,
	jobId?: string,
): RegExp {
	const escapedId = executionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	if (jobId === undefined) {
		return new RegExp(`${prefix} ${escapedId}\\b`);
	}
	const escapedJobId = jobId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`${prefix} ${escapedId} \\(job ${escapedJobId}\\)`);
}

/** Read the monotonic Bull job counter (`bull:jobs:id`) from the cluster's Redis fixture. */
export async function readRedisBullJobCounter(kubeConfigPath: string): Promise<number> {
	const raw = (
		await kubectl(kubeConfigPath, [
			'exec',
			'deployment/redis',
			'--',
			'redis-cli',
			'--raw',
			'GET',
			'bull:jobs:id',
		])
	).trim();
	if (raw === '') {
		return 0;
	}
	if (!/^\d+$/.test(raw)) {
		throw new Error(`Unexpected Redis bull:jobs:id value: "${raw}"`);
	}
	return Number.parseInt(raw, 10);
}

function matchesLogNeedle(logs: string, needle: string | RegExp): boolean {
	return typeof needle === 'string' ? logs.includes(needle) : needle.test(logs);
}

function formatLogNeedle(needle: string | RegExp): string {
	return typeof needle === 'string' ? needle : needle.toString();
}

/** Return sorted names of all pods matching `selector`, regardless of phase or readiness. */
export async function getPodsBySelector(
	kubeConfigPath: string,
	selector: string,
): Promise<string[]> {
	const raw = await kubectl(kubeConfigPath, [
		'get',
		'pods',
		'-l',
		selector,
		'-o',
		'jsonpath={.items[*].metadata.name}',
	]);
	return raw.trim().split(/\s+/).filter(Boolean).sort();
}

export async function getPodLogs(
	kubeConfigPath: string,
	podName: string,
	container?: string,
): Promise<string> {
	const args = ['logs', podName];
	if (container) {
		args.push('-c', container);
	}
	return await kubectl(kubeConfigPath, args);
}

export async function waitForPodLogsContaining(
	kubeConfigPath: string,
	podName: string,
	expectedNeedles: Array<string | RegExp>,
	options: { container?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<string> {
	const timeoutMs = options.timeoutMs ?? 20_000;
	const pollMs = options.pollMs ?? 500;
	const deadline = Date.now() + timeoutMs;
	let lastLogs = '';
	let lastError: string | undefined;

	while (Date.now() < deadline) {
		try {
			lastLogs = await getPodLogs(kubeConfigPath, podName, options.container);
			lastError = undefined;
			if (expectedNeedles.every((needle) => matchesLogNeedle(lastLogs, needle))) {
				return lastLogs;
			}
		} catch (error) {
			lastError = error instanceof Error ? error.message : String(error);
		}
		await sleep(pollMs);
	}

	const missing = expectedNeedles
		.filter((needle) => !matchesLogNeedle(lastLogs, needle))
		.map(formatLogNeedle);
	const errorDetail = lastError ? `\nLast kubectl error: ${lastError}` : '';
	throw new Error(
		`Pod ${podName} logs did not contain ${JSON.stringify(missing)} within ${timeoutMs}ms.${errorDetail}\nTail:\n${lastLogs.slice(-2000)}`,
	);
}

export async function waitForAnyPodLogContaining(
	kubeConfigPath: string,
	podNames: string[],
	expectedNeedle: string | RegExp,
	options: { container?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<{ matchingPods: string[]; logsByPod: Record<string, string> }> {
	const timeoutMs = options.timeoutMs ?? 20_000;
	const pollMs = options.pollMs ?? 500;
	const deadline = Date.now() + timeoutMs;
	let logsByPod: Record<string, string> = {};
	let lastError: string | undefined;

	while (Date.now() < deadline) {
		logsByPod = {};
		const matchingPods: string[] = [];
		let iterationError: string | undefined;
		for (const podName of podNames) {
			try {
				const logs = await getPodLogs(kubeConfigPath, podName, options.container);
				logsByPod[podName] = logs;
				if (matchesLogNeedle(logs, expectedNeedle)) {
					matchingPods.push(podName);
				}
			} catch (error) {
				iterationError = error instanceof Error ? error.message : String(error);
			}
		}
		lastError = iterationError;
		if (matchingPods.length > 0) {
			return { matchingPods, logsByPod };
		}
		await sleep(pollMs);
	}

	const errorDetail = lastError ? ` Last kubectl error: ${lastError}` : '';
	throw new Error(
		`None of pods [${podNames.join(', ')}] logged ${JSON.stringify(formatLogNeedle(expectedNeedle))} within ${timeoutMs}ms.${errorDetail}`,
	);
}

export async function waitForMainPodsToEnqueueExecutions(
	kubeConfigPath: string,
	podNames: string[],
	executionIds: string[],
	options: { container?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<Record<string, string>> {
	const timeoutMs = options.timeoutMs ?? 20_000;
	const pollMs = options.pollMs ?? 500;
	const deadline = Date.now() + timeoutMs;
	const patternsById = executionIds.map((id) => ({
		id,
		pattern: executionLogPattern('Enqueued execution', id),
	}));
	let lastLogsByPod: Record<string, string> = {};
	let lastError: string | undefined;

	while (Date.now() < deadline) {
		lastLogsByPod = {};
		const matchedByPod: Record<string, string> = {};
		const claimedIds = new Set<string>();
		let iterationError: string | undefined;

		for (const podName of podNames) {
			try {
				const logs = await getPodLogs(kubeConfigPath, podName, options.container);
				lastLogsByPod[podName] = logs;
				const matched = patternsById.find(
					({ id, pattern }) => !claimedIds.has(id) && pattern.test(logs),
				);
				if (matched) {
					matchedByPod[podName] = matched.id;
					claimedIds.add(matched.id);
				}
			} catch (error) {
				iterationError = error instanceof Error ? error.message : String(error);
			}
		}
		lastError = iterationError;

		if (Object.keys(matchedByPod).length === podNames.length) {
			return matchedByPod;
		}
		await sleep(pollMs);
	}

	const summaries = podNames
		.map((podName) => `--- ${podName} ---\n${(lastLogsByPod[podName] ?? '').slice(-1000)}`)
		.join('\n');
	const errorDetail = lastError ? `\nLast kubectl error: ${lastError}` : '';
	throw new Error(
		`Expected each main pod [${podNames.join(', ')}] to enqueue a distinct execution from [${executionIds.join(', ')}] within ${timeoutMs}ms.${errorDetail}\n${summaries}`,
	);
}

export function createHelmS3Client(s3: HelmS3Config): S3Client {
	return new S3Client(s3.endpoint, {
		region: s3.region,
		credentials: s3.credentials,
	});
}

// -- Attached vs self-managed stack lifecycle ---------------------------------

function isHelmMainPodEndpoint(value: unknown): value is HelmMainPodEndpoint {
	return isRecord(value) && typeof value.name === 'string' && typeof value.url === 'string';
}

function parseHelmStackInfoFile(filePath: string): HelmStackInfo {
	const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
	if (
		!isRecord(parsed) ||
		typeof parsed.baseUrl !== 'string' ||
		typeof parsed.kubeConfigPath !== 'string' ||
		typeof parsed.example !== 'string'
	) {
		throw new Error(`Invalid Helm stack info JSON in ${filePath}`);
	}
	const mainPods = Array.isArray(parsed.mainPods)
		? parsed.mainPods.filter(isHelmMainPodEndpoint)
		: [];
	const mainUrls = Array.isArray(parsed.mainUrls)
		? parsed.mainUrls.filter((entry): entry is string => typeof entry === 'string')
		: mainPods.map((pod) => pod.url);
	const s3 =
		isRecord(parsed.s3) &&
		typeof parsed.s3.endpoint === 'string' &&
		typeof parsed.s3.bucket === 'string' &&
		typeof parsed.s3.region === 'string' &&
		isRecord(parsed.s3.credentials) &&
		typeof parsed.s3.credentials.accessKeyId === 'string' &&
		typeof parsed.s3.credentials.secretAccessKey === 'string'
			? {
					endpoint: parsed.s3.endpoint,
					bucket: parsed.s3.bucket,
					region: parsed.s3.region,
					credentials: {
						accessKeyId: parsed.s3.credentials.accessKeyId,
						secretAccessKey: parsed.s3.credentials.secretAccessKey,
					},
				}
			: undefined;

	return {
		baseUrl: parsed.baseUrl,
		kubeConfigPath: parsed.kubeConfigPath,
		example: parsed.example,
		profile: typeof parsed.profile === 'string' ? (parsed.profile as HelmProfileName) : undefined,
		mainUrls,
		mainPods,
		webhookUrl: typeof parsed.webhookUrl === 'string' ? parsed.webhookUrl : undefined,
		s3,
		n8nImage: typeof parsed.n8nImage === 'string' ? parsed.n8nImage : undefined,
		upgradeTargetImage:
			typeof parsed.upgradeTargetImage === 'string' ? parsed.upgradeTargetImage : undefined,
		helmChartRepo: typeof parsed.helmChartRepo === 'string' ? parsed.helmChartRepo : undefined,
		helmChartRef: typeof parsed.helmChartRef === 'string' ? parsed.helmChartRef : undefined,
	};
}

function readAttachedStackInfo(): HelmStackInfo | undefined {
	const infoPath = process.env.N8N_HELM_STACK_INFO?.trim();
	if (infoPath) {
		return parseHelmStackInfoFile(infoPath);
	}
	return undefined;
}

async function attachFailureDiagnostics(kubeConfigPath: string): Promise<void> {
	const testInfo = test.info();
	const snapshots: Array<[string, string[]]> = [
		['k8s-pods.txt', ['get', 'pods', '-o', 'wide']],
		['k8s-services.txt', ['get', 'svc', '-o', 'wide']],
		['k8s-pvc.txt', ['get', 'pvc', '-o', 'wide']],
		['k8s-events.txt', ['get', 'events', '--sort-by=.lastTimestamp']],
		[
			'k8s-n8n-logs.txt',
			['logs', '-l', 'app.kubernetes.io/name=n8n', '--all-containers', '--tail=200'],
		],
		['k8s-localstack-logs.txt', ['logs', '-l', 'app=localstack', '--all-containers', '--tail=200']],
	];

	for (const [name, args] of snapshots) {
		try {
			const output = await kubectl(kubeConfigPath, args);
			if (output.trim()) {
				await testInfo.attach(name, { body: output, contentType: 'text/plain' });
			}
		} catch {
			// Best-effort failure diagnostics
		}
	}

	try {
		const history = await helmCli(kubeConfigPath, ['history', 'n8n']);
		if (history.trim()) {
			await testInfo.attach('helm-history.txt', { body: history, contentType: 'text/plain' });
		}
	} catch {
		// Best-effort failure diagnostics
	}
}

const PLAIN_EXAMPLE_PROFILES = new Set<HelmProfileName>(['standalone', 'minimal']);

/**
 * Run a Helm profile spec against an attached Helm stack (`N8N_HELM_STACK_INFO`)
 * or boot and tear down a self-managed K3s + Helm stack for `profile`.
 */
export async function withHelmProfile(
	profile: HelmProfileName,
	run: (ctx: HelmProfileContext) => Promise<void>,
): Promise<void> {
	const attached = readAttachedStackInfo();
	const matchesPlainExample =
		attached !== undefined &&
		attached.profile === undefined &&
		PLAIN_EXAMPLE_PROFILES.has(profile) &&
		attached.example === profile;
	if (attached && attached.profile !== profile && !matchesPlainExample) {
		const actual = attached.profile
			? `profile "${attached.profile}"`
			: `example "${attached.example}" (no profile)`;
		throw new Error(`Attached Helm stack runs ${actual}, but this spec requires "${profile}"`);
	}
	let ownedStack: HelmStack | undefined;
	let info: HelmStackInfo | undefined = attached;
	let probe: DeploymentProbe | undefined;

	try {
		if (!info) {
			await test.step(`Start Helm stack (${profile})`, async () => {
				ownedStack = await createHelmStack({ profile });
				info = ownedStack;
			});
		}

		if (!info) {
			throw new Error(`Helm stack for profile "${profile}" failed to initialize`);
		}
		const activeInfo = info;

		let version = 'unknown';
		await test.step('Sign in', async () => {
			probe = await DeploymentProbe.create(activeInfo.baseUrl, {
				owner: INSTANCE_OWNER_CREDENTIALS,
				browserId: 'helm-probe',
				readinessTimeoutMs: 30_000,
				echoPrefix: 'helm',
			});
			const result = await probe.signIn();
			version = result.version;
		});

		if (!probe) {
			throw new Error('Helm probe failed to initialize');
		}
		await run({ info: activeInfo, probe, version });
	} catch (error) {
		if (info?.kubeConfigPath) {
			await attachFailureDiagnostics(info.kubeConfigPath);
		}
		throw error;
	} finally {
		await probe?.dispose().catch(() => undefined);
		await ownedStack?.stop().catch(() => undefined);
	}
}
