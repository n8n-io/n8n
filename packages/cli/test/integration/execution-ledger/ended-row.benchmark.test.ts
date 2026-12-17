import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import {
	ExecutionLedger,
	toEndedFactsFromRun,
	type ExecutionLedgerEndedFacts,
	type ExecutionLedgerWriter,
} from '@n8n/backend-services';
import { DatabaseConfig } from '@n8n/config';
import type { WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import { createEmptyRunExecutionData, createRunExecutionData } from 'n8n-workflow';
import type { IRun } from 'n8n-workflow';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';

import { claimAllLedgerRows } from '@n8n/backend-module-execution-ledger/testing';
import { ExecutionLedgerModule } from '@n8n/backend-module-execution-ledger/module';
import { ledgerEndedFactsForRun } from '@/execution-lifecycle/shared/shared-hook-functions';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { packagedModules } from '@/modules/modules.manifest';

import { admissionFor } from '@test/admission';
import { createSimpleWorkflowFixture } from '../shared/workflow-fixtures';

/**
 * Cost of the final save of a run, with the ledger `ended` row written in the status
 * transaction (now) versus after the status commit (before). Opt in with:
 *
 *   N8N_ENDED_ROW_BENCHMARK=1 pnpm --filter n8n test:sqlite ended-row.benchmark --silent=false
 *   N8N_ENDED_ROW_BENCHMARK=1 pnpm --filter n8n test:postgres:integration:tc ended-row.benchmark --silent=false
 *
 * Modes, each on the same seeded running executions:
 *   - in-tx:          this change. Status and data save, and the ended insert, in one
 *                     transaction, awaited before the run is done.
 *   - master:         master's behavior for the save hooks. The save commits, then
 *                     `ExecutionEndedHandler` starts the standalone ended insert and does not
 *                     await it (a crash between the two commits loses the row). The benchmark
 *                     awaits the background inserts at the end, so the wall time still pays
 *                     for all of them.
 *   - after-commit:   what master would be if the standalone ended insert were awaited:
 *                     two commits, same durability as `in-tx`.
 *   - no-ledger:      the save with the module off, as the floor.
 *
 * Knobs: N8N_ENDED_ROW_BENCH_RUNS (runs per mode and repetition),
 * N8N_ENDED_ROW_BENCH_CONCURRENCY, N8N_ENDED_ROW_BENCH_REPS, N8N_ENDED_ROW_BENCH_WARMUP,
 * N8N_ENDED_ROW_BENCH_OUT (JSONL file).
 * Every repetition runs all modes in a rotated order, so drift hits every mode alike.
 */
const runBenchmarks = process.env.N8N_ENDED_ROW_BENCHMARK === '1';

const envInt = (name: string, fallback: number): number => {
	const parsed = Number(process.env[name]);
	return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

const RUNS = envInt('N8N_ENDED_ROW_BENCH_RUNS', 200);
const CONCURRENCY = envInt('N8N_ENDED_ROW_BENCH_CONCURRENCY', 8);
const REPS = envInt('N8N_ENDED_ROW_BENCH_REPS', 3);
/** Runs discarded before timing a mode, so cold connections and caches do not decide the result. */
const WARMUP = envInt('N8N_ENDED_ROW_BENCH_WARMUP', 20);
const OUT_FILE = process.env.N8N_ENDED_ROW_BENCH_OUT;
const TEST_TIMEOUT_MS = 900_000;

const dialect = process.env.DB_TYPE === 'postgresdb' ? 'postgres' : 'sqlite';
const percentiles = (samples: number[]) => {
	const sorted = [...samples].sort((a, b) => a - b);
	const at = (p: number) =>
		sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
	return { p50: at(50), p95: at(95), p99: at(99) };
};
const ms = (n: number) => `${n.toFixed(2)}ms`;
const report = (title: string, lines: string[]) => {
	console.log(
		`\n  [ended-row · ${dialect}] ${title}\n${lines.map((l) => `    ${l}`).join('\n')}\n`,
	);
};

type Mode = 'in-tx' | 'after-commit' | 'master' | 'no-ledger';
const MODES: Mode[] = ['in-tx', 'after-commit', 'master', 'no-ledger'];

type ModeResult = {
	runs: number;
	concurrency: number;
	/** Wall time per run, from save start to its settled work; in `master` the save itself. */
	durationsMs: number[];
	/** Wall time until every background insert of the mode is done. */
	wallMs: number;
	endedRows: number;
};

type RunTiming = { durationsMs: number[]; pending: Promise<void>[] };

/** Medians across repetitions, so one slow batch does not decide the result. */
type Aggregated = { p50: number; p95: number; p99: number; wallMs: number };

describe.runIf(runBenchmarks)('execution ledger ended row benchmark', () => {
	let workflow: WorkflowEntity;
	let persistence: ExecutionPersistence;
	let ledger: ExecutionLedger;
	let ledgerWriter: ExecutionLedgerWriter;
	const reps = new Map<Mode, ModeResult[]>();
	const median = (values: number[]) => {
		const sorted = [...values].sort((a, b) => a - b);
		return sorted[Math.floor(sorted.length / 2)];
	};
	const aggregated = (mode: Mode): Aggregated | undefined => {
		const list = reps.get(mode);
		if (!list || list.length === 0) return undefined;
		const stats = list.map((result) => percentiles(result.durationsMs));
		return {
			p50: median(stats.map((s) => s.p50)),
			p95: median(stats.map((s) => s.p95)),
			p99: median(stats.map((s) => s.p99)),
			wallMs: median(list.map((r) => r.wallMs)),
		};
	};

	const createRunningExecution = async () =>
		await persistence.createForAdmittedRun(
			{
				workflowId: workflow.id,
				data: createEmptyRunExecutionData(),
				workflowData: workflow,
				mode: 'trigger',
				status: 'running',
				finished: false,
				startedAt: new Date(),
			},
			{ policyCleared: await admissionFor(workflow.id) },
		);

	const finishedRun = (): IRun => ({
		data: createRunExecutionData({ resultData: { runData: {} } }),
		mode: 'trigger',
		status: 'success',
		finished: true,
		startedAt: new Date(Date.now() - 1_000),
		stoppedAt: new Date(),
		storedAt: 'db',
	});

	const outcomeOf = (run: IRun) => ({
		status: run.status,
		// oxlint-disable-next-line typescript/no-deprecated
		finished: run.finished ?? false,
		stoppedAt: run.stoppedAt,
		data: run.data,
		workflowData: workflow,
	});

	/** Close to a standalone `recordEnded`: one insert outside any transaction. */
	const writeEndedStandalone = async (facts: ExecutionLedgerEndedFacts) => {
		await ledgerWriter.writeEnded(facts, {});
	};

	const runOne = async (mode: Mode, executionId: string, timing: RunTiming | undefined) => {
		const run = finishedRun();
		const conditions = { requireNotCanceled: true };

		if (mode === 'no-ledger') {
			const start = performance.now();
			await persistence.saveExecutionOutcome(executionId, outcomeOf(run), conditions);
			timing?.durationsMs.push(performance.now() - start);
			return;
		}

		if (mode === 'in-tx') {
			// As the save hook does: facts and owner project before the save, then one write.
			const start = performance.now();
			const ledgerEnded = await ledgerEndedFactsForRun({ executionId, workflow, run });
			await persistence.saveExecutionOutcome(executionId, outcomeOf(run), conditions, {
				ledgerEnded,
			});
			timing?.durationsMs.push(performance.now() - start);
			return;
		}

		// Master's paths: the save does not carry the ended row, so it commits first.
		if (mode === 'after-commit') {
			const ledgerEnded = toEndedFactsFromRun({ executionId, workflow, run });
			if (!ledgerEnded) throw new Error('the run has no ended facts');
			const start = performance.now();
			await persistence.saveExecutionOutcome(executionId, outcomeOf(run), conditions);
			await writeEndedStandalone(ledgerEnded);
			timing?.durationsMs.push(performance.now() - start);
			return;
		}

		const start = performance.now();
		await persistence.saveExecutionOutcome(executionId, outcomeOf(run), conditions);
		timing?.durationsMs.push(performance.now() - start);
		// Master's handler: facts and the standalone insert start after the commit,
		// and the run does not wait for them.
		const write = Promise.resolve().then(async () => {
			const ledgerEnded = toEndedFactsFromRun({ executionId, workflow, run });
			if (!ledgerEnded) throw new Error('the run has no ended facts');
			await writeEndedStandalone(ledgerEnded);
		});
		if (timing) timing.pending.push(write);
		else await write;
	};

	const runInBatches = async (mode: Mode, ids: string[], timing: RunTiming | undefined) => {
		for (let i = 0; i < ids.length; i += CONCURRENCY) {
			// oxlint-disable-next-line no-await-in-loop
			await Promise.all(
				ids.slice(i, i + CONCURRENCY).map(async (id) => {
					await runOne(mode, id, timing);
				}),
			);
		}
	};

	const measureMode = async (mode: Mode): Promise<ModeResult> => {
		const executionIds: string[] = [];
		for (let i = 0; i < WARMUP + RUNS; i++) executionIds.push(await createRunningExecution());
		// Empty the ledger, so only the ended rows this measurement writes stay.
		await claimAllLedgerRows();

		await runInBatches(mode, executionIds.slice(0, WARMUP), undefined);
		await claimAllLedgerRows();

		const durationsMs: number[] = [];
		const timing: RunTiming = { durationsMs, pending: [] };
		const wallStart = performance.now();
		await runInBatches(mode, executionIds.slice(WARMUP), timing);
		await Promise.all(timing.pending);
		const wallMs = performance.now() - wallStart;

		// The module-off run leaves no ended row. Every other mode writes one per run.
		const endedRows = (await claimAllLedgerRows()).filter((row) => row.event === 'ended').length;
		expect(endedRows).toBe(mode === 'no-ledger' ? 0 : RUNS);

		return { runs: RUNS, concurrency: CONCURRENCY, durationsMs, wallMs, endedRows };
	};

	beforeAll(async () => {
		await testModules.loadModules(['execution-ledger'], packagedModules);
		await testDb.init();
		await new ExecutionLedgerModule().init();
		persistence = Container.get(ExecutionPersistence);
		ledger = Container.get(ExecutionLedger);
		// The bound writer is private on the facade; the previous after-commit path called it directly.
		ledgerWriter = (ledger as unknown as { writer: ExecutionLedgerWriter }).writer;
		expect(ledgerWriter).toBeDefined();

		const project = await createTeamProject('Ledger project');
		workflow = await createWorkflow(
			{ name: 'Ledger workflow', ...createSimpleWorkflowFixture(), settings: {} },
			project,
		);

		const database = Container.get(DatabaseConfig);
		report('setup', [
			`runs per mode: ${RUNS}, concurrency: ${CONCURRENCY}`,
			`pool size: ${dialect === 'postgres' ? database.postgresdb.poolSize : 'sqlite'}`,
			`ledger module: ${ledger.isEnabled ? 'on' : 'off'}`,
		]);
	}, TEST_TIMEOUT_MS);

	afterAll(async () => {
		if (OUT_FILE) {
			mkdirSync(dirname(OUT_FILE), { recursive: true });
			for (const mode of MODES) {
				const result = aggregated(mode);
				const last = reps.get(mode)?.at(-1);
				if (!result || !last) continue;
				appendFileSync(
					OUT_FILE,
					JSON.stringify({
						recordedAt: new Date().toISOString(),
						dialect,
						mode,
						runs: last.runs * REPS,
						concurrency: last.concurrency,
						repetitions: REPS,
						p50: Math.round(result.p50 * 100) / 100,
						p95: Math.round(result.p95 * 100) / 100,
						p99: Math.round(result.p99 * 100) / 100,
						wallMs: Math.round(result.wallMs),
						runsPerSecond: Math.round((last.runs / result.wallMs) * 10_000) / 10,
						endedRows: last.endedRows,
					}) + '\n',
				);
			}
		}
		await testDb.terminate();
	}, TEST_TIMEOUT_MS);

	test(
		'measures the final save with the ended row in and after the status transaction',
		async () => {
			for (let rep = 0; rep < REPS; rep++) {
				const order = MODES.map((_, index) => MODES[(index + rep) % MODES.length]);
				for (const mode of order) {
					let result: ModeResult;
					if (mode === 'no-ledger') {
						const spy = vi.spyOn(ledger, 'isEnabled', 'get').mockReturnValue(false);
						try {
							// oxlint-disable-next-line no-await-in-loop
							result = await measureMode(mode);
						} finally {
							spy.mockRestore();
						}
					} else {
						// oxlint-disable-next-line no-await-in-loop
						result = await measureMode(mode);
					}
					reps.set(mode, [...(reps.get(mode) ?? []), result]);
				}
			}

			for (const mode of MODES) {
				const result = aggregated(mode);
				const last = reps.get(mode)?.at(-1);
				if (!result || !last) continue;
				report(mode, [
					`median over ${REPS} reps of ${last.runs} runs at concurrency ${last.concurrency}`,
					`p50 ${ms(result.p50)}  p95 ${ms(result.p95)}  p99 ${ms(result.p99)}`,
					`wall ${ms(result.wallMs)}  runs/s ${((last.runs / result.wallMs) * 1000).toFixed(1)}  ended rows ${last.endedRows}`,
				]);
			}

			const inTx = aggregated('in-tx');
			const pct = (now: number, base: number) => `${(((now - base) / base) * 100).toFixed(1)}%`;
			const compareWith = (title: string, baseMode: Mode) => {
				const base = aggregated(baseMode);
				if (!base || !inTx) return;
				report(title, [
					`p50 ${ms(inTx.p50)} vs ${ms(base.p50)} (${pct(inTx.p50, base.p50)})`,
					`p95 ${ms(inTx.p95)} vs ${ms(base.p95)} (${pct(inTx.p95, base.p95)})`,
					`wall ${ms(inTx.wallMs)} vs ${ms(base.wallMs)} (${pct(inTx.wallMs, base.wallMs)})`,
				]);
			};
			compareWith('comparison (in-tx vs master, the shipped hook path)', 'master');
			compareWith('comparison (in-tx vs after-commit, awaited standalone row)', 'after-commit');

			const noLedger = aggregated('no-ledger');
			if (noLedger && inTx) {
				report('ledger cost (in-tx vs no-ledger)', [
					`p50 ${ms(inTx.p50)} vs ${ms(noLedger.p50)} (${ms(inTx.p50 - noLedger.p50)})`,
					`p95 ${ms(inTx.p95)} vs ${ms(noLedger.p95)} (${ms(inTx.p95 - noLedger.p95)})`,
				]);
			}
		},
		TEST_TIMEOUT_MS,
	);
});
