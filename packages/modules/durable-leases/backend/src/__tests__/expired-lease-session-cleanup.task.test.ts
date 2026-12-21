import { clusterTarget, intervalFromSeconds } from '@n8n/decorators';
import type { Logger } from '@n8n/backend-common';
import type { LeaseKindRepository, LeaseSessionRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { ExpiredLeaseSessionCleanupTask } from '../expired-lease-session-cleanup.task';

describe('ExpiredLeaseSessionCleanupTask', () => {
	const BATCH_SIZE = 1000;
	const leaseKindRepository = mock<LeaseKindRepository>();
	const leaseSessionRepository = mock<LeaseSessionRepository>();
	const task = new ExpiredLeaseSessionCleanupTask(
		leaseKindRepository,
		leaseSessionRepository,
		mock<Logger>(),
	);

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it('deletes in batches for each kind until a batch is short', async () => {
		leaseKindRepository.fetchKinds.mockResolvedValue(['kind-a', 'kind-b']);
		leaseSessionRepository.deleteLongExpiredBatch
			.mockResolvedValueOnce(BATCH_SIZE)
			.mockResolvedValueOnce(3)
			.mockResolvedValueOnce(BATCH_SIZE)
			.mockResolvedValueOnce(0);

		await task.run(new AbortController().signal);

		const calledKinds = leaseSessionRepository.deleteLongExpiredBatch.mock.calls.map(
			([kind, limit]) => [kind, limit],
		);
		expect(calledKinds).toEqual([
			['kind-a', BATCH_SIZE],
			['kind-a', BATCH_SIZE],
			['kind-b', BATCH_SIZE],
			['kind-b', BATCH_SIZE],
		]);
	});

	it('stops between batches when the signal aborts', async () => {
		const controller = new AbortController();
		leaseKindRepository.fetchKinds.mockResolvedValue(['kind-a', 'kind-b']);
		leaseSessionRepository.deleteLongExpiredBatch.mockImplementation(async () => {
			controller.abort();
			return await Promise.resolve(BATCH_SIZE);
		});

		await task.run(controller.signal);

		expect(leaseSessionRepository.deleteLongExpiredBatch).toHaveBeenCalledTimes(1);
	});

	it('runs every 600 s', () => {
		expect(task.schedule).toEqual(intervalFromSeconds(600));
	});

	it('runs once for the cluster and retries on failure', () => {
		expect(task.target).toEqual(clusterTarget({ scheduler: { retryOnFailure: true } }));
	});
});
