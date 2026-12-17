import { mockLogger } from '@n8n/backend-test-utils';
import type { OperationContext } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { InsightsByPeriodRepository } from '../insights-by-period.repository';
import type { InsightsMetadataRepository } from '../insights-metadata.repository';
import { InsightsFoldStep } from '../insights.fold-step';
import { ledgerRow } from './ledger-rows';

describe('InsightsFoldStep', () => {
	const ctx: OperationContext = { trx: mock() };
	const metadata = mock<InsightsMetadataRepository>();
	const periods = mock<InsightsByPeriodRepository>();
	const logger = mockLogger();
	const step = new InsightsFoldStep(metadata, periods, logger);

	beforeEach(() => {
		vi.clearAllMocks();
		metadata.resolveFoldMetadata.mockResolvedValue(new Map([['workflow', 7]]));
	});

	it('rejects a fold outside the claim transaction', async () => {
		await expect(step.fold([ledgerRow()], {})).rejects.toThrow('active transaction');
	});

	it('skips invalid and unattributable rows without dropping valid zero values', async () => {
		await step.fold(
			[
				ledgerRow({ event: 'started', outcome: 'none' }),
				ledgerRow({ source: 'instance_ai' }),
				ledgerRow({ mode: 'unknown' }),
				ledgerRow({ entityId: 'missing-project', projectId: null }),
				ledgerRow({ entityId: 'deleted' }),
				ledgerRow({ entityId: 'invalid-date', occurredAt: new Date(NaN) }),
				ledgerRow({ entityId: 'invalid-duration', runtimeMs: NaN }),
				ledgerRow({ entityId: 'invalid-duration', timeSavedMin: NaN }),
				ledgerRow(),
			],
			ctx,
		);

		expect(logger.scoped('insights').warn).toHaveBeenCalledWith(
			expect.stringContaining('Skipped'),
			{
				rows: 5,
				invalidDataWorkflowIds: ['invalid-date', 'invalid-duration'],
				missingProjectWorkflowIds: ['missing-project'],
				noSingleOwnerWorkflowIds: ['deleted'],
			},
		);
		const periodStart = new Date('2026-01-02T03:00:00Z');
		expect(periods.addHourlyDeltas).toHaveBeenCalledWith(
			[
				{ metaId: 7, periodStart, type: 'time_saved_min', value: 0n },
				{ metaId: 7, periodStart, type: 'runtime_ms', value: 0n },
				{ metaId: 7, periodStart, type: 'success', value: 1n },
				{ metaId: 7, periodStart, type: 'billable', value: 1n },
			],
			ctx,
		);
	});

	it('counts a blocked run only as a failure with zero runtime', async () => {
		await step.fold([ledgerRow({ outcome: 'blocked', blockedBy: 'policy' })], ctx);

		const periodStart = new Date('2026-01-02T03:00:00Z');
		expect(periods.addHourlyDeltas).toHaveBeenCalledWith(
			[
				{ metaId: 7, periodStart, type: 'runtime_ms', value: 0n },
				{ metaId: 7, periodStart, type: 'failure', value: 1n },
			],
			ctx,
		);
	});

	it('clamps each runtime before adding the runs in their UTC hour', async () => {
		await step.fold(
			[
				ledgerRow({ runtimeMs: 2 ** 31, timeSavedMin: 3 }),
				ledgerRow({ runtimeMs: -100, timeSavedMin: 2 }),
				ledgerRow({ outcome: 'crashed', runtimeMs: 5, timeSavedMin: 10 }),
				ledgerRow({ mode: 'error', runtimeMs: 2, timeSavedMin: 15 }),
			],
			ctx,
		);

		const periodStart = new Date('2026-01-02T03:00:00Z');
		expect(periods.addHourlyDeltas).toHaveBeenCalledWith(
			[
				{ metaId: 7, periodStart, type: 'time_saved_min', value: 5n },
				{ metaId: 7, periodStart, type: 'runtime_ms', value: 2147483654n },
				{ metaId: 7, periodStart, type: 'success', value: 3n },
				{ metaId: 7, periodStart, type: 'failure', value: 1n },
				{ metaId: 7, periodStart, type: 'billable', value: 3n },
			],
			ctx,
		);
	});
});
