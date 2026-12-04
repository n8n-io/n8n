import type { Logger } from '@n8n/backend-common';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { DatabaseConfig } from '@n8n/config';
import { FoldStepRegistry, TransactionRunner, UNREADABLE_ROWS_STEP } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { ledgerRow } from '../../__tests__/ledger-rows';
import { ExecutionLedgerParkedEntity } from '../../database/entities/execution-ledger-parked.entity';
import type { RawLedgerRow } from '../../database/ledger-row.parser';
import { ExecutionLedgerParkedRepository } from '../../database/repositories/execution-ledger-parked.repository';
import { ExecutionLedgerConfig } from '../../execution-ledger.config';
import { ExecutionLedgerParkedPruningTask } from '../execution-ledger-parked-pruning.task';

const rawRow = (id: number, occurredAt: Date): RawLedgerRow => ({
	id: String(id),
	...ledgerRow({ executionId: `exec-${id}`, occurredAt }),
});

describe('ExecutionLedgerParkedPruningTask (integration)', () => {
	let parkedRepository: ExecutionLedgerParkedRepository;
	let txRunner: TransactionRunner;
	let databaseConfig: DatabaseConfig;

	const park = async (step: string, rows: RawLedgerRow[]) =>
		await txRunner.run({}, async (ctx) => await parkedRepository.park(step, rows, 'failed', ctx));

	const parkedRows = async () =>
		await Container.get(DataSource)
			.getRepository(ExecutionLedgerParkedEntity)
			.find({ order: { step: 'ASC', ledgerId: 'ASC' } });

	beforeAll(async () => {
		await testModules.loadModules(['execution-ledger'], {
			'execution-ledger': async () => await import('../../execution-ledger.module.js'),
		});
		await testDb.init();
		parkedRepository = Container.get(ExecutionLedgerParkedRepository);
		txRunner = Container.get(TransactionRunner);
		databaseConfig = Container.get(DatabaseConfig);
	});

	beforeEach(async () => {
		await testDb.truncate(['ExecutionLedgerParkedEntity']);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('prunes rows older than retention, keeps cutoff-day and newer rows, and warns per step and for unregistered steps', async () => {
		const config = new ExecutionLedgerConfig();
		config.parkedRetentionDays = 31;
		const registry = new FoldStepRegistry();
		registry.register({ name: 'workflow_statistics', fold: async () => undefined });
		const scopedLogger = mock<Logger>();
		const logger = mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) });

		// Cutoff for 2026-11-25 with 31-day retention is 2026-10-25T00:00:00.000Z.
		// park() stamps parkedAt = now (recent), proving prune filters by occurredAt, not parkedAt.
		await park('workflow_statistics', [
			rawRow(1, new Date('2026-10-24T23:59:59.999Z')),
			rawRow(2, new Date('2026-10-25T00:00:00.000Z')),
			rawRow(3, new Date('2026-11-20T12:00:00.000Z')),
		]);
		await park('removed_step', [
			rawRow(4, new Date('2026-10-01T00:00:00.000Z')),
			rawRow(5, new Date('2026-11-01T00:00:00.000Z')),
		]);
		await park(UNREADABLE_ROWS_STEP, [
			rawRow(6, new Date('2026-10-20T00:00:00.000Z')),
			rawRow(7, new Date('2026-11-10T00:00:00.000Z')),
		]);

		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-11-25T23:30:00.000Z'));

		const task = new ExecutionLedgerParkedPruningTask(
			config,
			databaseConfig,
			txRunner,
			parkedRepository,
			registry,
			logger,
		);
		await task.run(new AbortController().signal);

		vi.useRealTimers();

		expect((await parkedRows()).map((r) => [r.step, r.ledgerId])).toEqual([
			[UNREADABLE_ROWS_STEP, '7'],
			['removed_step', '5'],
			['workflow_statistics', '2'],
			['workflow_statistics', '3'],
		]);

		expect(scopedLogger.warn).toHaveBeenCalledWith(
			'Pruned parked execution ledger rows older than retention',
			{ step: UNREADABLE_ROWS_STEP, deleted: 1, cutoff: '2026-10-25T00:00:00.000Z' },
		);
		expect(scopedLogger.warn).toHaveBeenCalledWith(
			'Pruned parked execution ledger rows older than retention',
			{ step: 'removed_step', deleted: 1, cutoff: '2026-10-25T00:00:00.000Z' },
		);
		expect(scopedLogger.warn).toHaveBeenCalledWith(
			'Pruned parked execution ledger rows older than retention',
			{ step: 'workflow_statistics', deleted: 1, cutoff: '2026-10-25T00:00:00.000Z' },
		);
		expect(scopedLogger.warn).toHaveBeenCalledWith(
			'Parked execution ledger rows belong to an unregistered fold step and will be pruned only by age',
			{ step: 'removed_step', rows: 1 },
		);
	});
});
