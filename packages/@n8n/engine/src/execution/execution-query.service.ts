import type {
	ExecutionViewStore,
	ExecutionView,
	ExecutionWithStepsView,
	ExecutionListFilter,
	ExecutionListQuery,
	ExecutionStatusView,
	StepResultsView,
	StepStatusView,
} from './execution-view-store';
import type { StepStatus } from './execution.types';

/** A step in one of these statuses has its result, and the result does not change. */
const STATUSES_WITH_A_RESULT: ReadonlySet<StepStatus> = new Set(['completed', 'failed']);

/** The status of an execution, with the results it was asked for and that exist. */
export interface ExecutionStatusWithResults extends ExecutionStatusView {
	/** Absent when no step that the request names has a result yet. */
	results?: StepResultsView;
}

/** The last pass of each node in `nodeIds`. A node that has no step is left out. */
function lastStepOfEachNode(steps: StepStatusView[], nodeIds: readonly string[]): StepStatusView[] {
	const asked = new Set(nodeIds);
	const lastByNodeId = new Map<string, StepStatusView>();
	for (const step of steps) {
		if (!asked.has(step.nodeId)) continue;
		const seen = lastByNodeId.get(step.nodeId);
		if (seen === undefined || step.iteration > seen.iteration) lastByNodeId.set(step.nodeId, step);
	}
	return [...lastByNodeId.values()];
}

/**
 * Read path for executions and their steps: the seam between the HTTP layer
 * and the store for read-side concerns (pagination, projection, ...) that
 * don't belong in either.
 */
export class ExecutionQueryService {
	constructor(private readonly viewStore: ExecutionViewStore) {}

	/**
	 * Lists executions matching `query`, one page at a time. Fetches one extra
	 * row over the requested limit, so the last in-page row's own cursor can be
	 * reported as `nextCursor` without a second query.
	 */
	async searchExecutions(query: ExecutionListQuery) {
		const { limit } = query;
		const [rows, total] = await Promise.all([
			this.viewStore.listExecutionViews({ ...query, limit: limit + 1 }),
			query.includeTotal ? this.viewStore.countExecutionViews(query) : undefined,
		]);
		const items = rows.slice(0, limit);
		const last = items.at(-1);
		return {
			items,
			nextCursor: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null,
			...(total !== undefined ? { total } : {}),
		};
	}

	/** @throws {ExecutionNotFoundError} if absent. */
	async getExecution(id: string): Promise<ExecutionView> {
		return await this.viewStore.loadExecutionView(id);
	}

	/**
	 * The execution and every step of it, oldest first. One query, so a settle
	 * between two reads cannot report a status that predates the steps.
	 *
	 * @throws {ExecutionNotFoundError} if absent.
	 */
	async getExecutionWithSteps(id: string): Promise<ExecutionWithStepsView> {
		return await this.viewStore.loadExecutionWithStepsView(id);
	}

	/**
	 * The newest execution matching `filter` and every step of it, or
	 * `undefined` when none matches. One query, so a caller that wants the
	 * latest run's data does not list first and read second.
	 */
	async findLatestExecutionWithSteps(
		filter: ExecutionListFilter,
	): Promise<ExecutionWithStepsView | undefined> {
		return await this.viewStore.loadLatestExecutionWithStepsView(filter);
	}

	/**
	 * The status of the execution and of every step of it, without what the
	 * steps produced.
	 *
	 * For each node in `resultsForNodeIds`, the result of its last pass comes
	 * along, if that pass has one. A second read loads the results, and only
	 * when there is one to load: a caller that polls pays for payload only when
	 * a step it waits for has settled. The second read cannot disagree with the
	 * first, because the result of a settled step does not change.
	 *
	 * @throws {ExecutionNotFoundError} if absent.
	 */
	async getExecutionStatus(
		id: string,
		resultsForNodeIds: readonly string[] = [],
	): Promise<ExecutionStatusWithResults> {
		const status = await this.viewStore.loadExecutionStatusView(id);

		const stepIds = lastStepOfEachNode(status.steps, resultsForNodeIds)
			.filter((step) => STATUSES_WITH_A_RESULT.has(step.status))
			.map((step) => step.id);
		if (stepIds.length === 0) return status;

		return { ...status, results: await this.viewStore.loadStepResultsView(id, stepIds) };
	}
}
