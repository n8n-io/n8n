import type { LeaseStatusRow } from '@n8n/db';
import type { LeaseStatus } from '@n8n/leases';

import { leaseStatusOf } from '../lease-status';

describe('leaseStatusOf', () => {
	const KEY = { workflowId: 'a' };
	const HOST = 'host-1';
	const NO_MAX = null;
	const MAX = 5;

	const row = (overrides: Partial<LeaseStatusRow> = {}): LeaseStatusRow => ({
		key: KEY,
		fencingToken: 0,
		failedStartAttempts: 0,
		lastError: null,
		ready: false,
		revoked: false,
		holderHostId: null,
		holderLive: false,
		...overrides,
	});

	const live = (overrides: Partial<LeaseStatusRow> = {}): LeaseStatusRow =>
		row({ holderHostId: HOST, holderLive: true, ...overrides });

	const expired = (overrides: Partial<LeaseStatusRow> = {}): LeaseStatusRow =>
		row({ holderHostId: HOST, holderLive: false, ...overrides });

	const stateOf = (status: LeaseStatus): [string, string] => [status.state, status.detail];

	const HANDING_OVER: [string, string] = ['held', 'handing-over'];
	const READY: [string, string] = ['held', 'ready'];
	const STARTING: [string, string] = ['pending', 'starting'];
	const EXHAUSTED: [string, string] = ['failing', 'exhausted'];
	const BACKOFF: [string, string] = ['failing', 'backoff'];
	const UNCLAIMED: [string, string] = ['pending', 'unclaimed'];

	const cases: Array<[string, LeaseStatusRow, number | null, [string, string]]> = [
		['live, revoked and ready', live({ revoked: true, ready: true }), MAX, HANDING_OVER],
		['live and ready', live({ ready: true }), MAX, READY],
		['live, not ready, with failed attempts', live({ failedStartAttempts: 1 }), MAX, STARTING],
		['not live, attempts at the maximum', row({ failedStartAttempts: 5 }), MAX, EXHAUSTED],
		['not live, attempts above the maximum', row({ failedStartAttempts: 6 }), MAX, EXHAUSTED],
		['not live, attempts below the maximum', row({ failedStartAttempts: 4 }), MAX, BACKOFF],
		['not live, attempts and no maximum', row({ failedStartAttempts: 5 }), NO_MAX, BACKOFF],
		['not live, no attempts, last error', row({ lastError: 'boom' }), MAX, BACKOFF],
		['not live, attempts, no error', row({ failedStartAttempts: 2 }), MAX, BACKOFF],
		['not live, no attempts, no error', row(), MAX, UNCLAIMED],
		['not live, revoked, no attempts', row({ revoked: true }), MAX, UNCLAIMED],
		['not live, ready, no attempts', row({ ready: true }), MAX, UNCLAIMED],
		['on an expired session, ready, no attempts', expired({ ready: true }), MAX, UNCLAIMED],
		[
			'on an expired session, not ready, attempts',
			expired({ failedStartAttempts: 2 }),
			MAX,
			BACKOFF,
		],
	];

	it.each(cases)('maps a row that is %s to the state and detail', (_name, input, max, expected) => {
		expect(stateOf(leaseStatusOf(input, max))).toEqual(expected);
	});

	it('copies the key, attempts, last error, fencing token and live holder of the row', () => {
		const input = live({
			key: { workflowId: 'w', nodeId: 'n' },
			failedStartAttempts: 3,
			lastError: 'boom',
			fencingToken: 7,
		});

		expect(leaseStatusOf(input, MAX)).toMatchObject({
			key: { workflowId: 'w', nodeId: 'n' },
			attempts: 3,
			lastError: 'boom',
			fencingToken: 7,
			holder: HOST,
		});
	});

	it('returns a null holder for a row whose session expired', () => {
		expect(leaseStatusOf(expired(), MAX).holder).toBeNull();
	});
});
