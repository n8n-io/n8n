import { ExecutionRetentionService } from '@n8n/backend-services';
/* eslint-disable id-denylist */
/* eslint-disable @typescript-eslint/unbound-method */

import {
	type EventService,
	type ExecutionLedger,
	CorruptedExecutionDataError,
	type ExecutionDataJsonStore,
	type ExecutionDataPayload,
} from '@n8n/backend-services';
import type { DatabaseConfig, ExecutionsConfig } from '@n8n/config';
import {
	ExecutionEntity,
	In,
	Not,
	type CreateExecutionPayload,
	type EntityManager,
	type ExecutionRepository,
	type OperationContext,
	type Transaction,
} from '@n8n/db';
import { type FindOperator, QueryFailedError } from '@n8n/typeorm';
import type { BinaryDataService, ErrorReporter, StorageConfig } from 'n8n-core';
import type { IBinaryData, IRunExecutionData, IWorkflowBase } from 'n8n-workflow';
import { createEmptyRunExecutionData } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { DuplicateExecutionError } from '@/errors/duplicate-execution.error';
import type { DbStore } from '@/executions/execution-data/db-store';
import { MissingExecutionDataError } from '@/executions/execution-data/missing-execution-data.error';
import { UnreadableRunDataError } from '@/executions/execution-data/unreadable-run-data.error';
import { ExecutionPersistence } from '@/executions/execution-persistence';

const affected = (count: number) => ({ affected: count, raw: [], generatedMaps: [] });

describe('ExecutionPersistence', () => {
	const executionRepository = mock<ExecutionRepository>();
	const binaryDataService = mock<BinaryDataService>();
	const jsonStore = mock<ExecutionDataJsonStore>();
	const dbStore = mock<DbStore>();
	const errorReporter = mock<ErrorReporter>();
	const eventService = mock<EventService>();
	const disabledLedger = mock<ExecutionLedger>({ isEnabled: false });
	const executionLedger = mock<ExecutionLedger>({ isEnabled: true });
	const executionsConfig = mock<ExecutionsConfig>({
		pruneData: true,
		pruneDataHardDeleteBuffer: 1,
	});

	/** Rows that the delete lookup returns. An id without an entry reads as a `db` row. */
	const storedRows = new Map<
		string,
		{ workflowId: string; storedAt: string; bundleFileName: string }
	>();
	const storeRows = (
		targets: Array<{
			executionId: string;
			workflowId: string;
			storedAt: string;
			bundleFileName?: string;
		}>,
	) => {
		for (const { executionId, workflowId, storedAt, bundleFileName } of targets) {
			storedRows.set(executionId, {
				workflowId,
				storedAt,
				bundleFileName: bundleFileName ?? 'bundle.json',
			});
		}
	};

	beforeEach(() => {
		vi.clearAllMocks();
		executionRepository.reserveId.mockResolvedValue('exec-1');
		storedRows.clear();
		executionRepository.find.mockImplementation(
			async (options) =>
				((options?.where as { id: FindOperator<string> }).id.value as unknown as string[]).map(
					(id) => ({
						id,
						...(storedRows.get(id) ?? {
							workflowId: 'wf-1',
							storedAt: 'db',
							bundleFileName: 'bundle.json',
						}),
					}),
				) as never,
		);
		executionRepository.deleteWithBundleFileNames.mockResolvedValue([]);
	});

	const workflowData = mock<IWorkflowBase>({
		id: 'workflow-123',
		name: 'Test Workflow',
		nodes: [],
		connections: {},
		versionId: 'version-abc',
	});

	const runData = createEmptyRunExecutionData();

	/** Build run data carrying the given binary maps on one node's main output items. */
	const runDataWithBinary = (
		binaryMaps: Array<Record<string, Partial<IBinaryData>>>,
	): IRunExecutionData => {
		const data = createEmptyRunExecutionData();
		data.resultData.runData = {
			Node: [{ data: { main: [binaryMaps.map((b) => ({ json: {}, binary: b }))] } }],
		} as unknown as IRunExecutionData['resultData']['runData'];
		return data;
	};

	const createMockTransaction = () => {
		const mockTx = mock<EntityManager>();
		mockTx.insert.mockResolvedValue({
			identifiers: [{ id: 'exec-1' }],
			generatedMaps: [],
			raw: {},
		});
		mockTx.update.mockResolvedValue({ affected: 1, generatedMaps: [], raw: {} });
		mockTx.delete.mockResolvedValue({ affected: 1, raw: {} });
		mockTx.createQueryBuilder.mockReturnValue(createMockInsertBuilder() as never);
		return mockTx;
	};

	const createMockInsertBuilder = () => {
		const builder = {
			inserted: {} as Record<string, unknown>,
			insert: vi.fn(() => builder),
			into: vi.fn(() => builder),
			values: vi.fn((values: Record<string, unknown>) => {
				builder.inserted = values;
				return builder;
			}),
			execute: vi.fn(async () => ({
				identifiers: [{ id: builder.inserted.id }],
				generatedMaps: [],
				raw: {},
			})),
		};
		return builder;
	};

	const createMockTx = (tx: EntityManager) =>
		vi.fn().mockImplementation(async <T>(cb: (em: EntityManager) => Promise<T>) => await cb(tx));

	const txCtx: OperationContext = { trx: mock<Transaction>() };

	const createMockRunInTransaction = (tx: EntityManager) =>
		vi
			.fn()
			.mockImplementation(
				async <T>(
					_ctx: OperationContext,
					cb: (em: EntityManager, ctx: OperationContext) => Promise<T>,
				) => await cb(tx, txCtx),
			) as unknown as typeof executionRepository.runInTransaction;

	const createPersistenceService = (
		modeTag: 'db' | 'fs' | 's3' | 'az',
		dbType: DatabaseConfig['type'] = 'postgresdb',
		ledger = disabledLedger,
		retention = new ExecutionRetentionService(),
	) =>
		new ExecutionPersistence(
			executionRepository,
			binaryDataService,
			jsonStore,
			dbStore,
			mock<StorageConfig>({ modeTag }),
			executionsConfig,
			mock<DatabaseConfig>({ type: dbType }),
			retention,
			errorReporter,
			eventService,
			ledger,
		);

	it('keeps retained execution payloads when deletion is requested', async () => {
		const retention = new ExecutionRetentionService();
		retention.register('consumer', async () => ['123']);
		const service = createPersistenceService('fs', 'postgresdb', disabledLedger, retention);
		await expect(
			service.hardDelete({ executionId: '123', workflowId: 'workflow', storedAt: 'fs' }),
		).rejects.toThrow('required by pending work');
		expect(binaryDataService.deleteMany).not.toHaveBeenCalled();
		expect(jsonStore.delete).not.toHaveBeenCalled();
		expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
	});

	it('checks retention for every target before the first batch of a criteria delete', async () => {
		const retention = new ExecutionRetentionService();
		retention.register('consumer', async () => ['exec-2']);
		const service = createPersistenceService('db', 'postgresdb', disabledLedger, retention);
		const { hardDeletionBatchSize } = executionRepository;
		Object.assign(executionRepository, { hardDeletionBatchSize: 1 });
		onTestFinished(() => {
			Object.assign(executionRepository, { hardDeletionBatchSize });
		});
		executionRepository.findExecutionsToDelete.mockResolvedValue([
			{ workflowId: 'wf-1', executionId: 'exec-1', storedAt: 'db' },
			{ workflowId: 'wf-1', executionId: 'exec-2', storedAt: 'db' },
		]);

		await expect(
			service.hardDeleteBy({
				filters: {},
				accessibleWorkflowIds: ['wf-1'],
				deleteConditions: { ids: ['exec-1', 'exec-2'] },
			}),
		).rejects.toThrow('required by pending work');
		expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
	});

	it('checks retention for the workflow before the first batch of a workflow delete', async () => {
		const retention = new ExecutionRetentionService();
		retention.register('consumer', async () => ['exec-2']);
		const service = createPersistenceService('db', 'postgresdb', disabledLedger, retention);
		executionRepository.hasWorkflowExecutionAmong.mockResolvedValue(true);

		await expect(service.hardDeleteByWorkflowId('wf-1')).rejects.toThrow(
			'required by pending work',
		);
		expect(executionRepository.hasWorkflowExecutionAmong).toHaveBeenCalledWith('wf-1', ['exec-2']);
		expect(executionRepository.findForDeletionByWorkflowId).not.toHaveBeenCalled();
		expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
	});

	describe('create', () => {
		const createPayload: CreateExecutionPayload = {
			data: runData,
			workflowData,
			mode: 'manual',
			finished: false,
			status: 'new',
			workflowId: 'workflow-123',
		};

		describe('caller-supplied operation context', () => {
			const executionPersistence = createPersistenceService('db');

			// A caller's context must reach the repository untouched, otherwise the insert
			// opens a transaction of its own and stops being atomic with the caller's work.
			it("runs the insert in the caller's context, defaulting to a root context", async () => {
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);
				const ctx: OperationContext = { trx: mock<Transaction>() };

				expect(await executionPersistence.createRecordWithoutRun(createPayload, ctx)).toBe(
					'exec-1',
				);
				expect(await executionPersistence.createRecordWithoutRun(createPayload)).toBe('exec-1');

				expect(executionRepository.runInTransaction).toHaveBeenNthCalledWith(
					1,
					ctx,
					expect.any(Function),
				);
				expect(executionRepository.runInTransaction).toHaveBeenNthCalledWith(
					2,
					{},
					expect.any(Function),
				);
			});
		});

		describe('database mode', () => {
			const executionPersistence = createPersistenceService('db');

			it('should create execution with `storedAt: db` and write data via dbStore in the transaction', async () => {
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

				const executionId = await executionPersistence.createRecordWithoutRun(createPayload);

				expect(executionId).toBe('exec-1');
				expect(mockTx.insert).toHaveBeenCalledWith(
					ExecutionEntity,
					expect.objectContaining({
						storedAt: 'db',
						mode: 'manual',
						finished: false,
						status: 'new',
						workflowId: 'workflow-123',
						createdAt: expect.any(Date) as Date,
					}),
				);
				expect(mockTx.insert).toHaveBeenCalledTimes(1);
				expect(dbStore.write).toHaveBeenCalledWith(
					{ workflowId: 'workflow-123', executionId: 'exec-1' },
					expect.objectContaining({
						data: expect.any(String) as string,
						workflowVersionId: 'version-abc',
					}),
					mockTx,
				);
				expect(jsonStore.write).not.toHaveBeenCalled();
			});

			it('calls onInserted with the new ID in the insert transaction', async () => {
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);
				const onInserted = vi.fn(async () => {
					// The transaction has not committed yet, so other connections cannot see the row.
					expect(mockTx.insert).toHaveBeenCalledOnce();
					expect(dbStore.write).not.toHaveBeenCalled();
				});

				await executionPersistence.createRecordWithoutRun(createPayload, {}, { onInserted });

				expect(onInserted).toHaveBeenCalledExactlyOnceWith('exec-1');
			});

			it('persists the byte size the store reports and emits it on the write event', async () => {
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);
				dbStore.write.mockResolvedValue(4321);

				await executionPersistence.createRecordWithoutRun(createPayload);

				// size is whatever the store reports, persisted after the timed write (not on the insert)
				expect(mockTx.update).toHaveBeenCalledWith(
					ExecutionEntity,
					{ id: 'exec-1' },
					{ jsonSizeBytes: 4321, binaryDataSizeBytes: 0 },
				);
				expect(eventService.emit).toHaveBeenCalledWith(
					'execution-data-write',
					expect.objectContaining({ jsonSizeBytes: 4321, workflowId: 'workflow-123' }),
				);
			});

			it('persists binaryDataSizeBytes: offloaded blobs deduped by id, inline binary excluded', async () => {
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);
				dbStore.write.mockResolvedValue(4321);

				await executionPersistence.createRecordWithoutRun({
					...createPayload,
					data: runDataWithBinary([
						{ a: { id: 'fs:1', bytes: 100 }, b: { id: 'fs:2', bytes: 50 } },
						{ a: { id: 'fs:1', bytes: 100 } }, // same blob referenced again — counted once
						{ c: { bytes: 999 } }, // inline (no id) — excluded, lives in jsonSizeBytes
					]),
				});

				expect(mockTx.update).toHaveBeenCalledWith(
					ExecutionEntity,
					{ id: 'exec-1' },
					{ jsonSizeBytes: 4321, binaryDataSizeBytes: 150 },
				);
			});

			it('records the workflow version id on the entity from the workflow snapshot', async () => {
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

				await executionPersistence.createRecordWithoutRun(createPayload);

				expect(mockTx.insert).toHaveBeenCalledWith(
					ExecutionEntity,
					expect.objectContaining({ workflowVersionId: 'version-abc' }),
				);
			});

			it('records a null workflow version id when the workflow has no version', async () => {
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

				await executionPersistence.createRecordWithoutRun({
					...createPayload,
					workflowData: { ...workflowData, versionId: undefined },
				});

				expect(mockTx.insert).toHaveBeenCalledWith(
					ExecutionEntity,
					expect.objectContaining({ workflowVersionId: null }),
				);
			});
		});

		describe('filesystem mode', () => {
			const executionPersistence = createPersistenceService('fs');
			const newFileName = expect.stringMatching(/^bundle-[0-9a-f]{16}\.json$/) as string;

			beforeEach(() => {
				jsonStore.write.mockReset().mockResolvedValue(123);
				executionRepository.findOne.mockReset();
				executionRepository.runInTransaction = createMockRunInTransaction(createMockTransaction());
			});

			it('writes to a new file under the reserved id before the insert transaction', async () => {
				const mockTx = createMockTransaction();
				const insert = createMockInsertBuilder();
				mockTx.createQueryBuilder.mockReturnValue(insert as never);
				executionRepository.runInTransaction = vi.fn(
					async (
						_ctx: OperationContext,
						callback: (em: EntityManager, ctx: OperationContext) => Promise<unknown>,
					) => {
						expect(jsonStore.write).toHaveBeenCalledOnce();
						return await callback(mockTx, txCtx);
					},
				) as unknown as typeof executionRepository.runInTransaction;

				const executionId = await executionPersistence.createRecordWithoutRun(createPayload);

				expect(executionId).toBe('exec-1');
				expect(jsonStore.write).toHaveBeenCalledWith(
					{ workflowId: 'workflow-123', executionId: 'exec-1', bundleFileName: newFileName },
					expect.objectContaining({
						workflowData: {
							id: workflowData.id,
							name: workflowData.name,
							nodes: workflowData.nodes,
							connections: workflowData.connections,
							settings: workflowData.settings,
							nodeGroups: workflowData.nodeGroups,
						},
						workflowVersionId: 'version-abc',
					}),
					'fs',
				);
				const [written] = jsonStore.write.mock.calls[0];
				expect(insert.into).toHaveBeenCalledWith(ExecutionEntity, expect.arrayContaining(['id']));
				expect(insert.inserted).toMatchObject({
					id: 'exec-1',
					storedAt: 'fs',
					bundleFileName: written.bundleFileName,
					jsonSizeBytes: 123,
					binaryDataSizeBytes: 0,
				});
				expect(mockTx.update).not.toHaveBeenCalled();
				expect(mockTx.insert).not.toHaveBeenCalled();
			});

			it('propagates a write failure without opening the insert transaction', async () => {
				const writeError = new Error('Filesystem write failed');
				jsonStore.write.mockRejectedValue(writeError);

				await expect(executionPersistence.createRecordWithoutRun(createPayload)).rejects.toBe(
					writeError,
				);

				expect(executionRepository.runInTransaction).not.toHaveBeenCalled();
				// A failed write can still have stored the file.
				const [ref] = jsonStore.write.mock.calls[0];
				expect(jsonStore.delete).toHaveBeenCalledWith([{ ...ref, storedAt: 'fs' }]);
			});

			it('deletes the written file when the insert transaction fails', async () => {
				const insertError = new Error('Insert failed');
				executionRepository.runInTransaction = vi
					.fn()
					.mockRejectedValue(insertError) as unknown as typeof executionRepository.runInTransaction;
				executionRepository.findOne.mockResolvedValue(null);

				await expect(executionPersistence.createRecordWithoutRun(createPayload)).rejects.toBe(
					insertError,
				);

				const [written] = jsonStore.write.mock.calls[0];
				expect(jsonStore.delete).toHaveBeenCalledWith([
					expect.objectContaining({ ...written, storedAt: 'fs' }),
				]);
			});

			it('keeps the written file when the row that points to it committed', async () => {
				const commitError = new Error('Connection lost after commit');
				executionRepository.runInTransaction = vi
					.fn()
					.mockRejectedValue(commitError) as unknown as typeof executionRepository.runInTransaction;
				executionRepository.findOne.mockImplementation(async () => {
					const [written] = jsonStore.write.mock.calls[0];
					return { id: 'exec-1', bundleFileName: written.bundleFileName } as ExecutionEntity;
				});

				await expect(executionPersistence.createRecordWithoutRun(createPayload)).rejects.toBe(
					commitError,
				);

				expect(jsonStore.delete).not.toHaveBeenCalled();
			});

			it('inserts data that the caller wrote and leaves its cleanup to the caller', async () => {
				const writtenData =
					await executionPersistence.writeExecutionDataBeforeInsert(createPayload);
				jsonStore.write.mockClear();
				executionRepository.reserveId.mockClear();
				const insertError = new Error('Insert failed');
				executionRepository.runInTransaction = vi
					.fn()
					.mockRejectedValue(insertError) as unknown as typeof executionRepository.runInTransaction;

				await expect(
					executionPersistence.createRecordWithoutRun(createPayload, txCtx, { writtenData }),
				).rejects.toBe(insertError);

				expect(executionRepository.reserveId).not.toHaveBeenCalled();
				expect(jsonStore.write).not.toHaveBeenCalled();
				expect(jsonStore.delete).not.toHaveBeenCalled();
			});

			it('discards written data that no row points to', async () => {
				const writtenData =
					await executionPersistence.writeExecutionDataBeforeInsert(createPayload);
				executionRepository.findOne.mockResolvedValue(null);

				await executionPersistence.deleteIfUnreferenced(writtenData);

				expect(jsonStore.delete).toHaveBeenCalledWith([writtenData]);
			});
		});

		describe('deduplication key handling', () => {
			const executionPersistence = createPersistenceService('db');

			const makeUniqueViolationError = (
				message = 'duplicate key value violates unique constraint on deduplicationKey',
			) => {
				const driverError = Object.assign(new Error(message), { code: '23505' });
				return new QueryFailedError('Query', [], driverError);
			};

			it('converts unique-violation into DuplicateExecutionError when payload has a deduplicationKey', async () => {
				const uniqueViolation = makeUniqueViolationError();
				executionRepository.runInTransaction.mockRejectedValue(uniqueViolation);

				const payloadWithKey: CreateExecutionPayload = {
					...createPayload,
					deduplicationKey: 'wf-1:node-1:1700000000000',
				};

				await expect(
					executionPersistence.createRecordWithoutRun(payloadWithKey),
				).rejects.toBeInstanceOf(DuplicateExecutionError);
				await expect(
					executionPersistence.createRecordWithoutRun(payloadWithKey),
				).rejects.toMatchObject({
					deduplicationKey: 'wf-1:node-1:1700000000000',
					cause: uniqueViolation,
				});
			});

			it('rethrows original unique-violation when payload has no deduplicationKey', async () => {
				const uniqueViolation = makeUniqueViolationError();
				executionRepository.runInTransaction.mockRejectedValue(uniqueViolation);

				await expect(executionPersistence.createRecordWithoutRun(createPayload)).rejects.toBe(
					uniqueViolation,
				);
			});

			it('rethrows non-unique-violation QueryFailedError unchanged', async () => {
				const otherError = new QueryFailedError(
					'Query',
					[],
					Object.assign(new Error('not null'), { code: '23502' }),
				);
				executionRepository.runInTransaction.mockRejectedValue(otherError);

				const payloadWithKey: CreateExecutionPayload = {
					...createPayload,
					deduplicationKey: 'wf-1:node-1:1700000000000',
				};

				await expect(executionPersistence.createRecordWithoutRun(payloadWithKey)).rejects.toBe(
					otherError,
				);
			});

			it('rethrows unique-violation on a different column unchanged', async () => {
				const otherUniqueViolation = makeUniqueViolationError(
					'duplicate key value violates unique constraint on someOtherColumn',
				);
				executionRepository.runInTransaction.mockRejectedValue(otherUniqueViolation);

				const payloadWithKey: CreateExecutionPayload = {
					...createPayload,
					deduplicationKey: 'wf-1:node-1:1700000000000',
				};

				await expect(executionPersistence.createRecordWithoutRun(payloadWithKey)).rejects.toBe(
					otherUniqueViolation,
				);
			});

			it.each([
				{
					name: 'extended code',
					code: 'SQLITE_CONSTRAINT_UNIQUE',
					message: 'UNIQUE constraint failed: execution_entity.deduplicationKey',
				},
				{
					name: 'base code',
					code: 'SQLITE_CONSTRAINT',
					message: 'SQLITE_CONSTRAINT: UNIQUE constraint failed: execution_entity.deduplicationKey',
				},
			])(
				'converts SQLite unique-violation ($name) into DuplicateExecutionError',
				async ({ code, message }) => {
					const sqlitePersistence = createPersistenceService('db', 'sqlite');
					const sqliteError = new QueryFailedError(
						'Query',
						[],
						Object.assign(new Error(message), { code }),
					);
					executionRepository.runInTransaction.mockRejectedValue(sqliteError);

					const payloadWithKey: CreateExecutionPayload = {
						...createPayload,
						deduplicationKey: 'wf-1:node-1:1700000000000',
					};

					await expect(
						sqlitePersistence.createRecordWithoutRun(payloadWithKey),
					).rejects.toBeInstanceOf(DuplicateExecutionError);
				},
			);

			it('returns executionId on happy path when deduplicationKey is provided', async () => {
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

				const payloadWithKey: CreateExecutionPayload = {
					...createPayload,
					deduplicationKey: 'wf-1:node-1:1700000000000',
				};

				const executionId = await executionPersistence.createRecordWithoutRun(payloadWithKey);

				expect(executionId).toBe('exec-1');
				expect(mockTx.insert).toHaveBeenCalledWith(
					ExecutionEntity,
					expect.objectContaining({
						deduplicationKey: 'wf-1:node-1:1700000000000',
					}),
				);
			});
		});

		describe('tombstone reclaim', () => {
			// A sibling test leaves `jsonStore.write` rejecting, and `vi.clearAllMocks()` does not
			// reset implementations; restore a resolving write so the fs create path succeeds.
			beforeEach(() => {
				jsonStore.write.mockResolvedValue(123);
			});

			const payloadWithKey: CreateExecutionPayload = {
				...createPayload,
				deduplicationKey: 'wf-1:node-1:1700000000000',
			};

			const mockTombstone = (storedAt: 'db' | 'fs' | 's3' | 'az') =>
				({
					id: 'exec-old',
					workflowId: 'workflow-123',
					storedAt,
				}) as unknown as ExecutionEntity;

			it('deletes a reclaimed fs-mode tombstone data blob after the replacement commits', async () => {
				const fsPersistence = createPersistenceService('fs');
				const mockTx = createMockTransaction();
				// A prior attempt left an orphaned `new` tombstone under this key, stored on fs.
				mockTx.findOne.mockResolvedValue(mockTombstone('fs'));
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

				const executionId = await fsPersistence.createRecordWithoutRun(payloadWithKey);

				expect(executionId).toBe('exec-1');
				// The tombstone DB row is deleted inside the transaction, scoped to `new`...
				expect(mockTx.delete).toHaveBeenCalledWith(ExecutionEntity, {
					id: 'exec-old',
					status: 'new',
				});
				// ...and its out-of-band blob is cleared after commit, keyed by the old (tombstone) id.
				expect(jsonStore.delete).toHaveBeenCalledWith([
					{ workflowId: 'workflow-123', executionId: 'exec-old', storedAt: 'fs' },
				]);
			});

			it('hands the tombstone blob delete to the caller that commits later', async () => {
				const fsPersistence = createPersistenceService('fs');
				const mockTx = createMockTransaction();
				mockTx.findOne.mockResolvedValue(mockTombstone('fs'));
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);
				const deferred: Array<() => Promise<void>> = [];

				await fsPersistence.createRecordWithoutRun(
					payloadWithKey,
					{},
					{ deferUntilCommitted: (task) => deferred.push(task) },
				);

				expect(jsonStore.delete).not.toHaveBeenCalled();
				expect(deferred).toHaveLength(1);

				await deferred[0]();

				expect(jsonStore.delete).toHaveBeenCalledWith([
					{ workflowId: 'workflow-123', executionId: 'exec-old', storedAt: 'fs' },
				]);
			});

			it('does not touch the blob store when the reclaimed tombstone was db-stored', async () => {
				const dbPersistence = createPersistenceService('db');
				const mockTx = createMockTransaction();
				mockTx.findOne.mockResolvedValue(mockTombstone('db'));
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

				await dbPersistence.createRecordWithoutRun(payloadWithKey);

				// db-stored data cascaded with the row delete; nothing to clear out of band.
				expect(mockTx.delete).toHaveBeenCalledWith(ExecutionEntity, {
					id: 'exec-old',
					status: 'new',
				});
				expect(jsonStore.delete).not.toHaveBeenCalled();
			});

			it('does not clear the blob when the tombstone advanced out of `new` before the delete', async () => {
				const fsPersistence = createPersistenceService('fs');
				const mockTx = createMockTransaction();
				// The tombstone was `new` at read, but a worker started it before the delete,
				// so the `status: 'new'`-scoped delete affects no row.
				mockTx.findOne.mockResolvedValue(mockTombstone('fs'));
				mockTx.delete.mockResolvedValue({ affected: 0, raw: {} });
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

				await fsPersistence.createRecordWithoutRun(payloadWithKey);

				// No row was removed, so the in-flight execution's blob is left in place.
				expect(jsonStore.delete).not.toHaveBeenCalled();
			});

			it('reports but does not fail the create when the post-commit blob cleanup fails', async () => {
				const fsPersistence = createPersistenceService('fs');
				const mockTx = createMockTransaction();
				mockTx.findOne.mockResolvedValue(mockTombstone('fs'));
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);
				const cleanupError = new Error('blob store down');
				jsonStore.delete.mockRejectedValueOnce(cleanupError);

				// The new execution is committed, so a failed orphan cleanup is reported, not thrown.
				const executionId = await fsPersistence.createRecordWithoutRun(payloadWithKey);

				expect(executionId).toBe('exec-1');
				expect(errorReporter.error).toHaveBeenCalledWith(cleanupError, expect.anything());
			});

			it('skips the tombstone lookup and cleanup entirely without a deduplicationKey', async () => {
				const fsPersistence = createPersistenceService('fs');
				const mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

				await fsPersistence.createRecordWithoutRun(createPayload); // no deduplicationKey

				expect(mockTx.findOne).not.toHaveBeenCalled();
				expect(jsonStore.delete).not.toHaveBeenCalled();
			});
		});

		describe('execution ledger', () => {
			const persistence = createPersistenceService('db', 'postgresdb', executionLedger);
			let mockTx: ReturnType<typeof createMockTransaction>;

			beforeEach(() => {
				mockTx = createMockTransaction();
				executionRepository.runInTransaction = createMockRunInTransaction(mockTx);
			});

			it('passes the new row to the ledger in its transaction', async () => {
				const stoppedAt = new Date('2026-11-10T10:00:00Z');

				await persistence.createRecordWithoutRun(
					{ ...createPayload, status: 'error', stoppedAt },
					{},
					{ source: 'instance_ai', skipLedger: true },
				);

				expect(executionLedger.recordCreated).toHaveBeenCalledExactlyOnceWith(
					{
						started: {
							executionId: 'exec-1',
							workflowId: 'workflow-123',
							workflowName: 'Test Workflow',
							mode: 'manual',
							source: 'instance_ai',
							occurredAt: expect.any(Date),
						},
						status: 'error',
						startedAt: undefined,
						stoppedAt,
						isCopy: true,
						reclaimedTombstone: null,
					},
					txCtx,
				);
			});

			it.each([
				['the owner project of the caller', 'project-1', 'project-1'],
				['no project for an empty id', '', undefined],
			])('passes %s to the ledger', async (_case, projectId, expected) => {
				await persistence.createRecordWithoutRun(createPayload, {}, { projectId });

				const [facts] = executionLedger.recordCreated.mock.calls[0];
				expect(facts.started.projectId).toBe(expected);
			});

			it('passes the reclaimed tombstone to the ledger', async () => {
				mockTx.findOne.mockResolvedValue({
					id: 'exec-old',
					workflowId: 'workflow-123',
					storedAt: 'db',
					mode: 'trigger',
				} as unknown as ExecutionEntity);

				await persistence.createRecordWithoutRun({
					...createPayload,
					deduplicationKey: 'wf-1:node-1:1',
				});

				expect(executionLedger.recordCreated).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({
						reclaimedTombstone: expect.objectContaining({
							executionId: 'exec-old',
							workflowId: 'workflow-123',
							mode: 'trigger',
						}),
					}),
					txCtx,
				);
			});

			it('does not call the ledger when the module is off', async () => {
				await createPersistenceService('db').createRecordWithoutRun(createPayload);

				expect(disabledLedger.recordCreated).not.toHaveBeenCalled();
			});
		});
	});

	describe('updateExistingExecution', () => {
		const executionId = 'exec-1';
		const workflowId = 'wf-1';

		beforeEach(() => {
			jsonStore.write.mockReset();
			jsonStore.read.mockReset();
			dbStore.write.mockReset();
			dbStore.read.mockReset();
			executionRepository.findOne.mockReset();
			executionRepository.update.mockReset();
		});

		const existingBundle = {
			data: '[{"resultData":"1"},{}]',
			workflowData: {
				id: workflowId,
				name: 'snapshot',
				nodes: [],
				connections: {},
				settings: undefined,
			},
			workflowVersionId: 'v-original',
			version: 1 as const,
		};

		const mockEntity = (storedAt: 'db' | 'fs') => {
			executionRepository.findOne.mockResolvedValue({
				id: executionId,
				workflowId,
				storedAt,
				workflowVersionId: 'v-entity',
			} as unknown as Awaited<ReturnType<ExecutionRepository['findOne']>>);
		};

		describe('condition guards', () => {
			it.each([
				{ requireStatus: 'waiting' as const, requireNotCanceled: true },
				{ requireStatus: 'waiting' as const, requireStatuses: ['new'] as const },
				{ requireStatuses: ['new'] as const, requireNotCanceled: true },
			])('throws when status constraints are combined: %o', async (conditions) => {
				const executionPersistence = createPersistenceService('db');

				await expect(
					executionPersistence.updateExistingExecution(
						executionId,
						{ status: 'running' },
						conditions,
					),
				).rejects.toThrow(UnexpectedError);

				expect(executionRepository.update).not.toHaveBeenCalled();
			});

			it('ignores requireNotCanceled: false when counting status constraints', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue({ affected: 0, generatedMaps: [], raw: {} });

				await expect(
					executionPersistence.updateExistingExecution(
						executionId,
						{ status: 'running' },
						{ requireStatus: 'waiting', requireNotCanceled: false },
					),
				).resolves.toBe(false);

				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId, status: 'waiting' },
					expect.anything(),
				);
			});
		});

		describe('metadata-only updates', () => {
			it('should update the entity directly without touching either data store', async () => {
				const executionPersistence = createPersistenceService('fs');
				executionRepository.update.mockResolvedValue({
					affected: 1,
					generatedMaps: [],
					raw: {},
				});

				const result = await executionPersistence.updateExistingExecution(executionId, {
					retrySuccessId: 'retry-1',
				});

				expect(result).toBe(true);
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId },
					{ retrySuccessId: 'retry-1' },
				);
				expect(executionRepository.findOne).not.toHaveBeenCalled();
				expect(jsonStore.write).not.toHaveBeenCalled();
				expect(jsonStore.read).not.toHaveBeenCalled();
				expect(dbStore.write).not.toHaveBeenCalled();
				expect(dbStore.read).not.toHaveBeenCalled();
			});

			it('should apply conditions to the where clause and return false when no rows match', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue({
					affected: 0,
					generatedMaps: [],
					raw: {},
				});

				const result = await executionPersistence.updateExistingExecution(
					executionId,
					{ status: 'success' },
					{ requireNotCanceled: true },
				);

				expect(result).toBe(false);
				expect(executionRepository.update).toHaveBeenCalledWith(
					expect.objectContaining({ id: executionId, status: expect.anything() as unknown }),
					{ status: 'success' },
				);
			});

			it('should return true when no entity fields are present after stripping immutables', async () => {
				const executionPersistence = createPersistenceService('db');

				const result = await executionPersistence.updateExistingExecution(executionId, {
					id: executionId,
					workflowId: 'wf-other',
					createdAt: new Date(),
				});

				expect(result).toBe(true);
				expect(executionRepository.update).not.toHaveBeenCalled();
			});

			it('should not overwrite startedAt', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue({
					affected: 1,
					generatedMaps: [],
					raw: {},
				});
				const startedAt = new Date();

				const result = await executionPersistence.updateExistingExecution(executionId, {
					status: 'running',
					startedAt,
				});

				expect(result).toBe(true);
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId },
					{ status: 'running' },
				);
			});
		});

		describe('saveExecutionOutcome', () => {
			const unfinished = In(['new', 'running', 'unknown', 'waiting']);

			it('should report ended when the write on an unfinished run matches', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValueOnce(affected(1));

				const result = await executionPersistence.saveExecutionOutcome(
					executionId,
					{ status: 'success' },
					{ requireNotCanceled: true },
				);

				expect(result).toEqual({ updated: true, ended: true });
				expect(executionRepository.update).toHaveBeenCalledTimes(1);
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId, status: unfinished },
					{ status: 'success' },
				);
			});

			it('should fall back to the plain write when the run already finished', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update
					.mockResolvedValueOnce(affected(0))
					.mockResolvedValueOnce(affected(1));

				const result = await executionPersistence.saveExecutionOutcome(
					executionId,
					{ status: 'success' },
					{ requireNotCanceled: true },
				);

				expect(result).toEqual({ updated: true, ended: false });
				expect(executionRepository.update).toHaveBeenLastCalledWith(
					{ id: executionId, status: Not('canceled') },
					{ status: 'success' },
				);
			});

			it('should report neither when no write matches', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue(affected(0));

				const result = await executionPersistence.saveExecutionOutcome(
					executionId,
					{ status: 'success' },
					{ requireNotCanceled: true },
				);

				expect(result).toEqual({ updated: false, ended: false });
			});

			it('should write once when the required status is unfinished', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue(affected(0));

				const result = await executionPersistence.saveExecutionOutcome(
					executionId,
					{ status: 'canceled' },
					{ requireStatus: 'running' },
				);

				expect(result).toEqual({ updated: false, ended: false });
				expect(executionRepository.update).toHaveBeenCalledTimes(1);
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId, status: 'running' },
					{ status: 'canceled' },
				);
			});

			it('should end the run only from the required statuses', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValueOnce(affected(1));

				const result = await executionPersistence.saveExecutionOutcome(
					executionId,
					{ status: 'crashed' },
					{ requireStatuses: ['new', 'running'] },
				);

				expect(result).toEqual({ updated: true, ended: true });
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId, status: In(['new', 'running']) },
					{ status: 'crashed' },
				);
			});

			it('should use the plain write when every required status is terminal', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue(affected(1));

				const result = await executionPersistence.saveExecutionOutcome(
					executionId,
					{ status: 'error' },
					{ requireStatuses: ['success', 'error'] },
				);

				expect(result).toEqual({ updated: true, ended: false });
				expect(executionRepository.update).toHaveBeenCalledTimes(1);
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId, status: In(['success', 'error']) },
					{ status: 'error' },
				);
			});

			it('should never report ended for a status that is not terminal', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue(affected(1));

				const result = await executionPersistence.saveExecutionOutcome(executionId, {
					status: 'waiting',
				});

				expect(result).toEqual({ updated: true, ended: false });
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId },
					{ status: 'waiting' },
				);
			});

			it('should report ended from the write in the data transaction', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.overwrite.mockResolvedValue(123);
				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				const result = await executionPersistence.saveExecutionOutcome(executionId, {
					data: runData,
					workflowData,
					status: 'error',
				});

				expect(result).toEqual({ updated: true, ended: true });
				expect(mockTx.update).toHaveBeenCalledWith(
					ExecutionEntity,
					{ id: executionId, status: unfinished },
					{ status: 'error' },
				);
			});

			it('should keep updateExistingExecution on the plain write', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue(affected(1));

				const result = await executionPersistence.updateExistingExecution(executionId, {
					status: 'success',
				});

				expect(result).toBe(true);
				expect(executionRepository.update).toHaveBeenCalledTimes(1);
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId },
					{ status: 'success' },
				);
			});
		});

		describe('data updates on db-mode executions', () => {
			it('should overwrite the bundle in place without reading the existing bundle first', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.overwrite.mockResolvedValue(123);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				const payload = {
					data: runData,
					workflowData,
					status: 'success' as const,
				};

				const result = await executionPersistence.updateExistingExecution(executionId, payload);

				expect(result).toBe(true);
				expect(executionRepository.findOne).toHaveBeenCalledWith({
					where: { id: executionId },
					select: ['id', 'workflowId', 'storedAt', 'workflowVersionId', 'bundleFileName'],
				});
				expect(mockTx.update).toHaveBeenCalledWith(
					ExecutionEntity,
					{ id: executionId },
					{ status: 'success' },
				);
				expect(dbStore.overwrite).toHaveBeenCalledWith(
					{ workflowId, executionId },
					expect.objectContaining({
						data: expect.any(String) as string,
						workflowData: {
							id: workflowData.id,
							name: workflowData.name,
							nodes: workflowData.nodes,
							connections: workflowData.connections,
							settings: workflowData.settings,
							nodeGroups: workflowData.nodeGroups,
						},
						// sourced from the entity row, not the incoming workflowData.versionId
						workflowVersionId: 'v-entity',
					}),
					mockTx,
				);
				expect(dbStore.read).not.toHaveBeenCalled();
				expect(dbStore.write).not.toHaveBeenCalled();
				expect(jsonStore.write).not.toHaveBeenCalled();
			});

			it('takes the fast path on full overwrite even when the entity has no version id', async () => {
				const executionPersistence = createPersistenceService('db');
				// pre-migration row: workflowVersionId was never backfilled, so it's null on the entity
				executionRepository.findOne.mockResolvedValue({
					id: executionId,
					workflowId,
					storedAt: 'db',
					workflowVersionId: null,
				} as unknown as Awaited<ReturnType<ExecutionRepository['findOne']>>);
				dbStore.overwrite.mockResolvedValue(256);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
					workflowData,
				});

				// db overwrite never writes the version-id column, so a null entity value can't clobber it
				expect(dbStore.overwrite).toHaveBeenCalledWith(
					{ workflowId, executionId },
					expect.objectContaining({ workflowVersionId: null }),
					mockTx,
				);
				expect(dbStore.read).not.toHaveBeenCalled();
			});

			it('should propagate MissingExecutionDataError when the store reports the data row is gone', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.overwrite.mockRejectedValue(
					new MissingExecutionDataError({ workflowId, executionId }),
				);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				await expect(
					executionPersistence.updateExistingExecution(executionId, {
						data: runData,
						workflowData,
						status: 'success',
					}),
				).rejects.toBeInstanceOf(MissingExecutionDataError);

				expect(dbStore.read).not.toHaveBeenCalled();
				expect(dbStore.write).not.toHaveBeenCalled();
			});

			it('should preserve fields not supplied in a partial payload', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.readWorkflowData.mockResolvedValue(existingBundle);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				await executionPersistence.updateExistingExecution(executionId, { data: runData });

				expect(dbStore.write).toHaveBeenCalledWith(
					{ workflowId, executionId },
					expect.objectContaining({
						// partial update reads & preserves both workflowData and version id from the bundle
						workflowData: existingBundle.workflowData,
						workflowVersionId: existingBundle.workflowVersionId,
					}),
					mockTx,
				);
			});

			it('should not read the run data it is about to overwrite', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.readWorkflowData.mockResolvedValue(existingBundle);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				await executionPersistence.updateExistingExecution(executionId, { data: runData });

				// The merge only needs the workflow snapshot, so the (often far larger) `data` column
				// stays unread - it would otherwise be loaded while the transaction holds the write lock.
				expect(dbStore.readWorkflowData).toHaveBeenCalledWith({ workflowId, executionId }, mockTx);
				expect(dbStore.read).not.toHaveBeenCalled();
			});

			it('should read the full bundle on a workflowData-only update', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.read.mockResolvedValue(existingBundle);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				await executionPersistence.updateExistingExecution(executionId, { workflowData });

				// No `data` was supplied, so the stored run data has to be carried over. The snapshot
				// read would not return it, so this update reads the whole bundle.
				expect(dbStore.read).toHaveBeenCalledWith({ workflowId, executionId }, mockTx);
				expect(dbStore.readWorkflowData).not.toHaveBeenCalled();
			});

			it('should apply requireStatus condition and skip the db write when no rows match', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');

				const mockTx = mock<EntityManager>();
				mockTx.update.mockResolvedValue({ affected: 0, generatedMaps: [], raw: {} });
				executionRepository.manager.transaction = createMockTx(mockTx);

				const result = await executionPersistence.updateExistingExecution(
					executionId,
					{ data: runData, status: 'success' },
					{ requireStatus: 'waiting' },
				);

				expect(result).toBe(false);
				expect(dbStore.read).not.toHaveBeenCalled();
				expect(dbStore.write).not.toHaveBeenCalled();
			});

			it('should throw MissingExecutionDataError when the db row is missing', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.readWorkflowData.mockResolvedValue(null);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				await expect(
					executionPersistence.updateExistingExecution(executionId, { data: runData }),
				).rejects.toBeInstanceOf(MissingExecutionDataError);

				expect(dbStore.write).not.toHaveBeenCalled();
			});

			it('should throw UnreadableRunDataError when the db row carries no run data', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				// The row exists, so the read returns it, but its `data` column holds nothing usable.
				// Distinct from the case above, where there is no row at all.
				dbStore.read.mockResolvedValue({
					workflowData: existingBundle.workflowData,
					workflowVersionId: existingBundle.workflowVersionId,
				} as unknown as ExecutionDataPayload);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				await expect(
					executionPersistence.updateExistingExecution(executionId, { workflowData }),
				).rejects.toBeInstanceOf(UnreadableRunDataError);

				expect(dbStore.write).not.toHaveBeenCalled();
			});

			it('should return false when the execution does not exist', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.findOne.mockResolvedValue(null);

				const result = await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
				});

				expect(result).toBe(false);
				expect(dbStore.read).not.toHaveBeenCalled();
				expect(dbStore.write).not.toHaveBeenCalled();
				expect(jsonStore.read).not.toHaveBeenCalled();
				expect(jsonStore.write).not.toHaveBeenCalled();
			});

			it('should apply conditions to the outer lookup to fail fast', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.findOne.mockResolvedValue(null);

				const result = await executionPersistence.updateExistingExecution(
					executionId,
					{ data: runData },
					{ requireStatus: 'waiting' },
				);

				expect(result).toBe(false);
				expect(executionRepository.findOne).toHaveBeenCalledWith({
					where: { id: executionId, status: 'waiting' },
					select: ['id', 'workflowId', 'storedAt', 'workflowVersionId', 'bundleFileName'],
				});
				expect(executionRepository.manager.transaction).not.toHaveBeenCalled();
			});
		});

		describe('data updates on fs-mode executions', () => {
			const newFileName = expect.stringMatching(/^bundle-[0-9a-f]{16}\.json$/) as string;
			const row = (bundleFileName: string) =>
				({ id: executionId, bundleFileName }) as unknown as ExecutionEntity;
			const writtenFileName = (call = 0) => jsonStore.write.mock.calls[call][0].bundleFileName;

			beforeEach(() => {
				jsonStore.write.mockResolvedValue(123);
				jsonStore.delete.mockReset();
				executionRepository.update.mockResolvedValue(affected(1));
			});

			const mockEntityWithFileName = (bundleFileName: string, workflowVersionId = 'v-entity') =>
				executionRepository.findOne.mockResolvedValueOnce({
					id: executionId,
					workflowId,
					storedAt: 'fs',
					workflowVersionId,
					bundleFileName,
				} as unknown as ExecutionEntity);

			it('writes a full overwrite to a new file and moves the row to it in one guarded update', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle.json');

				const result = await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
					workflowData,
					status: 'success',
				});

				expect(result).toBe(true);
				expect(jsonStore.read).not.toHaveBeenCalled();
				expect(jsonStore.write).toHaveBeenCalledWith(
					{ workflowId, executionId, bundleFileName: newFileName },
					expect.objectContaining({
						data: expect.any(String) as string,
						// from the entity row, not the incoming workflowData.versionId
						workflowVersionId: 'v-entity',
					}),
					'fs',
				);
				expect(executionRepository.update).toHaveBeenCalledExactlyOnceWith(
					{ id: executionId, bundleFileName: 'bundle.json' },
					{
						status: 'success',
						jsonSizeBytes: 123,
						binaryDataSizeBytes: 0,
						bundleFileName: writtenFileName(),
					},
				);
				expect(jsonStore.delete).toHaveBeenCalledExactlyOnceWith([
					{ workflowId, executionId, bundleFileName: 'bundle.json', storedAt: 'fs' },
				]);
				expect(executionRepository.manager.transaction).not.toHaveBeenCalled();
			});

			it('reads and replaces the file that the row names', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				jsonStore.read.mockResolvedValue(existingBundle);

				await executionPersistence.updateExistingExecution(executionId, { data: runData });

				expect(jsonStore.read).toHaveBeenCalledWith(
					{ workflowId, executionId, bundleFileName: 'bundle-a.json' },
					'fs',
				);
				expect(jsonStore.write).toHaveBeenCalledWith(
					{ workflowId, executionId, bundleFileName: newFileName },
					expect.objectContaining({
						// partial update reads & preserves both workflowData and version id from the bundle
						workflowData: existingBundle.workflowData,
						workflowVersionId: existingBundle.workflowVersionId,
					}),
					'fs',
				);
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId, bundleFileName: 'bundle-a.json' },
					{ jsonSizeBytes: 123, binaryDataSizeBytes: 0, bundleFileName: writtenFileName() },
				);
				expect(jsonStore.delete).toHaveBeenCalledWith([
					{ workflowId, executionId, bundleFileName: 'bundle-a.json', storedAt: 'fs' },
				]);
			});

			it('falls back to read-merge on full overwrite when the entity has no version id, preserving the bundle value', async () => {
				const executionPersistence = createPersistenceService('fs');
				// pre-migration row: workflowVersionId was never backfilled, so it's null on the entity
				executionRepository.findOne.mockResolvedValueOnce({
					id: executionId,
					workflowId,
					storedAt: 'fs',
					workflowVersionId: null,
					bundleFileName: 'bundle.json',
				} as unknown as ExecutionEntity);
				jsonStore.read.mockResolvedValue(existingBundle); // bundle still holds the real version id

				await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
					workflowData,
				});

				expect(jsonStore.read).toHaveBeenCalled();
				expect(jsonStore.write).toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({ workflowVersionId: existingBundle.workflowVersionId }),
					'fs',
				);
			});

			it('writes the caller conditions into the guarded update', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				jsonStore.read.mockResolvedValue(existingBundle);

				await executionPersistence.updateExistingExecution(
					executionId,
					{ data: runData, status: 'success' },
					{ requireNotFinished: true },
				);

				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId, finished: false, bundleFileName: 'bundle-a.json' },
					expect.objectContaining({ status: 'success' }),
				);
			});

			it('reports ended from the guarded update', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');

				const result = await executionPersistence.saveExecutionOutcome(
					executionId,
					{ data: runData, workflowData, status: 'error' },
					{ requireNotCanceled: true },
				);

				expect(result).toEqual({ updated: true, ended: true });
				expect(executionRepository.update).toHaveBeenCalledExactlyOnceWith(
					{
						id: executionId,
						status: In(['new', 'running', 'unknown', 'waiting']),
						bundleFileName: 'bundle-a.json',
					},
					expect.objectContaining({ status: 'error' }),
				);
			});

			it('strips immutable fields before updating the entity', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				jsonStore.read.mockResolvedValue(existingBundle);

				await executionPersistence.updateExistingExecution(executionId, {
					id: executionId,
					data: runData,
					workflowId: 'other-wf',
					workflowVersionId: 'v-new',
					createdAt: new Date(),
					startedAt: new Date(),
					customData: { foo: 'bar' },
					jsonSizeBytes: 999_999,
					status: 'success',
				});

				expect(executionRepository.update).toHaveBeenCalledWith(expect.anything(), {
					status: 'success',
					jsonSizeBytes: 123,
					binaryDataSizeBytes: 0,
					bundleFileName: writtenFileName(),
				});
			});

			it('returns false and deletes its file when the caller conditions reject the update', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				// The row stopped matching the conditions during the write.
				executionRepository.findOne.mockResolvedValueOnce(null);
				executionRepository.update.mockResolvedValue(affected(0));

				const result = await executionPersistence.updateExistingExecution(
					executionId,
					{ data: runData, workflowData, status: 'success' },
					{ requireStatus: 'waiting' },
				);

				expect(result).toBe(false);
				expect(executionRepository.findOne).toHaveBeenLastCalledWith({
					where: { id: executionId, status: 'waiting' },
					select: ['id', 'bundleFileName'],
				});
				expect(jsonStore.delete).toHaveBeenCalledExactlyOnceWith([
					{ workflowId, executionId, bundleFileName: writtenFileName(), storedAt: 'fs' },
				]);
			});

			it('treats undefined `affected` from the driver as zero rows updated', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.findOne.mockResolvedValueOnce(null);
				executionRepository.update.mockResolvedValue({
					affected: undefined,
					generatedMaps: [],
					raw: {},
				});

				const result = await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
					workflowData,
				});

				expect(result).toBe(false);
			});

			it('merges again on top of a write that moved the row first', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.findOne.mockResolvedValueOnce(row('bundle-b.json'));
				executionRepository.update
					.mockResolvedValueOnce(affected(0))
					.mockResolvedValueOnce(affected(1));
				const newerBundle = { ...existingBundle, workflowVersionId: 'v-newer' };
				jsonStore.read.mockResolvedValueOnce(existingBundle).mockResolvedValueOnce(newerBundle);

				const result = await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
				});

				expect(result).toBe(true);
				expect(jsonStore.read).toHaveBeenNthCalledWith(
					2,
					{ workflowId, executionId, bundleFileName: 'bundle-b.json' },
					'fs',
				);
				expect(jsonStore.write).toHaveBeenNthCalledWith(
					2,
					expect.anything(),
					expect.objectContaining({ workflowVersionId: 'v-newer' }),
					'fs',
				);
				expect(executionRepository.update).toHaveBeenLastCalledWith(
					{ id: executionId, bundleFileName: 'bundle-b.json' },
					expect.objectContaining({ bundleFileName: writtenFileName(1) }),
				);
				expect(jsonStore.delete.mock.calls).toEqual([
					[[{ workflowId, executionId, bundleFileName: writtenFileName(0), storedAt: 'fs' }]],
					[[{ workflowId, executionId, bundleFileName: 'bundle-b.json', storedAt: 'fs' }]],
				]);
			});

			it('writes a new file again when a full overwrite loses the race', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.findOne.mockResolvedValueOnce(row('bundle-b.json'));
				executionRepository.update
					.mockResolvedValueOnce(affected(0))
					.mockResolvedValueOnce(affected(1));

				const result = await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
					workflowData,
				});

				expect(result).toBe(true);
				expect(jsonStore.write).toHaveBeenCalledTimes(2);
				expect(executionRepository.update).toHaveBeenLastCalledWith(
					{ id: executionId, bundleFileName: 'bundle-b.json' },
					expect.objectContaining({ bundleFileName: writtenFileName(1) }),
				);
				expect(jsonStore.delete.mock.calls).toEqual([
					[[{ workflowId, executionId, bundleFileName: writtenFileName(0), storedAt: 'fs' }]],
					[[{ workflowId, executionId, bundleFileName: 'bundle-b.json', storedAt: 'fs' }]],
				]);
			});

			it('throws and deletes its files when other writes keep moving the row first', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.findOne.mockResolvedValue(row('bundle-b.json'));
				executionRepository.update.mockResolvedValue(affected(0));

				await expect(
					executionPersistence.updateExistingExecution(executionId, {
						data: runData,
						workflowData,
					}),
				).rejects.toThrow('Execution data kept changing during a write');

				expect(executionRepository.update).toHaveBeenCalledTimes(5);
				expect(jsonStore.delete.mock.calls).toEqual(
					[0, 1, 2, 3, 4].map((call) => [
						[{ workflowId, executionId, bundleFileName: writtenFileName(call), storedAt: 'fs' }],
					]),
				);
			});

			it('reads the newer file when another write deleted the one the row named', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.findOne.mockResolvedValueOnce(row('bundle-b.json'));
				jsonStore.read.mockResolvedValueOnce(null).mockResolvedValueOnce(existingBundle);

				await executionPersistence.updateExistingExecution(executionId, { data: runData });

				expect(jsonStore.read).toHaveBeenLastCalledWith(
					{ workflowId, executionId, bundleFileName: 'bundle-b.json' },
					'fs',
				);
				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId, bundleFileName: 'bundle-b.json' },
					expect.anything(),
				);
			});

			it('throws MissingExecutionDataError when the file the row names is missing', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.findOne.mockResolvedValueOnce(row('bundle-a.json'));
				jsonStore.read.mockResolvedValue(null);

				await expect(
					executionPersistence.updateExistingExecution(executionId, { data: runData }),
				).rejects.toBeInstanceOf(MissingExecutionDataError);

				expect(jsonStore.write).not.toHaveBeenCalled();
				expect(executionRepository.update).not.toHaveBeenCalled();
			});

			it('propagates a write failure without updating the row', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				const writeError = new Error('disk full');
				jsonStore.write.mockRejectedValueOnce(writeError);

				await expect(
					executionPersistence.updateExistingExecution(executionId, {
						data: runData,
						workflowData,
						status: 'success',
					}),
				).rejects.toBe(writeError);

				expect(executionRepository.update).not.toHaveBeenCalled();
				// A failed write can still have stored the file.
				expect(jsonStore.delete).toHaveBeenCalledExactlyOnceWith([
					{ workflowId, executionId, bundleFileName: writtenFileName(), storedAt: 'fs' },
				]);
			});

			it('deletes its file when the guarded update throws and the row does not point to it', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.findOne.mockResolvedValueOnce(row('bundle-a.json'));
				const updateError = new Error('connection lost');
				executionRepository.update.mockRejectedValueOnce(updateError);

				await expect(
					executionPersistence.updateExistingExecution(executionId, {
						data: runData,
						workflowData,
					}),
				).rejects.toBe(updateError);

				expect(jsonStore.delete).toHaveBeenCalledExactlyOnceWith([
					{ workflowId, executionId, bundleFileName: writtenFileName(), storedAt: 'fs' },
				]);
			});

			it('keeps its file when the guarded update throws after it committed', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.update.mockRejectedValueOnce(new Error('connection lost'));
				executionRepository.findOne.mockImplementationOnce(
					async () => row(writtenFileName()) as never,
				);

				await expect(
					executionPersistence.updateExistingExecution(executionId, {
						data: runData,
						workflowData,
					}),
				).rejects.toThrow('connection lost');

				expect(jsonStore.delete).not.toHaveBeenCalled();
			});

			it('deletes its file when the reload after a lost race throws', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				executionRepository.update.mockResolvedValue(affected(0));
				const reloadError = new Error('connection lost');
				executionRepository.findOne.mockRejectedValueOnce(reloadError);

				await expect(
					executionPersistence.updateExistingExecution(executionId, {
						data: runData,
						workflowData,
					}),
				).rejects.toBe(reloadError);

				expect(jsonStore.delete).toHaveBeenCalledExactlyOnceWith([
					{ workflowId, executionId, bundleFileName: writtenFileName(), storedAt: 'fs' },
				]);
			});

			it('returns false when the row stops matching the conditions while its file is read', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				// A hard delete removed the file and the row after the row read.
				jsonStore.read.mockResolvedValue(null);
				executionRepository.findOne.mockResolvedValueOnce(null);

				const result = await executionPersistence.updateExistingExecution(
					executionId,
					{ data: runData },
					{ requireNotFinished: true },
				);

				expect(result).toBe(false);
				expect(executionRepository.findOne).toHaveBeenLastCalledWith({
					where: { id: executionId, finished: false },
					select: ['id', 'bundleFileName'],
					withDeleted: undefined,
				});
				expect(jsonStore.write).not.toHaveBeenCalled();
				expect(executionRepository.update).not.toHaveBeenCalled();
			});

			it('leaves binaryDataSizeBytes untouched on a workflowData-only update', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				jsonStore.read.mockResolvedValue(existingBundle);
				jsonStore.write.mockResolvedValue(512);

				await executionPersistence.updateExistingExecution(executionId, { workflowData });

				// data was not supplied, so only jsonSizeBytes is written; binary can't be derived here.
				expect(executionRepository.update).toHaveBeenCalledWith(expect.anything(), {
					jsonSizeBytes: 512,
					bundleFileName: writtenFileName(),
				});
			});

			it('persists the summed offloaded binary size when data is provided', async () => {
				const executionPersistence = createPersistenceService('fs');
				mockEntityWithFileName('bundle-a.json');
				jsonStore.read.mockResolvedValue(existingBundle);
				jsonStore.write.mockResolvedValue(2048);

				await executionPersistence.updateExistingExecution(executionId, {
					data: runDataWithBinary([{ a: { id: 'fs:1', bytes: 200 } }]),
				});

				expect(executionRepository.update).toHaveBeenCalledWith(expect.anything(), {
					jsonSizeBytes: 2048,
					binaryDataSizeBytes: 200,
					bundleFileName: writtenFileName(),
				});
				expect(eventService.emit).toHaveBeenCalledWith(
					'execution-data-write',
					expect.objectContaining({ jsonSizeBytes: 2048, workflowId: 'wf-1' }),
				);
			});
		});

		describe('jsonSizeBytes tracking', () => {
			it('persists the size the store reports for the db fast path and emits it', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.overwrite.mockResolvedValue(1536);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				// fast path overwrites via `dbStore.overwrite`, which reports the byte size
				await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
					workflowData,
				});

				expect(mockTx.update).toHaveBeenCalledWith(
					ExecutionEntity,
					{ id: executionId },
					{ jsonSizeBytes: 1536, binaryDataSizeBytes: 0 },
				);
				expect(eventService.emit).toHaveBeenCalledWith(
					'execution-data-write',
					expect.objectContaining({ jsonSizeBytes: 1536, workflowId: 'wf-1' }),
				);
			});

			it('records the reported size and ignores a caller-supplied jsonSizeBytes', async () => {
				const executionPersistence = createPersistenceService('db');
				mockEntity('db');
				dbStore.overwrite.mockResolvedValue(1536);

				const mockTx = createMockTransaction();
				executionRepository.manager.transaction = createMockTx(mockTx);

				await executionPersistence.updateExistingExecution(executionId, {
					data: runData,
					workflowData,
					jsonSizeBytes: 999_999,
				});

				expect(mockTx.update).toHaveBeenCalledWith(
					ExecutionEntity,
					{ id: executionId },
					{ jsonSizeBytes: 1536, binaryDataSizeBytes: 0 },
				);
				expect(mockTx.update).not.toHaveBeenCalledWith(
					ExecutionEntity,
					expect.anything(),
					expect.objectContaining({ jsonSizeBytes: 999_999 }),
				);
			});

			it('does not touch jsonSizeBytes on a metadata-only update', async () => {
				const executionPersistence = createPersistenceService('db');
				executionRepository.update.mockResolvedValue({ affected: 1, generatedMaps: [], raw: {} });

				await executionPersistence.updateExistingExecution(executionId, { status: 'success' });

				expect(executionRepository.update).toHaveBeenCalledWith(
					{ id: executionId },
					expect.not.objectContaining({ jsonSizeBytes: expect.anything() }),
				);
			});
		});
	});

	describe('findSingleExecution', () => {
		const executionId = 'exec-1';
		const workflowId = 'wf-1';

		const bundle = {
			data: '[{"resultData":"1"},{}]',
			workflowData: {
				id: workflowId,
				name: 'snapshot',
				nodes: [],
				connections: {},
				settings: undefined,
			},
			workflowVersionId: 'v-1',
			version: 1 as const,
		};

		const mockEntity = (storedAt: 'db' | 'fs') =>
			({
				id: executionId,
				workflowId,
				storedAt,
				bundleFileName: 'bundle.json',
				jsonSizeBytes: 4096,
				metadata: [{ key: 'k', value: 'v' }],
				annotation: undefined,
				status: 'success',
			}) as unknown as ExecutionEntity;

		beforeEach(() => {
			executionRepository.findOne.mockReset();
			executionRepository.findSingleExecution.mockReset();
			executionRepository.reportInvalidExecutions.mockReset();
			dbStore.read.mockReset();
			jsonStore.read.mockReset();
		});

		it('should delegate to the repository when includeData is not set', async () => {
			const executionPersistence = createPersistenceService('fs');
			executionRepository.findSingleExecution.mockResolvedValue({ id: executionId } as never);

			const result = await executionPersistence.findSingleExecution(executionId);

			expect(result).toEqual({ id: executionId });
			expect(executionRepository.findSingleExecution).toHaveBeenCalledWith(executionId, undefined);
			expect(executionRepository.findOne).not.toHaveBeenCalled();
			expect(dbStore.read).not.toHaveBeenCalled();
			expect(jsonStore.read).not.toHaveBeenCalled();
		});

		it('should load entity without the executionData JOIN and read data from DbStore for db-mode', async () => {
			const executionPersistence = createPersistenceService('fs');
			executionRepository.findOne.mockResolvedValue(mockEntity('db'));
			dbStore.read.mockResolvedValue(bundle);

			const result = await executionPersistence.findSingleExecution(executionId, {
				includeData: true,
			});

			expect(executionRepository.findOne).toHaveBeenCalledWith({
				where: { id: executionId },
				relations: { metadata: true },
			});
			expect(dbStore.read).toHaveBeenCalledWith({
				workflowId,
				executionId,
				bundleFileName: 'bundle.json',
			});
			expect(jsonStore.read).not.toHaveBeenCalled();
			expect(result).toMatchObject({
				id: executionId,
				workflowId,
				data: bundle.data,
				workflowData: bundle.workflowData,
				jsonSizeBytes: 4096,
				workflowVersionId: 'v-1',
				customData: { k: 'v' },
			});
		});

		it('should read data from the fs location for fs-mode', async () => {
			const executionPersistence = createPersistenceService('fs');
			executionRepository.findOne.mockResolvedValue(mockEntity('fs'));
			jsonStore.read.mockResolvedValue(bundle);

			const result = await executionPersistence.findSingleExecution(executionId, {
				includeData: true,
			});

			expect(jsonStore.read).toHaveBeenCalledWith(
				{ workflowId, executionId, bundleFileName: 'bundle.json' },
				'fs',
			);
			expect(dbStore.read).not.toHaveBeenCalled();
			expect(result).toMatchObject({
				data: bundle.data,
				workflowData: bundle.workflowData,
			});
		});

		it('should unflatten data when requested', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(mockEntity('db'));
			dbStore.read.mockResolvedValue(bundle);

			const result = await executionPersistence.findSingleExecution(executionId, {
				includeData: true,
				unflattenData: true,
			});

			expect(result?.data).not.toEqual(bundle.data);
			expect(result?.data).toBeTruthy();
		});

		it('should pass the annotation relation when requested', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(mockEntity('db'));
			dbStore.read.mockResolvedValue(bundle);

			await executionPersistence.findSingleExecution(executionId, {
				includeData: true,
				includeAnnotation: true,
			});

			expect(executionRepository.findOne).toHaveBeenCalledWith({
				where: { id: executionId },
				relations: { metadata: true, annotation: { tags: true } },
			});
		});

		it('should return undefined when entity not found', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(null);

			const result = await executionPersistence.findSingleExecution(executionId, {
				includeData: true,
			});

			expect(result).toBeUndefined();
			expect(dbStore.read).not.toHaveBeenCalled();
			expect(jsonStore.read).not.toHaveBeenCalled();
		});

		it('should report invalid and return undefined when db bundle is missing', async () => {
			const executionPersistence = createPersistenceService('db');
			const entity = mockEntity('db');
			executionRepository.findOne.mockResolvedValue(entity);
			dbStore.read.mockResolvedValue(null);

			const result = await executionPersistence.findSingleExecution(executionId, {
				includeData: true,
			});

			expect(result).toBeUndefined();
			expect(executionRepository.reportInvalidExecutions).toHaveBeenCalledWith([entity]);
		});

		it('should throw when fs bundle is missing', async () => {
			const executionPersistence = createPersistenceService('fs');
			executionRepository.findOne.mockResolvedValue(mockEntity('fs'));
			jsonStore.read.mockResolvedValue(null);

			await expect(
				executionPersistence.findSingleExecution(executionId, { includeData: true }),
			).rejects.toBeInstanceOf(MissingExecutionDataError);
			expect(executionRepository.reportInvalidExecutions).not.toHaveBeenCalled();
		});

		it('should read the newer file when a write moved the row after the row read', async () => {
			const executionPersistence = createPersistenceService('fs');
			executionRepository.findOne
				.mockResolvedValueOnce({
					...mockEntity('fs'),
					bundleFileName: 'bundle-a.json',
				} as ExecutionEntity)
				.mockResolvedValueOnce({
					id: executionId,
					bundleFileName: 'bundle-b.json',
				} as ExecutionEntity);
			jsonStore.read.mockResolvedValueOnce(null).mockResolvedValueOnce(bundle);

			const result = await executionPersistence.findSingleExecution(executionId, {
				includeData: true,
			});

			expect(jsonStore.read).toHaveBeenLastCalledWith(
				{ workflowId, executionId, bundleFileName: 'bundle-b.json' },
				'fs',
			);
			expect(result).toMatchObject({ data: bundle.data });
		});

		it('should merge caller `where` into the entity lookup', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(mockEntity('db'));
			dbStore.read.mockResolvedValue(bundle);

			await executionPersistence.findSingleExecution(executionId, {
				includeData: true,
				where: { status: 'success' },
			});

			expect(executionRepository.findOne).toHaveBeenCalledWith({
				where: { id: executionId, status: 'success' },
				relations: { metadata: true },
			});
		});
	});

	describe('findMultipleExecutions', () => {
		const wf = 'wf-1';

		const makeBundle = (id: string) => ({
			data: `[{"id":"${id}"},{}]`,
			workflowData: { id: wf, name: 's', nodes: [], connections: {}, settings: undefined },
			workflowVersionId: 'v',
			version: 1 as const,
		});

		const makeEntity = (id: string, storedAt: 'db' | 'fs') =>
			({
				id,
				workflowId: wf,
				storedAt,
				bundleFileName: 'bundle.json',
				jsonSizeBytes: 4096,
				metadata: [],
				annotation: undefined,
				status: 'success',
			}) as unknown as ExecutionEntity;

		beforeEach(() => {
			executionRepository.find.mockReset();
			executionRepository.findMultipleExecutions.mockReset();
			executionRepository.reportInvalidExecutions.mockReset();
			dbStore.readMany.mockReset();
			jsonStore.readMany.mockReset();
		});

		it('should delegate to the repository when includeData is not set', async () => {
			const executionPersistence = createPersistenceService('fs');
			executionRepository.findMultipleExecutions.mockResolvedValue([]);

			await executionPersistence.findMultipleExecutions({ where: { workflowId: wf } });

			expect(executionRepository.findMultipleExecutions).toHaveBeenCalledWith(
				{ where: { workflowId: wf } },
				undefined,
			);
			expect(executionRepository.find).not.toHaveBeenCalled();
		});

		it('should batch-fetch db bundles in a single readMany call', async () => {
			const executionPersistence = createPersistenceService('db');
			const entities = [makeEntity('a', 'db'), makeEntity('b', 'db')];
			executionRepository.find.mockResolvedValue(entities);
			dbStore.readMany.mockResolvedValue(
				new Map([
					['a', makeBundle('a')],
					['b', makeBundle('b')],
				]),
			);

			const result = await executionPersistence.findMultipleExecutions(
				{ where: { workflowId: wf } },
				{ includeData: true },
			);

			expect(dbStore.readMany).toHaveBeenCalledTimes(1);
			expect(dbStore.readMany).toHaveBeenCalledWith([
				{ workflowId: wf, executionId: 'a', bundleFileName: 'bundle.json' },
				{ workflowId: wf, executionId: 'b', bundleFileName: 'bundle.json' },
			]);
			expect(jsonStore.readMany).not.toHaveBeenCalled();
			expect(result).toHaveLength(2);
		});

		it('should partition mixed batches between db and fs stores', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([
				makeEntity('a', 'db'),
				makeEntity('b', 'fs'),
				makeEntity('c', 'db'),
			]);
			dbStore.readMany.mockResolvedValue(
				new Map([
					['a', makeBundle('a')],
					['c', makeBundle('c')],
				]),
			);
			jsonStore.readMany.mockResolvedValue(new Map([['b', makeBundle('b')]]));

			const result = await executionPersistence.findMultipleExecutions({}, { includeData: true });

			expect(dbStore.readMany).toHaveBeenCalledWith([
				{ workflowId: wf, executionId: 'a', bundleFileName: 'bundle.json' },
				{ workflowId: wf, executionId: 'c', bundleFileName: 'bundle.json' },
			]);
			expect(jsonStore.readMany).toHaveBeenCalledWith([
				{ workflowId: wf, executionId: 'b', bundleFileName: 'bundle.json', storedAt: 'fs' },
			]);
			expect(result.map((e) => e.id)).toEqual(['a', 'b', 'c']);
		});

		it('should report missing bundles from both stores and drop them from the result', async () => {
			const executionPersistence = createPersistenceService('db');
			const dbA = makeEntity('a', 'db');
			const dbB = makeEntity('b', 'db'); // missing
			const fsC = makeEntity('c', 'fs'); // missing
			executionRepository.find.mockResolvedValueOnce([dbA, dbB, fsC]);
			// the row still names the missing file
			executionRepository.find.mockResolvedValueOnce([
				{ id: 'c', bundleFileName: 'bundle.json' } as ExecutionEntity,
			]);
			dbStore.readMany.mockResolvedValue(new Map([['a', makeBundle('a')]]));
			jsonStore.readMany.mockResolvedValue(new Map());

			const result = await executionPersistence.findMultipleExecutions({}, { includeData: true });

			expect(executionRepository.reportInvalidExecutions).toHaveBeenCalledWith([dbB]);
			expect(executionRepository.reportInvalidExecutions).toHaveBeenCalledWith([fsC]);
			expect(result.map((e) => e.id)).toEqual(['a']);
		});

		it('should read the newer file of a row that a write moved after the row read', async () => {
			const executionPersistence = createPersistenceService('fs');
			executionRepository.find
				.mockResolvedValueOnce([
					{ ...makeEntity('a', 'fs'), bundleFileName: 'bundle-a1.json' },
					{ ...makeEntity('b', 'fs'), bundleFileName: 'bundle-b1.json' },
				] as ExecutionEntity[])
				.mockResolvedValueOnce([{ id: 'b', bundleFileName: 'bundle-b2.json' } as ExecutionEntity]);
			jsonStore.readMany
				.mockResolvedValueOnce(new Map([['a', makeBundle('a')]]))
				.mockResolvedValueOnce(new Map([['b', makeBundle('b')]]));

			const result = await executionPersistence.findMultipleExecutions({}, { includeData: true });

			expect(executionRepository.find).toHaveBeenLastCalledWith({
				where: { id: In(['b']) },
				select: ['id', 'bundleFileName'],
				withDeleted: true,
			});
			expect(jsonStore.readMany).toHaveBeenLastCalledWith([
				{ workflowId: wf, executionId: 'b', bundleFileName: 'bundle-b2.json', storedAt: 'fs' },
			]);
			expect(executionRepository.reportInvalidExecutions).not.toHaveBeenCalled();
			expect(result.map((e) => e.id)).toEqual(['a', 'b']);
		});

		it('should add metadata relation (not executionData) when none was supplied', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([]);

			await executionPersistence.findMultipleExecutions(
				{ where: { workflowId: wf }, take: 5 },
				{ includeData: true },
			);

			const findArg = executionRepository.find.mock.calls[0][0];
			expect(findArg?.relations).toEqual(['metadata']);
			expect(findArg?.where).toEqual({ workflowId: wf });
			expect(findArg?.take).toBe(5);
		});

		it('should append metadata to a caller-provided array of relations', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([]);

			await executionPersistence.findMultipleExecutions(
				{ relations: ['annotation'] },
				{ includeData: true },
			);

			const findArg = executionRepository.find.mock.calls[0][0];
			expect(findArg?.relations).toEqual(['annotation', 'metadata']);
		});

		it('should add metadata to a caller-provided object of relations', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([]);

			await executionPersistence.findMultipleExecutions(
				{ relations: { annotation: true } },
				{ includeData: true },
			);

			const findArg = executionRepository.find.mock.calls[0][0];
			expect(findArg?.relations).toEqual({ annotation: true, metadata: true });
		});

		it('should not duplicate metadata when the caller already requested it', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([]);

			await executionPersistence.findMultipleExecutions(
				{ relations: ['metadata'] },
				{ includeData: true },
			);

			const findArg = executionRepository.find.mock.calls[0][0];
			expect(findArg?.relations).toEqual(['metadata']);
		});

		it('should force-select routing fields when a caller-provided array `select` omits them', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([]);

			await executionPersistence.findMultipleExecutions(
				{ select: ['id', 'mode'] },
				{ includeData: true },
			);

			const findArg = executionRepository.find.mock.calls[0][0];
			expect(findArg?.select).toEqual(['id', 'mode', 'workflowId', 'storedAt', 'bundleFileName']);
		});

		it('should force-select routing fields when a caller-provided object `select` omits them', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([]);

			await executionPersistence.findMultipleExecutions(
				{ select: { mode: true } },
				{ includeData: true },
			);

			const findArg = executionRepository.find.mock.calls[0][0];
			expect(findArg?.select).toEqual({
				mode: true,
				id: true,
				workflowId: true,
				storedAt: true,
				bundleFileName: true,
			});
		});

		it('should not touch `select` when the caller did not narrow columns', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([]);

			await executionPersistence.findMultipleExecutions(
				{ where: { workflowId: wf } },
				{
					includeData: true,
				},
			);

			const findArg = executionRepository.find.mock.calls[0][0];
			expect(findArg?.select).toBeUndefined();
		});

		it('should report a successful execution whose data is an empty stringified array', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([makeEntity('a', 'db')]);
			// Distinct snapshot id proves the report uses the bundle's workflow id, not the entity's.
			const bundle = {
				...makeBundle('a'),
				data: '[]',
				workflowData: { ...makeBundle('a').workflowData, id: 'wf-from-snapshot' },
			};
			dbStore.readMany.mockResolvedValue(new Map([['a', bundle]]));

			await executionPersistence.findMultipleExecutions({}, { includeData: true });

			expect(errorReporter.error).toHaveBeenCalledWith(
				'Found successful execution where data is empty stringified array',
				{ extra: { executionId: 'a', workflowId: 'wf-from-snapshot' } },
			);
		});

		it('should return an empty array when no entities match', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([]);

			const result = await executionPersistence.findMultipleExecutions({}, { includeData: true });

			expect(result).toEqual([]);
			expect(dbStore.readMany).not.toHaveBeenCalled();
			expect(jsonStore.readMany).not.toHaveBeenCalled();
		});
	});

	describe('findManyInWorkflows', () => {
		const wf = 'wf-1';
		const where = { workflowId: wf };
		const publicApiSelect = [
			'id',
			'mode',
			'retryOf',
			'retrySuccessId',
			'startedAt',
			'stoppedAt',
			'workflowId',
			'waitTill',
			'finished',
			'status',
		];

		beforeEach(() => {
			executionRepository.getFindManyInWorkflowsCondition.mockReturnValue(where);
		});

		it('should query per the repository where condition, without data when not requested', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findMultipleExecutions.mockResolvedValue([]);
			const options = { limit: 10 };

			await executionPersistence.findManyInWorkflows([wf], options);

			expect(executionRepository.getFindManyInWorkflowsCondition).toHaveBeenCalledWith(
				[wf],
				options,
			);
			expect(executionRepository.findMultipleExecutions).toHaveBeenCalledWith(
				{ select: publicApiSelect, where, order: { id: 'DESC' }, take: 10 },
				{ includeData: undefined, unflattenData: true },
			);
		});

		it('should read data from the matching store when data is requested', async () => {
			const executionPersistence = createPersistenceService('db');

			const entity = {
				id: 'exec-1',
				workflowId: wf,
				storedAt: 's3',
				metadata: [],
				status: 'success',
			} as unknown as ExecutionEntity;
			executionRepository.find.mockResolvedValue([entity]);
			jsonStore.readMany.mockResolvedValue(
				new Map([
					[
						'exec-1',
						{
							data: '[{},{}]',
							workflowData: { id: wf, name: 'wf', nodes: [], connections: {} },
							workflowVersionId: 'v1',
							version: 1 as const,
						},
					],
				]),
			);

			const result = await executionPersistence.findManyInWorkflows([wf], {
				limit: 10,
				includeData: true,
			});

			expect(jsonStore.readMany).toHaveBeenCalledWith([
				{ workflowId: wf, executionId: 'exec-1', storedAt: 's3' },
			]);
			expect(result).toHaveLength(1);
			expect(result[0].id).toBe('exec-1');
		});
	});

	const deletedRowIds = () =>
		executionRepository.deleteWithBundleFileNames.mock.calls.map(([rows]) =>
			rows.map((row) => row.id),
		);

	describe('hardDelete', () => {
		const executionPersistence = createPersistenceService('db');
		const baseTarget = { workflowId: 'wf-1', executionId: 'exec-1' };

		it('should delete execution, binary data, and blob data when storedAt is fs', async () => {
			const target = { ...baseTarget, storedAt: 'fs' as const };
			storeRows([target]);

			await executionPersistence.hardDelete(target);

			expect(deletedRowIds()).toEqual([['exec-1']]);
			expect(binaryDataService.deleteMany).toHaveBeenCalledWith([{ type: 'execution', ...target }]);
			expect(jsonStore.delete).toHaveBeenCalledWith([{ ...target, bundleFileName: 'bundle.json' }]);
		});

		it('should delete execution and binary data but no blob data when storedAt is db', async () => {
			const target = { ...baseTarget, storedAt: 'db' as const };

			await executionPersistence.hardDelete(target);

			expect(deletedRowIds()).toEqual([['exec-1']]);
			expect(binaryDataService.deleteMany).toHaveBeenCalledWith([{ type: 'execution', ...target }]);
			expect(jsonStore.delete).toHaveBeenCalledWith([]);
		});

		it('should handle array of targets', async () => {
			const targets = [
				{ workflowId: 'wf-1', executionId: 'exec-1', storedAt: 'fs' as const },
				{ workflowId: 'wf-2', executionId: 'exec-2', storedAt: 'db' as const },
			];
			storeRows(targets);

			await executionPersistence.hardDelete(targets);

			expect(deletedRowIds()).toEqual([['exec-1', 'exec-2']]);
			expect(binaryDataService.deleteMany).toHaveBeenCalledWith([
				{ type: 'execution', ...targets[0] },
				{ type: 'execution', ...targets[1] },
			]);
			expect(jsonStore.delete).toHaveBeenCalledWith([
				{ ...targets[0], bundleFileName: 'bundle.json' },
			]);
		});

		it('should skip all operations when given empty array', async () => {
			await executionPersistence.hardDelete([]);

			expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
			expect(binaryDataService.deleteMany).not.toHaveBeenCalled();
			expect(jsonStore.delete).not.toHaveBeenCalled();
		});

		it('should delete execution, binary data, and blob data when storedAt is s3', async () => {
			const target = { ...baseTarget, storedAt: 's3' as const };
			storeRows([target]);

			await executionPersistence.hardDelete(target);

			expect(deletedRowIds()).toEqual([['exec-1']]);
			expect(binaryDataService.deleteMany).toHaveBeenCalledWith([{ type: 'execution', ...target }]);
			expect(jsonStore.delete).toHaveBeenCalledWith([{ ...target, bundleFileName: 'bundle.json' }]);
		});

		it('should pass all blob-stored targets to the store, excluding db', async () => {
			const targets = [
				{ workflowId: 'wf-1', executionId: 'exec-1', storedAt: 'fs' as const },
				{ workflowId: 'wf-2', executionId: 'exec-2', storedAt: 's3' as const },
				{ workflowId: 'wf-3', executionId: 'exec-3', storedAt: 'az' as const },
				{ workflowId: 'wf-4', executionId: 'exec-4', storedAt: 'db' as const },
			];
			storeRows(targets);

			await executionPersistence.hardDelete(targets);

			expect(deletedRowIds()).toEqual([['exec-1', 'exec-2', 'exec-3', 'exec-4']]);
			expect(jsonStore.delete).toHaveBeenCalledWith(
				targets.slice(0, 3).map((target) => ({ ...target, bundleFileName: 'bundle.json' })),
			);
		});

		it('deletes the file that the row names, not the one the caller knows', async () => {
			const target = { ...baseTarget, storedAt: 'fs' as const };
			storeRows([{ ...target, bundleFileName: 'bundle-a.json' }]);

			await executionPersistence.hardDelete(target);

			expect(jsonStore.delete).toHaveBeenCalledWith([
				{ ...target, bundleFileName: 'bundle-a.json' },
			]);
		});

		it('deletes the newer file and then the row when a write moved the row during the delete', async () => {
			const target = { ...baseTarget, storedAt: 'fs' as const };
			storeRows([{ ...target, bundleFileName: 'bundle-a.json' }]);
			executionRepository.deleteWithBundleFileNames.mockImplementationOnce(async () => {
				storeRows([{ ...target, bundleFileName: 'bundle-b.json' }]);
				return ['exec-1'];
			});

			await executionPersistence.hardDelete(target);

			expect(jsonStore.delete.mock.calls).toEqual([
				[[{ ...target, bundleFileName: 'bundle-a.json' }]],
				[[{ ...target, bundleFileName: 'bundle-b.json' }]],
			]);
			expect(executionRepository.deleteWithBundleFileNames).toHaveBeenLastCalledWith([
				{ id: 'exec-1', workflowId: 'wf-1', storedAt: 'fs', bundleFileName: 'bundle-b.json' },
			]);
		});

		it('throws when writes keep moving the row during the delete', async () => {
			const target = { ...baseTarget, storedAt: 'fs' as const };
			storeRows([target]);
			executionRepository.deleteWithBundleFileNames.mockResolvedValue(['exec-1']);

			await expect(executionPersistence.hardDelete(target)).rejects.toThrow(
				'Execution data kept changing during a delete',
			);

			expect(executionRepository.deleteWithBundleFileNames).toHaveBeenCalledTimes(5);
		});

		it('should not delete the rows when the blob delete rejects', async () => {
			const target = { ...baseTarget, storedAt: 'fs' as const };
			storeRows([target]);
			jsonStore.delete.mockRejectedValueOnce(new Error('blob store down'));

			await expect(executionPersistence.hardDelete(target)).rejects.toThrow('blob store down');

			expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
		});

		it('should not delete the payload or the rows when the binary data delete rejects', async () => {
			const target = { ...baseTarget, storedAt: 'fs' as const };
			binaryDataService.deleteMany.mockRejectedValueOnce(new Error('binary store down'));

			await expect(executionPersistence.hardDelete(target)).rejects.toThrow('binary store down');

			expect(jsonStore.delete).not.toHaveBeenCalled();
			expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
		});

		it('should delete binaries, then the payload, then the rows', async () => {
			const target = { ...baseTarget, storedAt: 'fs' as const };
			storeRows([target]);

			await executionPersistence.hardDelete(target);

			const [rows] = executionRepository.deleteWithBundleFileNames.mock.invocationCallOrder;
			const [binary] = binaryDataService.deleteMany.mock.invocationCallOrder;
			const [blobs] = jsonStore.delete.mock.invocationCallOrder;
			expect(binary).toBeLessThan(blobs);
			expect(blobs).toBeLessThan(rows);
		});
	});

	describe('hardDeleteById', () => {
		const executionPersistence = createPersistenceService('db');

		it('resolves storage ownership before deleting the row and blob payloads', async () => {
			executionRepository.findOne.mockResolvedValue(
				Object.assign(new ExecutionEntity(), {
					id: 'exec-1',
					workflowId: 'wf-1',
					storedAt: 'fs' as const,
				}),
			);

			storeRows([{ executionId: 'exec-1', workflowId: 'wf-1', storedAt: 'fs' }]);

			await executionPersistence.hardDeleteById('exec-1');

			expect(executionRepository.findOne).toHaveBeenCalledWith({
				select: ['id', 'workflowId', 'storedAt'],
				where: { id: 'exec-1' },
				withDeleted: true,
			});
			expect(deletedRowIds()).toEqual([['exec-1']]);
			expect(binaryDataService.deleteMany).toHaveBeenCalledWith([
				{ type: 'execution', executionId: 'exec-1', workflowId: 'wf-1', storedAt: 'fs' },
			]);
			expect(jsonStore.delete).toHaveBeenCalledWith([
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					storedAt: 'fs',
					bundleFileName: 'bundle.json',
				},
			]);
		});

		it('does nothing when the execution no longer exists', async () => {
			executionRepository.findOne.mockResolvedValue(null);

			await executionPersistence.hardDeleteById('missing');

			expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
			expect(binaryDataService.deleteMany).not.toHaveBeenCalled();
			expect(jsonStore.delete).not.toHaveBeenCalled();
		});
	});

	describe('hardDeleteBy', () => {
		const executionPersistence = createPersistenceService('db');
		Object.assign(executionRepository, { hardDeletionBatchSize: 100 });
		const criteria = {
			filters: { id: '1' },
			accessibleWorkflowIds: ['wf-1'],
			deleteConditions: { ids: ['1'] },
		};

		it('should delete blob data per the refs returned by the repository, excluding db', async () => {
			const refs = [
				{ workflowId: 'wf-1', executionId: 'exec-1', storedAt: 'fs' as const },
				{ workflowId: 'wf-2', executionId: 'exec-2', storedAt: 's3' as const },
				{ workflowId: 'wf-3', executionId: 'exec-3', storedAt: 'az' as const },
				{ workflowId: 'wf-4', executionId: 'exec-4', storedAt: 'db' as const },
			];
			executionRepository.findExecutionsToDelete.mockResolvedValue(refs);
			storeRows(refs);

			await executionPersistence.hardDeleteBy(criteria);

			expect(executionRepository.findExecutionsToDelete).toHaveBeenCalledWith(criteria);
			expect(jsonStore.delete).toHaveBeenCalledWith(
				refs.slice(0, 3).map((ref) => ({ ...ref, bundleFileName: 'bundle.json' })),
			);
		});

		it('should delete no blob data when no refs are returned', async () => {
			executionRepository.findExecutionsToDelete.mockResolvedValue([]);

			await executionPersistence.hardDeleteBy(criteria);

			expect(jsonStore.delete).not.toHaveBeenCalled();
			expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
		});

		it('should keep the rows and skip the payload delete when the binary delete fails', async () => {
			executionRepository.findExecutionsToDelete.mockResolvedValue([
				{ workflowId: 'wf-1', executionId: 'exec-1', storedAt: 'az' as const },
			]);
			binaryDataService.deleteMany.mockRejectedValueOnce(new Error('azure down'));

			await expect(executionPersistence.hardDeleteBy(criteria)).rejects.toThrow('azure down');

			expect(jsonStore.delete).not.toHaveBeenCalled();
			expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
		});
	});

	describe('hardDeleteByWorkflowId', () => {
		const executionPersistence = createPersistenceService('db');

		const executionRow = (id: string, storedAt: 'db' | 'fs' = 'db') => ({
			executionId: id,
			workflowId: 'wf-1',
			storedAt,
		});

		it('should delete executions in batches until none remain, including soft-deleted ones', async () => {
			executionRepository.findForDeletionByWorkflowId
				.mockResolvedValueOnce([executionRow('exec-1'), executionRow('exec-2', 'fs')])
				.mockResolvedValueOnce([executionRow('exec-3')])
				.mockResolvedValueOnce([]);
			storeRows([executionRow('exec-2', 'fs')]);

			await executionPersistence.hardDeleteByWorkflowId('wf-1');

			expect(executionRepository.findForDeletionByWorkflowId).toHaveBeenCalledTimes(3);
			expect(executionRepository.findForDeletionByWorkflowId).toHaveBeenCalledWith('wf-1', 500);
			expect(deletedRowIds()).toEqual([['exec-1', 'exec-2'], ['exec-3']]);
			expect(binaryDataService.deleteMany).toHaveBeenCalledTimes(2);
			expect(jsonStore.delete).toHaveBeenNthCalledWith(1, [
				{
					executionId: 'exec-2',
					workflowId: 'wf-1',
					storedAt: 'fs',
					bundleFileName: 'bundle.json',
				},
			]);
		});

		it('should delete nothing when the workflow has no executions', async () => {
			executionRepository.findForDeletionByWorkflowId.mockResolvedValueOnce([]);

			await executionPersistence.hardDeleteByWorkflowId('wf-1');

			expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();
			expect(binaryDataService.deleteMany).not.toHaveBeenCalled();
			expect(jsonStore.delete).not.toHaveBeenCalled();
		});

		it('should propagate a batch failure without deleting further batches', async () => {
			executionRepository.findForDeletionByWorkflowId
				.mockResolvedValueOnce([executionRow('exec-1')])
				.mockResolvedValueOnce([executionRow('exec-2')]);
			executionRepository.deleteWithBundleFileNames
				.mockResolvedValueOnce([])
				.mockRejectedValueOnce(new Error('connection lost'));

			await expect(executionPersistence.hardDeleteByWorkflowId('wf-1')).rejects.toThrow(
				'connection lost',
			);

			// first batch was deleted before the failure; retrying resumes from the rest
			expect(deletedRowIds()).toEqual([['exec-1'], ['exec-2']]);
			expect(executionRepository.findForDeletionByWorkflowId).toHaveBeenCalledTimes(2);
		});

		it('should throw instead of looping on when executions keep being added', async () => {
			const sqlitePersistence = createPersistenceService('db', 'sqlite');
			executionRepository.findForDeletionByWorkflowId.mockResolvedValue([executionRow('exec-1')]);

			await expect(sqlitePersistence.hardDeleteByWorkflowId('wf-1')).rejects.toThrow(
				'executions keep being added',
			);

			expect(executionRepository.findForDeletionByWorkflowId).toHaveBeenCalledTimes(20_001); // fixed per-run batch cap + final probe
			expect(executionRepository.query).not.toHaveBeenCalled(); // no catalog estimate outside Postgres
			executionRepository.findForDeletionByWorkflowId.mockReset();
		});

		it('should succeed when the deletion converges exactly on the last allowed batch', async () => {
			const sqlitePersistence = createPersistenceService('db', 'sqlite');
			for (let i = 0; i < 20_000; i++) {
				executionRepository.findForDeletionByWorkflowId.mockResolvedValueOnce([
					executionRow('exec-1'),
				]);
			}
			executionRepository.findForDeletionByWorkflowId.mockResolvedValue([]); // final probe finds none left

			await expect(sqlitePersistence.hardDeleteByWorkflowId('wf-1')).resolves.toBeUndefined();

			expect(executionRepository.findForDeletionByWorkflowId).toHaveBeenCalledTimes(20_001); // 20k full batches + final probe
			executionRepository.findForDeletionByWorkflowId.mockReset();
		});

		it('should scale the safeguard cap with the table-size estimate on Postgres', async () => {
			executionRepository.query.mockResolvedValueOnce([{ estimate: '10000000' }]);
			executionRepository.findForDeletionByWorkflowId.mockResolvedValue([executionRow('exec-1')]);

			await expect(executionPersistence.hardDeleteByWorkflowId('wf-1')).rejects.toThrow(
				'executions keep being added',
			);

			// 2 x 10M estimate / 500 per batch = 40k batches, + final probe
			expect(executionRepository.findForDeletionByWorkflowId).toHaveBeenCalledTimes(40_001);
			executionRepository.findForDeletionByWorkflowId.mockReset();
		});

		it('should fall back to the fixed cap when the Postgres estimate is unavailable', async () => {
			executionRepository.query.mockResolvedValueOnce([{ estimate: '-1' }]); // never-analyzed table
			executionRepository.findForDeletionByWorkflowId.mockResolvedValue([executionRow('exec-1')]);

			await expect(executionPersistence.hardDeleteByWorkflowId('wf-1')).rejects.toThrow(
				'executions keep being added',
			);

			expect(executionRepository.findForDeletionByWorkflowId).toHaveBeenCalledTimes(20_001);
			executionRepository.findForDeletionByWorkflowId.mockReset();
		});
	});

	describe('deleteUnsaved', () => {
		const target = { workflowId: 'wf-1', executionId: 'exec-1', storedAt: 'db' as const };
		const outcome = { status: 'success' as const, finished: true, stoppedAt: new Date() };

		beforeEach(() => {
			executionRepository.update.mockReset();
		});

		it('should soft-delete with backdated `deletedAt` and the final state when pruning is enabled', async () => {
			vi.useFakeTimers();
			const now = Date.now();

			executionsConfig.pruneData = true;
			executionsConfig.pruneDataHardDeleteBuffer = 1;
			const executionPersistence = createPersistenceService('db');
			executionRepository.update.mockResolvedValueOnce(affected(1));

			const result = await executionPersistence.deleteInFlightExecution(target, outcome);

			expect(result).toEqual({ ended: true });
			expect(executionRepository.update).toHaveBeenCalledTimes(1);
			expect(executionRepository.update).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'exec-1' }),
				{ deletedAt: new Date(now - 3600_000), ...outcome },
			);
			expect(executionRepository.deleteWithBundleFileNames).not.toHaveBeenCalled();

			vi.useRealTimers();
		});

		it('should not report ended when another write already finished the run', async () => {
			executionsConfig.pruneData = true;
			const executionPersistence = createPersistenceService('db');
			executionRepository.update
				.mockResolvedValueOnce(affected(0))
				.mockResolvedValueOnce(affected(1));

			const result = await executionPersistence.deleteInFlightExecution(target, outcome);

			expect(result).toEqual({ ended: false });
			expect(executionRepository.update).toHaveBeenCalledTimes(2);
		});

		it('should write the final state, then hard-delete, when pruning is disabled', async () => {
			executionsConfig.pruneData = false;
			const executionPersistence = createPersistenceService('db');
			executionRepository.update.mockResolvedValueOnce(affected(1));

			const result = await executionPersistence.deleteInFlightExecution(target, outcome);

			expect(result).toEqual({ ended: true });
			expect(executionRepository.update).toHaveBeenCalledWith(
				{ id: 'exec-1', status: In(['new', 'running', 'unknown', 'waiting']) },
				outcome,
			);
			expect(deletedRowIds()).toEqual([['exec-1']]);
			const [writeOrder] = executionRepository.update.mock.invocationCallOrder;
			const [deleteOrder] = executionRepository.deleteWithBundleFileNames.mock.invocationCallOrder;
			expect(writeOrder).toBeLessThan(deleteOrder);
		});
	});

	describe('softDeleteWithOutcome', () => {
		const outcome = { status: 'error' as const, finished: false, stoppedAt: new Date() };

		beforeEach(() => {
			executionRepository.update.mockReset();
		});

		it('should soft-delete and write the final state in one statement', async () => {
			vi.useFakeTimers();
			const now = new Date();
			const executionPersistence = createPersistenceService('db');
			executionRepository.update.mockResolvedValueOnce(affected(1));

			const result = await executionPersistence.softDeleteWithOutcome('exec-1', outcome);

			expect(result).toEqual({ ended: true });
			expect(executionRepository.update).toHaveBeenCalledTimes(1);
			expect(executionRepository.update).toHaveBeenCalledWith(
				{ id: 'exec-1', status: In(['new', 'running', 'unknown', 'waiting']) },
				{ deletedAt: now, ...outcome },
			);
			expect(executionRepository.softDelete).not.toHaveBeenCalled();

			vi.useRealTimers();
		});

		it('should only soft-delete a canceled run', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.update.mockResolvedValue(affected(0));

			const result = await executionPersistence.softDeleteWithOutcome('exec-1', outcome);

			expect(result).toEqual({ ended: false });
			expect(executionRepository.softDelete).toHaveBeenCalledWith('exec-1');
		});
	});

	describe('execution data metrics events', () => {
		const createPayload: CreateExecutionPayload = {
			data: runData,
			workflowData,
			mode: 'manual',
			finished: false,
			status: 'new',
			workflowId: 'workflow-123',
		};

		const readBundle = {
			data: '[{"resultData":"1"},{}]',
			workflowData: { id: 'wf-1', name: 's', nodes: [], connections: {}, settings: undefined },
			workflowVersionId: 'v-1',
			version: 1 as const,
		};

		const entity = (storedAt: 'db' | 'fs', id = 'exec-1') =>
			({
				id,
				workflowId: 'wf-1',
				storedAt,
				metadata: [],
				annotation: undefined,
				status: 'success',
			}) as unknown as ExecutionEntity;

		it('emits a successful write event on create', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.manager.transaction = createMockTx(createMockTransaction());

			await executionPersistence.createRecordWithoutRun(createPayload);

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-write',
				expect.objectContaining({
					mode: 'db',
					workflowId: 'workflow-123',
					success: true,
					durationMs: expect.any(Number),
				}),
			);
		});

		it('emits a failed write event when the store write throws', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.manager.transaction = createMockTx(createMockTransaction());
			dbStore.write.mockRejectedValueOnce(new Error('disk full'));

			await expect(executionPersistence.createRecordWithoutRun(createPayload)).rejects.toThrow(
				'disk full',
			);

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-write',
				expect.objectContaining({ mode: 'db', workflowId: 'workflow-123', success: false }),
			);
		});

		it('emits a successful read event when a single bundle is found', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(entity('db'));
			dbStore.read.mockResolvedValue(readBundle);

			await executionPersistence.findSingleExecution('exec-1', { includeData: true });

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: true, unreadableBundles: 0 }),
			);
		});

		it('emits a failed read with one unreadable bundle when a single bundle is missing', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(entity('db'));
			dbStore.read.mockResolvedValue(null);

			await executionPersistence.findSingleExecution('exec-1', { includeData: true });

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: false, unreadableBundles: 1 }),
			);
		});

		it('emits a read failure and no write when the read-merge bundle is missing', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(entity('db'));
			executionRepository.manager.transaction = createMockTx(createMockTransaction());
			dbStore.readWorkflowData.mockResolvedValue(null);

			await expect(
				executionPersistence.updateExistingExecution('exec-1', { data: runData }),
			).rejects.toBeInstanceOf(MissingExecutionDataError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: false, unreadableBundles: 1 }),
			);
			expect(eventService.emit).not.toHaveBeenCalledWith('execution-data-write', expect.anything());
		});

		it('counts dropped bundles from a partial batch read as unreadable', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.find.mockResolvedValue([entity('db', 'exec-1'), entity('db', 'exec-2')]);
			dbStore.readMany.mockResolvedValue(new Map([['exec-1', readBundle]]));

			await executionPersistence.findMultipleExecutions({}, { includeData: true });

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: true, unreadableBundles: 1 }),
			);
		});

		it('emits a failed read with zero unreadable bundles when the store read throws', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(entity('db'));
			dbStore.read.mockRejectedValueOnce(new Error('db connection lost'));

			await expect(
				executionPersistence.findSingleExecution('exec-1', { includeData: true }),
			).rejects.toThrow('db connection lost');

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: false, unreadableBundles: 0 }),
			);
		});

		it('emits a failed read with one unreadable bundle when a fetched bundle fails to deserialize', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(entity('db'));
			dbStore.read.mockResolvedValue({ ...readBundle, data: 'not-valid-flatted' });

			await expect(
				executionPersistence.findSingleExecution('exec-1', {
					includeData: true,
					unflattenData: true,
				}),
			).rejects.toBeInstanceOf(CorruptedExecutionDataError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: false, unreadableBundles: 1 }),
			);
		});

		it('emits a failed read with one unreadable bundle when the store read reports corruption', async () => {
			const executionPersistence = createPersistenceService('fs');
			executionRepository.findOne.mockResolvedValue(entity('fs'));
			jsonStore.read.mockRejectedValueOnce(
				new CorruptedExecutionDataError(
					{ workflowId: 'wf-1', executionId: 'exec-1' },
					new Error('x'),
				),
			);

			await expect(
				executionPersistence.findSingleExecution('exec-1', { includeData: true }),
			).rejects.toBeInstanceOf(CorruptedExecutionDataError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'fs', success: false, unreadableBundles: 1 }),
			);
		});

		it('emits a read failure with one unreadable bundle when the read-merge read reports corruption', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(entity('db'));
			executionRepository.manager.transaction = createMockTx(createMockTransaction());
			dbStore.readWorkflowData.mockRejectedValueOnce(
				new CorruptedExecutionDataError(
					{ workflowId: 'wf-1', executionId: 'exec-1' },
					new Error('x'),
				),
			);

			await expect(
				executionPersistence.updateExistingExecution('exec-1', { data: runData }),
			).rejects.toBeInstanceOf(CorruptedExecutionDataError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: false, unreadableBundles: 1 }),
			);
		});

		it('counts a corrupt bundle in a batch as unreadable, reports it, and returns the rest', async () => {
			const executionPersistence = createPersistenceService('db');
			const good = entity('db', 'exec-1');
			const corrupt = entity('db', 'exec-2');
			executionRepository.find.mockResolvedValue([good, corrupt]);
			dbStore.readMany.mockResolvedValue(
				new Map([
					['exec-1', readBundle],
					['exec-2', { ...readBundle, data: 'not-valid-flatted' }],
				]),
			);

			const result = await executionPersistence.findMultipleExecutions(
				{},
				{ includeData: true, unflattenData: true },
			);

			expect(result.map((e) => e.id)).toEqual(['exec-1']);
			expect(executionRepository.reportInvalidExecutions).toHaveBeenCalledWith([corrupt]);
			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: true, unreadableBundles: 1 }),
			);
		});

		it('fails the batch when an assembly error is not a corrupt bundle', async () => {
			const executionPersistence = createPersistenceService('db');
			// `metadata: undefined` makes assembly throw a plain `TypeError`, not a corruption error.
			const broken = {
				id: 'exec-1',
				workflowId: 'wf-1',
				storedAt: 'db',
				metadata: undefined,
				annotation: undefined,
				status: 'success',
			} as unknown as ExecutionEntity;
			executionRepository.find.mockResolvedValue([broken]);
			dbStore.readMany.mockResolvedValue(new Map([['exec-1', readBundle]]));

			await expect(
				executionPersistence.findMultipleExecutions({}, { includeData: true }),
			).rejects.toThrow();

			expect(executionRepository.reportInvalidExecutions).not.toHaveBeenCalled();
		});

		it('treats an unsupported execution-data version as a corrupt bundle', async () => {
			const executionPersistence = createPersistenceService('db');
			executionRepository.findOne.mockResolvedValue(entity('db'));
			// Parses fine, but carries a version the migration step does not support.
			dbStore.read.mockResolvedValue({ ...readBundle, data: '[{"version":99}]' });

			await expect(
				executionPersistence.findSingleExecution('exec-1', {
					includeData: true,
					unflattenData: true,
				}),
			).rejects.toBeInstanceOf(CorruptedExecutionDataError);

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: false, unreadableBundles: 1 }),
			);
		});

		it('keeps the missing-bundle count when an unexpected error fails the batch', async () => {
			const executionPersistence = createPersistenceService('db');
			const missing = entity('db', 'exec-1');
			// `metadata: undefined` makes assembly throw a plain `TypeError`, not a corruption error.
			const broken = {
				id: 'exec-2',
				workflowId: 'wf-1',
				storedAt: 'db',
				metadata: undefined,
				annotation: undefined,
				status: 'success',
			} as unknown as ExecutionEntity;
			executionRepository.find.mockResolvedValue([missing, broken]);
			dbStore.readMany.mockResolvedValue(new Map([['exec-2', readBundle]]));

			await expect(
				executionPersistence.findMultipleExecutions({}, { includeData: true }),
			).rejects.toThrow();

			expect(eventService.emit).toHaveBeenCalledWith(
				'execution-data-read',
				expect.objectContaining({ mode: 'db', success: false, unreadableBundles: 1 }),
			);
		});
	});

	// s3 stands in for all external blob locations: ExecutionPersistence routes the location
	// string opaquely to the JSON store, so s3 and az exercise the same code path here.
	describe('s3 mode', () => {
		const loc = 's3' as const;

		const createPayload: CreateExecutionPayload = {
			data: runData,
			workflowData,
			mode: 'manual',
			finished: false,
			status: 'new',
			workflowId: 'workflow-123',
		};

		const bundle = {
			data: '[{"resultData":"1"},{}]',
			workflowData: { id: 'wf-1', name: 's', nodes: [], connections: {}, settings: undefined },
			workflowVersionId: 'v-1',
			version: 1 as const,
		};

		const blobEntity = (id = 'exec-1') =>
			({
				id,
				workflowId: 'wf-1',
				storedAt: loc,
				metadata: [],
				annotation: undefined,
				status: 'success',
			}) as unknown as ExecutionEntity;

		it(`writes to the ${loc} location on create with \`storedAt: ${loc}\``, async () => {
			const executionPersistence = createPersistenceService(loc);
			const mockTx = createMockTransaction();
			executionRepository.runInTransaction = createMockRunInTransaction(mockTx);

			const insertBuilder = createMockInsertBuilder();
			mockTx.createQueryBuilder.mockReturnValue(insertBuilder as never);

			const executionId = await executionPersistence.createRecordWithoutRun(createPayload);

			expect(executionId).toBe('exec-1');
			expect(insertBuilder.inserted).toMatchObject({ id: 'exec-1', storedAt: loc });
			expect(jsonStore.write).toHaveBeenCalledWith(
				{
					workflowId: 'workflow-123',
					executionId: 'exec-1',
					bundleFileName: expect.stringMatching(/^bundle-/) as string,
				},
				expect.objectContaining({ workflowVersionId: 'version-abc' }),
				loc,
			);
			expect(dbStore.write).not.toHaveBeenCalled();
		});

		it(`reads from the ${loc} location on findSingleExecution`, async () => {
			const executionPersistence = createPersistenceService(loc);
			executionRepository.findOne.mockResolvedValue(blobEntity());
			jsonStore.read.mockResolvedValue(bundle);

			const result = await executionPersistence.findSingleExecution('exec-1', {
				includeData: true,
			});

			expect(jsonStore.read).toHaveBeenCalledWith(
				{ workflowId: 'wf-1', executionId: 'exec-1' },
				loc,
			);
			expect(result).toMatchObject({ data: bundle.data, workflowData: bundle.workflowData });
			expect(dbStore.read).not.toHaveBeenCalled();
		});

		it(`hard-fails a missing ${loc} bundle like fs (throw), unlike db (report + undefined)`, async () => {
			const executionPersistence = createPersistenceService(loc);
			const entity = blobEntity();
			executionRepository.findOne.mockResolvedValue(entity);
			jsonStore.read.mockResolvedValue(null);

			await expect(
				executionPersistence.findSingleExecution('exec-1', { includeData: true }),
			).rejects.toBeInstanceOf(MissingExecutionDataError);
			expect(executionRepository.reportInvalidExecutions).not.toHaveBeenCalled();
		});

		it(`partitions a multi-read to the ${loc} location`, async () => {
			const executionPersistence = createPersistenceService(loc);
			executionRepository.find.mockResolvedValue([blobEntity('a'), blobEntity('b')]);
			jsonStore.readMany.mockResolvedValue(
				new Map([
					['a', bundle],
					['b', bundle],
				]),
			);

			const result = await executionPersistence.findMultipleExecutions({}, { includeData: true });

			expect(jsonStore.readMany).toHaveBeenCalledWith([
				{ workflowId: 'wf-1', executionId: 'a', storedAt: loc },
				{ workflowId: 'wf-1', executionId: 'b', storedAt: loc },
			]);
			expect(result).toHaveLength(2);
			expect(dbStore.readMany).not.toHaveBeenCalled();
		});
	});
});
