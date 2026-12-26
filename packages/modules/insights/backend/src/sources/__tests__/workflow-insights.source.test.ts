import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { InsightsService } from '../../insights.service';
import { WorkflowInsightsSource } from '../workflow-insights.source';

describe('WorkflowInsightsSource', () => {
	const query = {
		user: mock<User>(),
		startDate: new Date('2026-11-01T00:00:00.000Z'),
		endDate: new Date('2026-11-08T00:00:00.000Z'),
		timeZone: 'UTC',
		granularity: 'day' as const,
	};

	it('runs only the query of the part that the caller needs', async () => {
		const insightsService = mock<InsightsService>();
		insightsService.getInsightsSummary.mockResolvedValue({
			total: { value: 10, deviation: 4, unit: 'count' },
			failed: { value: 2, deviation: 1, unit: 'count' },
			failureRate: { value: 0.2, deviation: 0, unit: 'ratio' },
			averageRunTime: { value: 50, deviation: 5, unit: 'millisecond' },
			timeSaved: { value: 30, deviation: 10, unit: 'minute' },
		});
		insightsService.getInsightsByTime.mockResolvedValue([]);
		const source = new WorkflowInsightsSource(insightsService);

		const report = await source.getReport({ ...query, part: 'totals' });
		expect(report.totals?.succeeded).toEqual({ value: 8, deviation: 3 });
		expect(insightsService.getInsightsByTime).not.toHaveBeenCalled();

		insightsService.getInsightsSummary.mockClear();
		await expect(source.getReport({ ...query, part: 'series' })).resolves.toEqual({ series: [] });
		expect(insightsService.getInsightsSummary).not.toHaveBeenCalled();
	});
});
