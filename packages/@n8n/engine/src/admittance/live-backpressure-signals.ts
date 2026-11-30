import { readFileSync } from 'node:fs';
import os from 'node:os';
import v8 from 'node:v8';

import type { EngineWorkQueues } from '../queue';
import type { BackpressureSignalProvider, BackpressureSignals } from './admittance.types';

const CGROUP_V2_MEMORY_MAX = '/sys/fs/cgroup/memory.max';
const CGROUP_V1_MEMORY_LIMIT = '/sys/fs/cgroup/memory/memory.limit_in_bytes';

let cachedCgroupLimitBytes: number | null | undefined;

function readCgroupMemoryLimitBytes(): number | null {
	if (cachedCgroupLimitBytes !== undefined) return cachedCgroupLimitBytes;

	const hostTotal = os.totalmem();
	for (const path of [CGROUP_V2_MEMORY_MAX, CGROUP_V1_MEMORY_LIMIT]) {
		try {
			const raw = readFileSync(path, 'utf8').trim();
			if (!raw || raw === 'max') continue;
			const parsed = Number.parseInt(raw, 10);
			if (Number.isFinite(parsed) && parsed > 0 && parsed < hostTotal) {
				cachedCgroupLimitBytes = parsed;
				return parsed;
			}
		} catch {
			// File absent or unreadable outside Linux cgroups; try next fallback.
		}
	}

	cachedCgroupLimitBytes = null;
	return null;
}

/**
 * Resolves the effective RSS memory ceiling in bytes from:
 * 1. Explicit configured limit,
 * 2. `N8N_MEMORY_LIMIT_BYTES` environment variable,
 * 3. Linux cgroup v2/v1 container memory limit,
 * 4. Host total memory (`os.totalmem()`).
 */
export function resolveMemoryLimitBytes(configuredLimitBytes?: number): number {
	if (
		typeof configuredLimitBytes === 'number' &&
		Number.isFinite(configuredLimitBytes) &&
		configuredLimitBytes > 0
	) {
		return configuredLimitBytes;
	}

	const envRaw = process.env.N8N_MEMORY_LIMIT_BYTES;
	if (envRaw) {
		const parsed = Number.parseInt(envRaw, 10);
		if (Number.isFinite(parsed) && parsed > 0) {
			return parsed;
		}
	}

	return readCgroupMemoryLimitBytes() ?? Math.max(1, os.totalmem());
}

export interface LiveBackpressureSignalOptions {
	queues?: Pick<EngineWorkQueues, 'orchestration' | 'step'>;
	getQueueDepth?: () => number | Promise<number>;
	getActiveExecutions: () => number;
	isDegradedMode?: () => boolean;
	isRedisMemoryBlocked?: () => boolean | Promise<boolean>;
	rssLimitBytes?: number;
}

/**
 * Creates a production `BackpressureSignalProvider` backed by live process memory,
 * container/host memory limits, live work-queue depth, active-execution count, and
 * degraded-boot / Redis-memory status hooks.
 */
export function createLiveBackpressureSignalProvider(
	options: LiveBackpressureSignalOptions,
): BackpressureSignalProvider {
	const rssLimitBytes = resolveMemoryLimitBytes(options.rssLimitBytes);

	return {
		async sample(): Promise<BackpressureSignals> {
			const mem = process.memoryUsage();
			const heapStats = v8.getHeapStatistics();
			const heapLimit = Math.max(1, heapStats.heap_size_limit || mem.heapTotal || 1);

			let queueDepth = 0;
			if (options.getQueueDepth) {
				const depth = await options.getQueueDepth();
				queueDepth = Number.isFinite(depth) && depth > 0 ? Math.floor(depth) : 0;
			} else if (options.queues) {
				const [orchSize, stepSize] = await Promise.all([
					options.queues.orchestration.size(),
					options.queues.step.size(),
				]);
				const total =
					(Number.isFinite(orchSize) ? orchSize : 0) + (Number.isFinite(stepSize) ? stepSize : 0);
				queueDepth = total > 0 ? Math.floor(total) : 0;
			}

			const activeRaw = options.getActiveExecutions();
			const activeExecutions =
				Number.isFinite(activeRaw) && activeRaw > 0 ? Math.floor(activeRaw) : 0;

			const degradedMode = Boolean(options.isDegradedMode?.() ?? false);
			const redisMemoryBlocked = Boolean((await options.isRedisMemoryBlocked?.()) ?? false);

			return {
				rssRatio: mem.rss / rssLimitBytes,
				heapUsedRatio: mem.heapUsed / heapLimit,
				queueDepth,
				activeExecutions,
				degradedMode,
				redisMemoryBlocked,
			};
		},
	};
}
