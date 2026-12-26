import { ModuleRegistry } from '@n8n/backend-common';
import { ExecutionLedger, toEndedFactsFromRun } from '@n8n/backend-services';
import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { OperationContext, Project, WorkflowEntity } from '@n8n/db';
import {
	FoldStepRegistry,
	FoldTransactionLostError,
	LicenseMetricsRepository,
	StatisticsNames,
	TransactionRunner,
	WorkflowStatisticsRepository,
} from '@n8n/db';
import type { WorkflowExecuteAfterContext } from '@n8n/decorators';
import { Container } from '@n8n/di';
import assert from 'node:assert/strict';
import {
	createRunExecutionData,
	type WorkflowExecuteMode,
	type WorkflowExecutionSource,
} from 'n8n-workflow';

import { ExecutionLedgerModule } from '@n8n/backend-module-execution-ledger/module';
import { foldLedgerBatch } from '@n8n/backend-module-execution-ledger/testing';
import { InsightsConfig } from '@n8n/backend-module-insights/config';
import {
	compactInsights,
	getCompactedInsightsByWorkflow,
	getInsightsMetadataByWorkflow,
	initializeInsightsCollection,
} from '@n8n/backend-module-insights/testing';
import { packagedModules } from '@/modules/modules.manifest';
import { WorkflowStatisticsFoldStep } from '@/services/workflow-statistics.fold-step';

const firstHour = '2025-06-01T23:00:00.000Z';
const secondHour = '2025-06-02T00:00:00.000Z';

async function buckets(workflowId: string, ctx: OperationContext = {}) {
	const rows = await getCompactedInsightsByWorkflow(workflowId, ctx);
	return rows
		.map(({ metadata, periodStart, periodUnit, type, value }) => ({
			workflowId: metadata.workflowId,
			workflowName: metadata.workflowName,
			projectId: metadata.projectId,
			projectName: metadata.projectName,
			periodUnit,
			periodStart: periodStart.toISOString(),
			type,
			value: Number(value),
		}))
		.sort((a, b) => a.periodStart.localeCompare(b.periodStart) || a.type.localeCompare(b.type));
}

async function collectAndCompact(runs: WorkflowExecuteAfterContext[]) {
	const collector = initializeInsightsCollection();
	try {
		for (const run of runs) {
			// The collector timestamps the hook. The ledger stores the stop time.
			assert.ok(run.runData.stoppedAt);
			vi.setSystemTime(run.runData.stoppedAt);
			await collector.handleWorkflowExecuteAfter(run);
		}
		await collector.flushEvents();
	} finally {
		await collector.shutdown();
		collector.cancelScheduledFlushing();
	}
	await compactInsights(new AbortController().signal);
}

async function recordRuns(runs: WorkflowExecuteAfterContext[]) {
	const ledger = Container.get(ExecutionLedger);
	await Container.get(TransactionRunner).run({}, async (ctx) => {
		for (const { executionId, workflow, runData, source } of runs) {
			const facts = toEndedFactsFromRun({ executionId, workflow, run: runData, source });
			assert.ok(facts);
			await ledger.recordStarted({ ...facts, occurredAt: runData.startedAt }, ctx);
			await ledger.recordEndedInTransaction(facts, ctx);
		}
	});
}

async function licenseRoots() {
	const metrics = await Container.get(LicenseMetricsRepository).getLicenseRenewalMetrics();
	return metrics.productionRootExecutions;
}

describe('Insights execution ledger fold', () => {
	let project: Project;
	let workflow: WorkflowEntity;
	let loseTransaction: boolean;
	let pending: Awaited<ReturnType<typeof buckets>>;

	beforeAll(async () => {
		Container.get(GlobalConfig).database.postgresdb.poolSize = 1;
		const config = Container.get(InsightsConfig);
		config.useExecutionLedger = true;
		// Only compact raw rows. The fixed dates can be old enough for daily compaction.
		config.compactionMaxBatchesPerRun = 1;
		await testModules.loadModules(['insights', 'execution-ledger'], packagedModules);
		await testDb.init();

		const registry = Container.get(FoldStepRegistry);
		registry.register(Container.get(WorkflowStatisticsFoldStep));
		await Container.get(ModuleRegistry).registerFoldSteps();
		registry.register({
			name: 'test_transaction_loss',
			fold: async (_, ctx) => {
				if (!loseTransaction) return undefined;
				pending = await buckets(workflow.id, ctx);
				throw new FoldTransactionLostError('test', undefined, undefined);
			},
		});
		await new ExecutionLedgerModule().init();
	});

	beforeEach(async () => {
		loseTransaction = false;
		pending = [];
		await testDb.truncate([
			'ExecutionLedgerEntity',
			'ExecutionLedgerParkedEntity',
			'InsightsRaw',
			'InsightsByPeriod',
			'InsightsMetadata',
			'WorkflowStatistics',
			'WorkflowEntity',
			'Project',
		]);
		project = await createTeamProject('Automation');
		workflow = await createWorkflow(
			{ name: 'Import', settings: { timeSavedMode: 'dynamic' } },
			project,
		);
		vi.useFakeTimers({ toFake: ['Date'] });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	function run(
		executionId: string,
		mode: WorkflowExecuteMode,
		status: 'success' | 'error' | 'canceled',
		runtimeMs: number,
		options: {
			workflow?: WorkflowEntity;
			source?: WorkflowExecutionSource;
			end?: string;
			minutes?: number;
		} = {},
	): WorkflowExecuteAfterContext {
		const stoppedAt = new Date(options.end ?? '2025-06-01T23:58:12.345Z');
		return {
			type: 'workflowExecuteAfter',
			executionId,
			mode,
			workflow: options.workflow ?? workflow,
			source: options.source,
			newStaticData: {},
			executedInThisProcess: true,
			endedByThisSave: true,
			runData: {
				mode,
				status,
				startedAt: new Date(stoppedAt.getTime() - runtimeMs),
				stoppedAt,
				storedAt: 'db',
				nodeTimeSavedMinutes: options.minutes,
				data: createRunExecutionData({ resultData: { runData: {} } }),
			},
		};
	}

	it('matches raw hourly totals across batches and keeps error workflows non-billable', async () => {
		const owner = await createTeamProject('Support');
		const handler = await createWorkflow(
			{ name: 'Notify', settings: { timeSavedPerExecution: 8 } },
			owner,
		);
		const first = [
			run('1', 'trigger', 'success', 100, { minutes: 1.6 }),
			run('2', 'webhook', 'error', 300),
			run('3', 'error', 'success', 400, { workflow: handler }),
		];
		const second = [
			run('4', 'webhook', 'success', 200, { minutes: 1.6 }),
			run('5', 'trigger', 'success', 500, { end: '2025-06-02T00:00:00.123Z' }),
		];
		await collectAndCompact([...first, ...second]);
		const raw = await buckets(workflow.id);
		const rawHandler = await buckets(handler.id);
		const key = {
			workflowId: workflow.id,
			workflowName: 'Import',
			projectId: project.id,
			projectName: 'Automation',
			periodUnit: 'hour',
			periodStart: firstHour,
		};
		const next = { ...key, periodStart: secondHour };
		expect(raw).toEqual([
			{ ...key, type: 'billable', value: 3 },
			{ ...key, type: 'failure', value: 1 },
			{ ...key, type: 'runtime_ms', value: 600 },
			{ ...key, type: 'success', value: 2 },
			{ ...key, type: 'time_saved_min', value: 4 },
			{ ...next, type: 'billable', value: 1 },
			{ ...next, type: 'runtime_ms', value: 500 },
			{ ...next, type: 'success', value: 1 },
			{ ...next, type: 'time_saved_min', value: 0 },
		]);
		const handlerKey = {
			...key,
			workflowId: handler.id,
			workflowName: 'Notify',
			projectId: owner.id,
			projectName: 'Support',
		};
		expect(rawHandler).toEqual([
			{ ...handlerKey, type: 'runtime_ms', value: 400 },
			{ ...handlerKey, type: 'success', value: 1 },
		]);
		await testDb.truncate(['InsightsRaw', 'InsightsByPeriod', 'InsightsMetadata']);

		for (const batch of [first, second]) {
			await recordRuns(batch);
			expect(await foldLedgerBatch()).toBe(batch.length * 2);
		}
		expect(await buckets(workflow.id)).toEqual(raw);
		expect(await buckets(handler.id)).toEqual(rawHandler);
	});

	it('counts a blocked run as a failure but only the collector knows its elapsed time', async () => {
		const blocked = run('1', 'trigger', 'error', 321);
		blocked.runData.data.resultData.failedBeforeStart = 'policy';
		await collectAndCompact([blocked]);
		expect(await buckets(workflow.id)).toMatchObject([
			{ type: 'failure', value: 1 },
			{ type: 'runtime_ms', value: 321 },
		]);
		await testDb.truncate(['InsightsRaw', 'InsightsByPeriod', 'InsightsMetadata']);

		await recordRuns([blocked]);
		expect(await foldLedgerBatch()).toBe(2);
		expect(await buckets(workflow.id)).toMatchObject([
			{ type: 'failure', value: 1 },
			{ type: 'runtime_ms', value: 0 },
		]);
		expect(await licenseRoots()).toBe(0);
	});

	it('excludes manual, sub-workflow, canceled and Instance AI runs from both paths', async () => {
		const excluded = [
			run('1', 'manual', 'success', 100),
			run('2', 'integrated', 'success', 200),
			run('3', 'webhook', 'canceled', 300),
			run('4', 'trigger', 'success', 400, { source: 'instance_ai' }),
		];
		await collectAndCompact(excluded);
		expect(await buckets(workflow.id)).toEqual([]);
		expect(await getInsightsMetadataByWorkflow(workflow.id)).toBeNull();

		await recordRuns(excluded);
		expect(await foldLedgerBatch()).toBe(8);
		expect(await buckets(workflow.id)).toEqual([]);
		expect(await getInsightsMetadataByWorkflow(workflow.id)).toBeNull();
		expect(await Container.get(ExecutionLedger).getParkedRowCounts()).toMatchObject({
			_unreadable: 0,
			insights: 0,
		});
	});

	it('rolls back the claim, Insights and licence counters and counts the retry once', async () => {
		const ledger = Container.get(ExecutionLedger);
		const statistics = Container.get(WorkflowStatisticsRepository);
		const before = await licenseRoots();
		await recordRuns([
			run('1', 'trigger', 'success', 100, { minutes: 2 }),
			run('2', 'webhook', 'error', 200),
			run('3', 'error', 'success', 300),
		]);

		loseTransaction = true;
		await expect(foldLedgerBatch()).rejects.toThrow(FoldTransactionLostError);
		expect(await ledger.getBacklogStats()).toMatchObject({ rows: 6 });
		expect(await getInsightsMetadataByWorkflow(workflow.id)).toBeNull();
		expect(await buckets(workflow.id)).toEqual([]);
		expect(await statistics.findBy({ workflowId: workflow.id })).toEqual([]);
		expect(await licenseRoots()).toBe(before);

		loseTransaction = false;
		expect(await foldLedgerBatch()).toBe(6);
		expect(await foldLedgerBatch()).toBe(0);
		const delta = (await licenseRoots()) - before;
		expect(delta).toBe(2);
		expect(await statistics.findBy({ workflowId: workflow.id })).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: StatisticsNames.productionSuccess,
					count: 2,
					rootCount: 1,
				}),
				expect.objectContaining({ name: StatisticsNames.productionError, count: 1, rootCount: 1 }),
			]),
		);
		expect(pending).toMatchObject([
			{ type: 'billable', value: delta },
			{ type: 'failure', value: 1 },
			{ type: 'runtime_ms', value: 600 },
			{ type: 'success', value: 2 },
			{ type: 'time_saved_min', value: 2 },
		]);
		expect(await buckets(workflow.id)).toEqual(pending);
	});
});
