import { Logger } from '@n8n/backend-common';
import { OnPubSubEvent } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import { ManualExecutionCancelledError } from 'n8n-workflow';

import { ActiveExecutions } from '@/active-executions';

import { JobProcessor } from './job-processor';
import { Publisher } from '@n8n/backend-services';

/**
 * Cross-process stop protocol for in-memory executions in queue mode.
 *
 * The main broadcasts a `stop-execution` command and whichever worker runs that execution
 * cancels it. A top-level execution is a Bull job that the worker tracks in `JobProcessor`. A
 * subworkflow execution runs inline in the parent's worker process and has no Bull job, so the
 * worker finds it in its own `ActiveExecutions` instead.
 *
 * The `abort-job` job event also stops a top-level execution, but only the process that
 * enqueued the job holds the handle to send it. The broadcast is what reaches the worker when
 * the stop request arrives at another main, at a main restarted after the enqueue, or for a job
 * enqueued by a webhook process.
 *
 * Some runs stay on the main that starts them, also in queue mode (see `runsOnQueueWorker`). The
 * other mains handle the broadcast too, so a stop request at any main reaches these runs.
 */
@Service()
export class ExecutionStopService {
	constructor(
		private readonly logger: Logger,
		private readonly instanceSettings: InstanceSettings,
		private readonly publisher: Publisher,
		private readonly activeExecutions: ActiveExecutions,
		private readonly jobProcessor: JobProcessor,
	) {
		this.logger = this.logger.scoped('scaling');
	}

	/**
	 * Broadcast a request to stop an execution to all workers. Workers that are not running the
	 * execution ignore it. The main calls this for every stop in queue mode, because it may not
	 * hold the Bull job handle for the execution.
	 */
	async requestStop(executionId: string) {
		if (this.instanceSettings.instanceType !== 'main') return;

		await this.publisher.publishCommand({
			command: 'stop-execution',
			payload: { executionId },
		});
	}

	@OnPubSubEvent('stop-execution', { instanceType: 'worker' })
	handleStopExecution({ executionId }: { executionId: string }) {
		if (this.jobProcessor.stopJobByExecutionId(executionId)) return;

		if (!this.activeExecutions.has(executionId)) return;

		this.logger.debug('Stopping execution on worker after stop-execution command', {
			executionId,
		});

		this.activeExecutions.stopExecution(
			executionId,
			new ManualExecutionCancelledError(executionId),
		);
	}

	/** Stop a run that this main runs in process. A worker stops an enqueued run. */
	@OnPubSubEvent('stop-execution', { instanceType: 'main' })
	handleStopExecutionOnMain({ executionId }: { executionId: string }) {
		if (!this.activeExecutions.has(executionId)) return;

		if (this.activeExecutions.getExecutionOrFail(executionId).isQueueJob) return;

		this.logger.debug('Stopping execution on main after stop-execution command', {
			executionId,
		});

		this.activeExecutions.stopExecution(
			executionId,
			new ManualExecutionCancelledError(executionId),
		);
	}
}
