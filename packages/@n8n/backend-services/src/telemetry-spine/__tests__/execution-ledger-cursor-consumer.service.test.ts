import { mock } from 'vitest-mock-extended';

import type { ExecutionLedgerWriter } from '../../executions/execution-ledger-writer';
import type {
	CursorCheckpointStore,
	ExecutionCursorFeedV2,
	ExecutionEventEnvelope,
	ExecutionLedgerEventPayload,
	ExecutionSecurityContext,
} from '../execution-event-envelope.types';
import { ExecutionLedgerCursorConsumer } from '../execution-ledger-cursor-consumer.service';

const securityContext: ExecutionSecurityContext = {
	actor: { id: 'user-42', kind: 'user' },
	authMethod: 'session',
	projectId: 'proj-alpha',
	redactionFloor: { policyId: 'default-floor', version: '1' },
	trustSource: 'cp-sts',
};

function makeEnvelope(
	overrides: Partial<ExecutionEventEnvelope<ExecutionLedgerEventPayload>>,
): ExecutionEventEnvelope<ExecutionLedgerEventPayload> {
	return {
		eventId: 'evt-1',
		cursor: 'cur-1',
		executionId: 'exec-100',
		executionKind: 'workflow_v2',
		status: 'started',
		timestamp: '2026-11-29T12:00:00.000Z',
		securityContext,
		payload: {
			kind: 'inline',
			value: {
				workflowId: 'wf-1',
				workflowName: 'Order Sync',
				mode: 'webhook',
				runtimeMs: 420,
				timeSavedMin: 2,
			},
			bytes: 120,
			redacted: true,
		},
		...overrides,
	};
}

describe('ExecutionLedgerCursorConsumer', () => {
	it('projects workflow_v2 and agent_run envelopes into ExecutionLedgerWriter and advances cursor', async () => {
		const consumer = new ExecutionLedgerCursorConsumer();
		const writer = mock<ExecutionLedgerWriter>();
		writer.writeStarted.mockResolvedValue({ hasOwnerProject: true });
		writer.writeEnded.mockResolvedValue({ hasOwnerProject: true });

		let savedCursor: string | null = null;
		const checkpoints: CursorCheckpointStore = {
			getCursor: async () => savedCursor,
			commitCursor: async (_id, cursor) => {
				savedCursor = cursor;
			},
		};

		const events: Array<ExecutionEventEnvelope<ExecutionLedgerEventPayload>> = [
			makeEnvelope({ eventId: 'evt-1', cursor: 'cur-1', status: 'started' }),
			// Step event must not write a top-level execution row
			makeEnvelope({
				eventId: 'evt-2',
				cursor: 'cur-2',
				stepKind: 'spawned',
				round: 1,
				status: 'completed',
			}),
			makeEnvelope({
				eventId: 'evt-3',
				cursor: 'cur-3',
				executionId: 'agent-200',
				executionKind: 'agent_run',
				status: 'completed',
			}),
		];

		const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
			fetchAfter: async () => ({ events, nextCursor: 'cur-3', hasMore: false }),
		};

		const result = await consumer.pollOnce(feed, writer, checkpoints);

		expect(result).toEqual({
			processed: 2,
			skippedDuplicates: 0,
			lastCursor: 'cur-3',
			hasMore: false,
		});
		expect(savedCursor).toBe('cur-3');
		expect(writer.writeStarted).toHaveBeenCalledOnce();
		expect(writer.writeStarted).toHaveBeenCalledWith(
			expect.objectContaining({
				executionId: 'exec-100',
				projectId: 'proj-alpha',
				workflowId: 'wf-1',
			}),
			{},
		);
		expect(writer.writeEnded).toHaveBeenCalledOnce();
		expect(writer.writeEnded).toHaveBeenCalledWith(
			expect.objectContaining({
				executionId: 'agent-200',
				projectId: 'proj-alpha',
				outcome: 'success',
				runtimeMs: 420,
			}),
			{},
		);
	});

	it('deduplicates replayed inline eventIds and skips unresolved BlobRef payloads safely', async () => {
		const consumer = new ExecutionLedgerCursorConsumer();
		const writer = mock<ExecutionLedgerWriter>();
		writer.writeEnded.mockResolvedValue({ hasOwnerProject: true });

		let savedCursor: string | null = null;
		const checkpoints: CursorCheckpointStore = {
			getCursor: async () => savedCursor,
			commitCursor: async (_id, cursor) => {
				savedCursor = cursor;
			},
		};

		const inlineEnvelope = makeEnvelope({
			eventId: 'evt-inline-dup',
			cursor: 'cur-9',
			status: 'failed',
		});

		const blobEnvelope = makeEnvelope({
			eventId: 'evt-blob',
			cursor: 'cur-10',
			status: 'failed',
			payload: {
				kind: 'blob_ref',
				ref: {
					uri: 'abs://bucket/exec-100/evt-blob.json',
					sha256: 'abc123',
					bytes: 2_000_000,
					contentType: 'application/json',
					expiresAt: '2026-12-06T00:00:00.000Z',
					redacted: true,
				},
			},
		});

		const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
			fetchAfter: async () => ({
				events: [inlineEnvelope, inlineEnvelope, blobEnvelope],
				nextCursor: 'cur-10',
				hasMore: false,
			}),
		};

		const result = await consumer.pollOnce(feed, writer, checkpoints);
		expect(result.processed).toBe(1);
		expect(result.skippedDuplicates).toBe(1);
		expect(writer.writeEnded).toHaveBeenCalledOnce();
		expect(writer.writeEnded).toHaveBeenCalledWith(
			expect.objectContaining({
				executionId: 'exec-100',
				outcome: 'error',
				runtimeMs: 420,
			}),
			{},
		);
	});

	it('does not commit cursor when ExecutionLedgerWriter throws', async () => {
		const consumer = new ExecutionLedgerCursorConsumer();
		const writer = mock<ExecutionLedgerWriter>();
		writer.writeStarted.mockRejectedValue(new Error('postgres timeout'));

		const checkpoints = mock<CursorCheckpointStore>();
		checkpoints.getCursor.mockResolvedValue('cur-0');

		const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
			fetchAfter: async () => ({
				events: [makeEnvelope({ eventId: 'evt-fail', cursor: 'cur-1', status: 'started' })],
				nextCursor: 'cur-1',
				hasMore: false,
			}),
		};

		await expect(consumer.pollOnce(feed, writer, checkpoints)).rejects.toThrow('postgres timeout');
		expect(checkpoints.commitCursor).not.toHaveBeenCalled();
	});

	it('advances base64url execution cursors chronologically even when localeCompare order inverts', async () => {
		const encodeCursor = (timestamp: string, id: string) =>
			Buffer.from(JSON.stringify({ t: timestamp, id }), 'utf8').toString('base64url');

		let prevCursor = encodeCursor('2026-11-30T10:00:00.000Z', 'e1');
		let nextCursor = encodeCursor('2026-11-30T10:00:00.001Z', 'e2');
		for (let ms = 0; ms < 200; ms++) {
			const a = encodeCursor(`2026-11-30T10:00:00.${String(ms).padStart(3, '0')}Z`, 'e1');
			const b = encodeCursor(`2026-11-30T10:00:00.${String(ms + 1).padStart(3, '0')}Z`, 'e2');
			if (b.localeCompare(a, undefined, { numeric: true }) < 0) {
				prevCursor = a;
				nextCursor = b;
				break;
			}
		}
		expect(nextCursor.localeCompare(prevCursor, undefined, { numeric: true })).toBeLessThan(0);

		const consumer = new ExecutionLedgerCursorConsumer();
		const writer = mock<ExecutionLedgerWriter>();
		writer.writeEnded.mockResolvedValue({ hasOwnerProject: true });

		let committedCursor: string | null = prevCursor;
		const checkpoints: CursorCheckpointStore = {
			getCursor: async () => committedCursor,
			commitCursor: async (_id, cursor) => {
				committedCursor = cursor;
			},
		};

		const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
			fetchAfter: async () => ({
				events: [makeEnvelope({ eventId: 'evt-chrono', cursor: nextCursor, status: 'completed' })],
				nextCursor,
				hasMore: false,
			}),
		};

		const result = await consumer.pollOnce(feed, writer, checkpoints);
		expect(committedCursor).toBe(nextCursor);
		expect(result.lastCursor).toBe(nextCursor);
	});
});
