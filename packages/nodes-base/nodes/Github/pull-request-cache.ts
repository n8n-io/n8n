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
	bodyBytes: number;
	bytes: number;
}

export const PULL_REQUEST_CACHE_MAX_ENTRIES = 100;
export const PULL_REQUEST_CACHE_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
export const PULL_REQUEST_CACHE_MAX_TOTAL_BYTES = 16 * 1024 * 1024;

const EXIT_OBJECT = Symbol('exit-object');

function estimateValueBytes(value: unknown, limit: number): number {
	let bytes = 0;
	const stack: unknown[] = [value];
	const active = new Set<object>();
	const exiting: object[] = [];

	while (stack.length > 0) {
		const current = stack.pop();
		if (current === EXIT_OBJECT) {
			const finished = exiting.pop();
			if (finished) active.delete(finished);
			continue;
		}

		if (typeof current === 'string') {
			bytes += Buffer.byteLength(current, 'utf8');
		} else if (typeof current === 'number' || typeof current === 'boolean') {
			bytes += 8;
		} else if (current === null || current === undefined) {
			bytes += 4;
		} else if (Buffer.isBuffer(current)) {
			bytes += current.byteLength;
		} else if (typeof current === 'object') {
			if (active.has(current)) continue;
			active.add(current);
			exiting.push(current);
			stack.push(EXIT_OBJECT);
			if (Array.isArray(current)) {
				bytes += 16 + current.length * 8;
				if (bytes > limit) return bytes;
				for (let i = 0; i < current.length; i++) {
					stack.push(current[i]);
				}
			} else {
				bytes += 16;
				for (const [propKey, propValue] of Object.entries(current)) {
					bytes += Buffer.byteLength(propKey, 'utf8') + 8;
					if (bytes > limit) return bytes;
					stack.push(propValue);
				}
			}
		} else {
			bytes += 8;
		}

		if (bytes > limit) return bytes;
	}

	return bytes;
}

function estimateMetadataBytes(
	key: string,
	etag: string,
	headers: IDataObject,
	limit: number,
): number {
	let bytes = Buffer.byteLength(key, 'utf8') + Buffer.byteLength(etag, 'utf8');
	if (bytes > limit) return bytes;
	bytes += estimateValueBytes(headers, limit - bytes);
	return bytes;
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
		const metaBytes = estimateMetadataBytes(key, entry.etag, entry.headers, entryLimit);
		if (metaBytes > entryLimit) {
			this.delete(key);
			return false;
		}

		const bodyBytes = estimateValueBytes(entry.body, entryLimit - metaBytes);
		const bytes = metaBytes + bodyBytes;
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
			bodyBytes,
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

		const entryLimit = Math.min(this.maxEntryBytes, this.maxTotalBytes);
		const metaLimit = entryLimit - stored.bodyBytes;
		const metaBytes = estimateMetadataBytes(key, etag, headers, metaLimit);
		const nextBytes = metaBytes + stored.bodyBytes;
		if (nextBytes > entryLimit) {
			this.delete(key);
			return false;
		}

		this.storedBytes += nextBytes - stored.bytes;
		stored.bytes = nextBytes;
		stored.entry = {
			etag,
			headers: deepCopy(headers),
			body: stored.entry.body,
		};
		this.entries.delete(key);
		this.entries.set(key, stored);
		this.evict();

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
// Each worker starts empty and bounds cached responses by count and estimated byte size.
export const pullRequestCache = new PullRequestCache();
