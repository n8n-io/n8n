import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';

import {
	ExecutionNotFoundError,
	type CancelExecutionResult,
	type CancelExecutionService,
	type ExecutionQueryService,
	type ExecutionStatusWithResults,
	type ExecutionView,
	type ExecutionWithStepsView,
	type StepView,
} from '../../execution';
import type {
	CancelExecutionResponse,
	ExecutionSnapshot,
	ExecutionStatusSnapshot,
	StepDetail,
} from '../api.types';
import { fail } from '../error-response';

const ExecutionIdParams = z.object({ id: z.string().uuid() });

/**
 * `strict`, because `z.object` strips an unknown key. A misspelled flag would
 * otherwise answer 200 with no steps, which a caller cannot tell from an
 * execution that ran none.
 */
const GetExecutionQuery = z.object({ includeSteps: z.enum(['true', 'false']).optional() }).strict();

/** The most nodes one status request can ask the results of. */
const MAX_RESULT_NODES = 100;

/**
 * `resultsFor` names nodes by id, once for each node: `?resultsFor=a&resultsFor=b`.
 * A node id is an opaque string, so no separator inside one value is safe.
 * `strict` for the same reason as `GetExecutionQuery`.
 */
const GetExecutionStatusQuery = z
	.object({
		resultsFor: z
			.union([z.string().min(1), z.array(z.string().min(1)).max(MAX_RESULT_NODES)])
			.optional()
			.transform((value) => (value === undefined ? [] : [value].flat())),
	})
	.strict();

const datetimeStringWithOffset = () => z.string().datetime({ offset: true });

const ExecutionStatusSchema = z.enum([
	'queued',
	'running',
	'waiting',
	'completed',
	'failed',
	'cancelled',
]);

/** Which executions a search matches. The search body adds the paging. */
const ExecutionFilterShape = {
	workflowIds: z.union([z.literal('all'), z.array(z.string().min(1)).min(1).max(10_000)]),
	status: z.array(ExecutionStatusSchema).min(1).optional(),
	hostMode: z.string().min(1).max(32).optional(),
	/** Only the executions this one started. */
	parentExecutionId: z.string().uuid().optional(),
	/** `true` for sub-executions only, `false` for top-level executions only. */
	hasParent: z.boolean().optional(),
	createdAfter: datetimeStringWithOffset().optional(),
	createdBefore: datetimeStringWithOffset().optional(),
};

const SearchExecutionsBody = z
	.object({
		...ExecutionFilterShape,
		before: z
			.object({ createdAt: datetimeStringWithOffset(), id: z.string().uuid() })
			.strict()
			.optional(),
		limit: z.number().int().min(1).max(100).default(20),
		includeTotal: z.boolean().optional(),
		/** Same shape the control plane's `ExecutionSummaries.Query` uses. */
		order: z
			.object({ top: ExecutionStatusSchema.optional(), startedAt: z.literal('DESC').optional() })
			.strict()
			.optional(),
	})
	.strict()
	// The cursor only walks its own `(createdAt, id)` order, so a status-first
	// sort would drop the rows that sort after the cursor row. Ask for one or the
	// other.
	.refine((body) => !(body.before && body.order?.top), {
		message: 'before cannot be combined with order.top',
		path: ['before'],
	});

export function createSearchExecutionsHandler(
	executionQuery: ExecutionQueryService,
): RequestHandler {
	return async (req, res) => {
		const parsed = SearchExecutionsBody.safeParse(req.body);
		if (!parsed.success) {
			fail(res, 400, { error: 'invalid_request', details: parsed.error.flatten() });
			return;
		}
		const result = await executionQuery.searchExecutions(parsed.data);
		res.status(200).json(result);
	};
}

/**
 * `strict`, so a paging key is refused rather than stripped: the body names
 * one execution, and a `limit` or `before` would otherwise read as honored.
 */
const FindLatestExecutionBody = z.object(ExecutionFilterShape).strict();

/** The newest match, with its steps, as `GET /:id?includeSteps=true` reports it. */
export function createFindLatestExecutionHandler(
	executionQuery: ExecutionQueryService,
): RequestHandler {
	return async (req, res) => {
		const parsed = FindLatestExecutionBody.safeParse(req.body);
		if (!parsed.success) {
			fail(res, 400, { error: 'invalid_request', details: parsed.error.flatten() });
			return;
		}
		const execution = await executionQuery.findLatestExecutionWithSteps(parsed.data);
		if (!execution) {
			fail(res, 404, { error: 'not_found' });
			return;
		}
		res.status(200).json(toExecutionSnapshot(execution));
	};
}

/** The validated `:id`, or `null` once the 400 has been sent. */
function parseExecutionId(req: Request, res: Response): string | null {
	const parsed = ExecutionIdParams.safeParse(req.params);
	if (parsed.success) return parsed.data.id;
	fail(res, 400, { error: 'invalid_request', details: parsed.error.flatten() });
	return null;
}

export function toExecutionSnapshot(
	record: ExecutionView | ExecutionWithStepsView,
): ExecutionSnapshot {
	return {
		id: record.id,
		workflowId: record.workflowId,
		status: record.status,
		mode: record.mode,
		hostMode: record.hostMode,
		graph: record.graph,
		workflow: record.workflow,
		parent: record.parent,
		errorSource: record.errorSource,
		createdAt: record.createdAt.toISOString(),
		updatedAt: record.updatedAt.toISOString(),
		finishedAt: record.finishedAt?.toISOString() ?? null,
		// Absent unless the request asked for steps, which a caller cannot tell
		// from an execution that ran none.
		...('steps' in record
			? {
					steps: record.steps.map(toStepDetail),
					parentWorkflowId: record.parentWorkflowId,
					subExecutions: record.subExecutions,
				}
			: {}),
	};
}

function toStepDetail(record: StepView): StepDetail {
	return {
		id: record.id,
		nodeId: record.nodeId,
		iteration: record.iteration,
		status: record.status,
		outputs: record.outputs,
		outputSources: record.outputSources,
		error: record.error,
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
	};
}

export function createGetExecutionHandler(executionQuery: ExecutionQueryService): RequestHandler {
	return async (req, res) => {
		const id = parseExecutionId(req, res);
		if (id === null) return;

		const query = GetExecutionQuery.safeParse(req.query);
		if (!query.success) {
			fail(res, 400, { error: 'invalid_request', details: query.error.flatten() });
			return;
		}

		// The steps ride along, to save the caller a second round trip, and are read
		// in the same query so the status cannot predate them.
		let execution: ExecutionView | ExecutionWithStepsView;
		try {
			execution =
				query.data.includeSteps === 'true'
					? await executionQuery.getExecutionWithSteps(id)
					: await executionQuery.getExecution(id);
		} catch (error) {
			if (error instanceof ExecutionNotFoundError) {
				fail(res, 404, { error: 'not_found' });
				return;
			}
			throw error;
		}

		res.status(200).json(toExecutionSnapshot(execution));
	};
}

function toExecutionStatusSnapshot(record: ExecutionStatusWithResults): ExecutionStatusSnapshot {
	return {
		id: record.id,
		workflowId: record.workflowId,
		status: record.status,
		mode: record.mode,
		hostMode: record.hostMode,
		parent: record.parent,
		createdAt: record.createdAt.toISOString(),
		finishedAt: record.finishedAt?.toISOString() ?? null,
		steps: record.steps,
		subExecutions: record.subExecutions,
		...(record.results ? { results: record.results } : {}),
	};
}

export function createGetExecutionStatusHandler(
	executionQuery: ExecutionQueryService,
): RequestHandler {
	return async (req, res) => {
		const id = parseExecutionId(req, res);
		if (id === null) return;

		const query = GetExecutionStatusQuery.safeParse(req.query);
		if (!query.success) {
			fail(res, 400, { error: 'invalid_request', details: query.error.flatten() });
			return;
		}

		let status: ExecutionStatusWithResults;
		try {
			status = await executionQuery.getExecutionStatus(id, query.data.resultsFor);
		} catch (error) {
			if (error instanceof ExecutionNotFoundError) {
				fail(res, 404, { error: 'not_found' });
				return;
			}
			throw error;
		}

		res.status(200).json(toExecutionStatusSnapshot(status));
	};
}

export function createCancelExecutionHandler(
	cancelExecution: CancelExecutionService,
): RequestHandler {
	return async (req, res) => {
		const id = parseExecutionId(req, res);
		if (id === null) return;

		let result: CancelExecutionResult;
		try {
			result = await cancelExecution.cancel(id);
		} catch (error) {
			if (error instanceof ExecutionNotFoundError) {
				fail(res, 404, { error: 'not_found' });
				return;
			}
			throw error;
		}

		// A repeated cancel answers like the first, so a retried request is safe.
		if (result.status !== 'cancelled' || result.finishedAt === null) {
			fail(res, 409, {
				error: 'not_cancellable',
				reason: `The execution has already ${result.status}`,
				details: { status: result.status },
			});
			return;
		}

		const body: CancelExecutionResponse = {
			executionId: id,
			status: result.status,
			finishedAt: result.finishedAt.toISOString(),
		};
		res.status(200).json(body);
	};
}
