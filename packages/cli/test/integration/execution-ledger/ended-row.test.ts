import { createTeamProject, createWorkflow, testDb, testModules } from '@n8n/backend-test-utils';
import { ExecutionLedger, WorkflowProjectService } from '@n8n/backend-services';
import type { ExecutionLedgerRow, Project, WorkflowEntity } from '@n8n/db';
import { ExecutionRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { ExecutionStatus, IRun, WorkflowExecuteMode } from 'n8n-workflow';
import { createEmptyRunExecutionData, createRunExecutionData } from 'n8n-workflow';

import { claimAllLedgerRows } from '@n8n/backend-module-execution-ledger/testing';
import { ExecutionLedgerModule } from '@n8n/backend-module-execution-ledger/module';
import { MaxStalledCountError } from '@/errors/max-stalled-count.error';
import {
	getLifecycleHooksForRegularMain,
	getLifecycleHooksForScalingMain,
	getLifecycleHooksForScalingWorker,
} from '@/execution-lifecycle/execution-lifecycle-hooks';
import { ExecutionCancelService } from '@/executions/execution-cancel.service';
import { ExecutionCrashService } from '@/executions/execution-crash.service';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExecutionService } from '@/executions/execution.service';
import { packagedModules } from '@/modules/modules.manifest';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowRunner } from '@/workflow-runner';

import { admissionFor } from '@test/admission';
import { createSimpleWorkflowFixture } from '../shared/workflow-fixtures';

/** The ledger inserts commit with the status write, so the rows are there when the write returns. */
async function collectEndedRows(): Promise<ExecutionLedgerRow[]> {
	return (await claimAllLedgerRows()).filter((row) => row.event === 'ended');
}

describe('execution ledger ended rows', () => {
	let project: Project;
	let workflow: WorkflowEntity;

	beforeAll(async () => {
		await testModules.loadModules(['execution-ledger'], packagedModules);
		await testDb.init();
		await new ExecutionLedgerModule().init();
	});

	beforeEach(async () => {
		await testDb.truncate(['WorkflowStatistics', 'ExecutionEntity', 'WorkflowEntity', 'Project']);
		await claimAllLedgerRows();
		project = await createTeamProject('Ledger project');
		workflow = await createWorkflow(
			{ name: 'Ledger workflow', ...createSimpleWorkflowFixture(), settings: {} },
			project,
		);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	const createExecution = async (
		status: ExecutionStatus,
		mode: WorkflowExecuteMode = 'trigger',
		ofWorkflow: WorkflowEntity = workflow,
	) =>
		await Container.get(ExecutionPersistence).createForAdmittedRun(
			{
				workflowId: ofWorkflow.id,
				data: createEmptyRunExecutionData(),
				workflowData: ofWorkflow,
				mode,
				status,
				finished: false,
				...(status === 'new' ? {} : { startedAt: new Date() }),
			},
			{ policyCleared: await admissionFor(ofWorkflow.id) },
		);

	const createRunningExecution = async (
		mode: WorkflowExecuteMode = 'trigger',
		ofWorkflow: WorkflowEntity = workflow,
	) => await createExecution('running', mode, ofWorkflow);

	const statusOf = async (executionId: string) =>
		(await Container.get(ExecutionRepository).findOneBy({ id: executionId }))?.status;

	const finishedRun = (status: ExecutionStatus, mode: WorkflowExecuteMode = 'trigger'): IRun => ({
		data: createRunExecutionData({ resultData: { runData: {} } }),
		mode,
		status,
		finished: status === 'success',
		startedAt: new Date(Date.now() - 1_000),
		stoppedAt: new Date(),
		storedAt: 'db',
	});

	describe('exactly one row for each run', () => {
		it('writes one row when the after hooks run twice', async () => {
			const executionId = await createRunningExecution();
			const hooks = getLifecycleHooksForRegularMain(
				{ executionMode: 'trigger', workflowData: workflow },
				executionId,
			);

			await hooks.runHook('workflowExecuteAfter', [finishedRun('success'), {}]);
			await hooks.runHook('workflowExecuteAfter', [finishedRun('success'), {}]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				executionId,
				outcome: 'success',
				projectId: project.id,
				mode: 'trigger',
			});
		});

		it('writes one row in queue mode, from the worker only', async () => {
			const executionId = await createRunningExecution();
			const run = finishedRun('error');

			await getLifecycleHooksForScalingWorker(
				{ executionMode: 'trigger', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [run, {}]);
			await getLifecycleHooksForScalingMain(
				{ executionMode: 'trigger', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [run, {}]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'error' });
		});

		it('writes no second row for a late worker save after a crash sweep', async () => {
			const executionId = await createRunningExecution();

			await Container.get(ExecutionCrashService).markAsCrashed(executionId, 'queue-recovery');
			await getLifecycleHooksForScalingWorker(
				{ executionMode: 'trigger', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [finishedRun('success'), {}]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'crashed' });
		});

		it('writes one row for an unsaved manual run that a crash sweep reaches later', async () => {
			workflow.settings = { saveManualExecutions: false };
			const executionId = await createRunningExecution('manual');

			await getLifecycleHooksForRegularMain(
				{ executionMode: 'manual', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [finishedRun('success', 'manual'), {}]);
			await Container.get(ExecutionCrashService).markAsCrashed(executionId, 'queue-recovery');

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'success', mode: 'manual' });
		});

		it('writes one row for an unsaved manual run whose data is not kept', async () => {
			workflow.settings = { saveManualExecutions: false };
			const executionId = await createRunningExecution('manual');

			await getLifecycleHooksForRegularMain(
				{ executionMode: 'manual', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [finishedRun('success', 'manual'), {}]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				executionId,
				outcome: 'success',
				mode: 'manual',
				projectId: project.id,
			});
		});

		it('writes one row for a run that is not saved and is deleted in flight', async () => {
			workflow.settings = { saveDataSuccessExecution: 'none' };
			const executionId = await createRunningExecution();

			await getLifecycleHooksForRegularMain(
				{ executionMode: 'trigger', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [finishedRun('success'), {}]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				executionId,
				outcome: 'success',
				projectId: project.id,
			});
		});

		it('writes one blocked row for a run that failed before its first node', async () => {
			const executionId = await createRunningExecution();
			const run = finishedRun('error');
			run.data.resultData.failedBeforeStart = 'policy';

			await getLifecycleHooksForRegularMain(
				{ executionMode: 'trigger', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [run, {}]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				executionId,
				outcome: 'blocked',
				blockedBy: 'policy',
				runtimeMs: 0,
				timeSavedMin: 0,
			});
		});

		it('writes one row when a crash sweep races the final save of one run', async () => {
			const executionId = await createRunningExecution();

			await Promise.all([
				Container.get(ExecutionCrashService).markAsCrashed(executionId, 'queue-recovery'),
				getLifecycleHooksForRegularMain(
					{ executionMode: 'trigger', workflowData: workflow },
					executionId,
				).runHook('workflowExecuteAfter', [finishedRun('success'), {}]),
			]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0].executionId).toBe(executionId);
		});

		it('writes one row for each run when a crash sweep races the final saves', async () => {
			const executionIds = await Promise.all(
				Array.from({ length: 10 }, async () => await createRunningExecution()),
			);

			await Promise.all(
				executionIds.flatMap((executionId) => [
					Container.get(ExecutionCrashService).markAsCrashed(executionId, 'queue-recovery'),
					getLifecycleHooksForRegularMain(
						{ executionMode: 'trigger', workflowData: workflow },
						executionId,
					).runHook('workflowExecuteAfter', [finishedRun('success'), {}]),
				]),
			);

			const rows = await collectEndedRows();
			expect(rows.map((row) => row.executionId).sort()).toEqual([...executionIds].sort());
		});
	});

	describe('connection lost after the save committed', () => {
		it.each([
			{
				name: 'a saved run',
				mode: 'trigger' as const,
				settings: {},
				getHooks: getLifecycleHooksForRegularMain,
			},
			{
				name: 'a saved run on a worker',
				mode: 'trigger' as const,
				settings: {},
				getHooks: getLifecycleHooksForScalingWorker,
			},
			{
				name: 'an unsaved run that is deleted in flight',
				mode: 'trigger' as const,
				settings: { saveDataSuccessExecution: 'none' as const },
				getHooks: getLifecycleHooksForRegularMain,
			},
			{
				name: 'an unsaved manual run',
				mode: 'manual' as const,
				settings: { saveManualExecutions: false },
				getHooks: getLifecycleHooksForRegularMain,
			},
		])('writes one row when the save of $name is retried', async ({ mode, settings, getHooks }) => {
			workflow.settings = settings;
			const executionId = await createRunningExecution(mode);
			const repository = Container.get(ExecutionRepository);
			const runInTransaction = repository.runInTransaction.bind(repository);
			// The first transaction commits, but its reply does not arrive.
			const transactions = vi
				.spyOn(repository, 'runInTransaction')
				.mockImplementationOnce(async (ctx, fn) => {
					await runInTransaction(ctx, fn);
					throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
				});
			onTestFinished(() => {
				vi.restoreAllMocks();
			});

			await getHooks({ executionMode: mode, workflowData: workflow }, executionId).runHook(
				'workflowExecuteAfter',
				[finishedRun('success', mode), {}],
			);

			expect(transactions).toHaveBeenCalledTimes(2);
			const execution = await repository.findOne({
				where: { id: executionId },
				withDeleted: true,
			});
			expect(execution?.status).toBe('success');
			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'success', projectId: project.id });
		});
	});

	describe('ledger insert fails', () => {
		it('rolls the status update back and leaves no ended row', async () => {
			const executionId = await createRunningExecution();
			const ledger = Container.get(ExecutionLedger);
			const record = ledger.recordEndedInTransaction.bind(ledger);
			let seenExecutionId = '';
			vi.spyOn(ledger, 'recordEndedInTransaction').mockImplementation(async (facts, ctx) => {
				seenExecutionId = facts.executionId;
				await record(facts, ctx);
				throw new Error('ended insert failed');
			});
			onTestFinished(() => {
				vi.restoreAllMocks();
			});

			await expect(
				getLifecycleHooksForRegularMain(
					{ executionMode: 'trigger', workflowData: workflow },
					executionId,
				).runHook('workflowExecuteAfter', [finishedRun('success'), {}]),
			).rejects.toThrow('ended insert failed');

			expect(seenExecutionId).toBe(executionId);
			expect(await statusOf(executionId)).toBe('running');
			expect(await collectEndedRows()).toEqual([]);
		});

		it('ends an unsaved run from the main process when the worker save failed', async () => {
			workflow.settings = { saveDataSuccessExecution: 'none' };
			const executionId = await createRunningExecution();
			const run = finishedRun('success');
			vi.spyOn(Container.get(ExecutionLedger), 'recordEndedInTransaction').mockRejectedValueOnce(
				new Error('ended insert failed'),
			);
			onTestFinished(() => {
				vi.restoreAllMocks();
			});

			await expect(
				getLifecycleHooksForScalingWorker(
					{ executionMode: 'trigger', workflowData: workflow },
					executionId,
				).runHook('workflowExecuteAfter', [run, {}]),
			).rejects.toThrow('ended insert failed');
			expect(await statusOf(executionId)).toBe('running');

			await getLifecycleHooksForScalingMain(
				{ executionMode: 'trigger', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [run, {}]);

			const execution = await Container.get(ExecutionRepository).findOne({
				where: { id: executionId },
				withDeleted: true,
			});
			expect(execution).toMatchObject({ status: 'success', deletedAt: expect.any(Date) });
			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'success', projectId: project.id });
		});

		it('rolls back every row of a crash sweep when the batch ended insert fails', async () => {
			const executionIds = await Promise.all([createRunningExecution(), createRunningExecution()]);
			const ledger = Container.get(ExecutionLedger);
			const recordBatch = ledger.recordEndedBatchInTransaction.bind(ledger);
			vi.spyOn(ledger, 'recordEndedBatchInTransaction').mockImplementation(async (facts, ctx) => {
				await recordBatch(facts, ctx);
				throw new Error('crash batch insert failed');
			});
			onTestFinished(() => {
				vi.restoreAllMocks();
			});

			await expect(
				Container.get(ExecutionCrashService).markAsCrashed(executionIds, 'queue-recovery'),
			).rejects.toThrow('crash batch insert failed');

			for (const id of executionIds) {
				expect(await statusOf(id)).toBe('running');
			}
			expect(await collectEndedRows()).toEqual([]);
		});

		it('rolls back every row of a cancel sweep when the batch ended insert fails', async () => {
			const executionIds = await Promise.all([createRunningExecution(), createRunningExecution()]);
			const ledger = Container.get(ExecutionLedger);
			const recordBatch = ledger.recordEndedBatchInTransaction.bind(ledger);
			vi.spyOn(ledger, 'recordEndedBatchInTransaction').mockImplementation(async (facts, ctx) => {
				await recordBatch(facts, ctx);
				throw new Error('cancel batch insert failed');
			});
			onTestFinished(() => {
				vi.restoreAllMocks();
			});

			await expect(
				Container.get(ExecutionCancelService).markAsCanceled(executionIds),
			).rejects.toThrow('cancel batch insert failed');

			for (const id of executionIds) {
				expect(await statusOf(id)).toBe('running');
			}
			expect(await collectEndedRows()).toEqual([]);
		});

		it('rolls back ExecutionService.stop when the ended insert fails', async () => {
			const executionId = await createRunningExecution();
			const ledger = Container.get(ExecutionLedger);
			const record = ledger.recordEndedInTransaction.bind(ledger);
			vi.spyOn(ledger, 'recordEndedInTransaction').mockImplementation(async (facts, ctx) => {
				await record(facts, ctx);
				throw new Error('stop ended insert failed');
			});
			onTestFinished(() => {
				vi.restoreAllMocks();
			});

			await expect(
				Container.get(ExecutionService).stop(executionId, [workflow.id]),
			).rejects.toThrow('stop ended insert failed');

			expect(await statusOf(executionId)).toBe('running');
			expect(await collectEndedRows()).toEqual([]);
		});
	});

	describe('sweeps', () => {
		it('writes one ended row for each workflow execution a deactivation crashes', async () => {
			const executionIds = await Promise.all([
				createRunningExecution(),
				createRunningExecution(),
				createExecution('new'),
			]);

			await Container.get(ExecutionCrashService).markWorkflowExecutionsAsCrashed(workflow.id);

			const rows = await collectEndedRows();
			expect(rows.map((row) => row.executionId).sort()).toEqual(executionIds.sort());
			expect(rows.filter((row) => row.outcome === 'crashed')).toHaveLength(2);
			expect(rows.filter((row) => row.outcome === 'blocked')).toHaveLength(1);
		});

		it('writes one ended row for a waiting run that ran out of resume attempts', async () => {
			const executionId = await createExecution('waiting');

			await Container.get(ExecutionCrashService).markAsCrashedFrom(
				executionId,
				'waiting',
				'resume-limit',
			);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'crashed', projectId: project.id });
		});

		it('writes one ended row for a startup recovery claim with a caller stop time', async () => {
			const executionId = await createRunningExecution();
			const stoppedAt = new Date(Date.now() - 5_000);

			await Container.get(ExecutionCrashService).markAsCrashedWithoutCounting(
				executionId,
				'startup-recovery',
				{ stoppedAt },
			);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				executionId,
				outcome: 'crashed',
				projectId: project.id,
				occurredAt: stoppedAt,
			});
		});
	});

	describe('stall claim', () => {
		const processStall = async (executionId: string) => {
			await Container.get(WorkflowRunner).processError(
				new MaxStalledCountError(new Error('job stalled more than maxStalledCount')),
				new Date(),
				'trigger',
				executionId,
			);
		};

		it.each([
			['running', 'crashed'],
			['new', 'blocked'],
		] as const)('writes one ended row for a %s execution', async (status, outcome) => {
			const executionId = await createExecution(status);

			await processStall(executionId);

			expect(await collectEndedRows()).toMatchObject([
				{ executionId, outcome, projectId: project.id, mode: 'trigger' },
			]);
			expect(await statusOf(executionId)).toBe('crashed');
		});

		it('records a crash when a worker starts the run before the stall claim', async () => {
			const executionId = await createExecution('new');
			const repository = Container.get(ExecutionRepository);
			vi.spyOn(Container.get(OwnershipService), 'getWorkflowProjectCached').mockImplementationOnce(
				async () => {
					await repository.setRunning(executionId);
					return project;
				},
			);

			await processStall(executionId);

			expect(await repository.findOneBy({ id: executionId })).toMatchObject({
				status: 'crashed',
				startedAt: expect.any(Date),
			});
			expect(await collectEndedRows()).toMatchObject([
				{ executionId, outcome: 'crashed', projectId: project.id },
			]);
		});

		it('keeps only the cancel row when cancellation wins the stall claim', async () => {
			const executionId = await createRunningExecution();
			vi.spyOn(Container.get(OwnershipService), 'getWorkflowProjectCached').mockImplementationOnce(
				async () => {
					await Container.get(ExecutionCancelService).markAsCanceled([executionId]);
					return project;
				},
			);

			await processStall(executionId);

			expect(await statusOf(executionId)).toBe('canceled');
			expect(await collectEndedRows()).toMatchObject([{ executionId, outcome: 'canceled' }]);
		});
	});

	describe('a workflow with no owner project', () => {
		let unowned: WorkflowEntity;

		beforeEach(async () => {
			unowned = await createWorkflow({
				name: 'Unowned',
				...createSimpleWorkflowFixture(),
				settings: {},
			});
		});

		it('writes an ended row with no project for a finished run', async () => {
			const executionId = await createRunningExecution('trigger', unowned);

			await getLifecycleHooksForRegularMain(
				{ executionMode: 'trigger', workflowData: unowned },
				executionId,
			).runHook('workflowExecuteAfter', [finishedRun('success'), {}]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'success', projectId: null });
		});

		it('writes an ended row with no project for a canceled run', async () => {
			const executionId = await createRunningExecution('trigger', unowned);

			await Container.get(ExecutionCancelService).markAsCanceled([executionId]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'canceled', projectId: null });
		});

		it('writes an ended row with no project for a crashed run', async () => {
			const executionId = await createRunningExecution('trigger', unowned);

			await Container.get(ExecutionCrashService).markAsCrashed(executionId, 'queue-recovery');

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'crashed', projectId: null });
		});
	});

	describe('private workflow ownership', () => {
		let privateWorkflow: WorkflowEntity;

		beforeEach(async () => {
			privateWorkflow = await createWorkflow({
				name: 'Private workflow',
				...createSimpleWorkflowFixture(),
				settings: {},
			});
			Container.get(WorkflowProjectService).registerPrivateOwner(
				'ended-row-private-test',
				async (workflowId) => (workflowId === privateWorkflow.id ? project : undefined),
			);
		});

		it('retains the private owner project on a crashed execution ended row', async () => {
			const executionId = await createRunningExecution('trigger', privateWorkflow);

			await Container.get(ExecutionCrashService).markAsCrashed(executionId, 'queue-recovery');

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				executionId,
				outcome: 'crashed',
				projectId: project.id,
			});
		});

		it('retains the private owner project on a canceled execution ended row', async () => {
			const executionId = await createRunningExecution('trigger', privateWorkflow);

			await Container.get(ExecutionCancelService).markAsCanceled([executionId]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				executionId,
				outcome: 'canceled',
				projectId: project.id,
			});
		});
	});

	describe('canceled runs', () => {
		it('writes one canceled row from the hook run that finished the run', async () => {
			const executionId = await createRunningExecution();

			await getLifecycleHooksForRegularMain(
				{ executionMode: 'trigger', workflowData: workflow },
				executionId,
			).runHook('workflowExecuteAfter', [finishedRun('canceled'), {}]);

			const rows = await collectEndedRows();
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ executionId, outcome: 'canceled', projectId: project.id });
		});

		it('writes one row for each run a cancel moved, and none for a finished run', async () => {
			const runningIds = await Promise.all([createRunningExecution(), createRunningExecution()]);
			const finishedId = await createRunningExecution();
			await getLifecycleHooksForRegularMain(
				{ executionMode: 'trigger', workflowData: workflow },
				finishedId,
			).runHook('workflowExecuteAfter', [finishedRun('success'), {}]);
			await collectEndedRows();

			const cancelService = Container.get(ExecutionCancelService);
			await cancelService.markAsCanceled([...runningIds, finishedId]);
			await cancelService.markAsCanceled(runningIds);

			const rows = await collectEndedRows();
			expect(rows.map((row) => row.executionId).sort()).toEqual([...runningIds].sort());
			expect(rows.every((row) => row.outcome === 'canceled')).toBe(true);
		});

		it('writes one row for each run when a cancel races the engine cancel hook', async () => {
			const executionIds = await Promise.all(
				Array.from({ length: 10 }, async () => await createRunningExecution()),
			);

			await Promise.all(
				executionIds.flatMap((executionId) => [
					Container.get(ExecutionCancelService).markAsCanceled([executionId]),
					getLifecycleHooksForRegularMain(
						{ executionMode: 'trigger', workflowData: workflow },
						executionId,
					).runHook('workflowExecuteAfter', [finishedRun('canceled'), {}]),
				]),
			);

			const rows = await collectEndedRows();
			expect(rows.map((row) => row.executionId).sort()).toEqual([...executionIds].sort());
		});
	});
});
