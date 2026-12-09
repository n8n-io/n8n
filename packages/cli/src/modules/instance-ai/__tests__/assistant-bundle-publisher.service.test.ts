import { SandboxServiceError, type SharedVolume } from '@n8n/sandbox-client';
import { vi } from 'vitest';

import {
	AssistantBundleSourceError,
	type AcquiredAssistantBundle,
} from '../sandbox/assistant-bundle-source';
import {
	AssistantBundlePublisher,
	type AssistantBundlePublisherOptions,
	type SharedVolumeClient,
} from '../sandbox/assistant-bundle-publisher.service';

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

function createHarness(
	overrides: {
		config?: Partial<AssistantBundlePublisherOptions['config']>;
		deploymentType?: string;
	} = {},
) {
	const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
	const cleanup = vi.fn(async () => {});
	const acquire = vi.fn(
		async (_n8nVersion: string, _signal: AbortSignal): Promise<AcquiredAssistantBundle> => ({
			filePath: '/tmp/bundle.tar.gz',
			digest: SAMPLE_DIGEST,
			cleanup,
		}),
	);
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
			sandboxSharedVolumeAutoPublish: true,
			...overrides.config,
		},
		deploymentType: overrides.deploymentType ?? 'default',
		logger,
		resolveN8nSandboxConfig: async () => ({ serviceUrl: TARGET.serviceUrl, apiKey: TARGET.apiKey }),
		source: { acquire },
		createVolumeClient: () => ({ listSharedVolumes, publishSharedVolume }),
		getCurrentVersion: () => TARGET.n8nVersion,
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
		['auto-publish is off', { config: { sandboxSharedVolumeAutoPublish: false } }],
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
		expect(acquire).toHaveBeenCalledWith('3.4.1', expect.any(AbortSignal));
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

	it.each([403, 501, 404, 400])(
		'skips the publish for this process when the service answers %i',
		async (status) => {
			const { logger, listSharedVolumes, acquire, triggerAfter } = createHarness();
			listSharedVolumes.mockRejectedValue(new SandboxServiceError('unsupported', status));

			await triggerAfter(0);
			await triggerAfter(24 * 60 * MINUTE_MS);

			expect(listSharedVolumes).toHaveBeenCalledTimes(1);
			expect(acquire).not.toHaveBeenCalled();
			expect(logger.info).toHaveBeenCalledTimes(1);
			expect(logger.warn).not.toHaveBeenCalled();
		},
	);

	it.each([
		['a network failure', new Error('socket hang up'), 'warn', 'error'],
		[
			'a failed verification',
			new AssistantBundleSourceError('integrity', 'digest mismatch'),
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
			async (_version, signal) =>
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
