import type { Logger } from '@n8n/backend-common';
import type { LeaseSessionRepository } from '@n8n/db';
import { clusterTarget, intervalFromSeconds } from '@n8n/decorators';
import { mock } from 'vitest-mock-extended';

import { ExpiredLeaseSessionCleanupTask } from '../expired-lease-session-cleanup.task';

describe('ExpiredLeaseSessionCleanupTask', () => {
	const leaseSessionRepository = mock<LeaseSessionRepository>();
	const logger = mock<Logger>();
	const task = new ExpiredLeaseSessionCleanupTask(leaseSessionRepository, logger);

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it('deletes long-expired sessions with the run signal and logs the count', async () => {
		const signal = new AbortController().signal;
		leaseSessionRepository.deleteLongExpired.mockResolvedValue(7);

		await task.run(signal);

		expect(leaseSessionRepository.deleteLongExpired).toHaveBeenCalledWith(signal);
		expect(logger.debug).toHaveBeenCalledWith('Deleted long-expired lease sessions', { count: 7 });
	});

	it('runs every 10 minutes', () => {
		expect(task.schedule).toEqual(intervalFromSeconds(10 * 60));
	});

	it('runs once for the cluster and retries on failure', () => {
		expect(task.target).toEqual(clusterTarget({ scheduler: { retryOnFailure: true } }));
	});
});
