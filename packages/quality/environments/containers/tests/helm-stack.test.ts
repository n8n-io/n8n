import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';

import {
	buildHelmSetFlags,
	buildLocalStackManifest,
	buildMainPodServiceManifest,
	DEFAULT_LICENSE_TENANT_ID,
	deriveRunnersImage,
	escapeHelmSetValue,
	getExposedNodePorts,
	isHelmProfileName,
	isLocalStackS3Healthy,
	LICENSE_SECRET_NAME,
	LOCALSTACK_NODE_PORT,
	LOCALSTACK_S3_CREDENTIALS,
	LOCALSTACK_S3_REGION,
	LOCALSTACK_S3_SERVICE_HOST,
	MAIN_POD_NODE_PORT_BASE,
	N8N_NODE_PORT,
	parseHelmCliArgs,
	parseImageName,
	resolveChartFiles,
	resolveHelmStackOptions,
	resolveLicenseEnv,
	S3_SECRET_NAME,
	usesChartLicenseSecret,
	WEBHOOK_NODE_PORT,
} from '../helm-helpers';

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
		test.each(['standalone', 'minimal', 'multi-main', 'webhook-processor', 's3'])(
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
			expect(resolved.runPreHook).toBe(true);
			expect(getExposedNodePorts(resolved)).toEqual([N8N_NODE_PORT]);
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
			expect(getExposedNodePorts(resolved)).toEqual([
				N8N_NODE_PORT,
				WEBHOOK_NODE_PORT,
				LOCALSTACK_NODE_PORT,
			]);
		});

		test('rejects unknown profile, invalid bucket name, and s3Bucket without localstackS3', () => {
			expect(() => resolveHelmStackOptions({ profile: 'azure' as 's3' }, {})).toThrow(
				/Unknown Helm profile "azure"/,
			);
			expect(() =>
				resolveHelmStackOptions({ localstackS3: true, s3Bucket: 'INVALID_BUCKET' }, {}),
			).toThrow(/Invalid S3 bucket name/);
			expect(() => resolveHelmStackOptions({ s3Bucket: 'valid-bucket' }, {})).toThrow(
				/s3Bucket requires localstackS3/,
			);
		});

		test('rejects exposeMainPods with fewer than 2 replicas', () => {
			expect(() =>
				resolveHelmStackOptions({ exposeMainPods: true, mainReplicaCount: 1 }, {}),
			).toThrow(/mainReplicaCount must be an integer >= 2/);
		});

		test('allows explicit overrides on top of profile defaults', () => {
			const resolved = resolveHelmStackOptions(
				{
					profile: 's3',
					runPreHook: true,
					valuesFiles: ['custom-a.yaml'],
				},
				{ N8N_LICENSE_CERT: 'cert-value' },
			);
			expect(resolved.runPreHook).toBe(true);
			expect(resolved.extraValuesFiles).toHaveLength(1);
			expect(resolved.extraValuesFiles[0]).toMatch(/custom-a\.yaml$/);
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

	describe('usesChartLicenseSecret', () => {
		test('tracks license.enabled across ordered values files', () => {
			expect(usesChartLicenseSecret(['queueMode:\n  enabled: true\n'])).toBe(false);
			expect(
				usesChartLicenseSecret([
					'license:\n  enabled: true\n  activationKey: placeholder\n',
					'license:\n  activationKey: null\n',
				]),
			).toBe(true);
			expect(
				usesChartLicenseSecret([
					'license:\n  enabled: true # comment\n',
					'license:\n  enabled: false\n',
				]),
			).toBe(false);
		});
	});

	describe('buildHelmSetFlags and escapeHelmSetValue', () => {
		test('escapes commas and backslashes', () => {
			expect(escapeHelmSetValue('a,b\\c')).toBe('a\\,b\\\\c');
		});

		test('builds base flags for standalone without webhook or S3 overrides', () => {
			const flags = buildHelmSetFlags({
				image: {
					repository: 'n8nio/n8n',
					tag: 'local',
					runnersRepository: 'n8nio/runners',
				},
				baseUrl: 'http://localhost:30080',
				envOverrides: { E2E_TESTS: 'true' },
			});

			expect(flags).toEqual([
				'--set',
				'image.repository=n8nio/n8n',
				'--set',
				'image.tag=local',
				'--set',
				'taskRunners.image.repository=n8nio/runners',
				'--set',
				'editor.url=http://localhost:30080',
				'--set-string',
				'env.shared.N8N_DIAGNOSTICS_ENABLED=false',
				'--set-string',
				'env.shared.N8N_DYNAMIC_BANNERS_ENABLED=false',
				'--set-string',
				'env.shared.E2E_TESTS=true',
			]);
		});

		test('avoids duplicating N8N_LICENSE_ACTIVATION_KEY when chart manages license', () => {
			const flags = buildHelmSetFlags({
				image: {
					repository: 'n8nio/n8n',
					tag: 'local',
					runnersRepository: 'n8nio/runners',
				},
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
			expect(flags).toContain('env.shared.N8N_LICENSE_CERT.secretKeyRef.key=license-cert');
			expect(flags.join(' ')).not.toContain('N8N_LICENSE_ACTIVATION_KEY');
			expect(flags.join(' ')).not.toContain('N8N_LICENSE_TENANT_ID');
			expect(flags.join(' ')).not.toContain('act-key');
			expect(flags.join(' ')).not.toContain('cert-data');
		});

		test('adds webhook.url and LocalStack S3 settings when enabled', () => {
			const flags = buildHelmSetFlags({
				image: {
					repository: 'n8nio/n8n',
					tag: 'local',
					runnersRepository: 'n8nio/runners',
				},
				baseUrl: 'http://localhost:30080',
				webhookUrl: 'http://localhost:30081',
				localstackS3: {
					bucket: 'n8n-helm-s3-1234',
					region: LOCALSTACK_S3_REGION,
					host: LOCALSTACK_S3_SERVICE_HOST,
					accessKeyId: LOCALSTACK_S3_CREDENTIALS.accessKeyId,
				},
				license: {
					activationKey: 'act-key',
					tenantId: '1001',
					chartManagesLicense: false,
				},
			});

			expect(flags).toContain('webhook.url=http://localhost:30081');
			expect(flags).toContain('s3.enabled=true');
			expect(flags).toContain('s3.bucket.name=n8n-helm-s3-1234');
			expect(flags).toContain(`s3.bucket.host=${LOCALSTACK_S3_SERVICE_HOST}`);
			expect(flags).toContain('s3.storage.forcePathStyle=true');
			expect(flags).toContain(`s3.auth.secretAccessKeySecret.name=${S3_SECRET_NAME}`);
			expect(flags).toContain('env.shared.N8N_EXTERNAL_STORAGE_S3_PROTOCOL=http');
			expect(flags).toContain(
				`env.shared.N8N_LICENSE_ACTIVATION_KEY.secretKeyRef.name=${LICENSE_SECRET_NAME}`,
			);
			expect(flags).toContain(
				`env.shared.N8N_LICENSE_TENANT_ID.secretKeyRef.name=${LICENSE_SECRET_NAME}`,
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
				'--expose-webhook-processor',
				'--image',
				'n8nio/n8n:local',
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
					exposeWebhookProcessor: true,
					n8nImage: 'n8nio/n8n:local',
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

		test('rejects invalid --env format and unknown --profile', () => {
			expect(() => parseHelmCliArgs(['--env', 'MISSING_EQUALS'])).toThrow(/Invalid --env format/);
			expect(() => parseHelmCliArgs(['--env', '=no-key'])).toThrow(/Invalid --env format/);
			expect(() => parseHelmCliArgs(['--profile', 'bogus'])).toThrow(/Unknown --profile "bogus"/);
		});
	});
});
