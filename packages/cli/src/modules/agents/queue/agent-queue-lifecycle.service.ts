import { AGENT_TURNS_CAPABILITY } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { InstanceRegistryProxyService } from '@n8n/backend-services';
import { AgentsConfig } from '@n8n/config';
import { HIGHEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';

import { AgentMessageQueueConsumer } from '../agent-message-queue-consumer.service';
import { AgentBackgroundJobService } from '../background/agent-background-job.service';
import { AgentQueueMetrics } from './agent-queue-metrics';
import { runAsAgentTurnJob } from './agent-turn-job-context';
import { AgentWorkerCapacity } from './agent-worker-capacity.service';
import { AgentTurnPlacement } from './agent-turn-placement.service';
import { AgentTurnQueue } from './agent-turn-queue.service';

/**
 * Starts and stops agent queue mode on this process.
 *
 * A main opens the agent queue so that it can send jobs. A worker opens the
 * queue, pulls jobs, and
 * advertises the `agent-turns` capability only once it can take work. On
 * shutdown the worker withdraws the capability first, so mains stop sending
 * it turns while its running turns drain.
 */
@Service()
export class AgentQueueLifecycle {
	private advertised?: string;

	constructor(
		private readonly placement: AgentTurnPlacement,
		private readonly turnQueue: AgentTurnQueue,
		private readonly consumer: AgentMessageQueueConsumer,
		private readonly registry: InstanceRegistryProxyService,
		private readonly agentsConfig: AgentsConfig,
		private readonly logger: Logger,
		private readonly capacity: AgentWorkerCapacity,
		private readonly backgroundJobs: AgentBackgroundJobService,
		private readonly metrics: AgentQueueMetrics,
	) {
		this.logger = this.logger.scoped('agents');
		this.metrics.registerGauges({
			backgroundRuns: () => this.backgroundJobs.localRunCount,
			queueCounts: async () => await this.turnQueue.counts(),
		});
	}

	async startOnMain(): Promise<void> {
		if (!this.placement.dispatchEnabled) return;
		await this.turnQueue.init();
		this.logger.info('This main sends agent turns to workers while a worker can take them.');
	}

	async startOnWorker(): Promise<void> {
		if (!this.placement.runsTurnsOnWorker) return;
		await this.turnQueue.init();
		this.consumer.startOnWorker();
		const concurrency = this.agentsConfig.workerConcurrency;
		// Background sub-agents outlive the job of the turn that started them. Count
		// them too, and stop pulling jobs while they fill this worker.
		// `hold()` logs its own failures and never rejects.
		this.capacity.onHoldChange((hold) => {
			void this.turnQueue.hold(hold);
		});
		this.backgroundJobs.onLocalRunsChange((count) => this.capacity.setBackgroundRuns(count));
		this.capacity.setBackgroundRuns(this.backgroundJobs.localRunCount);
		this.turnQueue.process(concurrency, {
			drain: async ({ threadId }) =>
				await this.counted(async () => await this.consumer.drainForJob(threadId)),
		});
		await this.advertise(AGENT_TURNS_CAPABILITY);
		this.logger.info('This worker runs agent turns', { concurrency });
	}

	/** Leave the registry first, so that no new turns come here during the drain. */
	@OnShutdown(HIGHEST_SHUTDOWN_PRIORITY)
	async stop(): Promise<void> {
		if (!this.advertised) return;
		const capability = this.advertised;
		this.advertised = undefined;
		try {
			await this.registry.withdrawCapability(capability);
		} catch (error) {
			this.logger.warn('Failed to withdraw an agent queue capability', { capability, error });
		}
	}

	private async counted(run: () => Promise<void>): Promise<void> {
		this.capacity.jobStarted();
		try {
			await runAsAgentTurnJob(run);
		} finally {
			this.capacity.jobFinished();
		}
	}

	private async advertise(capability: string): Promise<void> {
		this.advertised = capability;
		try {
			await this.registry.advertiseCapability(capability);
		} catch (error) {
			// The next registry heartbeat writes it.
			this.logger.warn('Failed to advertise an agent queue capability', { capability, error });
		}
	}
}
