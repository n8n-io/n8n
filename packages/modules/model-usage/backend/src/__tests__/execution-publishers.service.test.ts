import type { Logger } from '@n8n/backend-common';
import type { Mock } from 'vitest';

import {
	type ModelUsageRepository,
	type WorkflowVersion,
	versionKey,
} from '../database/repositories/model-usage.repository';
import { ExecutionPublishers } from '../execution-publishers.service';

const TEN_MINUTES_MS = 10 * 60 * 1000;

/** The stored executions: their workflow, and the version that they run. */
const executions = [
	{ id: '1', workflowId: 'wf-1', workflowVersionId: 'v1' },
	{ id: '2', workflowId: 'wf-1', workflowVersionId: 'v1' },
	{ id: '3', workflowId: 'wf-1', workflowVersionId: 'v2' },
	{ id: '4', workflowId: 'wf-2', workflowVersionId: null },
];

describe('ExecutionPublishers', () => {
	/** The activations: version `v2` of `wf-1` has none. */
	let activations: Record<string, string>;
	let repository: { findWorkflowVersions: Mock; findPublishers: Mock };
	let executionPublishers: ExecutionPublishers;
	const logger = { warn: vi.fn(), scoped: vi.fn() };
	logger.scoped.mockReturnValue(logger);

	beforeEach(() => {
		vi.useFakeTimers();
		logger.warn.mockClear();
		activations = { 'wf-1:v1': 'publisher-of-v1' };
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
			findPublishers: vi.fn(
				async (versions: WorkflowVersion[]) =>
					new Map(
						versions
							.map(versionKey)
							.filter((key) => activations[key])
							.map((key) => [key, activations[key]]),
					),
			),
		};
		executionPublishers = new ExecutionPublishers(
			repository as unknown as ModelUsageRepository,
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
	});

	it('loads the executions and the publishers of their versions in one query each', async () => {
		await executionPublishers.publishersOf(new Set(['1', '2', '3']));

		expect(repository.findWorkflowVersions).toHaveBeenCalledTimes(1);
		expect(repository.findPublishers).toHaveBeenCalledTimes(1);
		expect(repository.findPublishers).toHaveBeenCalledWith(
			[
				{ workflowId: 'wf-1', versionId: 'v1' },
				{ workflowId: 'wf-1', versionId: 'v2' },
			],
			{},
		);
	});

	it('loads each found publisher once in ten minutes', async () => {
		await executionPublishers.publishersOf(new Set(['1']));
		vi.advanceTimersByTime(TEN_MINUTES_MS - 1);
		await executionPublishers.publishersOf(new Set(['2']));

		expect(repository.findPublishers).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(1);
		await executionPublishers.publishersOf(new Set(['1']));

		expect(repository.findPublishers).toHaveBeenCalledTimes(2);
	});

	it('looks again for the activation of a version that has none yet', async () => {
		await executionPublishers.publishersOf(new Set(['3']));
		activations['wf-1:v2'] = 'publisher-of-v2';

		await expect(executionPublishers.publishersOf(new Set(['3']))).resolves.toEqual(
			new Map([['3', 'publisher-of-v2']]),
		);
	});

	it('keeps the cached publishers when a lookup fails, and never throws', async () => {
		await executionPublishers.publishersOf(new Set(['1']));
		repository.findPublishers.mockRejectedValueOnce(new Error('database down'));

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
