import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

/** A running agent execution writes its liveness time at this interval. */
export const AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS = 30 * Time.seconds.toMilliseconds;

/** A running execution that missed three heartbeats has lost its process. */
export const AGENT_EXECUTION_LIVENESS_GRACE_MS = 3 * AGENT_EXECUTION_HEARTBEAT_INTERVAL_MS;

/** Tells which running agent executions still have a live process. */
@Service()
export class AgentExecutionLiveness {
	constructor(
		private readonly instanceSettings: InstanceSettings,
		private readonly globalConfig: GlobalConfig,
	) {}

	/**
	 * Whether this process is the only one that runs agent executions. In
	 * multi-main and queue mode, other mains or workers can run them.
	 */
	isSingleProcess(): boolean {
		return !this.instanceSettings.isMultiMain && this.globalConfig.executions.mode !== 'queue';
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
}
