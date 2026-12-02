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
		recordedAt: row.id * 10,
		...row,
	};
}

function claim(token: number, at: number, key = 'k'): ClaimRow {
	return { key, token, sessionId: `session-${token}`, committedAt: at, recordedAt: at };
}

function withoutCommitTimes(history: History): History {
	return {
		...history,
		writes: history.writes.map((row) => ({ ...row, committedAt: null })),
		claims: history.claims.map((row) => ({ ...row, committedAt: null })),
	};
}

const HELD_AT_2: LeaseRow[] = [{ key: 'k', fencingToken: 2, held: true }];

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

const REMOVED_AND_RECREATED_KEYS: History = {
	claims: [claim(3, 5, 'removed'), claim(4, 5, 'recreated')],
	writes: [
		write({ id: 1, key: 'removed', token: 3 }),
		write({ id: 2, key: 'recreated', token: 4 }),
	],
	leases: [{ key: 'recreated', fencingToken: 0, held: false }],
	counter: 4,
};

const WRITE_RECORDED_AFTER_HIGHER_CLAIM: History = {
	claims: [claim(1, 5), claim(2, 15)],
	writes: [write({ id: 1, token: 1, committedAt: 20, recordedAt: 20 })],
	leases: HELD_AT_2,
	counter: 2,
};

const CLEAN: Array<[string, History]> = [
	['accepts a clean history of two holders in turn', TWO_HOLDERS_IN_TURN],
	[
		'accepts old writes of a removed key and of a re-created key that has no holder',
		REMOVED_AND_RECREATED_KEYS,
	],
];

const BROKEN: Array<[string, Rule, History]> = [
	[
		'reports a token written by two mains',
		'token-shared',
		{
			claims: [claim(1, 5)],
			writes: [write({ id: 1, token: 1 }), write({ id: 2, token: 1, ...MAIN_B })],
			leases: [{ key: 'k', fencingToken: 1, held: true }],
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
				write({ id: 1, token: 2, committedAt: 20, recordedAt: 20, ...MAIN_B }),
				write({ id: 2, token: 1, committedAt: 10, recordedAt: 10 }),
			],
			leases: HELD_AT_2,
			counter: 2,
		},
	],
	[
		'reports a write that is recorded before and commits after a claim row with a higher token',
		'write-after-claim',
		{
			claims: [claim(1, 5), claim(2, 15)],
			writes: [write({ id: 1, token: 1, recordedAt: 10, committedAt: 20 })],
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
				write({ id: 1, token: 1, committedAt: 30, recordedAt: 30 }),
				write({ id: 2, token: 2, committedAt: 20, recordedAt: 20, ...MAIN_B }),
			],
			leases: HELD_AT_2,
			counter: 2,
		},
	],
	[
		'reports a write with a later recorded time than a claim row with a higher token, without commit timestamps',
		'write-after-claim',
		withoutCommitTimes(WRITE_RECORDED_AFTER_HIGHER_CLAIM),
	],
	[
		'reports a written token above the stored token of a held lease',
		'above-stored-token',
		{
			claims: [claim(2, 5)],
			writes: [write({ id: 1, token: 2 })],
			leases: [{ key: 'k', fencingToken: 1, held: true }],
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
	it.each(CLEAN)('%s', (_name, history) => {
		expect(violations(history)).toEqual([]);
	});

	it.each(BROKEN)('%s', (_name, rule, history) => {
		expect(violations(history).map((violation) => violation.rule)).toEqual([rule]);
	});
});
