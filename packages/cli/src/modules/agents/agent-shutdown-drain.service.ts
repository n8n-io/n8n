import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { HIGHEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { sleep } from '@n8n/utils/sleep';

import { AgentClusterService } from './agent-cluster.service';
import { AgentExecutionService } from './agent-execution.service';
import { AgentBackgroundJobService } from './background/agent-background-job.service';
import { InProcessTurnRunner } from './queue/in-process-turn-runner';
import { AgentWorkerCapacity } from './queue/agent-worker-capacity.service';
import { QueuedTurnRunner } from './queue/queued-turn-runner';

export const BACKGROUND_JOB_SHUTDOWN_ERROR =
	'Background job stopped before it finished, because the n8n process that ran it shut down.';

/**
 * Lets running agent turns and background sub-agents finish when a main
 * shuts down. Work that does not finish in time is marked interrupted or
 * failed, so that no row stays `running` until the sweeper finds it.
 * Workers drain only their `agent-turns` jobs, and leave the turns of
 * workflow jobs to `ScalingService`.
 */
@Service()
export class AgentShutdownDrain {
	/**
	 * Part of the graceful shutdown window that turns can use to finish. The
	 * rest is for the interrupted writes and the shutdown handlers that run after this one.
	 */
	static readonly DRAIN_BUDGET_RATIO = 0.7;

	static readonly POLL_INTERVAL_MS = 250;

	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly executionService: AgentExecutionService,
		private readonly cluster: AgentClusterService,
		private readonly backgroundJobs: AgentBackgroundJobService,
		private readonly inProcessTurns: InProcessTurnRunner,
		private readonly queuedTurns: QueuedTurnRunner,
		private readonly capacity: AgentWorkerCapacity,
	) {
		this.logger = this.logger.scoped('agents');
	}

	private remaining() {
		return {
			turns: this.executionService.localExecutionIds().length,
			// A request turn can run before its execution starts, for example while it loads the agent.
			requestTurns: this.inProcessTurns.runningCount + this.queuedTurns.runningCount,
			backgroundJobs: this.backgroundJobs.localRunCount,
			// Turns that run on a worker while a caller of this process waits for the answer.
			followedTurns: this.queuedTurns.followedCount,
		};
	}

	private get budgetMs() {
		return (
			this.globalConfig.generic.gracefulShutdownTimeout *
			Time.seconds.toMilliseconds *
			AgentShutdownDrain.DRAIN_BUDGET_RATIO
		);
	}

	/** Runs before the default handlers, which close the channels and the registry entry that turns use. */
	@OnShutdown(HIGHEST_SHUTDOWN_PRIORITY)
	async drain(): Promise<void> {
		if (this.cluster.isWorker) {
			await this.drainAgentTurnJobs();
			return;
		}

		// New turns, also the child turns of new background jobs, now fail at once.
		this.executionService.beginShutdown();

		const budgetMs = this.budgetMs;
		const deadline = Date.now() + budgetMs;

		let remaining = this.remaining();
		const busy = () =>
			remaining.turns > 0 ||
			remaining.requestTurns > 0 ||
			remaining.backgroundJobs > 0 ||
			remaining.followedTurns > 0;
		if (busy()) {
			this.logger.info('Waiting for running agent turns to finish before shutdown', {
				...remaining,
				budgetMs,
			});
		}
		while (busy() && Date.now() < deadline) {
			await sleep(Math.min(AgentShutdownDrain.POLL_INTERVAL_MS, deadline - Date.now()));
			remaining = this.remaining();
		}
		if (!busy()) return;

		// Settle the job rows first: the interrupted child turns would otherwise fail
		// them with a less clear error.
		const failedJobs =
			remaining.backgroundJobs > 0
				? await this.backgroundJobs.stopLocalRuns(BACKGROUND_JOB_SHUTDOWN_ERROR)
				: 0;
		const interrupted =
			remaining.turns > 0 ? await this.executionService.interruptLocalExecutions() : 0;
		this.logger.warn('Stopped agent work that did not finish before shutdown', {
			...remaining,
			interrupted,
			failedJobs,
		});
	}

	/**
	 * A worker runs agent turns in two kinds of jobs. `ScalingService` waits for
	 * workflow jobs, and a running workflow job may still need to start a turn,
	 * so the worker neither refuses those turns nor cuts them here. If the
	 * process exits with one still running, the sweeper on the leader interrupts
	 * its row.
	 *
	 * The `agent-turns` jobs are this drain's work. The queue is already paused,
	 * so no new job starts. Wait for the running ones, then interrupt the turns
	 * they started that are still running.
	 */
	private async drainAgentTurnJobs(): Promise<void> {
		const budgetMs = this.budgetMs;
		const deadline = Date.now() + budgetMs;
		const remaining = () => ({
			jobs: this.capacity.activeJobs,
			turns: this.executionService.localExecutionIds({ agentTurnJobsOnly: true }).length,
		});

		let left = remaining();
		const busy = () => left.jobs > 0 || left.turns > 0;
		if (busy()) {
			this.logger.info('Waiting for running agent turn jobs to finish before shutdown', {
				...left,
				budgetMs,
			});
		}
		while (busy() && Date.now() < deadline) {
			await sleep(Math.min(AgentShutdownDrain.POLL_INTERVAL_MS, deadline - Date.now()));
			left = remaining();
		}
		if (!busy()) return;

		const interrupted =
			left.turns > 0
				? await this.executionService.interruptLocalExecutions({ agentTurnJobsOnly: true })
				: 0;
		this.logger.warn('Stopped agent turn jobs that did not finish before shutdown', {
			...left,
			interrupted,
		});
	}
}
