import { violations } from '../checker';
import type { ClaimRow, History, LeaseRow, Rule, WriteRow } from '../checker';

const MAIN_A = { hostId: 'host-a', bootId: 'boot-a' };
const MAIN_B = { hostId: 'host-b', bootId: 'boot-b' };

function write(row: Pick<WriteRow, 'id' | 'token'> & Partial<WriteRow>): WriteRow {
	return {
		key: 'k',
		storedToken: row.token,
		...MAIN_A,
		committedAt: row.id * 10,
		...row,
	};
}

function claim(token: number, committedAt: number): ClaimRow {
	return { key: 'k', token, committedAt };
}

const HELD_AT_2: LeaseRow[] = [{ key: 'k', fencingToken: 2 }];

const TWO_HOLDERS_IN_TURN: History = {
	claims: [claim(1, 5), claim(2, 25)],
	writes: [
		write({ id: 1, token: 1 }),
		write({ id: 2, token: 1 }),
		write({ id: 3, token: 2, ...MAIN_B }),
	],
	leases: HELD_AT_2,
	counter: 2,
};

const BROKEN: Array<[string, Rule, History]> = [
	[
		'reports a token written by two mains',
		'token-shared',
		{
			claims: [claim(1, 5)],
			writes: [write({ id: 1, token: 1 }), write({ id: 2, token: 1, ...MAIN_B })],
			leases: [{ key: 'k', fencingToken: 1 }],
			counter: 1,
		},
	],
	[
		'reports a write whose token differs from the stored token',
		'stored-token-mismatch',
		{
			claims: [claim(1, 5), claim(2, 25)],
			writes: [write({ id: 1, token: 1, storedToken: 2 })],
			leases: HELD_AT_2,
			counter: 2,
		},
	],
	[
		'reports a write whose stored token is missing',
		'stored-token-mismatch',
		{
			claims: [claim(1, 5)],
			writes: [write({ id: 1, token: 1, storedToken: null })],
			leases: [],
			counter: 1,
		},
	],
	[
		'reports a lower token after a higher token in row-id order',
		'row-order',
		{
			claims: [claim(1, 5), claim(2, 15)],
			writes: [
				write({ id: 1, token: 2, committedAt: 20, ...MAIN_B }),
				write({ id: 2, token: 1, committedAt: 10 }),
			],
			leases: HELD_AT_2,
			counter: 2,
		},
	],
	[
		'reports a write that commits after a claim with a higher token',
		'write-after-claim',
		{
			claims: [claim(1, 5), claim(2, 15)],
			writes: [write({ id: 1, token: 1, committedAt: 20 })],
			leases: HELD_AT_2,
			counter: 2,
		},
	],
	[
		'reports a write that commits at the same time as a claim with a higher token',
		'write-after-claim',
		{
			claims: [claim(1, 5), claim(2, 20)],
			writes: [write({ id: 1, token: 1, committedAt: 20 })],
			leases: HELD_AT_2,
			counter: 2,
		},
	],
	[
		'reports a lower token that commits after a write with a higher token',
		'write-after-claim',
		{
			claims: [claim(1, 5), claim(2, 15)],
			writes: [
				write({ id: 1, token: 1, committedAt: 30 }),
				write({ id: 2, token: 2, committedAt: 20, ...MAIN_B }),
			],
			leases: HELD_AT_2,
			counter: 2,
		},
	],
	[
		'reports a written token above the stored token',
		'above-stored-token',
		{
			claims: [claim(2, 5)],
			writes: [write({ id: 1, token: 2 })],
			leases: [{ key: 'k', fencingToken: 1 }],
			counter: 2,
		},
	],
	[
		'reports a written token above the counter of the kind',
		'above-counter',
		{
			claims: [claim(2, 5)],
			writes: [write({ id: 1, token: 2 })],
			leases: HELD_AT_2,
			counter: 1,
		},
	],
];

describe('violations', () => {
	it('accepts a clean history of two holders in turn', () => {
		expect(violations(TWO_HOLDERS_IN_TURN)).toEqual([]);
	});

	it.each(BROKEN)('%s', (_name, rule, history) => {
		expect(violations(history).map((violation) => violation.rule)).toEqual([rule]);
	});
});
