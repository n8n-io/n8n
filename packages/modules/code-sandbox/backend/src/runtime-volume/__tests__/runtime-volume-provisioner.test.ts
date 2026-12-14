import { setN8nVersion } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { startServer } from '@n8n/backend-network/testing';
import { mockLogger } from '@n8n/backend-test-utils';
import type { CodeSandboxConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { SandboxServiceError } from '@n8n/sandbox-client';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { RuntimeArchiveSource } from '../runtime-archive-source';
import { RuntimeVolumeClient } from '../runtime-volume-client';
import { RuntimeVolumeProvisioner } from '../runtime-volume-provisioner';
import { startFakeVolumeService, type FakeVolumeServiceOptions } from './fake-volume-service';

const PUBLISHER_KEY = 'publisher-key';
const VOLUME_NAME = 'code-runtime-n8n-js-2.50.0';
const CONTENT = 'runtime archive';
const CONTENT_DIGEST = 'sha256:88abe6efdeb869c712cde5fd6c8c648d8bd5bb0b12842db1601e85b3ab9287b8';
const OTHER_CONTENT_DIGEST =
	'sha256:d7e3a0e3a6f4b1c6ca4b3cbd3fd3d3ee9dcd8b0a8b0e0f6a1d3c1e2f3a4b5c6d';

describe('RuntimeVolumeProvisioner', () => {
	const signal = new AbortController().signal;
	const closers: Array<() => Promise<void>> = [];
	let directory: string;
	let archiveUrl: string;

	async function startService(options: Partial<FakeVolumeServiceOptions> = {}) {
		const service = await startFakeVolumeService({ publisherKey: PUBLISHER_KEY, ...options });
		closers.push(service.close);
		return service;
	}

	function provisionerFor(serviceUrl: string, config: Partial<CodeSandboxConfig> = {}) {
		const fullConfig = {
			url: serviceUrl,
			apiKey: 'tenant-key',
			volumePublisherApiKey: PUBLISHER_KEY,
			jsRuntimeVolumeUrl: archiveUrl,
			...config,
		} as CodeSandboxConfig;
		const logger = mockLogger();
		const provisioner = new RuntimeVolumeProvisioner(
			fullConfig,
			new RuntimeVolumeClient(fullConfig),
			new RuntimeArchiveSource(Container.get(OutboundHttp)),
			logger,
		);
		return { provisioner, logger, config: fullConfig };
	}

	beforeAll(async () => {
		setN8nVersion('2.50.0');
		directory = await mkdtemp(join(tmpdir(), 'runtime-volume-provisioner-test-'));
		const archivePath = join(directory, 'code-runtime.tar.gz');
		await writeFile(archivePath, CONTENT);
		archiveUrl = pathToFileURL(archivePath).href;
	});

	afterEach(async () => {
		await Promise.all(closers.splice(0).map(async (close) => await close()));
	});

	afterAll(async () => {
		await rm(directory, { recursive: true, force: true });
	});

	it('publishes the archive of a file URL under the volume name of the runtime', async () => {
		const service = await startService();
		const { provisioner, logger } = provisionerFor(service.url);

		await provisioner.provisionJsRuntime(signal);

		expect(service.volumes).toEqual([{ digest: CONTENT_DIGEST, name: VOLUME_NAME, bytes: 15 }]);
		expect(service.uploads).toEqual([
			{ digest: CONTENT_DIGEST, name: VOLUME_NAME, contentLength: '15' },
		]);
		expect(logger.info).toHaveBeenCalledExactlyOnceWith('Published the code runtime volume', {
			name: VOLUME_NAME,
			source: archiveUrl,
			outcome: 'created',
		});
	});

	it('publishes the archive that it downloads from an http URL', async () => {
		const service = await startService();
		const mirror = await startServer((_req, res) => res.writeHead(200).end(CONTENT));
		closers.push(mirror.close);
		const { provisioner } = provisionerFor(service.url, {
			jsRuntimeVolumeUrl: `${mirror.url}/code-runtime.tar.gz`,
		});

		await provisioner.provisionJsRuntime(signal);

		expect(service.volumes).toEqual([{ digest: CONTENT_DIGEST, name: VOLUME_NAME, bytes: 15 }]);
		expect(mirror.captured).toEqual(['/code-runtime.tar.gz']);
	});

	it('does not read the archive and does not publish when the name has a volume', async () => {
		const service = await startService();
		const operatorVolume = { digest: OTHER_CONTENT_DIGEST, name: VOLUME_NAME, bytes: 1 };
		service.volumes.push(operatorVolume);
		const { provisioner, logger } = provisionerFor(service.url, {
			jsRuntimeVolumeUrl: pathToFileURL(join(directory, 'missing.tar.gz')).href,
		});

		await provisioner.provisionJsRuntime(signal);

		expect(service.volumes).toEqual([operatorVolume]);
		expect(service.uploads).toEqual([]);
		expect(logger.info).not.toHaveBeenCalled();
	});

	it('publishes again after the service lost the volume', async () => {
		const service = await startService();
		const { provisioner } = provisionerFor(service.url);
		await provisioner.provisionJsRuntime(signal);
		service.volumes.length = 0;

		await provisioner.provisionJsRuntime(signal);

		expect(service.volumes).toEqual([{ digest: CONTENT_DIGEST, name: VOLUME_NAME, bytes: 15 }]);
		expect(service.uploads).toHaveLength(2);
	});

	it('leaves one volume when two runs publish the same archive at the same time', async () => {
		const service = await startService();
		const first = provisionerFor(service.url);
		const second = provisionerFor(service.url);

		await Promise.all([
			first.provisioner.provisionJsRuntime(signal),
			second.provisioner.provisionJsRuntime(signal),
		]);

		expect(service.volumes).toEqual([{ digest: CONTENT_DIGEST, name: VOLUME_NAME, bytes: 15 }]);
		const outcomes = [first, second].map(
			({ logger }) => vi.mocked(logger.info).mock.calls[0][1]?.outcome as string,
		);
		expect(outcomes.sort()).toEqual(['created', 'existing']);
	});

	it('succeeds and keeps the first volume when another archive takes the name during the publish', async () => {
		const service = await startService();
		const otherPath = join(directory, 'other-build.tar.gz');
		await writeFile(otherPath, 'another build');
		const first = provisionerFor(service.url);
		const second = provisionerFor(service.url, {
			jsRuntimeVolumeUrl: pathToFileURL(otherPath).href,
		});

		await Promise.all([
			first.provisioner.provisionJsRuntime(signal),
			second.provisioner.provisionJsRuntime(signal),
		]);

		expect(service.volumes).toHaveLength(1);
		expect(service.volumes[0].name).toBe(VOLUME_NAME);
		expect(service.uploads).toHaveLength(2);
		const outcomes = [first, second].map(
			({ logger }) => vi.mocked(logger.info).mock.calls[0][1]?.outcome as string,
		);
		expect(outcomes.sort()).toEqual(['created', 'existing']);
	});

	it('fails with the reason of the service when the service refuses the upload', async () => {
		const service = await startService({
			uploadFailure: { status: 409, reason: 'name_mismatch' },
		});
		const { provisioner, logger } = provisionerFor(service.url);

		await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject({
			status: 409,
			reason: 'name_mismatch',
		});
		expect(logger.info).not.toHaveBeenCalled();
	});

	describe('after the service refused the upload', () => {
		const refusal = { status: 409, reason: 'name_mismatch' };

		beforeEach(() => {
			vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T12:00:00Z') });
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('fails with the same refusal and does not upload again for one hour', async () => {
			const service = await startService({ uploadFailure: refusal });
			const { provisioner } = provisionerFor(service.url);
			await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject(refusal);

			vi.setSystemTime(new Date('2026-12-09T12:59:59Z'));
			await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject(refusal);

			expect(service.uploads).toHaveLength(1);
		});

		it('uploads again one hour later', async () => {
			const service = await startService({ uploadFailure: refusal });
			const { provisioner } = provisionerFor(service.url);
			await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject(refusal);

			vi.setSystemTime(new Date('2026-12-09T13:00:00Z'));
			await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject(refusal);

			expect(service.uploads).toHaveLength(2);
		});

		it('uploads the archive of another URL at once', async () => {
			const service = await startService({ uploadFailure: refusal });
			const { provisioner, config } = provisionerFor(service.url);
			await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject(refusal);
			const otherPath = join(directory, 'fixed-build.tar.gz');
			await writeFile(otherPath, 'fixed build');

			config.jsRuntimeVolumeUrl = pathToFileURL(otherPath).href;
			await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject(refusal);

			expect(service.uploads).toHaveLength(2);
		});
	});

	it('uploads again at the next run after a server error of the service', async () => {
		const service = await startService({ uploadFailure: { status: 500, reason: 'internal' } });
		const { provisioner } = provisionerFor(service.url);

		await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject({ status: 500 });
		await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject({ status: 500 });

		expect(service.uploads).toHaveLength(2);
	});

	it('stops when the signal aborts while the service does not answer the lookup', async () => {
		const pending: Array<{ end: () => void }> = [];
		const service = await startServer((_req, res) => pending.push(res));
		closers.push(service.close);
		const { provisioner } = provisionerFor(service.url);
		const controller = new AbortController();

		const run = provisioner.provisionJsRuntime(controller.signal);
		await vi.waitFor(() => expect(pending).toHaveLength(1));
		controller.abort();

		await expect(run).rejects.toThrow('The lookup of the code runtime volume was aborted');
		pending.forEach((res) => res.end());
	});

	it('downloads again at the next run after a failed download', async () => {
		const service = await startService();
		const mirror = await startServer((_req, res) => res.writeHead(404).end());
		closers.push(mirror.close);
		const { provisioner } = provisionerFor(service.url, {
			jsRuntimeVolumeUrl: `${mirror.url}/code-runtime.tar.gz`,
		});

		await expect(provisioner.provisionJsRuntime(signal)).rejects.toThrow(
			'The download of the code runtime archive failed',
		);
		await expect(provisioner.provisionJsRuntime(signal)).rejects.toThrow(
			'The download of the code runtime archive failed',
		);

		expect(mirror.captured).toHaveLength(2);
	});

	it('fails with the reason of the service when the service has no volume store', async () => {
		const service = await startService({
			failure: { status: 501, reason: 'volume_store_disabled' },
		});
		const { provisioner } = provisionerFor(service.url);

		const error: unknown = await provisioner.provisionJsRuntime(signal).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(SandboxServiceError);
		expect(error).toMatchObject({ status: 501, reason: 'volume_store_disabled' });
	});

	it('fails when the key is not a volume publisher key', async () => {
		const service = await startService();
		const { provisioner } = provisionerFor(service.url, { volumePublisherApiKey: 'tenant-key' });

		await expect(provisioner.provisionJsRuntime(signal)).rejects.toMatchObject({ status: 403 });
		expect(service.uploads).toEqual([]);
	});

	it('gets the release archive of this n8n version when no URL is configured', async () => {
		const service = await startService();
		const fullConfig = {
			url: service.url,
			volumePublisherApiKey: PUBLISHER_KEY,
			jsRuntimeVolumeUrl: '',
		} as CodeSandboxConfig;
		const requestedUrls: string[] = [];
		const archiveSource = {
			withArchive: async (url: URL) => {
				requestedUrls.push(url.href);
				return await Promise.resolve('created' as const);
			},
		} as unknown as RuntimeArchiveSource;
		const architecture = vi.spyOn(process, 'arch', 'get').mockReturnValue('x64');

		await new RuntimeVolumeProvisioner(
			fullConfig,
			new RuntimeVolumeClient(fullConfig),
			archiveSource,
			mockLogger(),
		).provisionJsRuntime(signal);
		architecture.mockRestore();

		expect(requestedUrls).toEqual([
			'https://github.com/n8n-io/n8n/releases/download/n8n%402.50.0/code-runtime-n8n-js-2.50.0-amd64.tar.gz',
		]);
	});
});
