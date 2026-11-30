import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type { FeatureFlagPayloads, FeatureFlags } from 'n8n-workflow';

import type {
	FeatureFlagBundle,
	FeatureFlagProvider,
	FlagEvaluationContext,
} from './feature-flag-resolver.types';

export interface SnapshotFetchResponse {
	status: number;
	etag?: string | null;
	bodyText?: string;
	contentLength?: number;
	signature?: string | null;
}

export type SnapshotFetcher = (
	url: string,
	headers: Record<string, string>,
	timeoutMs: number,
	maxBytes?: number,
) => Promise<SnapshotFetchResponse>;

interface ParsedSnapshot {
	featureFlags: FeatureFlags;
	featureFlagPayloads: FeatureFlagPayloads;
}

const REMOTE_FETCH_TIMEOUT_MS = 1500;
const DEFAULT_SNAPSHOT_MAX_BYTES = 256 * 1024;
const EMPTY_BUNDLE: FeatureFlagBundle = { featureFlags: {}, featureFlagPayloads: {} };
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ENVELOPE_METADATA_KEYS = new Set([
	'schemaVersion',
	'version',
	'generatedAt',
	'updatedAt',
	'etag',
	'featureFlags',
	'featureFlagPayloads',
]);

function isBlockedIpv4(ip: string): boolean {
	const parts = ip.split('.').map(Number);
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
		return true;
	}
	const [a, b] = parts;
	return (
		a === 0 || // 0.0.0.0/8
		a === 10 || // 10.0.0.0/8
		a === 127 || // 127.0.0.0/8
		(a === 169 && b === 254) || // 169.254.0.0/16 (link-local / cloud metadata)
		(a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
		(a === 192 && b === 168) || // 192.168.0.0/16
		(a === 100 && b >= 64 && b <= 127) // 100.64.0.0/10 (CGNAT)
	);
}

function isBlockedHost(rawHostname: string): boolean {
	const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
	if (!host) return true;
	if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
		return true;
	}
	const ipVersion = isIP(host);
	if (ipVersion === 4) {
		return isBlockedIpv4(host);
	}
	if (ipVersion === 6) {
		if (host === '::1' || host === '::') return true;
		if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) return true;
		if (host.startsWith('::ffff:')) {
			const mapped = host.slice('::ffff:'.length);
			return isIP(mapped) === 4 ? isBlockedIpv4(mapped) : true;
		}
		return false;
	}
	return false;
}

/**
 * Validates that a remote feature-flag snapshot URL uses HTTPS and targets a
 * public host (blocks http/file/ftp, userinfo, localhost, and private/metadata IPs).
 */
export function validateSnapshotUrl(rawUrl: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error('Invalid feature flag snapshot URL');
	}
	if (parsed.protocol !== 'https:') {
		throw new Error(`Feature flag snapshot URL must use https: (got ${parsed.protocol})`);
	}
	if (parsed.username || parsed.password) {
		throw new Error('Feature flag snapshot URL must not contain credentials');
	}
	if (isBlockedHost(parsed.hostname)) {
		throw new Error(`Feature flag snapshot URL targets a blocked host: ${parsed.hostname}`);
	}
	return parsed;
}

function verifySnapshotHmacSignature(
	bodyText: string,
	signatureHeader: string | null | undefined,
	secret: string,
): boolean {
	if (!signatureHeader || typeof signatureHeader !== 'string') return false;
	const trimmed = signatureHeader.trim();
	const providedHex = trimmed.startsWith('sha256=') ? trimmed.slice('sha256='.length) : trimmed;
	if (!/^[a-f0-9]{64}$/i.test(providedHex)) return false;

	const expectedHex = createHmac('sha256', secret).update(bodyText, 'utf8').digest('hex');
	const providedBuf = Buffer.from(providedHex.toLowerCase(), 'hex');
	const expectedBuf = Buffer.from(expectedHex, 'hex');
	if (providedBuf.length !== expectedBuf.length) return false;
	return timingSafeEqual(providedBuf, expectedBuf);
}

function sanitizeJsonValue(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => sanitizeJsonValue(item));
	}
	if (value && typeof value === 'object') {
		const clean: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
			if (DANGEROUS_KEYS.has(key)) continue;
			clean[key] = sanitizeJsonValue(val);
		}
		return clean;
	}
	return value;
}

export async function defaultSnapshotFetcher(
	url: string,
	headers: Record<string, string>,
	timeoutMs: number,
	maxBytes = DEFAULT_SNAPSHOT_MAX_BYTES,
): Promise<SnapshotFetchResponse> {
	validateSnapshotUrl(url);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(url, {
			headers,
			signal: controller.signal,
			redirect: 'error',
		});
		const contentLengthHeader = res.headers.get('content-length');
		const contentLength = contentLengthHeader ? Number(contentLengthHeader) : undefined;
		const etag = res.headers.get('etag');
		const signature = res.headers.get('x-n8n-snapshot-signature');
		if (res.status === 304) {
			return { status: 304, etag, signature };
		}
		if (contentLength !== undefined && Number.isFinite(contentLength) && contentLength > maxBytes) {
			await res.body?.cancel().catch(() => {});
			controller.abort();
			throw new Error(`Snapshot response Content-Length (${contentLength}) exceeds maxBytes (${maxBytes})`);
		}

		let bodyText: string;
		if (res.body && typeof res.body.getReader === 'function') {
			const reader = res.body.getReader();
			const chunks: Uint8Array[] = [];
			let totalBytes = 0;
			try {
				while (true) {
					const { done, value } = await reader.read();
					if (done) break;
					if (value) {
						totalBytes += value.byteLength;
						if (totalBytes > maxBytes) {
							await reader.cancel().catch(() => {});
							controller.abort();
							throw new Error(`Snapshot response body exceeds maxBytes (${maxBytes})`);
						}
						chunks.push(value);
					}
				}
			} finally {
				reader.releaseLock();
			}
			bodyText = Buffer.concat(chunks).toString('utf8');
		} else {
			bodyText = await res.text();
			if (Buffer.byteLength(bodyText, 'utf8') > maxBytes) {
				throw new Error(`Snapshot response body exceeds maxBytes (${maxBytes})`);
			}
		}

		return { status: res.status, etag, bodyText, contentLength, signature };
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Topology-agnostic offline/static snapshot provider.
 * - Air-gapped: reads a local JSON file (`N8N_FEATURE_FLAG_SNAPSHOT_PATH`) with zero network I/O.
 * - Connected self-hosted without PostHog: optionally polls an immutable R2/CDN snapshot URL
 *   using ETag / If-None-Match conditional requests, jittered TTL, and a strict byte cap.
 */
@Service()
export class StaticSnapshotFlagProvider implements FeatureFlagProvider {
	readonly name = 'static-snapshot' as const;

	private cachedBundle: FeatureFlagBundle = EMPTY_BUNDLE;

	private cachedEtag?: string;

	private nextRefreshAt = 0;

	private inflightRefresh?: Promise<FeatureFlagBundle>;

	private fetcher: SnapshotFetcher = defaultSnapshotFetcher;

	private signatureSecret?: string = process.env.N8N_FEATURE_FLAG_SNAPSHOT_SIGNATURE_SECRET;

	constructor(private readonly globalConfig: GlobalConfig) {}

	setFetcher(fetcher: SnapshotFetcher): void {
		this.fetcher = fetcher;
	}

	/** Configures an HMAC-SHA256 verification secret for `x-n8n-snapshot-signature`. */
	setSignatureVerificationKey(secret: string | undefined): void {
		this.signatureSecret = secret?.trim() || undefined;
	}

	isEnabled(): boolean {
		return true;
	}

	async getFlags(_ctx: FlagEvaluationContext): Promise<FeatureFlagBundle> {
		const { snapshotPath, snapshotUrl, snapshotMaxBytes, snapshotRefreshIntervalMs } =
			this.globalConfig.featureFlags;

		if (!snapshotPath && !snapshotUrl) {
			return EMPTY_BUNDLE;
		}

		const now = Date.now();
		if (now < this.nextRefreshAt) {
			return this.cachedBundle;
		}

		if (this.inflightRefresh) {
			return await this.inflightRefresh;
		}

		this.inflightRefresh = (async () => {
			if (snapshotPath) {
				const parsed = await this.loadFromFile(snapshotPath, snapshotMaxBytes);
				if (parsed) {
					this.cachedBundle = parsed;
				}
				this.nextRefreshAt = Date.now() + this.withJitter(snapshotRefreshIntervalMs);
				return this.cachedBundle;
			}

			if (snapshotUrl) {
				await this.refreshFromUrl(snapshotUrl, snapshotMaxBytes);
				this.nextRefreshAt = Date.now() + this.withJitter(snapshotRefreshIntervalMs);
				return this.cachedBundle;
			}

			return this.cachedBundle;
		})().finally(() => {
			this.inflightRefresh = undefined;
		});

		return await this.inflightRefresh;
	}

	clearCache(): void {
		this.cachedBundle = EMPTY_BUNDLE;
		this.cachedEtag = undefined;
		this.nextRefreshAt = 0;
		this.inflightRefresh = undefined;
	}

	private async loadFromFile(
		filePath: string,
		maxBytes: number,
	): Promise<FeatureFlagBundle | null> {
		try {
			const raw = await readFile(filePath, 'utf8');
			if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
				return null;
			}
			return this.parseSnapshot(raw);
		} catch {
			return null;
		}
	}

	private async refreshFromUrl(url: string, maxBytes: number): Promise<void> {
		try {
			const headers: Record<string, string> = {};
			if (this.cachedEtag) {
				headers['If-None-Match'] = this.cachedEtag;
			}

			const response = await this.fetcher(url, headers, REMOTE_FETCH_TIMEOUT_MS, maxBytes);
			if (response.status === 304) {
				if (response.etag) this.cachedEtag = response.etag;
				return;
			}
			if (response.status < 200 || response.status >= 300 || !response.bodyText) {
				return;
			}
			if (
				(response.contentLength !== undefined && response.contentLength > maxBytes) ||
				Buffer.byteLength(response.bodyText, 'utf8') > maxBytes
			) {
				return;
			}
			if (
				this.signatureSecret &&
				!verifySnapshotHmacSignature(response.bodyText, response.signature, this.signatureSecret)
			) {
				return;
			}

			const parsed = this.parseSnapshot(response.bodyText);
			if (parsed) {
				this.cachedBundle = parsed;
				if (response.etag) this.cachedEtag = response.etag;
			}
		} catch {
			// Non-blocking: keep last known good snapshot on transient network error.
		}
	}

	private parseSnapshot(raw: string): ParsedSnapshot | null {
		try {
			const json: unknown = JSON.parse(raw);
			if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
			const record = json as Record<string, unknown>;
			const isEnvelopeFormat =
				'featureFlags' in record || 'featureFlagPayloads' in record || 'schemaVersion' in record;

			const flagsSource = isEnvelopeFormat
				? record.featureFlags &&
					typeof record.featureFlags === 'object' &&
					!Array.isArray(record.featureFlags)
					? (record.featureFlags as Record<string, unknown>)
					: {}
				: record;
			const payloadsSource =
				record.featureFlagPayloads &&
				typeof record.featureFlagPayloads === 'object' &&
				!Array.isArray(record.featureFlagPayloads)
					? (record.featureFlagPayloads as Record<string, unknown>)
					: {};

			const featureFlags: FeatureFlags = {};
			for (const [key, value] of Object.entries(flagsSource)) {
				if (DANGEROUS_KEYS.has(key) || (!isEnvelopeFormat && ENVELOPE_METADATA_KEYS.has(key))) {
					continue;
				}
				if (typeof value === 'boolean' || typeof value === 'string') {
					featureFlags[key] = value;
				}
			}

			const featureFlagPayloads: FeatureFlagPayloads = {};
			for (const [key, value] of Object.entries(payloadsSource)) {
				if (DANGEROUS_KEYS.has(key)) continue;
				if (value !== undefined && value !== null) {
					featureFlagPayloads[key] = sanitizeJsonValue(value) as FeatureFlagPayloads[string];
				}
			}

			return { featureFlags, featureFlagPayloads };
		} catch {
			return null;
		}
	}

	private withJitter(baseMs: number): number {
		const safeBase = Math.max(1000, baseMs);
		const jitter = Math.floor(safeBase * 0.1 * Math.random());
		return safeBase + jitter;
	}
}
