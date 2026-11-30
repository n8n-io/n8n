import { ExecutionRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import type { BlobRefV2, ExecutionKindV2 } from '@n8n/hooks-api';
import { BinaryDataService, FileLocation } from 'n8n-core';

import { isExecutionIdV2 } from '@/executions/execution-id';

import type {
	ExecutionCursorBlobWriter,
	ExecutionCursorFeedSource,
	RawExecutionCursorRecord,
} from './public-execution-cursor-feed.service';

const DEFAULT_BLOB_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Queries persisted execution rows from {@link ExecutionRepository} in monotonic
 * `(createdAt, id)` order for {@link PublicExecutionCursorFeedService}.
 */
export class RepositoryExecutionCursorFeedSource implements ExecutionCursorFeedSource {
	constructor(private readonly executionRepository: ExecutionRepository) {}

	async fetchAfter(params: {
		afterTimestamp?: string;
		afterEventId?: string;
		limit: number;
		executionKinds?: readonly ExecutionKindV2[];
	}): Promise<readonly RawExecutionCursorRecord[]> {
		const afterTimestamp = params.afterTimestamp ? new Date(params.afterTimestamp) : undefined;
		const validTimestamp =
			afterTimestamp && !Number.isNaN(afterTimestamp.getTime()) ? afterTimestamp : undefined;

		const rows = await this.executionRepository.findCursorBatch({
			afterTimestamp: validTimestamp,
			afterId: params.afterEventId,
			limit: params.limit,
		});

		const allowedKinds = params.executionKinds ? new Set(params.executionKinds) : undefined;
		const records: RawExecutionCursorRecord[] = [];

		for (const row of rows) {
			const executionKind: ExecutionKindV2 = isExecutionIdV2(row.id)
				? 'workflow_v2'
				: 'workflow_v1';
			if (allowedKinds && !allowedKinds.has(executionKind)) {
				continue;
			}

			const timestamp = (row.createdAt ?? row.startedAt ?? new Date(0)).toISOString();
			records.push({
				eventId: row.id,
				executionId: row.id,
				executionKind,
				status: row.status,
				timestamp,
				securityContext: {
					actor: { id: 'system', type: 'service' },
					authMethod: 'internal-sts',
					projectId: '',
					redactionFloor: {
						policy: row.mode === 'manual' ? 'non-manual' : 'all',
						enforcedByLicense: false,
					},
					trustSource: 'local',
				},
				rawPayload: {
					workflowId: row.workflowId,
					mode: row.mode,
					status: row.status,
					finished: row.finished,
					startedAt: row.startedAt?.toISOString() ?? null,
					stoppedAt: row.stoppedAt?.toISOString() ?? null,
				},
			});
		}

		return records;
	}
}

/**
 * Persists redacted oversized cursor-feed payloads through {@link BinaryDataService}
 * and returns a storage-backed {@link BlobRefV2}.
 */
export class BinaryDataCursorBlobWriter implements ExecutionCursorBlobWriter {
	constructor(
		private readonly binaryDataService: BinaryDataService,
		private readonly ttlMs = DEFAULT_BLOB_TTL_MS,
	) {}

	async writeRedacted(params: {
		executionId: string;
		eventId: string;
		bytes: Buffer;
		contentType: string;
		sha256: string;
	}): Promise<BlobRefV2> {
		const location = FileLocation.ofCustom({
			pathSegments: ['hooks-cursor-feed', params.executionId],
		});
		const stored = await this.binaryDataService.store(location, params.bytes, {
			data: '',
			mimeType: params.contentType,
			fileName: `${params.eventId}.json`,
		});

		if (!stored.id) {
			throw new UnexpectedError(
				'Execution cursor feed blob storage requires a persistent BinaryDataService mode',
			);
		}

		return {
			uri: `binary-data://${stored.id}`,
			sha256: params.sha256,
			bytes: stored.bytes ?? params.bytes.byteLength,
			contentType: params.contentType,
			expiresAt: new Date(Date.now() + this.ttlMs).toISOString(),
			redacted: true,
		};
	}
}

/**
 * Production DI factory wiring {@link PublicExecutionCursorFeedService} to
 * {@link ExecutionRepository} and {@link BinaryDataService}.
 */
@Service()
export class ExecutionCursorFeedStorageAdapter {
	constructor(
		private readonly executionRepository: ExecutionRepository,
		private readonly binaryDataService: BinaryDataService,
	) {}

	createConfig(): {
		source: ExecutionCursorFeedSource;
		blobWriter: ExecutionCursorBlobWriter;
	} {
		return {
			source: new RepositoryExecutionCursorFeedSource(this.executionRepository),
			blobWriter: new BinaryDataCursorBlobWriter(this.binaryDataService),
		};
	}
}
