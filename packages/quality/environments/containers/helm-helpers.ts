import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
	formatBucketName,
	validateBucketName,
	type LocalStackCredentials,
} from './services/localstack';
import { TEST_CONTAINER_IMAGES } from './test-containers';

export const DEFAULT_K3S_IMAGE = 'rancher/k3s:v1.32.2-k3s1';
export const DEFAULT_CHART_REPO = 'https://github.com/n8n-io/n8n-hosting.git';
// A tag, not a branch, so that a chart change cannot break this stack unseen.
export const DEFAULT_CHART_REF = 'v2.0.0-rc.2';
export const DEFAULT_EXAMPLE = 'standalone';
export const DEFAULT_STARTUP_TIMEOUT_MS = 300_000;

export const N8N_NODE_PORT = 30080;
export const WEBHOOK_NODE_PORT = 30081;
export const LOCALSTACK_NODE_PORT = 30082;
export const MAIN_POD_NODE_PORT_BASE = 30083;

export const LOCALSTACK_S3_SERVICE_HOST = 'localstack:4566';
export const LOCALSTACK_S3_REGION = 'us-east-1';
export const LOCALSTACK_S3_CREDENTIALS: Readonly<LocalStackCredentials> = Object.freeze({
	accessKeyId: 'test',
	secretAccessKey: 'test',
});

export const DEFAULT_LICENSE_TENANT_ID = '1001';
export const LICENSE_SECRET_NAME = 'n8n-license';
export const S3_SECRET_NAME = 'n8n-s3-secret';

const READY_SERVICE_STATES = new Set(['available', 'running']);
const HELM_VALUES_DIR = resolve(__dirname, 'helm-values');

export type HelmProfileName = 'standalone' | 'minimal' | 'multi-main' | 'webhook-processor' | 's3';

export interface HelmProfileDefinition {
	readonly name: HelmProfileName;
	readonly example: string;
	readonly valuesFiles: readonly string[];
	readonly localstackS3: boolean;
	readonly exposeMainPods: boolean;
	readonly expectedMainReplicas: number;
	readonly exposeWebhookProcessor: boolean;
	readonly requiresLicense: boolean;
}

export const HELM_PROFILES: Readonly<Record<HelmProfileName, HelmProfileDefinition>> = {
	standalone: {
		name: 'standalone',
		example: 'standalone',
		valuesFiles: [],
		localstackS3: false,
		exposeMainPods: false,
		expectedMainReplicas: 1,
		exposeWebhookProcessor: false,
		requiresLicense: false,
	},
	minimal: {
		name: 'minimal',
		example: 'minimal',
		valuesFiles: [],
		localstackS3: false,
		exposeMainPods: false,
		expectedMainReplicas: 1,
		exposeWebhookProcessor: false,
		requiresLicense: false,
	},
	'multi-main': {
		name: 'multi-main',
		example: 'multi-main-queue',
		valuesFiles: [resolve(HELM_VALUES_DIR, 'multi-main.yaml')],
		localstackS3: false,
		exposeMainPods: true,
		expectedMainReplicas: 2,
		exposeWebhookProcessor: false,
		requiresLicense: true,
	},
	'webhook-processor': {
		name: 'webhook-processor',
		example: 'mcp-server',
		valuesFiles: [resolve(HELM_VALUES_DIR, 'webhook-processor.yaml')],
		localstackS3: false,
		exposeMainPods: false,
		expectedMainReplicas: 1,
		exposeWebhookProcessor: true,
		requiresLicense: false,
	},
	s3: {
		name: 's3',
		example: 'production-s3',
		valuesFiles: [],
		localstackS3: true,
		exposeMainPods: false,
		expectedMainReplicas: 2,
		exposeWebhookProcessor: true,
		requiresLicense: true,
	},
};

export interface HelmMainPodEndpoint {
	name: string;
	url: string;
}

export interface HelmS3Config {
	endpoint: string;
	bucket: string;
	region: string;
	credentials: LocalStackCredentials;
}

export interface HelmStackInfo {
	baseUrl: string;
	kubeConfigPath: string;
	example: string;
	profile?: HelmProfileName;
	mainUrls: string[];
	mainPods: HelmMainPodEndpoint[];
	webhookUrl?: string;
	s3?: HelmS3Config;
}

export interface HelmStackConfig {
	/** Named opt-in Helm profile preset. Explicit options override profile defaults. */
	profile?: HelmProfileName;
	/** n8n Docker image to deploy (default: TEST_CONTAINER_IMAGES.n8n) */
	n8nImage?: string;
	/** K3s image (default: rancher/k3s:v1.32.2-k3s1) */
	k3sImage?: string;
	/** Git ref for the n8n-hosting repo (default: the pinned tag) */
	helmChartRef?: string;
	/** Git repo URL for the Helm chart (default: n8n-io/n8n-hosting) */
	helmChartRepo?: string;
	/** Total startup timeout in ms (default: 300_000) */
	startupTimeoutMs?: number;
	/** Chart example to install: a file name in `charts/n8n/examples`, without `.yaml` (default: standalone) */
	example?: string;
	/** Additional custom Helm values files layered after the chart example and CI overlay */
	valuesFiles?: string[];
	/** Run `charts/n8n/ci/install/<example>.pre.sh` when present (default: true unless `localstackS3` is enabled) */
	runPreHook?: boolean;
	/** Deploy LocalStack S3 inside K3s and configure chart `s3.*` values against it (default: false) */
	localstackS3?: boolean;
	/** S3 bucket name to create in LocalStack S3 (default: auto-generated valid bucket name) */
	s3Bucket?: string;
	/** Expose per-pod NodePort services for each main replica (default: false) */
	exposeMainPods?: boolean;
	/** Expected number of main replicas when `exposeMainPods` is true (default: 2) */
	mainReplicaCount?: number;
	/** Expose a NodePort service for `n8n-webhook-processor` (default: false) */
	exposeWebhookProcessor?: boolean;
	/** Additional environment variables to inject into n8n pods via Helm set-flags (merge-last-wins over defaults) */
	env?: Record<string, string>;
}

export interface HelmStack extends HelmStackInfo {
	/** Stop the K3s container and clean up */
	stop: () => Promise<void>;
}

export interface ResolvedHelmStackOptions {
	profile?: HelmProfileName;
	stackLabel: string;
	example: string;
	n8nImage: string;
	k3sImage: string;
	helmChartRef: string;
	helmChartRepo: string;
	startupTimeoutMs: number;
	extraValuesFiles: string[];
	runPreHook: boolean;
	localstackS3: boolean;
	s3Bucket?: string;
	exposeMainPods: boolean;
	mainReplicaCount: number;
	exposeWebhookProcessor: boolean;
	requiresLicense: boolean;
	envOverrides?: Record<string, string>;
}

export interface ResolvedChartFiles {
	valuesFiles: string[];
	preHookPath?: string;
}

export interface HelmLicenseConfig {
	activationKey?: string;
	cert?: string;
	tenantId?: string;
	chartManagesLicense: boolean;
}

export interface BuildHelmSetFlagsOptions {
	image: { repository: string; tag: string; runnersRepository: string };
	baseUrl: string;
	webhookUrl?: string;
	localstackS3?: {
		bucket: string;
		region: string;
		host: string;
		accessKeyId: string;
	};
	license?: HelmLicenseConfig;
	envOverrides?: Record<string, string>;
}

export interface ParsedHelmCliArgs {
	help: boolean;
	config: HelmStackConfig;
	urlFile?: string;
	kubeconfigFile?: string;
	infoFile?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export function isHelmProfileName(value: string): value is HelmProfileName {
	return Object.hasOwn(HELM_PROFILES, value);
}

export function resolveLicenseEnv(hostEnv: NodeJS.ProcessEnv = process.env): {
	activationKey?: string;
	cert?: string;
	tenantId?: string;
} {
	const activationKey = hostEnv.N8N_LICENSE_ACTIVATION_KEY || undefined;
	const cert = hostEnv.N8N_LICENSE_CERT || undefined;
	const explicitTenantId = hostEnv.N8N_LICENSE_TENANT_ID || undefined;
	const tenantId =
		explicitTenantId ?? (activationKey || cert ? DEFAULT_LICENSE_TENANT_ID : undefined);
	return { activationKey, cert, tenantId };
}

export function resolveHelmStackOptions(
	config: HelmStackConfig = {},
	hostEnv: NodeJS.ProcessEnv = process.env,
): ResolvedHelmStackOptions {
	let profileDef: HelmProfileDefinition | undefined;
	if (config.profile !== undefined) {
		if (!isHelmProfileName(config.profile)) {
			const valid = Object.keys(HELM_PROFILES).join(', ');
			throw new Error(`Unknown Helm profile "${String(config.profile)}". Use one of: ${valid}`);
		}
		profileDef = HELM_PROFILES[config.profile];
		if (config.example !== undefined && config.example !== profileDef.example) {
			throw new Error(
				`Cannot combine Helm profile "${profileDef.name}" (example "${profileDef.example}") with different example "${config.example}"`,
			);
		}
	}

	const example = config.example ?? profileDef?.example ?? DEFAULT_EXAMPLE;
	const localstackS3 = config.localstackS3 ?? profileDef?.localstackS3 ?? false;
	const exposeMainPods = config.exposeMainPods ?? profileDef?.exposeMainPods ?? false;
	const exposeWebhookProcessor =
		config.exposeWebhookProcessor ?? profileDef?.exposeWebhookProcessor ?? false;
	const mainReplicaCount =
		config.mainReplicaCount ?? (exposeMainPods ? (profileDef?.expectedMainReplicas ?? 2) : 1);
	const runPreHook = config.runPreHook ?? !localstackS3;
	const requiresLicense = profileDef?.requiresLicense ?? false;

	if (exposeMainPods && (!Number.isInteger(mainReplicaCount) || mainReplicaCount < 2)) {
		throw new Error(`mainReplicaCount must be an integer >= 2, got ${String(mainReplicaCount)}`);
	}

	if (requiresLicense) {
		const { activationKey, cert } = resolveLicenseEnv(hostEnv);
		if (!activationKey && !cert) {
			throw new Error(
				`Helm profile "${profileDef?.name ?? example}" requires N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT`,
			);
		}
	}

	let s3Bucket: string | undefined;
	if (localstackS3) {
		s3Bucket = config.s3Bucket ?? formatBucketName('n8n-helm-s3');
		validateBucketName(s3Bucket);
	} else if (config.s3Bucket !== undefined) {
		throw new Error('s3Bucket requires localstackS3 to be enabled');
	}

	const extraValuesFiles = [
		...(profileDef?.valuesFiles ?? []),
		...(config.valuesFiles ?? []).map((file) => resolve(file)),
	];

	return {
		profile: profileDef?.name,
		stackLabel: profileDef?.name ?? example,
		example,
		n8nImage: config.n8nImage ?? TEST_CONTAINER_IMAGES.n8n,
		k3sImage: config.k3sImage ?? DEFAULT_K3S_IMAGE,
		helmChartRef: config.helmChartRef ?? DEFAULT_CHART_REF,
		helmChartRepo: config.helmChartRepo ?? DEFAULT_CHART_REPO,
		startupTimeoutMs: config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
		extraValuesFiles,
		runPreHook,
		localstackS3,
		s3Bucket,
		exposeMainPods,
		mainReplicaCount,
		exposeWebhookProcessor,
		requiresLicense,
		envOverrides: config.env,
	};
}

export function getExposedNodePorts(
	options: Pick<
		ResolvedHelmStackOptions,
		'exposeWebhookProcessor' | 'localstackS3' | 'exposeMainPods' | 'mainReplicaCount'
	>,
): number[] {
	const ports = [N8N_NODE_PORT];
	if (options.exposeWebhookProcessor) {
		ports.push(WEBHOOK_NODE_PORT);
	}
	if (options.localstackS3) {
		ports.push(LOCALSTACK_NODE_PORT);
	}
	if (options.exposeMainPods) {
		for (let i = 0; i < options.mainReplicaCount; i++) {
			ports.push(MAIN_POD_NODE_PORT_BASE + i);
		}
	}
	return ports;
}

export function parseImageName(imageName: string): { repository: string; tag: string } {
	// Split on last colon to handle registry ports (e.g. localhost:5000/repo:tag)
	const lastColon = imageName.lastIndexOf(':');
	const hasTag = lastColon > 0 && !imageName.substring(lastColon).includes('/');
	return hasTag
		? { repository: imageName.substring(0, lastColon), tag: imageName.substring(lastColon + 1) }
		: { repository: imageName, tag: 'latest' };
}

export function deriveRunnersImage(n8nImage: string): {
	repository: string;
	tag: string;
	runnersRepository: string;
	runnersImage: string;
} {
	const { repository, tag } = parseImageName(n8nImage);
	// The runner image sits beside the n8n image with the same tag:
	// `ghcr.io/n8n-io/n8n` -> `ghcr.io/n8n-io/runners`.
	const runnersRepository = repository.replace(/[^/]+$/, 'runners');
	return {
		repository,
		tag,
		runnersRepository,
		runnersImage: `${runnersRepository}:${tag}`,
	};
}

/** Resolve the chart example, CI overlay, optional pre-install hook, and any custom values files. */
export function resolveChartFiles(
	chartDir: string,
	example: string,
	extraValuesFiles: string[] = [],
): ResolvedChartFiles {
	const chartPath = join(chartDir, 'charts', 'n8n');
	const exampleFiles = [
		join(chartPath, 'examples', `${example}.yaml`),
		join(chartPath, 'ci', 'install', `${example}.yaml`),
	];
	const missingExample = exampleFiles.find((file) => !existsSync(file));
	if (missingExample) {
		throw new Error(`Unknown chart example "${example}": ${missingExample} not found`);
	}

	for (const customFile of extraValuesFiles) {
		if (!existsSync(customFile)) {
			throw new Error(`Custom Helm values file not found: ${customFile}`);
		}
	}

	const preHookCandidate = join(chartPath, 'ci', 'install', `${example}.pre.sh`);
	return {
		valuesFiles: [...exampleFiles, ...extraValuesFiles],
		preHookPath: existsSync(preHookCandidate) ? preHookCandidate : undefined,
	};
}

function stripYamlComment(line: string): string {
	let quote: "'" | '"' | undefined;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quote) {
			if (ch === '\\' && quote === '"') {
				i++;
			} else if (ch === quote) {
				quote = undefined;
			}
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
		} else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
			return line.slice(0, i);
		}
	}
	return line;
}

/** Parse a top-level `enabled: true|false` entry from a YAML inline flow mapping `{ ... }`. */
function parseInlineEnabled(mapping: string): boolean | undefined {
	const trimmed = mapping.trim();
	if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
		return undefined;
	}
	const inner = trimmed.slice(1, -1);
	let depth = 0;
	let quote: "'" | '"' | undefined;
	let start = 0;
	const entries: string[] = [];

	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i];
		if (quote) {
			if (ch === '\\' && quote === '"') {
				i++;
			} else if (ch === quote) {
				quote = undefined;
			}
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
		} else if (ch === '{' || ch === '[') {
			depth++;
		} else if (ch === '}' || ch === ']') {
			depth = Math.max(0, depth - 1);
		} else if (ch === ',' && depth === 0) {
			entries.push(inner.slice(start, i));
			start = i + 1;
		}
	}
	entries.push(inner.slice(start));

	let result: boolean | undefined;
	for (const entry of entries) {
		const match = /^\s*(?:enabled|'enabled'|"enabled")\s*:\s*(true|false)\s*$/.exec(entry);
		if (match) {
			result = match[1] === 'true';
		}
	}
	return result;
}

/**
 * Inspect ordered YAML values contents and report whether `license.enabled` is true.
 * Used to avoid passing `env.shared.N8N_LICENSE_ACTIVATION_KEY` when the chart owns it
 * through `license.existingSecret` (which `n8n.validateEnv` rejects).
 */
export function usesChartLicenseSecret(valuesFileContents: string[]): boolean {
	let enabled = false;
	for (const content of valuesFileContents) {
		let inLicenseBlock = false;
		let licenseChildIndent: number | undefined;
		for (const rawLine of content.split(/\r?\n/)) {
			const line = stripYamlComment(rawLine);
			if (line.trim().length === 0) continue;

			const indent = line.length - line.trimStart().length;
			if (indent === 0) {
				licenseChildIndent = undefined;
				const topMatch = /^license\s*:(.*)$/.exec(line);
				if (!topMatch) {
					inLicenseBlock = false;
					continue;
				}
				const rest = topMatch[1].trim();
				if (rest.length === 0) {
					inLicenseBlock = true;
				} else {
					inLicenseBlock = false;
					const inlineEnabled = parseInlineEnabled(rest);
					if (inlineEnabled !== undefined) {
						enabled = inlineEnabled;
					}
				}
				continue;
			}

			if (inLicenseBlock) {
				if (licenseChildIndent === undefined) {
					licenseChildIndent = indent;
				}
				if (indent === licenseChildIndent) {
					const match = /^(?:enabled|'enabled'|"enabled")\s*:\s*(true|false)\s*$/.exec(line.trim());
					if (match) {
						enabled = match[1] === 'true';
					}
				}
			}
		}
	}
	return enabled;
}

/** Extract sorted names of Running, Ready, non-terminating pods from `kubectl get pods -o json`. */
export function extractReadyPodNames(podsJson: string): string[] {
	const parsed: unknown = JSON.parse(podsJson);
	if (!isRecord(parsed) || !Array.isArray(parsed.items)) {
		return [];
	}

	const names: string[] = [];
	for (const item of parsed.items) {
		if (!isRecord(item) || !isRecord(item.metadata) || !isRecord(item.status)) continue;
		const name = typeof item.metadata.name === 'string' ? item.metadata.name : '';
		if (!name || item.metadata.deletionTimestamp) continue;
		if (item.status.phase !== 'Running') continue;
		const conditions = Array.isArray(item.status.conditions) ? item.status.conditions : [];
		const isReady = conditions.some(
			(condition) =>
				isRecord(condition) && condition.type === 'Ready' && condition.status === 'True',
		);
		if (isReady) {
			names.push(name);
		}
	}

	return names.sort();
}

/** Escape commas and backslashes for Helm `--set` / `--set-string` values. */
export function escapeHelmSetValue(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/,/g, '\\,');
}

export function buildHelmSetFlags(options: BuildHelmSetFlagsOptions): string[] {
	const { image, baseUrl, webhookUrl, localstackS3, license, envOverrides } = options;

	const env: Record<string, string> = {
		N8N_DIAGNOSTICS_ENABLED: 'false',
		N8N_DYNAMIC_BANNERS_ENABLED: 'false',
	};

	if (localstackS3) {
		env.N8N_EXTERNAL_STORAGE_S3_PROTOCOL = 'http';
	}

	const flags: string[] = [
		'--set',
		`image.repository=${escapeHelmSetValue(image.repository)}`,
		'--set',
		`image.tag=${escapeHelmSetValue(image.tag)}`,
		'--set',
		`taskRunners.image.repository=${escapeHelmSetValue(image.runnersRepository)}`,
		// The chart defaults public URLs to https. This stack serves plain HTTP on NodePorts.
		'--set',
		`editor.url=${escapeHelmSetValue(baseUrl)}`,
	];

	if (webhookUrl) {
		flags.push('--set', `webhook.url=${escapeHelmSetValue(webhookUrl)}`);
	}

	if (localstackS3) {
		flags.push(
			'--set',
			's3.enabled=true',
			'--set-string',
			`s3.bucket.name=${escapeHelmSetValue(localstackS3.bucket)}`,
			'--set-string',
			`s3.bucket.region=${escapeHelmSetValue(localstackS3.region)}`,
			'--set-string',
			`s3.bucket.host=${escapeHelmSetValue(localstackS3.host)}`,
			'--set',
			's3.auth.autoDetect=false',
			'--set-string',
			`s3.auth.accessKeyId=${escapeHelmSetValue(localstackS3.accessKeyId)}`,
			'--set-string',
			`s3.auth.secretAccessKeySecret.name=${S3_SECRET_NAME}`,
			'--set-string',
			's3.auth.secretAccessKeySecret.key=secret-access-key',
			'--set',
			's3.storage.forcePathStyle=true',
		);
	}

	// Inject license secrets via secretKeyRef so license material stays out of Helm values and ConfigMaps.
	// When the chart enables `license.enabled`, it already maps N8N_LICENSE_ACTIVATION_KEY from `n8n-license`
	// and `n8n.validateEnv` refuses duplicate `env.shared.N8N_LICENSE_ACTIVATION_KEY` definitions.
	if (license?.cert && envOverrides?.N8N_LICENSE_CERT === undefined) {
		flags.push(
			'--set-string',
			`env.shared.N8N_LICENSE_CERT.secretKeyRef.name=${LICENSE_SECRET_NAME}`,
			'--set-string',
			'env.shared.N8N_LICENSE_CERT.secretKeyRef.key=license-cert',
		);
	}
	if (!license?.chartManagesLicense) {
		if (license?.activationKey && envOverrides?.N8N_LICENSE_ACTIVATION_KEY === undefined) {
			flags.push(
				'--set-string',
				`env.shared.N8N_LICENSE_ACTIVATION_KEY.secretKeyRef.name=${LICENSE_SECRET_NAME}`,
				'--set-string',
				'env.shared.N8N_LICENSE_ACTIVATION_KEY.secretKeyRef.key=license-key',
			);
		}
		if (license?.tenantId && envOverrides?.N8N_LICENSE_TENANT_ID === undefined) {
			flags.push(
				'--set-string',
				`env.shared.N8N_LICENSE_TENANT_ID.secretKeyRef.name=${LICENSE_SECRET_NAME}`,
				'--set-string',
				'env.shared.N8N_LICENSE_TENANT_ID.secretKeyRef.key=tenant-id',
			);
		}
	}

	Object.assign(env, envOverrides);

	for (const [name, value] of Object.entries(env)) {
		flags.push('--set-string', `env.shared.${name}=${escapeHelmSetValue(value)}`);
	}

	return flags;
}

/** Check whether LocalStack S3 is ready from a `/_localstack/health` response body. */
export function isLocalStackS3Healthy(body: string): boolean {
	try {
		const parsed: unknown = JSON.parse(body);
		if (!isRecord(parsed) || !isRecord(parsed.services)) {
			return false;
		}
		const status = parsed.services.s3;
		return typeof status === 'string' && READY_SERVICE_STATES.has(status);
	} catch {
		return false;
	}
}

/** Build the Kubernetes Deployment and NodePort Service manifest for LocalStack S3 inside K3s. */
export function buildLocalStackManifest(options: {
	image: string;
	nodePort: number;
	region?: string;
}): string {
	const region = options.region ?? LOCALSTACK_S3_REGION;
	return [
		'apiVersion: apps/v1',
		'kind: Deployment',
		'metadata:',
		'  name: localstack',
		'  labels:',
		'    app: localstack',
		'spec:',
		'  replicas: 1',
		'  selector:',
		'    matchLabels:',
		'      app: localstack',
		'  template:',
		'    metadata:',
		'      labels:',
		'        app: localstack',
		'    spec:',
		'      containers:',
		'        - name: localstack',
		`          image: ${JSON.stringify(options.image)}`,
		'          imagePullPolicy: IfNotPresent',
		'          ports:',
		'            - containerPort: 4566',
		'          env:',
		'            - name: SERVICES',
		'              value: s3',
		'            - name: DEFAULT_REGION',
		`              value: ${JSON.stringify(region)}`,
		'            - name: SKIP_SSL_CERT_DOWNLOAD',
		'              value: "1"',
		'          resources:',
		'            requests:',
		'              cpu: 100m',
		'              memory: 256Mi',
		'            limits:',
		'              memory: 1Gi',
		'          readinessProbe:',
		'            httpGet:',
		'              path: /_localstack/health',
		'              port: 4566',
		'            periodSeconds: 2',
		'            timeoutSeconds: 5',
		'            failureThreshold: 30',
		'---',
		'apiVersion: v1',
		'kind: Service',
		'metadata:',
		'  name: localstack',
		'spec:',
		'  type: NodePort',
		'  selector:',
		'    app: localstack',
		'  ports:',
		'    - port: 4566',
		'      targetPort: 4566',
		`      nodePort: ${options.nodePort}`,
		'',
	].join('\n');
}

/** Build a NodePort Service manifest targeting a single labeled n8n main pod. */
export function buildMainPodServiceManifest(options: { index: number; nodePort: number }): string {
	const { index, nodePort } = options;
	return [
		'apiVersion: v1',
		'kind: Service',
		'metadata:',
		`  name: n8n-main-pod-${index}`,
		'spec:',
		'  type: NodePort',
		'  selector:',
		'    app.kubernetes.io/name: n8n',
		'    app.kubernetes.io/component: main',
		`    n8n.helm/main-index: "${index}"`,
		'  ports:',
		'    - name: http',
		'      port: 5678',
		'      targetPort: 5678',
		`      nodePort: ${nodePort}`,
		'',
	].join('\n');
}

/** Parse CLI arguments for `helm-start-stack.ts`. */
export function parseHelmCliArgs(argv: string[]): ParsedHelmCliArgs {
	const { values } = parseArgs({
		args: argv,
		options: {
			help: { type: 'boolean', short: 'h' },
			profile: { type: 'string' },
			example: { type: 'string' },
			values: { type: 'string', multiple: true },
			'localstack-s3': { type: 'boolean' },
			's3-bucket': { type: 'string' },
			'no-pre-hook': { type: 'boolean' },
			'expose-main-pods': { type: 'boolean' },
			'expose-webhook-processor': { type: 'boolean' },
			image: { type: 'string' },
			'chart-ref': { type: 'string' },
			'chart-repo': { type: 'string' },
			'k3s-image': { type: 'string' },
			env: { type: 'string', multiple: true },
			'url-file': { type: 'string' },
			'kubeconfig-file': { type: 'string' },
			'info-file': { type: 'string' },
		},
		allowPositionals: false,
	});

	if (values.help) {
		return { help: true, config: {} };
	}

	let profile: HelmProfileName | undefined;
	if (values.profile !== undefined) {
		if (!isHelmProfileName(values.profile)) {
			const valid = Object.keys(HELM_PROFILES).join(', ');
			throw new Error(`Unknown --profile "${values.profile}". Use one of: ${valid}`);
		}
		profile = values.profile;
	}

	const envOverrides: Record<string, string> = {};
	for (const entry of values.env ?? []) {
		const eqIndex = entry.indexOf('=');
		if (eqIndex <= 0) {
			throw new Error(`Invalid --env format: "${entry}" (expected KEY=VALUE)`);
		}
		envOverrides[entry.slice(0, eqIndex)] = entry.slice(eqIndex + 1);
	}

	return {
		help: false,
		config: {
			profile,
			example: values.example,
			valuesFiles: values.values,
			localstackS3: values['localstack-s3'] ? true : undefined,
			s3Bucket: values['s3-bucket'],
			runPreHook: values['no-pre-hook'] ? false : undefined,
			exposeMainPods: values['expose-main-pods'] ? true : undefined,
			exposeWebhookProcessor: values['expose-webhook-processor'] ? true : undefined,
			n8nImage: values.image,
			helmChartRef: values['chart-ref'],
			helmChartRepo: values['chart-repo'],
			k3sImage: values['k3s-image'],
			env: Object.keys(envOverrides).length > 0 ? envOverrides : undefined,
		},
		urlFile: values['url-file'],
		kubeconfigFile: values['kubeconfig-file'],
		infoFile: values['info-file'],
	};
}
