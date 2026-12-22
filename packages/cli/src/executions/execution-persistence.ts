import { parseFlatted } from '@n8n/backend-common';
import {
	EventService,
	ExecutionLedger,
	ExecutionRetentionService,
	CorruptedExecutionDataError,
	ExecutionDataJsonStore,
	isExecutionDataPayload,
	newBundleFileName,
	type BlobStorageLocation,
	type BundleRef,
	type BundleWorkflowSnapshot,
	type ExecutionDataPayload,
	type ExecutionRef,
	toWorkflowSnapshot,
} from '@n8n/backend-services';
import { DatabaseConfig, ExecutionsConfig } from '@n8n/config';
import { assertClearedFor, type PolicyCleared } from '@n8n/decorators';
import { Time } from '@n8n/constants';
import type {
	CreateExecutionPayload,
	EntityManager,
	ExecutionDataStorageLocation,
	ExecutionDeletionCriteria,
	FindManyOptions,
	FindOptionsWhere,
	IExecutionBase,
	IExecutionFlattedDb,
	IExecutionResponse,
	OperationContext,
	UpdateExecutionConditions,
} from '@n8n/db';
import { ExecutionEntity, ExecutionRepository, In, Not } from '@n8n/db';
import { Service } from '@n8n/di';
import { stringify } from 'flatted';
import chunk from 'lodash/chunk';
import { BinaryDataService, ErrorReporter, StorageConfig } from 'n8n-core';
import type {
	ExecutionStatus,
	IRunExecutionData,
	IRunExecutionDataAll,
	WorkflowExecuteMode,
	WorkflowExecutionSource,
} from 'n8n-workflow';
import {
	createEmptyRunExecutionData,
	isTerminalExecutionStatus,
	migrateRunExecutionData,
	UNFINISHED_EXECUTION_STATUSES,
} from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';

import { DbStore } from './execution-data/db-store';
import { MissingExecutionDataError } from './execution-data/missing-execution-data.error';
import { UnreadableRunDataError } from './execution-data/unreadable-run-data.error';
import { sumBinaryDataBytes } from './sum-binary-data-bytes';
import { DuplicateExecutionError } from '../errors/duplicate-execution.error';

type DeletionTarget = ExecutionRef & { storedAt: ExecutionDataStorageLocation };

type ReclaimedTombstone = DeletionTarget & {
	bundleFileName: string;
	mode: WorkflowExecuteMode;
};

export type CreateExecutionOptions = {
	/** Who started the run. The execution row does not store it, so the ledger gets it here. */
	source?: WorkflowExecutionSource;
	/** The owner project of the workflow. The ledger looks it up when this is unset or empty. */
	projectId?: string;
	/** For rows that copy a run from elsewhere: that run is not a run of this instance. */
	skipLedger?: true;
	/**
	 * Runs in the insert transaction, before other connections can see the row.
	 * The insert can still roll back after it, so the caller must undo its effects on failure.
	 */
	onInserted?: (executionId: string) => Promise<void>;
	/**
	 * Receives work that must wait until the caller's own transaction commits.
	 * Without it, the work runs when the insert returns.
	 */
	deferUntilCommitted?: (task: () => Promise<void>) => void;
	/** Bundle from {@link ExecutionPersistence.writeExecutionDataBeforeInsert}. The caller discards it if the create fails. */
	writtenData?: WrittenExecutionData | null;
};

type BlobBundleRef = BundleRef & { storedAt: BlobStorageLocation };

export type WrittenExecutionData = BlobBundleRef & {
	jsonSizeBytes: number;
	binaryDataSizeBytes: number;
};

/** A context that carries the admission token of the run. */
export type AdmittedRunContext = OperationContext & {
	policyCleared: PolicyCleared<'executionAdmission'>;
};

type InFlightExecutionOutcome = Pick<IExecutionResponse, 'status' | 'finished' | 'stoppedAt'>;

/** `ended` is true only for the write that moved the run from an unfinished to a terminal status. */
export type ExecutionOutcomeSaveResult = { updated: boolean; ended: boolean };

type FoundExecution = IExecutionFlattedDb | IExecutionResponse | IExecutionBase;

type UpdatableEntityColumns = Omit<
	Partial<IExecutionResponse>,
	| 'id'
	| 'data'
	| 'workflowId'
	| 'workflowData'
	| 'workflowVersionId'
	| 'createdAt'
	| 'startedAt'
	| 'customData'
	| 'deletedAt'
>;

type OutcomeColumns = UpdatableEntityColumns & Pick<Partial<IExecutionResponse>, 'deletedAt'>;

type UpdateEntity = (
	where: FindOptionsWhere<ExecutionEntity>,
	columns: OutcomeColumns,
) => Promise<{ affected?: number }>;

/**
 * Performs a persistence operation on an execution and its blob of data.
 * Writes per the configured storage mode. Reads per the recorded `storedAt` value.
 */
@Service()
export class ExecutionPersistence {
	/** Batch size for bulk deletion: stays below SQLite's expression-tree depth limit (~1000). */
	private static readonly bulkDeletionBatchSize = 500;

	/**
	 * Fallback runaway safeguard: caps one bulk-deletion run at 10M executions.
	 * On Postgres the cap scales with the table-size estimate instead (see
	 * `maxBulkDeletionBatches`). Deletion resumes on retry, so a larger history
	 * still converges across runs — only a workflow that keeps producing
	 * executions hits the cap repeatedly.
	 */
	private static readonly maxBulkDeletionBatchesPerRun = 20_000;

	private static readonly maxDataChangeAttempts = 5;

	constructor(
		private readonly executionRepository: ExecutionRepository,
		private readonly binaryDataService: BinaryDataService,
		private readonly jsonStore: ExecutionDataJsonStore,
		private readonly dbStore: DbStore,
		private readonly storageConfig: StorageConfig,
		private readonly executionsConfig: ExecutionsConfig,
		private readonly databaseConfig: DatabaseConfig,
		private readonly retention: ExecutionRetentionService,
		private readonly errorReporter: ErrorReporter,
		private readonly eventService: EventService,
		private readonly executionLedger: ExecutionLedger,
	) {}

	/**
	 * Creates the execution row of a run that starts.
	 * `ctx.policyCleared` must hold the `executionAdmission` token for this workflow.
	 *
	 * @throws UnexpectedError when the token is missing or is for another workflow than the row.
	 */
	async createForAdmittedRun(
		payload: CreateExecutionPayload,
		ctx: AdmittedRunContext,
		options: CreateExecutionOptions = {},
	): Promise<string> {
		// The token covers the row's workflow, so the snapshot must not name another one.
		if (payload.workflowData.id !== payload.workflowId) {
			throw new UnexpectedError('The workflow snapshot does not match the workflow of the run');
		}
		assertClearedFor(ctx.policyCleared, 'executionAdmission', {
			type: 'workflow',
			id: payload.workflowId,
		});
		return await this.insertExecution(payload, ctx, options);
	}

	/**
	 * Creates a row that records an outcome but starts no run, for example a run
	 * refused before it started. Such a row needs no admission.
	 */
	async createRecordWithoutRun(
		payload: CreateExecutionPayload,
		ctx: OperationContext = {},
		options: CreateExecutionOptions = {},
	): Promise<string> {
		return await this.insertExecution(payload, ctx, options);
	}

	/** Reserves an execution ID and writes the execution data bundle for it. Returns `null` in `db` mode. */
	async writeExecutionDataBeforeInsert(
		payload: CreateExecutionPayload,
	): Promise<WrittenExecutionData | null> {
		const storedAt = this.storageConfig.modeTag;
		if (storedAt === 'db') return null;

		const { data, workflowData } = payload;
		const ref = {
			workflowId: workflowData.id,
			executionId: await this.executionRepository.reserveId(),
			bundleFileName: newBundleFileName(),
		};
		const bundle: ExecutionDataPayload = {
			data: stringify(data),
			workflowData: toWorkflowSnapshot(workflowData),
			workflowVersionId: workflowData.versionId ?? null,
		};
		const jsonSizeBytes = await this.writeBundle({ ...ref, storedAt }, bundle);
		return { ...ref, storedAt, jsonSizeBytes, binaryDataSizeBytes: sumBinaryDataBytes(data) };
	}

	async deleteIfUnreferenced(target: BlobBundleRef | null) {
		if (!target) return;
		try {
			const row = await this.executionRepository.findOne({
				where: { id: target.executionId },
				select: ['id', 'bundleFileName'],
				withDeleted: true,
			});
			if (row?.bundleFileName === target.bundleFileName) return;
			await this.jsonStore.delete([target]);
		} catch (error) {
			this.errorReporter.error(error, {
				extra: { executionId: target.executionId, storedAt: target.storedAt },
			});
		}
	}

	/** Writes the bundle file, and deletes it if the write fails. */
	private async writeBundle(target: BlobBundleRef, bundle: ExecutionDataPayload) {
		const { storedAt, ...ref } = target;
		try {
			return await this.trackWrite(
				storedAt,
				ref.workflowId,
				async () => await this.jsonStore.write(ref, bundle, storedAt),
			);
		} catch (error) {
			await this.deleteBundles([target]);
			throw error;
		}
	}

	/**
	 * Create an execution entity and persist its data to the configured storage.
	 * - In `db` mode, we write both entity and data to the DB in a transaction.
	 * - In blob modes (`fs`, `s3`, `az`), we write the data first, then insert the row.
	 *
	 * With a `ctx` carrying a transaction, this row commits together with everything
	 * else in it; with none, it gets a transaction of its own.
	 */
	private async insertExecution(
		payload: CreateExecutionPayload,
		ctx: OperationContext,
		options: CreateExecutionOptions,
	): Promise<string> {
		const { data: rawData, workflowData, ...rest } = payload;
		const workflowVersionId = workflowData.versionId ?? null;
		const createdAt = new Date();

		const callerWroteData = options.writtenData !== undefined;
		const writtenData = options.writtenData ?? (await this.writeExecutionDataBeforeInsert(payload));
		const baseEntity = { ...rest, createdAt, workflowVersionId };
		const executionEntity = writtenData
			? {
					...baseEntity,
					id: writtenData.executionId,
					storedAt: writtenData.storedAt,
					bundleFileName: writtenData.bundleFileName,
					jsonSizeBytes: writtenData.jsonSizeBytes,
					binaryDataSizeBytes: writtenData.binaryDataSizeBytes,
				}
			: { ...baseEntity, storedAt: 'db' as const };

		let reclaimedTombstone: ReclaimedTombstone | null = null;
		try {
			const executionId = await this.executionRepository.runInTransaction(ctx, async (tx, c) => {
				reclaimedTombstone = await this.reclaimTombstone(tx, executionEntity.deduplicationKey);
				// Postgres leaves out a serial id unless the insert lists its columns.
				const { identifiers } = writtenData
					? await tx
							.createQueryBuilder()
							.insert()
							.into(ExecutionEntity, Object.keys(executionEntity))
							.values(executionEntity)
							.execute()
					: await tx.insert(ExecutionEntity, executionEntity);
				const executionId = String(identifiers[0].id);
				await options.onInserted?.(executionId);

				if (!writtenData) {
					const ref = { workflowId: workflowData.id, executionId };
					const jsonSizeBytes = await this.trackWrite('db', ref.workflowId, async () => {
						const bundle: ExecutionDataPayload = {
							data: stringify(rawData),
							workflowData: toWorkflowSnapshot(workflowData),
							workflowVersionId,
						};
						return await this.dbStore.write(ref, bundle, tx);
					});
					const binaryDataSizeBytes = sumBinaryDataBytes(rawData);
					await tx.update(
						ExecutionEntity,
						{ id: executionId },
						{ jsonSizeBytes, binaryDataSizeBytes },
					);
				}

				if (this.executionLedger.isEnabled) {
					await this.executionLedger.recordCreated(
						{
							started: {
								executionId,
								workflowId: executionEntity.workflowId,
								workflowName: workflowData.name,
								mode: executionEntity.mode,
								source: options.source,
								projectId: options.projectId || undefined,
								occurredAt: executionEntity.createdAt,
							},
							status: executionEntity.status,
							startedAt: executionEntity.startedAt,
							stoppedAt: executionEntity.stoppedAt,
							isCopy: options.skipLedger,
							reclaimedTombstone,
						},
						c,
					);
				}

				return executionId;
			});

			// Clear the reclaimed tombstone's blob only now, once the replacement has
			// committed (blob deletes are not transactional; see the method).
			const deleteTombstoneData = async () =>
				await this.deleteReclaimedTombstoneData(reclaimedTombstone);
			if (options.deferUntilCommitted) options.deferUntilCommitted(deleteTombstoneData);
			else await deleteTombstoneData();

			return executionId;
		} catch (error) {
			if (!callerWroteData) await this.deleteIfUnreferenced(writtenData);
			if (executionEntity.deduplicationKey && this.isDuplicateExecutionError(error)) {
				throw new DuplicateExecutionError(executionEntity.deduplicationKey, error);
			}
			throw error;
		}
	}

	/**
	 * Clear an orphaned tombstone before claiming its dedup key.
	 *
	 * A prior attempt can insert the execution under this key and then die before
	 * dispatching it, so the row never advances past `new`. That tombstone asserts
	 * an effect that never happened: without clearing it, the redelivered occurrence
	 * collides on insert and the caller mistakes it for an already-run handoff,
	 * dropping the occurrence. Deleting the row lets the redelivery take over the key;
	 * in `db` mode that cascades its data, while blob-stored data (fs/s3/az) lives out
	 * of band and is returned here so `insertExecution` can delete it after the replacement
	 * commits. Any other status reflects a real dispatch, so it is left in place and the
	 * insert still surfaces the duplicate.
	 *
	 * Known imprecision, accepted under the scheduler's at-least-once contract: in
	 * queue mode an execution stays `new` between being enqueued and a worker picking
	 * it up, so a redelivery racing that window deletes a genuinely enqueued row and
	 * re-dispatches the occurrence (the worker's job then finds no execution and fails
	 * noisily, but the occurrence still runs). Telling "inserted, never enqueued" from
	 * "enqueued, not yet picked up" apart needs an enqueued marker the execution row
	 * does not carry.
	 *
	 * @returns the deleted tombstone's storage location, so `insertExecution` can clear its
	 * out-of-band data after committing, or `null` when there was nothing to reclaim.
	 */
	private async reclaimTombstone(
		tx: EntityManager,
		deduplicationKey: string | null | undefined,
	): Promise<ReclaimedTombstone | null> {
		if (!deduplicationKey) return null;

		// Load the tombstone before deleting it so its out-of-band blob can be cleared
		// after the replacement commits. The unique `deduplicationKey` index means at
		// most one row carries this key.
		const tombstone = await tx.findOne(ExecutionEntity, {
			where: { deduplicationKey, status: 'new' },
			select: ['id', 'workflowId', 'storedAt', 'bundleFileName', 'mode'],
		});
		if (!tombstone) return null;

		// Scope the delete to `new`: the `findOne` above takes no lock, so a worker may
		// start the row (moving it out of `new`) between the read and here. Deleting only
		// while still `new` leaves a started execution in place; the redelivery's insert
		// then collides and is handled as an existing handoff. Return null when nothing
		// was deleted, so no blob cleanup runs for a row we kept.
		const { affected } = await tx.delete(ExecutionEntity, { id: tombstone.id, status: 'new' });
		if (!affected) return null;
		return {
			workflowId: tombstone.workflowId,
			executionId: tombstone.id,
			bundleFileName: tombstone.bundleFileName,
			storedAt: tombstone.storedAt,
			mode: tombstone.mode,
		};
	}

	/**
	 * Delete a reclaimed tombstone's out-of-band data blob, best-effort. Called after
	 * the replacement execution has committed, since blob deletes are not
	 * transactional: doing it earlier would strand the tombstone's blob if the insert
	 * rolled back. `toBlobRefs` skips a `db`-stored tombstone, whose data the row
	 * delete already removed. A failed cleanup only leaks the orphan blob, so it is
	 * reported rather than allowed to fail the (already-persisted) create.
	 */
	private async deleteReclaimedTombstoneData(target: ReclaimedTombstone | null): Promise<void> {
		if (!target) return;
		// A `db`-stored tombstone's data cascaded with the row delete, so `toBlobRefs`
		// narrows it away and there is nothing to clear out of band.
		const blobRefs = this.toBlobRefs([target]);
		if (blobRefs.length === 0) return;
		try {
			await this.jsonStore.delete(blobRefs);
		} catch (error) {
			this.errorReporter.error(error, {
				extra: { executionId: target.executionId, storedAt: target.storedAt },
			});
		}
	}

	/**
	 * Update an existing execution and, if the payload includes data fields, its data in the configured storage.
	 * - In `db` mode, we update both entity and data in the DB in a transaction.
	 * - In blob modes (`fs`, `s3`, `az`), we update the entity in the DB and write its data to the blob store.
	 */
	async updateExistingExecution(
		executionId: string,
		execution: Partial<IExecutionResponse>,
		conditions?: UpdateExecutionConditions,
	): Promise<boolean> {
		const { updated } = await this.save(executionId, execution, conditions, { gate: false });
		return updated;
	}

	/**
	 * Like {@link updateExistingExecution}, but also reports whether this write finished the run.
	 * When several writers finish the same run at once, only one of them gets `ended`.
	 */
	async saveExecutionOutcome(
		executionId: string,
		execution: Partial<IExecutionResponse>,
		conditions?: UpdateExecutionConditions,
	): Promise<ExecutionOutcomeSaveResult> {
		return await this.save(executionId, execution, conditions, { gate: true });
	}

	private async save(
		executionId: string,
		execution: Partial<IExecutionResponse>,
		conditions: UpdateExecutionConditions | undefined,
		{ gate }: { gate: boolean },
	): Promise<ExecutionOutcomeSaveResult> {
		const hasDataField = execution.data !== undefined || execution.workflowData !== undefined;

		if (!hasDataField) {
			return await this.updateEntityOnly(executionId, execution, conditions, gate);
		}

		const entity = await this.executionRepository.findOne({
			where: this.buildEntityWhereCondition(executionId, conditions),
			select: ['id', 'workflowId', 'storedAt', 'workflowVersionId', 'bundleFileName'],
			withDeleted: conditions?.includeDeleted,
		});

		if (!entity) return { updated: false, ended: false };

		if (entity.storedAt !== 'db') {
			return await this.applyBlobDataUpdate(
				{ ...entity, storedAt: entity.storedAt },
				execution,
				conditions,
				gate,
			);
		}

		const ref = { workflowId: entity.workflowId, executionId };

		return await this.applyDbDataUpdate(ref, entity.workflowVersionId, execution, conditions, gate);
	}

	/**
	 * Find a single execution by id, dispatching data reads to the store matching its `storedAt`.
	 * - In `db` mode, we load entity, metadata, optional annotation, and data via `DbStore`.
	 * - In blob modes (`fs`, `s3`, `az`), we load entity, metadata, optional annotation from the DB,
	 *   and data via the JSON store.
	 *
	 * A missing data bundle is handled differently per store. In `db` mode the entity and its data
	 * share one database, so an absent data row means a known-corrupt record we report and skip
	 * (soft). In blob modes the entity lives in the DB while its data lives out of band on disk or
	 * in object storage, so a missing bundle points at an out-of-band loss (deletion, unmounted
	 * volume, expired object) that a single-execution read should surface loudly rather than
	 * silently swallow (hard).
	 */
	async findSingleExecution(
		id: string,
		options?: {
			includeData: true;
			includeAnnotation?: boolean;
			unflattenData: true;
			where?: FindOptionsWhere<ExecutionEntity>;
			/** Above this byte size, return empty `data` + `dataTooLargeToDisplay` instead of loading it. `0`/omit loads unconditionally. */
			maxDataSizeBytes?: number;
		},
	): Promise<IExecutionResponse | undefined>;
	async findSingleExecution(
		id: string,
		options?: {
			includeData: true;
			includeAnnotation?: boolean;
			unflattenData?: false | undefined;
			where?: FindOptionsWhere<ExecutionEntity>;
		},
	): Promise<IExecutionFlattedDb | undefined>;
	async findSingleExecution(
		id: string,
		options?: {
			includeData?: boolean;
			includeAnnotation?: boolean;
			unflattenData?: boolean;
			where?: FindOptionsWhere<ExecutionEntity>;
			maxDataSizeBytes?: number;
		},
	): Promise<IExecutionBase | undefined>;
	async findSingleExecution(
		id: string,
		options?: {
			includeData?: boolean;
			includeAnnotation?: boolean;
			unflattenData?: boolean;
			where?: FindOptionsWhere<ExecutionEntity>;
			maxDataSizeBytes?: number;
		},
	): Promise<FoundExecution | undefined> {
		if (!options?.includeData) {
			return await this.executionRepository.findSingleExecution(id, options);
		}

		const entity = await this.executionRepository.findOne({
			where: { id, ...options.where },
			relations: {
				metadata: true,
				...(options.includeAnnotation ? { annotation: { tags: true } } : {}),
			},
		});

		if (!entity) return undefined;

		return await this.readSingleExecution(entity, options);
	}

	/**
	 * A finished manual execution that n8n did not save, with its run data, until pruning
	 * hard-deletes it. The caller must check that the reader started it.
	 */
	async findUnsavedManualExecution(executionId: string): Promise<IExecutionResponse | undefined> {
		const entity = await this.executionRepository.findUnsavedManualExecution(executionId);
		if (!entity) return undefined;

		return await this.readSingleExecution(entity, { includeData: true, unflattenData: true });
	}

	private async readSingleExecution(
		entity: ExecutionEntity,
		options: { includeData: true; unflattenData: true; includeAnnotation?: boolean },
	): Promise<IExecutionResponse | undefined>;
	private async readSingleExecution(
		entity: ExecutionEntity,
		options: { unflattenData?: boolean; includeAnnotation?: boolean; maxDataSizeBytes?: number },
	): Promise<FoundExecution | undefined>;
	private async readSingleExecution(
		entity: ExecutionEntity,
		options: { unflattenData?: boolean; includeAnnotation?: boolean; maxDataSizeBytes?: number },
	): Promise<FoundExecution | undefined> {
		const max = this.maxDisplayDataSize(options);
		const ref = {
			workflowId: entity.workflowId,
			executionId: entity.id,
			bundleFileName: entity.bundleFileName,
		};

		// Over the limit: skip reading run data, loading only the workflow snapshot. Size is known
		// from `jsonSizeBytes`, or (legacy db rows where it's 0) queried cheaply from the DB. Blob
		// stores can't size without loading, so their legacy rows are measured after read instead.
		if (this.isKnownOversize(entity, max)) {
			return (await this.assembleSkippedExecution(entity, ref, options)) as FoundExecution;
		}
		if (max > 0 && entity.jsonSizeBytes === 0 && entity.storedAt === 'db') {
			const size = await this.dbStore.getDataByteSize(ref);
			if (size !== null && size > max) {
				return (await this.assembleSkippedExecution(entity, ref, options)) as FoundExecution;
			}
		}

		const start = Date.now();
		let success = false;
		let unreadableBundles = 0;
		try {
			const bundle = await this.readData(entity.storedAt, ref);
			if (!bundle) {
				unreadableBundles = 1;
				if (entity.storedAt === 'db') {
					this.executionRepository.reportInvalidExecutions([entity]);
					return undefined;
				}
				throw new MissingExecutionDataError(ref);
			}
			const assembled = await this.assembleReadExecution(entity, bundle, options, max);
			success = true;
			return assembled as FoundExecution;
		} catch (error) {
			if (error instanceof CorruptedExecutionDataError) unreadableBundles = 1;
			throw error;
		} finally {
			this.eventService.emit('execution-data-read', {
				mode: entity.storedAt,
				durationMs: Date.now() - start,
				success,
				unreadableBundles,
			});
		}
	}

	/**
	 * Find multiple executions matching `queryParams`. With `includeData: true`, partitions
	 * entities by `storedAt` and batch-fetches bundles from each store to avoid n+1 reads.
	 * - In `db` mode, we issue one `In(ids)` query against `execution_data` per batch.
	 * - In blob modes (`fs`, `s3`, `az`), we fan out reads across the blob store.
	 */
	async findMultipleExecutions(
		queryParams: FindManyOptions<ExecutionEntity>,
		options?: {
			unflattenData: true;
			includeData?: true;
			maxDataSizeBytes?: number;
		},
	): Promise<IExecutionResponse[]>;
	async findMultipleExecutions(
		queryParams: FindManyOptions<ExecutionEntity>,
		options?: {
			unflattenData?: false | undefined;
			includeData?: true;
		},
	): Promise<IExecutionFlattedDb[]>;
	async findMultipleExecutions(
		queryParams: FindManyOptions<ExecutionEntity>,
		options?: {
			unflattenData?: boolean;
			includeData?: boolean;
			maxDataSizeBytes?: number;
		},
	): Promise<IExecutionBase[]>;
	async findMultipleExecutions(
		queryParams: FindManyOptions<ExecutionEntity>,
		options?: {
			unflattenData?: boolean;
			includeData?: boolean;
			maxDataSizeBytes?: number;
		},
	): Promise<IExecutionFlattedDb[] | IExecutionResponse[] | IExecutionBase[]> {
		if (!options?.includeData) {
			return await this.executionRepository.findMultipleExecutions(queryParams, options);
		}

		const { executions } = await this.readMultiple(queryParams, options);
		return executions;
	}

	/**
	 * Read entities together with their data bundles, reporting which entities had no readable
	 * bundle. An id lands in `unreadableIds` only on permanent loss - a missing bundle or a
	 * corrupt one - since transient store failures propagate as throws instead.
	 */
	private async readMultiple(
		queryParams: FindManyOptions<ExecutionEntity>,
		options: {
			unflattenData?: boolean;
			includeData?: boolean;
			maxDataSizeBytes?: number;
		},
	): Promise<{
		executions: IExecutionFlattedDb[] | IExecutionResponse[] | IExecutionBase[];
		unreadableIds: string[];
	}> {
		queryParams.relations ??= [];
		if (Array.isArray(queryParams.relations)) {
			if (!queryParams.relations.includes('metadata')) queryParams.relations.push('metadata');
		} else {
			queryParams.relations.metadata = true;
		}

		const max = this.maxDisplayDataSize(options);

		// A narrowing `select` must still include the fields we route and read by: `storedAt` (else
		// every execution defaults to the fs store) and `id`/`workflowId`/`bundleFileName` (else no bundle
		// resolves). With the guard active also `jsonSizeBytes` (to decide) and `workflowVersionId`
		// (for the skipped response). An undefined `select` loads all columns, so no action.
		if (queryParams.select) {
			const guardFields = max > 0 ? (['jsonSizeBytes', 'workflowVersionId'] as const) : [];
			if (Array.isArray(queryParams.select)) {
				for (const field of [
					'id',
					'workflowId',
					'storedAt',
					'bundleFileName',
					...guardFields,
				] as const) {
					if (!queryParams.select.includes(field)) queryParams.select.push(field);
				}
			} else {
				queryParams.select.id = true;
				queryParams.select.workflowId = true;
				queryParams.select.storedAt = true;
				queryParams.select.bundleFileName = true;
				for (const field of guardFields) queryParams.select[field] = true;
			}
		}

		const entities = await this.executionRepository.find(queryParams);
		if (entities.length === 0) return { executions: [], unreadableIds: [] };

		const assembledById = new Map<string, Awaited<ReturnType<typeof this.assembleExecution>>>();

		const entitiesToRead = await this.skipOversizedEntities(entities, max, assembledById);

		// Group by storage location and batch-fetch each group from its store.
		const entitiesByLocation = new Map<ExecutionDataStorageLocation, ExecutionEntity[]>();
		for (const entity of entitiesToRead) {
			const group = entitiesByLocation.get(entity.storedAt) ?? [];
			group.push(entity);
			entitiesByLocation.set(entity.storedAt, group);
		}
		await Promise.all(
			[...entitiesByLocation].map(async ([location, group]) => {
				const refs = group.map((e) => ({
					workflowId: e.workflowId,
					executionId: e.id,
					bundleFileName: e.bundleFileName,
				}));
				const start = Date.now();
				let success = false;
				let unreadableBundles = 0;
				try {
					const bundles =
						location === 'db'
							? await this.dbStore.readMany(refs)
							: await this.readBlobBundles(refs, location);
					const missing = group.filter((e) => !bundles.has(e.id));
					if (missing.length > 0) this.executionRepository.reportInvalidExecutions(missing);
					unreadableBundles = missing.length;

					const settled = await Promise.allSettled(
						group.map(async (entity) => {
							const bundle = bundles.get(entity.id);
							if (!bundle) return;
							assembledById.set(
								entity.id,
								await this.assembleReadExecution(entity, bundle, options, max),
							);
						}),
					);
					const corrupt = group.filter((_, i) => {
						const outcome = settled[i];
						return (
							outcome.status === 'rejected' && outcome.reason instanceof CorruptedExecutionDataError
						);
					});
					unreadableBundles += corrupt.length;
					if (corrupt.length > 0) this.executionRepository.reportInvalidExecutions(corrupt);

					for (const outcome of settled) {
						if (
							outcome.status === 'rejected' &&
							!(outcome.reason instanceof CorruptedExecutionDataError)
						) {
							throw outcome.reason;
						}
					}

					success = true;
				} finally {
					this.eventService.emit('execution-data-read', {
						mode: location,
						durationMs: Date.now() - start,
						success,
						unreadableBundles,
					});
				}
			}),
		);

		const executions: Array<Awaited<ReturnType<typeof this.assembleExecution>>> = [];
		// An entity with no assembled result is one whose bundle was missing or corrupt.
		const unreadableIds: string[] = [];
		for (const entity of entities) {
			const assembled = assembledById.get(entity.id);
			if (assembled === undefined) unreadableIds.push(entity.id);
			else executions.push(assembled);
		}

		return {
			executions: executions as IExecutionFlattedDb[] | IExecutionResponse[] | IExecutionBase[],
			unreadableIds,
		};
	}

	/** Find an execution scoped to accessible workflows, with unflattened data and annotation. */
	async findWithUnflattenedData(executionId: string, accessibleWorkflowIds: string[]) {
		return await this.findSingleExecution(executionId, {
			where: { workflowId: In(accessibleWorkflowIds) },
			includeData: true,
			unflattenData: true,
			includeAnnotation: true,
		});
	}

	/**
	 * Find one execution scoped to the given workflow IDs (display read).
	 * Defaults: include data + annotation, unflattened.
	 */
	async findOneInWorkflows(
		executionId: string,
		workflowIds: string[],
		options: {
			includeData?: boolean;
			includeAnnotation?: boolean;
			maxDataSizeBytes?: number;
		} = {},
	): Promise<IExecutionResponse | IExecutionBase | undefined> {
		const { includeData = true, includeAnnotation = true, maxDataSizeBytes } = options;

		return await this.findSingleExecution(executionId, {
			where: { workflowId: In(workflowIds) },
			includeData,
			unflattenData: true,
			includeAnnotation,
			maxDataSizeBytes,
		});
	}

	/** Statuses of the given executions in one read; ids that no longer exist are absent. */
	async findStatusesByIds(ids: string[]): Promise<Array<{ id: string; status: ExecutionStatus }>> {
		return await this.executionRepository.findStatusesByIds(ids);
	}

	/** Find executions scoped to the given workflows, with data per `storedAt`. */
	async findManyInWorkflows(
		workflowIds: string[],
		options: {
			limit: number;
			includeData?: boolean;
			lastId?: string;
			status?: ExecutionStatus;
			excludedExecutionsIds?: string[];
			startedAfter?: string;
			startedBefore?: string;
		},
		maxDataSizeBytes?: number,
	): Promise<IExecutionBase[]> {
		return await this.findMultipleExecutions(
			{
				select: [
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
				],
				where: this.executionRepository.getFindManyInWorkflowsCondition(workflowIds, options),
				order: { id: 'DESC' },
				take: options.limit,
			},
			{ includeData: options.includeData, unflattenData: true, maxDataSizeBytes },
		);
	}

	/**
	 * Delete an in-flight execution that is not meant to be saved.
	 *
	 * - When pruning is enabled, writes the final state and soft-deletes with a
	 * backdated `deletedAt` so the execution is immediately eligible for the
	 * next pruning hard-delete batch. A canceled execution keeps its status.
	 * - When pruning is disabled, writes the final state, then hard-deletes
	 * immediately so the execution is not persisted indefinitely.
	 */
	async deleteInFlightExecution(
		target: DeletionTarget,
		outcome: InFlightExecutionOutcome,
	): Promise<Pick<ExecutionOutcomeSaveResult, 'ended'>> {
		if (!this.executionsConfig.pruneData) {
			// The write before the delete tells whether this run ended here or earlier.
			const { ended } = await this.writeOutcome(target.executionId, this.toOutcomeColumns(outcome));
			await this.hardDelete(target);
			return { ended };
		}

		const bufferMs = this.executionsConfig.pruneDataHardDeleteBuffer * Time.hours.toMilliseconds;
		const deletedAt = new Date(Date.now() - bufferMs);
		const { updated, ended } = await this.writeOutcome(target.executionId, {
			deletedAt,
			...this.toOutcomeColumns(outcome),
		});
		if (!updated) await this.executionRepository.update(target.executionId, { deletedAt });
		return { ended };
	}

	/**
	 * Soft-delete a finished execution and write its final state in the same statement, so a
	 * crash sweep cannot finish it again. A canceled execution keeps its status.
	 */
	async softDeleteWithOutcome(
		executionId: string,
		outcome: InFlightExecutionOutcome,
	): Promise<Pick<ExecutionOutcomeSaveResult, 'ended'>> {
		const { updated, ended } = await this.writeOutcome(executionId, {
			deletedAt: new Date(),
			...this.toOutcomeColumns(outcome),
		});
		if (!updated) await this.executionRepository.softDelete(executionId);
		return { ended };
	}

	private async writeOutcome(executionId: string, columns: OutcomeColumns) {
		return await this.writeEntityColumns(
			async (where, values) => await this.executionRepository.update(where, values),
			executionId,
			columns,
			{ requireNotCanceled: true },
			true,
		);
	}

	private toOutcomeColumns(outcome: InFlightExecutionOutcome): OutcomeColumns {
		return {
			status: outcome.status,
			// oxlint-disable-next-line typescript/no-deprecated
			finished: outcome.finished,
			stoppedAt: outcome.stoppedAt,
		};
	}

	async hardDelete(target: DeletionTarget | DeletionTarget[]) {
		const targets = Array.isArray(target) ? target : [target];
		if (targets.length === 0) return;

		await this.retention.assertCanDelete(targets.map((target) => target.executionId));

		// Binaries first. A failure leaves the payload and the rows, so the execution stays openable.
		await this.binaryDataService.deleteMany(
			targets.map((t) => ({ type: 'execution' as const, ...t })),
		);
		await this.deleteRowsAndBundles(targets.map((t) => t.executionId));
	}

	/** Deletes each row and the file it names. Retries the rows whose `bundleFileName` changed meanwhile. */
	private async deleteRowsAndBundles(executionIds: string[]) {
		let remainingIds = executionIds;
		for (let attempt = 1; remainingIds.length > 0; attempt++) {
			if (attempt > ExecutionPersistence.maxDataChangeAttempts) {
				throw new UnexpectedError('Execution data kept changing during a delete', {
					extra: { executionIds: remainingIds },
				});
			}

			const rows = await this.executionRepository.find({
				where: { id: In(remainingIds) },
				select: ['id', 'workflowId', 'storedAt', 'bundleFileName'],
				withDeleted: true,
			});
			await this.jsonStore.delete(
				this.toBlobRefs(
					rows.map((row) => ({
						workflowId: row.workflowId,
						executionId: row.id,
						bundleFileName: row.bundleFileName,
						storedAt: row.storedAt,
					})),
				),
			);
			remainingIds = await this.executionRepository.deleteWithBundleFileNames(rows);
		}
	}

	/** Resolve and remove one execution together with every storage-backed payload it owns. */
	async hardDeleteById(executionId: string) {
		const execution = await this.executionRepository.findOne({
			select: ['id', 'workflowId', 'storedAt'],
			where: { id: executionId },
			withDeleted: true,
		});
		if (!execution) return;

		await this.hardDelete({
			executionId: execution.id,
			workflowId: execution.workflowId,
			storedAt: execution.storedAt,
		});
	}

	async hardDeleteBy(criteria: ExecutionDeletionCriteria) {
		const refs = await this.executionRepository.findExecutionsToDelete(criteria);
		// Check every target before the first batch commits, so a retained execution
		// does not stop the deletion part way through.
		await this.retention.assertCanDelete(refs.map((ref) => ref.executionId));

		// Batches keep each row delete under the SQLite expression-depth limit.
		// Each batch deletes binaries, then the payload, then the rows.
		for (const batch of chunk(refs, this.executionRepository.hardDeletionBatchSize)) {
			await this.hardDelete(batch);
		}
	}

	/**
	 * Hard-delete all executions of a workflow, in batches small enough that no
	 * single statement can exceed a DB statement timeout, no matter how large
	 * the execution history is. Each batch commits independently, so an
	 * interrupted deletion picks up where it left off when retried.
	 *
	 * Callers must deactivate the workflow first — if something keeps producing
	 * executions for it, this throws once the per-run batch cap is exhausted,
	 * instead of looping forever.
	 */
	async hardDeleteByWorkflowId(workflowId: string) {
		// Check before the first batch commits. Each batch checks again for work that
		// starts during the deletion.
		await this.retention.assertNoneRetained(
			async (retainedIds) =>
				await this.executionRepository.hasWorkflowExecutionAmong(workflowId, retainedIds),
		);
		const maxBatches = await this.maxBulkDeletionBatches();

		for (let batch = 0; batch < maxBatches; batch++) {
			// Soft-deleted executions are swept too, or they'd be left to the FK cascade.
			const targets = await this.executionRepository.findForDeletionByWorkflowId(
				workflowId,
				ExecutionPersistence.bulkDeletionBatchSize,
			);

			if (targets.length === 0) return;

			await this.hardDelete(targets);
		}

		// The loop may have converged exactly on its last allowed batch - only
		// fail if executions actually remain.
		const remaining = await this.executionRepository.findForDeletionByWorkflowId(workflowId, 1);
		if (remaining.length === 0) return;

		throw new UnexpectedError(
			`Failed to delete all executions of workflow ${workflowId}: executions keep being added while deleting them - is the workflow still active?`,
		);
	}

	/**
	 * Runaway-safeguard cap for `hardDeleteByWorkflowId`: twice the table-size
	 * estimate when one is available — no single workflow can have more
	 * executions than the whole table, so large deployments never hit the cap
	 * on legitimate work — floored at the fixed per-run cap, which is also the
	 * fallback when no estimate is available.
	 */
	private async maxBulkDeletionBatches(): Promise<number> {
		const { bulkDeletionBatchSize, maxBulkDeletionBatchesPerRun: fallback } = ExecutionPersistence;

		const estimate = await this.estimateExecutionsTableSize();
		if (estimate === null) return fallback;

		return Math.max(Math.ceil((estimate * 2) / bulkDeletionBatchSize), fallback);
	}

	/**
	 * Table-size estimate for executions from the Postgres system catalogs
	 * (O(1) lookup). Returns null on other DBs, on never-analyzed tables
	 * (`reltuples` is -1), or when the lookup fails — this is best-effort only.
	 */
	private async estimateExecutionsTableSize(): Promise<number | null> {
		if (this.databaseConfig.type !== 'postgresdb') return null;

		try {
			const { schema, tableName } = this.executionRepository.metadata;
			const table = schema ? `"${schema}"."${tableName}"` : `"${tableName}"`;
			const rows = (await this.executionRepository.query(
				'SELECT reltuples::bigint AS estimate FROM pg_class WHERE oid = to_regclass($1)',
				[table],
			)) as Array<{ estimate: string | number }>;

			const estimate = Number(rows[0]?.estimate);
			return Number.isFinite(estimate) && estimate >= 0 ? estimate : null;
		} catch {
			return null;
		}
	}

	/** Narrow deletion targets to those whose data lives in a blob store, i.e. all but `db`. */
	private toBlobRefs<T extends { storedAt: ExecutionDataStorageLocation }>(targets: T[]) {
		return targets.filter((t): t is T & { storedAt: BlobStorageLocation } => t.storedAt !== 'db');
	}

	private async updateEntityOnly(
		executionId: string,
		execution: Partial<IExecutionResponse>,
		conditions: UpdateExecutionConditions | undefined,
		gate: boolean,
	): Promise<ExecutionOutcomeSaveResult> {
		const updatableColumns = this.pickUpdatableEntityColumns(execution);
		if (Object.keys(updatableColumns).length === 0) return { updated: true, ended: false };

		return await this.writeEntityColumns(
			async (where, columns) => await this.executionRepository.update(where, columns),
			executionId,
			updatableColumns,
			conditions,
			gate,
		);
	}

	/**
	 * With `gate`, a terminal status is first written only to an unfinished row. That statement
	 * matches for one writer only, so its caller is the one that ended the run. When it matches
	 * nothing, the plain statement runs, so a late write still lands as before.
	 */
	private async writeEntityColumns(
		update: UpdateEntity,
		executionId: string,
		columns: OutcomeColumns,
		conditions: UpdateExecutionConditions | undefined,
		gate: boolean,
	): Promise<ExecutionOutcomeSaveResult> {
		const where = this.buildEntityWhereCondition(executionId, conditions);
		const endingWhere = gate
			? this.buildEndingWhereCondition(where, columns, conditions)
			: undefined;

		if (!endingWhere) {
			const { affected } = await update(where, columns);
			return { updated: (affected ?? 0) > 0, ended: false };
		}

		const { affected: endedRows } = await update(endingWhere, columns);
		if ((endedRows ?? 0) > 0) return { updated: true, ended: true };
		// The required status is unfinished here, so the plain statement would match nothing too.
		if (conditions?.requireStatus) return { updated: false, ended: false };

		const { affected } = await update(where, columns);
		return { updated: (affected ?? 0) > 0, ended: false };
	}

	private buildEndingWhereCondition(
		where: FindOptionsWhere<ExecutionEntity>,
		columns: OutcomeColumns,
		conditions: UpdateExecutionConditions | undefined,
	): FindOptionsWhere<ExecutionEntity> | undefined {
		if (!isTerminalExecutionStatus(columns.status)) return undefined;

		const requiredStatus = conditions?.requireStatus;
		if (requiredStatus) return isTerminalExecutionStatus(requiredStatus) ? undefined : where;

		const requiredStatuses = conditions?.requireStatuses;
		const unfinished = requiredStatuses
			? requiredStatuses.filter((status) => !isTerminalExecutionStatus(status))
			: UNFINISHED_EXECUTION_STATUSES;
		return unfinished.length > 0 ? { ...where, status: In([...unfinished]) } : undefined;
	}

	private async applyDbDataUpdate(
		ref: ExecutionRef,
		workflowVersionId: string | null,
		execution: Partial<IExecutionResponse>,
		conditions: UpdateExecutionConditions | undefined,
		gate: boolean,
	): Promise<ExecutionOutcomeSaveResult> {
		const { data, workflowData } = execution;
		const updatableColumns = this.pickUpdatableEntityColumns(execution);

		// Skip the read on a full overwrite. The DB overwrite leaves the version id column untouched.
		const isFullOverwrite = data !== undefined && workflowData !== undefined;

		return await this.executionRepository.manager.transaction(async (tx) => {
			const whereCondition = this.buildEntityWhereCondition(ref.executionId, conditions);
			let ended = false;

			if (Object.keys(updatableColumns).length > 0) {
				const result = await this.writeEntityColumns(
					async (where, columns) => await tx.update(ExecutionEntity, where, columns),
					ref.executionId,
					updatableColumns,
					conditions,
					gate,
				);
				if (!result.updated) return result;
				ended = result.ended;
			} else if (conditions) {
				// No entity columns to update, but the caller still requested a guarded write.
				const lock =
					this.databaseConfig.type === 'postgresdb'
						? { mode: 'pessimistic_write' as const }
						: undefined;
				const matchingRow = await tx.findOne(ExecutionEntity, {
					where: whereCondition,
					select: ['id'],
					lock,
					withDeleted: conditions.includeDeleted,
				});
				if (!matchingRow) return { updated: false, ended: false };
			}

			if (isFullOverwrite) {
				const binaryDataSizeBytes = sumBinaryDataBytes(data);
				const jsonSizeBytes = await this.trackWrite('db', ref.workflowId, async () => {
					const bundle: ExecutionDataPayload = {
						data: stringify(data),
						workflowData: toWorkflowSnapshot(workflowData),
						workflowVersionId,
					};
					return await this.dbStore.overwrite(ref, bundle, tx);
				});

				await tx.update(
					ExecutionEntity,
					{ id: ref.executionId },
					{ jsonSizeBytes, binaryDataSizeBytes },
				);
				return { updated: true, ended };
			}

			const stored = await this.trackRead('db', async () =>
				data !== undefined
					? await this.dbStore.readWorkflowData(ref, tx) // do not load .data, it will be overwritten
					: await this.dbStore.read(ref, tx),
			);
			if (!stored) throw new MissingExecutionDataError(ref);

			const bundle = this.mergeBundle(ref, execution, stored);
			const jsonSizeBytes = await this.trackWrite(
				'db',
				ref.workflowId,
				async () => await this.dbStore.write(ref, bundle, tx),
			);
			await tx.update(
				ExecutionEntity,
				{ id: ref.executionId },
				this.sizeColumns(data, jsonSizeBytes),
			);

			return { updated: true, ended };
		});
	}

	private mergeBundle(
		ref: ExecutionRef,
		{ data, workflowData }: Partial<IExecutionResponse>,
		stored: BundleWorkflowSnapshot,
	): ExecutionDataPayload {
		let serializedData: string;

		if (data !== undefined) {
			// the caller replaces it, the stored one was not read
			serializedData = stringify(data);
		} else if (isExecutionDataPayload(stored)) {
			// carried over from the full read
			serializedData = stored.data;
		} else {
			// should not happen, ensures serializedData type safety
			throw new UnreadableRunDataError(ref);
		}

		return {
			data: serializedData,
			workflowData: workflowData ? toWorkflowSnapshot(workflowData) : stored.workflowData,
			workflowVersionId: stored.workflowVersionId,
		};
	}

	// Binary size is derived from the in-memory run data, so only recompute it when the
	// caller supplied `data`. A workflowData-only update leaves the column untouched (and
	// doesn't affect binary anyway), mirroring when `jsonSizeBytes` would have changed.
	private sizeColumns(data: IRunExecutionData | undefined, jsonSizeBytes: number) {
		return data !== undefined
			? { jsonSizeBytes, binaryDataSizeBytes: sumBinaryDataBytes(data) }
			: { jsonSizeBytes };
	}

	/** Writes the bundle to a new file, then points the row to it if `bundleFileName` did not change meanwhile. Else retries. */
	private async applyBlobDataUpdate(
		entity: Pick<ExecutionEntity, 'id' | 'workflowId' | 'workflowVersionId' | 'bundleFileName'> & {
			storedAt: BlobStorageLocation;
		},
		execution: Partial<IExecutionResponse>,
		conditions: UpdateExecutionConditions | undefined,
		gate: boolean,
	): Promise<ExecutionOutcomeSaveResult> {
		const { data, workflowData } = execution;
		const { storedAt: mode, workflowVersionId } = entity;
		const ref = { workflowId: entity.workflowId, executionId: entity.id };
		const updatableColumns = this.pickUpdatableEntityColumns(execution);

		// A merge takes the version id from the stored bundle, a full overwrite needs it known.
		const isFullOverwrite =
			data !== undefined && workflowData !== undefined && workflowVersionId !== null;

		let expectedFileName = entity.bundleFileName;

		for (let attempt = 1; ; attempt++) {
			let bundle: ExecutionDataPayload | null = null;
			if (isFullOverwrite) {
				bundle = {
					data: stringify(data),
					workflowData: toWorkflowSnapshot(workflowData),
					workflowVersionId,
				};
			} else {
				const stored = await this.trackRead(
					mode,
					async () => await this.jsonStore.read({ ...ref, bundleFileName: expectedFileName }, mode),
				);
				if (stored) bundle = this.mergeBundle(ref, execution, stored);
			}

			if (bundle) {
				const newBundle = { ...ref, bundleFileName: newBundleFileName(), storedAt: mode };
				const sizeColumns = this.sizeColumns(data, await this.writeBundle(newBundle, bundle));
				const previousFileName = expectedFileName;
				let result: ExecutionOutcomeSaveResult;
				try {
					result = await this.writeEntityColumns(
						async (where, columns) =>
							await this.executionRepository.update(
								{ ...where, bundleFileName: previousFileName },
								{ ...columns, ...sizeColumns, bundleFileName: newBundle.bundleFileName },
							),
						ref.executionId,
						updatableColumns,
						conditions,
						gate,
					);
				} catch (error) {
					await this.deleteIfUnreferenced(newBundle);
					throw error;
				}

				if (result.updated) {
					await this.deleteBundles([{ ...newBundle, bundleFileName: previousFileName }]);
					return result;
				}
				await this.deleteBundles([newBundle]);
			}

			const current = await this.executionRepository.findOne({
				where: this.buildEntityWhereCondition(ref.executionId, conditions),
				select: ['id', 'bundleFileName'],
				withDeleted: conditions?.includeDeleted,
			});
			if (!current) return { updated: false, ended: false };
			if (!bundle && current.bundleFileName === expectedFileName) {
				throw new MissingExecutionDataError(ref);
			}
			if (attempt >= ExecutionPersistence.maxDataChangeAttempts) {
				throw new UnexpectedError('Execution data kept changing during a write', {
					extra: { executionId: ref.executionId },
				});
			}
			expectedFileName = current.bundleFileName;
		}
	}

	private async deleteBundles(refs: BlobBundleRef[]) {
		try {
			await this.jsonStore.delete(refs);
		} catch (error) {
			this.errorReporter.error(error, {
				extra: { executionIds: refs.map((ref) => ref.executionId) },
			});
		}
	}

	/**
	 * Narrow an {@link IExecutionResponse} payload to the subset of {@link UpdatableEntityColumns} that
	 * can be written directly to the `ExecutionEntity` row on update.
	 *
	 * Stripped fields fall into three categories:
	 * - **Identity / routing**: `id`, `workflowId` — never updated here.
	 * - **Stored elsewhere**: `data`, `workflowData` — persisted per the execution's
	 *   storage location (DB rows or a blob store), not as columns on the entity row.
	 * - **Immutable after creation**: `workflowVersionId`, `createdAt`,
	 *   `startedAt` — set once at insert time and never overwritten.
	 * - **Not persisted on the entity**: `customData` — handled separately.
	 * - **Computed locally**: `jsonSizeBytes` and `binaryDataSizeBytes` — derived from
	 *   the persisted bundle / run data, never trusted from the caller.
	 */
	private pickUpdatableEntityColumns(
		execution: Partial<IExecutionResponse>,
	): UpdatableEntityColumns {
		const {
			id: _id,
			data: _data,
			workflowId: _workflowId,
			workflowData: _workflowData,
			workflowVersionId: _workflowVersionId,
			createdAt: _createdAt,
			startedAt: _startedAt,
			customData: _customData,
			jsonSizeBytes: _jsonSizeBytes,
			binaryDataSizeBytes: _binaryDataSizeBytes,
			// Only the delete paths set it. A caller that writes back an execution it read
			// earlier must not restore a row that was deleted in the meantime.
			deletedAt: _deletedAt,
			...updatableColumns
		} = execution;
		return updatableColumns;
	}

	private buildEntityWhereCondition(
		executionId: string,
		conditions?: UpdateExecutionConditions,
	): FindOptionsWhere<ExecutionEntity> {
		const statusConstraintCount =
			(conditions?.requireStatus !== undefined ? 1 : 0) +
			(conditions?.requireStatuses !== undefined ? 1 : 0) +
			(conditions?.requireNotCanceled ? 1 : 0);
		if (statusConstraintCount > 1) {
			throw new UnexpectedError('Only one `status` constraint can be applied per update');
		}

		const where: FindOptionsWhere<ExecutionEntity> = { id: executionId };
		if (conditions?.requireWaitTill) where.waitTill = conditions.requireWaitTill;
		if (conditions?.requireStatus) where.status = conditions.requireStatus;
		if (conditions?.requireStatuses) where.status = In([...conditions.requireStatuses]);
		// TODO(CAT-3214): `ExecutionEntity.finished` is deprecated and we should rely on statuses
		// only, but for now we still use it to filter out finished executions for parity with
		// ExecutionRepository.
		// oxlint-disable-next-line typescript/no-deprecated
		if (conditions?.requireNotFinished) where.finished = false;
		if (conditions?.requireNotCanceled) where.status = Not('canceled');
		return where;
	}

	private async trackRead<T>(mode: ExecutionDataStorageLocation, op: () => Promise<T>): Promise<T> {
		const start = Date.now();
		let success = false;
		let unreadableBundles = 0;
		try {
			const result = await op();
			success = result !== null && result !== undefined;
			if (!success) unreadableBundles = 1;
			return result;
		} catch (error) {
			if (error instanceof CorruptedExecutionDataError) unreadableBundles = 1;
			throw error;
		} finally {
			this.eventService.emit('execution-data-read', {
				mode,
				durationMs: Date.now() - start,
				success,
				unreadableBundles,
			});
		}
	}

	/**
	 * Time and emit a metric for a data write. `op` serializes and writes the bundle — both counted
	 * in the duration — and returns the written byte size, which rides the event (`0` on failure).
	 */
	private async trackWrite(
		mode: ExecutionDataStorageLocation,
		workflowId: string,
		op: () => Promise<number>,
	): Promise<number> {
		const start = Date.now();
		let success = false;
		let jsonSizeBytes = 0;
		try {
			jsonSizeBytes = await op();
			success = true;
			return jsonSizeBytes;
		} finally {
			this.eventService.emit('execution-data-write', {
				mode,
				workflowId,
				durationMs: Date.now() - start,
				success,
				jsonSizeBytes,
			});
		}
	}

	/** Reads the bundle. If the file is missing, retries with the file that the row names now. */
	private async readData(
		mode: ExecutionDataStorageLocation,
		ref: BundleRef,
	): Promise<ExecutionDataPayload | null> {
		if (mode === 'db') return await this.dbStore.read(ref);

		const bundle = await this.jsonStore.read(ref, mode);
		if (bundle) return bundle;
		const row = await this.executionRepository.findOne({
			where: { id: ref.executionId },
			select: ['id', 'bundleFileName'],
			withDeleted: true,
		});
		if (!row || row.bundleFileName === ref.bundleFileName) return null;
		return await this.jsonStore.read({ ...ref, bundleFileName: row.bundleFileName }, mode);
	}

	private async readBlobBundles(refs: BundleRef[], location: BlobStorageLocation) {
		const bundles = await this.jsonStore.readMany(
			refs.map((ref) => ({ ...ref, storedAt: location })),
		);
		const missing = new Map(
			refs.filter((ref) => !bundles.has(ref.executionId)).map((ref) => [ref.executionId, ref]),
		);
		if (missing.size === 0) return bundles;

		const rows = await this.executionRepository.find({
			where: { id: In([...missing.keys()]) },
			select: ['id', 'bundleFileName'],
			withDeleted: true,
		});
		const moved = rows.flatMap((row) => {
			const ref = missing.get(row.id);
			if (!ref || row.bundleFileName === ref.bundleFileName) return [];
			return [{ ...ref, bundleFileName: row.bundleFileName, storedAt: location }];
		});
		for (const [id, bundle] of await this.jsonStore.readMany(moved)) bundles.set(id, bundle);
		return bundles;
	}

	private async assembleExecution(
		entity: ExecutionEntity,
		bundle: ExecutionDataPayload,
		options: { unflattenData?: boolean; includeAnnotation?: boolean },
	) {
		const { metadata, annotation, ...rest } = entity;
		const ref = { workflowId: entity.workflowId, executionId: entity.id };
		const data = await this.parseExecutionData(ref, bundle.data, options);
		const serializedAnnotation = this.serializeAnnotation(annotation);

		if (entity.status === 'success' && bundle.data === '[]') {
			this.errorReporter.error('Found successful execution where data is empty stringified array', {
				extra: { executionId: entity.id, workflowId: bundle.workflowData.id },
			});
		}

		return {
			...rest,
			data,
			workflowData: bundle.workflowData,
			workflowVersionId: bundle.workflowVersionId ?? null,
			customData: Object.fromEntries(metadata.map((m) => [m.key, m.value])),
			...(options.includeAnnotation && serializedAnnotation
				? { annotation: serializedAnnotation }
				: {}),
		};
	}

	/**
	 * Build a display response for an oversized execution: empty `data` + `dataTooLargeToDisplay`,
	 * without parsing the run data (`jsonSizeBytes` keeps the real size). Uses the workflow snapshot
	 * when available, else a stub from the entity.
	 */
	/** The byte size above which display reads skip run data, or `0` when the guard doesn't apply. */
	private maxDisplayDataSize(options: { unflattenData?: boolean; maxDataSizeBytes?: number }) {
		return options.unflattenData ? (options.maxDataSizeBytes ?? 0) : 0;
	}

	/** Whether the entity's recorded data size is known and exceeds `max` (so the read can be skipped). */
	private isKnownOversize(entity: ExecutionEntity, max: number) {
		return max > 0 && entity.jsonSizeBytes > 0 && entity.jsonSizeBytes > max;
	}

	/**
	 * Assemble an oversized execution, loading only the workflow snapshot (never the run data).
	 * Only the DB keeps the snapshot separately from the run data; for blob-stored executions
	 * we fall back to a stub built from the entity.
	 */
	private async assembleSkippedExecution(
		entity: ExecutionEntity,
		ref: ExecutionRef,
		options: { includeAnnotation?: boolean },
	) {
		const snapshot =
			entity.storedAt === 'db'
				? ((await this.dbStore.readWorkflowData(ref)) ?? undefined)
				: undefined;
		return this.assembleOversizedExecution(
			entity,
			{ includeAnnotation: options.includeAnnotation },
			snapshot,
		);
	}

	private assembleOversizedExecution(
		entity: ExecutionEntity,
		options: { includeAnnotation?: boolean },
		snapshot?: BundleWorkflowSnapshot,
	) {
		const { metadata, annotation, ...rest } = entity;
		const serializedAnnotation = this.serializeAnnotation(annotation);
		const workflowData = snapshot?.workflowData ?? {
			id: entity.workflowId,
			name: '',
			nodes: [],
			connections: {},
			settings: {},
		};

		return {
			...rest,
			data: createEmptyRunExecutionData(),
			workflowData,
			workflowVersionId: snapshot?.workflowVersionId ?? entity.workflowVersionId ?? null,
			customData: Object.fromEntries(metadata.map((m) => [m.key, m.value])),
			dataTooLargeToDisplay: true,
			...(options.includeAnnotation && serializedAnnotation
				? { annotation: serializedAnnotation }
				: {}),
		};
	}

	/**
	 * Partition entities by known data size: oversized ones are assembled here (run-data read
	 * skipped, only the workflow snapshot loaded) into `assembledById`; the rest are returned to
	 * be read normally.
	 */
	private async skipOversizedEntities(
		entities: ExecutionEntity[],
		max: number,
		assembledById: Map<string, Awaited<ReturnType<typeof this.assembleExecution>>>,
	) {
		if (max <= 0) return entities;

		const entitiesToRead: ExecutionEntity[] = [];
		const oversized: ExecutionEntity[] = [];
		for (const entity of entities) {
			if (this.isKnownOversize(entity, max)) oversized.push(entity);
			else entitiesToRead.push(entity);
		}
		await Promise.all(
			oversized.map(async (entity) => {
				const ref = { workflowId: entity.workflowId, executionId: entity.id };
				assembledById.set(entity.id, await this.assembleSkippedExecution(entity, ref, {}));
			}),
		);
		return entitiesToRead;
	}

	/**
	 * Assemble a freshly-read bundle, refusing it (empty data + flag) when the size was unknown
	 * up front (`jsonSizeBytes === 0`) but the raw bytes exceed `max`.
	 */
	private async assembleReadExecution(
		entity: ExecutionEntity,
		bundle: ExecutionDataPayload,
		options: { unflattenData?: boolean; includeAnnotation?: boolean },
		max: number,
	) {
		if (max > 0 && entity.jsonSizeBytes === 0 && Buffer.byteLength(bundle.data, 'utf8') > max) {
			return this.assembleOversizedExecution(
				entity,
				{ includeAnnotation: options.includeAnnotation },
				{ workflowData: bundle.workflowData, workflowVersionId: bundle.workflowVersionId },
			);
		}
		return await this.assembleExecution(entity, bundle, options);
	}

	private async parseExecutionData(
		ref: ExecutionRef,
		data: string,
		options: { unflattenData?: boolean },
	): Promise<IRunExecutionData | string | undefined> {
		if (!options.unflattenData) return data;

		try {
			const deserialized: unknown = await parseFlatted(data);
			if (!deserialized) return undefined;
			return migrateRunExecutionData(deserialized as IRunExecutionDataAll);
		} catch (error) {
			throw new CorruptedExecutionDataError(ref, error);
		}
	}

	private serializeAnnotation(annotation: ExecutionEntity['annotation']) {
		if (!annotation) return null;
		const { id, vote, tags } = annotation;
		return {
			id,
			vote,
			tags: tags?.map(({ id, name }) => ({ id, name })) ?? [],
		};
	}

	/**
	 * Detect whether the DB rejected the insert because of the unique index on
	 * `execution_entity.deduplicationKey`. We expect TypeORM to surface the
	 * driver's error code at `error.driverError.code` as a string, with the
	 * code's exact value depending on the configured DB.
	 */
	private isDuplicateExecutionError(error: unknown): error is Error {
		if (!(error instanceof Error) || !('driverError' in error)) return false;
		const { driverError } = error;
		if (typeof driverError !== 'object' || driverError === null || !('code' in driverError)) {
			return false;
		}
		const { code } = driverError;
		if (typeof code !== 'string') return false;
		if (!error.message.includes('deduplicationKey')) return false;

		if (this.databaseConfig.type === 'postgresdb') {
			return code === '23505';
		}
		// SQLite reports `SQLITE_CONSTRAINT_UNIQUE` when extended result codes are
		// enabled, and falls back to the base `SQLITE_CONSTRAINT` otherwise.
		return (
			code === 'SQLITE_CONSTRAINT_UNIQUE' ||
			(code === 'SQLITE_CONSTRAINT' && error.message.includes('UNIQUE constraint failed'))
		);
	}
}
