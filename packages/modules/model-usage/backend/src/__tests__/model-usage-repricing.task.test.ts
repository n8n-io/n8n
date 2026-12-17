import type { Logger } from '@n8n/backend-common';
import type { DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { mock } from 'vitest-mock-extended';

import { ModelUsageConfig } from '../model-usage.config';
import { ModelUsageRepricingTask } from '../model-usage-repricing.task';
import type { ModelUsagePricing } from '../pricing/model-usage-pricing.service';
import type { ModelUsageRepricer } from '../pricing/model-usage-repricer.service';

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
		repricer.reprice.mockResolvedValue({ priced: 0, complete: true });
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
		// Two statements of 60 seconds each (a select and an update), plus a margin of 5 minutes.
		expect(task.target.scheduler.timeoutSeconds).toBe(7 * Time.minutes.toSeconds);
	});

	it('prices the calls without a price within the retention period', async () => {
		const signal = new AbortController().signal;

		await task.run(signal);

		expect(repricer.reprice).toHaveBeenCalledExactlyOnceWith({
			since: new Date('2026-11-11T10:00:00.000Z'),
			signal,
		});
	});

	it('does nothing while no prices are loaded', async () => {
		pricing.revision.mockReturnValue(undefined);

		await run();

		expect(repricer.reprice).not.toHaveBeenCalled();
	});

	it('runs once for each revision of the prices', async () => {
		await run();
		await run();
		expect(repricer.reprice).toHaveBeenCalledTimes(1);

		pricing.revision.mockReturnValue('revision-2');
		await run();
		await run();
		expect(repricer.reprice).toHaveBeenCalledTimes(2);
	});

	it('runs again for the same revision after a run that did not read all calls', async () => {
		repricer.reprice.mockResolvedValueOnce({ priced: 1000, complete: false });

		await run();
		await run();
		await run();

		expect(repricer.reprice).toHaveBeenCalledTimes(2);
	});

	it('runs again for the same revision after a run that failed', async () => {
		repricer.reprice.mockRejectedValueOnce(new Error('database down'));

		await expect(run()).rejects.toThrow('database down');
		await run();

		expect(repricer.reprice).toHaveBeenCalledTimes(2);
	});
});
