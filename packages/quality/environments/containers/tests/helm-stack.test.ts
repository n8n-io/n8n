import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
	buildHelmSetFlags,
	buildHelmUpgradeArgs,
	DEFAULT_HELM_RELEASE_NAME,
	DEFAULT_LICENSE_TENANT_ID,
	DEFAULT_STARTUP_TIMEOUT_MS,
	DEFAULT_UPGRADE_FROM_IMAGE,
	deriveRunnersImage,
	escapeHelmSetValue,
	evaluatePodReplacement,
	EXTENDED_STARTUP_TIMEOUT_MS,
	getExposedNodePorts,
	isLocalStackS3Healthy,
	LICENSE_SECRET_NAME,
	MAX_MAIN_REPLICA_COUNT,
	parseHelmCliArgs,
	parseImageName,
	parsePodStatuses,
	resolveChartFiles,
	resolveHelmStackOptions,
	resolveHelmWaitTimeout,
	resolveLicenseEnv,
	writeProfileValuesFile,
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

	describe('parseImageName and deriveRunnersImage', () => {
		test('parses registry ports, missing tags, and derives sibling runners image', () => {
			expect(parseImageName('localhost:5000/org/n8n:dev')).toEqual({
				repository: 'localhost:5000/org/n8n',
				tag: 'dev',
			});
			expect(parseImageName('localhost:5000/org/n8n')).toEqual({
				repository: 'localhost:5000/org/n8n',
				tag: 'latest',
			});
			expect(deriveRunnersImage('ghcr.io/n8n-io/n8n:ci-999')).toEqual({
				repository: 'ghcr.io/n8n-io/n8n',
				tag: 'ci-999',
				runnersRepository: 'ghcr.io/n8n-io/runners',
				runnersImage: 'ghcr.io/n8n-io/runners:ci-999',
			});
		});
	});

	describe('resolveLicenseEnv and resolveHelmStackOptions', () => {
		test('applies license override precedence, empty-string clearing, and default tenantId', () => {
			expect(
				resolveLicenseEnv(
					{
						N8N_LICENSE_ACTIVATION_KEY: 'host-key',
						N8N_LICENSE_CERT: 'host-cert',
						N8N_LICENSE_TENANT_ID: '2000',
					},
					{ N8N_LICENSE_ACTIVATION_KEY: 'override-key', N8N_LICENSE_CERT: '' },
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
			).toEqual({ activationKey: undefined, cert: undefined, tenantId: undefined });

			expect(resolveLicenseEnv({}, { N8N_LICENSE_CERT: 'cli-cert' })).toEqual({
				activationKey: undefined,
				cert: 'cli-cert',
				tenantId: DEFAULT_LICENSE_TENANT_ID,
			});
		});

		test('resolves upgrade profile defaults, env override, and startup timeouts', () => {
			expect(DEFAULT_UPGRADE_FROM_IMAGE).toMatch(/^ghcr\.io\/n8n-io\/n8n:\d+\.\d+\.\d+$/);

			const upgradeDefaults = resolveHelmStackOptions({ profile: 'upgrade' }, {});
			expect(upgradeDefaults.example).toBe('standalone');
			expect(upgradeDefaults.n8nImage).toBe(DEFAULT_UPGRADE_FROM_IMAGE);
			expect(upgradeDefaults.upgradeTargetImage).toBe(TEST_CONTAINER_IMAGES.n8n);
			expect(upgradeDefaults.startupTimeoutMs).toBe(EXTENDED_STARTUP_TIMEOUT_MS);

			const upgradeFromEnv = resolveHelmStackOptions(
				{ profile: 'upgrade', upgradeTargetImage: 'ghcr.io/n8n-io/n8n:ci-42' },
				{ N8N_HELM_UPGRADE_FROM_IMAGE: 'ghcr.io/n8n-io/n8n:3.4.0' },
			);
			expect(upgradeFromEnv.n8nImage).toBe('ghcr.io/n8n-io/n8n:3.4.0');
			expect(upgradeFromEnv.upgradeTargetImage).toBe('ghcr.io/n8n-io/n8n:ci-42');

			const standalone = resolveHelmStackOptions({ profile: 'standalone' }, {});
			expect(standalone.upgradeTargetImage).toBeUndefined();
			expect(standalone.startupTimeoutMs).toBe(DEFAULT_STARTUP_TIMEOUT_MS);
		});

		test('enforces profile, license, bucket, upgrade image, valuesFiles, and mainReplicaCount guardrails', () => {
			expect(() => resolveHelmStackOptions({ profile: 'azure' as 's3' }, {})).toThrow(
				/Unknown Helm profile "azure"/,
			);
			expect(() => resolveHelmStackOptions({ profile: 'multi-main' }, {})).toThrow(
				/requires N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT/,
			);
			expect(() => resolveHelmStackOptions({ example: 'production-s3' }, {})).toThrow(
				/Helm example "production-s3" requires N8N_LICENSE_ACTIVATION_KEY or N8N_LICENSE_CERT/,
			);
			expect(() =>
				resolveHelmStackOptions(
					{ profile: 'multi-main', example: 'standalone' },
					{ N8N_LICENSE_CERT: 'cert-value' },
				),
			).toThrow(/Cannot combine Helm profile "multi-main"/);
			expect(() =>
				resolveHelmStackOptions({ profile: 'upgrade', upgradeTargetImage: '   ' }, {}),
			).toThrow(/upgradeTargetImage cannot be empty/);
			expect(() =>
				resolveHelmStackOptions(
					{ n8nImage: 'n8nio/n8n', upgradeTargetImage: 'n8nio/n8n:latest' },
					{},
				),
			).toThrow(/upgradeTargetImage .* must differ from initial n8nImage/);
			expect(() => resolveHelmStackOptions({ s3Bucket: 'valid-bucket' }, {})).toThrow(
				/s3Bucket requires localstackS3/,
			);
			expect(() =>
				resolveHelmStackOptions({ localstackS3: true, s3Bucket: 'INVALID_BUCKET' }, {}),
			).toThrow(/Invalid S3 bucket name/);
			expect(() => resolveHelmStackOptions({ valuesFiles: ['   '] }, {})).toThrow(
				/Custom Helm values file path cannot be empty/,
			);
			expect(() => resolveHelmStackOptions({ mainReplicaCount: 2 }, {})).toThrow(
				/mainReplicaCount requires exposeMainPods/,
			);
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
			expect(Math.max(...maxPorts)).toBeLessThanOrEqual(32767);
		});
	});

	describe('resolveChartFiles and writeProfileValuesFile', () => {
		test('layers profile default values before custom values files and resolves optional pre.sh', () => {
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
			writeFileSync(customFile, 'webhookProcessor:\n  enabled: true\n');

			const multiMain = resolveHelmStackOptions(
				{ profile: 'multi-main' },
				{ N8N_LICENSE_CERT: 'cert-value' },
			);
			expect(multiMain.extraValuesFiles).toEqual([]);
			expect(multiMain.profileDefaultValues).toBeDefined();

			const webhookProcessor = resolveHelmStackOptions({ profile: 'webhook-processor' }, {});
			expect(webhookProcessor.profileDefaultValues).toEqual({
				env: { shared: { N8N_LOG_LEVEL: 'debug' } },
			});

			const profileValuesFile = writeProfileValuesFile(
				chartDir,
				'multi-main',
				multiMain.profileDefaultValues!,
			);
			expect(JSON.parse(readFileSync(profileValuesFile, 'utf-8'))).toEqual({
				webhookProcessor: {
					enabled: false,
					disableProductionWebhooksOnMainProcess: false,
				},
				hpa: { webhookProcessor: { enabled: false } },
				networkPolicy: { ingress: [] },
				env: { shared: { N8N_LOG_OUTPUT: 'console' } },
			});

			expect(
				resolveChartFiles(chartDir, 'multi-main-queue', [customFile], profileValuesFile),
			).toEqual({
				valuesFiles: [exampleFile, overlayFile, profileValuesFile, customFile],
				preHookPath: preHookFile,
			});
		});

		test('omits missing pre.sh and throws when chart example, profile values, or custom values are missing', () => {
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
				resolveChartFiles(chartDir, 'minimal', [], join(chartDir, 'missing-profile.json')),
			).toThrow(/Profile Helm values file not found/);
			expect(() =>
				resolveChartFiles(chartDir, 'minimal', [join(chartDir, 'missing.yaml')]),
			).toThrow(/Custom Helm values file not found/);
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
						status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
					},
					{
						metadata: {
							name: 'n8n-worker-old',
							uid: 'uid-old',
							deletionTimestamp: '2026-12-01T10:00:00Z',
						},
						spec: { containers: [{ name: 'n8n-worker', image: 'n8nio/n8n:local' }] },
						status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
					},
					{
						metadata: { name: 'n8n-worker-a', uid: 'uid-a' },
						spec: { containers: [{ name: 'n8n-worker', image: 'n8nio/n8n:local' }] },
						status: { phase: 'Pending', conditions: [{ type: 'Ready', status: 'False' }] },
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

		test('tracks replacement progress while ignoring initial sibling and terminating pods', () => {
			const makePod = (
				name: string,
				uid: string,
				overrides: { phase?: string; ready?: boolean; terminating?: boolean } = {},
			) => ({
				name,
				uid,
				phase: overrides.phase ?? 'Running',
				ready: overrides.ready ?? false,
				terminating: overrides.terminating ?? false,
				containers: { 'n8n-worker': 'n8nio/n8n:local' },
			});

			const oldTerminating = makePod('n8n-worker-old', 'uid-old', { terminating: true });
			const sibling = makePod('n8n-worker-sibling', 'uid-sibling', { ready: true });
			const staleTerminating = makePod('n8n-worker-stale', 'uid-stale', { terminating: true });
			const newPending = makePod('n8n-worker-new', 'uid-new', { phase: 'Pending' });
			const newReady = makePod('n8n-worker-new', 'uid-new', { ready: true });
			const initialUids = new Set(['uid-old', 'uid-sibling']);

			expect(
				evaluatePodReplacement([oldTerminating, sibling, staleTerminating], 'uid-old', initialUids),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: true,
				replacementPod: undefined,
				readyReplacementPod: undefined,
			});

			expect(
				evaluatePodReplacement([oldTerminating, sibling, newPending], 'uid-old', initialUids),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: true,
				replacementPod: newPending,
				readyReplacementPod: undefined,
			});

			expect(evaluatePodReplacement([sibling, newReady], 'uid-old', initialUids)).toEqual({
				oldPodPresent: false,
				oldPodTerminating: false,
				replacementPod: newReady,
				readyReplacementPod: newReady,
			});

			// Never treats the deleted pod as its own replacement even if omitted from initialPodUids.
			expect(
				evaluatePodReplacement(
					[makePod('n8n-worker-old', 'uid-old', { ready: true })],
					'uid-old',
					new Set(),
				),
			).toEqual({
				oldPodPresent: true,
				oldPodTerminating: false,
				replacementPod: undefined,
				readyReplacementPod: undefined,
			});
		});
	});

	describe('escapeHelmSetValue and buildHelmSetFlags', () => {
		const baseImage = {
			repository: 'n8nio/n8n',
			tag: 'local',
			runnersRepository: 'n8nio/runners',
		};

		test('escapes Helm strvals characters and applies last-wins env overrides', () => {
			expect(escapeHelmSetValue('{"a":1,"b":"x\\y"}')).toBe('\\{"a":1\\,"b":"x\\\\y"\\}');

			const flags = buildHelmSetFlags({
				image: baseImage,
				baseUrl: 'http://localhost:30080',
				envOverrides: {
					N8N_DIAGNOSTICS_ENABLED: 'true',
					N8N_LOG_OUTPUT: 'console,file',
				},
			});

			expect(flags).toContain('env.shared.N8N_DIAGNOSTICS_ENABLED=true');
			expect(flags).not.toContain('env.shared.N8N_DIAGNOSTICS_ENABLED=false');
			expect(flags).toContain('env.shared.N8N_LOG_OUTPUT=console\\,file');
		});

		test('keeps license secrets out of CLI flags and rejects chart-managed license duplicates', () => {
			const flags = buildHelmSetFlags({
				image: baseImage,
				baseUrl: 'http://localhost:30080',
				license: {
					activationKey: 'act-key',
					cert: 'cert-data',
					tenantId: '1001',
					chartManagesLicense: true,
				},
			});

			expect(flags).toContain(
				`env.shared.N8N_LICENSE_CERT.secretKeyRef.name=${LICENSE_SECRET_NAME}`,
			);
			expect(flags.some((f) => f.includes('act-key') || f.includes('cert-data'))).toBe(false);
			expect(flags.some((f) => f.startsWith('env.shared.N8N_LICENSE_ACTIVATION_KEY'))).toBe(false);
			expect(flags.some((f) => f.startsWith('env.shared.N8N_LICENSE_TENANT_ID'))).toBe(false);

			expect(() =>
				buildHelmSetFlags({
					image: baseImage,
					baseUrl: 'http://localhost:30080',
					license: { activationKey: 'act-key', tenantId: '1001', chartManagesLicense: true },
					envOverrides: { N8N_LICENSE_ACTIVATION_KEY: 'duplicate-key' },
				}),
			).toThrow(/Cannot pass N8N_LICENSE_ACTIVATION_KEY in envOverrides/);
		});
	});

	describe('resolveHelmWaitTimeout, buildHelmUpgradeArgs, and isLocalStackS3Healthy', () => {
		test('computes Helm wait timeout with safety margin and 1s lower bound', () => {
			expect(resolveHelmWaitTimeout(299_000)).toBe('269s');
			expect(resolveHelmWaitTimeout(120_000, 20_000)).toBe('100s');
			expect(resolveHelmWaitTimeout(20_000)).toBe('10s');
			expect(resolveHelmWaitTimeout(500)).toBe('1s');
		});

		test('builds helm upgrade args with escaped target image and rejects empty required fields', () => {
			expect(
				buildHelmUpgradeArgs({
					chartPath: '/tmp/chart/charts/n8n',
					targetImage: 'localhost:5000/org/n8n:rc,1',
					timeout: '3m',
				}),
			).toEqual([
				'upgrade',
				DEFAULT_HELM_RELEASE_NAME,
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

		test('parses LocalStack S3 readiness states and rejects invalid payloads', () => {
			expect(isLocalStackS3Healthy(JSON.stringify({ services: { s3: 'available' } }))).toBe(true);
			expect(isLocalStackS3Healthy(JSON.stringify({ services: { s3: 'running' } }))).toBe(true);
			expect(isLocalStackS3Healthy(JSON.stringify({ services: { s3: 'starting' } }))).toBe(false);
			expect(isLocalStackS3Healthy(JSON.stringify({ services: { sqs: 'available' } }))).toBe(false);
			expect(isLocalStackS3Healthy('not-json')).toBe(false);
		});
	});

	describe('parseHelmCliArgs', () => {
		test('parses repeatable values, env pairs with equals signs, profile flags, and output paths', () => {
			expect(parseHelmCliArgs(['--help'])).toEqual({ help: true, config: {} });

			expect(
				parseHelmCliArgs([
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
				]),
			).toEqual({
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

		test('rejects malformed env, unknown profile, invalid replica count, conflicting flags, and empty paths', () => {
			expect(() => parseHelmCliArgs(['--env', 'MISSING_EQUALS'])).toThrow(/Invalid --env format/);
			expect(() => parseHelmCliArgs(['--env', '=no-key'])).toThrow(/Invalid --env format/);
			expect(() => parseHelmCliArgs(['--profile', 'bogus'])).toThrow(/Unknown --profile "bogus"/);
			expect(() => parseHelmCliArgs(['--main-replica-count', 'two'])).toThrow(
				/Invalid --main-replica-count/,
			);
			expect(() => parseHelmCliArgs(['--main-replica-count', '1'])).toThrow(
				`mainReplicaCount must be an integer between 2 and ${MAX_MAIN_REPLICA_COUNT}`,
			);
			expect(() =>
				parseHelmCliArgs(['--main-replica-count', String(MAX_MAIN_REPLICA_COUNT + 1)]),
			).toThrow(`mainReplicaCount must be an integer between 2 and ${MAX_MAIN_REPLICA_COUNT}`);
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

		test('skips start when already aborted and skips cancel cleanup on normal start error', async () => {
			const abortedController = new AbortController();
			abortedController.abort(new Error('Already cancelled'));
			const abortedDeadline = new StartupDeadline(60_000, abortedController.signal);
			const start = vi.fn();
			const onCancelled = vi.fn();

			await expect(startContainerWithDeadline(start, abortedDeadline, onCancelled)).rejects.toThrow(
				'Already cancelled',
			);
			expect(start).not.toHaveBeenCalled();
			expect(onCancelled).not.toHaveBeenCalled();
			abortedDeadline.dispose();

			const errorDeadline = new StartupDeadline(60_000);
			await expect(
				startContainerWithDeadline(
					async () => {
						throw new Error('Docker daemon unreachable');
					},
					errorDeadline,
					onCancelled,
				),
			).rejects.toThrow('Docker daemon unreachable');
			expect(onCancelled).not.toHaveBeenCalled();
			errorDeadline.dispose();
		});
	});
});
