import { SandboxServiceError, type SharedVolume } from '@n8n/sandbox-client';
import { vi } from 'vitest';

import {
	AssistantBundlePublisher,
	type AssistantBundlePublisherOptions,
	type SharedVolumeClient,
} from '../sandbox/assistant-bundle-publisher.service';
import {
	ReleaseArchiveVerificationError,
	type ReleaseArchiveSource,
} from '../sandbox/github-release-bundle-source';

const SAMPLE_DIGEST = `sha256:${'a'.repeat(64)}`;
const SAMPLE_VOLUME: SharedVolume = {
	digest: SAMPLE_DIGEST,
	name: 'n8n-assistant-3.4.1',
	bytes: 100,
	tar: { entries: 1, contentBytes: 10, decompressedBytes: 10 },
	publishedAt: 1763380000,
};
const TARGET = {
	serviceUrl: 'https://sandbox.example',
	apiKey: 'admin-key',
	n8nVersion: '3.4.1',
};
const MINUTE_MS = 60_000;
const RELEASE_URL = 'https://github.com/n8n-io/n8n/releases/download/n8n%403.4.1';
const LOCATION_SETTING = 'N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_AUTO_PROVISIONING_LOCATION';

function createHarness(
	overrides: {
		config?: Partial<AssistantBundlePublisherOptions['config']>;
		deploymentType?: string;
		arch?: string;
	} = {},
) {
	const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const cleanup = vi.fn(async () => {});
	const acquire = vi.fn<ReleaseArchiveSource['acquire']>(async () => ({
		filePath: '/tmp/bundle.tar.gz',
		digest: SAMPLE_DIGEST,
		cleanup,
	}));
	const listSharedVolumes = vi.fn<SharedVolumeClient['listSharedVolumes']>(async () => []);
	const publishSharedVolume = vi.fn<SharedVolumeClient['publishSharedVolume']>(async () => ({
		volume: SAMPLE_VOLUME,
		created: true,
	}));
	let currentTimeMs = 1_700_000_000_000;

	const publisher = new AssistantBundlePublisher({
		config: {
			sandboxEnabled: true,
			sandboxProvider: 'n8n-sandbox',
			sandboxSharedVolumeEnabled: true,
			sandboxSharedVolumeAutoProvisioning: true,
			sandboxSharedVolumeAutoProvisioningLocation: '',
			...overrides.config,
		},
		deploymentType: overrides.deploymentType ?? 'default',
		logger,
		resolveN8nSandboxConfig: async () => ({ serviceUrl: TARGET.serviceUrl, apiKey: TARGET.apiKey }),
		source: { acquire },
		createVolumeClient: () => ({ listSharedVolumes, publishSharedVolume }),
		getCurrentVersion: () => TARGET.n8nVersion,
		arch: overrides.arch ?? 'x64',
		now: () => currentTimeMs,
	});

	/** Advances the clock, triggers a publish, and waits for it to settle. */
	const triggerAfter = async (deltaMs: number) => {
		currentTimeMs += deltaMs;
		publisher.ensurePublishedInBackground(TARGET);
		await publisher.waitForIdle();
	};

	return {
		publisher,
		logger,
		acquire,
		cleanup,
		listSharedVolumes,
		publishSharedVolume,
		triggerAfter,
	};
}

describe('AssistantBundlePublisher', () => {
	it.each([
		['auto-provisioning is off', { config: { sandboxSharedVolumeAutoProvisioning: false } }],
		['the shared volume is off', { config: { sandboxSharedVolumeEnabled: false } }],
		['the sandbox is off', { config: { sandboxEnabled: false } }],
		['the provider is Daytona', { config: { sandboxProvider: 'daytona' } }],
		['the deployment is Cloud', { deploymentType: 'cloud' }],
	])('does nothing when %s', async (_label, overrides) => {
		const { publisher, listSharedVolumes, acquire } = createHarness(overrides);

		publisher.ensurePublishedAtBoot();
		publisher.ensurePublishedInBackground(TARGET);
		await publisher.waitForIdle();

		expect(listSharedVolumes).not.toHaveBeenCalled();
		expect(acquire).not.toHaveBeenCalled();
	});

	it('does not download when the volume is already published', async () => {
		const { listSharedVolumes, acquire, publishSharedVolume, triggerAfter } = createHarness();
		listSharedVolumes.mockResolvedValueOnce([SAMPLE_VOLUME]);

		await triggerAfter(0);
		await triggerAfter(24 * 60 * MINUTE_MS);

		expect(listSharedVolumes).toHaveBeenCalledTimes(1);
		expect(listSharedVolumes).toHaveBeenCalledWith({ name: 'n8n-assistant-3.4.1' });
		expect(acquire).not.toHaveBeenCalled();
		expect(publishSharedVolume).not.toHaveBeenCalled();
	});

	it('downloads and publishes once for concurrent triggers, then removes the download', async () => {
		const { publisher, logger, acquire, cleanup, publishSharedVolume, triggerAfter } =
			createHarness();

		publisher.ensurePublishedAtBoot();
		publisher.ensurePublishedInBackground(TARGET);
		publisher.ensurePublishedInBackground(TARGET);
		await publisher.waitForIdle();
		await triggerAfter(24 * 60 * MINUTE_MS);

		expect(acquire).toHaveBeenCalledTimes(1);
		expect(acquire).toHaveBeenCalledWith(
			new URL(`${RELEASE_URL}/n8n-assistant-3.4.1.tar.gz`),
			{
				releaseVersion: '3.4.1',
				acceptedSubjectNames: [
					'n8n-assistant-3.4.1.tar.gz',
					'n8n-assistant-3.4.1-linux-arm64.tar.gz',
				],
			},
			expect.any(AbortSignal),
		);
		expect(publishSharedVolume).toHaveBeenCalledTimes(1);
		expect(publishSharedVolume).toHaveBeenCalledWith(
			expect.objectContaining({
				tarPath: '/tmp/bundle.tar.gz',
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

	it.each([403, 501, 404])(
		'skips the publish for this process with one warning when the service answers %i',
		async (status) => {
			const { logger, listSharedVolumes, acquire, triggerAfter } = createHarness();
			listSharedVolumes.mockRejectedValue(new SandboxServiceError('unsupported', status));

			await triggerAfter(0);
			await triggerAfter(24 * 60 * MINUTE_MS);

			expect(listSharedVolumes).toHaveBeenCalledTimes(1);
			expect(acquire).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'The sandbox service has no shared volumes, or its API key needs permission to publish shared volumes; skipping automatic provisioning of the Assistant shared volume',
				{ volumeName: 'n8n-assistant-3.4.1', status },
			);
		},
	);

	it('backs off and retries when the service answers 400', async () => {
		const { logger, publishSharedVolume, triggerAfter } = createHarness();
		publishSharedVolume.mockRejectedValueOnce(new SandboxServiceError('request body ended', 400));

		await triggerAfter(0);
		await triggerAfter(5 * MINUTE_MS);

		expect(publishSharedVolume).toHaveBeenCalledTimes(2);
		expect(logger.warn).toHaveBeenCalledWith(
			'Failed to publish Assistant shared volume; sandboxes will use standard setup',
			{ volumeName: 'n8n-assistant-3.4.1', error: 'request body ended' },
		);
		expect(logger.info).toHaveBeenCalledWith(
			'Published Assistant shared volume',
			expect.objectContaining({ volumeName: 'n8n-assistant-3.4.1' }),
		);
	});

	it('warns when it cannot remove the download', async () => {
		const { logger, cleanup, publishSharedVolume, triggerAfter } = createHarness();
		cleanup.mockRejectedValueOnce(new Error('EACCES: permission denied, rmdir /tmp/bundle'));

		await triggerAfter(0);

		expect(publishSharedVolume).toHaveBeenCalledTimes(1);
		expect(logger.warn).toHaveBeenCalledWith('Failed to remove the downloaded Assistant bundle', {
			error: 'EACCES: permission denied, rmdir /tmp/bundle',
		});
	});

	it.each([
		['a rejected fetch', new TypeError('fetch failed'), 'warn', 'error'],
		[
			'a failed verification',
			new ReleaseArchiveVerificationError('digest mismatch'),
			'error',
			'warn',
		],
	] as const)(
		'backs off 5 min, 15 min, 1 h after %s, logs it once, and recovers',
		async (_label, failure, firstLogLevel, unusedLogLevel) => {
			const { logger, acquire, publishSharedVolume, triggerAfter } = createHarness();
			acquire.mockRejectedValueOnce(failure);
			acquire.mockRejectedValueOnce(failure);
			acquire.mockRejectedValueOnce(failure);

			await triggerAfter(0);
			expect(logger[firstLogLevel]).toHaveBeenCalledTimes(1);

			await triggerAfter(5 * MINUTE_MS - 1);
			expect(acquire).toHaveBeenCalledTimes(1);
			await triggerAfter(1);
			expect(acquire).toHaveBeenCalledTimes(2);

			await triggerAfter(15 * MINUTE_MS - 1);
			expect(acquire).toHaveBeenCalledTimes(2);
			await triggerAfter(1);
			expect(acquire).toHaveBeenCalledTimes(3);

			await triggerAfter(60 * MINUTE_MS - 1);
			expect(acquire).toHaveBeenCalledTimes(3);
			await triggerAfter(1);
			expect(acquire).toHaveBeenCalledTimes(4);

			expect(publishSharedVolume).toHaveBeenCalledTimes(1);
			expect(logger[firstLogLevel]).toHaveBeenCalledTimes(1);
			expect(logger[unusedLogLevel]).not.toHaveBeenCalled();
			expect(logger.debug).toHaveBeenCalledTimes(2);
		},
	);

	it('aborts a running download on shutdown and does not start new ones', async () => {
		const { publisher, logger, acquire, listSharedVolumes } = createHarness();
		let markAcquireStarted!: () => void;
		const acquireStarted = new Promise<void>((resolve) => {
			markAcquireStarted = resolve;
		});
		acquire.mockImplementationOnce(
			async (_location, _expected, signal) =>
				await new Promise((_resolve, reject) => {
					markAcquireStarted();
					signal.addEventListener('abort', () => reject(new Error('aborted')));
				}),
		);

		publisher.ensurePublishedInBackground(TARGET);
		await acquireStarted;
		publisher.shutdown();
		await publisher.waitForIdle();
		publisher.ensurePublishedInBackground(TARGET);
		await publisher.waitForIdle();

		expect(listSharedVolumes).toHaveBeenCalledTimes(1);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('does not download when shutdown starts during the volume list request', async () => {
		const { publisher, logger, acquire, listSharedVolumes } = createHarness();
		let finishList!: (volumes: SharedVolume[]) => void;
		listSharedVolumes.mockImplementationOnce(
			async () => await new Promise((resolve) => (finishList = resolve)),
		);

		publisher.ensurePublishedInBackground(TARGET);
		await vi.waitFor(() => expect(listSharedVolumes).toHaveBeenCalled());
		publisher.shutdown();
		finishList([]);
		await publisher.waitForIdle();

		expect(acquire).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it.each([
		['x64', `${RELEASE_URL}/n8n-assistant-3.4.1.tar.gz`],
		['arm64', `${RELEASE_URL}/n8n-assistant-3.4.1-linux-arm64.tar.gz`],
	])('downloads the release asset for %s when no location is set', async (arch, assetUrl) => {
		const { acquire, publishSharedVolume, triggerAfter } = createHarness({ arch });

		await triggerAfter(0);

		expect(acquire.mock.calls[0][0].toString()).toBe(assetUrl);
		expect(publishSharedVolume).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'n8n-assistant-3.4.1' }),
		);
	});

	it('skips an architecture without a release asset once when no location is set', async () => {
		const { logger, listSharedVolumes, acquire, triggerAfter } = createHarness({ arch: 's390x' });

		await triggerAfter(0);
		await triggerAfter(24 * 60 * MINUTE_MS);

		expect(logger.info).toHaveBeenCalledTimes(1);
		expect(logger.info).toHaveBeenCalledWith(
			`n8n releases have no Assistant shared volume for s390x; set ${LOCATION_SETTING} to provision one`,
		);
		expect(listSharedVolumes).not.toHaveBeenCalled();
		expect(acquire).not.toHaveBeenCalled();
	});

	it.each([
		'https://mirror.example/n8n/n8n-assistant-3.4.1.tar.gz?token=abc',
		'file:///data/n8n-assistant-3.4.1.tar.gz',
	])('reads the archive from the location %s on any architecture', async (location) => {
		const { acquire, publishSharedVolume, triggerAfter } = createHarness({
			arch: 's390x',
			config: { sandboxSharedVolumeAutoProvisioningLocation: location },
		});

		await triggerAfter(0);

		expect(acquire.mock.calls[0][0].toString()).toBe(location);
		expect(publishSharedVolume).toHaveBeenCalledTimes(1);
	});

	it.each([
		'http://mirror.example/n8n-assistant-3.4.1.tar.gz',
		'ftp://mirror.example/n8n-assistant-3.4.1.tar.gz',
		'/data/n8n-assistant-3.4.1.tar.gz',
	])('refuses the location %s once and does not publish', async (location) => {
		const { logger, listSharedVolumes, acquire, triggerAfter } = createHarness({
			config: { sandboxSharedVolumeAutoProvisioningLocation: location },
		});

		await triggerAfter(0);
		await triggerAfter(24 * 60 * MINUTE_MS);

		expect(logger.error).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalledWith(
			`${LOCATION_SETTING} must be an https: or file: URL; skipping automatic provisioning of the Assistant shared volume`,
		);
		expect(listSharedVolumes).not.toHaveBeenCalled();
		expect(acquire).not.toHaveBeenCalled();
	});

	it('names the setting and the expected version when the location holds another version', async () => {
		const verificationMessage =
			'Attestation verification failed: Attestation signs the archive as ["n8n-assistant-3.4.0.tar.gz"], expected one of ["n8n-assistant-3.4.1.tar.gz","n8n-assistant-3.4.1-linux-arm64.tar.gz"]';
		const { logger, acquire, publishSharedVolume, triggerAfter } = createHarness({
			config: {
				sandboxSharedVolumeAutoProvisioningLocation: 'file:///data/n8n-assistant-3.4.0.tar.gz',
			},
		});
		acquire.mockRejectedValue(new ReleaseArchiveVerificationError(verificationMessage));

		await triggerAfter(0);

		expect(logger.error).toHaveBeenCalledWith(
			`Assistant bundle failed verification; refusing to publish. Set ${LOCATION_SETTING} to the Assistant bundle of n8n 3.4.1`,
			{ volumeName: 'n8n-assistant-3.4.1', error: verificationMessage },
		);
		expect(publishSharedVolume).not.toHaveBeenCalled();
	});

	it('re-checks a published volume that a sandbox did not find, at most once an hour', async () => {
		const { publisher, listSharedVolumes, publishSharedVolume, triggerAfter } = createHarness();
		await triggerAfter(0);

		await triggerAfter(60 * MINUTE_MS - 1);
		publisher.notifyVolumeNotFound(TARGET);
		await publisher.waitForIdle();
		expect(listSharedVolumes).toHaveBeenCalledTimes(1);

		await triggerAfter(1);
		publisher.notifyVolumeNotFound(TARGET);
		await publisher.waitForIdle();
		expect(listSharedVolumes).toHaveBeenCalledTimes(2);
		expect(publishSharedVolume).toHaveBeenCalledTimes(2);
	});
});
