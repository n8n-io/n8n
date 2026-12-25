import { mock } from 'vitest-mock-extended';

import type { WorkflowStatisticsRollupService } from '../workflow-statistics-rollup.service';
import { WorkflowStatisticsRollupTask } from '../workflow-statistics-rollup.task';

describe('WorkflowStatisticsRollupTask', () => {
	const rollupService = mock<WorkflowStatisticsRollupService>();
	const makeTask = () => new WorkflowStatisticsRollupTask(rollupService);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('should declare a fixed 5 second cadence on the leader', () => {
		const task = makeTask();

		expect(task.name).toBe('workflow-statistics-rollup');
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: 5 });
		expect(task.target).toEqual({
			scope: 'cluster',
			leaderTimer: { runOnTakeover: true },
		});
	});

	it('should pass the signal and a 4000 ms budget to the rollup', async () => {
		const task = makeTask();
		const signal = new AbortController().signal;

		await task.run(signal);

		expect(rollupService.rollup).toHaveBeenCalledExactlyOnceWith(signal, 4000);
	});
});
