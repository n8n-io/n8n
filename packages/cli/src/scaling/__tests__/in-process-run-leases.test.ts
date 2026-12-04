import { mockLogger } from '@n8n/backend-test-utils';
import type { Publisher } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import { OperationalError } from '@n8n/errors';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import {
	InProcessRunLeases,
	LEASE_REFRESH_INTERVAL_MS,
	LEASE_TTL_SECONDS,
} from '../in-process-run-leases';

describe('InProcessRunLeases', () => {
	const globalConfig = mock<GlobalConfig>({ redis: { prefix: 'n8n' } });
	const instanceSettings = mock<InstanceSettings>({ hostId: 'main-1' });
	const publisher = mock<Publisher>();
	let leases: InProcessRunLeases;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		publisher.set.mockResolvedValue();
		publisher.clear.mockResolvedValue();
		leases = new InProcessRunLeases(mockLogger(), globalConfig, instanceSettings, publisher);
	});

	afterEach(() => {
		leases.stopRefreshing();
		vi.useRealTimers();
	});

	it('writes a lease with a TTL under the Redis prefix', async () => {
		await leases.acquire('1');

		expect(publisher.set).toHaveBeenCalledExactlyOnceWith(
			'n8n:in-process-run:1',
			'main-1',
			LEASE_TTL_SECONDS,
		);
	});

	it('refreshes held leases well before they expire, and stops after the last release', async () => {
		expect(LEASE_REFRESH_INTERVAL_MS * 3).toBeLessThan(LEASE_TTL_SECONDS * 1000);
		await leases.acquire('1');
		await leases.acquire('2');
		publisher.set.mockClear();

		await vi.advanceTimersByTimeAsync(LEASE_REFRESH_INTERVAL_MS);

		expect(publisher.set).toHaveBeenCalledTimes(2);

		await leases.release('1');
		await leases.release('2');
		publisher.set.mockClear();

		await vi.advanceTimersByTimeAsync(LEASE_REFRESH_INTERVAL_MS * 2);

		expect(publisher.set).not.toHaveBeenCalled();
		expect(publisher.clear).toHaveBeenCalledWith('n8n:in-process-run:1');
		expect(publisher.clear).toHaveBeenCalledWith('n8n:in-process-run:2');
	});

	it('fails to acquire when Redis rejects the write, and holds nothing to refresh', async () => {
		publisher.set.mockRejectedValue(new Error('Redis down'));

		await expect(leases.acquire('1')).rejects.toThrow(OperationalError);

		publisher.set.mockClear();
		await vi.advanceTimersByTimeAsync(LEASE_REFRESH_INTERVAL_MS);
		expect(publisher.set).not.toHaveBeenCalled();
	});

	it('keeps the lease when Redis rejects a refresh, and tries again on the next one', async () => {
		await leases.acquire('1');
		publisher.set.mockClear();
		publisher.set.mockRejectedValueOnce(new Error('Redis down'));

		await vi.advanceTimersByTimeAsync(LEASE_REFRESH_INTERVAL_MS * 2);

		expect(publisher.set).toHaveBeenCalledTimes(2);
	});

	it('does not fail when Redis rejects a release', async () => {
		await leases.acquire('1');
		publisher.clear.mockRejectedValue(new Error('Redis down'));

		await expect(leases.release('1')).resolves.toBeUndefined();
	});

	it('finds only the executions with a live lease', async () => {
		publisher.get.mockImplementation(async (key) =>
			key === 'n8n:in-process-run:2' ? 'main-2' : null,
		);

		await expect(leases.findLeased(['1', '2', '3'])).resolves.toEqual(new Set(['2']));
	});
});
