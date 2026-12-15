import { ModuleRegistry } from '@n8n/backend-common';
import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { DatabaseConfig } from '@n8n/config';
import { FoldStepRegistry, StatisticsNames } from '@n8n/db';
import type { SystemTask, SystemTaskClass } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { DataSource, type EntityManager, type QueryRunner } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { availableParallelism, cpus, totalmem } from 'node:os';

import { ExecutionLedgerModule } from '@n8n/backend-module-execution-ledger/module';
import {
	ExecutionLedgerParkedReplayService,
	foldLedgerBatch,
} from '@n8n/backend-module-execution-ledger/testing';
import { InsightsConfig } from '@n8n/backend-module-insights/config';
import { compactInsights, createMetadata } from '@n8n/backend-module-insights/testing';
import { packagedModules } from '@/modules/modules.manifest';
import { WorkflowStatisticsFoldStep } from '@/services/workflow-statistics.fold-step';

/**
 * From packages/cli, with Docker running:
 * N8N_USER_FOLDER="$(mktemp -d)" N8N_INSIGHTS_COMPACTION_BENCHMARK=1 pnpm test:postgres:integration:tc insights-compaction.benchmark --maxWorkers=1 --silent=false
 * Set N8N_INSIGHTS_COMPACTION_SMOKE=1 for a wiring check, not performance evidence.
 * Increase N8N_INSIGHTS_COMPACTION_ROUNDS (default 3) if the compactor has too few samples.
 * Use N8N_INSIGHTS_COMPACTION_BENCHMARK_CAP to reduce the batch without shrinking the workload.
 * To repeat one case, add e.g. TEST_IMAGE_POSTGRES=postgres:16 and -t '5000 replay'.
 * The report uses milliseconds and ledger rows per second. No timing threshold runs in CI.
 */
const enabled =
	process.env.N8N_INSIGHTS_COMPACTION_BENCHMARK === '1' && process.env.DB_TYPE === 'postgresdb';
const smoke = process.env.N8N_INSIGHTS_COMPACTION_SMOKE === '1';
const rounds = smoke ? 1 : Number(process.env.N8N_INSIGHTS_COMPACTION_ROUNDS ?? 3);
const cap = Number(process.env.N8N_INSIGHTS_COMPACTION_BENCHMARK_CAP ?? 5000);
const batches = smoke ? 2 : 100;
const ticks = smoke ? 1 : 12;
const tickMs = 5000;
const claimSize = 5000;
const workflows = 500;
const poolSize = 8;
const workloads = ['recent', 'one-late', 'many-late', 'replay'] as const;
type Workload = (typeof workloads)[number];
type Lane = 'live' | 'compact' | 'replay';
type Order = 'compact-first' | 'writer-first';
const now = () => performance.now();
const report = (data: object) => {
	// eslint-disable-next-line no-console
	console.log('[insights-compaction]', JSON.stringify(data));
};

function distribution(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const n = sorted.length;
	const at = (q: number) => sorted[Math.ceil(q * n) - 1];
	return {
		n,
		max: sorted.at(-1),
		p50: at(0.5),
		p95: n >= 20 ? at(0.95) : undefined,
		p99: n >= 300 ? at(0.99) : undefined,
	};
}

const lane = new AsyncLocalStorage<Lane>();
let db: DataSource;
let config: InsightsConfig;
let foldTask: SystemTask;
let projectId: string;
let observer: EntityManager;
let runners: Record<Lane, QueryRunner>;
let pids: Record<Lane, number>;
const hour = 3600_000;
const recent = new Date(Math.floor(Date.now() / hour) * hour);

// The testcontainers setup sets the prefix and search path. Use only its disposable clone.
// Each key has four source rows. Offset the oldest hour so even the largest replay
// ends 100 days ago and all hours are too new for weekly compaction.
async function seed(workload: Workload, sourceRows: number, liveRows: number, parked: number) {
	const keys = sourceRows / 4;
	const oldest = new Date(recent.getTime() - (2400 + Math.ceil(keys / workflows)) * hour);
	await db.query(`TRUNCATE test_insights_by_period, test_workflow_statistics, test_execution_limit_usage,
		test_execution_limit_instance_usage, test_execution_ledger, test_execution_ledger_parked RESTART IDENTITY`);
	await db.query(
		`INSERT INTO test_insights_by_period ("metaId", type, "periodUnit", "periodStart", value)
		SELECT 1 + i % $1, t, 0, $2::timestamptz + (i / $1) * interval '1 hour', 10
		FROM generate_series(0, $3::int - 1) i CROSS JOIN unnest(ARRAY[0,1,2,4]) t`,
		[workflows, oldest, keys],
	);
	if (parked) {
		await db.query(
			`INSERT INTO test_execution_ledger_parked
			("ledgerId", step, error, "parkedAt", "executionId", "occurredAt", "entityType", "entityName", "entityId", "projectId",
			 mode, source, event, outcome, "blockedBy", "runtimeMs", "timeSavedMin", origin, "eventId")
			SELECT i + 1, 'insights', 'fixture', now(), i::text, $1::timestamptz + (k / $2) * interval '1 hour',
			 'workflow', "workflowName", "workflowId", "projectId", 'trigger', 'none', 'ended', 'success', 'none', 17, 2, 'v1', gen_random_uuid()
			FROM (SELECT i, (i * 997) % $3 AS k FROM generate_series(0, $4::int - 1) i) events
			JOIN test_insights_metadata ON "metaId" = 1 + k % $2`,
			[oldest, workflows, keys, parked],
		);
	}
	if (liveRows) await insertLive(workload, liveRows / 2, oldest, keys);
	// Capture the inputs before either queue drains. Replay contributes to Insights only.
	return await db.query<{ id: string; live: number; replay: number; base: number }[]>(`
		SELECT "workflowId" AS id, coalesce(l.n,0) AS live, coalesce(r.n,0) AS replay, coalesce(b.n,0) AS base
		FROM test_insights_metadata m
		LEFT JOIN (SELECT "entityId", count(*)::int n FROM test_execution_ledger WHERE event = 'ended' GROUP BY 1) l ON l."entityId" = m."workflowId"
		LEFT JOIN (SELECT "entityId", count(*)::int n FROM test_execution_ledger_parked GROUP BY 1) r ON r."entityId" = m."workflowId"
		LEFT JOIN (SELECT "metaId", sum(value)::int n FROM test_insights_by_period WHERE type = 2 GROUP BY 1) b USING ("metaId")
		ORDER BY "workflowId"`);
}

// Keep each start and end together. One late run touches one hot hour; the stride
// spreads many late runs across the compactor's entire source, not just its first page.
async function insertLive(
	workload: Workload,
	runs: number,
	oldest = recent,
	keys = workflows,
	wave = 0,
) {
	await db.query(
		`INSERT INTO test_execution_ledger
		("executionId", "occurredAt", "entityType", "entityName", "entityId", "projectId", mode, event, outcome, "runtimeMs", "timeSavedMin", origin, "eventId")
		SELECT $7::text || ':' || i, CASE WHEN late THEN $1::timestamptz + (k / $2) * interval '1 hour' ELSE $3::timestamptz END,
		 'workflow', "workflowName", "workflowId", "projectId", 'trigger', event, outcome, runtime, saved, 'v1', gen_random_uuid()
		FROM (SELECT i, CASE WHEN $5 = 'one-late' THEN 0 ELSE (i * 997) % $4 END AS k, $5 = 'many-late' OR ($5 = 'one-late' AND i % ${claimSize / 2} = 0) AS late
		 FROM generate_series(0, $6::int - 1) i) events
		JOIN test_insights_metadata ON "metaId" = 1 + CASE WHEN late THEN k % $2 ELSE i % $2 END
		CROSS JOIN (VALUES ('started','none',0,0), ('ended','success',17,2)) facts(event,outcome,runtime,saved)
		ORDER BY i, event DESC`,
		[oldest, workflows, recent, keys, workload, runs, wave],
	);
}

async function reconcile(inputs: Awaited<ReturnType<typeof seed>>, waves: number) {
	// Drain without pauses outside the sample. A skipped hour must now be daily.
	config.compactionBatchDelayMilliseconds = 0;
	await compactInsights(new AbortController().signal);
	const [queues] = await observer.query<{ pending: number; parked: number; unexpected: number }[]>(`SELECT
		(SELECT count(*)::int FROM test_execution_ledger) AS pending,
		(SELECT count(*)::int FROM test_execution_ledger_parked) AS parked,
		(SELECT count(*)::int FROM test_insights_by_period WHERE "periodUnit" NOT IN (0,1)
		 OR ("periodUnit" = 0 AND "periodStart" < now() - interval '90 days')) AS unexpected`);
	report({ afterDrain: queues });
	expect(queues).toEqual({ pending: 0, parked: 0, unexpected: 0 });
	const expected = inputs.map(({ id, live, replay, base }) => ({
		id,
		count: live + waves,
		events: live + waves + replay,
		base,
	}));
	const actual = await observer.query(`SELECT "workflowId" AS id, type, sum(value)::int AS total
		FROM test_insights_by_period JOIN test_insights_metadata USING ("metaId") GROUP BY 1,2 ORDER BY 1,2`);
	expect(actual).toEqual(
		expected.flatMap(({ id, events, base }) =>
			base || events
				? [
						[0, 2],
						[1, 17],
						[2, 1],
						[4, 1],
					].map(([type, value]) => ({ id, type, total: base + events * value }))
				: [],
		),
	);
	const stats = await observer.query(
		'SELECT "workflowId" AS id, name, count::int, "rootCount"::int FROM test_workflow_statistics ORDER BY 1',
	);
	expect(stats).toEqual(
		expected
			.filter(({ count }) => count)
			.map(({ id, count }) => ({
				id,
				name: StatisticsNames.productionSuccess,
				count,
				rootCount: count,
			})),
	);
	const total = expected.reduce((sum, item) => sum + item.count, 0);
	const usage = await observer.query(
		`SELECT "projectId", "entityType", sum("startedCount")::int AS started, sum("blockedCount")::int AS blocked
		 FROM test_execution_limit_usage GROUP BY 1,2
		 UNION ALL SELECT NULL, "entityType", sum("startedCount")::int, sum("blockedCount")::int
		 FROM test_execution_limit_instance_usage GROUP BY 2 ORDER BY 1 NULLS LAST`,
	);
	expect(usage).toEqual(
		total
			? [projectId, null].map((id) => ({
					projectId: id,
					entityType: 'workflow',
					started: total,
					blocked: 0,
				}))
			: [],
	);
}

type Sample = { commit: number; hold: number; blocked: boolean };
function measurements() {
	return {
		live: [] as Sample[],
		replay: [] as Sample[],
		compact: [] as number[],
		busy: 0,
		retries: 0,
		deadlocks: 0,
		timeouts: 0,
		copied: 0,
		sourceReads: 0,
		active: false,
		probe: Promise.resolve(),
		errors: [] as unknown[],
	};
}
type Measurements = ReturnType<typeof measurements>;

// The control and candidate run the same transactions on the same four sessions.
// Bind only the outer transaction. The services still take their real advisory locks,
// issue their own SQL, commit and run their normal after-commit work.
function pinTransactions() {
	const manager = db.manager;
	const original = manager.transaction.bind(manager);
	const route = async (run: (tx: EntityManager) => Promise<unknown>) => {
		const current = lane.getStore();
		return current ? await runners[current].manager.transaction(run) : await original(run);
	};
	return vi.spyOn(manager, 'transaction').mockImplementation(route as typeof manager.transaction);
}

// Hold the compactor until Postgres confirms the writer is waiting, or reverse the order.
// These trials prove overlap. Only the unforced trials measure latency.
function rendezvous(order: Order) {
	const read = createDeferredPromise();
	const write = createDeferredPromise();
	const copied = createDeferredPromise();
	const release = () => {
		read.resolve();
		write.resolve();
		copied.resolve();
	};
	let timedOut = false;
	const timeout = setTimeout(() => {
		timedOut = true;
		release();
	}, 10_000);
	return {
		timedOut: () => timedOut,
		beforeRead: async () => {
			if (order === 'writer-first') {
				read.resolve();
				await write.promise;
			}
		},
		afterRead: async () => {
			copied.resolve();
			read.resolve();
			await write.promise;
		},
		beforeWrite: read.promise,
		blocked: () => write.resolve(),
		written: async () => {
			if (order !== 'writer-first') return;
			write.resolve();
			// Keep the writer's locks until the compactor has selected its rows.
			await copied.promise;
		},
		close: () => {
			clearTimeout(timeout);
			release();
		},
	};
}

async function sampleBlockers(writer: number, sample: Sample, done: () => boolean) {
	do {
		const [row] = await observer.query<{ blocked: boolean }[]>(
			'SELECT $1 = ANY(pg_blocking_pids($2)) AS blocked',
			[pids.compact, writer],
		);
		if (row.blocked) sample.blocked = true;
	} while (!sample.blocked && !done());
}

function instrument(role: Lane, m: Measurements, gate?: ReturnType<typeof rendezvous>) {
	const runner = runners[role];
	const original = runner.query;
	const query = original.bind(runner);
	let start = 0;
	let acquired = 0;
	let upsert = false;
	let hourly = false;
	let rows = 0;
	let sample: Sample;
	const measured = async (sql: string, params?: unknown[], structured?: true) => {
		if (sql === 'START TRANSACTION') {
			start = now();
			acquired = rows = 0;
			upsert = false;
			hourly = false;
			sample = { commit: 0, hold: 0, blocked: false };
		}
		const source =
			role === 'compact' &&
			sql.includes('CREATE TEMPORARY TABLE') &&
			sql.includes('insights_by_period') &&
			/"periodUnit"\s*=\s*0/.test(sql);
		const write = role !== 'compact' && /INSERT INTO\s+[^\s(]*insights_by_period/i.test(sql);
		if (source) {
			if (gate) await gate.beforeRead();
			m.active = true;
		}
		if (write && gate?.beforeWrite) await gate.beforeWrite;
		if (write) upsert = true;
		let done = false;
		let result: unknown;
		try {
			const request = structured ? query(sql, params, true) : query(sql, params);
			if (write && m.active && !sample.blocked) {
				const current = sample;
				m.probe = m.probe
					.then(async () => {
						if (!done) await sampleBlockers(pids[role], current, () => done);
						if (current.blocked) gate?.blocked();
					})
					.catch((error: unknown) => {
						m.errors.push(error);
					});
			}
			result = await request;
		} catch (error) {
			const code = (error as { code?: string }).code;
			if (code === '40P01') m.deadlocks++;
			if (code === '55P03' || code === '57014') m.timeouts++;
			throw error;
		} finally {
			done = true;
		}
		if (write && gate) await gate.written();
		if (source) {
			hourly = true;
			m.sourceReads++;
			if (gate) await gate.afterRead();
		}
		if (sql.includes('pg_try_advisory_xact_lock')) {
			if ((result as { pg_try_advisory_xact_lock: boolean }[])[0].pg_try_advisory_xact_lock)
				acquired = now();
			else m.busy++;
		}
		if (sql.includes('pg_advisory_xact_lock')) acquired = now();
		if (sql.startsWith('ROLLBACK TO SAVEPOINT')) m.retries++;
		if (hourly && sql.includes('rowsInBatch'))
			rows = Number((result as { rowsInBatch: string }[])[0].rowsInBatch);
		if (sql === 'COMMIT') {
			const committed = now();
			if (role === 'compact') {
				m.active = false;
				if (rows) {
					m.compact.push(committed - start);
					m.copied += rows;
				}
			} else if (upsert) {
				if (!acquired) throw new Error('Missing advisory lock sample');
				sample.commit = committed - start;
				sample.hold = committed - acquired;
				m[role].push(sample);
			}
		}
		return result;
	};
	runner.query = measured as QueryRunner['query'];
	return () => {
		runner.query = original;
	};
}

// Insert a wave before each absolute tick. Every workflow, including the marker,
// has one new run. A lock skip leaves the wave pending until the next real tick.
async function liveDuringReplay(m: Measurements, start: number) {
	const inserted: number[] = [];
	const visibility: number[] = [];
	const backlog: number[] = [];
	const tickStartMs: number[] = [];
	let visible = 0;
	let skipped = 0;
	let oldestMs = 0;
	for (let i = 1; i <= ticks || visible < ticks; i++) {
		if (i > ticks + 12) throw new Error('The live backlog did not drain');
		const due = start + i * tickMs;
		if (i <= ticks) {
			await sleep(Math.max(0, due - now() - 250));
			await insertLive('recent', workflows, recent, workflows, i);
			inserted.push(now());
		}
		await sleep(Math.max(0, due - now()));
		tickStartMs.push(now() - start);
		const busy = m.busy;
		await lane.run('live', async () => await foldTask.run(new AbortController().signal));
		const [row] = await observer.query<{ marker: number; usage: number; pending: number }[]>(
			`SELECT
			 (SELECT coalesce(sum("rootCount"),0)::int FROM test_workflow_statistics WHERE "workflowId" =
			  (SELECT "workflowId" FROM test_insights_metadata WHERE "metaId" = 1)) AS marker,
			 (SELECT coalesce(sum("startedCount"),0)::int FROM test_execution_limit_usage WHERE "projectId" = $1) AS usage,
			 (SELECT count(*)::int FROM test_execution_ledger) AS pending`,
			[projectId],
		);
		const observed = now();
		if (row.pending && busy !== m.busy) skipped++;
		if (visible < inserted.length) oldestMs = Math.max(oldestMs, observed - inserted[visible]);
		while (
			visible < inserted.length &&
			row.marker > visible &&
			row.usage >= (visible + 1) * workflows
		) {
			visibility.push(observed - inserted[visible++]);
		}
		backlog.push(row.pending);
	}
	return {
		visibility,
		arrivalMs: inserted.map((time) => time - start),
		tickStartMs,
		skipped,
		oldestMs,
		backlog,
		drainMs: now() - start - ticks * tickMs,
		liveRowsPerSecond: (2 * workflows * ticks * 1000) / (now() - start),
	};
}

async function replayParked(parked: number) {
	const start = now();
	const result = await lane.run(
		'replay',
		async () => await Container.get(ExecutionLedgerParkedReplayService).replay('insights'),
	);
	const replayRowsPerSecond = (parked * 1000) / (now() - start);
	expect(result.replayed).toBe(parked);
	expect(result.unreadableSkipped).toBe(0);
	return replayRowsPerSecond;
}

async function runTrial(
	workload: Workload,
	candidate: boolean,
	mode: 'warm' | 'unforced' | Order,
	fixtureSize = config.compactionBatchSize,
) {
	const controlled = mode === 'compact-first' || mode === 'writer-first';
	const traffic = workload === 'replay' && mode === 'unforced';
	const claims = mode === 'unforced' ? batches : 1;
	const parked = workload === 'replay' ? (traffic ? ticks * 20_000 : 1000) : 0;
	const sourceBatches = traffic ? ticks * 50 : claims;
	const inputs = await seed(
		workload,
		fixtureSize * sourceBatches,
		parked ? 0 : claims * claimSize,
		parked,
	);
	config.compactionMaxBatchesPerRun = controlled ? 2 : 0;
	config.compactionBatchDelayMilliseconds = 100;
	const m = measurements();
	const gate = controlled && candidate ? rendezvous(mode) : undefined;
	const restore = [
		instrument('live', m, gate),
		instrument('replay', m, gate),
		instrument('compact', m, gate),
	];
	const stop = new AbortController();
	const start = now();
	let compactionMs = 0;
	const compactor = candidate
		? lane
				.run('compact', async () => await compactInsights(stop.signal))
				.finally(() => {
					compactionMs = now() - start;
				})
				.catch((error: unknown) => {
					m.errors.push(error);
					gate?.close();
				})
		: Promise.resolve();
	let replayRowsPerSecond: number | undefined;
	let live: Awaited<ReturnType<typeof liveDuringReplay>> | undefined;
	let drainMs = 0;
	try {
		if (parked) {
			const [replay, trafficResult] = await Promise.allSettled([
				replayParked(parked),
				traffic ? liveDuringReplay(m, start) : undefined,
			]);
			if (replay.status === 'rejected') throw replay.reason;
			if (trafficResult.status === 'rejected') throw trafficResult.reason;
			replayRowsPerSecond = replay.value;
			live = trafficResult.value;
		} else {
			// No arrivals or idle ticks: this measures drain capacity under fixed backlog.
			for (let i = 0; i < claims; i++) {
				const claimed = await lane.run('live', foldLedgerBatch);
				if (claimed !== claimSize) throw new Error('Expected a full live claim, got ' + claimed);
			}
			drainMs = now() - start;
		}
	} finally {
		stop.abort();
		gate?.close();
		await compactor;
		await m.probe;
		for (const reset of restore) reset();
		config.compactionMaxBatchesPerRun = 0;
		report({
			size: config.compactionBatchSize,
			workload,
			candidate,
			mode,
			sourceBatches,
			parked,
			retries: m.retries,
			deadlocks: m.deadlocks,
			timeouts: m.timeouts,
			busy: m.busy,
			live,
			replayRowsPerSecond,
		});
	}
	if (m.errors.length) throw m.errors[0];
	const { retries, deadlocks, timeouts } = m;
	expect({ retries, deadlocks, timeouts }).toEqual({ retries: 0, deadlocks: 0, timeouts: 0 });
	if (!parked) expect(m.live).toHaveLength(claims);
	else expect(m.replay).toHaveLength(parked / 1000);
	if (candidate) expect(m.sourceReads).toBeGreaterThan(0);
	if (gate) expect(gate.timedOut()).toBe(false);
	if (candidate && mode !== 'writer-first') expect(m.compact.length).toBeGreaterThan(0);
	await reconcile(inputs, traffic ? ticks : 0);
	return {
		live: m.live,
		replay: m.replay,
		compact: m.compact,
		copied: m.copied,
		compactionMs,
		drainMs,
		traffic: live,
	};
}

type Trial = Awaited<ReturnType<typeof runTrial>>;
function summarize(trials: Trial[]) {
	const writer = (role: 'live' | 'replay') => {
		const samples = trials.flatMap((trial) => trial[role]);
		const confirmed = samples.filter((sample) => sample.blocked);
		return {
			commit: distribution(samples.map((s) => s.commit)),
			hold: distribution(samples.map((s) => s.hold)),
			confirmedCommit: distribution(confirmed.map((s) => s.commit)),
			unconfirmed: samples.length - confirmed.length,
		};
	};
	const drainMs = trials.reduce((sum, trial) => sum + trial.drainMs, 0);
	const compactedSourceRows = trials.reduce((sum, trial) => sum + trial.copied, 0);
	const compactionMs = trials.reduce((sum, trial) => sum + trial.compactionMs, 0);
	return {
		live: writer('live'),
		replay: writer('replay'),
		compact: distribution(trials.flatMap((t) => t.compact)),
		compactedSourceRows,
		compactionMs,
		compactionRowsPerSecond: compactionMs ? (compactedSourceRows * 1000) / compactionMs : undefined,
		marker: distribution(trials.flatMap((t) => t.traffic?.visibility ?? [])),
		drainRowsPerSecond: drainMs
			? (claimSize * batches * trials.length * 1000) / drainMs
			: undefined,
	};
}

async function benchmark(workload: Workload, size: number) {
	config.compactionBatchSize = Math.min(size, cap);
	const controls: Trial[] = [];
	const candidates: Trial[] = [];
	await runTrial(workload, true, 'warm');
	for (let round = 0; round < rounds; round++) {
		if (workload !== 'recent') {
			const orders: Order[] =
				workload === 'many-late' ? ['compact-first', 'writer-first'] : ['compact-first'];
			for (const order of orders) {
				// The writer waits at a barrier in this order. Only report skipped rows, not latency.
				if (order === 'writer-first') {
					const trial = await runTrial(workload, true, order);
					const skippedRows = config.compactionBatchSize - trial.copied;
					report({ size, workload, order, round, skippedRows });
					expect(skippedRows).toBeGreaterThan(0);
					continue;
				}
				const candidate = await runTrial(workload, true, order);
				const role = workload === 'replay' ? 'replay' : 'live';
				const [sample] = candidate[role];
				report({ size, workload, order, round, confirmedWait: sample.blocked });
				expect(sample.blocked).toBe(true);
			}
		}
		for (const candidate of [round % 2 === 1, round % 2 === 0]) {
			const trial = await runTrial(workload, candidate, 'unforced', size);
			(candidate ? candidates : controls).push(trial);
			report({ size, workload, round, candidate, ...summarize([trial]) });
		}
	}
	const control = summarize(controls);
	const candidate = summarize(candidates);
	const delta =
		workload === 'replay'
			? undefined
			: distribution(
					candidates.flatMap((trial, i) =>
						trial.live.map((sample, j) => sample.commit - controls[i].live[j].commit),
					),
				);
	report({
		size,
		workload,
		control,
		candidate,
		pairedLiveCommitDelta: delta,
		pairedMarkerDelta:
			workload === 'replay'
				? distribution(
						candidates.flatMap((trial, i) => {
							const baseline = controls[i].traffic?.visibility ?? [];
							return trial.traffic?.visibility.map((delay, j) => delay - baseline[j]) ?? [];
						}),
					)
				: undefined,
		effectiveBatchSize: config.compactionBatchSize,
		drainRatio:
			control.drainRowsPerSecond && candidate.drainRowsPerSecond
				? candidate.drainRowsPerSecond / control.drainRowsPerSecond
				: undefined,
	});
}

describe.runIf(enabled)('Insights compaction and ledger contention', () => {
	const sessions: QueryRunner[] = [];
	beforeAll(async () => {
		expect(Number.isSafeInteger(cap) && cap >= 4 && cap % 4 === 0).toBe(true);
		expect(Number.isSafeInteger(rounds) && rounds >= (smoke ? 1 : 3)).toBe(true);
		expect(process.env.N8N_TEST_TEMPLATE_DB).toMatch(/^n8n_test_template_/);
		const database = Container.get(DatabaseConfig);
		expect(database.tablePrefix).toBe('test_');
		database.postgresdb.poolSize = poolSize;
		vi.stubEnv('N8N_INSIGHTS_USE_EXECUTION_LEDGER', 'true');
		config = Container.get(InsightsConfig);
		config.compactionHourlyToDailyThresholdDays = 90;
		config.compactionDailyToWeeklyThresholdDays = 180;
		config.compactionMaxRuntimeSeconds = 0;
		await testModules.loadModules(
			['execution-ledger', 'execution-limits', 'insights'],
			packagedModules,
		);
		await testDb.init();
		db = Container.get(DataSource);
		const registry = Container.get(FoldStepRegistry);
		registry.register(Container.get(WorkflowStatisticsFoldStep));
		await Container.get(ModuleRegistry).registerFoldSteps();
		expect(
			registry
				.getAll()
				.map(({ name }) => name)
				.sort(),
		).toEqual(['execution_limit_usage', 'insights', 'workflow_statistics']);
		const tasks: SystemTaskClass[] = await new ExecutionLedgerModule().systemTasks();
		const task = tasks
			.map((Task) => Container.get(Task))
			.find((t) => t.name === 'execution-ledger-fold');
		if (!task) throw new Error('Missing live fold task');
		foldTask = task;
		const session = () => {
			const runner = db.createQueryRunner();
			sessions.push(runner);
			return runner;
		};
		runners = { live: session(), replay: session(), compact: session() };
		observer = session().manager;
		const ids = await Promise.all(
			sessions.map(async (runner) => {
				const [row] = await runner.manager.query<{ pid: number }[]>(
					'SELECT pg_backend_pid() AS pid',
				);
				return row.pid;
			}),
		);
		expect(new Set(ids).size).toBe(4);
		pids = { live: ids[0], replay: ids[1], compact: ids[2] };
		const project = await createTeamProject('Bench');
		projectId = project.id;
		for (let i = 1; i <= workflows; i++) {
			const workflow = await createWorkflow({ name: 'Bench ' + i }, project);
			expect((await createMetadata(workflow)).metaId).toBe(i);
		}
		report({
			smoke,
			rounds,
			batches,
			ticks,
			tickMs,
			claimSize,
			workflows,
			rowsPerTick: workflows * 2,
			poolSize,
			pids,
			observer: ids[3],
			postgres: await db.query('SHOW server_version'),
			node: process.version,
			cpu: cpus()[0]?.model,
			cores: availableParallelism(),
			memory: totalmem(),
			commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
		});
	}, 120_000);

	afterAll(async () => {
		vi.unstubAllEnvs();
		await Promise.all(sessions.map(async (runner) => await runner.release()));
		await testDb.terminate();
	});

	for (const size of [500, 5000]) {
		for (const workload of workloads) {
			it(size + ' ' + workload, async () => {
				const routing = pinTransactions();
				try {
					await benchmark(workload, size);
				} finally {
					routing.mockRestore();
				}
			}, 3600_000);
		}
	}
});
