import type { Logger } from '@n8n/backend-common';
import { HttpRequestConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { Readable } from 'node:stream';
import { mock } from 'vitest-mock-extended';

import type { AzureBlobConfig } from '../azure-blob.config';
import { AzureBlobService } from '../azure-blob.service.ee';

const { mockBlockBlobClient, mockContainerClient } = vi.hoisted(() => {
	const blockBlob = {
		uploadData: vi.fn(),
		download: vi.fn(),
		getProperties: vi.fn(),
		deleteIfExists: vi.fn(),
	};
	const container = {
		exists: vi.fn(),
		listBlobsFlat: vi.fn(),
		getBlockBlobClient: vi.fn(() => blockBlob),
	};
	return { mockBlockBlobClient: blockBlob, mockContainerClient: container };
});

vi.mock('@azure/storage-blob', () => ({
	BlobServiceClient: {
		fromConnectionString: vi.fn(() => ({ getContainerClient: () => mockContainerClient })),
	},
	StorageSharedKeyCredential: class {},
}));
vi.mock('@azure/identity', () => ({ DefaultAzureCredential: class {} }));

type Options = { abortSignal: AbortSignal };

const downloadResponse = (text: string) => ({
	readableStreamBody: Readable.from([Buffer.from(text)]),
	contentLength: Buffer.byteLength(text),
});

async function hangUntilAborted(_body: unknown, { abortSignal }: Options) {
	return await new Promise((_resolve, reject) => {
		abortSignal.addEventListener('abort', () => reject(new Error('The operation was aborted.')));
	});
}

// The real SDK resolves `download()` when the headers arrive, so a real
// stall happens while the body is read.
async function stalledBody(_offset: number, _count: undefined, { abortSignal }: Options) {
	const body = new Readable({ read() {} });
	abortSignal.addEventListener('abort', () =>
		body.destroy(new Error('The operation was aborted.')),
	);
	return await Promise.resolve({ readableStreamBody: body });
}

async function stalledBodyWithLength(_offset: number, _count: undefined, options: Options) {
	return { ...(await stalledBody(_offset, _count, options)), contentLength: 5 };
}

describe('AzureBlobService', () => {
	const logger = mock<Logger>();
	const config = mock<AzureBlobConfig>({
		connectionString: 'conn-str',
		containerName: 'test-container',
	});

	let service: AzureBlobService;

	beforeEach(() => {
		vi.clearAllMocks();
		mockContainerClient.getBlockBlobClient.mockReturnValue(mockBlockBlobClient);
		mockContainerClient.listBlobsFlat.mockReturnValue({
			byPage: () => ({
				next: vi.fn().mockResolvedValue({ done: true, value: undefined }),
			}),
		});
		service = new AzureBlobService(logger, config);
	});

	describe('checkConnection', () => {
		it('should probe access with a single-page list (works with container SAS)', async () => {
			const byPage = vi.fn().mockReturnValue({
				next: vi.fn().mockResolvedValue({ done: true, value: undefined }),
			});
			mockContainerClient.listBlobsFlat.mockReturnValue({ byPage });

			await service.checkConnection();

			expect(mockContainerClient.listBlobsFlat).toHaveBeenCalled();
			expect(byPage).toHaveBeenCalledWith({ maxPageSize: 1 });
			expect(mockContainerClient.exists).not.toHaveBeenCalled();
		});

		it('should map a 404 from list to a missing-container UserError', async () => {
			mockContainerClient.listBlobsFlat.mockReturnValue({
				byPage: () => ({
					next: vi
						.fn()
						.mockRejectedValue(Object.assign(new Error('NotFound'), { statusCode: 404 })),
				}),
			});

			await expect(service.checkConnection()).rejects.toThrow(
				`Azure Blob container "${config.containerName}" does not exist or is not accessible.`,
			);
		});

		it('should wrap non-404 list failures as UnexpectedError', async () => {
			mockContainerClient.listBlobsFlat.mockReturnValue({
				byPage: () => ({
					next: vi
						.fn()
						.mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 })),
				}),
			});

			await expect(service.checkConnection()).rejects.toThrow(
				'Request to Azure Blob storage failed: Forbidden',
			);
		});
	});

	describe('put', () => {
		it('should default the content type and omit metadata when no fileName is given', async () => {
			await service.put('blob-name', Buffer.from('data'));

			expect(mockBlockBlobClient.uploadData).toHaveBeenCalledWith(expect.any(Buffer), {
				blobHTTPHeaders: { blobContentType: 'application/octet-stream' },
				metadata: undefined,
				abortSignal: expect.any(AbortSignal),
			});
		});

		it('should set content type from mimeType and encode fileName into metadata', async () => {
			await service.put('blob-name', Buffer.from('data'), {
				mimeType: 'image/png',
				fileName: 'a b.png',
			});

			expect(mockBlockBlobClient.uploadData).toHaveBeenCalledWith(expect.any(Buffer), {
				blobHTTPHeaders: { blobContentType: 'image/png' },
				metadata: { filename: encodeURIComponent('a b.png') },
				abortSignal: expect.any(AbortSignal),
			});
		});

		describe('when the upload makes no progress', () => {
			beforeEach(() => vi.useFakeTimers());
			afterEach(() => vi.useRealTimers());

			it('should abort the stalled upload and retry once', async () => {
				mockBlockBlobClient.uploadData
					.mockImplementationOnce(hangUntilAborted)
					.mockResolvedValueOnce({});

				const result = service.put('blob-name', Buffer.from('data'));
				await vi.advanceTimersByTimeAsync(10_001);

				await expect(result).resolves.toBeUndefined();
				expect(mockBlockBlobClient.uploadData).toHaveBeenCalledTimes(2);
				expect(logger.warn).toHaveBeenCalledWith('Azure Blob request stalled, retrying once', {
					operation: 'upload',
					blobName: 'blob-name',
					timeoutMs: 10_001,
				});
				expect(vi.getTimerCount()).toBe(0);
			});

			it('should fail when the retry also stalls', async () => {
				mockBlockBlobClient.uploadData.mockImplementation(hangUntilAborted);

				const result = service.put('blob-name', Buffer.from('data'));
				const assertion = expect(result).rejects.toThrow(
					'Request to Azure Blob storage failed: No progress for 10001 ms',
				);
				await vi.advanceTimersByTimeAsync(20_002);

				await assertion;
				expect(mockBlockBlobClient.uploadData).toHaveBeenCalledTimes(2);
				const error = await result.catch((e: Error) => e);
				expect((error as Error).cause).toMatchObject({
					message: 'No progress for 10001 ms',
					cause: { message: 'The operation was aborted.' },
				});
			});

			it('should give a large upload more time before it aborts', async () => {
				mockBlockBlobClient.uploadData.mockImplementation(hangUntilAborted);
				const twentyMiB = Buffer.alloc(20 * 1024 * 1024);

				const result = service.put('blob-name', twentyMiB).catch(() => {});
				await vi.advanceTimersByTimeAsync(30_479);
				expect(mockBlockBlobClient.uploadData).toHaveBeenCalledTimes(1);

				await vi.advanceTimersByTimeAsync(1);
				expect(mockBlockBlobClient.uploadData).toHaveBeenCalledTimes(2);

				await vi.advanceTimersByTimeAsync(30_480);
				await result;
			});
		});

		it('should not retry an upload that fails for another reason', async () => {
			mockBlockBlobClient.uploadData.mockRejectedValue(
				Object.assign(new Error('Forbidden'), { statusCode: 403 }),
			);

			await expect(service.put('blob-name', Buffer.from('data'))).rejects.toThrow(
				'Request to Azure Blob storage failed: Forbidden',
			);
			expect(mockBlockBlobClient.uploadData).toHaveBeenCalledTimes(1);
			expect(logger.warn).not.toHaveBeenCalled();
		});
	});

	describe('get', () => {
		it('should read the whole blob into a buffer with one request in buffer mode', async () => {
			mockBlockBlobClient.download.mockResolvedValue(downloadResponse('hello'));

			const result = await service.get('blob-name', { mode: 'buffer' });

			expect(result.toString()).toBe('hello');
			expect(mockBlockBlobClient.download).toHaveBeenCalledTimes(1);
			expect(mockBlockBlobClient.download).toHaveBeenCalledWith(0, undefined, {
				abortSignal: expect.any(AbortSignal),
				onProgress: expect.any(Function),
			});
		});

		it('should join a body that arrives in several chunks', async () => {
			mockBlockBlobClient.download.mockResolvedValue({
				readableStreamBody: Readable.from([Buffer.from('hel'), Buffer.from('lo')]),
				contentLength: 5,
			});

			const result = await service.get('blob-name', { mode: 'buffer' });

			expect(result.toString()).toBe('hello');
		});

		it('should fail in buffer mode when the body is shorter than its content length', async () => {
			mockBlockBlobClient.download.mockResolvedValue({
				readableStreamBody: Readable.from([Buffer.from('hel')]),
				contentLength: 5,
			});

			await expect(service.get('blob-name', { mode: 'buffer' })).rejects.toMatchObject({
				message: 'Received fewer bytes than expected',
				extra: { expected: 5, received: 3 },
			});
		});

		it('should fail in buffer mode when the body is longer than its content length', async () => {
			mockBlockBlobClient.download.mockResolvedValue({
				readableStreamBody: Readable.from([Buffer.from('hel'), Buffer.from('lo!')]),
				contentLength: 5,
			});

			await expect(service.get('blob-name', { mode: 'buffer' })).rejects.toMatchObject({
				message: 'Received more bytes than expected',
				extra: { expected: 5 },
			});
		});

		it('should read the whole body in buffer mode when the content length is not known', async () => {
			mockBlockBlobClient.download.mockResolvedValue({
				readableStreamBody: Readable.from([Buffer.from('hel'), Buffer.from('lo')]),
			});

			const result = await service.get('blob-name', { mode: 'buffer' });

			expect(result.toString()).toBe('hello');
		});

		it('should fail in buffer mode when the response has no body', async () => {
			mockBlockBlobClient.download.mockResolvedValue({ readableStreamBody: undefined });

			await expect(service.get('blob-name', { mode: 'buffer' })).rejects.toThrow(
				'Received empty response body',
			);
		});

		it('should fail in buffer mode when the response body is not a stream', async () => {
			mockBlockBlobClient.download.mockResolvedValue({ readableStreamBody: 'not a stream' });

			await expect(service.get('blob-name', { mode: 'buffer' })).rejects.toMatchObject({
				message: 'Expected stream but received different type',
				extra: { bodyType: 'string' },
			});
		});

		it('should return a readable stream in stream mode', async () => {
			mockBlockBlobClient.download.mockResolvedValue({
				readableStreamBody: Readable.from([Buffer.from('chunk')]),
			});

			const result = await service.get('blob-name', { mode: 'stream' });

			const chunks: Buffer[] = [];
			for await (const chunk of result) chunks.push(chunk as Buffer);
			expect(Buffer.concat(chunks).toString()).toBe('chunk');
		});

		describe('when the buffer download makes no progress', () => {
			beforeEach(() => vi.useFakeTimers());
			afterEach(() => vi.useRealTimers());

			it('should keep a download that reports progress', async () => {
				mockBlockBlobClient.download.mockImplementation(
					async (
						_offset: number,
						_count: number | undefined,
						{ abortSignal, onProgress }: Options & { onProgress: () => void },
					) => {
						for (let i = 0; i < 4; i++) {
							await new Promise((resolve) => setTimeout(resolve, 5_000));
							if (abortSignal.aborted) throw new Error('The operation was aborted.');
							onProgress();
						}
						return downloadResponse('hello');
					},
				);

				const result = service.get('blob-name', { mode: 'buffer' });
				await vi.advanceTimersByTimeAsync(20_000);

				expect((await result).toString()).toBe('hello');
				expect(mockBlockBlobClient.download).toHaveBeenCalledTimes(1);
			});

			it('should abort the stalled download and retry once', async () => {
				mockBlockBlobClient.download
					.mockImplementationOnce(
						async (_offset: number, _count: undefined, options: Options) =>
							await hangUntilAborted(undefined, options),
					)
					.mockResolvedValueOnce(downloadResponse('hello'));

				const result = service.get('blob-name', { mode: 'buffer' });
				await vi.advanceTimersByTimeAsync(10_000);

				expect((await result).toString()).toBe('hello');
				expect(mockBlockBlobClient.download).toHaveBeenCalledTimes(2);
				expect(logger.warn).toHaveBeenCalledWith('Azure Blob request stalled, retrying once', {
					operation: 'download',
					blobName: 'blob-name',
					timeoutMs: 10_000,
				});
			});

			it('should abort a download that stops after some progress', async () => {
				mockBlockBlobClient.download
					.mockImplementationOnce(
						async (
							_offset: number,
							_count: undefined,
							options: Options & { onProgress: () => void },
						) => {
							await new Promise((resolve) => setTimeout(resolve, 5_000));
							options.onProgress();
							return await hangUntilAborted(undefined, options);
						},
					)
					.mockResolvedValueOnce(downloadResponse('hello'));

				const result = service.get('blob-name', { mode: 'buffer' });
				await vi.advanceTimersByTimeAsync(14_999);
				expect(mockBlockBlobClient.download).toHaveBeenCalledTimes(1);

				await vi.advanceTimersByTimeAsync(1);
				expect((await result).toString()).toBe('hello');
				expect(mockBlockBlobClient.download).toHaveBeenCalledTimes(2);
			});

			it('should abort a body that stalls after the headers and retry once', async () => {
				mockBlockBlobClient.download
					.mockImplementationOnce(stalledBodyWithLength)
					.mockResolvedValueOnce(downloadResponse('hello'));

				const result = service.get('blob-name', { mode: 'buffer' });
				await vi.advanceTimersByTimeAsync(9_999);
				expect(mockBlockBlobClient.download).toHaveBeenCalledTimes(1);

				await vi.advanceTimersByTimeAsync(1);
				expect((await result).toString()).toBe('hello');
				expect(mockBlockBlobClient.download).toHaveBeenCalledTimes(2);
			});

			it('should retry a stalled body without content length when the HTTP body read timeout is shorter', async () => {
				const originalConfig = Container.get(HttpRequestConfig);
				Container.set(HttpRequestConfig, { ...originalConfig, responseBodyReadTimeout: 5_000 });
				try {
					mockBlockBlobClient.download
						.mockImplementationOnce(stalledBody)
						.mockResolvedValueOnce(downloadResponse('hello'));

					const result = service.get('blob-name', { mode: 'buffer' });
					const settled = result.then(
						(value) => value.toString(),
						(error: Error) => error,
					);
					await vi.advanceTimersByTimeAsync(10_000);

					expect(await settled).toBe('hello');
					expect(mockBlockBlobClient.download).toHaveBeenCalledTimes(2);
				} finally {
					Container.set(HttpRequestConfig, originalConfig);
				}
			});
		});
	});

	describe('getMetadata', () => {
		it('should map blob properties to metadata, decoding fileName', async () => {
			mockBlockBlobClient.getProperties.mockResolvedValue({
				contentLength: 42,
				contentType: 'image/png',
				metadata: { filename: encodeURIComponent('a b.png') },
			});

			const metadata = await service.getMetadata('blob-name');

			expect(metadata).toEqual({ fileSize: 42, mimeType: 'image/png', fileName: 'a b.png' });
		});
	});
});
