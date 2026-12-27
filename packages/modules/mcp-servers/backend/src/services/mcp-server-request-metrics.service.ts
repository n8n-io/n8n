import type {
	McpServerOAuthOutcome,
	McpServerOAuthStep,
	McpServerRequestOutcome,
} from '@n8n/api-types';
import { EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';

import type { OAuthFlowStepSignal, OAuthFlowStepsPort } from '../ports/oauth-flow-steps.port';
import type {
	McpServerMethodDurationRow,
	McpServerOAuthStepRow,
	McpServerRequestCountRow,
} from '../utils/mcp-server-events';
import {
	MCP_SERVERS_SURFACE,
	McpServerProtectedResource,
} from './mcp-server-protected-resource.service';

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
	'subscriptions/listen',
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

function summarizeDurations(method: string, bucket: DurationBucket): McpServerMethodDurationRow {
	const sorted = [...bucket.samples].sort((a, b) => a - b);
	const p50Index = Math.floor((sorted.length - 1) * 0.5);
	const p95Index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
	return {
		method,
		count: bucket.count,
		p50: sorted[p50Index] ?? 0,
		p95: sorted[p95Index] ?? 0,
		max: bucket.max,
	};
}

/** Map keys of the in-memory counters. A NUL byte cannot occur in a method label. */
const key = (a: string, b: string) => `${a}\u0000${b}`;

/**
 * Counts custom MCP server runtime requests and OAuth sign-in steps in memory per main process,
 * then flushes one summary event per hour (skipping idle hours). Does not keep per-server maps.
 */
@Service()
export class McpServerRequestMetricsService {
	private requestCounts = new Map<string, McpServerRequestCountRow>();
	private durationsByMethod = new Map<string, DurationBucket>();
	private oauthCounts = new Map<string, McpServerOAuthStepRow>();
	private serverIds = new Set<string>();
	private totalEvents = 0;

	private unsubscribeOAuthSteps?: () => void;

	constructor(
		private readonly events: EventService,
		private readonly resources: McpServerProtectedResource,
	) {}

	start(oauthSteps: OAuthFlowStepsPort): void {
		if (this.unsubscribeOAuthSteps) return;
		this.unsubscribeOAuthSteps = oauthSteps.subscribe((signal) => {
			if (this.isOwnResource(signal)) this.recordOAuthStep(signal.step, signal.outcome);
		});
	}

	stop(): void {
		this.unsubscribeOAuthSteps?.();
		this.unsubscribeOAuthSteps = undefined;
		this.flush();
	}

	recordRequest(entry: {
		method: string;
		outcome: McpServerRequestOutcome;
		durationMs: number;
		serverId?: string;
		/** The JSON-RPC error code, when the server answered with an error. */
		rpcCode?: number;
	}): void {
		const countKey = key(key(entry.method, entry.outcome), String(entry.rpcCode ?? ''));
		const row = this.requestCounts.get(countKey);
		if (row) row.count++;
		else
			this.requestCounts.set(countKey, {
				method: entry.method,
				outcome: entry.outcome,
				...(entry.rpcCode !== undefined && { code: entry.rpcCode }),
				count: 1,
			});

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

	recordOAuthStep(step: McpServerOAuthStep, outcome: McpServerOAuthOutcome): void {
		const countKey = key(step, outcome);
		const row = this.oauthCounts.get(countKey);
		if (row) row.count++;
		else this.oauthCounts.set(countKey, { step, outcome, count: 1 });
		this.totalEvents++;
	}

	/** Emits the hourly summary if any activity was recorded, then resets all in-memory counters. */
	flush(): void {
		if (this.totalEvents === 0) return;

		const requests = [...this.requestCounts.values()];
		const durations = [...this.durationsByMethod.entries()].map(([method, bucket]) =>
			summarizeDurations(method, bucket),
		);
		const oauthSteps = [...this.oauthCounts.values()];
		const serverCountWithRequests = this.serverIds.size;

		this.requestCounts = new Map();
		this.durationsByMethod.clear();
		this.oauthCounts = new Map();
		this.serverIds.clear();
		this.totalEvents = 0;

		this.events.emit('mcp-server-requests-summary', {
			requests,
			durations,
			oauthSteps,
			serverCountWithRequests,
		});
	}

	/** The shared OAuth server serves every resource of the instance. Only custom servers count. */
	private isOwnResource(signal: OAuthFlowStepSignal): boolean {
		if (signal.surface !== undefined) return signal.surface === MCP_SERVERS_SURFACE;
		return signal.resourceUrl !== undefined && this.resources.ownsResourceUrl(signal.resourceUrl);
	}
}
