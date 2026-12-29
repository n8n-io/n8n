import { PostgresProbe } from './probes';

/** A probe whose reads return the rows in order, then repeat the last one. */
function probeOf(...rows: string[]) {
	let reads = 0;
	const probe = new PostgresProbe(async () => {
		await Promise.resolve();
		return rows[Math.min(reads++, rows.length - 1)];
	});
	return { probe, reads: () => reads };
}

describe('PostgresProbe.waitForExecution', () => {
	beforeEach(() => vi.useFakeTimers());

	afterEach(() => vi.useRealTimers());

	it('returns the stalled error that n8n writes after the crashed status', async () => {
		const { probe } = probeOf('running|f|f', 'crashed|f|f', 'crashed|f|t');
		const execution = probe.waitForExecution('1', 60_000);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(await execution).toEqual({ status: 'crashed', finished: false, stalledError: true });
	});

	it('returns a crashed execution that never gets a stalled error', async () => {
		const { probe } = probeOf('crashed|f|f');
		const execution = probe.waitForExecution('1', 60_000);
		await vi.advanceTimersByTimeAsync(6_000);
		expect(await execution).toEqual({ status: 'crashed', finished: false, stalledError: false });
	});

	it('returns any other final status on the first read', async () => {
		const { probe, reads } = probeOf('error|f|f');
		await probe.waitForExecution('1', 60_000);
		expect(reads()).toBe(1);
	});
});
