import type { Logger } from '@n8n/backend-common';
import type { WorkflowPublishHistoryRepository } from '@n8n/db';
import type { Mock } from 'vitest';

import { WorkflowPublishers } from '../workflow-publishers.service';

const TEN_MINUTES_MS = 10 * 60 * 1000;

describe('WorkflowPublishers', () => {
	let repository: {
		findPublisherUserId: Mock<WorkflowPublishHistoryRepository['findPublisherUserId']>;
	};
	let workflowPublishers: WorkflowPublishers;
	const logger = { warn: vi.fn(), scoped: vi.fn() };
	logger.scoped.mockReturnValue(logger);

	beforeEach(() => {
		vi.useFakeTimers();
		logger.warn.mockClear();
		repository = {
			findPublisherUserId: vi.fn(async (workflowId: string) =>
				workflowId === 'wf-unpublished' ? undefined : `publisher-of-${workflowId}`,
			),
		};
		workflowPublishers = new WorkflowPublishers(
			repository as unknown as WorkflowPublishHistoryRepository,
			logger as unknown as Logger,
		);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('gives the publisher of each workflow that has one', async () => {
		const publishers = await workflowPublishers.publishersOf(['wf-1', 'wf-unpublished']);

		expect(publishers).toEqual(new Map([['wf-1', 'publisher-of-wf-1']]));
	});

	it('loads each workflow once in ten minutes, also one without a publisher', async () => {
		await workflowPublishers.publishersOf(['wf-1', 'wf-unpublished']);
		vi.advanceTimersByTime(TEN_MINUTES_MS - 1);
		await workflowPublishers.publishersOf(['wf-1', 'wf-unpublished']);

		expect(repository.findPublisherUserId).toHaveBeenCalledTimes(2);

		vi.advanceTimersByTime(1);
		await workflowPublishers.publishersOf(['wf-1']);

		expect(repository.findPublisherUserId).toHaveBeenCalledTimes(3);
	});

	it('leaves out the workflows it cannot load, never throws, and loads them on the next call', async () => {
		await workflowPublishers.publishersOf(['wf-1']);
		repository.findPublisherUserId.mockRejectedValueOnce(new Error('database down'));

		const publishers = await workflowPublishers.publishersOf(['wf-2', 'wf-3', 'wf-1']);

		// After the first failure it stops loading, but still gives the publishers it knows.
		expect(publishers).toEqual(new Map([['wf-1', 'publisher-of-wf-1']]));
		expect(repository.findPublisherUserId).toHaveBeenCalledTimes(2);
		expect(logger.warn).toHaveBeenCalledTimes(1);

		await expect(workflowPublishers.publishersOf(['wf-2', 'wf-3'])).resolves.toEqual(
			new Map([
				['wf-2', 'publisher-of-wf-2'],
				['wf-3', 'publisher-of-wf-3'],
			]),
		);
	});
});
