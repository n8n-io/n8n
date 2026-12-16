import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';

import { AgentClusterService } from './agent-cluster.service';

/** A running agent execution writes its liveness time at this interval. */
export const AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS = 30 * Time.seconds.toMilliseconds;

/** A running execution that missed three heartbeats has lost its process. */
export const AGENT_EXECUTION_LIVENESS_GRACE_MS = 3 * AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS;

/**
 * Grace for a running execution whose owner left the instance registry. The
 * registry drops a process 60 s after its last registry heartbeat. A fresh row
 * heartbeat means the owner still reaches the database, so wait one heartbeat
 * plus margin before the sweeper takes the execution.
 */
export const AGENT_EXECUTION_OWNER_GONE_GRACE_MS = 45 * Time.seconds.toMilliseconds;

/** Tells which running agent executions still have a live process. */
@Service()
export class AgentExecutionLiveness {
	constructor(private readonly cluster: AgentClusterService) {}

	/**
	 * Whether this process is the only one that runs agent executions. In
	 * multi-main and queue mode, other mains or workers can run them.
	 */
	isSingleProcess(): boolean {
		return !this.cluster.shouldRelayAcrossProcesses();
	}

	/**
	 * Running executions with an older liveness time have no live process. In a
	 * single process, an execution from before this process started is dead too.
	 */
	abandonedBefore(): Date {
		const now = Date.now();
		const graceCutoff = now - AGENT_EXECUTION_LIVENESS_GRACE_MS;
		if (!this.isSingleProcess()) return new Date(graceCutoff);
		const processStart = now - process.uptime() * Time.seconds.toMilliseconds;
		return new Date(Math.max(graceCutoff, processStart));
	}

	/**
	 * Like `abandonedBefore`, for an execution whose owner left the instance
	 * registry. The owner cannot heartbeat anymore, so a shorter grace applies.
	 */
	ownerGoneAbandonedBefore(): Date {
		const ownerGoneCutoff = Date.now() - AGENT_EXECUTION_OWNER_GONE_GRACE_MS;
		return new Date(Math.max(ownerGoneCutoff, this.abandonedBefore().getTime()));
	}
}
