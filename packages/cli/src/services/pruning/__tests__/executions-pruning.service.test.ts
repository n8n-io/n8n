import type { DatabaseConfig } from '@n8n/config';
import { ExecutionRetentionService } from '@n8n/backend-services';
import type { Logger } from '@n8n/backend-common';
import type { ExecutionRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { ExecutionPersistence } from '@/executions/execution-persistence';

import { ExecutionsPruningService } from '../executions-pruning.service';

type SoftDeletedRef = Awaited<ReturnType<ExecutionRepository['findSoftDeletedExecutions']>>[number];

const BATCH_SIZE = 100;

describe('ExecutionsPruningService', () => {
	const makeService = (dbType: 'sqlite' | 'postgresdb' = 'sqlite') => {
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		const executionRepository = mock<ExecutionRepository>({ hardDeletionBatchSize: BATCH_SIZE });
		const executionPersistence = mock<ExecutionPersistence>();
		const databaseConfig = mock<DatabaseConfig>({
			type: dbType,
			sqlite: { vacuumAfterPruning: true },
		});
		const service = new ExecutionsPruningService(
			logger,
			executionRepository,
			executionPersistence,
			new ExecutionRetentionService(),
			databaseConfig,
		);
		return { service, logger, executionRepository, executionPersistence, databaseConfig };
	};

	const batchOf = (size: number, offset = 0): SoftDeletedRef[] =>
		Array.from({ length: size }, (_, i) => ({
			executionId: `exec-${offset + i}`,
			workflowId: 'wf-1',
			storedAt: 'db' as const,
		}));

	/** Serves the batches in order and records the cursor of each select. */
	const selectsOf = (executionRepository: ExecutionRepository, batches: SoftDeletedRef[][]) => {
		const selects: Array<string | undefined> = [];
		vi.mocked(executionRepository.findSoftDeletedExecutions).mockImplementation(async (before) => {
			selects.push(before);
			return batches[selects.length - 1] ?? [];
		});
		return selects;
	};

	const singleCalls = (executionPersistence: ExecutionPersistence) =>
		vi
			.mocked(executionPersistence.hardDelete)
			.mock.calls.filter(([target]) => !Array.isArray(target));

	describe('softDelete', () => {
		it('should soft-delete prunable executions', async () => {
			const { service, executionRepository } = makeService();
			executionRepository.softDeletePrunableExecutions.mockResolvedValue({
				affected: 3,
				raw: {},
				generatedMaps: [],
			});

			await service.softDelete();

			expect(executionRepository.softDeletePrunableExecutions).toHaveBeenCalledTimes(1);
		});
	});

	describe('hardDelete', () => {
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => vi.useRealTimers());

		it('should delete batches until one comes back short', async () => {
			const { service, executionRepository, executionPersistence } = makeService();
			const batches = [batchOf(BATCH_SIZE), batchOf(BATCH_SIZE), batchOf(30)];
			for (const batch of batches) {
				executionRepository.findSoftDeletedExecutions.mockResolvedValueOnce(batch);
			}

			const run = service.hardDelete(new AbortController().signal);
			await vi.runAllTimersAsync();
			await run;

			expect(executionPersistence.hardDelete.mock.calls).toEqual(batches.map((batch) => [batch]));
		});

		it('should stop after an empty batch', async () => {
			const { service, executionRepository } = makeService();
			executionRepository.findSoftDeletedExecutions.mockResolvedValue([]);

			await service.hardDelete(new AbortController().signal);

			expect(executionRepository.findSoftDeletedExecutions).toHaveBeenCalledTimes(1);
		});

		it('should pause one second between full batches', async () => {
			const { service, executionRepository, executionPersistence } = makeService();
			executionRepository.findSoftDeletedExecutions
				.mockResolvedValueOnce(batchOf(BATCH_SIZE))
				.mockResolvedValueOnce(batchOf(BATCH_SIZE))
				.mockResolvedValueOnce([]);

			const run = service.hardDelete(new AbortController().signal);
			await vi.advanceTimersByTimeAsync(999);
			expect(executionPersistence.hardDelete).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(1);
			expect(executionPersistence.hardDelete).toHaveBeenCalledTimes(2);

			await vi.advanceTimersByTimeAsync(1000);
			await run;
		});

		it('should stop at the pause when the signal aborts', async () => {
			const { service, executionRepository, executionPersistence } = makeService();
			executionRepository.findSoftDeletedExecutions.mockResolvedValue(batchOf(BATCH_SIZE));
			const controller = new AbortController();

			const run = service.hardDelete(controller.signal);
			await vi.advanceTimersByTimeAsync(0);
			controller.abort();

			await expect(run).resolves.toBeUndefined();
			expect(executionPersistence.hardDelete).toHaveBeenCalledTimes(1);
		});

		it('should not delete a batch when the signal aborts during the select', async () => {
			const { service, executionRepository, executionPersistence } = makeService();
			const controller = new AbortController();
			executionRepository.findSoftDeletedExecutions.mockImplementation(async () => {
				controller.abort();
				return batchOf(BATCH_SIZE);
			});

			await service.hardDelete(controller.signal);

			expect(executionPersistence.hardDelete).not.toHaveBeenCalled();
		});

		it('should delete one by one when a batch fails', async () => {
			const { service, executionRepository, executionPersistence } = makeService();
			const batch = batchOf(BATCH_SIZE);
			const badRef = batch[42];
			executionRepository.findSoftDeletedExecutions
				.mockResolvedValueOnce(batch)
				.mockResolvedValueOnce([]);
			executionPersistence.hardDelete.mockImplementation(async (target) => {
				const targets = Array.isArray(target) ? target : [target];
				if (targets.includes(badRef)) throw new Error('object locked');
			});

			const run = service.hardDelete(new AbortController().signal);
			await vi.runAllTimersAsync();
			await run;

			expect(singleCalls(executionPersistence)).toEqual(batch.map((ref) => [ref]));
		});

		it('should log the ids that failed once per batch', async () => {
			const { service, logger, executionRepository, executionPersistence } = makeService();
			const batches = [batchOf(BATCH_SIZE), batchOf(30, BATCH_SIZE)];
			const badRefs = [batches[0][42], batches[1][7]];
			selectsOf(executionRepository, batches);
			executionPersistence.hardDelete.mockImplementation(async (target) => {
				const targets = Array.isArray(target) ? target : [target];
				if (targets.some((ref) => badRefs.includes(ref))) throw new Error('object locked');
			});

			const run = service.hardDelete(new AbortController().signal);
			await vi.runAllTimersAsync();
			await run;

			expect(logger.error.mock.calls).toEqual([
				[expect.any(String), { executionIds: [badRefs[0].executionId] }],
				[expect.any(String), { executionIds: [badRefs[1].executionId] }],
			]);
		});

		it('should select below the last id of the previous batch', async () => {
			const { service, executionRepository } = makeService();
			const batches = [batchOf(BATCH_SIZE), batchOf(BATCH_SIZE, BATCH_SIZE), batchOf(30)];
			const selects = selectsOf(executionRepository, batches);

			const run = service.hardDelete(new AbortController().signal);
			await vi.runAllTimersAsync();
			await run;

			expect(selects).toEqual([undefined, 'exec-99', 'exec-199']);
		});

		it('should keep draining past a batch size of failed rows', async () => {
			const { service, executionRepository, executionPersistence } = makeService();
			const batches = [
				batchOf(BATCH_SIZE),
				batchOf(BATCH_SIZE, BATCH_SIZE),
				batchOf(BATCH_SIZE, 2 * BATCH_SIZE),
			];
			const isBad = (ref: SoftDeletedRef) => Number(ref.executionId.slice(5)) % 2 === 0;
			const selects = selectsOf(executionRepository, batches);
			executionPersistence.hardDelete.mockImplementation(async (target) => {
				const targets = Array.isArray(target) ? target : [target];
				if (targets.some(isBad)) throw new Error('object locked');
			});

			const run = service.hardDelete(new AbortController().signal);
			await vi.runAllTimersAsync();
			await run;

			expect(selects).toEqual([undefined, 'exec-99', 'exec-199', 'exec-299']);
			expect(singleCalls(executionPersistence)).toHaveLength(3 * BATCH_SIZE);
		});

		it('should stop the single deletes when the signal aborts', async () => {
			const { service, executionRepository, executionPersistence } = makeService();
			const batch = batchOf(BATCH_SIZE);
			const controller = new AbortController();
			executionRepository.findSoftDeletedExecutions.mockResolvedValue(batch);
			executionPersistence.hardDelete
				.mockRejectedValueOnce(new Error('blob store down'))
				.mockImplementation(async () => controller.abort());

			await service.hardDelete(controller.signal);

			expect(singleCalls(executionPersistence)).toEqual([[batch[0]]]);
		});

		it('should reject when a batch fails and no single delete succeeds', async () => {
			const { service, logger, executionRepository, executionPersistence } = makeService();
			const batchError = new Error('blob store down');
			executionRepository.findSoftDeletedExecutions.mockResolvedValue(batchOf(BATCH_SIZE));
			executionPersistence.hardDelete.mockRejectedValue(batchError);

			await expect(service.hardDelete(new AbortController().signal)).rejects.toBe(batchError);

			expect(executionRepository.findSoftDeletedExecutions).toHaveBeenCalledTimes(1);
			expect(executionPersistence.hardDelete).toHaveBeenCalledTimes(1 + BATCH_SIZE);
			expect(logger.error).toHaveBeenCalledTimes(1);
		});

		it('should run incremental vacuum on sqlite after deleting rows', async () => {
			const { service, executionRepository } = makeService('sqlite');
			executionRepository.findSoftDeletedExecutions.mockResolvedValueOnce(batchOf(30));
			executionRepository.query.mockResolvedValueOnce([{ auto_vacuum: 2 }]);

			await service.hardDelete(new AbortController().signal);

			expect(executionRepository.query).toHaveBeenCalledWith('PRAGMA auto_vacuum;');
			expect(executionRepository.query).toHaveBeenCalledWith(
				'PRAGMA incremental_vacuum(1024);',
			);
		});

		it('should migrate auto_vacuum from NONE to INCREMENTAL on first run', async () => {
			const { service, executionRepository } = makeService('sqlite');
			executionRepository.findSoftDeletedExecutions.mockResolvedValueOnce(batchOf(30));
			executionRepository.query.mockResolvedValueOnce([{ auto_vacuum: 0 }]);

			await service.hardDelete(new AbortController().signal);

			expect(executionRepository.query).toHaveBeenCalledWith(
				'PRAGMA auto_vacuum = INCREMENTAL;',
			);
			expect(executionRepository.query).toHaveBeenCalledWith('VACUUM;');
		});

		it('should not run vacuum on postgres', async () => {
			const { service, executionRepository } = makeService('postgresdb');
			executionRepository.findSoftDeletedExecutions.mockResolvedValueOnce(batchOf(30));

			await service.hardDelete(new AbortController().signal);

			expect(executionRepository.query).not.toHaveBeenCalled();
		});

		it('should not run vacuum when no rows were deleted', async () => {
			const { service, executionRepository } = makeService('sqlite');
			executionRepository.findSoftDeletedExecutions.mockResolvedValueOnce([]);

			await service.hardDelete(new AbortController().signal);

			expect(executionRepository.query).not.toHaveBeenCalled();
		});

		it('should not run vacuum when vacuumAfterPruning is disabled', async () => {
			const { service, executionRepository, databaseConfig } = makeService('sqlite');
			databaseConfig.sqlite.vacuumAfterPruning = false;
			executionRepository.findSoftDeletedExecutions.mockResolvedValueOnce(batchOf(30));

			await service.hardDelete(new AbortController().signal);

			expect(executionRepository.query).not.toHaveBeenCalled();
		});
	});
});
