import type { Fault } from './chaos/schedule';
import type { BullState } from './probes';
import { FINAL_STATUSES } from './probes';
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
export function noRepeatedEffects({ effects }: RunRecord): Violation[] {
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

/** No execution crashed unless a kill fault ran. */
export function noCrashWithoutKill({ executions }: RunRecord, faults: Fault[]): Violation[] {
	const crashed = Object.entries(executions)
		.filter(([, status]) => status === 'crashed')
		.map(([id]) => id);
	return crashed.length && !faults.some((f) => f.kind === 'kill')
		? [{ invariant: 'no crash without a kill', detail: crashed }]
		: [];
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
	noCrashWithoutKill,
	queueDrained,
];

export function checkWorkload(record: RunRecord, faults: Fault[]): Violation[] {
	return WORKLOAD_INVARIANTS.flatMap((invariant) => invariant(record, faults));
}

export const breaksAnyOf = (invariants: ReadonlySet<string>, violations: Violation[]): boolean =>
	violations.some((v) => invariants.has(v.invariant));
