import { OutboundHttp, type HttpRequestClient } from '@n8n/backend-network';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { createHash, type Hash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

/** The sandbox service refuses a larger tar. */
const MAX_ARCHIVE_BYTES = 4 * 1024 ** 3;

/** A runtime archive on the local disk, with its digest as `sha256:{hex}`. */
export interface RuntimeArchive {
	path: string;
	digest: string;
}

export class RuntimeArchiveDownloadError extends OperationalError {
	constructor(status: number) {
		super('The download of the code runtime archive failed', { extra: { status } });
	}
}

export class RuntimeArchiveTooLargeError extends OperationalError {
	constructor(maxBytes: number) {
		super('The code runtime archive is larger than the sandbox service accepts', {
			extra: { maxBytes },
		});
	}
}

function isSuccess(status: number) {
	return status >= 200 && status < 300;
}

/**
 * Passes the chunks on and adds them to `hash`.
 *
 * @throws {RuntimeArchiveTooLargeError} when the chunks hold more than `maxBytes`
 */
export function hashWithSizeLimit(hash: Hash, maxBytes: number) {
	return async function* (chunks: AsyncIterable<Buffer>) {
		let bytes = 0;
		for await (const chunk of chunks) {
			bytes += chunk.length;
			if (bytes > maxBytes) {
				throw new RuntimeArchiveTooLargeError(maxBytes);
			}
			hash.update(chunk);
			yield chunk;
		}
	};
}

/** @throws {RuntimeArchiveTooLargeError} when the file holds more than `maxBytes` */
async function assertFileSize(path: string, maxBytes: number) {
	const { size } = await stat(path);
	if (size > maxBytes) {
		throw new RuntimeArchiveTooLargeError(maxBytes);
	}
}

async function digestOfFile(path: string, signal: AbortSignal): Promise<string> {
	const hash = createHash('sha256');
	await pipeline(createReadStream(path), hash, { signal });
	return `sha256:${hash.digest('hex')}`;
}

/** Gives the runtime archive of an `https:` or `file:` URL as a local file. */
@Service()
export class RuntimeArchiveSource {
	private readonly http: HttpRequestClient;

	constructor(outboundHttp: OutboundHttp) {
		// The operator sets the URL, and it may point at an internal mirror.
		this.http = outboundHttp.requests({ useDefaultSsrfPolicy: 'unsafe' });
	}

	/**
	 * Calls `use` with the archive of `url`. A downloaded archive exists only during the call.
	 *
	 * @throws {RuntimeArchiveDownloadError} when the server does not answer with a success status
	 * @throws {RuntimeArchiveTooLargeError} when the archive is larger than the sandbox service accepts
	 */
	async withArchive<T>(
		url: URL,
		signal: AbortSignal,
		use: (archive: RuntimeArchive) => Promise<T>,
	): Promise<T> {
		return url.protocol === 'file:'
			? await this.withLocalFile(url, signal, use)
			: await this.withDownload(url, signal, use);
	}

	private async withLocalFile<T>(
		url: URL,
		signal: AbortSignal,
		use: (archive: RuntimeArchive) => Promise<T>,
	): Promise<T> {
		const path = fileURLToPath(url);
		await assertFileSize(path, MAX_ARCHIVE_BYTES);
		return await use({ path, digest: await digestOfFile(path, signal) });
	}

	private async withDownload<T>(
		url: URL,
		signal: AbortSignal,
		use: (archive: RuntimeArchive) => Promise<T>,
	): Promise<T> {
		const directory = await mkdtemp(join(tmpdir(), 'n8n-code-runtime-'));
		try {
			const path = join(directory, 'archive');
			return await use({ path, digest: await this.download(url, path, signal) });
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}

	/** Writes the body of `url` to `path` and returns its digest. */
	private async download(url: URL, path: string, signal: AbortSignal): Promise<string> {
		const response = await this.http.request<Readable>({
			url: url.href,
			method: 'GET',
			encoding: 'stream',
			json: false,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			abortSignal: signal,
		});
		if (!isSuccess(response.statusCode)) {
			response.body.destroy();
			throw new RuntimeArchiveDownloadError(response.statusCode);
		}

		const hash = createHash('sha256');
		await pipeline(
			response.body,
			hashWithSizeLimit(hash, MAX_ARCHIVE_BYTES),
			createWriteStream(path),
			{ signal },
		);
		return `sha256:${hash.digest('hex')}`;
	}
}
