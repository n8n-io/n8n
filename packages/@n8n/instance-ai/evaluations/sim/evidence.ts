// ---------------------------------------------------------------------------
// Evidence of a simulated run, in the shape the scenario verifier reads.
//
// The eval instance returns the run's node results like a mock run; the vendor
// requests come from the AI Gym's event log. A request is filed under the
// node whose run was in progress when the server received it.
// ---------------------------------------------------------------------------

import type { InstanceAiEvalInterceptedRequest, InstanceAiEvalNodeResult } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import type { SimEvent } from './sim-admin-client';

export interface ServiceEvent extends SimEvent {
	service: string;
}

/** Clock skew between the AI Gym and n8n: a request this close to a run still belongs to it. */
const SKEW_MS = 1_000;

/**
 * Files each AI Gym request under the node whose run covers its time, innermost
 * run first (an AI root's run contains its sub-nodes' runs), else under the nearest run
 * within the clock skew. Returns the requests no run is near (work after the run).
 */
export function attachSimEvents(
	nodeResults: Record<string, InstanceAiEvalNodeResult>,
	nodeTypesByName: Record<string, string>,
	events: ServiceEvent[],
): ServiceEvent[] {
	const windows = Object.entries(nodeResults)
		.flatMap(([node, result]) =>
			(result.runTimes ?? []).map((run) => ({
				node,
				start: run.startTime,
				end: run.startTime + run.executionTime,
			})),
		)
		.sort((a, b) => a.end - a.start - (b.end - b.start));
	const unattributed: ServiceEvent[] = [];
	for (const event of events) {
		if (event.kind !== 'request' || !event.request) continue;
		const at = event.ts ? Date.parse(event.ts) : Number.NaN;
		const gap = (w: (typeof windows)[number]) => Math.max(w.start - at, at - w.end, 0);
		// Stable sort: runs that cover the request (gap 0) stay innermost first.
		const owner = windows.filter((w) => gap(w) <= SKEW_MS).sort((a, b) => gap(a) - gap(b))[0];
		const result = owner ? nodeResults[owner.node] : undefined;
		if (!owner || !result) {
			unattributed.push(event);
			continue;
		}
		const request: InstanceAiEvalInterceptedRequest = {
			url: `${event.service} ${event.request.path ?? ''}`,
			method: event.request.method ?? 'GET',
			nodeType: nodeTypesByName[owner.node] ?? '',
			mockResponse: {
				simulated: true,
				status: event.request.status,
				...(event.request.op ? { operation: event.request.op } : {}),
				...(event.request.listed === false ? { implemented: false } : {}),
				...(event.request.error ? { error: event.request.error } : {}),
			},
		};
		result.interceptedRequests.push(request);
	}
	return unattributed;
}

export interface SimFlags {
	/** Calls the simulation does not implement: a gap in the simulated service. */
	gaps: string[];
}

/** Rule-based labels, decided before the LLM verifier reads the run. */
export function flagSimRun(events: ServiceEvent[]): SimFlags {
	const gaps = events
		.filter(
			(e) => e.kind === 'request' && (e.request?.status === 501 || e.request?.listed === false),
		)
		.map(
			(e) =>
				`${e.service} ${e.request?.method ?? ''} ${e.request?.path ?? ''} -> ${String(e.request?.status)} (not implemented by the simulation)`,
		);
	return { gaps: [...new Set(gaps)] };
}

/** Matches `id` as a whole token, not inside a longer id. */
export const wholeId = (id: string, flags?: string) =>
	new RegExp(`(?<![\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, flags);

const PLACEHOLDER = /<__PLACEHOLDER_VALUE__|^YOUR_[A-Z0-9_]+$/;

/**
 * The fields a build left for the user to fill, as `<node>.<parameter path>`: an empty
 * resource locator or a placeholder. The run uses them as built.
 */
export function emptySetupFields(
	nodes: Array<{ name: string; parameters?: Record<string, unknown> }>,
): string[] {
	const empty: string[] = [];
	const visit = (value: unknown, at: string) => {
		if (/\.model(Id|Name)?$/i.test(at)) return;
		if (isRecord(value) && value.__rl === true) {
			if (value.value === '' || (typeof value.value === 'string' && PLACEHOLDER.test(value.value)))
				empty.push(at);
		} else if (typeof value === 'string') {
			if (PLACEHOLDER.test(value)) empty.push(at);
		} else if (Array.isArray(value) || isRecord(value)) {
			for (const [key, item] of Object.entries(value)) visit(item, `${at}.${key}`);
		}
	};
	for (const node of nodes) visit(node.parameters ?? {}, node.name);
	return empty;
}
