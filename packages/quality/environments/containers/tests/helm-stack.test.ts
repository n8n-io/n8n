import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
	buildComponentNodePortServiceManifest,
	buildHelmSetFlags,
	buildHelmUpgradeArgs,
	buildLocalStackManifest,
	buildMainPodServiceManifest,
	DEFAULT_CHART_REF,
	DEFAULT_HELM_RELEASE_NAME,
	DEFAULT_LICENSE_TENANT_ID,
	DEFAULT_STARTUP_TIMEOUT_MS,
	DEFAULT_UPGRADE_FROM_IMAGE,
	deriveRunnersImage,
	escapeHelmSetValue,
	evaluatePodReplacement,
	EXTENDED_STARTUP_TIMEOUT_MS,
	extractReadyPodNames,
	getExposedNodePorts,
	isHelmProfileName,
	isLocalStackS3Healthy,
	LICENSE_SECRET_NAME,
	LOCALSTACK_NODE_PORT,
	LOCALSTACK_S3_CREDENTIALS,
	LOCALSTACK_S3_REGION,
	LOCALSTACK_S3_SERVICE_HOST,
	MAIN_POD_NODE_PORT_BASE,
	MAX_MAIN_REPLICA_COUNT,
	N8N_NODE_PORT,
	parseHelmCliArgs,
	parseImageName,
	parsePodStatuses,
	resolveChartFiles,
	resolveHelmStackOptions,
	resolveHelmWaitTimeout,
	resolveLicenseEnv,
	S3_SECRET_NAME,
	WEBHOOK_NODE_PORT,
} from '../helm-helpers';
import { startContainerWithDeadline } from '../helm-stack';
import { StartupDeadline } from '../startup-deadline';
import { TEST_CONTAINER_IMAGES } from '../test-containers';

describe('helm-helpers', () => {
	const tempDirs: string[] = [];

	function makeTempDir(prefix: string): string {
		const dir = mkdtempSync(join(tmpdir(), prefix));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	describe('isHelmProfileName', () => {
		test.each(['standalone', 'minimal', 'multi-main', 'webhook-processor', 's3', 'upgrade'])(
			'accepts valid profile %s',
			(name) => {
				expect(isHelmProfileName(name)).toBe(true);
			},
		);

		test.each(['unknown', '', 'azure', 'toString'])('rejects invalid profile %s', (name) => {
			expect(isHelmProfileName(name)).toBe(false);
		});
	});

	describe('resolveLicenseEnv', () => {
		test('returns empty object when no license env vars are set', () => {
			expect(resolveLicenseEnv({})).toEqual({
				activationKey: undefined,
				cert: undefined,
				tenantId: undefined,
			});
		});

		test('defaults tenantId when activation key or cert is present', () => {
			expect(resolveLicenseEnv({ N8N_LICENSE_CERT: 'cert-value' })).toEqual({
				activationKey: undefined,
				cert: 'cert-value',
				tenantId: DEFAULT_LICENSE_TENANT_ID,
			});
			expect(
				resolveLicenseEnv({
					N8N_LICENSE_ACTIVATION_KEY: 'key-value',
					N8N_LICENSE_TENANT_ID: '2042',
				}),
			).toEqual({
				activationKey: 'key-value',
				cert: undefined,
				tenantId: '2042',
			});
		});

		test('merges env overrides over host license values and supports clearing with empty string', () => {
			expect(
				resolveLicenseEnv(
					{
						N8N_LICENSE_ACTIVATION_KEY: 'host-key',
						N8N_LICENSE_CERT: 'host-cert',
						N8N_LICENSE_TENANT_ID: '2000',
					},
					{
						N8N_LICENSE_ACTIVATION_KEY: 'override-key',
						N8N_LICENSE_CERT: '',
					},
				),
			).toEqual({
				activationKey: 'override-key',
				cert: undefined,
				tenantId: '2000',
			});

			expect(
				resolveLicenseEnv(
					{ N8N_LICENSE_ACTIVATION_KEY: 'host-key' },
					{ N8N_LICENSE_ACTIVATION_KEY: '', N8N_LICENSE_TENANT_ID: '' },
				),
			).toEqual({
				activationKey: undefined,
				cert: undefined,
				tenantId: undefined,
			});

			expect(resolveLicenseEnv({}, { N8N_LICENSE_CERT: 'cli-cert' })).toEqual({
				activationKey: undefined,
				cert: 'cli-cert',
				tenantId: DEFAULT_LICENSE_TENANT_ID,
			});
		});
	});

	describe('resolveHelmStackOptions', () => {
		test('defaults to standalone with no opt-in features enabled', () => {
			const resolved = resolveHelmStackOptions({}, {});
			expect(resolved.profile).toBeUndefined();
			expect(resolved.example).toBe('standalone');
			expect(resolved.stackLabel).toBe('standalone');
			expect(resolved.extraValuesFiles).toEqual([]);
			expect(resolved.localstackS3).toBe(false);
			expect(resolved.exposeMainPods).toBe(false);
			expect(resolved.exposeWebhookProcessor).toBe(false);
			expect(resolved.requiresLicense).toBe(false);
			expect(resolved.usesChartLicenseSecret).toBe(false);
			expect(resolved.runPreHook).toBe(true);
			expect(getExposedNodePorts(resolved)).toEqual([N8N_NODE_PORT]);

			expect(resolveHelmStackOptions({ profile: 'standalone' }, {}).usesChartLicenseSecret).toBe(
				false,
			);
			expect(resolveHelmStackOptions({ profile: 'minimal' }, {}).usesChartLicenseSecret).toBe(
				false,
			);
		});

		test('resolves multi-main profile and requires a license', () => {
			expect(() => resolveHelmStackOptions({ profile: 'multi-main' }, {})).toThrow(
				/requires N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT/,
			);

			const resolved = resolveHelmStackOptions(
				{ profile: 'multi-main' },
				{ N8N_LICENSE_CERT: 'cert-value' },
			);
			expect(resolved.example).toBe('multi-main-queue');
			expect(resolved.extraValuesFiles).toHaveLength(1);
			expect(resolved.extraValuesFiles[0]).toMatch(/helm-values\/multi-main\.yaml$/);
			expect(resolved.exposeMainPods).toBe(true);
			expect(resolved.mainReplicaCount).toBe(2);
			expect(resolved.exposeWebhookProcessor).toBe(false);
			expect(resolved.localstackS3).toBe(false);
			expect(resolved.requiresLicense).toBe(true);
			expect(resolved.usesChartLicenseSecret).toBe(true);
			expect(resolved.runPreHook).toBe(true);
			expect(getExposedNodePorts(resolved)).toEqual([
				N8N_NODE_PORT,
				MAIN_POD_NODE_PORT_BASE,
				MAIN_POD_NODE_PORT_BASE + 1,
			]);
		});

		test('resolves webhook-processor profile without requiring a license', () => {
			const resolved = resolveHelmStackOptions({ profile: 'webhook-processor' }, {});
			expect(resolved.example).toBe('mcp-server');
			expect(resolved.extraValuesFiles).toHaveLength(1);
			expect(resolved.extraValuesFiles[0]).toMatch(/helm-values\/webhook-processor\.yaml$/);
			expect(resolved.exposeWebhookProcessor).toBe(true);
			expect(resolved.exposeMainPods).toBe(false);
			expect(resolved.localstackS3).toBe(false);
			expect(resolved.requiresLicense).toBe(false);
			expect(resolved.usesChartLicenseSecret).toBe(false);
			expect(getExposedNodePorts(resolved)).toEqual([N8N_NODE_PORT, WEBHOOK_NODE_PORT]);
		});

		test('resolves s3 profile with LocalStack S3 and skips chart pre-install s3mock hook by default', () => {
			expect(() => resolveHelmStackOptions({ profile: 's3' }, {})).toThrow(
				/requires N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT/,
			);

			const resolved = resolveHelmStackOptions(
				{ profile: 's3', s3Bucket: 'n8n-helm-custom-bucket' },
				{ N8N_LICENSE_ACTIVATION_KEY: 'key-value' },
			);
			expect(resolved.example).toBe('production-s3');
			expect(resolved.localstackS3).toBe(true);
			expect(resolved.s3Bucket).toBe('n8n-helm-custom-bucket');
			expect(resolved.runPreHook).toBe(false);
			expect(resolved.exposeWebhookProcessor).toBe(true);
			expect(resolved.requiresLicense).toBe(true);
			expect(resolved.usesChartLicenseSecret).toBe(true);
			expect(getExposedNodePorts(resolved)).toEqual([
				N8N_NODE_PORT,
				WEBHOOK_NODE_PORT,
				LOCALSTACK_NODE_PORT,
			]);
		});

		test('resolves upgrade profile on standalone example with previous release and candidate target image', () => {
			expect(DEFAULT_UPGRADE_FROM_IMAGE).toMatch(/^ghcr\.io\/n8n-io\/n8n:\d+\.\d+\.\d+$/);

			const defaults = resolveHelmStackOptions({ profile: 'upgrade' }, {});
			expect(defaults.example).toBe('standalone');
			expect(defaults.stackLabel).toBe('upgrade');
			expect(defaults.extraValuesFiles).toEqual([]);
			expect(defaults.n8nImage).toBe(DEFAULT_UPGRADE_FROM_IMAGE);
			expect(defaults.upgradeTargetImage).toBe(TEST_CONTAINER_IMAGES.n8n);
			expect(defaults.startupTimeoutMs).toBe(EXTENDED_STARTUP_TIMEOUT_MS);
			expect(defaults.requiresLicense).toBe(false);
			expect(defaults.usesChartLicenseSecret).toBe(false);
			expect(getExposedNodePorts(defaults)).toEqual([N8N_NODE_PORT]);

			const fromEnv = resolveHelmStackOptions(
				{ profile: 'upgrade', upgradeTargetImage: 'ghcr.io/n8n-io/n8n:ci-42' },
				{ N8N_HELM_UPGRADE_FROM_IMAGE: 'ghcr.io/n8n-io/n8n:3.4.0' },
			);
			expect(fromEnv.n8nImage).toBe('ghcr.io/n8n-io/n8n:3.4.0');
			expect(fromEnv.upgradeTargetImage).toBe('ghcr.io/n8n-io/n8n:ci-42');

			const standaloneUnchanged = resolveHelmStackOptions({ profile: 'standalone' }, {});
			expect(standaloneUnchanged.upgradeTargetImage).toBeUndefined();
			expect(standaloneUnchanged.startupTimeoutMs).toBe(DEFAULT_STARTUP_TIMEOUT_MS);

			expect(() =>
				resolveHelmStackOptions({ profile: 'upgrade', upgradeTargetImage: '   ' }, {}),
			).toThrow(/upgradeTargetImage cannot be empty/);
			expect(() =>
				resolveHelmStackOptions(
					{
						profile: 'upgrade',
						n8nImage: 'ghcr.io/n8n-io/n8n:3.4.1',
						upgradeTargetImage: 'ghcr.io/n8n-io/n8n:3.4.1',
					},
					{},
				),
			).toThrow(/upgradeTargetImage .* must differ from initial n8nImage/);
			expect(() =>
				resolveHelmStackOptions(
					{
						n8nImage: 'n8nio/n8n',
						upgradeTargetImage: 'n8nio/n8n:latest',
					},
					{},
				),
			).toThrow(/upgradeTargetImage .* must differ from initial n8nImage/);
		});

		test('rejects unknown profile, conflicting example, invalid bucket name, and s3Bucket without localstackS3', () => {
			expect(() => resolveHelmStackOptions({ profile: 'azure' as 's3' }, {})).toThrow(
				/Unknown Helm profile "azure"/,
			);
			expect(() =>
				resolveHelmStackOptions(
					{ profile: 'multi-main', example: 'standalone' },
					{ N8N_LICENSE_CERT: 'cert-value' },
				),
			).toThrow(/Cannot combine Helm profile "multi-main"/);
			expect(
				resolveHelmStackOptions(
					{ profile: 'multi-main', example: 'multi-main-queue' },
					{ N8N_LICENSE_CERT: 'cert-value' },
				).example,
			).toBe('multi-main-queue');
			expect(() =>
				resolveHelmStackOptions({ localstackS3: true, s3Bucket: 'INVALID_BUCKET' }, {}),
			).toThrow(/Invalid S3 bucket name/);
			expect(() => resolveHelmStackOptions({ s3Bucket: 'valid-bucket' }, {})).toThrow(
				/s3Bucket requires localstackS3/,
			);
		});

		test('rejects out-of-range, unsafe, or non-exposed mainReplicaCount values', () => {
			expect(() => resolveHelmStackOptions({ mainReplicaCount: 2 }, {})).toThrow(
				/mainReplicaCount requires exposeMainPods/,
			);
			expect(() =>
				resolveHelmStackOptions(
					{ profile: 's3', mainReplicaCount: 2 },
					{ N8N_LICENSE_CERT: 'cert-value' },
				),
			).toThrow(/mainReplicaCount requires exposeMainPods/);
			expect(
				resolveHelmStackOptions(
					{ profile: 'multi-main', mainReplicaCount: 3 },
					{ N8N_LICENSE_CERT: 'cert-value' },
				).mainReplicaCount,
			).toBe(3);
			expect(() =>
				resolveHelmStackOptions({ exposeMainPods: true, mainReplicaCount: 1 }, {}),
			).toThrow(`mainReplicaCount must be an integer between 2 and ${MAX_MAIN_REPLICA_COUNT}`);
			expect(() =>
				resolveHelmStackOptions(
					{ exposeMainPods: true, mainReplicaCount: MAX_MAIN_REPLICA_COUNT + 1 },
					{},
				),
			).toThrow(`mainReplicaCount must be an integer between 2 and ${MAX_MAIN_REPLICA_COUNT}`);
			expect(() =>
				resolveHelmStackOptions(
					{ exposeMainPods: true, mainReplicaCount: Number.MAX_SAFE_INTEGER + 1 },
					{},
				),
			).toThrow(`mainReplicaCount must be an integer between 2 and ${MAX_MAIN_REPLICA_COUNT}`);
			expect(() =>
				getExposedNodePorts({
					exposeWebhookProcessor: false,
					localstackS3: false,
					exposeMainPods: true,
					mainReplicaCount: MAX_MAIN_REPLICA_COUNT + 1,
				}),
			).toThrow(`mainReplicaCount must be an integer between 2 and ${MAX_MAIN_REPLICA_COUNT}`);

			const maxPorts = getExposedNodePorts({
				exposeWebhookProcessor: false,
				localstackS3: false,
				exposeMainPods: true,
				mainReplicaCount: MAX_MAIN_REPLICA_COUNT,
			});
			expect(maxPorts).toHaveLength(1 + MAX_MAIN_REPLICA_COUNT);
			expect(Math.max(...maxPorts)).toBeLessThanOrEqual(32767);
		});

		test('allows explicit overrides on top of profile defaults', () => {
			const resolved = resolveHelmStackOptions(
				{
					profile: 's3',
					runPreHook: true,
					valuesFiles: ['custom-a.yaml'],
					usesChartLicenseSecret: false,
				},
				{ N8N_LICENSE_CERT: 'cert-value' },
			);
			expect(resolved.runPreHook).toBe(true);
			expect(resolved.usesChartLicenseSecret).toBe(false);
			expect(resolved.startupTimeoutMs).toBe(EXTENDED_STARTUP_TIMEOUT_MS);
			expect(resolved.extraValuesFiles).toHaveLength(1);
			expect(resolved.extraValuesFiles[0]).toMatch(/custom-a\.yaml$/);
		});

		test('inherits license ownership and requirement for profileless licensed examples and allows explicit overrides', () => {
			expect(() => resolveHelmStackOptions({ example: 'multi-main-queue' }, {})).toThrow(
				/Helm example "multi-main-queue" requires N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT/,
			);
			expect(() => resolveHelmStackOptions({ example: 'production-s3' }, {})).toThrow(
				/Helm example "production-s3" requires N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT/,
			);

			const directMultiMain = resolveHelmStackOptions(
				{ example: 'multi-main-queue' },
				{ N8N_LICENSE_ACTIVATION_KEY: 'key-value' },
			);
			expect(directMultiMain.profile).toBeUndefined();
			expect(directMultiMain.requiresLicense).toBe(true);
			expect(directMultiMain.usesChartLicenseSecret).toBe(true);
			expect(directMultiMain.extraValuesFiles).toEqual([]);
			expect(directMultiMain.exposeMainPods).toBe(false);
			expect(directMultiMain.startupTimeoutMs).toBe(DEFAULT_STARTUP_TIMEOUT_MS);

			const customLicensed = resolveHelmStackOptions(
				{ example: 'custom-example', usesChartLicenseSecret: true },
				{ N8N_LICENSE_ACTIVATION_KEY: 'key-value' },
			);
			expect(customLicensed.usesChartLicenseSecret).toBe(true);
		});

		test('accepts --env N8N_LICENSE_* overrides on licensed profiles and strips them from envOverrides', () => {
			const resolved = resolveHelmStackOptions(
				{
					profile: 'multi-main',
					env: {
						N8N_LICENSE_ACTIVATION_KEY: 'cli-key',
						N8N_LICENSE_TENANT_ID: '2042',
						N8N_LOG_LEVEL: 'debug',
					},
				},
				{},
			);
			expect(resolved.license).toEqual({
				activationKey: 'cli-key',
				cert: undefined,
				tenantId: '2042',
			});
			expect(resolved.envOverrides).toEqual({ N8N_LOG_LEVEL: 'debug' });
			expect(resolved.startupTimeoutMs).toBe(EXTENDED_STARTUP_TIMEOUT_MS);
		});

		test('defaults mainReplicaCount to 2 when exposeMainPods is enabled on single-main profiles and ignores empty CLI strings', () => {
			const singleWithExpose = resolveHelmStackOptions(
				{ profile: 'standalone', exposeMainPods: true },
				{},
			);
			expect(singleWithExpose.mainReplicaCount).toBe(2);
			expect(singleWithExpose.startupTimeoutMs).toBe(EXTENDED_STARTUP_TIMEOUT_MS);

			const withExplicitCount = resolveHelmStackOptions(
				{ profile: 'standalone', exposeMainPods: true, mainReplicaCount: 3 },
				{},
			);
			expect(withExplicitCount.mainReplicaCount).toBe(3);

			const emptyStrings = resolveHelmStackOptions(
				{ example: '  ', helmChartRef: '', n8nImage: ' ' },
				{},
			);
			expect(emptyStrings.example).toBe('standalone');
			expect(emptyStrings.helmChartRef).toBe(DEFAULT_CHART_REF);
			expect(emptyStrings.n8nImage).toBeTruthy();

			expect(() => resolveHelmStackOptions({ valuesFiles: ['   '] }, {})).toThrow(
				/Custom Helm values file path cannot be empty/,
			);
		});
	});

	describe('parseImageName and deriveRunnersImage', () => {
		test('parses images with registry ports, paths, and missing tags', () => {
			expect(parseImageName('ghcr.io/n8n-io/n8n:ci-123')).toEqual({
				repository: 'ghcr.io/n8n-io/n8n',
				tag: 'ci-123',
			});
			expect(parseImageName('localhost:5000/org/n8n:dev')).toEqual({
				repository: 'localhost:5000/org/n8n',
				tag: 'dev',
			});
			expect(parseImageName('localhost:5000/org/n8n')).toEqual({
				repository: 'localhost:5000/org/n8n',
				tag: 'latest',
			});
		});

		test('derives matching runners image beside the n8n image', () => {
			expect(deriveRunnersImage('ghcr.io/n8n-io/n8n:ci-999')).toEqual({
				repository: 'ghcr.io/n8n-io/n8n',
				tag: 'ci-999',
				runnersRepository: 'ghcr.io/n8n-io/runners',
				runnersImage: 'ghcr.io/n8n-io/runners:ci-999',
			});
		});
	});

	describe('resolveChartFiles', () => {
		test('resolves example, CI overlay, optional pre.sh hook, and extra custom values files', () => {
			const chartDir = makeTempDir('helm-chart-test-');
			const examplesDir = join(chartDir, 'charts', 'n8n', 'examples');
			const installDir = join(chartDir, 'charts', 'n8n', 'ci', 'install');
			mkdirSync(examplesDir, { recursive: true });
			mkdirSync(installDir, { recursive: true });

			const exampleFile = join(examplesDir, 'multi-main-queue.yaml');
			const overlayFile = join(installDir, 'multi-main-queue.yaml');
			const preHookFile = join(installDir, 'multi-main-queue.pre.sh');
			const customFile = join(chartDir, 'custom.yaml');
			writeFileSync(exampleFile, 'multiMain:\n  enabled: true\n');
			writeFileSync(overlayFile, 'multiMain:\n  replicas: 2\n');
			writeFileSync(preHookFile, '#!/usr/bin/env bash\n');
			writeFileSync(customFile, 'networkPolicy:\n  ingress: []\n');

			const resolved = resolveChartFiles(chartDir, 'multi-main-queue', [customFile]);
			expect(resolved).toEqual({
				valuesFiles: [exampleFile, overlayFile, customFile],
				preHookPath: preHookFile,
			});
		});

		test('omits preHookPath when example has no pre.sh and throws on missing files', () => {
			const chartDir = makeTempDir('helm-chart-test-');
			const examplesDir = join(chartDir, 'charts', 'n8n', 'examples');
			const installDir = join(chartDir, 'charts', 'n8n', 'ci', 'install');
			mkdirSync(examplesDir, { recursive: true });
			mkdirSync(installDir, { recursive: true });

			writeFileSync(join(examplesDir, 'minimal.yaml'), 'queueMode:\n  enabled: true\n');
			writeFileSync(join(installDir, 'minimal.yaml'), 'database:\n  host: postgres\n');

			const resolved = resolveChartFiles(chartDir, 'minimal');
			expect(resolved.preHookPath).toBeUndefined();
			expect(resolved.valuesFiles).toHaveLength(2);

			expect(() => resolveChartFiles(chartDir, 'does-not-exist')).toThrow(
				/Unknown chart example "does-not-exist"/,
			);
			expect(() =>
				resolveChartFiles(chartDir, 'minimal', [join(chartDir, 'missing.yaml')]),
			).toThrow(/Custom Helm values file not found/);
		});
	});

	describe('extractReadyPodNames', () => {
		test('returns sorted Running and Ready non-terminating pod names only', () => {
			const json = JSON.stringify({
				items: [
					{
						metadata: { name: 'n8n-main-b' },
						status: {
							phase: 'Running',
							conditions: [{ type: 'Ready', status: 'True' }],
						},
					},
					{
						metadata: { name: 'n8n-main-terminating', deletionTimestamp: '2026-11-30T10:00:00Z' },
						status: {
							phase: 'Running',
							conditions: [{ type: 'Ready', status: 'True' }],
						},
					},
					{
						metadata: { name: 'n8n-main-not-ready' },
						status: {
							phase: 'Running',
							conditions: [{ type: 'Ready', status: 'False' }],
						},
					},
					{
						metadata: { name: 'n8n-main-pending' },
						status: {
							phase: 'Pending',
							conditions: [{ type: 'Ready', status: 'True' }],
						},
					},
					{
						metadata: { name: 'n8n-main-a' },
						status: {
							phase: 'Running',
							conditions: [
								{ type: 'Initialized', status: 'True' },
								{ type: 'Ready', status: 'True' },
							],
						},
					},
				],
			});

			expect(extractReadyPodNames(json)).toEqual(['n8n-main-a', 'n8n-main-b']);
			expect(extractReadyPodNames(JSON.stringify({ items: [] }))).toEqual([]);
			expect(extractReadyPodNames(JSON.stringify({}))).toEqual([]);
		});
	});

	describe('parsePodStatuses and evaluatePodReplacement', () => {
		test('parses sorted pod statuses with readiness, termination state, and container images', () => {
			const json = JSON.stringify({
				items: [
					{
						metadata: { name: 'n8n-worker-b', uid: 'uid-b' },
						spec: {
							containers: [
								{ name: 'n8n-worker', image: 'n8nio/n8n:local' },
								{ name: 'task-runner', image: 'n8nio/runners:local' },
							],
						},
						status: {
							phase: 'Running',
							conditions: [{ type: 'Ready', status: 'True' }],
						},
					},
					{
						metadata: {
							name: 'n8n-worker-old',
							uid: 'uid-old',
							deletionTimestamp: '2026-12-01T10:00:00Z',
						},
						spec: { containers: [{ name: 'n8n-worker', image: 'n8nio/n8n:local' }] },
						status: {
							phase: 'Running',
							conditions: [{ type: 'Ready', status: 'True' }],
						},
					},
					{
						metadata: { name: 'n8n-worker-a', uid: 'uid-a' },
						spec: { containers: [{ name: 'n8n-worker', image: 'n8nio/n8n:local' }] },
						status: {
							phase: 'Pending',
							conditions: [{ type: 'Ready', status: 'False' }],
						},
					},
					{
						metadata: { name: 'n8n-worker-no-uid' },
						status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
					},
				],
			});

			expect(parsePodStatuses(json)).toEqual([
				{
					name: 'n8n-worker-a',
					uid: 'uid-a',
					phase: 'Pending',
					ready: false,
					terminating: false,
					containers: { 'n8n-worker': 'n8nio/n8n:local' },
				},
				{
					name: 'n8n-worker-b',
					uid: 'uid-b',
					phase: 'Running',
					ready: true,
					terminating: false,
					containers: {
						'n8n-worker': 'n8nio/n8n:local',
						'task-runner': 'n8nio/runners:local',
					},
				},
				{
					name: 'n8n-worker-old',
					uid: 'uid-old',
					phase: 'Running',
					ready: false,
					terminating: true,
					containers: { 'n8n-worker': 'n8nio/n8n:local' },
				},
			]);
			expect(parsePodStatuses(JSON.stringify({}))).toEqual([]);
		});

		test('tracks old pod termination and ignores initial sibling pods and terminating pods when finding replacements', () => {
			const oldTerminating = {
				name: 'n8n-worker-old',
				uid: 'uid-old',
				phase: 'Running',
				ready: false,
				terminating: true,
				containers: { 'n8n-worker': 'n8nio/n8n:local' },
			};
			const untouchedSibling = {
				name: 'n8n-worker-sibling',
				uid: 'uid-sibling',
				phase: 'Running',
				ready: true,
				terminating: false,
				containers: { 'n8n-worker': 'n8nio/n8n:local' },
			};
			const newPending = {
				name: 'n8n-worker-new',
				uid: 'uid-new',
				phase: 'Pending',
				ready: false,
				terminating: false,
				containers: { 'n8n-worker': 'n8nio/n8n:local' },
			};
			const newReady = {
				...newPending,
				phase: 'Running',
				ready: true,
			};
			const terminatingExtra = {
				name: 'n8n-worker-stale',
				uid: 'uid-stale',
				phase: 'Running',
				ready: false,
				terminating: true,
				containers: { 'n8n-worker': 'n8nio/n8n:local' },
			};
			const initialUids = new Set(['uid-old', 'uid-sibling']);

			expect(
				evaluatePodReplacement(
					[oldTerminating, untouchedSibling, terminatingExtra],
					'uid-old',
					initialUids,
				),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: true,
				replacementPod: undefined,
				readyReplacementPod: undefined,
			});

			expect(
				evaluatePodReplacement(
					[oldTerminating, untouchedSibling, newPending],
					'uid-old',
					initialUids,
				),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: true,
				replacementPod: newPending,
				readyReplacementPod: undefined,
			});

			expect(
				evaluatePodReplacement(
					[oldTerminating, untouchedSibling, newReady],
					'uid-old',
					initialUids,
				),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: true,
				replacementPod: newReady,
				readyReplacementPod: newReady,
			});

			expect(evaluatePodReplacement([untouchedSibling, newReady], 'uid-old', initialUids)).toEqual({
				oldPodPresent: false,
				oldPodTerminating: false,
				replacementPod: newReady,
				readyReplacementPod: newReady,
			});

			// Never treats the deleted pod as its own replacement even if omitted from initialPodUids.
			const oldStillRunning = { ...oldTerminating, terminating: false, ready: true };
			expect(evaluatePodReplacement([oldStillRunning], 'uid-old', new Set())).toEqual({
				oldPodPresent: true,
				oldPodTerminating: false,
				replacementPod: undefined,
				readyReplacementPod: undefined,
			});
		});
	});

	describe('buildHelmSetFlags and escapeHelmSetValue', () => {
		const baseImage = {
			repository: 'n8nio/n8n',
			tag: 'local',
			runnersRepository: 'n8nio/runners',
		};

		function parseHelmSetFlags(flags: string[]): Map<string, { flag: string; value: string }> {
			expect(flags.length % 2).toBe(0);
			const parsed = new Map<string, { flag: string; value: string }>();
			for (let i = 0; i < flags.length; i += 2) {
				const flag = flags[i];
				const assignment = flags[i + 1];
				expect(['--set', '--set-string']).toContain(flag);
				const eqIndex = assignment.indexOf('=');
				expect(eqIndex).toBeGreaterThan(0);
				const key = assignment.slice(0, eqIndex);
				const value = assignment.slice(eqIndex + 1);
				expect(parsed.has(key), `duplicate Helm flag key "${key}"`).toBe(false);
				parsed.set(key, { flag, value });
			}
			return parsed;
		}

		test('escapes commas, backslashes, and braces for Helm strvals', () => {
			expect(escapeHelmSetValue('a,b\\c')).toBe('a\\,b\\\\c');
			expect(escapeHelmSetValue('{"a":1,"b":"x\\y"}')).toBe('\\{"a":1\\,"b":"x\\\\y"\\}');
		});

		test('merges envOverrides last-wins over defaults and escapes special characters', () => {
			const defaults = parseHelmSetFlags(
				buildHelmSetFlags({
					image: baseImage,
					baseUrl: 'http://localhost:30080',
					localstackS3: {
						bucket: 'n8n-helm-s3-1234',
						region: LOCALSTACK_S3_REGION,
						host: LOCALSTACK_S3_SERVICE_HOST,
						accessKeyId: LOCALSTACK_S3_CREDENTIALS.accessKeyId,
					},
				}),
			);

			expect(defaults.get('env.shared.N8N_DIAGNOSTICS_ENABLED')).toEqual({
				flag: '--set-string',
				value: 'false',
			});
			expect(defaults.get('env.shared.N8N_EXTERNAL_STORAGE_S3_PROTOCOL')).toEqual({
				flag: '--set-string',
				value: 'http',
			});
			expect(defaults.get('s3.auth.secretAccessKeySecret.name')).toEqual({
				flag: '--set-string',
				value: S3_SECRET_NAME,
			});
			expect(defaults.get('s3.auth.secretAccessKeySecret.key')).toEqual({
				flag: '--set-string',
				value: 'secret-access-key',
			});
			expect(defaults.has('webhook.url')).toBe(false);

			const overridden = parseHelmSetFlags(
				buildHelmSetFlags({
					image: { ...baseImage, tag: '2.10' },
					baseUrl: 'http://localhost:30080',
					webhookUrl: 'http://localhost:30081/hook,path',
					localstackS3: {
						bucket: 'n8n-helm-s3-1234',
						region: LOCALSTACK_S3_REGION,
						host: LOCALSTACK_S3_SERVICE_HOST,
						accessKeyId: LOCALSTACK_S3_CREDENTIALS.accessKeyId,
					},
					envOverrides: {
						N8N_DIAGNOSTICS_ENABLED: 'true',
						N8N_EXTERNAL_STORAGE_S3_PROTOCOL: 'https',
						CUSTOM_LIST: 'a,b\\c',
						CUSTOM_JSON: '{"k":"v"}',
					},
				}),
			);

			expect(overridden.get('image.repository')).toEqual({
				flag: '--set-string',
				value: 'n8nio/n8n',
			});
			expect(overridden.get('image.tag')).toEqual({
				flag: '--set-string',
				value: '2.10',
			});
			expect(overridden.get('taskRunners.image.repository')).toEqual({
				flag: '--set-string',
				value: 'n8nio/runners',
			});
			expect(overridden.get('editor.url')).toEqual({
				flag: '--set-string',
				value: 'http://localhost:30080',
			});
			expect(overridden.get('webhook.url')).toEqual({
				flag: '--set-string',
				value: 'http://localhost:30081/hook\\,path',
			});
			expect(overridden.get('env.shared.N8N_DIAGNOSTICS_ENABLED')).toEqual({
				flag: '--set-string',
				value: 'true',
			});
			expect(overridden.get('env.shared.N8N_DYNAMIC_BANNERS_ENABLED')).toEqual({
				flag: '--set-string',
				value: 'false',
			});
			expect(overridden.get('env.shared.N8N_EXTERNAL_STORAGE_S3_PROTOCOL')).toEqual({
				flag: '--set-string',
				value: 'https',
			});
			expect(overridden.get('env.shared.CUSTOM_LIST')).toEqual({
				flag: '--set-string',
				value: 'a\\,b\\\\c',
			});
			expect(overridden.get('env.shared.CUSTOM_JSON')).toEqual({
				flag: '--set-string',
				value: '\\{"k":"v"\\}',
			});
		});

		test('avoids duplicating chart-managed license env vars and keeps secret material out of flags', () => {
			const parsed = parseHelmSetFlags(
				buildHelmSetFlags({
					image: baseImage,
					baseUrl: 'http://localhost:30080',
					license: {
						activationKey: 'act-key',
						cert: 'cert-data',
						tenantId: '1001',
						chartManagesLicense: true,
					},
				}),
			);

			expect(parsed.get('env.shared.N8N_LICENSE_CERT.secretKeyRef.name')).toEqual({
				flag: '--set-string',
				value: LICENSE_SECRET_NAME,
			});
			expect(parsed.get('env.shared.N8N_LICENSE_CERT.secretKeyRef.key')).toEqual({
				flag: '--set-string',
				value: 'license-cert',
			});
			const keys = [...parsed.keys()];
			expect(keys.some((key) => key.startsWith('env.shared.N8N_LICENSE_ACTIVATION_KEY'))).toBe(
				false,
			);
			expect(keys.some((key) => key.startsWith('env.shared.N8N_LICENSE_TENANT_ID'))).toBe(false);
			const values = [...parsed.values()].map((entry) => entry.value);
			expect(values).not.toContain('act-key');
			expect(values).not.toContain('cert-data');

			expect(() =>
				buildHelmSetFlags({
					image: baseImage,
					baseUrl: 'http://localhost:30080',
					license: {
						activationKey: 'act-key',
						tenantId: '1001',
						chartManagesLicense: true,
					},
					envOverrides: {
						N8N_LICENSE_ACTIVATION_KEY: 'duplicate-key',
					},
				}),
			).toThrow(/Cannot pass N8N_LICENSE_ACTIVATION_KEY in envOverrides/);
		});

		test('lets envOverrides supersede host license secretKeyRef entries without conflicting keys', () => {
			const withoutOverrides = parseHelmSetFlags(
				buildHelmSetFlags({
					image: baseImage,
					baseUrl: 'http://localhost:30080',
					license: {
						activationKey: 'host-key',
						cert: 'host-cert',
						tenantId: '1001',
						chartManagesLicense: false,
					},
				}),
			);

			expect(
				withoutOverrides.get('env.shared.N8N_LICENSE_ACTIVATION_KEY.secretKeyRef.name'),
			).toEqual({
				flag: '--set-string',
				value: LICENSE_SECRET_NAME,
			});
			expect(withoutOverrides.get('env.shared.N8N_LICENSE_TENANT_ID.secretKeyRef.name')).toEqual({
				flag: '--set-string',
				value: LICENSE_SECRET_NAME,
			});
			expect(withoutOverrides.get('env.shared.N8N_LICENSE_CERT.secretKeyRef.name')).toEqual({
				flag: '--set-string',
				value: LICENSE_SECRET_NAME,
			});
			const hostValues = [...withoutOverrides.values()].map((entry) => entry.value);
			expect(hostValues).not.toContain('host-key');
			expect(hostValues).not.toContain('host-cert');

			const withOverrides = parseHelmSetFlags(
				buildHelmSetFlags({
					image: baseImage,
					baseUrl: 'http://localhost:30080',
					license: {
						activationKey: 'host-key',
						cert: 'host-cert',
						tenantId: '1001',
						chartManagesLicense: false,
					},
					envOverrides: {
						N8N_LICENSE_ACTIVATION_KEY: 'override-key',
						N8N_LICENSE_CERT: '',
					},
				}),
			);

			expect(withOverrides.get('env.shared.N8N_LICENSE_ACTIVATION_KEY')).toEqual({
				flag: '--set-string',
				value: 'override-key',
			});
			expect(withOverrides.has('env.shared.N8N_LICENSE_ACTIVATION_KEY.secretKeyRef.name')).toBe(
				false,
			);
			expect(withOverrides.get('env.shared.N8N_LICENSE_CERT')).toEqual({
				flag: '--set-string',
				value: '',
			});
			expect(withOverrides.has('env.shared.N8N_LICENSE_CERT.secretKeyRef.name')).toBe(false);
			expect(withOverrides.get('env.shared.N8N_LICENSE_TENANT_ID.secretKeyRef.name')).toEqual({
				flag: '--set-string',
				value: LICENSE_SECRET_NAME,
			});
		});
	});

	describe('resolveHelmWaitTimeout', () => {
		test('leaves a margin below the outer deadline so Helm reports its own timeout error', () => {
			expect(resolveHelmWaitTimeout(299_000)).toBe('269s');
			expect(resolveHelmWaitTimeout(120_000, 20_000)).toBe('100s');
			expect(resolveHelmWaitTimeout(20_000)).toBe('10s');
			expect(resolveHelmWaitTimeout(500)).toBe('1s');
		});
	});

	describe('buildHelmUpgradeArgs', () => {
		test('builds helm upgrade args preserving release values and updating n8n and runners images', () => {
			expect(
				buildHelmUpgradeArgs({
					chartPath: '/tmp/chart/charts/n8n',
					targetImage: 'ghcr.io/n8n-io/n8n:ci-12345',
				}),
			).toEqual([
				'upgrade',
				DEFAULT_HELM_RELEASE_NAME,
				'/tmp/chart/charts/n8n',
				'--reuse-values',
				'--set-string',
				'image.repository=ghcr.io/n8n-io/n8n',
				'--set-string',
				'image.tag=ci-12345',
				'--set-string',
				'taskRunners.image.repository=ghcr.io/n8n-io/runners',
				'--wait',
				'--timeout',
				'5m',
			]);

			expect(
				buildHelmUpgradeArgs({
					releaseName: 'custom-n8n',
					chartPath: '/tmp/chart/charts/n8n',
					targetImage: 'localhost:5000/org/n8n:rc,1',
					timeout: '3m',
				}),
			).toEqual([
				'upgrade',
				'custom-n8n',
				'/tmp/chart/charts/n8n',
				'--reuse-values',
				'--set-string',
				'image.repository=localhost:5000/org/n8n',
				'--set-string',
				'image.tag=rc\\,1',
				'--set-string',
				'taskRunners.image.repository=localhost:5000/org/runners',
				'--wait',
				'--timeout',
				'3m',
			]);

			expect(() =>
				buildHelmUpgradeArgs({ chartPath: '  ', targetImage: 'n8nio/n8n:local' }),
			).toThrow(/chartPath cannot be empty/);
			expect(() => buildHelmUpgradeArgs({ chartPath: '/tmp/chart', targetImage: '' })).toThrow(
				/targetImage cannot be empty/,
			);
		});
	});

	describe('isLocalStackS3Healthy', () => {
		test('accepts available and running s3 states', () => {
			expect(isLocalStackS3Healthy(JSON.stringify({ services: { s3: 'available' } }))).toBe(true);
			expect(isLocalStackS3Healthy(JSON.stringify({ services: { s3: 'running' } }))).toBe(true);
		});

		test('rejects invalid JSON, missing s3 service, and non-ready states', () => {
			expect(isLocalStackS3Healthy('not-json')).toBe(false);
			expect(isLocalStackS3Healthy(JSON.stringify({ services: { sqs: 'available' } }))).toBe(false);
			expect(isLocalStackS3Healthy(JSON.stringify({ services: { s3: 'starting' } }))).toBe(false);
		});
	});

	describe('manifest builders', () => {
		test('builds LocalStack Deployment and NodePort Service manifest', () => {
			const manifest = buildLocalStackManifest({
				image: 'localstack/localstack:4.13.1',
				nodePort: LOCALSTACK_NODE_PORT,
			});
			expect(manifest).toContain('image: "localstack/localstack:4.13.1"');
			expect(manifest).toContain('value: s3');
			expect(manifest).toContain(`nodePort: ${LOCALSTACK_NODE_PORT}`);
		});

		test('builds per-main-pod NodePort Service manifest', () => {
			const manifest = buildMainPodServiceManifest({
				index: 1,
				nodePort: MAIN_POD_NODE_PORT_BASE + 1,
			});
			expect(manifest).toContain('name: n8n-main-pod-1');
			expect(manifest).toContain('n8n.helm/main-index: "1"');
			expect(manifest).toContain(`nodePort: ${MAIN_POD_NODE_PORT_BASE + 1}`);
		});

		test('builds dedicated component NodePort Service manifests without mutating Helm Services', () => {
			const mainManifest = buildComponentNodePortServiceManifest({
				name: 'n8n-main-nodeport',
				component: 'main',
				nodePort: N8N_NODE_PORT,
			});
			expect(mainManifest).toContain('name: n8n-main-nodeport');
			expect(mainManifest).toContain('type: NodePort');
			expect(mainManifest).toContain('app.kubernetes.io/name: n8n');
			expect(mainManifest).toContain(`app.kubernetes.io/instance: "${DEFAULT_HELM_RELEASE_NAME}"`);
			expect(mainManifest).toContain('app.kubernetes.io/component: main');
			expect(mainManifest).toContain(`nodePort: ${N8N_NODE_PORT}`);

			const webhookManifest = buildComponentNodePortServiceManifest({
				name: 'n8n-webhook-processor-nodeport',
				component: 'webhook-processor',
				nodePort: WEBHOOK_NODE_PORT,
				releaseName: 'custom-release',
			});
			expect(webhookManifest).toContain('name: n8n-webhook-processor-nodeport');
			expect(webhookManifest).toContain('app.kubernetes.io/instance: "custom-release"');
			expect(webhookManifest).toContain('app.kubernetes.io/component: webhook-processor');
			expect(webhookManifest).toContain(`nodePort: ${WEBHOOK_NODE_PORT}`);

			expect(() =>
				buildComponentNodePortServiceManifest({
					name: '   ',
					component: 'main',
					nodePort: N8N_NODE_PORT,
				}),
			).toThrow(/NodePort Service name cannot be empty/);
		});
	});

	describe('parseHelmCliArgs', () => {
		test('parses profile, repeatable values, LocalStack S3, env pairs, and output files', () => {
			const parsed = parseHelmCliArgs([
				'--profile',
				's3',
				'--values',
				'a.yaml',
				'--values',
				'b.yaml',
				'--localstack-s3',
				'--s3-bucket',
				'custom-bucket',
				'--no-pre-hook',
				'--expose-main-pods',
				'--main-replica-count',
				'3',
				'--expose-webhook-processor',
				'--no-chart-license-secret',
				'--image',
				'n8nio/n8n:local',
				'--upgrade-target-image',
				'ghcr.io/n8n-io/n8n:ci-42',
				'--env',
				'FOO=bar=baz',
				'--url-file',
				'/tmp/url.txt',
				'--kubeconfig-file',
				'/tmp/kubeconfig.txt',
				'--info-file',
				'/tmp/info.json',
			]);

			expect(parsed).toEqual({
				help: false,
				config: {
					profile: 's3',
					example: undefined,
					valuesFiles: ['a.yaml', 'b.yaml'],
					localstackS3: true,
					s3Bucket: 'custom-bucket',
					runPreHook: false,
					exposeMainPods: true,
					mainReplicaCount: 3,
					exposeWebhookProcessor: true,
					usesChartLicenseSecret: false,
					n8nImage: 'n8nio/n8n:local',
					upgradeTargetImage: 'ghcr.io/n8n-io/n8n:ci-42',
					helmChartRef: undefined,
					helmChartRepo: undefined,
					k3sImage: undefined,
					env: { FOO: 'bar=baz' },
				},
				urlFile: '/tmp/url.txt',
				kubeconfigFile: '/tmp/kubeconfig.txt',
				infoFile: '/tmp/info.json',
			});
		});

		test('rejects invalid --env format, unknown --profile, invalid --main-replica-count, conflicting license flags, empty --values, and empty --upgrade-target-image', () => {
			expect(() => parseHelmCliArgs(['--env', 'MISSING_EQUALS'])).toThrow(/Invalid --env format/);
			expect(() => parseHelmCliArgs(['--env', '=no-key'])).toThrow(/Invalid --env format/);
			expect(() => parseHelmCliArgs(['--profile', 'bogus'])).toThrow(/Unknown --profile "bogus"/);
			expect(() => parseHelmCliArgs(['--main-replica-count', '0'])).toThrow(
				/Invalid --main-replica-count/,
			);
			expect(() => parseHelmCliArgs(['--main-replica-count', '1'])).toThrow(
				/Invalid --main-replica-count/,
			);
			expect(() =>
				parseHelmCliArgs(['--main-replica-count', String(MAX_MAIN_REPLICA_COUNT + 1)]),
			).toThrow(/Invalid --main-replica-count/);
			expect(() => parseHelmCliArgs(['--main-replica-count', '99999999999999999999999'])).toThrow(
				/Invalid --main-replica-count/,
			);
			expect(() => parseHelmCliArgs(['--main-replica-count', 'two'])).toThrow(
				/Invalid --main-replica-count/,
			);
			expect(() =>
				parseHelmCliArgs(['--chart-license-secret', '--no-chart-license-secret']),
			).toThrow(/Cannot combine --chart-license-secret with --no-chart-license-secret/);
			expect(() => parseHelmCliArgs(['--values', ''])).toThrow(/Invalid --values argument/);
			expect(() => parseHelmCliArgs(['--upgrade-target-image', '  '])).toThrow(
				/Invalid --upgrade-target-image argument/,
			);
		});
	});

	describe('startContainerWithDeadline', () => {
		test('cancels pending start on abort, runs immediate cleanup, and stops late-resolving container', async () => {
			const parentController = new AbortController();
			const deadline = new StartupDeadline(60_000, parentController.signal);
			const stop = vi.fn().mockResolvedValue(undefined);
			const onCancelled = vi.fn().mockResolvedValue(undefined);
			let resolveStart!: (value: { stop: () => Promise<void> }) => void;

			const starting = startContainerWithDeadline(
				async () =>
					await new Promise<{ stop: () => Promise<void> }>((resolve) => {
						resolveStart = resolve;
					}),
				deadline,
				onCancelled,
			);

			parentController.abort(new Error('Startup interrupted by SIGINT'));
			await expect(starting).rejects.toThrow('Startup interrupted by SIGINT');
			expect(onCancelled).toHaveBeenCalledOnce();
			expect(stop).not.toHaveBeenCalled();

			resolveStart({ stop });
			await new Promise((resolve) => setImmediate(resolve));
			expect(stop).toHaveBeenCalledOnce();
			deadline.dispose();
		});

		test('does not invoke start when deadline is already aborted', async () => {
			const parentController = new AbortController();
			parentController.abort(new Error('Already cancelled'));
			const deadline = new StartupDeadline(60_000, parentController.signal);
			const start = vi.fn();
			const onCancelled = vi.fn();

			await expect(startContainerWithDeadline(start, deadline, onCancelled)).rejects.toThrow(
				'Already cancelled',
			);
			expect(start).not.toHaveBeenCalled();
			expect(onCancelled).not.toHaveBeenCalled();
			deadline.dispose();
		});

		test('propagates start errors without running cancellation cleanup when not aborted', async () => {
			const deadline = new StartupDeadline(60_000);
			const onCancelled = vi.fn();

			await expect(
				startContainerWithDeadline(
					async () => {
						throw new Error('Docker daemon unreachable');
					},
					deadline,
					onCancelled,
				),
			).rejects.toThrow('Docker daemon unreachable');
			expect(onCancelled).not.toHaveBeenCalled();
			deadline.dispose();
		});
	});
});
