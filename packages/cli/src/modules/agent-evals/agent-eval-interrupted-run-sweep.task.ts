import { Logger } from '@n8n/backend-common';
import { InstanceRegistryProxyService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { AgentEvalRunRepository } from '@n8n/db';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';
import { InstanceSettings } from 'n8n-core';

/**
 * With more than one main, ends the eval runs of mains that are gone.
 *
 * A run executes on the main that started it, and it cannot resume. A main
 * sweeps the runs of its own host at startup, but a main that restarts gets a
 * new host id, so its old runs would stay `running`. This task therefore marks
 * as errored each running run whose main is no longer in the instance
 * registry. A main that crashed stays in the registry until its registration
 * expires, so the sweep repeats.
 */
@SystemTask()
export class AgentEvalInterruptedRunSweepTask implements SystemTask {
	/** Longer than the registration TTL of the instance registry (60 s). */
	static readonly INTERVAL_SECONDS = 2 * 60;

	readonly name = 'agent-eval-interrupted-run-sweep';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(
		AgentEvalInterruptedRunSweepTask.INTERVAL_SECONDS,
	);

	readonly target = clusterTarget({
		/** The update only touches runs whose main is gone, so a repeated run ends nothing new. */
		scheduler: { retryOnFailure: true },
		// oxlint-disable-next-line typescript/no-deprecated -- Keep timer scheduling while the durable scheduler is disabled.
		leaderTimer: { runOnTakeover: true },
	});

	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly registry: InstanceRegistryProxyService,
		private readonly runRepository: AgentEvalRunRepository,
	) {
		this.logger = this.logger.scoped('agents');
	}

	/** Mark as errored the running runs of mains that left the instance registry. */
	async run(): Promise<void> {
		// A single main already sweeps every run at startup.
		if (!this.globalConfig.multiMainSetup.enabled) return;
		try {
			const instances = await this.registry.getAllInstances();
			// No main in the registry means it cannot be read, for example
			// without the registry module. Then every run would look orphaned.
			if (!instances.some(({ instanceType }) => instanceType === 'main')) return;
			const live = new Set(instances.map(({ hostId }) => hostId));
			live.add(this.instanceSettings.hostId);
			const result = await this.runRepository.markIncompleteAsErrorExceptInstances([...live]);
			if (result.affected) {
				this.logger.info('Marked eval runs of mains that are gone as interrupted', {
					count: result.affected,
				});
			}
		} catch (error) {
			this.logger.warn('Failed to end the eval runs of mains that are gone', { error });
		}
	}
}
