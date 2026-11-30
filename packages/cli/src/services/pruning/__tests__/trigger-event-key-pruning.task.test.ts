import type { Logger } from '@n8n/backend-common';
import type { TriggerEventKeyRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { TriggerEventKeyPruningTask } from '../trigger-event-key-pruning.task';

const BATCH_SIZE = 500;

const logger = mock<Logger>({ scoped: vi.fn().mockReturnThis() });
const repository = mock<TriggerEventKeyRepository>();

let task: TriggerEventKeyPruningTask;
let signal: AbortSignal;

beforeEach(() => {
	vi.clearAllMocks();
	task = new TriggerEventKeyPruningTask(logger, repository);
	signal = new AbortController().signal;
});

describe('TriggerEventKeyPruningTask', () => {
	it('should be named trigger-event-key-pruning', () => {
		expect(task.name).toBe('trigger-event-key-pruning');
	});

	it('should run once for the cluster with retries and a takeover run on the fallback timer', () => {
		expect(task.target).toEqual({
			scope: 'cluster',
			scheduler: { retryOnFailure: true },
			leaderTimer: { runOnTakeover: true },
		});
	});

	it('should run every 10 minutes', () => {
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: 600 });
	});

	describe('run', () => {
		it('should delete one batch when it returns fewer rows than the batch size', async () => {
			repository.deleteExpired.mockResolvedValue(3);

			await task.run(signal);

			expect(repository.deleteExpired).toHaveBeenCalledTimes(1);
			expect(repository.deleteExpired).toHaveBeenCalledWith(BATCH_SIZE, {});
		});

		it('should call deleteExpired until a batch returns fewer rows than the batch size', async () => {
			repository.deleteExpired
				.mockResolvedValueOnce(BATCH_SIZE)
				.mockResolvedValueOnce(BATCH_SIZE)
				.mockResolvedValueOnce(120);

			await task.run(signal);

			expect(repository.deleteExpired).toHaveBeenCalledTimes(3);
		});

		it('should do one more call when a batch returns exactly the batch size', async () => {
			repository.deleteExpired.mockResolvedValueOnce(BATCH_SIZE).mockResolvedValueOnce(0);

			await task.run(signal);

			expect(repository.deleteExpired).toHaveBeenCalledTimes(2);
		});

		it('should stop looping when the signal is aborted', async () => {
			const controller = new AbortController();
			repository.deleteExpired.mockImplementation(async () => {
				controller.abort();
				return BATCH_SIZE;
			});

			await task.run(controller.signal);

			expect(repository.deleteExpired).toHaveBeenCalledTimes(1);
		});

		it('should not delete when the signal is already aborted', async () => {
			const controller = new AbortController();
			controller.abort();
			repository.deleteExpired.mockResolvedValue(BATCH_SIZE);

			await task.run(controller.signal);

			expect(repository.deleteExpired).not.toHaveBeenCalled();
		});

		it('should reject when a delete fails so the runner reports it', async () => {
			repository.deleteExpired.mockRejectedValue(new Error('DB error'));

			await expect(task.run(signal)).rejects.toThrow('DB error');
		});
	});
});
