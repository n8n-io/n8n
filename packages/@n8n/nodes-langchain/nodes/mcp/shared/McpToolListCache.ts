import { McpClientConfig } from '@n8n/config';
import { Service } from '@n8n/di';

import { LifecycleRegistrations, type McpCacheLifecycle } from './McpClientsManager';
import type { McpTool } from './types';

const EVICTION_INTERVAL_MS = 30_000;

interface CachedToolList {
	tools: McpTool[];
	lastUsedAt: number;
	/** Guards late-firing handlers against removing a newer list under the same key. */
	epoch: number;
}

/**
 * Cache of unfiltered `tools/list` results within one execution.
 *
 * Agent V3 builds the toolkit of each connected tool node before every model
 * call. Without this cache, each model call opens a new MCP connection and
 * lists the tools again. The cache holds plain data and no client, so a
 * removed entry only costs one more `tools/list` call.
 *
 * Entries are removed when their execution ends or is cancelled. The idle
 * TTL and the size limit are the fallback, as in {@link McpClientsManager}.
 */
@Service()
export class McpToolListCache {
	private readonly entries = new Map<string, CachedToolList>();

	private readonly pending = new Map<string, Promise<McpTool[]>>();

	private readonly cleanupTimer: NodeJS.Timeout;

	private epoch = 0;

	private readonly registrations = new LifecycleRegistrations();

	constructor(private readonly config: McpClientConfig) {
		this.cleanupTimer = setInterval(() => this.evictStale(), EVICTION_INTERVAL_MS);
		this.cleanupTimer.unref();
	}

	/** Test-only: total entries currently held. */
	get size(): number {
		return this.entries.size;
	}

	async getOrFetch(
		key: string,
		fetch: () => Promise<McpTool[]>,
		lifecycle: McpCacheLifecycle = {},
	): Promise<McpTool[]> {
		const cached = this.entries.get(key);
		if (cached) {
			cached.lastUsedAt = Date.now();
			// Also on hits: a resumed (previously waiting) execution has new lifecycle hooks.
			this.registerLifecycleCleanup(key, cached.epoch, lifecycle);
			return cached.tools;
		}

		const inFlight = this.pending.get(key);
		if (inFlight) return await inFlight;

		const epoch = ++this.epoch;
		let executionEnded = false;
		this.registerLifecycleCleanup(key, epoch, lifecycle, () => {
			executionEnded = true;
		});

		const request = (async () => {
			const tools = await fetch();
			// Do not store a list for an execution that has already ended.
			if (!executionEnded) {
				this.entries.set(key, { tools, lastUsedAt: Date.now(), epoch });
				this.enforceMaxSize();
			}
			return tools;
		})();
		this.pending.set(key, request);
		try {
			return await request;
		} finally {
			this.pending.delete(key);
		}
	}

	evictStale(): void {
		const now = Date.now();
		for (const [key, entry] of this.entries) {
			if (now - entry.lastUsedAt > this.config.cacheTtl) this.entries.delete(key);
		}
		this.enforceMaxSize();
	}

	shutdown(): void {
		clearInterval(this.cleanupTimer);
		this.entries.clear();
	}

	private registerLifecycleCleanup(
		key: string,
		epoch: number,
		lifecycle: McpCacheLifecycle,
		onEnd?: () => void,
	): void {
		if (!this.registrations.claim(lifecycle.run, `${key}:${epoch}`)) return;
		const removeIfCurrent = () => {
			onEnd?.();
			if (this.entries.get(key)?.epoch === epoch) this.entries.delete(key);
		};
		lifecycle.onExecutionCancellation?.(removeIfCurrent);
		lifecycle.onExecutionFinish?.(removeIfCurrent);
	}

	private enforceMaxSize(): void {
		// Map iteration follows insertion order, so the oldest entries come first.
		let excess = this.entries.size - Math.max(1, this.config.cacheMaxSize);
		for (const [key] of this.entries) {
			if (excess-- <= 0) break;
			this.entries.delete(key);
		}
	}
}
