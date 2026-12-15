import { getN8nVersion, type Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { GlobalConfig, InstanceAiConfig } from '@n8n/config';
import { SandboxClient, SandboxServiceError, type SharedVolume } from '@n8n/sandbox-client';
import { vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { SandboxSettingsService } from '@/services/sandbox-settings.service';

import { AssistantBundleProvisioningTask } from '../sandbox/assistant-bundle-provisioning.task';
import { ReleaseArchiveVerificationError } from '../sandbox/github-release-bundle-source';

const { acquire, volumeClient } = vi.hoisted(() => ({
	acquire: vi.fn(),
	volumeClient: { listSharedVolumes: vi.fn(), publishSharedVolume: vi.fn() },
}));

vi.mock('@n8n/backend-common', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/backend-common')>()),
	getN8nVersion: vi.fn(() => '3.4.1'),
}));

vi.mock('@n8n/sandbox-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/sandbox-client')>()),
	SandboxClient: vi.fn(function () {
		return volumeClient;
	}),
}));

vi.mock('../sandbox/github-release-bundle-source', async (importOriginal) => ({
	...(await importOriginal<typeof import('../sandbox/github-release-bundle-source')>()),
	ReleaseArchiveSource: vi.fn(function () {
		return { acquire };
	}),
}));

const SAMPLE_DIGEST = `sha256:${'a'.repeat(64)}`;
const SAMPLE_VOLUME: SharedVolume = {
	digest: SAMPLE_DIGEST,
	name: 'n8n-assistant-3.4.1',
	bytes: 100,
	tar: { entries: 1, contentBytes: 10, decompressedBytes: 10 },
	publishedAt: 1763380000,
};
const SERVICE_URL = 'https://sandbox.example';
const RELEASE_URL = 'https://github.com/n8n-io/n8n/releases/download/n8n%403.4.1';
const LOCATION_SETTING = 'N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_AUTO_PROVISIONING_LOCATION';
const ORIGINAL_ARCH = process.arch;

function setArch(arch: string) {
	Object.defineProperty(process, 'arch', { value: arch, configurable: true });
}

function createTask({
	instanceAi = {},
	deploymentType = 'default',
}: { instanceAi?: Partial<InstanceAiConfig>; deploymentType?: string } = {}) {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const sandboxSettingsService = mock<SandboxSettingsService>();
	sandboxSettingsService.resolveN8nSandboxConfig.mockResolvedValue({
		serviceUrl: SERVICE_URL,
		apiKey: 'admin-key',
	});
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(mock<ReturnType<OutboundHttp['transport']>>());
	const globalConfig = mock<GlobalConfig>({
		deployment: { type: deploymentType },
		instanceAi: {
			sandboxEnabled: true,
			sandboxProvider: 'n8n-sandbox',
			sandboxSharedVolumeEnabled: true,
			sandboxSharedVolumeAutoProvisioning: true,
			sandboxSharedVolumeAutoProvisioningLocation: '',
			...instanceAi,
		},
	});
	const task = new AssistantBundleProvisioningTask(
		globalConfig,
		logger,
		sandboxSettingsService,
		outboundHttp,
	);
	return { task, logger, sandboxSettingsService, outboundHttp };
}

const run = async (task: AssistantBundleProvisioningTask, signal = new AbortController().signal) =>
	await task.run(signal);

describe('AssistantBundleProvisioningTask', () => {
	const cleanup = vi.fn(async () => {});

	beforeEach(() => {
		setArch('x64');
		volumeClient.listSharedVolumes.mockResolvedValue([]);
		volumeClient.publishSharedVolume.mockResolvedValue({ volume: SAMPLE_VOLUME, created: true });
		acquire.mockResolvedValue({ filePath: '/tmp/archive.tar.gz', digest: SAMPLE_DIGEST, cleanup });
	});

	afterEach(() => {
		setArch(ORIGINAL_ARCH);
		vi.clearAllMocks();
	});

	it('runs every 15 minutes once per cluster, and the next occurrence is the retry', () => {
		const { task } = createTask();

		expect(task.name).toBe('assistant-bundle-provisioning');
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: 900 });
		expect(task.target).toEqual({
			scope: 'cluster',
			scheduler: { retryOnFailure: false, missedAfterSeconds: 900, timeoutSeconds: 1200 },
		});
	});

	it.each([
		['auto-provisioning is off', { instanceAi: { sandboxSharedVolumeAutoProvisioning: false } }],
		['the shared volume is off', { instanceAi: { sandboxSharedVolumeEnabled: false } }],
		['the sandbox is off', { instanceAi: { sandboxEnabled: false } }],
		['the provider is Daytona', { instanceAi: { sandboxProvider: 'daytona' } }],
		['the deployment is Cloud', { deploymentType: 'cloud' }],
	])('does nothing when %s', async (_label, overrides) => {
		const { task, sandboxSettingsService } = createTask(overrides);

		await run(task);

		expect(sandboxSettingsService.resolveN8nSandboxConfig).not.toHaveBeenCalled();
		expect(volumeClient.listSharedVolumes).not.toHaveBeenCalled();
		expect(acquire).not.toHaveBeenCalled();
	});

	it('does nothing without an n8n version or a sandbox service URL', async () => {
		vi.mocked(getN8nVersion).mockReturnValueOnce('');
		const { task, sandboxSettingsService } = createTask();
		await run(task);
		sandboxSettingsService.resolveN8nSandboxConfig.mockResolvedValue({});
		await run(task);

		expect(sandboxSettingsService.resolveN8nSandboxConfig).toHaveBeenCalledTimes(1);
		expect(volumeClient.listSharedVolumes).not.toHaveBeenCalled();
		expect(acquire).not.toHaveBeenCalled();
	});

	it('does not download when the service already has the volume', async () => {
		const { task } = createTask();
		volumeClient.listSharedVolumes.mockResolvedValue([SAMPLE_VOLUME]);

		await run(task);

		expect(volumeClient.listSharedVolumes).toHaveBeenCalledWith({ name: 'n8n-assistant-3.4.1' });
		expect(acquire).not.toHaveBeenCalled();
		expect(volumeClient.publishSharedVolume).not.toHaveBeenCalled();
	});

	it('downloads, verifies and publishes a missing volume, then removes the download', async () => {
		const { task, logger, outboundHttp } = createTask();
		const signal = new AbortController().signal;

		await run(task, signal);

		expect(outboundHttp.transport).toHaveBeenCalledWith({ useDefaultSsrfPolicy: 'safe' });
		expect(SandboxClient).toHaveBeenCalledWith({
			baseUrl: SERVICE_URL,
			apiKey: 'admin-key',
			requestTimeoutMs: 15_000,
		});
		expect(acquire).toHaveBeenCalledWith(
			new URL(`${RELEASE_URL}/n8n-assistant-3.4.1.tar.gz`),
			{
				releaseVersion: '3.4.1',
				acceptedSubjectNames: [
					'n8n-assistant-3.4.1.tar.gz',
					'n8n-assistant-3.4.1-linux-arm64.tar.gz',
				],
			},
			signal,
		);
		expect(volumeClient.publishSharedVolume).toHaveBeenCalledWith(
			expect.objectContaining({
				tarPath: '/tmp/archive.tar.gz',
				digest: SAMPLE_DIGEST,
				name: 'n8n-assistant-3.4.1',
			}),
		);
		expect(cleanup).toHaveBeenCalledTimes(1);
		expect(logger.info).toHaveBeenCalledWith('Published Assistant shared volume', {
			volumeName: 'n8n-assistant-3.4.1',
			digest: SAMPLE_DIGEST,
			bytes: 100,
			created: true,
		});
	});

	it('reads the sandbox service settings on every run', async () => {
		const { task, sandboxSettingsService } = createTask();
		sandboxSettingsService.resolveN8nSandboxConfig.mockResolvedValueOnce({
			serviceUrl: SERVICE_URL,
		});
		volumeClient.listSharedVolumes.mockResolvedValue([SAMPLE_VOLUME]);

		await run(task);
		await run(task);

		expect(vi.mocked(SandboxClient).mock.calls.map(([options]) => options.apiKey)).toEqual([
			undefined,
			'admin-key',
		]);
	});

	it.each([
		['', 'Assistant bundle failed verification; refusing to publish'],
		[
			'file:///data/n8n-assistant-3.4.0.tar.gz',
			`Assistant bundle failed verification; refusing to publish. Set ${LOCATION_SETTING} to the Assistant bundle of n8n 3.4.1`,
		],
	])(
		'logs a failed verification as an error without throwing (location "%s")',
		async (location, expectedMessage) => {
			const { task, logger } = createTask({
				instanceAi: { sandboxSharedVolumeAutoProvisioningLocation: location },
			});
			acquire.mockRejectedValue(new ReleaseArchiveVerificationError('signs another archive'));

			await expect(run(task)).resolves.toBeUndefined();

			expect(logger.error).toHaveBeenCalledWith(expectedMessage, {
				volumeName: 'n8n-assistant-3.4.1',
				error: 'signs another archive',
			});
			expect(volumeClient.publishSharedVolume).not.toHaveBeenCalled();
		},
	);

	it.each([403, 404, 501])(
		'warns that the service or key cannot publish when the service answers %i',
		async (status) => {
			const { task, logger } = createTask();
			volumeClient.listSharedVolumes.mockRejectedValue(new SandboxServiceError('no', status));

			await expect(run(task)).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'The sandbox service has no shared volumes, or its API key needs permission to publish shared volumes, so n8n could not publish the Assistant shared volume',
				{ volumeName: 'n8n-assistant-3.4.1', status },
			);
			expect(acquire).not.toHaveBeenCalled();
		},
	);

	it.each([
		['a rejected fetch', new TypeError('fetch failed')],
		['a 400 from the publish', new SandboxServiceError('request body ended', 400)],
	])('warns about %s without throwing and removes the download', async (_label, failure) => {
		const { task, logger } = createTask();
		volumeClient.publishSharedVolume.mockRejectedValue(failure);

		await expect(run(task)).resolves.toBeUndefined();

		expect(logger.warn).toHaveBeenCalledWith(
			'Failed to publish Assistant shared volume; sandboxes will use standard setup',
			{ volumeName: 'n8n-assistant-3.4.1', error: failure.message },
		);
		expect(cleanup).toHaveBeenCalledTimes(1);
	});

	it('warns when it cannot remove the download', async () => {
		const { task, logger } = createTask();
		cleanup.mockRejectedValueOnce(new Error('EACCES: permission denied, rmdir /tmp/archive'));

		await run(task);

		expect(volumeClient.publishSharedVolume).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith('Failed to remove the downloaded Assistant bundle', {
			error: 'EACCES: permission denied, rmdir /tmp/archive',
		});
	});

	it('stops before the download when the run is aborted', async () => {
		const { task, logger } = createTask();
		const controller = new AbortController();
		controller.abort(new Error('shutting down'));

		await run(task, controller.signal);

		expect(acquire).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
		expect(logger.error).not.toHaveBeenCalled();
	});

	it.each([
		['x64', `${RELEASE_URL}/n8n-assistant-3.4.1.tar.gz`],
		['arm64', `${RELEASE_URL}/n8n-assistant-3.4.1-linux-arm64.tar.gz`],
	])('downloads the release asset for %s when no location is set', async (arch, assetUrl) => {
		setArch(arch);
		const { task } = createTask();

		await run(task);

		expect(acquire.mock.calls[0][0].toString()).toBe(assetUrl);
	});

	it('skips an architecture without a release asset when no location is set', async () => {
		setArch('s390x');
		const { task, logger } = createTask();

		await run(task);

		expect(logger.info).toHaveBeenCalledWith(
			`n8n releases have no Assistant shared volume for s390x; set ${LOCATION_SETTING} to provision one`,
		);
		expect(volumeClient.listSharedVolumes).not.toHaveBeenCalled();
		expect(acquire).not.toHaveBeenCalled();
	});

	it.each([
		'https://mirror.example/n8n/n8n-assistant-3.4.1.tar.gz?token=abc',
		'file:///data/n8n-assistant-3.4.1.tar.gz',
	])('reads the archive from the location %s on any architecture', async (location) => {
		setArch('s390x');
		const { task } = createTask({
			instanceAi: { sandboxSharedVolumeAutoProvisioningLocation: location },
		});

		await run(task);

		expect(acquire.mock.calls[0][0].toString()).toBe(location);
		expect(volumeClient.publishSharedVolume).toHaveBeenCalledTimes(1);
	});

	it.each([
		'http://mirror.example/n8n-assistant-3.4.1.tar.gz',
		'ftp://mirror.example/n8n-assistant-3.4.1.tar.gz',
		'/data/n8n-assistant-3.4.1.tar.gz',
	])('refuses the location %s and does not publish', async (location) => {
		const { task, logger } = createTask({
			instanceAi: { sandboxSharedVolumeAutoProvisioningLocation: location },
		});

		await run(task);

		expect(logger.error).toHaveBeenCalledWith(
			`${LOCATION_SETTING} must be an https: or file: URL; skipping automatic provisioning of the Assistant shared volume`,
		);
		expect(volumeClient.listSharedVolumes).not.toHaveBeenCalled();
		expect(acquire).not.toHaveBeenCalled();
	});
});
