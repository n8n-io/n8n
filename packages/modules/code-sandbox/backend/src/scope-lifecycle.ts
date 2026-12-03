import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import {
	HIGHEST_SHUTDOWN_PRIORITY,
	OnLifecycleEvent,
	OnShutdown,
	type WorkflowExecuteAfterContext,
	type WorkflowExecuteBeforeContext,
	type WorkflowExecuteResumeContext,
} from '@n8n/decorators';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { withTimeout } from '@n8n/utils/promise/with-timeout';
import type { IRun } from 'n8n-workflow';

import { ExecutionRuns } from './execution-runs';
import { ScopeClient } from './scope-client';
import type { ScopeKey } from './scope-key';

/** The share of the graceful shutdown window that running tasks get to finish. */
const SHUTDOWN_TASK_WAIT_RATIO = 0.8;
/** The share of the graceful shutdown window that the close of the open scopes gets. */
const SHUTDOWN_CLOSE_RATIO = 0.1;
const MAX_SHUTDOWN_CLOSE_MS = 2 * Time.seconds.toMilliseconds;

class TimeLimitReachedError extends OperationalError {
	constructor() {
		super('The time limit was reached');
	}
}

/** Returns true when `work` settles within `limitMs`. `work` continues after the limit. */
async function settlesWithin(work: Promise<void>, limitMs: number): Promise<boolean> {
	try {
		await withTimeout(work, limitMs, () => new TimeLimitReachedError());
		return true;
	} catch (error) {
		if (error instanceof TimeLimitReachedError) {
			return false;
		}
		throw error;
	}
}

/** Returns true when the run stopped at a wait, so a later run can resume the execution. */
function wentToWaiting({ status, waitTill }: IRun) {
	return status === 'waiting' || Boolean(waitTill);
}

/** Closes `execution` scopes when n8n has no more tasks to run in them. */
@Service()
export class ScopeLifecycle {
	/** Unset until the shutdown starts. */
	private shutdownClose: Promise<void> | undefined;

	/** The time when the running tasks get no more time to finish. Zero until the shutdown starts. */
	private taskWaitEndsAt = 0;

	/**
	 * The time when the shutdown waits for no more close. It is the time of the last close,
	 * so the waits end before the shutdown window does. Zero until the shutdown starts.
	 */
	private closeWaitEndsAt = 0;

	constructor(
		private readonly scopeClient: ScopeClient,
		private readonly executionRuns: ExecutionRuns,
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
	) {}

	/** Starts a run of the execution, so its tasks do not use the scope of the run before it. */
	@OnLifecycleEvent('workflowExecuteBefore')
	startExecutionRun({ executionId, mode, executionData }: WorkflowExecuteBeforeContext) {
		this.executionRuns.startRun(executionId, mode, executionData);
	}

	/** Starts a run of the execution that resumes after a wait. */
	@OnLifecycleEvent('workflowExecuteResume')
	startResumedRun({ executionId, mode, executionData }: WorkflowExecuteResumeContext) {
		this.executionRuns.startRun(executionId, mode, executionData);
	}

	/**
	 * Closes the scope of a run that went to waiting, or all scopes of an execution that ended.
	 * Does not wait for the close, so a slow delete does not delay the end of the execution.
	 * During the shutdown it waits within the close limit, because the process can exit when
	 * the last execution ends.
	 */
	@OnLifecycleEvent('workflowExecuteAfter')
	async closeExecutionScope(context: WorkflowExecuteAfterContext) {
		const close = this.closeScopesAtRunEnd(context);
		if (this.shutdownClose) {
			await this.warnIfNotClosedWithinLimit(close);
		}
	}

	/**
	 * A late end of a waiting run must not close the scope of the resumed run. An ended execution
	 * has no later run, and an end after a failure can carry other run data than the run used.
	 */
	private async closeScopesAtRunEnd({ executionId, mode, runData }: WorkflowExecuteAfterContext) {
		if (wentToWaiting(runData)) {
			await this.closeRunScope(this.executionRuns.endRun(executionId, mode, runData.data));
		} else {
			await this.scopeClient.closeScopesWithPrefix(
				this.executionRuns.endExecution(executionId, mode),
			);
		}
	}

	/**
	 * Starts the close of the open scopes at the start of the shutdown, and does not wait for it.
	 * Other shutdown handlers can wait for queued jobs until the process exits, so a later start
	 * can miss the close.
	 */
	@OnShutdown(HIGHEST_SHUTDOWN_PRIORITY)
	startShutdownClose() {
		this.taskWaitEndsAt = performance.now() + this.taskWaitLimitMs();
		this.closeWaitEndsAt = performance.now() + this.lastCloseDelayMs();
		this.shutdownClose = this.closeOpenScopesAfterTaskWait();
		this.scheduleLastClose();
	}

	/**
	 * Waits for the close that the shutdown started. Then closes the scopes that opened after it,
	 * and waits for the closes that the execution ends started.
	 */
	@OnShutdown()
	async waitForShutdownClose() {
		await this.shutdownClose;
		await this.closeOpenScopesAfterTaskWait();
	}

	/**
	 * Running tasks get the rest of their wait time to finish first, because a close stops them.
	 * The wait time counts from the start of the shutdown.
	 */
	private async closeOpenScopesAfterTaskWait() {
		await settlesWithin(this.scopeClient.waitForRunningTasks(), this.remainingTaskWaitMs());
		await this.closeOpenScopesWithinLimit();
	}

	private async closeOpenScopesWithinLimit() {
		await this.warnIfNotClosedWithinLimit(this.scopeClient.closeOpenScopes());
	}

	private async warnIfNotClosedWithinLimit(close: Promise<void>) {
		const closed = await settlesWithin(close, this.remainingCloseWaitMs());
		if (!closed) {
			this.logger.warn('Failed to close the open code sandbox scopes within the time limit');
		}
	}

	/** A run that this process did not start has no scope in this process. */
	private async closeRunScope(scopeKey: ScopeKey | undefined) {
		if (scopeKey) {
			await this.scopeClient.closeScope(scopeKey);
		}
	}

	/**
	 * Refuses new tasks and closes the open scopes when only the time for a close is left in
	 * the shutdown window. An execution that still runs at shutdown can start a task at any
	 * time, and the process can exit before that execution ends.
	 */
	private scheduleLastClose() {
		setTimeout(() => {
			void this.scopeClient.closeForShutdown();
		}, this.lastCloseDelayMs()).unref();
	}

	private shutdownWindowMs() {
		return this.globalConfig.generic.gracefulShutdownTimeout * Time.seconds.toMilliseconds;
	}

	private taskWaitLimitMs() {
		return Math.round(this.shutdownWindowMs() * SHUTDOWN_TASK_WAIT_RATIO);
	}

	private remainingTaskWaitMs() {
		return Math.max(0, this.taskWaitEndsAt - performance.now());
	}

	/** The last close starts when only the time for a close is left in the shutdown window. */
	private lastCloseDelayMs() {
		return this.shutdownWindowMs() - this.closeLimitMs();
	}

	/** The wait time of one close, cut at the time when the shutdown waits for no more close. */
	private remainingCloseWaitMs() {
		return Math.max(0, Math.min(this.closeLimitMs(), this.closeWaitEndsAt - performance.now()));
	}

	private closeLimitMs() {
		return Math.min(
			MAX_SHUTDOWN_CLOSE_MS,
			Math.round(this.shutdownWindowMs() * SHUTDOWN_CLOSE_RATIO),
		);
	}
}
