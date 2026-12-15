import { Service } from '@n8n/di';
import type {
	ExecutionMetadataEntry,
	ExecutionProgressSnapshot,
	ExecutionSnapshot,
	ExecutionStatus,
	FindLatestExecutionRequest,
	MetadataValueCount,
	ResolveStepRequest,
	ResolveStepResponse,
	ResumeLocateRequest,
	ResumeTargetResponse,
	StartExecutionRequest,
	StartExecutionResult,
	SearchExecutionsRequest,
	SearchExecutionsResponse,
} from '@n8n/engine';
import { OperationalError, UserError } from '@n8n/errors';

import type { ExecutionIdV2 } from '@/executions/execution-id';

/** The engine refused the workflow before it saved an execution for it. */
export class EngineRejectedWorkflowError extends UserError {}

export class EngineV2UnavailableError extends UserError {
	constructor() {
		super('Engine v2 is not available. Enable the `engine-v2` module with N8N_ENABLED_MODULES.');
	}
}

/** The engine did not admit the run, and saved no execution for it. */
export class EngineDidNotAdmitError extends OperationalError {}

/**
 * Whether a failed start guarantees that the engine saved no execution. Any
 * other failure, such as a server error or a lost response, can come after the
 * save, so a run can exist under the requested id.
 */
export const isStartRefusedBeforeSave = (error: unknown): boolean =>
	error instanceof EngineRejectedWorkflowError || error instanceof EngineDidNotAdmitError;

/**
 * Outcome of the cancellation request. `cancelled: false` carries the status
 * the execution had already ended with.
 */
export type CancelExecutionOutcome =
	| { cancelled: true; finishedAt: Date }
	| { cancelled: false; status: ExecutionStatus };

/**
 * The data plane's answer to a resume request. Returned, not thrown: each
 * caller maps the status to its own answer.
 */
export type ResumeOutcome<T> =
	| { ok: true; value: T }
	| { ok: false; status: number; error: string };

/**
 * Starts, reads, resumes, and cancels executions on the engine v2 data plane.
 *
 * The control plane always reaches the engine over HTTP, even when the engine
 * runs in the same process, so this stays a network-shaped contract.
 */
export interface EngineDataPlaneProvider {
	/** One page of the executions that match `request`. */
	searchExecutions(request: SearchExecutionsRequest): Promise<SearchExecutionsResponse>;

	/**
	 * The newest execution matching `request`, with its steps, in one round trip.
	 * `undefined` when none matches.
	 */
	findLatestExecution(request: FindLatestExecutionRequest): Promise<ExecutionSnapshot | undefined>;

	/**
	 * Throws {@link EngineRejectedWorkflowError} or {@link EngineDidNotAdmitError}
	 * only when the engine saved no execution.
	 */
	startExecution(request: StartExecutionRequest): Promise<StartExecutionResult>;

	/**
	 * `undefined` when the data plane holds no execution under that id.
	 *
	 * @param options.includeSteps Also report the steps, on the same round trip.
	 */
	getExecution(
		id: ExecutionIdV2,
		options?: { includeSteps?: boolean },
	): Promise<ExecutionSnapshot | undefined>;

	/**
	 * Fetches the status of the execution, and the status and the timing of
	 * each step. It returns no graph, no workflow and no step output.
	 * `undefined` when the data plane holds no execution under that id.
	 */
	getExecutionProgress(id: ExecutionIdV2): Promise<ExecutionProgressSnapshot | undefined>;

	/** `undefined` when the data plane holds no execution under that id. */
	cancelExecution(id: ExecutionIdV2): Promise<CancelExecutionOutcome | undefined>;

	/**
	 * Replaces all host metadata values of each named key. Keys that `values`
	 * does not name keep their values. The data plane keeps the execution out of
	 * pruning while it has host metadata.
	 *
	 * @returns all host metadata of the execution after the write, or `undefined`
	 * when the data plane holds no execution under that id.
	 */
	replaceHostMetadata(
		id: ExecutionIdV2,
		values: Record<string, string[]>,
	): Promise<ExecutionMetadataEntry[] | undefined>;

	/** The host metadata of the given executions. */
	findHostMetadata(ids: ExecutionIdV2[]): Promise<ExecutionMetadataEntry[]>;

	/** Removes one host value from every execution. Returns the number of executions that had it. */
	deleteHostMetadataValue(key: string, value: string): Promise<number>;

	/** For each value of a host key, the number of executions that have it. */
	countHostMetadataValues(key: string): Promise<MetadataValueCount[]>;

	/**
	 * Phase one of a resume request: the execution's snapshot with its steps,
	 * and the one step that accepts the request, or `null` when none does. The
	 * data plane verifies the token; this plane forwards it unread.
	 */
	locateResume(request: ResumeLocateRequest): Promise<ResumeOutcome<ResumeTargetResponse>>;

	/** Phase two: ends the wait of one step with the output of the node's resume method. */
	resolveStep(
		stepId: string,
		request: ResolveStepRequest,
	): Promise<ResumeOutcome<ResolveStepResponse>>;

	/**
	 * The step id that an engine v2 approval callback names, or `undefined` for
	 * any other reference. Does not verify the callback: `locateResume` does.
	 */
	readApprovalCallback(reference: string): string | undefined;
}

/**
 * Seam between the control plane and the `engine-v2` module.
 *
 * The module registers itself here on init. Without the module enabled there is
 * no provider, and calling into the engine throws rather than degrading silently:
 * a dropped execution would be worse than a loud failure.
 */
@Service()
export class EngineDataPlaneProxyService implements EngineDataPlaneProvider {
	private provider: EngineDataPlaneProvider | null = null;

	registerProvider(provider: EngineDataPlaneProvider): void {
		this.provider = provider;
	}

	/** Whether the `engine-v2` module is enabled and has registered itself. */
	isAvailable(): boolean {
		return this.provider !== null;
	}

	async searchExecutions(request: SearchExecutionsRequest): Promise<SearchExecutionsResponse> {
		if (!this.provider) return { items: [], nextCursor: null, total: 0 };
		return await this.provider.searchExecutions(request);
	}

	async findLatestExecution(
		request: FindLatestExecutionRequest,
	): Promise<ExecutionSnapshot | undefined> {
		if (!this.provider) return undefined;
		return await this.provider.findLatestExecution(request);
	}

	async startExecution(request: StartExecutionRequest): Promise<StartExecutionResult> {
		if (!this.provider) {
			throw new EngineV2UnavailableError();
		}

		return await this.provider.startExecution(request);
	}

	/** No provider means no v2 execution can exist, so this is a miss, not an error. */
	async getExecution(
		id: ExecutionIdV2,
		options?: { includeSteps?: boolean },
	): Promise<ExecutionSnapshot | undefined> {
		if (!this.provider) return undefined;

		return await this.provider.getExecution(id, options);
	}

	/** As `getExecution`: no provider, no v2 execution to report on. */
	async getExecutionProgress(id: ExecutionIdV2): Promise<ExecutionProgressSnapshot | undefined> {
		if (!this.provider) return undefined;

		return await this.provider.getExecutionProgress(id);
	}

	/** As `getExecution`: no provider, no v2 execution to cancel. */
	async cancelExecution(id: ExecutionIdV2): Promise<CancelExecutionOutcome | undefined> {
		if (!this.provider) return undefined;

		return await this.provider.cancelExecution(id);
	}

	/** As `getExecution`: no provider, no v2 execution to annotate. */
	async replaceHostMetadata(
		id: ExecutionIdV2,
		values: Record<string, string[]>,
	): Promise<ExecutionMetadataEntry[] | undefined> {
		if (!this.provider) return undefined;

		return await this.provider.replaceHostMetadata(id, values);
	}

	/** No provider, no v2 execution with metadata. */
	async findHostMetadata(ids: ExecutionIdV2[]): Promise<ExecutionMetadataEntry[]> {
		if (!this.provider || ids.length === 0) return [];

		return await this.provider.findHostMetadata(ids);
	}

	/** No provider, no v2 execution with metadata. */
	async deleteHostMetadataValue(key: string, value: string): Promise<number> {
		if (!this.provider) return 0;

		return await this.provider.deleteHostMetadataValue(key, value);
	}

	/** No provider, no v2 execution with metadata. */
	async countHostMetadataValues(key: string): Promise<MetadataValueCount[]> {
		if (!this.provider) return [];

		return await this.provider.countHostMetadataValues(key);
	}

	/** As `getExecution`: no provider, no v2 execution that could wait. */
	async locateResume(request: ResumeLocateRequest): Promise<ResumeOutcome<ResumeTargetResponse>> {
		if (!this.provider) return { ok: false, status: 404, error: 'not_found' };

		return await this.provider.locateResume(request);
	}

	/** As `getExecution`: no provider, no v2 execution that could wait. */
	async resolveStep(
		stepId: string,
		request: ResolveStepRequest,
	): Promise<ResumeOutcome<ResolveStepResponse>> {
		if (!this.provider) return { ok: false, status: 404, error: 'not_found' };

		return await this.provider.resolveStep(stepId, request);
	}

	/** No provider, no engine v2 callback. */
	readApprovalCallback(reference: string): string | undefined {
		return this.provider?.readApprovalCallback(reference);
	}
}
