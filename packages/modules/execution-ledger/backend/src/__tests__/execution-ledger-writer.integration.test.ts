import {
	createTeamProject,
	createWorkflow,
	mockLogger,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	ExecutionLedger,
	type ExecutionLedgerEndedFacts,
	type ExecutionLedgerStartedFacts,
	WorkflowProjectService,
} from '@n8n/backend-services';
import {
	EXECUTION_LEDGER_BLOCKED_BY,
	EXECUTION_LEDGER_ENTITY_TYPES,
	EXECUTION_LEDGER_ORIGINS,
	EXECUTION_LEDGER_OUTCOMES,
	type Project,
	TransactionRunner,
	type WorkflowEntity,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { version as uuidVersion } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { ledgerRow } from './ledger-rows';
import { ExecutionLedgerRepository } from '../database/repositories/execution-ledger.repository';
import { ExecutionLedgerRowWriter } from '../execution-ledger-row.writer';

const ENDED_OUTCOMES = EXECUTION_LEDGER_OUTCOMES.filter((o) => o !== 'none' && o !== 'blocked');
const BLOCKED_REASONS = EXECUTION_LEDGER_BLOCKED_BY.filter((b) => b !== 'none');

describe('ExecutionLedgerRowWriter', () => {
	const logger = mockLogger();
	const errorReporter = mock<ConstructorParameters<typeof ExecutionLedger>[1]>();
	let ledger: ExecutionLedger;
	let repository: ExecutionLedgerRepository;
	let txRunner: TransactionRunner;
	let project: Project;
	let workflow: WorkflowEntity;

	const claimAll = async () =>
		await txRunner.run({}, async (ctx) => (await repository.claimBatch(100, ctx)).rows);

	const startedFacts = (
		overrides: Partial<ExecutionLedgerStartedFacts> = {},
	): ExecutionLedgerStartedFacts => ({
		executionId: 'exec-1',
		workflowId: workflow.id,
		workflowName: workflow.name,
		mode: 'trigger',
		occurredAt: new Date('2026-10-30T10:00:00.123Z'),
		...overrides,
	});

	const endedFacts = (
		overrides: Partial<ExecutionLedgerEndedFacts> = {},
	): ExecutionLedgerEndedFacts =>
		({
			...startedFacts(),
			outcome: 'success',
			runtimeMs: 1500,
			timeSavedMin: 4,
			...overrides,
		}) as ExecutionLedgerEndedFacts;

	beforeAll(async () => {
		await testModules.loadModules(['execution-ledger'], {
			'execution-ledger': async () => await import('../execution-ledger.module.js'),
		});
		await testDb.init();
		repository = Container.get(ExecutionLedgerRepository);
		txRunner = Container.get(TransactionRunner);
		ledger = new ExecutionLedger(logger, errorReporter);
		ledger.setImplementation(Container.get(ExecutionLedgerRowWriter));

		project = await createTeamProject();
		workflow = await createWorkflow({ name: 'Nightly sync' }, project);
	});

	beforeEach(async () => {
		vi.clearAllMocks();
		await testDb.truncate(['ExecutionLedgerEntity']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('started', () => {
		it('inserts a row in the transaction of the caller', async () => {
			await txRunner.run({}, async (ctx) => await ledger.recordStarted(startedFacts(), ctx));

			const [row] = await claimAll();
			expect(row).toMatchObject({
				executionId: 'exec-1',
				entityType: 'workflow',
				entityName: 'Nightly sync',
				entityId: workflow.id,
				projectId: project.id,
				mode: 'trigger',
				source: 'none',
				event: 'started',
				outcome: 'none',
				blockedBy: 'none',
				origin: 'v1',
			});
			expect(uuidVersion(row.eventId)).toBe(7);
		});

		it('inserts no row when the transaction rolls back', async () => {
			await expect(
				txRunner.run({}, async (ctx) => {
					await ledger.recordStarted(startedFacts(), ctx);
					throw new Error('execution insert failed');
				}),
			).rejects.toThrow('execution insert failed');

			expect(await claimAll()).toEqual([]);
		});

		it('writes a row with no project for a workflow without an owner project', async () => {
			const unowned = await createWorkflow({ name: 'Unowned' });

			await txRunner.run({}, async (ctx) => {
				await ledger.recordStarted(startedFacts({ workflowId: unowned.id }), ctx);
				await ledger.recordStarted(startedFacts({ executionId: 'exec-2' }), ctx);
			});

			expect(await claimAll()).toEqual([
				expect.objectContaining({ executionId: 'exec-1', entityId: unowned.id, projectId: null }),
				expect.objectContaining({ executionId: 'exec-2', projectId: project.id }),
			]);
			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(errorReporter.error).toHaveBeenCalledTimes(1);
		});

		it.each(['manual', 'webhook', 'integrated', 'evaluation'] as const)(
			'stores the mode %s',
			async (mode) => {
				await txRunner.run(
					{},
					async (ctx) => await ledger.recordStarted(startedFacts({ mode }), ctx),
				);

				expect((await claimAll())[0].mode).toBe(mode);
			},
		);

		it('stores a long name cut to 128 characters', async () => {
			const workflowName = `${'a'.repeat(127)}😀😀`;
			await txRunner.run(
				{},
				async (ctx) => await ledger.recordStarted(startedFacts({ workflowName }), ctx),
			);

			expect((await claimAll())[0].entityName).toBe(`${'a'.repeat(127)}😀`);
		});
	});

	describe('ended', () => {
		it.each(ENDED_OUTCOMES)('inserts the outcome %s and reports the project', async (outcome) => {
			const result = await txRunner.run(
				{},
				async (ctx) => await ledger.recordEndedInTransaction(endedFacts({ outcome }), ctx),
			);

			expect(result).toBeUndefined();
			expect(await claimAll()).toEqual([
				expect.objectContaining({
					event: 'ended',
					outcome,
					blockedBy: 'none',
					runtimeMs: 1500,
					timeSavedMin: 4,
					projectId: project.id,
				}),
			]);
		});

		it.each(ENDED_OUTCOMES)('inserts the outcome %s in a transaction', async (outcome) => {
			await txRunner.run(
				{},
				async (ctx) => await ledger.recordEndedInTransaction(endedFacts({ outcome }), ctx),
			);

			expect(await claimAll()).toEqual([expect.objectContaining({ event: 'ended', outcome })]);
		});

		it.each(BLOCKED_REASONS)('inserts a run blocked by %s', async (blockedBy) => {
			await txRunner.run(
				{},
				async (ctx) =>
					await ledger.recordEndedInTransaction(
						{ ...startedFacts(), outcome: 'blocked', blockedBy },
						ctx,
					),
			);

			expect(await claimAll()).toEqual([
				expect.objectContaining({ outcome: 'blocked', blockedBy, runtimeMs: 0, timeSavedMin: 0 }),
			]);
		});

		it('resolves a private owner in the transaction that writes the ended row', async () => {
			const privateWorkflow = await createWorkflow({ name: 'Private' });

			await txRunner.run({}, async (ctx) => {
				Container.get(WorkflowProjectService).registerPrivateOwner(
					'test',
					async (workflowId, ownerCtx) =>
						workflowId === privateWorkflow.id && ownerCtx === ctx ? project : undefined,
				);
				await ledger.recordEndedInTransaction(
					endedFacts({ workflowId: privateWorkflow.id, outcome: 'crashed' }),
					ctx,
				);
			});

			expect(await claimAll()).toEqual([
				expect.objectContaining({
					event: 'ended',
					entityId: privateWorkflow.id,
					projectId: project.id,
				}),
			]);
			expect(errorReporter.error).not.toHaveBeenCalled();
		});

		it('inserts a multi-chunk batch in one transaction and rolls back all rows on failure', async () => {
			const batch = Array.from({ length: 60 }, (_, index) =>
				endedFacts({ executionId: `exec-${index + 1}`, outcome: 'crashed', projectId: project.id }),
			);

			await expect(
				txRunner.run({}, async (ctx) => {
					await ledger.recordEndedBatchInTransaction(batch, ctx);
					throw new Error('sweep failed');
				}),
			).rejects.toThrow('sweep failed');

			expect(await claimAll()).toEqual([]);

			await txRunner.run({}, async (ctx) => {
				await ledger.recordEndedBatchInTransaction(batch, ctx);
			});

			const rows = await claimAll();
			expect(rows).toHaveLength(60);
			expect(rows[0]).toMatchObject({ executionId: 'exec-1', projectId: project.id });
			expect(rows[59]).toMatchObject({ executionId: 'exec-60', projectId: project.id });
		});

		it('deduplicates private owner lookups per workflow within an ended batch', async () => {
			const privateWorkflow = await createWorkflow({ name: 'Private batch' });
			const resolver = vi.fn(async (workflowId: string, ownerCtx?: unknown) =>
				workflowId === privateWorkflow.id && ownerCtx ? project : undefined,
			);
			const workflowProjectService = Container.get(WorkflowProjectService);
			workflowProjectService.registerPrivateOwner('batch-dedup-test', resolver);

			await txRunner.run({}, async (ctx) => {
				await ledger.recordEndedBatchInTransaction(
					[
						endedFacts({
							executionId: 'exec-1',
							workflowId: privateWorkflow.id,
							outcome: 'crashed',
						}),
						endedFacts({
							executionId: 'exec-2',
							workflowId: privateWorkflow.id,
							outcome: 'crashed',
						}),
						endedFacts({
							executionId: 'exec-3',
							workflowId: privateWorkflow.id,
							outcome: 'crashed',
						}),
					],
					ctx,
				);
			});

			expect(resolver).toHaveBeenCalledTimes(1);
			expect(await claimAll()).toMatchObject([
				{ executionId: 'exec-1', entityId: privateWorkflow.id, projectId: project.id },
				{ executionId: 'exec-2', entityId: privateWorkflow.id, projectId: project.id },
				{ executionId: 'exec-3', entityId: privateWorkflow.id, projectId: project.id },
			]);
		});

		it('stores a runtime longer than 24.8 days', async () => {
			const runtimeMs = 30 * 24 * 60 * 60 * 1000;

			await txRunner.run(
				{},
				async (ctx) => await ledger.recordEndedInTransaction(endedFacts({ runtimeMs }), ctx),
			);

			expect(await claimAll()).toEqual([expect.objectContaining({ runtimeMs })]);
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('writes a row with no project for a workflow without an owner project', async () => {
			const unowned = await createWorkflow({ name: 'Unowned' });

			await txRunner.run(
				{},
				async (ctx) =>
					await ledger.recordEndedInTransaction(endedFacts({ workflowId: unowned.id }), ctx),
			);

			expect(await claimAll()).toEqual([
				expect.objectContaining({ event: 'ended', entityId: unowned.id, projectId: null }),
			]);
			expect(errorReporter.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				expect.stringContaining('no owner project'),
				expect.objectContaining({ workflowId: unowned.id }),
			);
		});
	});

	// The writer only writes `workflow` and `v1`. Engine v2 and agents append the other values.
	describe('values the writer does not produce', () => {
		it.each(
			EXECUTION_LEDGER_ENTITY_TYPES.flatMap((t) =>
				EXECUTION_LEDGER_ORIGINS.map((o) => [t, o] as const),
			),
		)('stores the entity type %s from origin %s', async (entityType, origin) => {
			const row = ledgerRow({ entityType, origin });
			await repository.append(row, {});

			expect(await claimAll()).toEqual([{ ...row, id: expect.any(String) }]);
		});
	});
});
