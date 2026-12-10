import type { BullState } from './probes';
import { ENGINE_FINAL_STATUSES, FINAL_STATUSES } from './probes';
import type { Effect, WorkloadRequest } from './workload';

export interface Violation {
	invariant: string;
	detail: unknown;
}

export interface RunRecord {
	requests: WorkloadRequest[];
	/** Status of every execution of the workload workflow, by id. */
	executions: Record<string, string>;
	effects: Effect[];
	bull: Pick<BullState, 'wait' | 'active'>;
}

const repeated = (values: string[]) => {
	const counts = new Map<string, number>();
	for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
	return [...counts].filter(([, count]) => count > 1).map(([value]) => value);
};

/** Every execution reached a final status. */
export function everyExecutionFinished({ executions }: RunRecord): Violation[] {
	const pending = Object.entries(executions).filter(
		([, status]) => !FINAL_STATUSES.includes(status),
	);
	return pending.length
		? [{ invariant: 'every execution finished', detail: Object.fromEntries(pending) }]
		: [];
}

/** An accepted request has the effect of the execution it started, or an execution that ended without success accounts for it. */
export function noAcceptedRequestLost({ requests, executions, effects }: RunRecord): Violation[] {
	const pairs = new Set(effects.map((e) => `${e.requestId}|${e.executionId}`));
	const done = new Set(effects.map((e) => e.requestId));
	const lost = requests
		.filter((r) => r.accepted)
		.filter((r) =>
			r.executionId ? !pairs.has(`${r.requestId}|${r.executionId}`) : !done.has(r.requestId),
		)
		.filter((r) => {
			const status = r.executionId && executions[r.executionId];
			return !status || status === 'success';
		})
		.map((r) => r.requestId);
	return lost.length ? [{ invariant: 'no accepted request lost', detail: { missing: lost } }] : [];
}

/** No request and no execution wrote its effect more than once. */
export function noRepeatedEffects({ effects }: Pick<RunRecord, 'effects'>): Violation[] {
	const requests = repeated(effects.map((e) => e.requestId));
	const executions = repeated(effects.map((e) => e.executionId));
	return requests.length || executions.length
		? [{ invariant: 'no repeated effects', detail: { requests, executions } }]
		: [];
}

/** Every successful execution wrote at least one effect. */
export function everySuccessHasItsEffect({ executions, effects }: RunRecord): Violation[] {
	const written = new Set(effects.map((e) => e.executionId));
	const without = Object.entries(executions)
		.filter(([id, status]) => status === 'success' && !written.has(id))
		.map(([id]) => id);
	return without.length ? [{ invariant: 'every success has its effect', detail: without }] : [];
}

/** Nothing is left waiting or active in the queue. */
export function queueDrained({ bull }: RunRecord): Violation[] {
	return bull.wait.length || bull.active.length
		? [{ invariant: 'queue drained', detail: { wait: bull.wait, active: bull.active } }]
		: [];
}

const WORKLOAD_INVARIANTS = [
	everyExecutionFinished,
	noAcceptedRequestLost,
	noRepeatedEffects,
	everySuccessHasItsEffect,
	queueDrained,
];

export function checkWorkload(record: RunRecord): Violation[] {
	return WORKLOAD_INVARIANTS.flatMap((invariant) => invariant(record));
}

export interface EngineExecution {
	id: string;
	status: string;
	/** The `requestId` of the webhook body that started it, or '' when its trigger output has none. */
	requestId: string;
	/** Steps in `queued`, `running` or `waiting`. */
	liveSteps: number;
}

export interface EngineRunRecord {
	requests: WorkloadRequest[];
	/** Every engine v2 execution of the workload workflow. */
	executions: EngineExecution[];
	effects: Effect[];
}

/** Every accepted request started exactly one engine execution, the one its response named. */
export function everyAcceptedRequestHasOneExecution({
	requests,
	executions,
}: EngineRunRecord): Violation[] {
	const byRequest = new Map<string, string[]>();
	for (const { id, requestId } of executions)
		byRequest.set(requestId, [...(byRequest.get(requestId) ?? []), id]);
	const wrong = requests
		.filter((r) => r.accepted)
		.map((r) => ({
			requestId: r.requestId,
			answered: r.executionId,
			found: byRequest.get(r.requestId) ?? [],
		}))
		.filter(
			({ answered, found }) =>
				found.length !== 1 || (answered !== undefined && found[0] !== answered),
		);
	return wrong.length
		? [{ invariant: 'every accepted request has one execution', detail: wrong }]
		: [];
}

/** Every engine execution reached a final status. */
export function everyEngineExecutionFinished({ executions }: EngineRunRecord): Violation[] {
	const pending = executions.filter((e) => !ENGINE_FINAL_STATUSES.includes(e.status));
	return pending.length
		? [
				{
					invariant: 'every execution finished',
					detail: Object.fromEntries(pending.map((e) => [e.id, e.status])),
				},
			]
		: [];
}

/** No execution is `running` with no step left that could move it on. */
export function noRunningExecutionWithoutLiveStep({ executions }: EngineRunRecord): Violation[] {
	const stranded = executions
		.filter((e) => e.status === 'running' && e.liveSteps === 0)
		.map((e) => e.id);
	return stranded.length
		? [{ invariant: 'no running execution without a live step', detail: stranded }]
		: [];
}

const ENGINE_INVARIANTS = [
	everyAcceptedRequestHasOneExecution,
	everyEngineExecutionFinished,
	noRunningExecutionWithoutLiveStep,
	noRepeatedEffects,
];

export function checkEngineWorkload(record: EngineRunRecord): Violation[] {
	return ENGINE_INVARIANTS.flatMap((invariant) => invariant(record));
}

export interface LeadershipEvent {
	instance: string;
	at: number;
	role: 'leader' | 'follower';
}

export interface Overlap {
	instances: [string, string];
	from: number;
	to: number;
}

/** Periods in which two instances both believed they led, from takeover and step-down events. */
export function leaderOverlaps(
	events: LeadershipEvent[],
	until = Number.POSITIVE_INFINITY,
): Overlap[] {
	const terms: Array<{ instance: string; from: number; to: number }> = [];
	const open = new Map<string, number>();
	for (const event of [...events].sort((a, b) => a.at - b.at)) {
		const since = open.get(event.instance);
		if (event.role === 'leader' && since === undefined) open.set(event.instance, event.at);
		if (event.role === 'follower' && since !== undefined) {
			terms.push({ instance: event.instance, from: since, to: event.at });
			open.delete(event.instance);
		}
	}
	for (const [instance, from] of open) terms.push({ instance, from, to: until });
	const overlaps: Overlap[] = [];
	for (let i = 0; i < terms.length; i++) {
		for (let j = i + 1; j < terms.length; j++) {
			const [a, b] = [terms[i], terms[j]];
			const from = Math.max(a.from, b.from);
			const to = Math.min(a.to, b.to);
			if (from < to) overlaps.push({ instances: [a.instance, b.instance], from, to });
		}
	}
	return overlaps;
}

/** At most one leader at a time, allowing overlaps up to `toleranceMs`. */
export function oneLeaderAtATime(events: LeadershipEvent[], toleranceMs = 0): Violation[] {
	const long = leaderOverlaps(events).filter((o) => o.to - o.from > toleranceMs);
	return long.length ? [{ invariant: 'one leader at a time', detail: long }] : [];
}

export interface LeaseEvent {
	instance: string;
	at: number;
	key: string;
	token: number;
	event: 'gained' | 'beat' | 'lost';
	reason?: string;
}

export interface LeaseTerm {
	instance: string;
	key: string;
	token: number;
	from: number;
	/** Time of the last gain or beat, the last moment the holder acted on the lease. */
	lastActive: number;
	/** Time the holder let go, when it logged it. */
	lostAt?: number;
	reason?: string;
}

export interface LeaseOverlap {
	key: string;
	holders: [string, string];
	from: number;
	to: number;
}

const holderOf = (term: LeaseTerm) => `${term.instance}#${term.token}`;

/** One term for each instance, key and fencing token, ordered by when it started. */
export function leaseTerms(events: LeaseEvent[]): LeaseTerm[] {
	const terms = new Map<string, LeaseTerm>();
	for (const event of [...events].sort((a, b) => a.at - b.at)) {
		const id = `${event.instance}|${event.key}|${event.token}`;
		let term = terms.get(id);
		if (!term) {
			term = {
				instance: event.instance,
				key: event.key,
				token: event.token,
				from: event.at,
				lastActive: event.at,
			};
			terms.set(id, term);
		}
		if (event.event === 'lost') {
			term.lostAt = event.at;
			term.reason = event.reason;
		} else {
			term.lastActive = Math.max(term.lastActive, event.at);
		}
	}
	return [...terms.values()].sort((a, b) => a.from - b.from);
}

/** Periods in which two holders of one key both acted on it. */
export function leaseOverlaps(events: LeaseEvent[]): LeaseOverlap[] {
	const terms = leaseTerms(events);
	const overlaps: LeaseOverlap[] = [];
	for (let i = 0; i < terms.length; i++) {
		for (let j = i + 1; j < terms.length; j++) {
			const [a, b] = [terms[i], terms[j]];
			if (a.key !== b.key) continue;
			const from = Math.max(a.from, b.from);
			const to = Math.min(a.lastActive, b.lastActive);
			if (from < to) overlaps.push({ key: a.key, holders: [holderOf(a), holderOf(b)], from, to });
		}
	}
	return overlaps;
}

/** At most one holder acts on each key at a time, allowing overlaps up to `toleranceMs`. */
export function oneHolderPerKey(events: LeaseEvent[], toleranceMs = 0): Violation[] {
	const long = leaseOverlaps(events).filter((o) => o.to - o.from > toleranceMs);
	return long.length ? [{ invariant: 'one holder per key', detail: long }] : [];
}

/** Each new holder of a key has a higher fencing token than the holder before it. */
export function tokensOnlyGrow(events: LeaseEvent[]): Violation[] {
	const last = new Map<string, LeaseTerm>();
	const wrong: Array<{ key: string; before: string; after: string }> = [];
	for (const term of leaseTerms(events)) {
		const previous = last.get(term.key);
		if (previous && term.token <= previous.token)
			wrong.push({ key: term.key, before: holderOf(previous), after: holderOf(term) });
		last.set(term.key, term);
	}
	return wrong.length ? [{ invariant: 'tokens only grow', detail: wrong }] : [];
}

/** Each lease row stores the highest fencing token that a holder of its key used. */
export function storedTokensMatch(
	events: LeaseEvent[],
	stored: Record<string, number>,
): Violation[] {
	const highest = new Map<string, number>();
	for (const { key, token } of events) highest.set(key, Math.max(highest.get(key) ?? 0, token));
	const wrong = [...highest]
		.filter(([key, token]) => stored[key] !== token)
		.map(([key, token]) => ({ key, seen: token, stored: stored[key] }));
	return wrong.length ? [{ invariant: 'stored tokens match', detail: wrong }] : [];
}

/** Each key that `instance` held was let go by it before another instance gained the key. */
export function lostBeforeTakeover(events: LeaseEvent[], instance: string): Violation[] {
	const terms = leaseTerms(events);
	const late = terms
		.filter((term) => term.instance === instance)
		.flatMap((term) => {
			const next = terms.find(
				(t) => t.key === term.key && t.instance !== instance && t.from >= term.from,
			);
			if (!next || (term.lostAt !== undefined && term.lostAt <= next.from)) return [];
			return [
				{ key: term.key, lostAt: term.lostAt ?? null, takenAt: next.from, by: holderOf(next) },
			];
		});
	return late.length ? [{ invariant: 'lost before takeover', detail: late }] : [];
}

/** Milliseconds from `from` until every key that `instance` held at `from` had a new holder, or undefined. */
export function takeoverMs(
	events: LeaseEvent[],
	instance: string,
	from: number,
): number | undefined {
	const terms = leaseTerms(events);
	const keys = new Set(
		terms
			.filter(
				(t) =>
					t.instance === instance && t.from <= from && (t.lostAt === undefined || t.lostAt > from),
			)
			.map((t) => t.key),
	);
	if (keys.size === 0) return undefined;
	let slowest = 0;
	for (const key of keys) {
		const next = terms.find((t) => t.key === key && t.instance !== instance && t.from >= from);
		if (!next) return undefined;
		slowest = Math.max(slowest, next.from - from);
	}
	return slowest;
}
