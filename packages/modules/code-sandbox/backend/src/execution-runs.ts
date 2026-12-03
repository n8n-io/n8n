import { Service } from '@n8n/di';
import { LruCache } from '@n8n/utils/lru-cache';
import type { IRunExecutionData, WorkflowExecuteMode } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import {
	buildRunScopeKey,
	buildSingleUseScopeKey,
	executionScopePrefix,
	type ScopeKey,
} from './scope-key';

const MAX_EXECUTIONS = 1_000;

/**
 * The runs of the executions that use this process. A run is the start of an execution, or one
 * resume after a wait. Each run has its own scope, so the end of a run cannot close the scope
 * of a later run of the same execution.
 * A task finds its run by its `runExecutionData` first, and by its execution id when no run
 * started with that object. The second lookup holds at most `MAX_EXECUTIONS` executions.
 */
@Service()
export class ExecutionRuns {
	private readonly currentRunIds = new LruCache<string, string>(MAX_EXECUTIONS);

	private readonly runIdsByData = new WeakMap<IRunExecutionData, string>();

	/**
	 * Starts a new run of the execution. The next tasks of the execution get the scope of this run.
	 * `runExecutionData` identifies the run when it ends.
	 */
	startRun(
		executionId: string,
		mode: WorkflowExecuteMode,
		runExecutionData?: IRunExecutionData,
	): void {
		const runId = this.startCurrentRun(executionId, mode);
		if (runExecutionData) {
			this.runIdsByData.set(runExecutionData, runId);
		}
	}

	/**
	 * Returns the scope key of the run that started with `runExecutionData`, else of the current
	 * run of the execution, and starts a run when the execution has none.
	 * A task without an execution gets a new single-use key.
	 */
	scopeKeyOfTask(
		executionId: string | undefined,
		mode: WorkflowExecuteMode,
		runExecutionData: IRunExecutionData,
	): ScopeKey {
		if (!executionId) return buildSingleUseScopeKey();

		const runId =
			this.runIdsByData.get(runExecutionData) ??
			this.currentRunIds.get(executionScopePrefix(executionId, mode)) ??
			this.startCurrentRun(executionId, mode);

		return buildRunScopeKey(executionId, mode, runId);
	}

	/**
	 * Ends the run that started with `runExecutionData` and returns its scope key.
	 * Returns undefined when no run of this process started with `runExecutionData`.
	 */
	endRun(
		executionId: string,
		mode: WorkflowExecuteMode,
		runExecutionData: IRunExecutionData,
	): ScopeKey | undefined {
		const runId = this.runIdsByData.get(runExecutionData);
		if (runId === undefined) return undefined;

		const execution = executionScopePrefix(executionId, mode);
		// A later run can be the current run already, and it must stay
		if (this.currentRunIds.get(execution) === runId) {
			this.currentRunIds.delete(execution);
		}
		return buildRunScopeKey(executionId, mode, runId);
	}

	/** Ends all runs of the execution and returns the start of their scope keys. */
	endExecution(executionId: string, mode: WorkflowExecuteMode): string {
		const execution = executionScopePrefix(executionId, mode);
		this.currentRunIds.delete(execution);
		return execution;
	}

	private startCurrentRun(executionId: string, mode: WorkflowExecuteMode) {
		const runId = randomUUID();
		this.currentRunIds.set(executionScopePrefix(executionId, mode), runId);
		return runId;
	}
}
