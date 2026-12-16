import type { Logger } from '@n8n/backend-common';
import type { WorkflowPublishHistoryRepository } from '@n8n/db';
import type { Mock } from 'vitest';

import type { ModelUsageRepository } from '../database/repositories/model-usage.repository';
import { ExecutionPublishers } from '../execution-publishers.service';

const TEN_MINUTES_MS = 10 * 60 * 1000;

/** The stored executions: their workflow, and the version that they run. */
const executions = [
	{ id: '1', workflowId: 'wf-1', workflowVersionId: 'v1' },
	{ id: '2', workflowId: 'wf-1', workflowVersionId: 'v1' },
	{ id: '3', workflowId: 'wf-1', workflowVersionId: 'v2' },
	{ id: '4', workflowId: 'wf-2', workflowVersionId: null },
];

/** The activations: version `v2` of `wf-1` has none. */
let publishers: Record<string, string>;

describe('ExecutionPublishers', () => {
	let repository: { findWorkflowVersions: Mock };
	let publishHistoryRepository: { findLatestEvent: Mock };
	let executionPublishers: ExecutionPublishers;
	const logger = { warn: vi.fn(), scoped: vi.fn() };
	logger.scoped.mockReturnValue(logger);

	beforeEach(() => {
		vi.useFakeTimers();
		logger.warn.mockClear();
		publishers = { 'wf-1:v1': 'publisher-of-v1' };
		repository = {
			findWorkflowVersions: vi.fn(
				async (executionIds: string[]) =>
					new Map(
						executions
							.filter(({ id, workflowVersionId }) => executionIds.includes(id) && workflowVersionId)
							.map(({ id, workflowId, workflowVersionId }) => [
								id,
								{ workflowId, versionId: workflowVersionId },
							]),
					),
			),
		};
		publishHistoryRepository = {
			findLatestEvent: vi.fn(async (workflowId: string, versionId: string) => {
				const userId = publishers[`${workflowId}:${versionId}`];
				return userId ? { id: 1, userId } : null;
			}),
		};
		executionPublishers = new ExecutionPublishers(
			repository as unknown as ModelUsageRepository,
			publishHistoryRepository as unknown as WorkflowPublishHistoryRepository,
			logger as unknown as Logger,
		);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('gives the publisher of the exact version that each execution runs, and never guesses', async () => {
		const result = await executionPublishers.publishersOf(new Set(['1', '2', '3', '4', '99']));

		// 3: its version has no activation. 4: no stored version. 99: no such execution.
		expect(result).toEqual(
			new Map([
				['1', 'publisher-of-v1'],
				['2', 'publisher-of-v1'],
			]),
		);
		expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledWith(
			'wf-1',
			'v1',
			'activated',
		);
	});

	it('loads the executions in one query and each version once', async () => {
		await executionPublishers.publishersOf(new Set(['1', '2', '3']));

		expect(repository.findWorkflowVersions).toHaveBeenCalledTimes(1);
		expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledTimes(2);
	});

	it('loads each found publisher once in ten minutes', async () => {
		await executionPublishers.publishersOf(new Set(['1']));
		vi.advanceTimersByTime(TEN_MINUTES_MS - 1);
		await executionPublishers.publishersOf(new Set(['2']));

		expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(1);
		await executionPublishers.publishersOf(new Set(['1']));

		expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledTimes(2);
	});

	it('looks again for the activation of a version that has none yet', async () => {
		await executionPublishers.publishersOf(new Set(['3']));
		publishers['wf-1:v2'] = 'publisher-of-v2';

		await expect(executionPublishers.publishersOf(new Set(['3']))).resolves.toEqual(
			new Map([['3', 'publisher-of-v2']]),
		);
	});

	it('keeps the publishers it found when a later lookup fails, and never throws', async () => {
		publishHistoryRepository.findLatestEvent
			.mockResolvedValueOnce({ id: 1, userId: 'publisher-of-v1' })
			.mockRejectedValueOnce(new Error('database down'));

		const result = await executionPublishers.publishersOf(new Set(['1', '3']));

		expect(result).toEqual(new Map([['1', 'publisher-of-v1']]));
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('gives no publishers when the executions cannot be loaded, and loads them on the next call', async () => {
		repository.findWorkflowVersions.mockRejectedValueOnce(new Error('database down'));

		await expect(executionPublishers.publishersOf(new Set(['1']))).resolves.toEqual(new Map());
		expect(logger.warn).toHaveBeenCalledTimes(1);

		await expect(executionPublishers.publishersOf(new Set(['1']))).resolves.toEqual(
			new Map([['1', 'publisher-of-v1']]),
		);
	});
});
