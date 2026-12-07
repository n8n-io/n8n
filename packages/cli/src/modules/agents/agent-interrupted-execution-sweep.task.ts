import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';
import { Time } from '@n8n/constants';

import { AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS } from './agent-execution-liveness';
import { AgentInterruptedExecutionSweeper } from './agent-interrupted-execution-sweeper';

/**
 * Marks agent executions that lost their process as interrupted and settles
 * the background job rows and pending results that depended on them.
 */
@SystemTask()
export class AgentInterruptedExecutionSweepTask implements SystemTask {
	readonly name = 'agent-interrupted-execution-sweep';

	// Sweep once per heartbeat, so a dead execution settles soon after its grace ends.
	readonly schedule: SystemTaskSchedule = intervalFromSeconds(
		AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS / Time.seconds.toMilliseconds,
	);

	readonly target = clusterTarget({
		scheduler: { retryOnFailure: true },
		// oxlint-disable-next-line typescript/no-deprecated -- Keep timer scheduling while the durable scheduler is disabled.
		leaderTimer: { runOnTakeover: true },
	});

	constructor(private readonly sweeper: AgentInterruptedExecutionSweeper) {}

	async run(signal: AbortSignal): Promise<void> {
		await this.sweeper.sweep(signal);
	}
}
