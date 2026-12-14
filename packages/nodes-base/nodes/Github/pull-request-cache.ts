import type { IDataObject } from 'n8n-workflow';
import { deepCopy } from 'n8n-workflow';

export interface PullRequestCacheEntry {
	etag: string;
	headers: IDataObject;
	body: IDataObject | IDataObject[];
}

export interface PullRequestCacheOptions {
	maxEntries?: number;
	maxEntryBytes?: number;
	maxTotalBytes?: number;
}

interface StoredPullRequestCacheEntry {
	entry: PullRequestCacheEntry;
	bytes: number;
}

export const PULL_REQUEST_CACHE_MAX_ENTRIES = 100;
export const PULL_REQUEST_CACHE_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
export const PULL_REQUEST_CACHE_MAX_TOTAL_BYTES = 16 * 1024 * 1024;

function estimateBodyBytes(body: unknown): number {
	try {
		const serialized = typeof body === 'string' ? body : JSON.stringify(body);
		return serialized ? Buffer.byteLength(serialized, 'utf8') : 0;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

export class PullRequestCache {
	private readonly entries = new Map<string, StoredPullRequestCacheEntry>();

	private readonly maxEntries: number;

	private readonly maxEntryBytes: number;

	private readonly maxTotalBytes: number;

	private storedBytes = 0;

	constructor(options: PullRequestCacheOptions = {}) {
		this.maxEntries = options.maxEntries ?? PULL_REQUEST_CACHE_MAX_ENTRIES;
		this.maxEntryBytes = options.maxEntryBytes ?? PULL_REQUEST_CACHE_MAX_ENTRY_BYTES;
		this.maxTotalBytes = options.maxTotalBytes ?? PULL_REQUEST_CACHE_MAX_TOTAL_BYTES;

		if (this.maxEntries < 1) {
			throw new Error('PullRequestCache maxEntries must be at least 1');
		}
		if (this.maxEntryBytes < 1) {
			throw new Error('PullRequestCache maxEntryBytes must be at least 1');
		}
		if (this.maxTotalBytes < 1) {
			throw new Error('PullRequestCache maxTotalBytes must be at least 1');
		}
	}

	get(key: string): PullRequestCacheEntry | undefined {
		const stored = this.entries.get(key);
		if (stored === undefined) return undefined;
		this.entries.delete(key);
		this.entries.set(key, stored);
		return stored.entry;
	}

	private evict(): void {
		while (this.entries.size > this.maxEntries || this.storedBytes > this.maxTotalBytes) {
			const oldest = this.entries.entries().next().value;
			if (!oldest) break;
			const [oldestKey, oldestValue] = oldest;
			this.entries.delete(oldestKey);
			this.storedBytes -= oldestValue.bytes;
		}
	}

	set(key: string, entry: PullRequestCacheEntry): boolean {
		const entryLimit = Math.min(this.maxEntryBytes, this.maxTotalBytes);
		const bytes = estimateBodyBytes(entry.body);
		if (bytes > entryLimit) {
			this.delete(key);
			return false;
		}

		this.delete(key);
		this.entries.set(key, {
			entry: {
				etag: entry.etag,
				headers: deepCopy(entry.headers),
				body: deepCopy(entry.body),
			},
			bytes,
		});
		this.storedBytes += bytes;
		this.evict();

		return true;
	}

	updateMetadata(
		key: string,
		expectedEntry: PullRequestCacheEntry,
		etag: string,
		headers: IDataObject,
	): boolean {
		const stored = this.entries.get(key);
		if (stored === undefined || stored.entry !== expectedEntry) {
			return false;
		}

		stored.entry = {
			etag,
			headers: deepCopy(headers),
			body: stored.entry.body,
		};
		this.entries.delete(key);
		this.entries.set(key, stored);

		return true;
	}

	delete(key: string): boolean {
		const existing = this.entries.get(key);
		if (existing === undefined) return false;
		this.entries.delete(key);
		this.storedBytes -= existing.bytes;
		return true;
	}

	clear(): void {
		this.entries.clear();
		this.storedBytes = 0;
	}

	get size(): number {
		return this.entries.size;
	}

	get totalBytes(): number {
		return this.storedBytes;
	}
}

// Keep response bodies outside workflow static data to avoid writes from read-only executions.
// Each worker starts empty and bounds cached responses by count and estimated body size.
export const pullRequestCache = new PullRequestCache();
