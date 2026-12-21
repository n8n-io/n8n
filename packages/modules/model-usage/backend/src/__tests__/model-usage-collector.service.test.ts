import type { ModelUsageRecord } from '@n8n/ai-utilities/model-usage';
import type { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { QueryFailedError } from '@n8n/typeorm';
import type { Mock } from 'vitest';

import type {
	ModelUsageRepository,
	NewModelUsageRow,
} from '../database/repositories/model-usage.repository';
import { ModelUsageCollector } from '../model-usage-collector.service';
import type { ExecutionPublishers } from '../execution-publishers.service';
import type { ModelUsagePricing } from '../pricing/model-usage-pricing.service';

const FLUSH_INTERVAL_MS = 5_000;

/** An error of the database for a value that it never accepts, such as a text too long for its column. */
const refusedRowError = () =>
	new QueryFailedError('INSERT', [], Object.assign(new Error('value too long'), { code: '22001' }));

const record = (id: string, overrides: Partial<ModelUsageRecord> = {}): ModelUsageRecord => ({
	id,
	provider: 'openai',
	model: 'gpt-4o',
	providerResponseId: `resp-${id}`,
	inputTokens: 10,
	outputTokens: 5,
	startedAt: new Date('2026-12-15T10:00:00.000Z'),
	finishedAt: new Date('2026-12-15T10:00:01.500Z'),
	capturedBy: 'langchain',
	credential: { id: 'cred-1' },
	context: {
		callerType: 'node',
		workflowId: 'wf-1',
		executionId: 'exec-1',
		executionMode: 'manual',
		nodeName: 'Chat Model',
		nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
		projectId: 'project-1',
		userId: '11111111-1111-4111-8111-111111111111',
	},
	...overrides,
});

describe('ModelUsageCollector', () => {
	let repository: {
		insertIgnoringDuplicates: Mock<ModelUsageRepository['insertIgnoringDuplicates']>;
	};
	let executionPublishers: { publishersOf: Mock<ExecutionPublishers['publishersOf']> };
	let pricing: { priceRow: Mock<ModelUsagePricing['priceRow']> };
	let collector: ModelUsageCollector;
	let eventService: EventService;
	const logger = { warn: vi.fn(), error: vi.fn(), scoped: vi.fn() };
	logger.scoped.mockReturnValue(logger);

	/** The rows of every insert, in order. */
	const insertedRows = () =>
		repository.insertIgnoringDuplicates.mock.calls.flatMap(([rows]) => rows);

	beforeEach(() => {
		vi.useFakeTimers();
		repository = { insertIgnoringDuplicates: vi.fn().mockResolvedValue(undefined) };
		executionPublishers = { publishersOf: vi.fn().mockResolvedValue(new Map()) };
		pricing = { priceRow: vi.fn().mockReturnValue(null) };
		logger.warn.mockClear();
		logger.error.mockClear();
		eventService = new EventService();
		collector = new ModelUsageCollector(
			repository as unknown as ModelUsageRepository,
			executionPublishers as unknown as ExecutionPublishers,
			pricing as unknown as ModelUsagePricing,
			logger as unknown as Logger,
			eventService,
		);
		collector.start();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('takes a record without waiting for the database, and writes it within one flush interval', async () => {
		collector.write(record('call-1'));

		expect(repository.insertIgnoringDuplicates).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(insertedRows()).toEqual<NewModelUsageRow[]>([
			{
				callId: 'call-1',
				startedAt: new Date('2026-12-15T10:00:00.000Z'),
				finishedAt: new Date('2026-12-15T10:00:01.500Z'),
				durationMs: 1500,
				callerType: 'node',
				capturedBy: 'langchain',
				workflowId: 'wf-1',
				executionId: 'exec-1',
				executionMode: 'manual',
				nodeName: 'Chat Model',
				nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				agentId: null,
				threadId: null,
				projectId: 'project-1',
				userId: '11111111-1111-4111-8111-111111111111',
				accountableUserId: '11111111-1111-4111-8111-111111111111',
				credentialId: 'cred-1',
				managedBy: null,
				provider: 'openai',
				model: 'gpt-4o',
				providerResponseId: 'resp-call-1',
				inputTokens: 10,
				outputTokens: 5,
				reasoningTokens: 0,
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				cacheWriteLongTtlTokens: 0,
				usageEstimated: false,
				units: null,
				estimatedCostUsd: null,
			},
		]);
	});

	it('stores the reasoning tokens, the long cache writes and whether the counts are estimated', async () => {
		collector.write(
			record('call-1', {
				outputTokens: 20,
				reasoningTokens: 12,
				cacheWriteTokens: 30,
				cacheWriteLongTtlTokens: 10,
				usageEstimated: true,
			}),
		);
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(insertedRows()[0]).toMatchObject({
			reasoningTokens: 12,
			cacheWriteTokens: 30,
			cacheWriteLongTtlTokens: 10,
			usageEstimated: true,
		});
	});

	it('stores who manages the key of a call that no credential pays for', async () => {
		collector.write(record('call-1', { credential: { managedBy: 'aiGateway' } }));
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(insertedRows()[0]).toMatchObject({ credentialId: null, managedBy: 'aiGateway' });
	});

	it('makes the publisher of its execution accountable for a call without a user', async () => {
		const publisherId = '22222222-2222-4222-8222-222222222222';
		executionPublishers.publishersOf.mockResolvedValue(new Map([['101', publisherId]]));
		const withoutUser = (id: string, executionId: string) => {
			const base = record(id);
			return record(id, { context: { ...base.context, executionId, userId: undefined } });
		};

		collector.write(record('with-user'));
		collector.write(withoutUser('published', '101'));
		collector.write(withoutUser('not-published', '102'));
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(executionPublishers.publishersOf).toHaveBeenCalledWith(new Set(['101', '102']));
		expect(
			insertedRows().map(({ callId, userId, accountableUserId }) => ({
				callId,
				userId,
				accountableUserId,
			})),
		).toEqual([
			{
				callId: 'with-user',
				userId: '11111111-1111-4111-8111-111111111111',
				accountableUserId: '11111111-1111-4111-8111-111111111111',
			},
			{ callId: 'published', userId: null, accountableUserId: publisherId },
			{ callId: 'not-published', userId: null, accountableUserId: null },
		]);
	});

	it('does not look up publishers when every call has a user', async () => {
		collector.write(record('call-1'));
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(executionPublishers.publishersOf).not.toHaveBeenCalled();
	});

	it('stores the cost of each call, and NULL for a call that has no prices yet', async () => {
		pricing.priceRow.mockImplementation((row) => (row.model === 'gpt-4o' ? 0.25 : null));

		collector.write(record('priced'));
		collector.write(record('unpriced', { model: 'unknown-model' }));
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(
			insertedRows().map(({ callId, estimatedCostUsd }) => ({ callId, estimatedCostUsd })),
		).toEqual([
			{ callId: 'priced', estimatedCostUsd: 0.25 },
			{ callId: 'unpriced', estimatedCostUsd: null },
		]);
	});

	it('prices a call of a failed batch when it is written again, and keeps a price it has', async () => {
		repository.insertIgnoringDuplicates
			.mockRejectedValueOnce(new Error('database down'))
			.mockResolvedValue(undefined);
		pricing.priceRow
			.mockImplementation(() => 0.5)
			.mockImplementationOnce(() => 0.25)
			.mockImplementationOnce(() => null);
		collector.write(record('priced-first'));
		collector.write(record('priced-on-retry'));

		await vi.advanceTimersByTimeAsync(2 * FLUSH_INTERVAL_MS);

		expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(2);
		expect(
			repository.insertIgnoringDuplicates.mock.calls[1][0].map(({ callId, estimatedCostUsd }) => ({
				callId,
				estimatedCostUsd,
			})),
		).toEqual([
			{ callId: 'priced-first', estimatedCostUsd: 0.25 },
			{ callId: 'priced-on-retry', estimatedCostUsd: 0.5 },
		]);
		expect(pricing.priceRow).toHaveBeenCalledTimes(3);
	});

	it('writes a full batch at once, without waiting for the timer', async () => {
		for (let i = 0; i < 500; i++) collector.write(record(`call-${i}`));
		await vi.advanceTimersByTimeAsync(0);

		expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(1);
		expect(insertedRows()).toHaveLength(500);
	});

	it('writes a failed batch again, with a longer wait each time, until it succeeds', async () => {
		repository.insertIgnoringDuplicates
			.mockRejectedValueOnce(new Error('database down'))
			.mockRejectedValueOnce(new Error('database down'))
			.mockResolvedValue(undefined);
		collector.write(record('call-1'));

		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
		expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(1);
		// The first retry waits 5 seconds.
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
		expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(2);
		// The second retry waits 10 seconds, so the next timer tick is too early.
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
		expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(3);
		expect(repository.insertIgnoringDuplicates.mock.calls[2][0]).toEqual([
			expect.objectContaining({ callId: 'call-1' }),
		]);
	});

	it('drops and counts the records above the buffer limit while the database does not answer', async () => {
		// The first batch never finishes, so the records after it wait.
		repository.insertIgnoringDuplicates.mockReturnValue(new Promise(() => {}));
		for (let i = 0; i < 500; i++) collector.write(record(`batch-${i}`));
		await vi.advanceTimersByTimeAsync(0);

		for (let i = 0; i < 20_003; i++) collector.write(record(`wait-${i}`));

		expect(collector.droppedRecords).toBe(3);
		expect(logger.warn).toHaveBeenCalledWith(
			'Model usage records are dropped: too many wait for the database',
			expect.objectContaining({ dropped: 1 }),
		);
	});

	it('drops and counts a record that cannot be stored, and never throws', async () => {
		const broken = record('broken', { finishedAt: new Date('not a date') });

		expect(() => collector.write(broken)).not.toThrow();
		collector.write(record('call-1'));
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(collector.malformedRecords).toBe(1);
		expect(insertedRows().map((row) => row.callId)).toEqual(['call-1']);
	});

	it('drops and counts a row that the database refuses, and writes the other rows of its batch', async () => {
		repository.insertIgnoringDuplicates.mockImplementation(async (rows) => {
			if (rows.some((row) => row.callId === 'refused')) throw refusedRowError();
		});
		collector.write(record('call-1'));
		collector.write(record('refused'));
		collector.write(record('call-2'));

		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(collector.malformedRecords).toBe(1);
		const written = repository.insertIgnoringDuplicates.mock.calls
			.map(([rows]) => rows.map((row) => row.callId))
			.filter((callIds) => !callIds.includes('refused'));
		expect(written).toEqual([['call-1'], ['call-2']]);
		expect(logger.error).not.toHaveBeenCalled();
	});

	it('writes the rest of a batch later when the database fails while it writes the rows one by one', async () => {
		repository.insertIgnoringDuplicates
			.mockRejectedValueOnce(refusedRowError())
			.mockRejectedValueOnce(refusedRowError())
			.mockRejectedValueOnce(new Error('database down'))
			.mockResolvedValue(undefined);
		collector.write(record('refused'));
		collector.write(record('call-1'));

		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
		expect(collector.malformedRecords).toBe(1);

		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
		expect(repository.insertIgnoringDuplicates.mock.calls.at(-1)?.[0]).toEqual([
			expect.objectContaining({ callId: 'call-1' }),
		]);
	});

	it('logs a warning about records that cannot be stored at most once a minute', async () => {
		collector.write(record('broken-1', { finishedAt: new Date('not a date') }));
		collector.write(record('broken-2', { finishedAt: new Date('not a date') }));

		expect(collector.malformedRecords).toBe(2);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('stores a record that traveled as JSON, with its dates as text', async () => {
		// JSON turns dates into ISO text.
		const traveled = {
			...record('call-1'),
			startedAt: '2026-12-15T10:00:00.000Z',
			finishedAt: '2026-12-15T10:00:01.500Z',
		} as unknown as ModelUsageRecord;

		collector.write(traveled);
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(insertedRows()[0]).toMatchObject({
			finishedAt: new Date('2026-12-15T10:00:01.500Z'),
			durationMs: 1500,
		});
	});

	it('writes the buffer at shutdown, and each record after it at once', async () => {
		collector.write(record('call-1'));

		await collector.shutdown();
		expect(insertedRows().map((row) => row.callId)).toEqual(['call-1']);

		collector.write(record('call-2'));
		await vi.advanceTimersByTimeAsync(0);

		expect(insertedRows().map((row) => row.callId)).toEqual(['call-1', 'call-2']);
	});

	it('writes a failed batch at shutdown without waiting for the retry delay', async () => {
		repository.insertIgnoringDuplicates
			.mockRejectedValueOnce(new Error('database down'))
			.mockResolvedValue(undefined);
		collector.write(record('call-1'));
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		await collector.shutdown();

		expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(2);
	});

	it('writes at shutdown also when a write that runs at that moment fails', async () => {
		let failInsert: (error: Error) => void = () => {};
		repository.insertIgnoringDuplicates
			.mockImplementationOnce(
				async () =>
					await new Promise((_resolve, reject) => {
						failInsert = reject;
					}),
			)
			.mockResolvedValue(undefined);
		collector.write(record('call-1'));
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		const shutdown = collector.shutdown();
		failInsert(new Error('database down'));
		await shutdown;

		expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(2);
		expect(logger.warn).not.toHaveBeenCalledWith(
			'Model usage records are not saved yet at shutdown',
			expect.anything(),
		);
	});

	it('makes an execution that ends after shutdown wait until its records are written', async () => {
		await collector.writeBeforeExecutionEndsAtShutdown();
		expect(repository.insertIgnoringDuplicates).not.toHaveBeenCalled();

		await collector.shutdown();
		let finishInsert: () => void = () => {};
		repository.insertIgnoringDuplicates.mockImplementationOnce(
			async () =>
				await new Promise<void>((resolve) => {
					finishInsert = resolve;
				}),
		);
		collector.write(record('call-1'));

		let executionEnded = false;
		const executionEnd = collector.writeBeforeExecutionEndsAtShutdown().then(() => {
			executionEnded = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(executionEnded).toBe(false);

		finishInsert();
		await executionEnd;
		expect(insertedRows().map((row) => row.callId)).toEqual(['call-1']);
	});

	describe('health metrics', () => {
		/** The payloads of one event, in order. */
		const emitted = (event: string) => {
			const payloads: unknown[] = [];
			eventService.on(event as 'model-usage-call-captured', (payload) => payloads.push(payload));
			return payloads;
		};

		it('reports each captured call with its caller and its capture point', () => {
			const captured = emitted('model-usage-call-captured');

			collector.write(record('call-1'));
			collector.write(
				record('call-2', { capturedBy: 'http', context: { callerType: 'agent', agentId: 'a-1' } }),
			);

			expect(captured).toEqual([
				{ callerType: 'node', capturedBy: 'langchain' },
				{ callerType: 'agent', capturedBy: 'http' },
			]);
		});

		it('counts a record without a context or a capture point as unknown, and never throws', async () => {
			const captured = emitted('model-usage-call-captured');
			const withoutContext = { ...record('broken'), context: undefined };
			const { capturedBy: _, ...withoutCapturePoint } = record('call-1');

			expect(() => collector.write(withoutContext as unknown as ModelUsageRecord)).not.toThrow();
			collector.write(withoutCapturePoint);
			await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

			expect(captured).toEqual([
				{ callerType: 'unknown', capturedBy: 'langchain' },
				{ callerType: 'node', capturedBy: 'unknown' },
			]);
			expect(collector.malformedRecords).toBe(1);
			// The label is only for the metric: the row keeps no capture point.
			expect(insertedRows()).toEqual([
				expect.objectContaining({ callId: 'call-1', capturedBy: null }),
			]);
		});

		it('reports a model call without usage by its API format', () => {
			const withoutUsage = emitted('model-usage-call-without-usage');

			collector.countCallWithoutUsage('anthropic');

			expect(withoutUsage).toEqual([{ apiFormat: 'anthropic' }]);
		});

		it('reports the written rows and how many of them have no price', async () => {
			const written = emitted('model-usage-rows-written');

			collector.write(record('call-1'));
			collector.write(record('call-2'));
			await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

			expect(written).toEqual([{ count: 2, unpriced: 2 }]);
		});

		it('reports a failed write, and the rows when the retry stores them', async () => {
			const failed = emitted('model-usage-write-failed');
			const written = emitted('model-usage-rows-written');
			repository.insertIgnoringDuplicates
				.mockRejectedValueOnce(new Error('database down'))
				.mockResolvedValue(undefined);

			collector.write(record('call-1'));
			await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

			expect(failed).toHaveLength(1);
			expect(written).toEqual([]);

			await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

			expect(written).toEqual([{ count: 1, unpriced: 1 }]);
		});

		it('reports the records dropped because the buffer is full', async () => {
			const dropped = emitted('model-usage-records-dropped');
			repository.insertIgnoringDuplicates.mockReturnValue(new Promise(() => {}));
			for (let i = 0; i < 500; i++) collector.write(record(`batch-${i}`));
			await vi.advanceTimersByTimeAsync(0);

			for (let i = 0; i < 20_002; i++) collector.write(record(`wait-${i}`));

			expect(dropped).toEqual([{ reason: 'buffer_full' }, { reason: 'buffer_full' }]);
		});

		it('keeps capturing and writing when a metrics listener throws', async () => {
			const fail = () => {
				throw new Error('listener failed');
			};
			eventService.on('model-usage-call-captured', fail);
			eventService.on('model-usage-rows-written', fail);

			expect(() => collector.write(record('call-1'))).not.toThrow();
			await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);
			await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

			// The stored rows are not taken for a failed write, so they are not written again.
			expect(repository.insertIgnoringDuplicates).toHaveBeenCalledTimes(1);
			expect(insertedRows().map((row) => row.callId)).toEqual(['call-1']);
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('reports the records that cannot be stored, and the rows written beside them', async () => {
			const dropped = emitted('model-usage-records-dropped');
			const written = emitted('model-usage-rows-written');
			repository.insertIgnoringDuplicates.mockImplementation(async (rows) => {
				if (rows.some((row) => row.callId === 'refused')) throw refusedRowError();
			});

			collector.write(record('broken', { finishedAt: new Date('not a date') }));
			collector.write(record('call-1'));
			collector.write(record('refused'));
			await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

			expect(dropped).toEqual([{ reason: 'unstorable' }, { reason: 'unstorable' }]);
			expect(written).toEqual([{ count: 1, unpriced: 1 }]);
		});
	});
});
