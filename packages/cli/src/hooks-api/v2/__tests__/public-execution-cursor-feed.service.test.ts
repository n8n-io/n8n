import type { ExecutionEntity, ExecutionRepository } from '@n8n/db';
import type { ExecutionSecurityContextV2 } from '@n8n/hooks-api';
import type { BinaryDataService } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import {
	BinaryDataCursorBlobWriter,
	RepositoryExecutionCursorFeedSource,
} from '../execution-cursor-feed-storage.adapter';
import {
	decodeExecutionCursor,
	encodeExecutionCursor,
	PublicExecutionCursorFeedService,
	type RawExecutionCursorRecord,
} from '../public-execution-cursor-feed.service';

const securityContext: ExecutionSecurityContextV2 = {
	actor: { id: 'user-1', type: 'person' },
	authMethod: 'session-cookie',
	projectId: 'proj-1',
	redactionFloor: { policy: 'non-manual', enforcedByLicense: true },
	trustSource: 'local',
};

const makeRecord = (
	id: string,
	timestamp: string,
	rawPayload: Record<string, unknown>,
	executionKind: RawExecutionCursorRecord['executionKind'] = 'workflow_v2',
): RawExecutionCursorRecord => ({
	eventId: id,
	executionId: `exec-${id}`,
	executionKind,
	stepKind: executionKind === 'agent_run' ? 'spawned' : 'graph',
	round: executionKind === 'agent_run' ? 1 : undefined,
	status: 'success',
	timestamp,
	securityContext,
	rawPayload,
});

describe('PublicExecutionCursorFeedService', () => {
	let service: PublicExecutionCursorFeedService;

	beforeEach(() => {
		service = new PublicExecutionCursorFeedService();
	});

	it('encodes and decodes monotonic cursors round-trip', () => {
		const cursor = encodeExecutionCursor('2026-11-29T10:00:00.000Z', 'evt-1');
		expect(decodeExecutionCursor(cursor)).toEqual({
			timestamp: '2026-11-29T10:00:00.000Z',
			eventId: 'evt-1',
		});
	});

	it('paginates durably with limit and hasMore', async () => {
		const all = [
			makeRecord('evt-1', '2026-11-29T10:00:01.000Z', { ok: 1 }),
			makeRecord('evt-2', '2026-11-29T10:00:02.000Z', { ok: 2 }),
			makeRecord('evt-3', '2026-11-29T10:00:03.000Z', { ok: 3 }, 'agent_run'),
		];

		service.configure({
			source: {
				fetchAfter: async ({ afterEventId, limit }) => {
					const startIdx = afterEventId ? all.findIndex((r) => r.eventId === afterEventId) + 1 : 0;
					return all.slice(startIdx, startIdx + limit);
				},
			},
		});

		const page1 = await service.readBatch({ limit: 2, maxBytes: 10_000 });
		expect(page1.events.map((e) => e.eventId)).toEqual(['evt-1', 'evt-2']);
		expect(page1.hasMore).toBe(true);
		expect(page1.nextCursor).toBeTruthy();

		const page2 = await service.readBatch({
			afterCursor: page1.nextCursor!,
			limit: 2,
			maxBytes: 10_000,
		});
		expect(page2.events.map((e) => e.eventId)).toEqual(['evt-3']);
		expect(page2.events[0].executionKind).toBe('agent_run');
		expect(page2.events[0].stepKind).toBe('spawned');
		expect(page2.events[0].round).toBe(1);
		expect(page2.hasMore).toBe(false);
	});

	it('runs redaction BEFORE writing oversized payloads to BlobRefV2', async () => {
		let writtenText = '';
		service.configure({
			inlinePayloadMaxBytes: 20,
			source: {
				fetchAfter: async () => [
					makeRecord('evt-big', '2026-11-29T10:00:01.000Z', {
						secret: 'canary-secret-token-value-1234567890',
					}),
				],
			},
			redactor: async (payload) => ({
				...payload,
				secret: '[REDACTED-BEFORE-BLOB-WRITE]',
			}),
			blobWriter: {
				writeRedacted: async ({ executionId, eventId, bytes, contentType, sha256 }) => {
					writtenText = bytes.toString('utf8');
					return {
						uri: `blob://executions/${executionId}/events/${eventId}`,
						sha256,
						bytes: bytes.byteLength,
						contentType,
						expiresAt: '2026-12-06T10:00:01.000Z',
						redacted: true,
					};
				},
			},
		});

		const batch = await service.readBatch({ limit: 10, maxBytes: 10_000 });

		expect(writtenText).not.toContain('canary-secret-token');
		expect(writtenText).toContain('[REDACTED-BEFORE-BLOB-WRITE]');
		expect(batch.events[0].payload.kind).toBe('blob_ref');
		if (batch.events[0].payload.kind === 'blob_ref') {
			expect(batch.events[0].payload.ref.redacted).toBe(true);
			expect(batch.events[0].payload.ref.uri).toBe('blob://executions/exec-evt-big/events/evt-big');
		}
	});

	it('stops page when maxBytes budget would be exceeded and sets hasMore', async () => {
		service.configure({
			redactor: async (payload) => payload,
			source: {
				fetchAfter: async () => [
					makeRecord('evt-1', '2026-11-29T10:00:01.000Z', { body: 'a'.repeat(50) }),
					makeRecord('evt-2', '2026-11-29T10:00:02.000Z', { body: 'b'.repeat(50) }),
				],
			},
		});

		const batch = await service.readBatch({ limit: 10, maxBytes: 80 });

		expect(batch.events.map((e) => e.eventId)).toEqual(['evt-1']);
		expect(batch.hasMore).toBe(true);
	});

	it('fails closed when no source is configured', async () => {
		await expect(service.readBatch({ limit: 10, maxBytes: 1024 })).rejects.toThrow(
			/not configured/,
		);
	});

	it('strips raw payloads fail-closed when no redactor is configured', async () => {
		service.configure({
			inlinePayloadMaxBytes: 16,
			blobWriter: {
				writeRedacted: async ({ executionId, eventId, bytes, contentType, sha256 }) => ({
					uri: `binary-data://filesystem-v2:hooks-cursor-feed/${executionId}/${eventId}.json`,
					sha256,
					bytes: bytes.byteLength,
					contentType,
					expiresAt: '2026-12-06T10:00:01.000Z',
					redacted: true,
				}),
			},
			source: {
				fetchAfter: async () => [
					makeRecord('evt-1', '2026-11-29T10:00:01.000Z', { secret: 'RAW_SECRET_1' }),
					makeRecord('evt-2', '2026-11-29T10:00:02.000Z', {
						secret: 'RAW_BLOB_SECRET_12345678901234567890',
					}),
				],
			},
		});

		const batch = await service.readBatch({ limit: 10, maxBytes: 4096 });
		expect(JSON.stringify(batch)).not.toContain('RAW_SECRET_1');
		expect(JSON.stringify(batch)).not.toContain('RAW_BLOB_SECRET_12345678901234567890');
	});

	it('fails closed when an oversized payload requires blob storage without a configured blobWriter', async () => {
		service.configure({
			inlinePayloadMaxBytes: 10,
			redactor: async (payload) => payload,
			source: {
				fetchAfter: async () => [
					makeRecord('evt-big', '2026-11-29T10:00:01.000Z', { data: 'X'.repeat(50) }),
				],
			},
		});

		await expect(service.readBatch({ limit: 10, maxBytes: 4096 })).rejects.toThrow(
			/blob writer is not configured/,
		);
	});

	it('returns empty batch with hasMore=false on fractional 0 < limit < 1', async () => {
		const fetchAfter = vi.fn(async () => [
			makeRecord('evt-1', '2026-11-29T10:00:01.000Z', { ok: true }),
		]);
		service.configure({ source: { fetchAfter } });

		const batch = await service.readBatch({ limit: 0.5, maxBytes: 4096 });

		expect(batch).toEqual({ events: [], nextCursor: null, hasMore: false });
		expect(fetchAfter).not.toHaveBeenCalled();
	});

	it('does not write orphan blobs for events excluded by maxBytes', async () => {
		const writeRedacted = vi.fn(async ({ executionId, eventId, bytes, contentType, sha256 }) => ({
			uri: `blob://executions/${executionId}/events/${eventId}`,
			sha256,
			bytes: bytes.byteLength,
			contentType,
			expiresAt: '2026-12-06T10:00:01.000Z',
			redacted: true as const,
		}));

		service.configure({
			inlinePayloadMaxBytes: 300,
			redactor: async (payload) => payload,
			blobWriter: { writeRedacted },
			source: {
				fetchAfter: async () => [
					makeRecord('evt-1', '2026-11-29T10:00:01.000Z', { data: 'A'.repeat(200) }),
					makeRecord('evt-2', '2026-11-29T10:00:02.000Z', { data: 'B'.repeat(400) }),
				],
			},
		});

		const batch = await service.readBatch({ limit: 10, maxBytes: 100 });
		expect(batch.events).toHaveLength(1);
		expect(writeRedacted).not.toHaveBeenCalled();
	});

	it('validates malformed cursors, rejects NaN limits, and isolates circular payloads', async () => {
		const nullCursor = Buffer.from('null', 'utf8').toString('base64url');
		expect(() => decodeExecutionCursor(nullCursor)).toThrow(/Invalid execution cursor/);
		expect(() => decodeExecutionCursor('not-json')).toThrow(/Invalid execution cursor/);

		const fetchAfter = vi.fn(async () => []);
		service.configure({ source: { fetchAfter } });
		const empty = await service.readBatch({ limit: Number.NaN, maxBytes: 1024 });
		expect(empty.events).toEqual([]);
		expect(fetchAfter).not.toHaveBeenCalled();

		const circular: Record<string, unknown> = { ok: true };
		circular.self = circular;
		service.configure({
			redactor: async (payload) => payload,
			source: {
				fetchAfter: async () => [makeRecord('evt-circular', '2026-11-29T10:00:01.000Z', circular)],
			},
		});

		const batch = await service.readBatch({ limit: 10, maxBytes: 4096 });
		expect(batch.nextCursor).not.toBeNull();
		expect(batch.events[0].payload.kind).toBe('inline');
	});

	it('reads persisted executions via RepositoryExecutionCursorFeedSource and stores blobs via BinaryDataCursorBlobWriter', async () => {
		const executionRepository = mock<ExecutionRepository>();
		executionRepository.findCursorBatch.mockResolvedValue([
			{
				id: '101',
				workflowId: 'wf-1',
				mode: 'trigger',
				status: 'success',
				finished: true,
				createdAt: new Date('2026-11-30T10:00:00.000Z'),
				startedAt: new Date('2026-11-30T10:00:00.000Z'),
				stoppedAt: new Date('2026-11-30T10:00:01.000Z'),
			} as ExecutionEntity,
		]);

		const binaryDataService = mock<BinaryDataService>();
		binaryDataService.store.mockResolvedValue({
			id: 'filesystem-v2:hooks-cursor-feed/101/binary_data/blob-1',
			data: 'filesystem-v2',
			mimeType: 'application/json',
			bytes: 128,
		});

		const source = new RepositoryExecutionCursorFeedSource(executionRepository);
		const blobWriter = new BinaryDataCursorBlobWriter(binaryDataService);

		service.configure({
			source,
			blobWriter,
			redactor: async (payload) => payload,
			inlinePayloadMaxBytes: 10,
		});

		const batch = await service.readBatch({ limit: 10, maxBytes: 4096 });
		expect(batch.events).toHaveLength(1);
		expect(batch.events[0].payload.kind).toBe('blob_ref');
		if (batch.events[0].payload.kind === 'blob_ref') {
			expect(batch.events[0].payload.ref.uri).toBe(
				'binary-data://filesystem-v2:hooks-cursor-feed/101/binary_data/blob-1',
			);
			expect(batch.events[0].payload.ref.redacted).toBe(true);
		}
		expect(binaryDataService.store).toHaveBeenCalledTimes(1);
	});
});
