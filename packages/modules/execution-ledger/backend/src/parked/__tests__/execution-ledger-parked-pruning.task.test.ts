import type { Logger } from '@n8n/backend-common';
import { mockLogger } from '@n8n/backend-test-utils';
import type { DatabaseConfig } from '@n8n/config';
import { MAX_TIMER_DELAY_SECONDS } from '@n8n/constants';
import { FoldStepRegistry, type OperationContext, type TransactionRunner } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { ExecutionLedgerParkedRepository } from '../../database/repositories/execution-ledger-parked.repository';
import { ExecutionLedgerConfig } from '../../execution-ledger.config';
import {
	ExecutionLedgerParkedPruningTask,
	PRUNE_BATCH_SIZE,
} from '../execution-ledger-parked-pruning.task';

describe('ExecutionLedgerParkedPruningTask', () => {
	const databaseConfig = mock<DatabaseConfig>({
		type: 'postgresdb',
		postgresdb: { statementTimeoutMs: 300_000 },
	});
	let config: ExecutionLedgerConfig;
	let txRunner: ReturnType<typeof mock<TransactionRunner>>;
	let repository: ReturnType<typeof mock<ExecutionLedgerParkedRepository>>;
	let registry: FoldStepRegistry;
	let scopedLogger: ReturnType<typeof mock<Logger>>;
	let task: ExecutionLedgerParkedPruningTask;

	beforeEach(() => {
		config = new ExecutionLedgerConfig();
		txRunner = mock<TransactionRunner>();
		txRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx as OperationContext));
		repository = mock<ExecutionLedgerParkedRepository>();
		repository.deleteOccurredBefore.mockResolvedValue({});
		repository.countRowsByStep.mockResolvedValue({});
		registry = new FoldStepRegistry();
		scopedLogger = mock<Logger>();
		const logger = mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) });
		task = new ExecutionLedgerParkedPruningTask(
			config,
			databaseConfig,
			txRunner,
			repository,
			registry,
			logger,
		);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		{ type: 'postgresdb', statementTimeoutMs: 0, timeoutSeconds: MAX_TIMER_DELAY_SECONDS },
		{ type: 'sqlite', statementTimeoutMs: 0, timeoutSeconds: 600 },
	] as const)(
		'computes timeout from statement timeout plus 5 minutes ($type, $statementTimeoutMs ms)',
		({ type, statementTimeoutMs, timeoutSeconds }) => {
			const database = mock<DatabaseConfig>({ type, postgresdb: { statementTimeoutMs } });

			const { target } = new ExecutionLedgerParkedPruningTask(
				config,
				database,
				txRunner,
				repository,
				registry,
				mockLogger(),
			);

			expect(target.scheduler.timeoutSeconds).toBe(timeoutSeconds);
		},
	);

	it('loops across full batches and logs accumulated per-step totals at warn level', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-11-25T10:00:00.000Z'));
		repository.deleteOccurredBefore
			.mockResolvedValueOnce({ alpha: PRUNE_BATCH_SIZE })
			.mockResolvedValueOnce({ alpha: 25, beta: 10 });

		await task.run(new AbortController().signal);

		expect(repository.deleteOccurredBefore).toHaveBeenCalledTimes(2);
		expect(scopedLogger.warn).toHaveBeenNthCalledWith(
			1,
			'Pruned parked execution ledger rows older than retention',
			{ step: 'alpha', deleted: PRUNE_BATCH_SIZE + 25, cutoff: '2025-09-21T00:00:00.000Z' },
		);
		expect(scopedLogger.warn).toHaveBeenNthCalledWith(
			2,
			'Pruned parked execution ledger rows older than retention',
			{ step: 'beta', deleted: 10, cutoff: '2025-09-21T00:00:00.000Z' },
		);
	});

	it('stops between batches on abort and still logs rows deleted before the abort', async () => {
		const controller = new AbortController();
		repository.deleteOccurredBefore.mockImplementationOnce(async () => {
			controller.abort();
			return { alpha: PRUNE_BATCH_SIZE };
		});

		await task.run(controller.signal);

		expect(repository.deleteOccurredBefore).toHaveBeenCalledTimes(1);
		expect(scopedLogger.warn).toHaveBeenCalledExactlyOnceWith(
			'Pruned parked execution ledger rows older than retention',
			expect.objectContaining({ step: 'alpha', deleted: PRUNE_BATCH_SIZE }),
		);
		expect(repository.countRowsByStep).not.toHaveBeenCalled();
	});

	it('warns about remaining parked rows for unregistered steps but ignores registered steps and _unreadable', async () => {
		registry.register({ name: 'workflow_statistics', fold: async () => undefined });
		repository.countRowsByStep.mockResolvedValue({
			workflow_statistics: 5,
			_unreadable: 2,
			removed_step: 7,
		});

		await task.run(new AbortController().signal);

		expect(scopedLogger.warn).toHaveBeenCalledExactlyOnceWith(
			'Parked execution ledger rows belong to an unregistered fold step and will be pruned only by age',
			{ step: 'removed_step', rows: 7 },
		);
	});
});
