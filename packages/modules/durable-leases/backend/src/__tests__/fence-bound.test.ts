import { chooseFenceBound } from '../fence-bound';

describe('chooseFenceBound', () => {
	const timings = { leaseSeconds: 20, marginSeconds: 5 };

	it.each([170000, 180004])(
		'bounds the whole transaction by the lease length minus the margin on Postgres %s',
		(version) => {
			expect(chooseFenceBound(version, timings)).toEqual({
				type: 'transaction',
				timeoutMs: 15_000,
			});
		},
	);

	it('bounds by the session time left on Postgres before 17', () => {
		expect(chooseFenceBound(160014, timings)).toEqual({ type: 'session-remaining' });
	});

	it('sets no bound on SQLite', () => {
		expect(chooseFenceBound(undefined, timings)).toEqual({ type: 'none' });
	});
});
