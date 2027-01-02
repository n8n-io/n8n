import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';

import { AgentClusterService } from './agent-cluster.service';

/** A running agent execution writes its liveness time at this interval. */
export const AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS = 30 * Time.seconds.toMilliseconds;

/** A running execution that missed three heartbeats has lost its process. */
export const AGENT_EXECUTION_LIVENESS_GRACE_MS = 3 * AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS;

/**
 * A running execution aborts itself when a heartbeat fails and no heartbeat
 * has reached the database for this long ("fail closed"). It is one heartbeat
 * shorter than the liveness grace, so one failed heartbeat is tolerated, and
 * the turn stops before another process can settle its row and start the next
 * turn on the thread.
 */
export const AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS =
	AGENT_EXECUTION_LIVENESS_GRACE_MS - AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS;

/** A heartbeat that has not answered after this long counts as failed. */
export const AGENT_EXECUTION_HEARTBEAT_TIMEOUT_MS = AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS / 3;

/**
 * The latest time, after its last write reached the database, at which a turn
 * that lost the database has aborted itself: the last heartbeat before the
 * limit can take its full timeout to fail.
 */
export const AGENT_EXECUTION_FAIL_CLOSED_DEADLINE_MS =
	AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS + AGENT_EXECUTION_HEARTBEAT_TIMEOUT_MS;

/**
 * Grace for a running execution whose owner left the instance registry. The
 * registry drops a process 60 s after its last registry heartbeat, so the
 * owner is gone or has lost Redis. If it lost the database too, it has
 * aborted itself by `AGENT_EXECUTION_FAIL_CLOSED_DEADLINE_MS`, so this grace
 * waits a little longer than that.
 */
export const AGENT_EXECUTION_OWNER_GONE_GRACE_MS =
	AGENT_EXECUTION_HEARTBEAT_FAILURE_LIMIT_MS + AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS / 2;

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
