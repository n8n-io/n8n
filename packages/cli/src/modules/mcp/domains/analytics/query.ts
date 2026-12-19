import { LicenseState } from '@n8n/backend-common';
import { WorkflowSharingService } from '@n8n/backend-services';
import { ExecutionRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DateTime } from 'luxon';

import type { Query } from './index';
import { exampleLimit } from './metrics';
import { overviewGuide } from './overview';
import { defaultBucket, intervals, windows } from './trend-math';
import { trends } from './trends';
import { type Call, OperationError } from '../../operation';

export const limits = {
	days: 31,
	buckets: 96,
	executions: 10_000,
	workflows: 900,
	groups: 10,
	examples: exampleLimit,
};
const { day } = intervals;

function windowFor({ from, to, bucket, window, comparePrevious }: Query) {
	if (Boolean(from) !== Boolean(to) || (window && from)) {
		throw new OperationError('Specify either window or both from and to.');
	}
	const end = to ? Date.parse(to) : Date.now();
	const start = from ? Date.parse(from) : end - windows[window ?? '7d'];
	const length = end - start;
	if (!Number.isFinite(length) || length <= 0 || length > limits.days * day) {
		throw new OperationError('The end must be after the start and no more than 31 days later.');
	}
	const unit = bucket ?? defaultBucket(window);
	const step = intervals[unit];
	const buckets = Math.ceil(length / step);
	if (buckets > limits.buckets) {
		throw new OperationError('Use a larger bucket or a shorter period. The maximum is 96 buckets.');
	}
	const license = Container.get(LicenseState);
	if ((unit === 'hour' || length % day !== 0) && !license.isInsightsHourlyDataLicensed()) {
		throw new OperationError('Hourly data requires a license. Use whole days and daily buckets.');
	}
	const earliest = comparePrevious ? start - length : start;
	const historyDays = license.getInsightsMaxHistory();
	if (
		historyDays !== -1 &&
		earliest < DateTime.now().startOf('day').minus({ days: historyDays }).toMillis()
	) {
		throw new OperationError(
			'Select a more recent period or disable comparison. Both periods must fit the licensed history.',
		);
	}
	return { start, end, step, buckets, earliest, unit };
}

export async function queryTrends({ user, signal }: Call, query: Query) {
	const period = windowFor(query);
	signal.throwIfAborted();
	const allowed = await Container.get(WorkflowSharingService).getSharedWorkflowIdsForScopes(
		user,
		['execution:read'],
		query.projectId,
	);
	const workflowIds = query.workflowId ? allowed.filter((id) => id === query.workflowId) : allowed;
	if (workflowIds.length > limits.workflows) {
		throw new OperationError(
			`More than 900 workflows. Specify a projectId or workflowId. ${overviewGuide}`,
		);
	}
	if (!workflowIds.length) return trends([], query, period);
	signal.throwIfAborted();
	const repo = Container.get(ExecutionRepository);
	const where = repo.getFindManyInWorkflowsCondition(workflowIds, {
		status: query.status,
		startedAfter: new Date(period.earliest).toISOString(),
		// The repository includes both endpoints. Each execution belongs to one period only.
		startedBefore: new Date(period.end - 1).toISOString(),
	});
	if (query.mode) where.mode = query.mode;
	const runs = await repo.find({
		where,
		select: ['id', 'workflowId', 'mode', 'status', 'startedAt', 'stoppedAt'],
		take: limits.executions + 1,
	});
	signal.throwIfAborted();
	if (runs.length > limits.executions) {
		throw new OperationError(
			`More than 10,000 executions. Narrow the time range, filter by workflowId, mode or status, or disable comparison. ${overviewGuide}`,
		);
	}
	return trends(runs, query, period);
}
