import { mock } from 'vitest-mock-extended';

import { WorkflowHistoryCompactionDisposableTask } from '../workflow-history-compaction-disposable.task';
import type { WorkflowHistoryCompactionService } from '../workflow-history-compaction.service';

describe('WorkflowHistoryCompactionDisposableTask', () => {
	const compactionService = mock<WorkflowHistoryCompactionService>();
	const task = new WorkflowHistoryCompactionDisposableTask(compactionService);

	it('should declare a daily cron at 01:00 in the instance timezone with retries and a one-hour timeout and missed window', () => {
		expect(task.name).toBe('workflow-history-compaction-disposable');
		expect(task.schedule).toEqual({ kind: 'cron', cronExpression: '0 1 * * *', timezone: null });
		expect(task.target).toEqual({
			scope: 'cluster',
			scheduler: { retryOnFailure: true, missedAfterSeconds: 3600, timeoutSeconds: 3600 },
		});
	});

	it('should compact disposable versions on run, handing the pass its abort signal', async () => {
		const { signal } = new AbortController();

		await task.run(signal);

		expect(compactionService.compactDisposableVersions).toHaveBeenCalledExactlyOnceWith(signal);
	});
});
