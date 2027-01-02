import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';

import { AgentClusterService } from './agent-cluster.service';
import { AgentExecutionLiveness } from './agent-execution-liveness';
import { AgentExecutionOrchestratorService } from './agent-execution-orchestrator.service';
import { AgentExecutionService } from './agent-execution.service';
import { AgentBackgroundJobService } from './background/agent-background-job.service';
import { AgentWakeService } from './background/agent-wake.service';
import { AgentExecutionRepository } from './repositories/agent-execution.repository';

@Service()
export class AgentInterruptedExecutionSweeper {
	constructor(
		private readonly logger: Logger,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly executionService: AgentExecutionService,
		private readonly backgroundJobService: AgentBackgroundJobService,
		private readonly agentWakeService: AgentWakeService,
		private readonly liveness: AgentExecutionLiveness,
		private readonly cluster: AgentClusterService,
		private readonly orchestrator: AgentExecutionOrchestratorService,
	) {
		this.logger = this.logger.scoped('agents');
	}

	async sweep(signal?: AbortSignal): Promise<void> {
		let running;
		try {
			running = await this.executionRepository.findRunning();
		} catch (error) {
			this.logger.error('Failed to query running agent executions', { error });
			return;
		}

		const staleBefore = this.liveness.abandonedBefore();
		const ownerGoneStaleBefore = this.liveness.ownerGoneAbandonedBefore();
		// Null when the registry answer cannot be trusted. Then only the liveness rule applies.
		const activeOwners = running.some(({ ownerKey }) => ownerKey)
			? await this.cluster.activeInstanceKeys()
			: null;
		for (const execution of running) {
			if (this.stopped(signal, 'finalize')) return;
			try {
				const ownerGone =
					activeOwners !== null && !!execution.ownerKey && !activeOwners.has(execution.ownerKey);
				const cutoff = ownerGone ? ownerGoneStaleBefore : staleBefore;
				if (execution.updatedAt > cutoff) continue;
				// The claim moves the row to this process, so the heartbeat of the
				// previous owner stops matching it.
				if (
					!(await this.executionRepository.claimStaleRunning(
						execution.id,
						cutoff,
						this.cluster.instanceKey,
					))
				)
					continue;
				this.executionService.reattachExecution(execution.id);
				// The resume runs after the sweep moves on, so one long run does not hold the other rows.
				void this.orchestrator.resumeInterruptedExecution(execution).catch((error: unknown) => {
					this.logger.error('Failed to resume an interrupted agent execution', {
						executionId: execution.id,
						threadId: execution.threadId,
						error,
					});
					void this.orchestrator.abandonClaimedExecution(execution);
				});
			} catch (error) {
				this.logger.error('Failed to resume an interrupted agent execution', {
					executionId: execution.id,
					threadId: execution.threadId,
					error,
				});
			}
		}

		// Background job rows use the same cadence. Reconciliation settles the job
		// rows for interrupted child executions, timed-out jobs, and workflow jobs.
		if (this.stopped(signal, 'reconcile')) return;
		try {
			await this.backgroundJobService.reconcile(signal);
		} catch (error) {
			this.logger.error('Failed to reconcile background job rows', { error });
		}

		if (this.stopped(signal, 'drain')) return;
		try {
			await this.agentWakeService.drainUnconsumed();
		} catch (error) {
			this.logger.error('Failed to schedule delivery of pending background job results', { error });
		}
	}

	private stopped(
		signal: AbortSignal | undefined,
		before: 'finalize' | 'reconcile' | 'drain',
	): boolean {
		if (!signal?.aborted) return false;
		this.logger.debug('Stopped the interrupted execution sweep early', { before });
		return true;
	}
}
