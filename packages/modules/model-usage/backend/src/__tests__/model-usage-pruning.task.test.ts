import type { Logger } from '@n8n/backend-common';
import type { DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { mock } from 'vitest-mock-extended';

import type { ModelUsageRepository } from '../database/repositories/model-usage.repository';
import { ModelUsageConfig } from '../model-usage.config';
import { ModelUsagePruningTask, PRUNE_BATCH_SIZE } from '../model-usage-pruning.task';

describe('ModelUsagePruningTask', () => {
	const now = new Date('2026-12-11T10:00:00.000Z');
	const databaseConfig = mock<DatabaseConfig>({
		type: 'postgresdb',
		postgresdb: { statementTimeoutMs: 60_000 },
	});
	let config: ModelUsageConfig;
	let repository: ReturnType<typeof mock<ModelUsageRepository>>;
	let scopedLogger: ReturnType<typeof mock<Logger>>;
	let task: ModelUsagePruningTask;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
		config = new ModelUsageConfig();
		config.retentionDays = 30;
		repository = mock<ModelUsageRepository>();
		repository.deleteFinishedBefore.mockResolvedValue(0);
		scopedLogger = mock<Logger>();
		const logger = mock<Logger>({ scoped: vi.fn().mockReturnValue(scopedLogger) });
		task = new ModelUsagePruningTask(config, databaseConfig, repository, logger);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('runs every hour, once for the cluster, and also when a main becomes the leader', () => {
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: Time.hours.toSeconds });
		expect(task.target.scope).toBe('cluster');
		expect(task.target.leaderTimer).toEqual({ runOnTakeover: true });
		expect(task.target.scheduler.retryOnFailure).toBe(true);
		// Two statements of 60 seconds each (a select and a delete), plus a margin of 5 minutes.
		expect(task.target.scheduler.timeoutSeconds).toBe(420);
	});

	it('deletes the calls that finished before the retention period', async () => {
		await task.run(new AbortController().signal);

		expect(repository.deleteFinishedBefore).toHaveBeenCalledExactlyOnceWith(
			new Date('2026-11-11T10:00:00.000Z'),
			PRUNE_BATCH_SIZE,
			{},
		);
	});

	it('deletes batches until one is not full, and logs the total', async () => {
		repository.deleteFinishedBefore
			.mockResolvedValueOnce(PRUNE_BATCH_SIZE)
			.mockResolvedValueOnce(PRUNE_BATCH_SIZE)
			.mockResolvedValueOnce(5);

		await task.run(new AbortController().signal);

		expect(repository.deleteFinishedBefore).toHaveBeenCalledTimes(3);
		expect(scopedLogger.debug).toHaveBeenCalledExactlyOnceWith(
			'Pruned model usage rows older than the retention',
			{ deleted: 2 * PRUNE_BATCH_SIZE + 5, cutoff: '2026-11-11T10:00:00.000Z' },
		);
	});

	it('stops between batches when the run is aborted', async () => {
		const controller = new AbortController();
		repository.deleteFinishedBefore.mockImplementationOnce(async () => {
			controller.abort();
			return PRUNE_BATCH_SIZE;
		});

		await task.run(controller.signal);

		expect(repository.deleteFinishedBefore).toHaveBeenCalledTimes(1);
		expect(scopedLogger.debug).toHaveBeenCalledExactlyOnceWith(
			'Pruned model usage rows older than the retention',
			expect.objectContaining({ deleted: PRUNE_BATCH_SIZE }),
		);
	});

	it('logs nothing when no call is past the retention period', async () => {
		await task.run(new AbortController().signal);

		expect(scopedLogger.debug).not.toHaveBeenCalled();
	});
});
