import type { ExecutionProgressResponse } from '@n8n/api-types';
import { toWorkflowSnapshot, type WorkflowRunDocument } from '@n8n/backend-services';
import type { IExecutionBase, IExecutionResponse } from '@n8n/db';
import { Service } from '@n8n/di';
import type {
	ExecutionListItem,
	ExecutionSnapshot,
	ExecutionStatus,
	FindLatestExecutionRequest,
	SearchExecutionsRequest,
	SearchExecutionsResponse,
} from '@n8n/engine';
import type {
	ExecutionStatus as ExecutionStatusV1,
	IRunExecutionData,
	WorkflowExecuteMode,
	ExecutionSummary,
	Workflow,
} from 'n8n-workflow';
import { ManualExecutionCancelledError, TimeoutExecutionCancelledError } from 'n8n-workflow';
import { UnexpectedError, UserError } from '@n8n/errors';
import type { ExecutionLinks } from '@n8n/node-engine-compatibility';

import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';

import { resolveV2Statuses, toModeFilter, toV1Mode, toV1Status } from './engine-v2-mapping';
import type { ExecutionPosition } from './execution-cursor';
import type { ExecutionIdV2 } from './execution-id';

/**
 * Workflow visibility scope for engine v2. Marks which workflows can be
 * returned by the search.
 */
export type V2Scope = 'all' | ReadonlyArray<Workflow['id']>;

/** The ids of the workflows a caller may read, or a check of one workflow. */
type WorkflowAccess = string[] | ((workflowId: string) => Promise<boolean>);

/** The subset of a range query the data plane search actually understands. */
export interface EngineV2SearchQuery {
	/** A v1 status filter; resolved internally to the v2 statuses that map onto it. */
	status?: ExecutionStatusV1[];
	mode?: WorkflowExecuteMode;
	startedAfter?: string;
	startedBefore?: string;
	/** The DP source position to resume from, independent of the control plane's own cursor. */
	before?: ExecutionPosition;
	limit: number;
	order?: {
		top?: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
		startedAt?: 'DESC';
	};
}

/** A latest-execution read takes the search filter, but no paging: it names one execution. */
export type EngineV2LatestQuery = Pick<
	EngineV2SearchQuery,
	'status' | 'mode' | 'startedAfter' | 'startedBefore'
>;

/**
 * The most workflow IDs one data plane search takes. A wider scope throws for
 * now; splitting it across several searches can come later.
 */
const MAX_SCOPE_SIZE = 10_000;

/** The most executions one data plane search returns. */
const MAX_SEARCH_LIMIT = 100;

/**
 * Reads an engine v2 execution. The data plane is its only store:
 * the workflow comes from the copy captured when the run started, so an edit
 * after the run does not change what the execution reports.
 */
@Service()
export class EngineV2ExecutionReader {
	constructor(private readonly dataPlane: EngineDataPlaneProxyService) {}

	async findMany(
		query: EngineV2SearchQuery,
		scope: V2Scope,
		options: { includeTotal?: boolean } = {},
	) {
		const { includeTotal = false } = options;
		if (scope !== 'all' && !scope.length) return this.empty();

		const status = resolveV2Statuses(query.status);
		// A filter that matches no v2 status can only return nothing.
		if (status?.length === 0) return this.empty();

		const request = this.buildSearchRequest(
			query,
			this.searchableScope(scope),
			status,
			includeTotal,
		);
		const items: ExecutionListItem[] = [];
		let total: number | undefined;
		let nextCursor: SearchExecutionsResponse['nextCursor'] = null;

		// One search returns at most `MAX_SEARCH_LIMIT` executions, so a larger page takes
		// more searches. The data plane refuses a cursor together with a status-first
		// order, so that order gets one search.
		do {
			const page = await this.dataPlane.searchExecutions({
				...request,
				before: nextCursor ?? request.before,
				limit: Math.min(query.limit - items.length, MAX_SEARCH_LIMIT),
				// The first search already counts every match.
				includeTotal: includeTotal && total === undefined,
			});
			items.push(...page.items);
			total ??= page.total ?? 0;
			nextCursor = page.nextCursor;
		} while (nextCursor && items.length < query.limit && !query.order?.top);

		return {
			items: items.map((item) => this.toExecutionSummary(item)),
			total,
			hasMore: nextCursor !== null,
		};
	}

	private empty() {
		return { items: [], hasMore: false, total: 0 };
	}

	/**
	 * The newest execution matching `query` within `scope`, with its run data,
	 * or `undefined` when none matches. One data plane round trip: the scope is
	 * the access check, so no second read is needed to authorize the result.
	 */
	async findLatest(
		query: EngineV2LatestQuery,
		scope: V2Scope,
	): Promise<IExecutionResponse | undefined> {
		if (scope !== 'all' && !scope.length) return undefined;

		const status = resolveV2Statuses(query.status);
		if (status?.length === 0) return undefined;

		const snapshot = await this.dataPlane.findLatestExecution(
			this.buildFilter(query, this.searchableScope(scope), status),
		);
		if (!snapshot) return undefined;

		return await this.fromSnapshot(snapshot);
	}

	/** The deduplicated scope, or a user-facing error when one search cannot hold it. */
	private searchableScope(scope: V2Scope): V2Scope {
		if (scope === 'all') return scope;

		const ids = [...new Set(scope)];
		if (ids.length > MAX_SCOPE_SIZE) {
			throw new UserError(
				`Cannot search executions across more than ${MAX_SCOPE_SIZE} workflows. Filter by project or workflow.`,
			);
		}

		return ids;
	}

	private buildSearchRequest(
		query: EngineV2SearchQuery,
		scope: V2Scope,
		status: ExecutionStatus[] | undefined,
		includeTotal: boolean,
	): SearchExecutionsRequest {
		return {
			...this.buildFilter(query, scope, status),
			before: query.before ? { createdAt: query.before.timestamp, id: query.before.id } : undefined,
			limit: query.limit,
			includeTotal,
			order: query.order,
		};
	}

	private buildFilter(
		query: EngineV2LatestQuery,
		scope: V2Scope,
		status: ExecutionStatus[] | undefined,
	): FindLatestExecutionRequest {
		return {
			workflowIds: scope,
			status,
			...toModeFilter(query.mode),
			createdAfter: query.startedAfter ? new Date(query.startedAfter).toISOString() : undefined,
			createdBefore: query.startedBefore ? new Date(query.startedBefore).toISOString() : undefined,
		};
	}

	private toExecutionSummary(item: ExecutionListItem): ExecutionSummary {
		return {
			id: item.id,
			workflowId: item.workflowId,
			status: toV1Status(item.status),
			mode: toV1Mode(item),
			// oxlint-disable-next-line typescript/no-deprecated -- Preserve the v1 execution response format.
			finished: item.status === 'completed',
			createdAt: new Date(item.createdAt),
			startedAt: new Date(item.createdAt),
			stoppedAt: item.finishedAt ? new Date(item.finishedAt) : undefined,
			annotation: { tags: [] },
		};
	}

	/** Read identity without steps. The caller must check workflow access. */
	async findReference(
		executionId: ExecutionIdV2,
	): Promise<{ id: string; workflowId: string } | undefined> {
		const snapshot = await this.dataPlane.getExecution(executionId, {
			includeSteps: false,
		});
		if (!snapshot) return undefined;
		if (snapshot.id !== executionId) {
			throw new UnexpectedError('The execution response does not match the requested execution.');
		}
		return { id: snapshot.id, workflowId: snapshot.workflowId };
	}

	/**
	 * `undefined` for absent and for inaccessible alike, so neither reveals the
	 * other.
	 *
	 * `access` is the `workflow:read` check: the ids of the workflows the caller
	 * may read, or a check of the execution's one workflow. Pass the check when a
	 * list of every shared workflow id costs more.
	 *
	 * The steps are the run data, so `includeData` decides both.
	 */
	async findOne(
		executionId: ExecutionIdV2,
		access: WorkflowAccess,
		options?: { includeData?: true },
	): Promise<IExecutionResponse | undefined>;
	async findOne(
		executionId: ExecutionIdV2,
		access: WorkflowAccess,
		options: { includeData: false },
	): Promise<IExecutionBase | undefined>;
	async findOne(
		executionId: ExecutionIdV2,
		access: WorkflowAccess,
		options?: { includeData?: boolean },
	): Promise<IExecutionResponse | IExecutionBase | undefined>;
	async findOne(
		executionId: ExecutionIdV2,
		access: WorkflowAccess,
		{ includeData = true }: { includeData?: boolean } = {},
	): Promise<IExecutionResponse | IExecutionBase | undefined> {
		// TODO(CAT-4235): mirror this metadata on the control plane, so we can
		// authorize before reading.
		const snapshot = await this.dataPlane.getExecution(executionId, {
			includeSteps: includeData,
		});
		if (!snapshot) return undefined;

		const canRead = Array.isArray(access)
			? access.includes(snapshot.workflowId)
			: await access(snapshot.workflowId);
		if (!canRead) return undefined;

		if (includeData) {
			return await this.fromSnapshot(snapshot);
		}

		// Checked in both modes, so a metadata read and a data read agree on
		// whether the execution exists.
		if (!asWorkflowSnapshot(snapshot.workflow)) return undefined;

		return this.toExecutionBase(snapshot);
	}

	/**
	 * Where the execution and its nodes stand: a light read with no workflow and
	 * no data of a node. `undefined` for absent and for inaccessible alike, so
	 * neither reveals the other.
	 *
	 * @param workflowIds The workflows of which the caller may read the executions.
	 */
	async findProgress(
		executionId: ExecutionIdV2,
		workflowIds: string[],
	): Promise<ExecutionProgressResponse | undefined> {
		// TODO(CAT-4235): mirror this metadata on the control plane, so we can
		// authorize before reading.
		const snapshot = await this.dataPlane.getExecutionProgress(executionId);
		if (!snapshot) return undefined;
		if (!workflowIds.includes(snapshot.workflowId)) return undefined;

		// Lazily imported: a top-level import would pull `@n8n/engine` into every
		// n8n process, including ones with the module off.
		const { toV1RunsByNodeId } = await import('@n8n/node-engine-compatibility');

		return {
			id: snapshot.id,
			workflowId: snapshot.workflowId,
			status: toV1Status(snapshot.status),
			runsByNodeId: toV1RunsByNodeId(snapshot),
		};
	}

	/**
	 * The v1 shape of a snapshot that the caller already holds, or `undefined`
	 * when the run's document lacks what the v1 paths read. It checks no workflow
	 * access, so the caller must authorize the read.
	 */
	async fromSnapshot(snapshot: ExecutionSnapshot): Promise<IExecutionResponse | undefined> {
		const workflow = asWorkflowSnapshot(snapshot.workflow);
		if (!workflow) return undefined;

		// Lazily imported: a top-level import would pull `@n8n/engine` into every
		// n8n process, including ones with the module off.
		const { toV1RunExecutionData } = await import('@n8n/node-engine-compatibility');

		return this.toExecutionResponse(
			snapshot,
			workflow,
			withCancellationError(
				snapshot,
				toV1RunExecutionData(snapshot.graph, snapshot.steps ?? [], {
					pinData: workflow.pinData,
					links: toExecutionLinks(snapshot),
					journal: snapshot.journal ?? [],
				}),
			),
		);
	}

	private toExecutionBase(snapshot: ExecutionSnapshot): IExecutionBase {
		// No real run timing yet (CET-304), so both come from the row.
		const startedAt = new Date(snapshot.createdAt);

		return {
			id: snapshot.id,
			workflowId: snapshot.workflowId,
			mode: toV1Mode(snapshot),
			status: toV1Status(snapshot.status),
			// oxlint-disable-next-line typescript/no-deprecated -- Preserve the v1 execution response format.
			finished: snapshot.status === 'completed',
			createdAt: startedAt,
			startedAt,
			stoppedAt: snapshot.finishedAt ? new Date(snapshot.finishedAt) : undefined,
			storedAt: 'db',
		};
	}

	private toExecutionResponse(
		snapshot: ExecutionSnapshot,
		workflow: WorkflowRunDocument,
		data: IRunExecutionData,
	): IExecutionResponse {
		return {
			...this.toExecutionBase(snapshot),
			data,
			// The same projection the v1 path reports, so the editor sees one shape.
			// The cast: the declared type overstates what either path returns.
			workflowData: toWorkflowSnapshot(workflow) as IExecutionResponse['workflowData'],
			// The data plane stores neither.
			customData: {},
			annotation: { tags: [] },
		};
	}
}

/**
 * The document is opaque to the data plane, so its shape is only promised by
 * whoever started the run. `nodes` is the one field the read path cannot do
 * without — redaction walks it unguarded — so a document without it reads as no
 * execution at all rather than as a 500.
 */
export function asWorkflowSnapshot(document: unknown): WorkflowRunDocument | undefined {
	if (typeof document !== 'object' || document === null) return undefined;
	if (!Array.isArray((document as { nodes?: unknown }).nodes)) return undefined;

	return document as unknown as WorkflowRunDocument;
}

/**
 * v1 records why a cancelled run ended as its run error, and the editor shows
 * it. Engine v2 stores no reason: an execution that ended at or after its
 * deadline timed out, any other was cancelled on request.
 */
export function withCancellationError(
	snapshot: Pick<ExecutionSnapshot, 'id' | 'status' | 'finishedAt' | 'deadline'>,
	data: IRunExecutionData,
): IRunExecutionData {
	if (snapshot.status !== 'cancelled') return data;
	const { deadline, finishedAt } = snapshot;
	const timedOut =
		deadline !== null && finishedAt !== null && Date.parse(finishedAt) >= Date.parse(deadline);
	data.resultData.error = timedOut
		? new TimeoutExecutionCancelledError(snapshot.id)
		: new ManualExecutionCancelledError(snapshot.id);
	return data;
}

/**
 * The links the editor offers, from what the snapshot reports. An error
 * execution links to the failed execution as its parent, as v1 does. A row has
 * a parent link or an error link, never both.
 */
function toExecutionLinks({
	parent,
	parentWorkflowId,
	errorSource,
	subExecutions = [],
}: ExecutionSnapshot): ExecutionLinks {
	return {
		parent:
			parent && parentWorkflowId
				? { executionId: parent.executionId, workflowId: parentWorkflowId }
				: (errorSource ?? undefined),
		subExecutions,
	};
}
