import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod/v3';

import {
	ExecutionNotFoundError,
	type CancelExecutionResult,
	type CancelExecutionService,
	type ExecutionQueryService,
	type ExecutionProgressView,
	type ExecutionView,
	type ExecutionWithStepsView,
	type StepView,
} from '../../execution';
import type {
	CancelExecutionResponse,
	ExecutionProgressSnapshot,
	ExecutionSnapshot,
	StepDetail,
	StepJournalResponse,
} from '../api.types';
import { fail } from '../error-response';

const ExecutionIdParams = z.object({ id: z.string().uuid() });

const StepIdParams = z.object({ id: z.string().uuid(), stepId: z.string().uuid() });

/** A query value of decimal digits only, as a number up to the Postgres `int` maximum. */
const intQueryValue = () =>
	z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().max(2_147_483_647));

/** `strict` for the same reason as `GetExecutionQuery`. */
const GetStepJournalQuery = z
	.object({
		attempt: intQueryValue().pipe(z.number().positive()),
		round: intQueryValue().optional(),
	})
	.strict();

/**
 * `strict`, because `z.object` strips an unknown key. A misspelled flag would
 * otherwise answer 200 with no steps, which a caller cannot tell from an
 * execution that ran none.
 */
const GetExecutionQuery = z.object({ includeSteps: z.enum(['true', 'false']).optional() }).strict();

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
					journal: record.journal,
				}
			: {}),
	};
}

function toStepDetail(record: StepView): StepDetail {
	return {
		id: record.id,
		nodeId: record.nodeId,
		iteration: record.iteration,
		kind: record.kind,
		declaringStepId: record.declaringStepId,
		round: record.round,
		position: record.position,
		actionContext: record.actionContext,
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

/** The validated `:id` and `:stepId`, or `null` once the 400 has been sent. */
function parseStepIds(req: Request, res: Response): { id: string; stepId: string } | null {
	const parsed = StepIdParams.safeParse(req.params);
	if (parsed.success) return parsed.data;
	fail(res, 400, { error: 'invalid_request', details: parsed.error.flatten() });
	return null;
}

/** One step of the execution, as `GET /:id?includeSteps=true` reports it. */
export function createGetStepHandler(executionQuery: ExecutionQueryService): RequestHandler {
	return async (req, res) => {
		const ids = parseStepIds(req, res);
		if (ids === null) return;

		const step = await executionQuery.getStep(ids.id, ids.stepId);
		if (!step) {
			fail(res, 404, { error: 'not_found' });
			return;
		}
		res.status(200).json(toStepDetail(step));
	};
}

/**
 * The journal entries of one step for one attempt, and for one round when the
 * query sets it. An empty list when none match, also for an unknown step.
 */
export function createGetStepJournalHandler(executionQuery: ExecutionQueryService): RequestHandler {
	return async (req, res) => {
		const ids = parseStepIds(req, res);
		if (ids === null) return;

		const query = GetStepJournalQuery.safeParse(req.query);
		if (!query.success) {
			fail(res, 400, { error: 'invalid_request', details: query.error.flatten() });
			return;
		}

		const entries = await executionQuery.getStepJournal(ids.id, ids.stepId, {
			attempt: query.data.attempt,
			...(query.data.round !== undefined ? { round: query.data.round } : {}),
		});
		const body: StepJournalResponse = { entries };
		res.status(200).json(body);
	};
}

function toExecutionProgressSnapshot(record: ExecutionProgressView): ExecutionProgressSnapshot {
	return {
		id: record.id,
		workflowId: record.workflowId,
		status: record.status,
		createdAt: record.createdAt.toISOString(),
		finishedAt: record.finishedAt?.toISOString() ?? null,
		steps: record.steps,
		subExecutions: record.subExecutions,
	};
}

export function createGetExecutionProgressHandler(
	executionQuery: ExecutionQueryService,
): RequestHandler {
	return async (req, res) => {
		const id = parseExecutionId(req, res);
		if (id === null) return;

		let progress: ExecutionProgressView;
		try {
			progress = await executionQuery.getExecutionProgress(id);
		} catch (error) {
			if (error instanceof ExecutionNotFoundError) {
				fail(res, 404, { error: 'not_found' });
				return;
			}
			throw error;
		}

		res.status(200).json(toExecutionProgressSnapshot(progress));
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
