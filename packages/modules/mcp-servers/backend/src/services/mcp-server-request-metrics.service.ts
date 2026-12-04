import type { McpServerOAuthStep, McpServerRequestOutcome } from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';

import type { McpServerMethodDurationStats } from '../utils/mcp-server-events';

const KNOWN_MCP_METHODS: ReadonlySet<string> = new Set([
	'initialize',
	'notifications/initialized',
	'ping',
	'tools/list',
	'tools/call',
	'resources/list',
	'resources/templates/list',
	'resources/read',
	'prompts/list',
	'prompts/get',
	'skills/list',
	'skills/get',
	'server/discover',
	'notifications/cancelled',
	'logging/setLevel',
	'completion/complete',
]);

/** Cap per-method duration samples per hour to bound memory on busy main instances. */
const MAX_DURATION_SAMPLES = 4096;

interface DurationBucket {
	samples: number[];
	count: number;
	max: number;
}

/**
 * Extracts a bounded MCP method label from a JSON-RPC request body so arbitrary client strings
 * cannot cause unbounded memory or warehouse column growth.
 */
export function normalizeMcpMethod(body: unknown): string {
	const item = Array.isArray(body) ? body[0] : body;
	if (!isRecord(item) || typeof item.method !== 'string' || item.method.trim() === '') {
		return 'unknown';
	}
	const method = item.method.trim();
	return KNOWN_MCP_METHODS.has(method) ? method : 'other';
}

function summarizeDurations(bucket: DurationBucket): McpServerMethodDurationStats {
	const sorted = [...bucket.samples].sort((a, b) => a - b);
	const p50Index = Math.floor((sorted.length - 1) * 0.5);
	const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
	return {
		p50: sorted[p50Index] ?? 0,
		p95: sorted[p95Index] ?? 0,
		max: bucket.max,
	};
}

/**
 * Counts custom MCP server runtime requests and OAuth sign-in steps in memory per main process,
 * then flushes one summary event per hour (skipping idle hours). Does not keep per-server maps.
 */
@Service()
export class McpServerRequestMetricsService {
	private requestsByMethod: Record<string, Partial<Record<McpServerRequestOutcome, number>>> = {};
	private durationsByMethod = new Map<string, DurationBucket>();
	private oauthByStep: Partial<Record<McpServerOAuthStep, Record<string, number>>> = {};
	private serverIds = new Set<string>();
	private totalEvents = 0;

	private oauthListener?: (payload: { step: McpServerOAuthStep; outcome: string }) => void;

	constructor(private readonly events: EventService) {}

	start(): void {
		if (this.oauthListener) return;
		this.oauthListener = (payload) => this.recordOAuthStep(payload.step, payload.outcome);
		this.events.on('mcp-server-oauth-step', this.oauthListener);
	}

	stop(): void {
		if (this.oauthListener) {
			this.events.off('mcp-server-oauth-step', this.oauthListener);
			this.oauthListener = undefined;
		}
		this.flush();
	}

	recordRequest(entry: {
		method: string;
		outcome: McpServerRequestOutcome;
		durationMs: number;
		serverId?: string;
	}): void {
		const methodCounts = (this.requestsByMethod[entry.method] ??= {});
		methodCounts[entry.outcome] = (methodCounts[entry.outcome] ?? 0) + 1;

		const duration = Math.max(0, Math.round(entry.durationMs));
		let bucket = this.durationsByMethod.get(entry.method);
		if (!bucket) {
			bucket = { samples: [], count: 0, max: 0 };
			this.durationsByMethod.set(entry.method, bucket);
		}
		bucket.count++;
		if (duration > bucket.max) bucket.max = duration;
		if (bucket.samples.length < MAX_DURATION_SAMPLES) {
			bucket.samples.push(duration);
		} else {
			// Reservoir sampling keeps the bounded sample representative over the hour.
			const slot = Math.floor(Math.random() * bucket.count);
			if (slot < MAX_DURATION_SAMPLES) bucket.samples[slot] = duration;
		}

		if (entry.serverId) this.serverIds.add(entry.serverId);
		this.totalEvents++;
	}

	recordOAuthStep(step: McpServerOAuthStep, outcome: string): void {
		const stepCounts = (this.oauthByStep[step] ??= {});
		stepCounts[outcome] = (stepCounts[outcome] ?? 0) + 1;
		this.totalEvents++;
	}

	/** Emits the hourly summary if any activity was recorded, then resets all in-memory counters. */
	flush(): void {
		if (this.totalEvents === 0) return;

		const requestsByMethod = this.requestsByMethod;
		const durationMsByMethod: Record<string, McpServerMethodDurationStats> = {};
		for (const [method, bucket] of this.durationsByMethod.entries()) {
			durationMsByMethod[method] = summarizeDurations(bucket);
		}
		const oauthByStep = this.oauthByStep;
		const serverCountWithRequests = this.serverIds.size;

		this.requestsByMethod = {};
		this.durationsByMethod.clear();
		this.oauthByStep = {};
		this.serverIds.clear();
		this.totalEvents = 0;

		this.events.emit('mcp-server-requests-summary', {
			requestsByMethod,
			durationMsByMethod,
			oauthByStep,
			serverCountWithRequests,
		});
	}
}
