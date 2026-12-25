import { AGENT_TURNS_CAPABILITY, type InstanceRegistration } from '@n8n/api-types';
import { InstanceRegistryProxyService } from '@n8n/backend-services';
import type { AgentsConfig } from '@n8n/config';

import type { AgentMainMemory } from '../queue/agent-main-memory.service';
import type { AgentQueueMetricEvent } from '../queue/agent-queue-metrics';
import { AgentTurnGate } from '../queue/agent-turn-gate.service';
import { AgentTurnPlacement, type QueuedTurnKind } from '../queue/agent-turn-placement.service';
import type { AgentTurnQueue } from '../queue/agent-turn-queue.service';
import { testCluster, type TestClusterOptions } from './test-utils/cluster';

function setup({
	cluster = { queue: true },
	runOnWorkers = true,
	workerConcurrency = 30,
	instances = [] as Array<Partial<InstanceRegistration>>,
	registryFails = false,
	mainMaxTurns = 20,
	memoryHigh = false,
	localTurns = 0,
	waitingInQueue = 0,
	queueReady = true,
}: {
	cluster?: TestClusterOptions;
	/** `N8N_AGENTS_RUN_ON_WORKERS` of this process. */
	runOnWorkers?: boolean;
	workerConcurrency?: number;
	instances?: Array<Partial<InstanceRegistration>>;
	registryFails?: boolean;
	mainMaxTurns?: number;
	memoryHigh?: boolean;
	localTurns?: number;
	/** Jobs that wait in the shared agent queue. */
	waitingInQueue?: number;
	queueReady?: boolean;
} = {}) {
	const registry = new InstanceRegistryProxyService();
	const getAllInstances = vi.fn(async () => {
		if (registryFails) throw new Error('Redis unavailable');
		return instances as InstanceRegistration[];
	});
	registry.registerProvider({ getAllInstances, getLocalInstance: () => null });
	const config = { runOnWorkers, workerConcurrency, mainMaxTurns } as AgentsConfig;
	const agentCluster = testCluster(cluster);
	agentCluster.metrics.registerGauges({ localTurns: () => localTurns });
	const events: AgentQueueMetricEvent[] = [];
	agentCluster.metrics.onEvent((event) => events.push(event));
	const turnQueue = {
		isReady: queueReady,
		waitingCount: async () => waitingInQueue,
	} as AgentTurnQueue;
	const memory = { isHigh: () => memoryHigh } as AgentMainMemory;
	const gate = new AgentTurnGate(config, agentCluster.metrics, memory);
	return {
		placement: new AgentTurnPlacement(config, agentCluster, registry, turnQueue, gate),
		gate,
		getAllInstances,
		events,
	};
}

const agentWorker = { instanceType: 'worker' as const, capabilities: [AGENT_TURNS_CAPABILITY] };
const recent = () => new Date();

/** Whether `placement` gives a claim for the message. Releases the claim at once. */
async function mayClaim(
	placement: AgentTurnPlacement,
	kind: QueuedTurnKind,
	queuedAt: Date,
	platform?: string,
	simulation?: { mode?: 'test' | 'live'; testChat?: boolean },
) {
	const claim = await placement.claimQueued(kind, queuedAt, platform, simulation);
	claim?.release();
	return claim !== undefined;
}

describe('AgentTurnPlacement', () => {
	afterEach(() => vi.useRealTimers());

	it('dispatches on a main in queue mode with N8N_AGENTS_RUN_ON_WORKERS', () => {
		expect(setup().placement.dispatchEnabled).toBe(true);
		expect(setup({ cluster: { queue: false } }).placement.dispatchEnabled).toBe(false);
		expect(
			setup({ cluster: { queue: true, instanceType: 'worker' } }).placement.dispatchEnabled,
		).toBe(false);
	});

	describe('with N8N_AGENTS_RUN_ON_WORKERS off', () => {
		const worker = { queue: true, instanceType: 'worker' as const };

		it('does not dispatch, even when a worker advertises agent turns', async () => {
			const { placement, getAllInstances } = setup({
				runOnWorkers: false,
				instances: [agentWorker],
			});
			expect(placement.dispatchEnabled).toBe(false);
			expect(await placement.workersAvailable()).toBe(false);
			expect(await placement.goesToWorker('preview')).toBe(false);
			expect(await mayClaim(placement, 'preview', recent())).toBe(true);
			expect(getAllInstances).not.toHaveBeenCalled();
		});

		it('runs no turns on a worker, so the worker starts no processor', async () => {
			const { placement } = setup({ cluster: worker, runOnWorkers: false });
			expect(placement.runsTurnsOnWorker).toBe(false);
			expect(placement.sendsJobs).toBe(false);
			expect(await mayClaim(placement, 'preview', recent())).toBe(false);
		});
	});

	it('runs turns on a main with the setting while no worker advertises agent turns', async () => {
		const { placement } = setup({ instances: [{ instanceType: 'worker' }] });
		expect(placement.dispatchEnabled).toBe(true);
		expect(await placement.goesToWorker('preview')).toBe(false);
		expect(await mayClaim(placement, 'preview', recent())).toBe(true);
	});

	it('sends turns to workers when the main has the setting and a worker advertises', async () => {
		const { placement } = setup({ instances: [agentWorker] });
		expect(await placement.goesToWorker('preview')).toBe(true);
		expect(await mayClaim(placement, 'preview', recent())).toBe(false);
	});

	it('keeps a preview test chat on the main, even when a worker advertises', async () => {
		const { placement } = setup({ instances: [agentWorker] });
		expect(placement.isWorkerKind('preview', undefined, { mode: 'test' })).toBe(false);
		expect(placement.isWorkerKind('preview', undefined, { testChat: true })).toBe(false);
		expect(await placement.goesToWorker('preview', undefined, { mode: 'test' })).toBe(false);
		expect(await placement.goesToWorker('preview', undefined, { testChat: true })).toBe(false);
		expect(await mayClaim(placement, 'preview', recent())).toBe(false);
		expect(await mayClaim(placement, 'preview', recent(), undefined, { mode: 'test' })).toBe(true);
	});

	it('does not let a worker claim a preview test chat', async () => {
		const { placement } = setup({
			cluster: { queue: true, instanceType: 'worker' },
			instances: [agentWorker],
		});
		expect(await mayClaim(placement, 'preview', recent())).toBe(true);
		expect(await mayClaim(placement, 'preview', recent(), undefined, { testChat: true })).toBe(
			false,
		);
	});

	it('runs turns on a worker in queue mode with the setting, unless its concurrency is 0', () => {
		const worker = { queue: true, instanceType: 'worker' as const };
		expect(setup({ cluster: worker }).placement.runsTurnsOnWorker).toBe(true);
		expect(setup({ cluster: worker, workerConcurrency: 0 }).placement.runsTurnsOnWorker).toBe(
			false,
		);
		expect(
			setup({ cluster: { queue: false, instanceType: 'worker' } }).placement.runsTurnsOnWorker,
		).toBe(false);
		expect(setup().placement.runsTurnsOnWorker).toBe(false);
	});

	it('finds workers only by the agent-turns capability', async () => {
		expect(await setup({ instances: [agentWorker] }).placement.workersAvailable()).toBe(true);
		expect(
			await setup({ instances: [{ instanceType: 'worker' }] }).placement.workersAvailable(),
		).toBe(false);
		expect(
			await setup({
				instances: [{ instanceType: 'main', capabilities: [AGENT_TURNS_CAPABILITY] }],
			}).placement.workersAvailable(),
		).toBe(false);
	});

	it('reads the registry at most once in the check window', async () => {
		vi.useFakeTimers();
		const { placement, getAllInstances } = setup({ instances: [agentWorker] });
		await Promise.all([placement.workersAvailable(), placement.workersAvailable()]);
		await placement.workersAvailable();
		expect(getAllInstances).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(AgentTurnPlacement.WORKER_CHECK_TTL_MS);
		await placement.workersAvailable();
		expect(getAllInstances).toHaveBeenCalledTimes(2);
	});

	it('falls back to running turns on the main when the agent queue is not ready', async () => {
		const { placement, getAllInstances } = setup({
			instances: [agentWorker],
			queueReady: false,
		});
		expect(placement.dispatchEnabled).toBe(true);
		expect(await placement.workersAvailable()).toBe(false);
		expect(await placement.goesToWorker('preview')).toBe(false);
		expect(await mayClaim(placement, 'preview', recent())).toBe(true);
		expect(getAllInstances).not.toHaveBeenCalled();
	});

	it('treats a failed registry read as no workers, so mains run the turn', async () => {
		const { placement } = setup({ registryFails: true });
		expect(await placement.workersAvailable()).toBe(false);
		expect(await mayClaim(placement, 'preview', recent())).toBe(true);
	});

	describe('goesToWorker', () => {
		it('sends worker kinds to workers only when a worker is up', async () => {
			expect(await setup({ instances: [agentWorker] }).placement.goesToWorker('preview')).toBe(
				true,
			);
			expect(await setup().placement.goesToWorker('preview')).toBe(false);
			expect(await setup({ instances: [agentWorker] }).placement.goesToWorker('system')).toBe(
				false,
			);
		});

		it('keeps every kind on the main in regular mode', async () => {
			const { placement } = setup({ cluster: { queue: false }, instances: [agentWorker] });
			expect(await placement.goesToWorker('preview')).toBe(false);
		});
	});

	describe('queueFull', () => {
		it('counts the shared agent queue for turns that go to workers', async () => {
			const { placement, events } = setup({ waitingInQueue: AgentTurnGate.MAX_WAITING });
			expect(await placement.queueFull(true)).toBe(true);
			expect(events).toEqual([{ type: 'turn-rejected', reason: 'queue-full' }]);
		});

		it('allows turns below the waiting limit', async () => {
			const { placement } = setup({ waitingInQueue: AgentTurnGate.MAX_WAITING - 1 });
			expect(await placement.queueFull(true)).toBe(false);
		});

		it('counts the turns that wait on this main for turns that run here', async () => {
			const { placement } = setup({ waitingInQueue: 10_000 });
			expect(await placement.queueFull(false)).toBe(false);
		});
	});

	describe('mayClaim on a main', () => {
		it('leaves worker turns to the workers, however long they waited', async () => {
			const { placement, events } = setup({ instances: [agentWorker] });
			const longAgo = new Date(Date.now() - 10 * 60_000);
			expect(await mayClaim(placement, 'preview', recent())).toBe(false);
			expect(await mayClaim(placement, 'n8n_chat', longAgo)).toBe(false);
			expect(events).toEqual([]);
		});

		it('holds every kind at the turn limit of this main, with or without workers', async () => {
			for (const instances of [[], [agentWorker]]) {
				const { placement, events } = setup({ instances, mainMaxTurns: 3, localTurns: 3 });
				expect(await mayClaim(placement, 'system', recent())).toBe(false);
				expect(await mayClaim(placement, 'integration', recent(), 'discord')).toBe(false);
				expect(events.at(-1)).toEqual({ type: 'turn-held', reason: 'main-at-limit' });
			}
			const { placement } = setup({ mainMaxTurns: 3, localTurns: 3 });
			expect(await mayClaim(placement, 'preview', recent())).toBe(false);
		});

		it('holds the place of a claimed turn on this main until the claim is released', async () => {
			const { placement } = setup({ mainMaxTurns: 1 });
			const first = await placement.claimQueued('preview', recent());
			expect(first).toBeDefined();
			// One message, checked twice: a held message keeps its place, so a newer one would wait.
			const queuedAt = recent();
			expect(await placement.claimQueued('system', queuedAt)).toBeUndefined();
			first?.release();
			expect(await mayClaim(placement, 'system', queuedAt)).toBe(true);
		});

		it('holds a turn when the memory of this main is high', async () => {
			const { placement, events } = setup({ memoryHigh: true, localTurns: 1 });
			expect(await mayClaim(placement, 'preview', recent())).toBe(false);
			expect(events).toEqual([{ type: 'turn-held', reason: 'main-memory-high' }]);
		});

		it('applies the turn limit in regular mode too', async () => {
			const { placement, events } = setup({
				cluster: { queue: false },
				mainMaxTurns: 1,
				localTurns: 1,
			});
			expect(await mayClaim(placement, 'preview', recent())).toBe(false);
			expect(events).toEqual([{ type: 'turn-held', reason: 'main-at-limit' }]);
		});
	});

	describe('mayClaim on a main, by kind', () => {
		it('runs every kind when no agent worker is registered', async () => {
			const { placement } = setup();
			expect(await mayClaim(placement, 'preview', recent())).toBe(true);
		});

		it('keeps system turns and turns of main-only platforms on mains', async () => {
			const { placement } = setup({ instances: [agentWorker] });
			expect(await mayClaim(placement, 'system', recent())).toBe(true);
			expect(await mayClaim(placement, 'integration', recent(), 'discord')).toBe(true);
			expect(await mayClaim(placement, 'integration', recent(), 'whatsapp')).toBe(true);
		});

		it('leaves turns of send-only platforms to workers', async () => {
			const { placement } = setup({ instances: [agentWorker] });
			expect(await mayClaim(placement, 'integration', recent(), 'slack')).toBe(false);
			expect(await mayClaim(placement, 'integration', recent(), 'telegram')).toBe(false);
		});
	});

	describe('mayClaim on a worker', () => {
		const worker = { queue: true, instanceType: 'worker' as const };

		it('claims worker kinds only', async () => {
			const { placement } = setup({ cluster: worker });
			expect(await mayClaim(placement, 'preview', recent())).toBe(true);
			expect(await mayClaim(placement, 'n8n_chat', recent())).toBe(true);
			expect(await mayClaim(placement, 'system', recent())).toBe(false);
			expect(await mayClaim(placement, 'integration', recent())).toBe(false);
			expect(await mayClaim(placement, 'integration', recent(), 'discord')).toBe(false);
		});

		it('claims integration turns of send-only platforms', async () => {
			const { placement } = setup({ cluster: worker });
			for (const platform of ['slack', 'teams', 'telegram', 'linear']) {
				expect(await mayClaim(placement, 'integration', recent(), platform)).toBe(true);
			}
		});

		it('claims nothing with a concurrency of 0', async () => {
			const { placement } = setup({ cluster: worker, workerConcurrency: 0 });
			expect(await mayClaim(placement, 'preview', recent())).toBe(false);
		});
	});
});
