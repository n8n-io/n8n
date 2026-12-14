import type { ScheduledFault } from './schedule';
import { shrink } from './shrink';

const fault = (atMs: number): ScheduledFault => ({
	atMs,
	fault: { kind: 'kill', target: `worker-${atMs}` },
});
const schedule = [1, 2, 3, 4, 5, 6].map(fault);
const has = (candidate: ScheduledFault[], ...ats: number[]) =>
	ats.every((at) => candidate.some((entry) => entry.atMs === at));
const options = { repeats: 1, minFailures: 1, maxRuns: 1000, budgetMs: 60_000 };

describe('shrink', () => {
	it('finds the smallest schedule that still fails', async () => {
		const result = await shrink(
			schedule,
			async (c) => await Promise.resolve(has(c, 2, 5)),
			options,
		);
		expect(result.schedule.map((s) => s.atMs)).toEqual([2, 5]);
		expect(result.exhausted).toBe(false);
	});

	it('shrinks to the empty schedule when the run fails without faults', async () => {
		const result = await shrink(schedule, async () => await Promise.resolve(true), options);
		expect(result.schedule).toEqual([]);
	});

	it('keeps a fault a flaky failure only sometimes needs, unless it fails often enough', async () => {
		let call = 0;
		const flaky = async (c: ScheduledFault[]) =>
			await Promise.resolve(has(c, 3) && (has(c, 4) || ++call % 3 === 0));
		const strict = await shrink(schedule, flaky, { ...options, repeats: 3, minFailures: 3 });
		expect(strict.schedule.map((s) => s.atMs)).toEqual([3, 4]);
	});

	it('stops at the run limit and says so', async () => {
		const result = await shrink(schedule, async () => await Promise.resolve(false), {
			...options,
			maxRuns: 2,
		});
		expect(result).toMatchObject({ schedule, runs: 2, exhausted: true });
	});

	it('stops at the time budget', async () => {
		let now = 0;
		const result = await shrink(
			schedule,
			async () => {
				now += 10;
				return await Promise.resolve(false);
			},
			{ ...options, budgetMs: 25, now: () => now },
		);
		expect(result.exhausted).toBe(true);
		expect(result.runs).toBe(3);
	});

	it('does not report an exhausted budget when every removal was tried', async () => {
		let now = 0;
		const result = await shrink(
			[fault(1), fault(2)],
			async () => {
				now += 10;
				return await Promise.resolve(false);
			},
			{ ...options, budgetMs: 15, now: () => now },
		);
		expect(result).toMatchObject({ runs: 2, exhausted: false });
	});

	it('reports a budget that ran out partway through a candidate', async () => {
		const result = await shrink([fault(1), fault(2)], async () => await Promise.resolve(false), {
			...options,
			repeats: 3,
			minFailures: 1,
			maxRuns: 4,
		});
		expect(result).toMatchObject({ runs: 4, exhausted: true });
	});

	it('does not report an exhausted budget when the last run empties the schedule', async () => {
		const result = await shrink([fault(1)], async () => await Promise.resolve(true), {
			...options,
			maxRuns: 1,
		});
		expect(result).toMatchObject({ schedule: [], runs: 1, exhausted: false });
	});

	it('stops repeating a candidate once it can no longer reach the failure count', async () => {
		let runs = 0;
		await shrink(
			[fault(1), fault(2)],
			async () => {
				runs += 1;
				return await Promise.resolve(false);
			},
			{ ...options, repeats: 5, minFailures: 4 },
		);
		expect(runs).toBe(4);
	});
});
