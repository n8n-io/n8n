import type { EventService } from '@n8n/backend-services';
import { mockLogger, testDb, testModules } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import {
	DbLock,
	DbLockService,
	FoldStepRegistry,
	TransactionRunner,
	UNREADABLE_ROWS_STEP,
	type ExecutionLedgerFoldStep,
	type ExecutionLedgerRow,
	type OperationContext,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { ErrorReporter } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { ledgerRow } from '../../__tests__/ledger-rows';
import { ExecutionLedgerEntity } from '../../database/entities/execution-ledger.entity';
import { ExecutionLedgerParkedEntity } from '../../database/entities/execution-ledger-parked.entity';
import type { RawLedgerRow } from '../../database/ledger-row.parser';
import { ExecutionLedgerParkedRepository } from '../../database/repositories/execution-ledger-parked.repository';
import { ExecutionLedgerRepository } from '../../database/repositories/execution-ledger.repository';
import { ExecutionLedgerFoldService } from '../../fold/execution-ledger-fold.service';
import { ExecutionLedgerParkedReplayService } from '../execution-ledger-parked-replay.service';
import { ParkedRowsChangedError, ParkedStepNotRegisteredError } from '../parked-replay.errors';

const rawRow = (id: number, overrides: Partial<RawLedgerRow> = {}): RawLedgerRow => ({
	id: String(id),
	...ledgerRow({ executionId: `exec-${id}` }),
	...overrides,
});

describe('ExecutionLedgerParkedReplayService', () => {
	let repository: ExecutionLedgerRepository;
	let parkedRepository: ExecutionLedgerParkedRepository;
	let txRunner: TransactionRunner;
	let dbLockService: DbLockService;
	let registry: FoldStepRegistry;
	let errorReporter: ReturnType<typeof mock<ErrorReporter>>;
	let service: ExecutionLedgerParkedReplayService;

	const park = async (step: string, rows: RawLedgerRow[], error = 'step failed') =>
		await txRunner.run({}, async (ctx) => await parkedRepository.park(step, rows, error, ctx));

	const parkedRows = async () =>
		await Container.get(DataSource)
			.getRepository(ExecutionLedgerParkedEntity)
			.find({ order: { step: 'ASC', ledgerId: 'ASC' } });

	const ledgerExecutionIds = async () =>
		(
			await Container.get(DataSource)
				.getRepository(ExecutionLedgerEntity)
				.find({ order: { id: 'ASC' } })
		).map((r) => r.executionId);

	const markerStep = (
		name: string,
		fold?: (rows: readonly ExecutionLedgerRow[], ctx: OperationContext) => Promise<void>,
	): ExecutionLedgerFoldStep => ({
		name,
		fold: async (rows, ctx) => {
			if (fold) {
				await fold(rows, ctx);
			} else {
				for (const row of rows) {
					await repository.append(
						ledgerRow({ executionId: `${name}:${row.id}:${row.executionId}` }),
						ctx,
					);
				}
			}
			return undefined;
		},
	});

	beforeAll(async () => {
		await testModules.loadModules(['execution-ledger'], {
			'execution-ledger': async () => await import('../../execution-ledger.module.js'),
		});
		await testDb.init();
		repository = Container.get(ExecutionLedgerRepository);
		parkedRepository = Container.get(ExecutionLedgerParkedRepository);
		txRunner = Container.get(TransactionRunner);
		dbLockService = Container.get(DbLockService);
	});

	beforeEach(async () => {
		await testDb.truncate(['ExecutionLedgerEntity', 'ExecutionLedgerParkedEntity']);
		registry = new FoldStepRegistry();
		errorReporter = mock<ErrorReporter>();
		service = new ExecutionLedgerParkedReplayService(
			mockLogger(),
			errorReporter,
			dbLockService,
			registry,
			parkedRepository,
		);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('replays parked rows into the named step only, in ledgerId order, and deletes them', async () => {
		const otherFold = vi.fn(async () => undefined);
		registry.register(markerStep('alpha'));
		registry.register({ name: 'beta', fold: otherFold });

		await park('alpha', [rawRow(10), rawRow(2)]);
		await park('beta', [rawRow(5)]);

		const result = await service.replay('alpha', { batchDelayMs: 0 });

		expect(result).toEqual({
			step: 'alpha',
			targetSteps: ['alpha'],
			replayed: 2,
			unreadableSkipped: 0,
			remainingByStep: { beta: 1 },
		});
		expect(otherFold).not.toHaveBeenCalled();
		expect(await ledgerExecutionIds()).toEqual(['alpha:2:exec-2', 'alpha:10:exec-10']);
		expect((await parkedRows()).map((r) => [r.step, r.ledgerId])).toEqual([['beta', '5']]);

		// Rerunning when empty is a safe no-op.
		const rerun = await service.replay('alpha', { batchDelayMs: 0 });
		expect(rerun.replayed).toBe(0);
	});

	it('rolls back step writes and deletes nothing when the replayed step fails again', async () => {
		registry.register(
			markerStep('alpha', async (rows, ctx) => {
				await repository.append(ledgerRow({ executionId: `wrote:${rows.length}` }), ctx);
				throw new Error('still broken');
			}),
		);
		await park('alpha', [rawRow(1), rawRow(2)]);

		await expect(service.replay('alpha', { batchDelayMs: 0 })).rejects.toThrow('still broken');

		expect(await ledgerExecutionIds()).toEqual([]);
		expect((await parkedRows()).map((r) => r.ledgerId)).toEqual(['1', '2']);
	});

	it('keeps earlier committed batches when a later batch fails', async () => {
		let batchNumber = 0;
		registry.register(
			markerStep('alpha', async (rows, ctx) => {
				batchNumber++;
				if (batchNumber === 2) throw new Error('batch 2 failed');
				for (const row of rows) {
					await repository.append(ledgerRow({ executionId: `ok:${row.id}` }), ctx);
				}
			}),
		);
		await park('alpha', [rawRow(1), rawRow(2), rawRow(3), rawRow(4)]);

		await expect(service.replay('alpha', { batchSize: 2, batchDelayMs: 0 })).rejects.toThrow(
			'batch 2 failed',
		);

		expect(await ledgerExecutionIds()).toEqual(['ok:1', 'ok:2']);
		expect((await parkedRows()).map((r) => r.ledgerId)).toEqual(['3', '4']);
	});

	it('replays readable _unreadable rows into every registered step and keeps unreadable rows across pages', async () => {
		registry.register(markerStep('alpha'));
		registry.register(markerStep('beta'));

		await park(UNREADABLE_ROWS_STEP, [
			rawRow(1, { outcome: 'future_outcome' }),
			rawRow(2, { outcome: 'future_outcome' }),
			rawRow(3),
			rawRow(4, { outcome: 'still_unknown' }),
			rawRow(5),
		]);

		// Batch size 2 forces page 1 to be 100% unreadable, proving the cursor advances past it.
		const result = await service.replay(UNREADABLE_ROWS_STEP, { batchSize: 2, batchDelayMs: 0 });

		expect(result).toEqual({
			step: UNREADABLE_ROWS_STEP,
			targetSteps: ['alpha', 'beta'],
			replayed: 2,
			unreadableSkipped: 3,
			remainingByStep: { [UNREADABLE_ROWS_STEP]: 3 },
		});
		expect(await ledgerExecutionIds()).toEqual([
			'alpha:3:exec-3',
			'beta:3:exec-3',
			'alpha:5:exec-5',
			'beta:5:exec-5',
		]);
		expect((await parkedRows()).map((r) => r.ledgerId)).toEqual(['1', '2', '4']);
	});

	it('rolls back earlier steps when a later step fails during _unreadable replay', async () => {
		registry.register(markerStep('alpha'));
		registry.register(
			markerStep('beta', async () => {
				throw new Error('beta failed');
			}),
		);
		await park(UNREADABLE_ROWS_STEP, [rawRow(1)]);

		await expect(service.replay(UNREADABLE_ROWS_STEP, { batchDelayMs: 0 })).rejects.toThrow(
			'beta failed',
		);

		expect(await ledgerExecutionIds()).toEqual([]);
		expect((await parkedRows()).map((r) => r.ledgerId)).toEqual(['1']);
	});

	it('rejects an unregistered step and leaves all parked rows untouched', async () => {
		registry.register(markerStep('alpha'));
		await park('removed_step', [rawRow(1), rawRow(2)]);

		const error = await service.replay('removed_step').catch((e: unknown) => e);

		expect(error).toBeInstanceOf(ParkedStepNotRegisteredError);
		expect((error as Error).message).toContain('removed_step');
		expect((error as Error).message).toContain('alpha');
		expect((error as Error).message).toContain('removed_step (2)');
		expect(await parkedRows()).toHaveLength(2);
	});

	it('rejects _unreadable replay when no fold steps are registered', async () => {
		await park(UNREADABLE_ROWS_STEP, [rawRow(1)]);

		await expect(service.replay(UNREADABLE_ROWS_STEP)).rejects.toThrow(UserError);
		expect(await parkedRows()).toHaveLength(1);
	});

	it('runs after-commit callbacks only after commit and reports callback errors without rolling back', async () => {
		let parkedAtCallbackTime = -1;
		const seenIds: string[] = [];
		registry.register({
			name: 'alpha',
			fold: async (rows) => {
				seenIds.push(...rows.map((r) => r.id));
				return async () => {
					parkedAtCallbackTime = (await parkedRows()).length;
					throw new Error('telemetry failed');
				};
			},
		});
		await park('alpha', [rawRow(77)]);

		const result = await service.replay('alpha', { batchDelayMs: 0 });

		expect(result.replayed).toBe(1);
		expect(seenIds).toEqual(['77']);
		expect(parkedAtCallbackTime).toBe(0);
		expect(errorReporter.error).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ message: 'telemetry failed' }),
			{ shouldBeLogged: true },
		);
	});

	it('acquires DbLock.EXECUTION_LEDGER_FOLD for each replay batch', async () => {
		const spy = vi.spyOn(dbLockService, 'withLockContext');
		registry.register(markerStep('alpha'));
		await park('alpha', [rawRow(1), rawRow(2), rawRow(3)]);

		await service.replay('alpha', { batchSize: 2, batchDelayMs: 0 });

		expect(spy).toHaveBeenCalledTimes(2);
		for (const call of spy.mock.calls) {
			expect(call[0]).toBe(DbLock.EXECUTION_LEDGER_FOLD);
		}
		spy.mockRestore();
	});

	it('waits for DbLock.EXECUTION_LEDGER_FOLD and excludes concurrent folds while replaying', async (context) => {
		const { type, postgresdb } = Container.get(GlobalConfig).database;
		if (type === 'postgresdb' && postgresdb.poolSize < 2) context.skip();

		const lockHeld = createDeferredPromise();
		const releaseLock = createDeferredPromise();
		const stepStarted = createDeferredPromise();
		const releaseStep = createDeferredPromise();
		const foldService = new ExecutionLedgerFoldService(
			mockLogger(),
			errorReporter,
			dbLockService,
			repository,
			registry,
			mock<EventService>(),
			parkedRepository,
		);

		let stepEntered = false;
		let stepRanAfterHolderReleased = false;
		let holderReleased = false;
		let concurrentFoldResult = -1;

		registry.register(
			markerStep('alpha', async () => {
				stepEntered = true;
				stepRanAfterHolderReleased = holderReleased;
				stepStarted.resolve();
				await releaseStep.promise;
			}),
		);
		await park('alpha', [rawRow(1)]);
		await repository.append(ledgerRow({ executionId: 'live-run' }), {});

		const holder = dbLockService.withLockContext(DbLock.EXECUTION_LEDGER_FOLD, async () => {
			lockHeld.resolve();
			await releaseLock.promise;
			holderReleased = true;
		});

		await lockHeld.promise;
		const replayPromise = service.replay('alpha', { batchDelayMs: 0 });
		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(stepEntered).toBe(false);

		releaseLock.resolve();
		await holder;

		await stepStarted.promise;
		// While replay holds the fold lock, a concurrent fold skips immediately.
		concurrentFoldResult = await foldService.foldBatch();
		releaseStep.resolve();

		await replayPromise;

		expect(stepRanAfterHolderReleased).toBe(true);
		expect(concurrentFoldResult).toBe(0);
	});

	it('rolls back when a parked row disappears before deletion', async () => {
		registry.register(
			markerStep('alpha', async (rows, ctx) => {
				await repository.append(ledgerRow({ executionId: `wrote:${rows.length}` }), ctx);
				// Delete the parked row in the same transaction to simulate count mismatch.
				const all = await parkedRepository.findBatchForReplay(
					{ step: 'alpha', maxParkedId: 999_999, limit: 10 },
					ctx,
				);
				await parkedRepository.deleteReplayedByIds('alpha', [all[0].parkedId], ctx);
			}),
		);
		await park('alpha', [rawRow(1), rawRow(2)]);

		await expect(service.replay('alpha', { batchDelayMs: 0 })).rejects.toThrow(
			ParkedRowsChangedError,
		);

		expect(await ledgerExecutionIds()).toEqual([]);
		expect((await parkedRows()).map((r) => r.ledgerId)).toEqual(['1', '2']);
	});
});
