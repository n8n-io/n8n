import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import type { CustomFetch } from '@n8n/backend-network';

import { findReleaseAttestationViolation, type AttestedArchive } from './assistant-bundle-verifier';

const RELEASE_BASE_URL = 'https://github.com/n8n-io/n8n/releases/download';

/** 34 MiB takes ~2–5 s normally; matches runner volume fetch timeout and allows growth. */
const ASSET_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
/** The Sigstore bundle next to the archive is a JSON file of about 11 KiB. */
const ATTESTATION_DOWNLOAD_TIMEOUT_MS = 30_000;
/** The Assistant bundle is 34 MiB; 256 MiB bounds disk/RAM with >7x growth headroom. */
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
/** 2 MiB bounds memory on an unexpected Sigstore bundle file. */
const MAX_ATTESTATION_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** GitHub redirects a release asset download from github.com to a signed URL on its asset host. */
const GITHUB_RELEASE_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com']);

/** The archive or its attestation failed verification. */
export class ReleaseArchiveVerificationError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'ReleaseArchiveVerificationError';
	}
}

export interface AcquiredReleaseArchive {
	filePath: string;
	digest: string;
	cleanup: () => Promise<void>;
}

export interface ReleaseArchiveSourceOptions {
	fetch: CustomFetch;
	tmpDir?: string;
	maxArchiveBytes?: number;
}

export function buildN8nReleaseAssetUrl(n8nVersion: string, assetName: string): URL {
	return new URL(
		`${RELEASE_BASE_URL}/n8n%40${encodeURIComponent(n8nVersion)}/${encodeURIComponent(assetName)}`,
	);
}

/** Drops the query, which can hold an access token. */
function describeLocation(location: URL): string {
	return `${location.protocol}//${location.host}${location.pathname}`;
}

/**
 * Downloads `location`. Follows redirects by hand: HTTPS only, no URL credentials, at most
 * `MAX_REDIRECTS` hops, and from a GitHub location only to GitHub release hosts. Any other
 * status than 2xx (such as 404 for an asset not uploaded yet) is a temporary error.
 */
async function download(
	fetchFn: CustomFetch,
	location: URL,
	maxBytes: number,
	signal: AbortSignal,
): Promise<{ body: ReadableStream<Uint8Array>; declaredBytes?: number }> {
	const allowedHosts = GITHUB_RELEASE_HOSTS.has(location.host) ? GITHUB_RELEASE_HOSTS : undefined;
	let currentUrl = location;

	for (let hop = 0; ; hop++) {
		if (currentUrl.protocol !== 'https:') {
			throw new ReleaseArchiveVerificationError(`Refusing non-HTTPS URL: ${currentUrl.protocol}`);
		}
		if (currentUrl.username || currentUrl.password) {
			throw new ReleaseArchiveVerificationError('Refusing URL with credentials');
		}
		// `host` includes a non-default port, so only port 443 of these hosts passes.
		if (allowedHosts && !allowedHosts.has(currentUrl.host)) {
			throw new ReleaseArchiveVerificationError(
				`Refusing redirect to unexpected host: ${currentUrl.host}`,
			);
		}

		const response = await fetchFn(currentUrl.toString(), {
			method: 'GET',
			// Fetch decodes a compressed body but keeps the compressed Content-Length.
			headers: { 'User-Agent': 'n8n', 'Accept-Encoding': 'identity' },
			redirect: 'manual',
			signal,
		});

		if (!REDIRECT_STATUSES.has(response.status)) {
			if (!response.ok || !response.body) {
				await response.body?.cancel().catch(() => {});
				throw new Error(
					`Failed to download ${describeLocation(location)} (HTTP ${response.status})`,
				);
			}
			const contentEncoding = response.headers.get('content-encoding')?.trim().toLowerCase();
			// For a body that is still encoded, only the streaming limit on decoded bytes applies.
			const contentLength =
				contentEncoding && contentEncoding !== 'identity'
					? null
					: response.headers.get('content-length');
			const declaredBytes = contentLength === null ? undefined : Number(contentLength);
			if (declaredBytes !== undefined) {
				if (!Number.isFinite(declaredBytes) || declaredBytes <= 0) {
					await response.body.cancel().catch(() => {});
					throw new ReleaseArchiveVerificationError(
						`${describeLocation(location)} has invalid Content-Length (${contentLength})`,
					);
				}
				if (declaredBytes > maxBytes) {
					await response.body.cancel().catch(() => {});
					throw new ReleaseArchiveVerificationError(
						`${describeLocation(location)} exceeds maximum size (${declaredBytes} bytes)`,
					);
				}
			}
			return { body: response.body, declaredBytes };
		}

		await response.body?.cancel().catch(() => {});

		if (hop === MAX_REDIRECTS) {
			throw new Error(
				`Exceeded maximum redirects (${MAX_REDIRECTS}) while downloading ${describeLocation(location)}`,
			);
		}

		const redirectLocation = response.headers.get('location');
		if (!redirectLocation) {
			throw new Error(`Redirect response (${response.status}) missing Location header`);
		}
		currentUrl = new URL(redirectLocation, currentUrl);
	}
}

/** Yields the bytes at an `https:` or `file:` location, and fails once they exceed `maxBytes`. */
async function* readLocation(
	fetchFn: CustomFetch,
	location: URL,
	maxBytes: number,
	signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
	let body: AsyncIterable<Uint8Array>;
	let declaredBytes: number | undefined;
	if (location.protocol === 'file:') {
		body = createReadStream(location, { signal });
	} else {
		({ body, declaredBytes } = await download(fetchFn, location, maxBytes, signal));
	}

	let totalBytes = 0;
	for await (const chunk of body) {
		totalBytes += chunk.byteLength;
		if (totalBytes > maxBytes) {
			throw new ReleaseArchiveVerificationError(
				`${describeLocation(location)} exceeds maximum size (${maxBytes} bytes)`,
			);
		}
		yield chunk;
	}

	if (totalBytes === 0) {
		throw new ReleaseArchiveVerificationError(`${describeLocation(location)} is empty`);
	}
	if (declaredBytes !== undefined && totalBytes !== declaredBytes) {
		throw new Error(
			`Download of ${describeLocation(location)} is incomplete (received ${totalBytes} of ${declaredBytes} bytes)`,
		);
	}
}

/**
 * Reads a release archive from an `https:` or `file:` location, such as an asset of the
 * `n8n@<version>` GitHub release, and verifies its Sigstore bundle.
 */
export class ReleaseArchiveSource {
	private readonly tmpDir: string;

	private readonly maxArchiveBytes: number;

	constructor(private readonly options: ReleaseArchiveSourceOptions) {
		this.tmpDir = options.tmpDir ?? tmpdir();
		this.maxArchiveBytes = options.maxArchiveBytes ?? MAX_ARCHIVE_BYTES;
	}

	/**
	 * Copies the archive at `location` to a private temp file, and verifies the Sigstore bundle
	 * at `location` plus `.sigstore.json` against that copy. The bundle must come from the
	 * release of `expected.releaseVersion` and sign the archive under one of
	 * `expected.acceptedSubjectNames`. The caller must use the returned copy only.
	 * Throws `ReleaseArchiveVerificationError` when the archive fails verification; any other
	 * error is temporary, so the caller can retry.
	 */
	async acquire(
		location: URL,
		expected: Omit<AttestedArchive, 'sha256Hex'>,
		signal: AbortSignal,
	): Promise<AcquiredReleaseArchive> {
		const attestationLocation = new URL(location);
		attestationLocation.pathname += '.sigstore.json';
		// First, so a location without the attestation costs no archive download.
		const attestation = await this.readAttestation(attestationLocation, signal);

		const tempDir = await mkdtemp(join(this.tmpDir, 'n8n-release-archive-'));
		const filePath = join(tempDir, 'archive.tar.gz');
		const cleanup = async () => {
			await rm(tempDir, { recursive: true, force: true });
		};

		try {
			const sha256Hex = await this.copyArchive(location, filePath, signal);
			const violation = findReleaseAttestationViolation(attestation, { ...expected, sha256Hex });
			if (violation !== undefined) {
				throw new ReleaseArchiveVerificationError(`Attestation verification failed: ${violation}`);
			}

			return { filePath, digest: `sha256:${sha256Hex}`, cleanup };
		} catch (error: unknown) {
			await cleanup().catch(() => {});
			throw error;
		}
	}

	private async readAttestation(location: URL, shutdownSignal: AbortSignal): Promise<unknown> {
		const signal = AbortSignal.any([
			shutdownSignal,
			AbortSignal.timeout(ATTESTATION_DOWNLOAD_TIMEOUT_MS),
		]);
		const chunks: Uint8Array[] = [];
		for await (const chunk of readLocation(
			this.options.fetch,
			location,
			MAX_ATTESTATION_BYTES,
			signal,
		)) {
			chunks.push(chunk);
		}

		try {
			return JSON.parse(Buffer.concat(chunks).toString('utf8'));
		} catch (error: unknown) {
			throw new ReleaseArchiveVerificationError(`${describeLocation(location)} is not valid JSON`, {
				cause: error,
			});
		}
	}

	/** Streams the archive to `filePath` and returns the sha256 of the bytes written. */
	private async copyArchive(
		location: URL,
		filePath: string,
		shutdownSignal: AbortSignal,
	): Promise<string> {
		const signal = AbortSignal.any([
			shutdownSignal,
			AbortSignal.timeout(ASSET_DOWNLOAD_TIMEOUT_MS),
		]);
		const hash = createHash('sha256');

		await pipeline(
			readLocation(this.options.fetch, location, this.maxArchiveBytes, signal),
			async function* (chunks: AsyncIterable<Uint8Array>) {
				for await (const chunk of chunks) {
					hash.update(chunk);
					yield chunk;
				}
			},
			createWriteStream(filePath, { mode: 0o600 }),
			{ signal },
		);

		return hash.digest('hex');
	}
}
