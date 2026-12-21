import { DefaultAzureCredential } from '@azure/identity';
import type { ContainerClient } from '@azure/storage-blob';
import { BlobServiceClient, StorageSharedKeyCredential } from '@azure/storage-blob';
import { Logger } from '@n8n/backend-common';
import { streamToBuffer } from '@n8n/backend-network';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { UnexpectedError, UserError } from '@n8n/errors';
import { PassThrough, Readable, pipeline } from 'node:stream';

import { AzureBlobConfig } from './azure-blob.config';
import { createFixedSizeChunker } from '../stream-utils';
import type { BlobMetadata, PreWriteBlobMetadata } from '../types';

const STALL_TIMEOUT_MS = 10_000;

const MIN_UPLOAD_BYTES_PER_MS = 1024;

class StalledRequestError extends Error {}

@Service()
export class AzureBlobService {
	private readonly containerClient: ContainerClient;

	private isReady = false;

	constructor(
		private readonly logger: Logger,
		private readonly config: AzureBlobConfig,
	) {
		if (config.containerName === '') {
			throw new UserError(
				'Azure Blob container name not configured. Please set `N8N_EXTERNAL_STORAGE_AZURE_CONTAINER_NAME`.',
			);
		}
		this.containerClient = this.buildContainerClient();
	}

	private buildContainerClient(): ContainerClient {
		const { connectionString, accountName, accountKey, containerName, endpoint, authAutoDetect } =
			this.config;

		if (connectionString) {
			return BlobServiceClient.fromConnectionString(connectionString).getContainerClient(
				containerName,
			);
		}

		const url = endpoint || `https://${accountName}.blob.core.windows.net`;
		const serviceClient = authAutoDetect
			? new BlobServiceClient(url, new DefaultAzureCredential())
			: new BlobServiceClient(url, new StorageSharedKeyCredential(accountName, accountKey));

		return serviceClient.getContainerClient(containerName);
	}

	async init() {
		await this.checkConnection();
		this.isReady = true;
	}

	async checkConnection() {
		if (this.isReady) return;

		try {
			this.logger.debug('Checking connection to Azure Blob container', {
				container: this.config.containerName,
			});
			// Do not use containerClient.exists() here. That calls Get Container
			// Properties, which Azure rejects (403) for container-scoped SAS even
			// when the container is present and the SAS is valid.
			const pager = this.containerClient.listBlobsFlat().byPage({ maxPageSize: 1 });
			await pager.next();
		} catch (e) {
			const statusCode =
				typeof e === 'object' && e !== null && 'statusCode' in e
					? (e as { statusCode?: number }).statusCode
					: undefined;
			if (statusCode === 404) {
				throw new UserError(
					`Azure Blob container "${this.config.containerName}" does not exist or is not accessible.`,
				);
			}
			this.handleError(e);
		}
	}

	async put(blobName: string, body: Buffer, metadata: PreWriteBlobMetadata = {}) {
		const deadlineMs = STALL_TIMEOUT_MS + Math.ceil(body.length / MIN_UPLOAD_BYTES_PER_MS);
		try {
			await this.retryOnceIfStalled('upload', blobName, deadlineMs, async (abortSignal) => {
				await this.containerClient.getBlockBlobClient(blobName).uploadData(body, {
					blobHTTPHeaders: { blobContentType: metadata.mimeType ?? 'application/octet-stream' },
					metadata: metadata.fileName
						? { filename: encodeURIComponent(metadata.fileName) }
						: undefined,
					abortSignal,
				});
			});
		} catch (e) {
			this.handleError(e);
		}
	}

	async get(blobName: string, opts: { mode: 'buffer' }): Promise<Buffer>;
	async get(blobName: string, opts: { mode: 'stream'; chunkSize?: number }): Promise<Readable>;
	async get(
		blobName: string,
		{ mode, chunkSize = 0 }: { mode: 'stream' | 'buffer'; chunkSize?: number },
	): Promise<Buffer | Readable> {
		const blockBlobClient = this.containerClient.getBlockBlobClient(blobName);

		try {
			if (mode === 'stream') {
				const abortController = new AbortController();
				const response = await blockBlobClient.download(0, undefined, {
					abortSignal: abortController.signal,
				});

				const body = this.toReadable(response.readableStreamBody);

				const wrapper = new PassThrough();
				let bodyFullyConsumed = false;

				body.on('end', () => {
					bodyFullyConsumed = true;
				});

				wrapper.on('close', () => {
					if (!bodyFullyConsumed) {
						abortController.abort();
						body.destroy();
					}
				});

				body.on('error', (error) => wrapper.destroy(error));
				body.pipe(wrapper);

				if (chunkSize > 0) {
					const rechunker = createFixedSizeChunker(chunkSize);
					pipeline(wrapper, rechunker, () => {}); // propagation handled via stream events on `rechunker`
					return rechunker;
				}
				return wrapper;
			}

			return await this.retryOnceIfStalled(
				'download',
				blobName,
				STALL_TIMEOUT_MS,
				async (abortSignal, onProgress) => {
					const response = await blockBlobClient.download(0, undefined, {
						abortSignal,
						onProgress,
					});
					return await this.readToBuffer(
						this.toReadable(response.readableStreamBody),
						response.contentLength,
					);
				},
			);
		} catch (e) {
			if (e instanceof UnexpectedError) throw e;
			this.handleError(e);
		}
	}

	async getMetadata(blobName: string): Promise<BlobMetadata> {
		try {
			const props = await this.containerClient.getBlockBlobClient(blobName).getProperties();

			const metadata: BlobMetadata = { fileSize: props.contentLength ?? 0 };

			if (props.contentType) metadata.mimeType = props.contentType;

			const fileName = props.metadata?.filename;
			if (fileName) metadata.fileName = decodeURIComponent(fileName);

			return metadata;
		} catch (e) {
			this.handleError(e);
		}
	}

	async delete(blobName: string) {
		try {
			await this.containerClient.getBlockBlobClient(blobName).deleteIfExists();
		} catch (e) {
			this.handleError(e);
		}
	}

	private async retryOnceIfStalled<T>(
		operation: 'upload' | 'download',
		blobName: string,
		timeoutMs: number,
		request: (abortSignal: AbortSignal, onProgress: () => void) => Promise<T>,
	): Promise<T> {
		try {
			return await this.abortIfStalled(timeoutMs, request);
		} catch (error) {
			if (!(error instanceof StalledRequestError)) throw error;
			this.logger.warn('Azure Blob request stalled, retrying once', {
				operation,
				blobName,
				timeoutMs,
			});
			return await this.abortIfStalled(timeoutMs, request);
		}
	}

	private async abortIfStalled<T>(
		timeoutMs: number,
		request: (abortSignal: AbortSignal, onProgress: () => void) => Promise<T>,
	): Promise<T> {
		const abortController = new AbortController();
		const timer = setTimeout(() => abortController.abort(), timeoutMs);

		try {
			return await request(abortController.signal, () => timer.refresh());
		} catch (error) {
			if (abortController.signal.aborted) {
				throw new StalledRequestError(`No progress for ${timeoutMs} ms`, { cause: error });
			}
			throw error;
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * Copies the body into one buffer of the expected size, so that the read keeps
	 * only one copy of the blob in memory. The stall guard covers this read, thus
	 * the HTTP body read timeout is off (0).
	 */
	private async readToBuffer(body: Readable, contentLength: number | undefined): Promise<Buffer> {
		if (contentLength === undefined) return await streamToBuffer(body, 0);

		const buffer = Buffer.alloc(contentLength);
		let received = 0;
		for await (const chunk of body) {
			const bytes = chunk as Buffer;
			if (received + bytes.length > contentLength) {
				throw new UnexpectedError('Received more bytes than expected', {
					extra: { expected: contentLength },
				});
			}
			bytes.copy(buffer, received);
			received += bytes.length;
		}

		if (received !== contentLength) {
			throw new UnexpectedError('Received fewer bytes than expected', {
				extra: { expected: contentLength, received },
			});
		}
		return buffer;
	}

	private toReadable(body: NodeJS.ReadableStream | undefined): Readable {
		if (!body) throw new UnexpectedError('Received empty response body');
		if (!(body instanceof Readable)) {
			throw new UnexpectedError('Expected stream but received different type', {
				extra: { bodyType: typeof body },
			});
		}
		return body;
	}

	private handleError(e: unknown): never {
		const error = ensureError(e);
		throw new UnexpectedError(`Request to Azure Blob storage failed: ${error.message}`, {
			cause: error,
		});
	}
}
