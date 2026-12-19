import { AsyncLocalStorage } from 'node:async_hooks';

const agentTurnJob = new AsyncLocalStorage<true>();

/**
 * Run the work of one `agent-turns` job. Every agent turn that starts inside
 * `run`, also the turns of its sub-agents, belongs to the job.
 */
export async function runAsAgentTurnJob<T>(run: () => Promise<T>): Promise<T> {
	return await agentTurnJob.run(true, run);
}

/**
 * Whether the caller runs inside an `agent-turns` job. A worker also runs agent
 * turns inside workflow jobs, and `ScalingService` drains those at shutdown.
 */
export function isInAgentTurnJob(): boolean {
	return agentTurnJob.getStore() === true;
}
