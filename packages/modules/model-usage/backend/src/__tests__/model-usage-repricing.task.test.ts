import type { Logger } from '@n8n/backend-common';
import type { DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { mock } from 'vitest-mock-extended';

import { ModelUsageConfig } from '../model-usage.config';
import { ModelUsageRepricingTask } from '../model-usage-repricing.task';
import type { ModelUsagePricing } from '../pricing/model-usage-pricing.service';
import type { ModelUsageRepricer } from '../pricing/model-usage-repricer.service';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

describe('ModelUsageRepricingTask', () => {
	const now = new Date('2026-12-11T10:00:00.000Z');
	const databaseConfig = mock<DatabaseConfig>({
		type: 'postgresdb',
		postgresdb: { statementTimeoutMs: 60_000 },
	});
	let pricing: ReturnType<typeof mock<ModelUsagePricing>>;
	let repricer: ReturnType<typeof mock<ModelUsageRepricer>>;
	let task: ModelUsageRepricingTask;

	const run = async () => await task.run(new AbortController().signal);

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
		const config = new ModelUsageConfig();
		config.retentionDays = 30;
		pricing = mock<ModelUsagePricing>();
		pricing.revision.mockReturnValue('revision-1');
		repricer = mock<ModelUsageRepricer>();
		repricer.reprice.mockResolvedValue({ priced: 0, complete: true, lastCallId: undefined });
		const logger = mock<Logger>({ scoped: vi.fn().mockReturnValue(mock<Logger>()) });
		task = new ModelUsageRepricingTask(config, databaseConfig, pricing, repricer, logger);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('runs every 15 minutes, once for the cluster', () => {
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: 15 * 60 });
		expect(task.target.scope).toBe('cluster');
		expect(task.target.scheduler.retryOnFailure).toBe(true);
		// Six statements of 60 seconds each (a select and an update for each 200 of the 1,000 rows of
		// a page), plus a margin of 5 minutes.
		expect(task.target.scheduler.timeoutSeconds).toBe(11 * Time.minutes.toSeconds);
	});

	it('prices the calls without a price within the retention period', async () => {
		const signal = new AbortController().signal;

		await task.run(signal);

		expect(repricer.reprice).toHaveBeenCalledExactlyOnceWith({
			since: new Date('2026-11-11T10:00:00.000Z'),
			afterCallId: undefined,
			signal,
			onPage: expect.any(Function),
		});
	});

	it('does nothing while no prices are loaded', async () => {
		pricing.revision.mockReturnValue(undefined);

		await run();

		expect(repricer.reprice).not.toHaveBeenCalled();
	});

	/** The start of the range that each run read. */
	const rangeStarts = () => repricer.reprice.mock.calls.map(([{ since }]) => since.toISOString());

	it('with the same prices, reads only the calls since the last complete run, minus one hour', async () => {
		await run();
		vi.advanceTimersByTime(15 * MINUTE_MS);
		await run();
		vi.advanceTimersByTime(15 * MINUTE_MS);
		await run();

		expect(rangeStarts()).toEqual([
			'2026-11-11T10:00:00.000Z',
			'2026-12-11T09:00:00.000Z',
			'2026-12-11T09:15:00.000Z',
		]);
	});

	it('with new prices, reads all calls within the retention period again', async () => {
		await run();
		vi.advanceTimersByTime(15 * MINUTE_MS);
		pricing.revision.mockReturnValue('revision-2');
		await run();

		expect(rangeStarts()).toEqual(['2026-11-11T10:00:00.000Z', '2026-11-11T10:15:00.000Z']);
	});

	it('never reads calls older than the retention period', async () => {
		await run();
		vi.advanceTimersByTime(40 * DAY_MS);
		await run();

		expect(rangeStarts()[1]).toBe('2026-12-21T10:00:00.000Z');
	});

	/** The range start and the call ID after which each run read. */
	const runs = () =>
		repricer.reprice.mock.calls.map(([{ since, afterCallId }]) => [
			since.toISOString(),
			afterCallId,
		]);

	/** A run that reads one full page and then stops, as the real repricer reports it. */
	const stopAfterOnePage = () =>
		repricer.reprice.mockImplementationOnce(async ({ onPage }) => {
			onPage?.('call-0999');
			return { priced: 1000, complete: false, lastCallId: 'call-0999' };
		});

	it('continues a pass after the last call ID of a run that stopped early', async () => {
		stopAfterOnePage();

		await run();
		vi.advanceTimersByTime(15 * MINUTE_MS);
		await run();
		vi.advanceTimersByTime(15 * MINUTE_MS);
		await run();

		expect(runs()).toEqual([
			['2026-11-11T10:00:00.000Z', undefined],
			['2026-11-11T10:00:00.000Z', 'call-0999'],
			// The pass started at 10:00, so the next range starts one hour before that.
			['2026-12-11T09:00:00.000Z', undefined],
		]);
	});

	it('continues a pass after a run that failed', async () => {
		repricer.reprice.mockRejectedValueOnce(new Error('database down'));

		await expect(run()).rejects.toThrow('database down');
		vi.advanceTimersByTime(15 * MINUTE_MS);
		await run();

		expect(runs()).toEqual([
			['2026-11-11T10:00:00.000Z', undefined],
			['2026-11-11T10:00:00.000Z', undefined],
		]);
	});

	it('continues a pass after the last page that a failed run read', async () => {
		repricer.reprice.mockImplementationOnce(async ({ onPage }) => {
			onPage?.('call-0999');
			throw new Error('database down');
		});

		await expect(run()).rejects.toThrow('database down');
		vi.advanceTimersByTime(15 * MINUTE_MS);
		await run();

		expect(runs()).toEqual([
			['2026-11-11T10:00:00.000Z', undefined],
			['2026-11-11T10:00:00.000Z', 'call-0999'],
		]);
	});

	it('starts a new pass when the prices change while a pass is not complete', async () => {
		stopAfterOnePage();

		await run();
		vi.advanceTimersByTime(15 * MINUTE_MS);
		pricing.revision.mockReturnValue('revision-2');
		await run();

		expect(runs()).toEqual([
			['2026-11-11T10:00:00.000Z', undefined],
			['2026-11-11T10:15:00.000Z', undefined],
		]);
	});
});
