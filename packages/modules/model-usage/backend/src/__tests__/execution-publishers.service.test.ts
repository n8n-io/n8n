import type { Logger } from '@n8n/backend-common';
import type { ExecutionRepository, WorkflowPublishHistoryRepository } from '@n8n/db';
import type { Mock } from 'vitest';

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
const publishers: Record<string, string> = { 'wf-1:v1': 'publisher-of-v1' };

describe('ExecutionPublishers', () => {
	let executionRepository: { find: Mock };
	let publishHistoryRepository: { findLatestEvent: Mock };
	let executionPublishers: ExecutionPublishers;
	const logger = { warn: vi.fn(), scoped: vi.fn() };
	logger.scoped.mockReturnValue(logger);

	beforeEach(() => {
		vi.useFakeTimers();
		logger.warn.mockClear();
		executionRepository = {
			find: vi.fn(async ({ where }: { where: { id: { value: string[] } } }) =>
				executions.filter((execution) => where.id.value.includes(execution.id)),
			),
		};
		publishHistoryRepository = {
			findLatestEvent: vi.fn(async (workflowId: string, versionId: string) => {
				const userId = publishers[`${workflowId}:${versionId}`];
				return userId ? { id: 1, userId } : null;
			}),
		};
		executionPublishers = new ExecutionPublishers(
			executionRepository as unknown as ExecutionRepository,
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

		expect(executionRepository.find).toHaveBeenCalledTimes(1);
		expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledTimes(2);
	});

	it('does not query the database for an execution ID that is not a number', async () => {
		const result = await executionPublishers.publishersOf(new Set(['exec-1']));

		expect(result).toEqual(new Map());
		expect(executionRepository.find).not.toHaveBeenCalled();
	});

	it('loads each execution and version once in ten minutes, also when it has no publisher', async () => {
		await executionPublishers.publishersOf(new Set(['1', '3']));
		vi.advanceTimersByTime(TEN_MINUTES_MS - 1);
		await executionPublishers.publishersOf(new Set(['1', '3']));

		expect(executionRepository.find).toHaveBeenCalledTimes(1);
		expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledTimes(2);

		vi.advanceTimersByTime(1);
		await executionPublishers.publishersOf(new Set(['1']));

		expect(executionRepository.find).toHaveBeenCalledTimes(2);
		expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledTimes(3);
	});

	it('leaves out what it cannot load, never throws, and loads it on the next call', async () => {
		await executionPublishers.publishersOf(new Set(['1']));
		executionRepository.find.mockRejectedValueOnce(new Error('database down'));

		const result = await executionPublishers.publishersOf(new Set(['1', '2']));

		// The known execution keeps its publisher.
		expect(result).toEqual(new Map([['1', 'publisher-of-v1']]));
		expect(logger.warn).toHaveBeenCalledTimes(1);

		await expect(executionPublishers.publishersOf(new Set(['2']))).resolves.toEqual(
			new Map([['2', 'publisher-of-v1']]),
		);
	});
});
