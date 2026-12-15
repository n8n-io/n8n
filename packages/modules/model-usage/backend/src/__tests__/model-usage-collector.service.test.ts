import type { ModelUsageRecord } from '@n8n/ai-utilities/model-usage';
import type { Mock } from 'vitest';
import type { Logger } from '@n8n/backend-common';

import type {
	ModelUsageRepository,
	NewModelUsageRow,
} from '../database/repositories/model-usage.repository';
import { ModelUsageCollector } from '../model-usage-collector.service';

const FLUSH_INTERVAL_MS = 5_000;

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
	let collector: ModelUsageCollector;
	const logger = { warn: vi.fn(), error: vi.fn(), scoped: vi.fn() };
	logger.scoped.mockReturnValue(logger);

	/** The rows of every insert, in order. */
	const insertedRows = () =>
		repository.insertIgnoringDuplicates.mock.calls.flatMap(([rows]) => rows);

	beforeEach(() => {
		vi.useFakeTimers();
		repository = { insertIgnoringDuplicates: vi.fn().mockResolvedValue(undefined) };
		logger.warn.mockClear();
		collector = new ModelUsageCollector(
			repository as unknown as ModelUsageRepository,
			logger as unknown as Logger,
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
				cacheReadTokens: 0,
				cacheWriteTokens: 0,
				units: null,
				estimatedCostUsd: null,
			},
		]);
	});

	it('stores who manages the key of a call that no credential pays for', async () => {
		collector.write(record('call-1', { credential: { managedBy: 'aiGateway' } }));
		await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS);

		expect(insertedRows()[0]).toMatchObject({ credentialId: null, managedBy: 'aiGateway' });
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
});
