import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { CustomFetch } from '@n8n/backend-network';
import { isRecord } from '@n8n/utils/is-record';

import {
	AssistantBundleSourceError,
	type AcquiredAssistantBundle,
	type AssistantBundleSource,
} from './assistant-bundle-source';
import {
	verifyAssistantBundleAttestation,
	verifyAssistantBundleTarVersion,
	type VerifyAttestationOptions,
} from './assistant-bundle-verifier';

const DEFAULT_RELEASE_BASE_URL = 'https://github.com/n8n-io/n8n/releases/download';
const DEFAULT_ATTESTATIONS_BASE_URL = 'https://api.github.com/repos/n8n-io/n8n/attestations';

/** 34 MiB takes ~2–5 s normally; matches runner volume fetch timeout and allows growth. */
const ASSET_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
/** Small JSON response from the GitHub attestations API. */
const ATTESTATION_FETCH_TIMEOUT_MS = 30_000;
/** Current bundle is 34 MiB; 256 MiB bounds disk/RAM with >7x growth headroom. */
const MAX_BUNDLE_BYTES = 256 * 1024 * 1024;
/** GitHub attestations JSON is a few KiB; 2 MiB bounds memory on unexpected payloads. */
const MAX_ATTESTATION_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
/** Cap rate-limit backoff at 1 hour so a skewed header cannot stall indefinitely. */
const MAX_RATE_LIMIT_BACKOFF_MS = 60 * 60_000;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Release assets redirect from github.com to a signed githubusercontent.com URL. */
function isGitHubHost(hostname: string): boolean {
	return hostname === 'github.com' || hostname.endsWith('.githubusercontent.com');
}

export interface GitHubReleaseBundleSourceOptions {
	fetch: CustomFetch;
	releaseBaseUrl?: string;
	attestationsBaseUrl?: string;
	tmpDir?: string;
	maxBundleBytes?: number;
	now?: () => number;
	verifyOptions?: VerifyAttestationOptions;
}

function parseRateLimitRetryAfterMs(headers: Headers, nowMs: number): number | undefined {
	const resetHeader = headers.get('x-ratelimit-reset');
	if (resetHeader) {
		const resetSeconds = Number(resetHeader);
		if (Number.isFinite(resetSeconds) && resetSeconds > 0) {
			const delayMs = resetSeconds * 1000 - nowMs;
			return Math.min(Math.max(0, delayMs), MAX_RATE_LIMIT_BACKOFF_MS);
		}
	}
	const retryAfterHeader = headers.get('retry-after');
	if (retryAfterHeader) {
		const retryAfterSeconds = Number(retryAfterHeader);
		if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0) {
			return Math.min(retryAfterSeconds * 1000, MAX_RATE_LIMIT_BACKOFF_MS);
		}
	}
	return undefined;
}

async function fetchWithHttpsRedirects(
	fetchFn: CustomFetch,
	initialUrl: string,
	headers: Record<string, string>,
	signal: AbortSignal,
): Promise<Response> {
	let currentUrl = new URL(initialUrl);
	let currentHeaders: Record<string, string> = { ...headers };

	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		if (currentUrl.protocol !== 'https:') {
			throw new AssistantBundleSourceError(
				'integrity',
				`Refusing non-HTTPS URL: ${currentUrl.protocol}`,
			);
		}

		const response = await fetchFn(currentUrl.toString(), {
			method: 'GET',
			headers: currentHeaders,
			redirect: 'manual',
			signal,
		});

		if (!REDIRECT_STATUSES.has(response.status)) {
			return response;
		}

		await response.body?.cancel().catch(() => {});

		if (hop === MAX_REDIRECTS) {
			throw new AssistantBundleSourceError(
				'transient',
				`Exceeded maximum redirects (${MAX_REDIRECTS}) while downloading Assistant bundle`,
			);
		}

		const location = response.headers.get('location');
		if (!location) {
			throw new AssistantBundleSourceError(
				'transient',
				`Redirect response (${response.status}) missing Location header`,
			);
		}

		const nextUrl = new URL(location, currentUrl);
		if (nextUrl.protocol !== 'https:') {
			throw new AssistantBundleSourceError(
				'integrity',
				`Refusing redirect to non-HTTPS URL: ${nextUrl.protocol}`,
			);
		}

		if (!isGitHubHost(nextUrl.hostname)) {
			throw new AssistantBundleSourceError(
				'integrity',
				`Refusing redirect to non-GitHub host: ${nextUrl.hostname}`,
			);
		}

		// Strip credentials whenever a redirect crosses origins.
		if (nextUrl.origin !== currentUrl.origin) {
			const strippedHeaders: Record<string, string> = {};
			for (const [headerName, headerValue] of Object.entries(currentHeaders)) {
				if (headerName.toLowerCase() !== 'authorization') {
					strippedHeaders[headerName] = headerValue;
				}
			}
			currentHeaders = strippedHeaders;
		}
		currentUrl = nextUrl;
	}

	throw new AssistantBundleSourceError('transient', 'Redirect loop terminated unexpectedly');
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
	const contentLength = response.headers.get('content-length');
	if (contentLength !== null) {
		const declaredBytes = Number(contentLength);
		if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
			await response.body?.cancel().catch(() => {});
			throw new AssistantBundleSourceError(
				'integrity',
				`Attestation response exceeds maximum size (${declaredBytes} bytes)`,
			);
		}
	}

	if (!response.body) {
		return '';
	}

	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	for await (const chunk of response.body) {
		const bytes = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
		totalBytes += bytes.byteLength;
		if (totalBytes > maxBytes) {
			throw new AssistantBundleSourceError(
				'integrity',
				`Attestation response exceeds maximum size (${maxBytes} bytes)`,
			);
		}
		chunks.push(bytes);
	}
	return Buffer.concat(chunks).toString('utf8');
}

export class GitHubReleaseAssistantBundleSource implements AssistantBundleSource {
	private readonly releaseBaseUrl: string;

	private readonly attestationsBaseUrl: string;

	private readonly tmpDir: string;

	private readonly maxBundleBytes: number;

	private readonly now: () => number;

	constructor(private readonly options: GitHubReleaseBundleSourceOptions) {
		this.releaseBaseUrl = (options.releaseBaseUrl ?? DEFAULT_RELEASE_BASE_URL).replace(/\/+$/, '');
		this.attestationsBaseUrl = (
			options.attestationsBaseUrl ?? DEFAULT_ATTESTATIONS_BASE_URL
		).replace(/\/+$/, '');
		this.tmpDir = options.tmpDir ?? tmpdir();
		this.maxBundleBytes = options.maxBundleBytes ?? MAX_BUNDLE_BYTES;
		this.now = options.now ?? (() => Date.now());
	}

	async acquire(n8nVersion: string, signal: AbortSignal): Promise<AcquiredAssistantBundle> {
		const tempDir = await mkdtemp(join(this.tmpDir, 'n8n-assistant-bundle-'));
		const filePath = join(tempDir, 'bundle.tar.gz');
		const cleanup = async () => {
			await rm(tempDir, { recursive: true, force: true });
		};

		try {
			const { sha256Hex, size } = await this.downloadAsset(n8nVersion, filePath, signal);
			const attestations = await this.fetchAttestations(sha256Hex, signal);
			verifyAssistantBundleAttestation(attestations, sha256Hex, this.options.verifyOptions);
			await verifyAssistantBundleTarVersion(filePath, n8nVersion);

			return {
				filePath,
				digest: `sha256:${sha256Hex}`,
				size,
				cleanup,
			};
		} catch (error: unknown) {
			await cleanup().catch(() => {});
			throw error;
		}
	}

	private async downloadAsset(
		n8nVersion: string,
		filePath: string,
		shutdownSignal: AbortSignal,
	): Promise<{ sha256Hex: string; size: number }> {
		const encodedVersion = encodeURIComponent(n8nVersion);
		const assetUrl = `${this.releaseBaseUrl}/n8n%40${encodedVersion}/n8n-assistant-${encodedVersion}.tar.gz`;
		const signal = AbortSignal.any([
			shutdownSignal,
			AbortSignal.timeout(ASSET_DOWNLOAD_TIMEOUT_MS),
		]);

		const response = await fetchWithHttpsRedirects(
			this.options.fetch,
			assetUrl,
			{ 'User-Agent': 'n8n' },
			signal,
		);

		if (response.status === 404) {
			await response.body?.cancel().catch(() => {});
			throw new AssistantBundleSourceError(
				'not_found',
				`Assistant bundle asset not found for n8n ${n8nVersion}`,
			);
		}
		if (response.status === 403 || response.status === 429) {
			await response.body?.cancel().catch(() => {});
			throw new AssistantBundleSourceError(
				'transient',
				`GitHub rate-limited Assistant bundle download (HTTP ${response.status})`,
				{ retryAfterMs: parseRateLimitRetryAfterMs(response.headers, this.now()) },
			);
		}
		if (!response.ok || !response.body) {
			await response.body?.cancel().catch(() => {});
			throw new AssistantBundleSourceError(
				'transient',
				`Failed to download Assistant bundle asset (HTTP ${response.status})`,
			);
		}

		const contentLengthHeader = response.headers.get('content-length');
		if (contentLengthHeader !== null) {
			const declaredBytes = Number(contentLengthHeader);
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
				const bytes = chunk instanceof Uint8Array ? chunk : Buffer.from(chunk);
				totalBytes += bytes.byteLength;
				if (totalBytes > maxBundleBytes) {
					throw new AssistantBundleSourceError(
						'integrity',
						`Assistant bundle asset exceeded maximum size (${maxBundleBytes} bytes)`,
					);
				}
				hash.update(bytes);
				yield bytes;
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

		return {
			sha256Hex: hash.digest('hex'),
			size: totalBytes,
		};
	}

	private async fetchAttestations(
		sha256Hex: string,
		shutdownSignal: AbortSignal,
	): Promise<unknown[]> {
		const url = `${this.attestationsBaseUrl}/sha256:${sha256Hex}`;
		const signal = AbortSignal.any([
			shutdownSignal,
			AbortSignal.timeout(ATTESTATION_FETCH_TIMEOUT_MS),
		]);

		const response = await this.options.fetch(url, {
			method: 'GET',
			headers: {
				Accept: 'application/vnd.github+json',
				'User-Agent': 'n8n',
			},
			redirect: 'error',
			signal,
		});

		if (response.status === 404) {
			await response.body?.cancel().catch(() => {});
			throw new AssistantBundleSourceError(
				'integrity',
				`No GitHub attestation found for Assistant bundle digest sha256:${sha256Hex}`,
			);
		}
		if (response.status === 403 || response.status === 429) {
			await response.body?.cancel().catch(() => {});
			throw new AssistantBundleSourceError(
				'transient',
				`GitHub attestations API rate-limited request (HTTP ${response.status})`,
				{ retryAfterMs: parseRateLimitRetryAfterMs(response.headers, this.now()) },
			);
		}
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			throw new AssistantBundleSourceError(
				'transient',
				`Failed to fetch GitHub attestations (HTTP ${response.status})`,
			);
		}

		const text = await readBoundedText(response, MAX_ATTESTATION_BYTES);
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch (error: unknown) {
			throw new AssistantBundleSourceError(
				'integrity',
				'GitHub attestations response is not valid JSON',
				{ cause: error },
			);
		}

		if (!isRecord(parsed) || !Array.isArray(parsed.attestations)) {
			throw new AssistantBundleSourceError(
				'integrity',
				'GitHub attestations response is missing attestations array',
			);
		}

		return parsed.attestations;
	}
}
