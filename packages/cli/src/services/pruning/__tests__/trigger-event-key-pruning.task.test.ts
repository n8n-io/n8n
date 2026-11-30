import type { TriggerEventKeyRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { TriggerEventKeyPruningTask } from '../trigger-event-key-pruning.task';

const BATCH_SIZE = 500;

const repository = mock<TriggerEventKeyRepository>();

let task: TriggerEventKeyPruningTask;
let signal: AbortSignal;

beforeEach(() => {
	vi.clearAllMocks();
	task = new TriggerEventKeyPruningTask(repository);
	signal = new AbortController().signal;
});

describe('TriggerEventKeyPruningTask', () => {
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
	});
});
