import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { CustomFetch } from '@n8n/backend-network';

import {
	AssistantBundleSourceError,
	type AcquiredAssistantBundle,
	type AssistantBundleSource,
} from './assistant-bundle-source';
import {
	verifyAssistantBundleAttestation,
	verifyAssistantBundleTarVersion,
} from './assistant-bundle-verifier';

const RELEASE_BASE_URL = 'https://github.com/n8n-io/n8n/releases/download';

/** 34 MiB takes ~2–5 s normally; matches runner volume fetch timeout and allows growth. */
const ASSET_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
/** The Sigstore bundle next to the archive is a JSON file of about 11 KiB. */
const ATTESTATION_DOWNLOAD_TIMEOUT_MS = 30_000;
/** Current bundle is 34 MiB; 256 MiB bounds disk/RAM with >7x growth headroom. */
const MAX_BUNDLE_BYTES = 256 * 1024 * 1024;
/** 2 MiB bounds memory on an unexpected Sigstore bundle file. */
const MAX_ATTESTATION_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Release asset downloads redirect from github.com to a signed URL on the release asset host. */
const DOWNLOAD_HOSTS = new Set(['github.com', 'release-assets.githubusercontent.com']);

export interface GitHubReleaseBundleSourceOptions {
	fetch: CustomFetch;
	tmpDir?: string;
	maxBundleBytes?: number;
}

/**
 * Downloads an asset of the `n8n@<version>` release. Follows redirects by hand:
 * HTTPS only, `DOWNLOAD_HOSTS` only, at most `MAX_REDIRECTS` hops. Any other
 * status than 2xx (such as 404 for an asset not uploaded yet) is transient.
 */
async function fetchReleaseAsset(
	fetchFn: CustomFetch,
	n8nVersion: string,
	assetName: string,
	signal: AbortSignal,
): Promise<{ headers: Headers; body: ReadableStream<Uint8Array> }> {
	let currentUrl = new URL(
		`${RELEASE_BASE_URL}/n8n%40${encodeURIComponent(n8nVersion)}/${encodeURIComponent(assetName)}`,
	);

	for (let hop = 0; ; hop++) {
		if (currentUrl.protocol !== 'https:') {
			throw new AssistantBundleSourceError(
				'integrity',
				`Refusing non-HTTPS URL: ${currentUrl.protocol}`,
			);
		}

		const response = await fetchFn(currentUrl.toString(), {
			method: 'GET',
			headers: { 'User-Agent': 'n8n' },
			redirect: 'manual',
			signal,
		});

		if (!REDIRECT_STATUSES.has(response.status)) {
			if (response.ok && response.body) {
				return { headers: response.headers, body: response.body };
			}
			await response.body?.cancel().catch(() => {});
			throw new AssistantBundleSourceError(
				'transient',
				`Failed to download ${assetName} from the n8n@${n8nVersion} release (HTTP ${response.status})`,
			);
		}

		await response.body?.cancel().catch(() => {});

		if (hop === MAX_REDIRECTS) {
			throw new AssistantBundleSourceError(
				'transient',
				`Exceeded maximum redirects (${MAX_REDIRECTS}) while downloading ${assetName}`,
			);
		}

		const location = response.headers.get('location');
		if (!location) {
			throw new AssistantBundleSourceError(
				'transient',
				`Redirect response (${response.status}) missing Location header`,
			);
		}

		currentUrl = new URL(location, currentUrl);
		// `host` includes a non-default port, so only port 443 of these hosts passes.
		if (!DOWNLOAD_HOSTS.has(currentUrl.host)) {
			throw new AssistantBundleSourceError(
				'integrity',
				`Refusing redirect to unexpected host: ${currentUrl.host}`,
			);
		}
		if (currentUrl.username || currentUrl.password) {
			throw new AssistantBundleSourceError('integrity', 'Refusing redirect with URL credentials');
		}
	}
}

export class GitHubReleaseAssistantBundleSource implements AssistantBundleSource {
	private readonly tmpDir: string;

	private readonly maxBundleBytes: number;

	constructor(private readonly options: GitHubReleaseBundleSourceOptions) {
		this.tmpDir = options.tmpDir ?? tmpdir();
		this.maxBundleBytes = options.maxBundleBytes ?? MAX_BUNDLE_BYTES;
	}

	async acquire(n8nVersion: string, signal: AbortSignal): Promise<AcquiredAssistantBundle> {
		const archiveName = `n8n-assistant-${n8nVersion}.tar.gz`;
		// First, so a release without the attestation costs no archive download.
		const attestation = await this.downloadAttestation(
			n8nVersion,
			`${archiveName}.sigstore.json`,
			signal,
		);

		const tempDir = await mkdtemp(join(this.tmpDir, 'n8n-assistant-bundle-'));
		const filePath = join(tempDir, 'bundle.tar.gz');
		const cleanup = async () => {
			await rm(tempDir, { recursive: true, force: true });
		};

		try {
			const sha256Hex = await this.downloadArchive(n8nVersion, archiveName, filePath, signal);
			verifyAssistantBundleAttestation(attestation, { name: archiveName, sha256Hex });
			await verifyAssistantBundleTarVersion(filePath, n8nVersion);

			return { filePath, digest: `sha256:${sha256Hex}`, cleanup };
		} catch (error: unknown) {
			await cleanup().catch(() => {});
			throw error;
		}
	}

	/** Downloads the Sigstore bundle that the release attaches as `<archive>.sigstore.json`. */
	private async downloadAttestation(
		n8nVersion: string,
		assetName: string,
		shutdownSignal: AbortSignal,
	): Promise<unknown> {
		const signal = AbortSignal.any([
			shutdownSignal,
			AbortSignal.timeout(ATTESTATION_DOWNLOAD_TIMEOUT_MS),
		]);
		const response = await fetchReleaseAsset(this.options.fetch, n8nVersion, assetName, signal);

		const chunks: Uint8Array[] = [];
		let totalBytes = 0;
		for await (const chunk of response.body) {
			totalBytes += chunk.byteLength;
			if (totalBytes > MAX_ATTESTATION_BYTES) {
				throw new AssistantBundleSourceError(
					'integrity',
					`${assetName} exceeds maximum size (${MAX_ATTESTATION_BYTES} bytes)`,
				);
			}
			chunks.push(chunk);
		}

		try {
			return JSON.parse(Buffer.concat(chunks).toString('utf8'));
		} catch (error: unknown) {
			throw new AssistantBundleSourceError('integrity', `${assetName} is not valid JSON`, {
				cause: error,
			});
		}
	}

	/** Streams the release archive to `filePath` and returns the sha256 of the bytes received. */
	private async downloadArchive(
		n8nVersion: string,
		assetName: string,
		filePath: string,
		shutdownSignal: AbortSignal,
	): Promise<string> {
		const signal = AbortSignal.any([
			shutdownSignal,
			AbortSignal.timeout(ASSET_DOWNLOAD_TIMEOUT_MS),
		]);
		const response = await fetchReleaseAsset(this.options.fetch, n8nVersion, assetName, signal);

		const contentLengthHeader = response.headers.get('content-length');
		const declaredBytes = contentLengthHeader === null ? undefined : Number(contentLengthHeader);
		if (declaredBytes !== undefined) {
			if (!Number.isFinite(declaredBytes) || declaredBytes <= 0) {
				await response.body.cancel().catch(() => {});
				throw new AssistantBundleSourceError(
					'integrity',
					`Assistant bundle asset has invalid Content-Length (${contentLengthHeader})`,
				);
			}
			if (declaredBytes > this.maxBundleBytes) {
				await response.body.cancel().catch(() => {});
				throw new AssistantBundleSourceError(
					'integrity',
					`Assistant bundle asset exceeds maximum size (${declaredBytes} bytes)`,
				);
			}
		}

		const hash = createHash('sha256');
		let totalBytes = 0;
		const maxBundleBytes = this.maxBundleBytes;

		async function* boundedHashStream(
			body: ReadableStream<Uint8Array>,
		): AsyncGenerator<Uint8Array> {
			for await (const chunk of body) {
				totalBytes += chunk.byteLength;
				if (totalBytes > maxBundleBytes) {
					throw new AssistantBundleSourceError(
						'integrity',
						`Assistant bundle asset exceeded maximum size (${maxBundleBytes} bytes)`,
					);
				}
				hash.update(chunk);
				yield chunk;
			}
		}

		await pipeline(
			Readable.from(boundedHashStream(response.body)),
			createWriteStream(filePath, { mode: 0o600 }),
			{ signal },
		);

		if (totalBytes === 0) {
			throw new AssistantBundleSourceError('integrity', 'Assistant bundle asset is empty');
		}
		if (declaredBytes !== undefined && totalBytes !== declaredBytes) {
			throw new AssistantBundleSourceError(
				'transient',
				`Assistant bundle download is incomplete (received ${totalBytes} of ${declaredBytes} bytes)`,
			);
		}

		return hash.digest('hex');
	}
}
