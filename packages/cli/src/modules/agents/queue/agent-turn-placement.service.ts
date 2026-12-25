import { AGENT_TURNS_CAPABILITY, type AgentChatMode } from '@n8n/api-types';
import { AgentsConfig } from '@n8n/config';
import { Service } from '@n8n/di';

import { InstanceRegistryProxyService } from '@n8n/backend-services';

import { AgentClusterService } from '../agent-cluster.service';
import type { AgentQueueDispatch } from '../types/agent-queued-message';
import { type AgentTurnClaim, AgentTurnGate } from './agent-turn-gate.service';
import { AgentTurnQueue } from './agent-turn-queue.service';

export type QueuedTurnKind = AgentQueueDispatch['kind'];

/** Preview test chats keep their world on the process that ran the last turn. */
export type TurnSimulationPlacement = {
	mode?: AgentChatMode;
	testChat?: boolean;
};

/** The claim of a turn on a worker. Workers do not use the gate of mains. */
const WORKER_CLAIM: AgentTurnClaim = {
	run: async (fn) => await fn(),
	release: () => {},
};

/**
 * Turn kinds that a worker can run. The rest stay on mains.
 *
 * `integration` turns go to workers only for `WORKER_PLATFORMS`. `system` turns
 * (n8n Assistant) always stay on mains: the Assistant registers its provider,
 * workspace lease and tool closures only on main instances, so a worker cannot
 * build the runtime of a system turn. Preview test chats also stay on mains:
 * workers do not share the simulation world, so a later turn or a Run of held
 * actions on a main would not find it.
 */
const WORKER_KINDS: ReadonlySet<QueuedTurnKind> = new Set(['preview', 'n8n_chat']);

/**
 * Chat platforms whose replies a worker can send over a send-only connection.
 * Discord needs the Gateway connection hook of a main, and WhatsApp keeps its
 * send rate guard for each connection, so their turns stay on mains.
 */
const WORKER_PLATFORMS: ReadonlySet<string> = new Set(['slack', 'teams', 'telegram', 'linear']);

/**
 * Decides where an agent turn runs: on an agent worker, or on this main.
 * Whether this main has room for a turn is the job of `AgentTurnGate`.
 *
 * In queue mode, with the temporary `N8N_AGENTS_RUN_ON_WORKERS` set, mains
 * send worker kinds to workers whenever a worker with the `agent-turns`
 * capability is registered. Only workers with the setting advertise it. When
 * no such worker exists, or this main does not have the setting, the main runs
 * the turn itself, within the limits of the gate. If the setting differs
 * between mains and workers, turns run on mains. They never wait for a worker
 * that will not take them.
 *
 * While an agent worker is registered, a main runs no worker-kind turn: turns
 * wait in the agent queue, and n8n rejects them when they wait too long.
 *
 * Every process still claims through the database, so a wrong guess here can
 * only delay a turn, not run it twice.
 */
@Service()
export class AgentTurnPlacement {
	/** How long a registry read about agent workers stays valid. */
	static readonly WORKER_CHECK_TTL_MS = 5_000;

	private workerCheck?: { at: number; available: boolean };

	private workerCheckInFlight?: Promise<boolean>;

	constructor(
		private readonly agentsConfig: AgentsConfig,
		private readonly cluster: AgentClusterService,
		private readonly registry: InstanceRegistryProxyService,
		private readonly turnQueue: AgentTurnQueue,
		private readonly gate: AgentTurnGate,
	) {}

	/**
	 * True on a main in queue mode with `N8N_AGENTS_RUN_ON_WORKERS`. It sends
	 * turns to agent workers while one is registered.
	 */
	get dispatchEnabled(): boolean {
		return (
			this.cluster.isMain &&
			this.cluster.shouldRelayAcrossProcesses() &&
			this.agentsConfig.runOnWorkers
		);
	}

	/**
	 * True on a worker in queue mode with `N8N_AGENTS_RUN_ON_WORKERS` that runs
	 * agent turns. A worker with `N8N_AGENTS_WORKER_CONCURRENCY=0` runs none.
	 */
	get runsTurnsOnWorker(): boolean {
		return (
			this.cluster.isWorker &&
			this.cluster.shouldRelayAcrossProcesses() &&
			this.agentsConfig.runOnWorkers &&
			this.agentsConfig.workerConcurrency > 0
		);
	}

	/**
	 * True on a process that may send jobs to agent workers: a main that
	 * dispatches, or an agent worker. An agent worker sends the resume of a
	 * workflow tool whose sub-workflow finished on it.
	 */
	get sendsJobs(): boolean {
		return this.dispatchEnabled || this.runsTurnsOnWorker;
	}

	/** `platform` is the chat platform of an `integration` turn. */
	isWorkerKind(
		kind: QueuedTurnKind,
		platform?: string,
		simulation?: TurnSimulationPlacement,
	): boolean {
		if (this.staysOnMainForTestChat(kind, simulation)) return false;
		if (kind === 'integration') return platform !== undefined && WORKER_PLATFORMS.has(platform);
		return WORKER_KINDS.has(kind);
	}

	/**
	 * A test chat keeps its world in the memory of the process that ran the turn.
	 * Mains share that world through Redis. Workers do not, so a test chat stays
	 * on a main.
	 */
	private staysOnMainForTestChat(
		kind: QueuedTurnKind,
		simulation?: TurnSimulationPlacement,
	): boolean {
		return kind === 'preview' && (simulation?.mode === 'test' || simulation?.testChat === true);
	}

	/**
	 * Whether a worker with the `agent-turns` capability is registered and this
	 * process has opened the agent queue to send jobs to it. Reads the registry
	 * at most once each `WORKER_CHECK_TTL_MS`.
	 */
	async workersAvailable(): Promise<boolean> {
		if (!this.sendsJobs || !this.turnQueue.isReady) return false;
		const now = Date.now();
		if (this.workerCheck && now - this.workerCheck.at < AgentTurnPlacement.WORKER_CHECK_TTL_MS) {
			return this.workerCheck.available;
		}
		this.workerCheckInFlight ??= this.readWorkers().finally(() => {
			this.workerCheckInFlight = undefined;
		});
		return await this.workerCheckInFlight;
	}

	/** Whether a queued message of this kind goes to an agent worker now. */
	async goesToWorker(
		kind: QueuedTurnKind,
		platform?: string,
		simulation?: TurnSimulationPlacement,
	): Promise<boolean> {
		return (
			this.dispatchEnabled &&
			this.isWorkerKind(kind, platform, simulation) &&
			(await this.workersAvailable())
		);
	}

	/**
	 * Take a place for a queued message, if this process may run it now.
	 * Returns `undefined` when the message must wait: a main leaves the turns
	 * of agent workers to them, and holds the rest at its own limits (see
	 * `AgentTurnGate.claimQueued`). Call it only after every other check of the
	 * claim passed, and release the claim when the execution started or the
	 * claim failed. A worker runs turns within its job limit, so its claim
	 * holds no place.
	 */
	async claimQueued(
		kind: QueuedTurnKind,
		queuedAt: Date,
		platform?: string,
		simulation?: TurnSimulationPlacement,
	): Promise<AgentTurnClaim | undefined> {
		if (this.cluster.isWorker) {
			return this.runsTurnsOnWorker && this.isWorkerKind(kind, platform, simulation)
				? WORKER_CLAIM
				: undefined;
		}
		if (await this.goesToWorker(kind, platform, simulation)) return undefined;
		return this.gate.claimQueued(queuedAt.getTime());
	}

	/**
	 * Whether too many turns already wait, so n8n must reject a new turn of
	 * this kind. Turns for agent workers count in the shared agent queue, up to
	 * `AgentTurnGate.MAX_WAITING`. Turns for this main count in the gate of
	 * this main, up to the same limit. A true result counts as a rejection, so
	 * call it only right before a reject.
	 */
	async queueFull(toWorker: boolean): Promise<boolean> {
		const waiting = toWorker ? await this.turnQueue.waitingCount() : this.gate.waiting();
		if (waiting < AgentTurnGate.MAX_WAITING) return false;
		this.gate.rejected('queue-full');
		return true;
	}

	/** The `Retry-After` time for a turn that n8n rejects now. */
	async retryAfterSeconds(): Promise<number> {
		if (await this.workersAvailable()) {
			return this.gate.retryAfterSeconds(await this.turnQueue.waitingCount());
		}
		return this.gate.retryAfterSeconds();
	}

	private async readWorkers(): Promise<boolean> {
		let available = false;
		try {
			const instances = await this.registry.getAllInstances();
			available = instances.some(
				({ instanceType, capabilities }) =>
					instanceType === 'worker' && capabilities?.includes(AGENT_TURNS_CAPABILITY) === true,
			);
		} catch {
			// Fall back to running turns on mains when the registry cannot be read.
			available = false;
		}
		this.workerCheck = { at: Date.now(), available };
		return available;
	}
}
