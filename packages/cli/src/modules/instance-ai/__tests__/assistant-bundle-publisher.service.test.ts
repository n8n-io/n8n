import { SandboxServiceError } from '@n8n/sandbox-client';
import { vi } from 'vitest';

import {
	AssistantBundlePublisher,
	AssistantBundleSourceError,
	type AcquiredAssistantBundle,
	type AssistantBundlePublisherLogger,
	type AssistantBundlePublisherOptions,
	type AssistantBundleSource,
	type SharedVolumeClient,
} from '../sandbox';

const SAMPLE_DIGEST = `sha256:${'a'.repeat(64)}`;
const SAMPLE_BODY = Buffer.from('fake-bundle-tar-gz');

function createHarness(
	overrides: {
		config?: Partial<AssistantBundlePublisherOptions['config']>;
		deploymentType?: string;
		now?: () => number;
		resolveN8nSandboxConfig?: AssistantBundlePublisherOptions['resolveN8nSandboxConfig'];
		getCurrentVersion?: () => string;
	} = {},
) {
	const logger: AssistantBundlePublisherLogger = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	};
	const cleanup = vi.fn(async () => {});
	const acquire = vi.fn(
		async (_n8nVersion: string, _signal: AbortSignal): Promise<AcquiredAssistantBundle> => ({
			filePath: '/tmp/bundle.tar.gz',
			digest: SAMPLE_DIGEST,
			size: SAMPLE_BODY.length,
			cleanup,
		}),
	);
	const source: AssistantBundleSource = { acquire };
	const listSharedVolumes = vi.fn<SharedVolumeClient['listSharedVolumes']>(async () => []);
	const publishSharedVolume = vi.fn(async () => ({
		volume: {
			digest: SAMPLE_DIGEST,
			name: 'n8n-assistant-3.4.1',
			bytes: SAMPLE_BODY.length,
			tar: { entries: 1, contentBytes: 10, decompressedBytes: 10 },
			publishedAt: 1763380000,
		},
		created: true,
	}));
	const volumeClient: SharedVolumeClient = {
		listSharedVolumes,
		publishSharedVolume,
	};
	const createVolumeClient = vi.fn(() => volumeClient);
	let currentTimeMs = 1_700_000_000_000;
	const now = overrides.now ?? (() => currentTimeMs);
	const advanceTimeMs = (deltaMs: number) => {
		currentTimeMs += deltaMs;
	};

	const publisher = new AssistantBundlePublisher({
		config: {
			sandboxEnabled: true,
			sandboxProvider: 'n8n-sandbox',
			sandboxSharedVolumeEnabled: true,
			sandboxSharedVolumeAutoPublish: true,
			...overrides.config,
		},
		deploymentType: overrides.deploymentType ?? 'default',
		logger,
		resolveN8nSandboxConfig:
			overrides.resolveN8nSandboxConfig ??
			(async () => ({ serviceUrl: 'https://sandbox.example', apiKey: 'admin-key' })),
		source,
		createVolumeClient,
		getCurrentVersion: overrides.getCurrentVersion ?? (() => '3.4.1'),
		now,
	});

	return {
		publisher,
		logger,
		acquire,
		cleanup,
		listSharedVolumes,
		publishSharedVolume,
		createVolumeClient,
		advanceTimeMs,
	};
}

const DEFAULT_TARGET = {
	serviceUrl: 'https://sandbox.example',
	apiKey: 'admin-key',
	n8nVersion: '3.4.1',
};

describe('AssistantBundlePublisher', () => {
	describe('eligibility guards', () => {
		it.each([
			['autoPublish off', { config: { sandboxSharedVolumeAutoPublish: false } }],
			['sharedVolume off', { config: { sandboxSharedVolumeEnabled: false } }],
			['sandbox off', { config: { sandboxEnabled: false } }],
			['daytona provider', { config: { sandboxProvider: 'daytona' } }],
			['cloud deployment', { deploymentType: 'cloud' }],
		])('does nothing when %s', async (_label, overrides) => {
			const { publisher, listSharedVolumes, acquire } = createHarness(overrides);

			publisher.ensurePublishedAtBoot();
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			expect(listSharedVolumes).not.toHaveBeenCalled();
			expect(acquire).not.toHaveBeenCalled();
		});

		it('skips versions that do not form a valid shared volume name', async () => {
			const { publisher, listSharedVolumes } = createHarness();

			publisher.ensurePublishedInBackground({ ...DEFAULT_TARGET, n8nVersion: 'dev/local+build' });
			await publisher.waitForIdle();

			expect(listSharedVolumes).not.toHaveBeenCalled();
		});
	});

	describe('happy paths and deduplication', () => {
		it('marks published and skips the bundle source when the volume already exists', async () => {
			const { publisher, listSharedVolumes, acquire, publishSharedVolume } = createHarness();
			listSharedVolumes.mockResolvedValueOnce([
				{
					digest: SAMPLE_DIGEST,
					name: 'n8n-assistant-3.4.1',
					bytes: 100,
					tar: { entries: 1, contentBytes: 10, decompressedBytes: 10 },
					publishedAt: 1763380000,
				},
			]);

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			expect(listSharedVolumes).toHaveBeenCalledTimes(1);
			expect(listSharedVolumes).toHaveBeenCalledWith({ name: 'n8n-assistant-3.4.1' });
			expect(acquire).not.toHaveBeenCalled();
			expect(publishSharedVolume).not.toHaveBeenCalled();
		});

		it('acquires, publishes, cleans up the temp file, and deduplicates concurrent triggers', async () => {
			const { publisher, listSharedVolumes, acquire, publishSharedVolume, cleanup, logger } =
				createHarness();

			publisher.ensurePublishedAtBoot();
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			expect(listSharedVolumes).toHaveBeenCalledTimes(1);
			expect(acquire).toHaveBeenCalledTimes(1);
			expect(publishSharedVolume).toHaveBeenCalledWith(
				expect.objectContaining({
					tarPath: '/tmp/bundle.tar.gz',
					digest: SAMPLE_DIGEST,
					name: 'n8n-assistant-3.4.1',
				}),
			);
			expect(cleanup).toHaveBeenCalledTimes(1);
			expect(logger.info).toHaveBeenCalledWith(
				'Published Assistant shared volume',
				expect.objectContaining({ volumeName: 'n8n-assistant-3.4.1', created: true }),
			);
		});

		it('treats an already-existing 200 publish result as published', async () => {
			const { publisher, publishSharedVolume } = createHarness();
			publishSharedVolume.mockResolvedValueOnce({
				volume: {
					digest: SAMPLE_DIGEST,
					name: 'n8n-assistant-3.4.1',
					bytes: SAMPLE_BODY.length,
					tar: { entries: 1, contentBytes: 10, decompressedBytes: 10 },
					publishedAt: 1763380000,
				},
				created: false,
			});

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			expect(publishSharedVolume).toHaveBeenCalledTimes(1);
		});
	});

	describe('re-check on not_found', () => {
		it('re-checks and republishes at most once per hour after a volume was previously published', async () => {
			const { publisher, listSharedVolumes, publishSharedVolume, advanceTimeMs } = createHarness();

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(publishSharedVolume).toHaveBeenCalledTimes(1);

			// Within the 1-hour throttle window: no re-check.
			advanceTimeMs(30 * 60_000);
			publisher.notifyVolumeNotFound(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(listSharedVolumes).toHaveBeenCalledTimes(1);

			// Past 1 hour: re-check and republish.
			advanceTimeMs(30 * 60_000);
			publisher.notifyVolumeNotFound(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(listSharedVolumes).toHaveBeenCalledTimes(2);
			expect(publishSharedVolume).toHaveBeenCalledTimes(2);
		});
	});

	describe('failure handling', () => {
		it.each([
			['403 tenant key', new SandboxServiceError('forbidden', 403), 'info'],
			[
				'501 volume_store_disabled',
				new SandboxServiceError('disabled', 501, 501, 'volume_store_disabled'),
				'info',
			],
			['404 old service', new SandboxServiceError('not found', 404), 'info'],
			['400 old service', new SandboxServiceError('bad request', 400), 'info'],
			['409 name_taken', new SandboxServiceError('conflict', 409, 409, 'name_taken'), 'warn'],
			['409 name_mismatch', new SandboxServiceError('conflict', 409, 409, 'name_mismatch'), 'warn'],
		] as const)('permanently disables publishing for %s', async (_label, error, logLevel) => {
			const { publisher, listSharedVolumes, logger, advanceTimeMs } = createHarness();
			listSharedVolumes.mockRejectedValueOnce(error);

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			advanceTimeMs(24 * 60 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			expect(listSharedVolumes).toHaveBeenCalledTimes(1);
			expect(logger[logLevel]).toHaveBeenCalledTimes(1);
		});

		it('tries again when the admin rotates to a different API key after a 403', async () => {
			const { publisher, listSharedVolumes, publishSharedVolume } = createHarness();
			listSharedVolumes.mockRejectedValueOnce(new SandboxServiceError('forbidden', 403));

			publisher.ensurePublishedInBackground({ ...DEFAULT_TARGET, apiKey: 'tenant-key' });
			await publisher.waitForIdle();

			publisher.ensurePublishedInBackground({ ...DEFAULT_TARGET, apiKey: 'admin-key-2' });
			await publisher.waitForIdle();

			expect(listSharedVolumes).toHaveBeenCalledTimes(2);
			expect(publishSharedVolume).toHaveBeenCalledTimes(1);
		});

		it('backs off 1 min on 409 publish_in_progress', async () => {
			const { publisher, publishSharedVolume, advanceTimeMs, logger } = createHarness();
			publishSharedVolume.mockRejectedValueOnce(
				new SandboxServiceError('in progress', 409, 409, 'publish_in_progress'),
			);

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(logger.debug).toHaveBeenCalled();

			advanceTimeMs(30_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(publishSharedVolume).toHaveBeenCalledTimes(1);

			advanceTimeMs(30_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(publishSharedVolume).toHaveBeenCalledTimes(2);
		});

		it('backs off and retries when the volume client cannot be created', async () => {
			const { publisher, publishSharedVolume, createVolumeClient, advanceTimeMs, logger } =
				createHarness();
			createVolumeClient.mockImplementationOnce(() => {
				throw new Error('invalid service url');
			});

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to publish Assistant shared volume; sandboxes will use standard setup',
				{ volumeName: 'n8n-assistant-3.4.1', error: 'invalid service url' },
			);
			expect(publishSharedVolume).not.toHaveBeenCalled();

			advanceTimeMs(5 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			expect(publishSharedVolume).toHaveBeenCalledTimes(1);
		});

		it('backs off 1 hour and warns once on 409 shared_volume_limit', async () => {
			const { publisher, publishSharedVolume, advanceTimeMs, logger } = createHarness();
			publishSharedVolume.mockRejectedValue(
				new SandboxServiceError('limit', 409, 409, 'shared_volume_limit'),
			);

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			advanceTimeMs(60 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();

			expect(publishSharedVolume).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenCalledTimes(1);
		});

		it('logs info once and backs off 15 min then 1 hour when bundle tag is not found', async () => {
			const { publisher, acquire, advanceTimeMs, logger } = createHarness();
			acquire.mockRejectedValue(new AssistantBundleSourceError('not_found', 'tag not found'));

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(logger.info).toHaveBeenCalledTimes(1);

			advanceTimeMs(14 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(acquire).toHaveBeenCalledTimes(1);

			advanceTimeMs(1 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(acquire).toHaveBeenCalledTimes(2);
			expect(logger.info).toHaveBeenCalledTimes(1);

			advanceTimeMs(59 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(acquire).toHaveBeenCalledTimes(2);

			advanceTimeMs(1 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(acquire).toHaveBeenCalledTimes(3);
		});

		it('logs error once and backs off 1 hour on integrity failure without uploading', async () => {
			const { publisher, acquire, publishSharedVolume, advanceTimeMs, logger } = createHarness();
			acquire.mockRejectedValue(new AssistantBundleSourceError('integrity', 'digest mismatch'));

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(publishSharedVolume).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledTimes(1);

			advanceTimeMs(60 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(acquire).toHaveBeenCalledTimes(2);
			expect(logger.error).toHaveBeenCalledTimes(1);
		});

		it('backs off 5 min -> 15 min -> 1 hour on transient errors and warns only on the first', async () => {
			const { publisher, acquire, advanceTimeMs, logger } = createHarness();
			acquire.mockRejectedValue(new Error('network timeout'));

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(logger.warn).toHaveBeenCalledTimes(1);

			advanceTimeMs(5 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(acquire).toHaveBeenCalledTimes(2);
			expect(logger.warn).toHaveBeenCalledTimes(1);
			expect(logger.debug).toHaveBeenCalledTimes(1);

			advanceTimeMs(15 * 60_000);
			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await publisher.waitForIdle();
			expect(acquire).toHaveBeenCalledTimes(3);
		});

		it('aborts in-flight work and cleans up on shutdown', async () => {
			const { publisher, acquire } = createHarness();
			let observedAborted = false;
			let markAcquireStarted!: () => void;
			const acquireStarted = new Promise<void>((resolve) => {
				markAcquireStarted = resolve;
			});
			acquire.mockImplementationOnce(
				async (_version, signal) =>
					await new Promise((_resolve, reject) => {
						markAcquireStarted();
						signal.addEventListener('abort', () => {
							observedAborted = true;
							const error = new Error('aborted');
							error.name = 'AbortError';
							reject(error);
						});
					}),
			);

			publisher.ensurePublishedInBackground(DEFAULT_TARGET);
			await acquireStarted;
			publisher.shutdown();
			await publisher.waitForIdle();

			expect(observedAborted).toBe(true);
		});
	});
});
