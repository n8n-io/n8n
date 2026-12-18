import { mockInstance } from '@n8n/backend-test-utils';
import { QueryFailedError } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';
import type { IRun } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { ExecutionPersistence } from '@/executions/execution-persistence';

import {
	determineFinalExecutionStatus,
	retryWhileDatabaseUnreachable,
	saveExecutionOutcome,
} from '../shared-hook-functions';

const connectionRefused = () =>
	Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });

describe('determineFinalExecutionStatus', () => {
	describe('When waitTill is not set', () => {
		test.each(['canceled', 'crashed', 'error', 'success'])('should return "%s"', (status) => {
			const runData = { status, data: {} } as IRun;
			expect(determineFinalExecutionStatus(runData)).toBe(status);
		});
	});

	it('should return "error" when resultData.error exists', () => {
		const runData = {
			status: 'running',
			data: {
				resultData: {
					error: new NodeOperationError(mock(), 'An error occurred'),
				},
			},
		} as IRun;

		expect(determineFinalExecutionStatus(runData)).toBe('error');
	});

	it('should return "waiting" when waitTill is defined', () => {
		const runData = {
			status: 'running',
			data: {},
			waitTill: new Date('2022-01-01T00:00:00'),
		} as IRun;

		expect(determineFinalExecutionStatus(runData)).toBe('waiting');
	});
});

describe('saveExecutionOutcome', () => {
	const executionPersistence = mockInstance(ExecutionPersistence);

	beforeEach(() => vi.clearAllMocks());

	it('should forward conditions to the persistence layer and return its result', async () => {
		executionPersistence.saveExecutionOutcome.mockResolvedValue({ updated: true, ended: true });

		const result = await saveExecutionOutcome({
			executionId: 'exec-1',
			workflowId: 'wf-1',
			executionData: { finished: true },
			conditions: { requireNotCanceled: true },
		});

		expect(result).toEqual({ updated: true, ended: true });
		expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledWith(
			'exec-1',
			{ finished: true },
			{ requireNotCanceled: true },
		);
	});

	it('should skip the retry-success write when the conditional update is not applied', async () => {
		// e.g. a canceled execution: the guarded update does not apply, so nothing else is written.
		executionPersistence.saveExecutionOutcome.mockResolvedValue({ updated: false, ended: false });

		await saveExecutionOutcome({
			executionId: 'exec-1',
			workflowId: 'wf-1',
			executionData: { finished: true, retryOf: 'original-1' },
			conditions: { requireNotCanceled: true },
		});

		expect(executionPersistence.updateExistingExecution).not.toHaveBeenCalled();
	});

	it('should record retrySuccessId when a retried execution finishes', async () => {
		executionPersistence.saveExecutionOutcome.mockResolvedValue({ updated: true, ended: true });

		await saveExecutionOutcome({
			executionId: 'exec-2',
			workflowId: 'wf-1',
			executionData: { finished: true, retryOf: 'original-2' },
		});

		expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith('original-2', {
			retrySuccessId: 'exec-2',
		});
	});

	it('should still report the ended run when the retry-success write fails', async () => {
		executionPersistence.saveExecutionOutcome.mockResolvedValue({ updated: true, ended: true });
		executionPersistence.updateExistingExecution.mockRejectedValue(new Error('connection lost'));

		const result = await saveExecutionOutcome({
			executionId: 'exec-3',
			workflowId: 'wf-1',
			executionData: { finished: true, retryOf: 'original-3' },
		});

		expect(result).toEqual({ updated: true, ended: true });
	});

	describe('when the database is unreachable', () => {
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => vi.useRealTimers());

		it('should save once the database is reachable again', async () => {
			executionPersistence.saveExecutionOutcome
				.mockRejectedValueOnce(connectionRefused())
				.mockRejectedValueOnce(connectionRefused())
				.mockResolvedValue({ updated: true, ended: true });

			const result = saveExecutionOutcome({
				executionId: 'exec-4',
				workflowId: 'wf-1',
				executionData: { finished: true, status: 'success' },
				conditions: { requireNotCanceled: true },
			});
			await vi.advanceTimersByTimeAsync(3000);

			await expect(result).resolves.toEqual({ updated: true, ended: true });
			expect(executionPersistence.saveExecutionOutcome).toHaveBeenCalledTimes(3);
			expect(executionPersistence.saveExecutionOutcome).toHaveBeenLastCalledWith(
				'exec-4',
				{ finished: true, status: 'success' },
				{ requireNotCanceled: true },
			);
			expect(executionPersistence.isEndedWith).toHaveBeenCalledTimes(2);
		});

		describe('when an attempt loses its connection after the commit', () => {
			const stoppedAt = new Date('2026-01-01T00:00:00.123Z');
			const executionData = { finished: true, status: 'success' as const, stoppedAt };

			beforeEach(() => {
				executionPersistence.saveExecutionOutcome
					.mockRejectedValueOnce(
						new QueryFailedError('COMMIT', [], new Error('Connection terminated unexpectedly')),
					)
					.mockResolvedValueOnce({ updated: true, ended: false });
			});

			it('should report ended when the row holds the outcome of the earlier attempt', async () => {
				executionPersistence.isEndedWith.mockResolvedValueOnce(true);

				const result = saveExecutionOutcome({
					executionId: 'exec-6',
					workflowId: 'wf-1',
					executionData,
					conditions: { requireNotCanceled: true },
				});
				await vi.advanceTimersByTimeAsync(1000);

				await expect(result).resolves.toEqual({ updated: true, ended: true });
				expect(executionPersistence.isEndedWith).toHaveBeenCalledWith('exec-6', executionData);
				const [checkOrder] = executionPersistence.isEndedWith.mock.invocationCallOrder;
				const retryOrder = executionPersistence.saveExecutionOutcome.mock.invocationCallOrder[1];
				expect(checkOrder).toBeLessThan(retryOrder);
			});

			it('should not report ended when another writer ended the run', async () => {
				executionPersistence.isEndedWith.mockResolvedValueOnce(false);

				const result = saveExecutionOutcome({
					executionId: 'exec-7',
					workflowId: 'wf-1',
					executionData,
					conditions: { requireNotCanceled: true },
				});
				await vi.advanceTimersByTimeAsync(1000);

				await expect(result).resolves.toEqual({ updated: true, ended: false });
			});
		});

		it('should link the retried execution only after the save lands', async () => {
			executionPersistence.saveExecutionOutcome
				.mockRejectedValueOnce(connectionRefused())
				.mockResolvedValue({ updated: true, ended: true });

			const result = saveExecutionOutcome({
				executionId: 'exec-5',
				workflowId: 'wf-1',
				executionData: { finished: true, retryOf: 'original-5' },
			});
			expect(executionPersistence.updateExistingExecution).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1000);
			await result;

			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledTimes(1);
			expect(executionPersistence.updateExistingExecution).toHaveBeenCalledWith('original-5', {
				retrySuccessId: 'exec-5',
			});
		});
	});
});

describe('retryWhileDatabaseUnreachable', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('should return the first result without waiting', async () => {
		const write = vi.fn().mockResolvedValue('saved');

		await expect(retryWhileDatabaseUnreachable('exec-1', write)).resolves.toBe('saved');
		expect(write).toHaveBeenCalledTimes(1);
		expect(write).toHaveBeenCalledWith(false);
	});

	it('should tell each attempt whether it repeats an earlier one', async () => {
		const write = vi
			.fn()
			.mockRejectedValueOnce(connectionRefused())
			.mockRejectedValueOnce(connectionRefused())
			.mockResolvedValue('saved');

		const result = retryWhileDatabaseUnreachable('exec-1', write);
		await vi.advanceTimersByTimeAsync(3000);
		await result;

		expect(write.mock.calls).toEqual([[false], [true], [true]]);
	});

	it('should retry a lost connection until the write succeeds', async () => {
		const write = vi
			.fn()
			.mockRejectedValueOnce(connectionRefused())
			.mockRejectedValueOnce(
				new QueryFailedError('UPDATE', [], new Error('Connection terminated unexpectedly')),
			)
			.mockResolvedValue('saved');

		const result = retryWhileDatabaseUnreachable('exec-1', write);
		await vi.advanceTimersByTimeAsync(3000);

		await expect(result).resolves.toBe('saved');
		expect(write).toHaveBeenCalledTimes(3);
	});

	it('should double the wait between attempts up to 30 seconds', async () => {
		const write = vi.fn().mockRejectedValue(connectionRefused());
		void retryWhileDatabaseUnreachable('exec-1', write).catch(() => {});

		const attemptsAfter = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
		for (const [index, waitMs] of attemptsAfter.entries()) {
			await vi.advanceTimersByTimeAsync(waitMs - 1);
			expect(write).toHaveBeenCalledTimes(index + 1);
			await vi.advanceTimersByTimeAsync(1);
			expect(write).toHaveBeenCalledTimes(index + 2);
		}
	});

	it('should give up when the database stays unreachable for five minutes', async () => {
		const error = connectionRefused();
		const write = vi.fn().mockRejectedValue(error);

		const result = retryWhileDatabaseUnreachable('exec-1', write);
		const rejection = expect(result).rejects.toBe(error);
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

		await rejection;
		expect(write).toHaveBeenCalledTimes(15);
	});

	it('should not retry an error of the write itself', async () => {
		const error = new QueryFailedError(
			'UPDATE',
			[],
			Object.assign(new Error('value too long for type character varying(255)'), {
				code: '22001',
			}),
		);
		const write = vi.fn().mockRejectedValue(error);

		await expect(retryWhileDatabaseUnreachable('exec-1', write)).rejects.toBe(error);
		expect(write).toHaveBeenCalledTimes(1);
	});
});
