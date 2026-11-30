import { readFile } from 'node:fs/promises';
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
}

export type SnapshotFetcher = (
	url: string,
	headers: Record<string, string>,
	timeoutMs: number,
) => Promise<SnapshotFetchResponse>;

interface ParsedSnapshot {
	featureFlags: FeatureFlags;
	featureFlagPayloads: FeatureFlagPayloads;
}

const REMOTE_FETCH_TIMEOUT_MS = 1500;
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

async function defaultSnapshotFetcher(
	url: string,
	headers: Record<string, string>,
	timeoutMs: number,
): Promise<SnapshotFetchResponse> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(url, { headers, signal: controller.signal });
		const contentLengthHeader = res.headers.get('content-length');
		const contentLength = contentLengthHeader ? Number(contentLengthHeader) : undefined;
		const etag = res.headers.get('etag');
		if (res.status === 304) {
			return { status: 304, etag };
		}
		const bodyText = await res.text();
		return { status: res.status, etag, bodyText, contentLength };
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

	constructor(private readonly globalConfig: GlobalConfig) {}

	setFetcher(fetcher: SnapshotFetcher): void {
		this.fetcher = fetcher;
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

			const response = await this.fetcher(url, headers, REMOTE_FETCH_TIMEOUT_MS);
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
