import { estimateRunsLeft } from './runCosts';

describe('estimateRunsLeft', () => {
	it.each([
		{ balance: 0.3, average: 0.1, runs: 3 },
		{ balance: 0.35, average: 0.1, runs: 3 },
		{ balance: 0.3, average: undefined, runs: 0 },
		{ balance: 0, average: 0.1, runs: 0 },
		{ balance: undefined, average: 0.1, runs: 0 },
	])('returns $runs for $balance at $average per run', ({ balance, average, runs }) => {
		expect(estimateRunsLeft(balance, average)).toBe(runs);
	});
});
