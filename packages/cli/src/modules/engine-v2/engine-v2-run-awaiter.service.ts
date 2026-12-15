import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import type { LifecycleEvent } from '@n8n/engine';
import { OperationalError, UnexpectedError } from '@n8n/errors';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { withTimeout } from '@n8n/utils/promise/with-timeout';
import type { IWorkflowExecutionDataProcess, TerminalExecutionStatus } from 'n8n-workflow';

import { createExecutionIdV2, type ExecutionIdV2 } from '@/executions/execution-id';
import {
	EngineDataPlaneProxyService,
	EngineV2UnavailableError,
} from '@/services/engine-data-plane-proxy.service';
import { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import { WorkflowRunner } from '@/workflow-runner';

import { EngineV2LifecycleSubscriptions } from './lifecycle-events/engine-lifecycle-event-subscriptions';

const MAX_TIMEOUT_MS = Time.days.toMilliseconds;

/** The data plane client sets no request timeout of its own. */
const CANCEL_TIMEOUT_MS = 5_000;

export type EngineV2RunOutcome =
	| { kind: 'finished'; status: TerminalExecutionStatus }
	| { kind: 'paused' }
	| { kind: 'timeout' }
	| { kind: 'aborted' };

/**
 * `timeoutMs` is required, because the end event can be lost. `onStarted` gets
 * the execution id as soon as the run has started, before the wait.
 */
export type EngineV2RunWaitOptions = {
	timeoutMs: number;
	abortSignal?: AbortSignal;
	onStarted?: (executionId: ExecutionIdV2) => void;
};

const FINISHED_STATUS: Partial<Record<LifecycleEvent['type'], TerminalExecutionStatus>> = {
	'execution:completed': 'success',
	'execution:failed': 'error',
	'execution:cancelled': 'canceled',
};

/**
 * A wait is a pause when a step waits for a request, or when the last deadline
 * is not before the caller stops waiting.
 */
function isPause(
	wait: Extract<LifecycleEvent, { type: 'execution:waiting' }>,
	remainingMs: number,
): boolean {
	if (wait.awaitsRequest) return true;
	if (wait.lastDeadline === undefined) return false;

	// Both times come from the data plane, so the clock of this process does not matter.
	return Date.parse(wait.lastDeadline) - Date.parse(wait.at) >= remainingMs;
}

/**
 * Runs a workflow on engine v2 and waits for its outcome. Use it in a feature
 * that needs the result of a run, such as the Assistant.
 *
 * It starts the run through `WorkflowRunner`, like every other caller, and the
 * runner hands it to {@link EngineV2Dispatcher}. The dispatcher returns when the
 * data plane accepts the run. This service also listens for the lifecycle events
 * before the start, and resolves when the run ends, pauses, times out or aborts.
 */
@Service()
export class EngineV2RunAwaiter {
	constructor(
		private readonly runner: WorkflowRunner,
		private readonly dispatcher: EngineV2Dispatcher,
		private readonly proxy: EngineDataPlaneProxyService,
		private readonly subscriptions: EngineV2LifecycleSubscriptions,
	) {}

	routesToEngineV2(data: IWorkflowExecutionDataProcess): boolean {
		return this.dispatcher.routesToEngineV2(data);
	}

	/**
	 * Starts an engine v2 run and waits until it ends or pauses, the time runs
	 * out, or the signal aborts. The time counts from the moment the run has
	 * started. The run pauses when it waits for a request, or for a deadline that
	 * is not before the timeout. A shorter wait does not end the call.
	 *
	 * It cancels the run only when the start
	 * fails, because the data plane can save the run before the start fails. On
	 * `timeout` or `aborted`, the caller decides what to do with the run. Events
	 * can be lost, so after a `timeout` the caller reads the status from the data
	 * plane. A `paused` run can continue later, so the caller must not treat it
	 * as ended.
	 *
	 * @throws {UnexpectedError} If the run does not go to engine v2, if
	 * `timeoutMs` is more than 24 hours, or if the run starts under another id.
	 * @throws {EngineV2UnavailableError} If the `engine-v2` module is not enabled.
	 * @throws {OperationalError} If it cannot subscribe to the lifecycle events.
	 * @throws The errors of `WorkflowRunner.run` when the run does not start.
	 */
	async runAndWait(
		data: IWorkflowExecutionDataProcess,
		options: EngineV2RunWaitOptions,
	): Promise<{ executionId: ExecutionIdV2; outcome: EngineV2RunOutcome }> {
		if (!this.routesToEngineV2(data)) {
			throw new UnexpectedError('Only a run that goes to engine v2 can be awaited');
		}
		if (options.timeoutMs > MAX_TIMEOUT_MS) {
			throw new UnexpectedError('The wait timeout must not be more than 24 hours', {
				extra: { timeoutMs: options.timeoutMs },
			});
		}
		if (!this.proxy.isAvailable()) throw new EngineV2UnavailableError();

		const executionId = createExecutionIdV2();
		const ended = createDeferredPromise<EngineV2RunOutcome>();
		let deadline: number | undefined;
		const removeListener = await this.subscriptions.listen(executionId, (event) => {
			if (event.type === 'execution:waiting') {
				const remainingMs = deadline === undefined ? options.timeoutMs : deadline - Date.now();
				if (isPause(event, remainingMs)) ended.resolve({ kind: 'paused' });
				return;
			}
			const status = FINISHED_STATUS[event.type];
			if (status !== undefined) ended.resolve({ kind: 'finished', status });
		});
		try {
			const startedId = await this.start(data, executionId);
			if (startedId !== executionId) {
				throw new UnexpectedError('Engine v2 started the run under a different id', {
					extra: { executionId, startedId },
				});
			}

			deadline = Date.now() + options.timeoutMs;
			try {
				options.onStarted?.(executionId);
			} catch {
				// The run has started, so an error in the callback must not end the wait.
			}
			return { executionId, outcome: await waitForEnd(ended.promise, options) };
		} finally {
			removeListener();
		}
	}

	private async start(data: IWorkflowExecutionDataProcess, executionId: ExecutionIdV2) {
		try {
			return await this.runner.run({ ...data, engineV2ExecutionId: executionId });
		} catch (error) {
			try {
				await withTimeout(
					this.proxy.cancelExecution(executionId),
					CANCEL_TIMEOUT_MS,
					() => new OperationalError('Cancelling the engine v2 run timed out'),
				);
			} catch {
				// A failed or slow cancel must not hide the start error.
			}
			throw error;
		}
	}
}

async function waitForEnd(
	ended: Promise<EngineV2RunOutcome>,
	{ timeoutMs, abortSignal }: EngineV2RunWaitOptions,
): Promise<EngineV2RunOutcome> {
	let timer: NodeJS.Timeout | undefined;
	const timedOut = new Promise<EngineV2RunOutcome>((resolve) => {
		timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs).unref();
	});
	let onAbort = () => {};
	const aborted = new Promise<EngineV2RunOutcome>((resolve) => {
		onAbort = () => resolve({ kind: 'aborted' });
		if (abortSignal?.aborted) onAbort();
		else abortSignal?.addEventListener('abort', onAbort, { once: true });
	});

	try {
		// `ended` comes first, so an end or a pause that already arrived wins over a signal that is already aborted.
		return await Promise.race([ended, aborted, timedOut]);
	} finally {
		clearTimeout(timer);
		abortSignal?.removeEventListener('abort', onAbort);
	}
}
