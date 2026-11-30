import type { LeaseRepository } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { LeaseEndedError } from '@n8n/leases';
import { mock } from 'vitest-mock-extended';

import { HeldLease } from '../held-lease';

describe('HeldLease', () => {
	let leases: ReturnType<typeof mock<LeaseRepository>>;
	let lease: HeldLease;

	const fence = {
		leaseKind: 'test-kind',
		key: 'a',
		leaseSessionId: 'session-1',
		fencingToken: 11,
	};

	beforeEach(() => {
		leases = mock<LeaseRepository>();
		lease = new HeldLease({
			kind: 'test-kind',
			key: 'a',
			data: { name: 'x' },
			fencingToken: 11,
			leaseSessionId: 'session-1',
			createdAtMs: 1000,
			leases,
			onEnded: vi.fn(),
		});
	});

	it('exposes the claimed row and no group', () => {
		expect(lease).toMatchObject({
			kind: 'test-kind',
			key: 'a',
			data: { name: 'x' },
			fencingToken: 11,
			group: undefined,
			isReady: false,
		});
		expect(lease.signal.aborted).toBe(false);
	});

	it('marks the lease ready with its fence', async () => {
		leases.markReady.mockResolvedValue(true);

		await lease.ready();

		expect(leases.markReady).toHaveBeenCalledWith(expect.objectContaining(fence), {});
		expect(lease.isReady).toBe(true);
		expect(lease.signal.aborted).toBe(false);
	});

	it('marks the lease ready once when ready is called twice', async () => {
		leases.markReady.mockResolvedValue(true);

		await lease.ready();
		await lease.ready();

		expect(leases.markReady).toHaveBeenCalledTimes(1);
	});

	it('aborts with lost and rejects when the lease cannot be marked ready', async () => {
		leases.markReady.mockResolvedValue(false);

		const result = lease.ready();

		await expect(result).rejects.toThrow(LeaseEndedError);
		await expect(result).rejects.toMatchObject({ reason: 'lost' });
		expect(lease.isReady).toBe(false);
		expect(lease.signal.aborted).toBe(true);
		expect(lease.signal.reason).toBeInstanceOf(LeaseEndedError);
		expect(lease.signal.reason).toMatchObject({ reason: 'lost' });
	});

	it('rejects ready with the end reason once the lease is aborted', async () => {
		lease.abort('shutdown');

		await expect(lease.ready()).rejects.toMatchObject({
			name: 'LeaseEndedError',
			reason: 'shutdown',
		});
		expect(leases.markReady).not.toHaveBeenCalled();
	});

	it('rejects ready with the end reason when the lease is aborted while markReady is pending', async () => {
		let resolveMarkReady: (marked: boolean) => void = () => {};
		leases.markReady.mockReturnValue(
			new Promise<boolean>((resolve) => {
				resolveMarkReady = resolve;
			}),
		);

		const result = lease.ready();
		lease.abort('shutdown');
		resolveMarkReady(true);

		await expect(result).rejects.toMatchObject({ name: 'LeaseEndedError', reason: 'shutdown' });
		expect(lease.isReady).toBe(false);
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
	});

	it('rejects isHeld with an unexpected error that names the kind and key', async () => {
		const result = lease.isHeld({});

		await expect(result).rejects.toThrow(UnexpectedError);
		await expect(result).rejects.toThrow(/test-kind.*\ba\b/);
	});
});
