import type { TransactionRunner } from '@n8n/db';
import { type DeleteResult, LessThan } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { mockEntityManager } from '@test/mocking';

import { InstanceAiPendingConfirmation } from '../../entities/instance-ai-pending-confirmation.entity';
import { InstanceAiPendingConfirmationRepository } from '../instance-ai-pending-confirmation.repository';

function makeRow(
	overrides: Partial<InstanceAiPendingConfirmation> = {},
): InstanceAiPendingConfirmation {
	return {
		requestId: 'req-1',
		threadId: 'thread-1',
		userId: 'user-1',
		kind: 'inline',
		runId: 'run-1',
		toolCallId: null,
		messageGroupId: null,
		checkpoint: null,
		checkpointKey: null,
		checkpointTaskId: null,
		expiresAt: null,
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	} as InstanceAiPendingConfirmation;
}

describe('InstanceAiPendingConfirmationRepository.claim', () => {
	const entityManager = mockEntityManager(InstanceAiPendingConfirmation);
	let repo: InstanceAiPendingConfirmationRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		Object.assign(entityManager.connection, { options: { type: 'sqlite' } });
		const transactionRunner = mock<TransactionRunner>();
		transactionRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
		repo = new InstanceAiPendingConfirmationRepository(entityManager.connection, transactionRunner);
	});

	it('returns the row to the caller that wins the delete', async () => {
		const row = makeRow();
		entityManager.findOne.mockResolvedValueOnce(row);
		entityManager.delete.mockResolvedValueOnce({ affected: 1 } as DeleteResult);

		const result = await repo.claim('req-1', 'user-1', {});

		expect(result).toBe(row);
		expect(entityManager.findOne).toHaveBeenCalledWith(InstanceAiPendingConfirmation, {
			where: expect.objectContaining({ requestId: 'req-1', userId: 'user-1' }),
		});
		expect(entityManager.delete).toHaveBeenCalledWith(
			InstanceAiPendingConfirmation,
			expect.objectContaining({ requestId: 'req-1', userId: 'user-1' }),
		);
	});

	it('returns undefined when no row matches the requestId+userId', async () => {
		entityManager.findOne.mockResolvedValueOnce(null);

		const result = await repo.claim('req-missing', 'user-1', {});

		expect(result).toBeUndefined();
		expect(entityManager.delete).not.toHaveBeenCalled();
	});

	it('returns undefined when a concurrent delete claimed the row first', async () => {
		entityManager.findOne.mockResolvedValueOnce(makeRow());
		entityManager.delete.mockResolvedValueOnce({ affected: 0 } as DeleteResult);

		const result = await repo.claim('req-1', 'user-1', {});

		expect(result).toBeUndefined();
	});

	it('scopes by userId so a different user cannot take the row', async () => {
		entityManager.findOne.mockResolvedValueOnce(null);

		const result = await repo.claim('req-1', 'attacker-user', {});

		expect(result).toBeUndefined();
		expect(entityManager.findOne).toHaveBeenCalledWith(InstanceAiPendingConfirmation, {
			where: expect.objectContaining({ requestId: 'req-1', userId: 'attacker-user' }),
		});
	});

	it('treats expired rows as already gone — same predicate as findLiveRequestIds', async () => {
		// Driver behavior: an expired row would not match the live-where
		// predicate, so findOne returns null even though the row physically
		// exists. The expired-prune sweep is responsible for the physical row
		// — the claim path treats it as unclaimable in the meantime.
		entityManager.findOne.mockResolvedValueOnce(null);

		const result = await repo.claim('req-expired', 'user-1', {});

		expect(result).toBeUndefined();
		expect(entityManager.delete).not.toHaveBeenCalled();
		const where = (entityManager.findOne.mock.calls[0][1] as { where: Record<string, unknown> })
			.where;
		expect(where).toHaveProperty('expiresAt');
	});
});

describe('InstanceAiPendingConfirmationRepository.isPastExpiry', () => {
	function buildRepoWithCount(countResult: number) {
		const entityManager = mockEntityManager(InstanceAiPendingConfirmation);
		entityManager.count.mockResolvedValue(countResult);
		const repo = new InstanceAiPendingConfirmationRepository(
			entityManager.connection,
			mock<TransactionRunner>(),
		);
		return { repo, countMock: entityManager.count };
	}

	it('is true when the user owns a row with expiresAt in the past', async () => {
		const now = new Date('2026-05-13T12:00:00.000Z');
		const { repo, countMock } = buildRepoWithCount(1);

		await expect(repo.isPastExpiry('req-1', 'user-1', now, {})).resolves.toBe(true);
		// Scoped by userId, and LessThan(now) excludes null expiresAt (timeout
		// disabled) at the SQL layer.
		const where = (countMock.mock.calls[0][1] as { where: Record<string, unknown> }).where;
		expect(where).toMatchObject({ requestId: 'req-1', userId: 'user-1' });
		expect(where).toHaveProperty('expiresAt');
	});

	it('is false when no row is past its expiry', async () => {
		const { repo } = buildRepoWithCount(0);

		await expect(repo.isPastExpiry('req-1', 'user-1', new Date(), {})).resolves.toBe(false);
	});

	it('does not treat another user’s expired request as expired', async () => {
		// The userId scope means the count query matches nothing for a request
		// owned by someone else, so the caller falls through to its existing
		// not-found/not-authorized handling instead of leaking an expired signal.
		const { repo, countMock } = buildRepoWithCount(0);

		await expect(repo.isPastExpiry('req-1', 'attacker-user', new Date(), {})).resolves.toBe(false);
		expect((countMock.mock.calls[0][1] as { where: Record<string, unknown> }).where).toMatchObject({
			userId: 'attacker-user',
		});
	});
});

describe('InstanceAiPendingConfirmationRepository teardown and lookups', () => {
	const entityManager = mockEntityManager(InstanceAiPendingConfirmation);
	let repo: InstanceAiPendingConfirmationRepository;

	beforeEach(() => {
		vi.clearAllMocks();
		repo = new InstanceAiPendingConfirmationRepository(
			entityManager.connection,
			mock<TransactionRunner>(),
		);
	});

	it('deleteByRequestId deletes only the matching requestId and returns the affected count', async () => {
		entityManager.delete.mockResolvedValueOnce({ affected: 1 } as DeleteResult);

		await expect(repo.deleteByRequestId('req-1', {})).resolves.toBe(1);
		expect(entityManager.delete).toHaveBeenCalledWith(InstanceAiPendingConfirmation, {
			requestId: 'req-1',
		});
	});

	it('deleteByThreadId deletes only confirmations scoped to threadId', async () => {
		entityManager.delete.mockResolvedValueOnce({ affected: 2 } as DeleteResult);

		await expect(repo.deleteByThreadId('thread-1', {})).resolves.toBe(2);
		expect(entityManager.delete).toHaveBeenCalledWith(InstanceAiPendingConfirmation, {
			threadId: 'thread-1',
		});
	});

	it('deleteByRunId deletes only confirmations scoped to runId', async () => {
		entityManager.delete.mockResolvedValueOnce({ affected: 1 } as DeleteResult);

		await expect(repo.deleteByRunId('run-1', {})).resolves.toBe(1);
		expect(entityManager.delete).toHaveBeenCalledWith(InstanceAiPendingConfirmation, {
			runId: 'run-1',
		});
	});

	it('deleteExpired deletes only confirmations with expiresAt before now', async () => {
		const now = new Date('2026-05-13T12:00:00.000Z');
		entityManager.delete.mockResolvedValueOnce({ affected: 3 } as DeleteResult);

		await expect(repo.deleteExpired(now, {})).resolves.toBe(3);
		expect(entityManager.delete).toHaveBeenCalledWith(InstanceAiPendingConfirmation, {
			expiresAt: LessThan(now),
		});
	});

	it('findByThreadId returns only confirmations scoped to threadId', async () => {
		const row = makeRow({ threadId: 'thread-1' });
		entityManager.find.mockResolvedValueOnce([row]);

		await expect(repo.findByThreadId('thread-1', {})).resolves.toEqual([row]);
		expect(entityManager.find).toHaveBeenCalledWith(InstanceAiPendingConfirmation, {
			where: { threadId: 'thread-1' },
		});
	});
});
