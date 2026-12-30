import type { LeaseRepository, OperationContext, Transaction } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { LeaseEndedError } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import type { FenceBound } from '../fence-bound';
import { HeldLease } from '../held-lease';

describe('HeldLease', () => {
	let leases: ReturnType<typeof mock<LeaseRepository>>;
	let lease: HeldLease;
	let onReady: ReturnType<typeof vi.fn<() => void>>;
	let ctx: OperationContext;

	const fence = {
		leaseKind: 'test-kind',
		id: 7,
		leaseSessionId: 'session-1',
		fencingToken: 11,
	};

	const build = (fenceBound: FenceBound, remainingMs: () => number | undefined = () => 10_000) =>
		new HeldLease({
			kind: 'test-kind',
			id: 7,
			key: { workflowId: 'a' },
			data: { name: 'x' },
			fencingToken: 11,
			leaseSessionId: 'session-1',
			createdAtMs: 1000,
			leases,
			onEnded: vi.fn(),
			onReady,
			onFenceChecked: vi.fn(),
			remainingMs,
			readyTimeoutMs: 60_000,
			fenceBound,
		});

	beforeEach(() => {
		leases = mock<LeaseRepository>();
		onReady = vi.fn();
		leases.limitFencedTransaction.mockResolvedValue();
		leases.lockAndCheckStillHeld.mockResolvedValue(true);
		ctx = { trx: mock<Transaction>() };
		lease = build({ type: 'none' });
	});

	it('exposes the claimed row and no group', () => {
		expect(lease).toMatchObject({
			kind: 'test-kind',
			key: { workflowId: 'a' },
			data: { name: 'x' },
			fencingToken: 11,
			group: undefined,
			isReady: false,
		});
		expect(lease.signal.aborted).toBe(false);
	});

	it('marks the lease ready with its fence once when ready is called twice', async () => {
		leases.markReadyIfStillHeld.mockResolvedValue(true);

		await lease.ready();
		await lease.ready();

		expect(leases.markReadyIfStillHeld).toHaveBeenCalledTimes(1);
		expect(leases.markReadyIfStillHeld).toHaveBeenCalledWith(
			expect.objectContaining(fence),
			60_000,
			{},
		);
		expect(lease.isReady).toBe(true);
		expect(lease.signal.aborted).toBe(false);
		expect(onReady).toHaveBeenCalledTimes(1);
	});

	it('aborts with lost and rejects when the lease cannot be marked ready', async () => {
		leases.markReadyIfStillHeld.mockResolvedValue(false);

		const result = lease.ready();

		await expect(result).rejects.toThrow(LeaseEndedError);
		await expect(result).rejects.toMatchObject({ reason: 'lost' });
		expect(lease.isReady).toBe(false);
		expect(lease.signal.aborted).toBe(true);
		expect(lease.signal.reason).toBeInstanceOf(LeaseEndedError);
		expect(lease.signal.reason).toMatchObject({ reason: 'lost' });
		expect(onReady).not.toHaveBeenCalled();
	});

	it('rejects ready with the end reason once the lease is aborted', async () => {
		lease.abort('shutdown');

		await expect(lease.ready()).rejects.toMatchObject({
			name: 'LeaseEndedError',
			reason: 'shutdown',
		});
		expect(leases.markReadyIfStillHeld).not.toHaveBeenCalled();
	});

	it('rejects a pending ready with the end reason when the lease ends', async () => {
		leases.markReadyIfStillHeld.mockReturnValue(new Promise<boolean>(() => {}));
		let outcome: unknown = 'pending';
		void lease.ready().then(
			() => (outcome = 'resolved'),
			(error: unknown) => (outcome = error),
		);

		lease.abort('start-timeout');
		await new Promise((resolve) => setImmediate(resolve));

		expect(outcome).toMatchObject({ name: 'LeaseEndedError', reason: 'start-timeout' });
	});

	it.each(['shutdown', 'start-timeout'] as const)(
		'rejects ready and reports no live lease when the mark commits after %s',
		async (reason) => {
			let resolveMarkReady: (marked: boolean) => void = () => {};
			leases.markReadyIfStillHeld.mockReturnValue(
				new Promise<boolean>((resolve) => {
					resolveMarkReady = resolve;
				}),
			);

			const result = lease.ready();
			lease.abort(reason);
			resolveMarkReady(true);

			await expect(result).rejects.toMatchObject({ name: 'LeaseEndedError', reason });
			expect(lease.isReady).toBe(true);
			expect(onReady).not.toHaveBeenCalled();
		},
	);

	it('reports ready once when ready is called twice at the same time', async () => {
		leases.markReadyIfStillHeld.mockResolvedValue(true);

		await Promise.all([lease.ready(), lease.ready()]);

		expect(onReady).toHaveBeenCalledTimes(1);
	});

	it('does not report ready when the holder finished while markReadyIfStillHeld was pending', async () => {
		let resolveMarkReady: (marked: boolean) => void = () => {};
		leases.markReadyIfStillHeld.mockReturnValue(
			new Promise<boolean>((resolve) => {
				resolveMarkReady = resolve;
			}),
		);

		const result = lease.ready();
		lease.finish();
		resolveMarkReady(true);
		await result;

		expect(onReady).not.toHaveBeenCalled();
	});

	it('aborts the signal with a lease ended error that carries the reason', () => {
		expect(lease.abort('start-timeout')).toBe(true);

		expect(lease.signal.aborted).toBe(true);
		expect(lease.signal.reason).toBeInstanceOf(LeaseEndedError);
		expect(lease.signal.reason).toMatchObject({ reason: 'start-timeout' });
	});

	it('returns false and keeps the first reason when aborted twice', () => {
		lease.abort('lost');

		expect(lease.abort('shutdown')).toBe(false);
		expect(lease.signal.reason).toMatchObject({ reason: 'lost' });
		expect(lease.getEndReason()).toBe('lost');
	});

	it('has no end reason before an abort', () => {
		expect(lease.getEndReason()).toBeUndefined();
	});

	describe('isHeld', () => {
		it('rejects without a transaction and calls no repository method', async () => {
			const result = lease.isHeld({});

			await expect(result).rejects.toThrow(UnexpectedError);
			await expect(result).rejects.toThrow(/test-kind.*"workflowId":"a"/);
			expect(leases.limitFencedTransaction).not.toHaveBeenCalled();
			expect(leases.lockAndCheckStillHeld).not.toHaveBeenCalled();
		});

		it('returns false after abort and calls no repository method', async () => {
			lease = build({ type: 'transaction', timeoutMs: 15_000 });
			lease.abort('lost');

			await expect(lease.isHeld(ctx)).resolves.toBe(false);
			expect(leases.limitFencedTransaction).not.toHaveBeenCalled();
			expect(leases.lockAndCheckStillHeld).not.toHaveBeenCalled();
		});

		it.each([0, 999.9, undefined])(
			'returns false when the session time left is %s and calls no repository method',
			async (remaining) => {
				lease = build({ type: 'session-remaining' }, () => remaining);

				await expect(lease.isHeld(ctx)).resolves.toBe(false);
				expect(leases.limitFencedTransaction).not.toHaveBeenCalled();
				expect(leases.lockAndCheckStillHeld).not.toHaveBeenCalled();
			},
		);

		it.each([true, false])(
			'limits the transaction, then locks the row and returns %s',
			async (held) => {
				leases.lockAndCheckStillHeld.mockResolvedValue(held);
				lease = build({ type: 'transaction', timeoutMs: 15_000 });

				await expect(lease.isHeld(ctx)).resolves.toBe(held);

				expect(leases.limitFencedTransaction).toHaveBeenCalledWith(
					{ transactionTimeoutMs: 15_000 },
					ctx,
				);
				expect(leases.lockAndCheckStillHeld).toHaveBeenCalledWith(
					expect.objectContaining(fence),
					ctx,
				);
				expect(leases.limitFencedTransaction.mock.invocationCallOrder[0]).toBeLessThan(
					leases.lockAndCheckStillHeld.mock.invocationCallOrder[0],
				);
			},
		);

		it('limits statements and idle time by the session time left, rounded up', async () => {
			lease = build({ type: 'session-remaining' }, () => 1234.2);

			await expect(lease.isHeld(ctx)).resolves.toBe(true);

			expect(leases.limitFencedTransaction).toHaveBeenCalledWith(
				{ statementTimeoutMs: 1235, idleInTransactionTimeoutMs: 1235 },
				ctx,
			);
			expect(leases.lockAndCheckStillHeld).toHaveBeenCalledWith(
				expect.objectContaining(fence),
				ctx,
			);
			expect(leases.limitFencedTransaction.mock.invocationCallOrder[0]).toBeLessThan(
				leases.lockAndCheckStillHeld.mock.invocationCallOrder[0],
			);
		});

		it('locks the row without a limit when there is no bound', async () => {
			await expect(lease.isHeld(ctx)).resolves.toBe(true);

			expect(leases.limitFencedTransaction).not.toHaveBeenCalled();
			expect(leases.lockAndCheckStillHeld).toHaveBeenCalledWith(
				expect.objectContaining(fence),
				ctx,
			);
		});
	});
});
