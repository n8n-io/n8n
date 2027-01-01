import type { Logger } from '@n8n/backend-common';
import type { TelemetryProxy } from '@n8n/backend-services';
import { getGlobalState, setGlobalState } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	AgentSimulationGymProvider,
	type AgentSimulationGym,
	type AgentSimulationGymTenant,
} from '../gym/agent-simulation-gym';
import {
	GYM_CALL_TIMEOUT_MS,
	GymSimulationBackend,
	LLM_MOCK_CALL_TIMEOUT_MS,
} from '../gym/gym-simulation-backend';
import { TsAiGym } from '../gym/ts-ai-gym';
import { SimulationBackendRegistry } from '../simulation-backend-registry';
import type {
	OpenWorldInput,
	SimulationBackend,
	SimulationWorld,
} from '../tool-simulation.contracts';
import { simulatorModel } from './simulator-model.fixture';

const GENERAL = 'C01GENERAL1';

const openInput: OpenWorldInput = {
	ownerId: 'user-1',
	model: simulatorModel(),
	testChatId: 'chat-1',
	agent: { agentId: 'agent-1', projectId: 'project-1', name: 'Bot', instructions: '', tools: [] },
	firstMessage: 'Hi',
};

const call = { toolName: 'Slack', nodeType: 'n8n-nodes-base.slack' };

async function post(world: SimulationWorld, text: string) {
	return await world.handleRequest(
		{
			protocol: 'http',
			method: 'POST',
			url: 'https://slack.com/api/chat.postMessage',
			headers: { 'content-type': 'application/json' },
			body: { channel: GENERAL, text },
		},
		{ ...call, actionMode: 'write_hold' },
	);
}

async function history(world: SimulationWorld) {
	const reply = await world.handleRequest(
		{
			protocol: 'http',
			method: 'GET',
			url: `https://slack.com/api/conversations.history?channel=${GENERAL}`,
		},
		call,
	);
	if (reply.outcome !== 'served') throw new Error(`The read was ${reply.outcome}`);
	return (reply.body as { messages: Array<{ text: string }> }).messages.map(({ text }) => text);
}

/** A Gym backend, with the LLM mock only when `fallback` is given. */
function backendOn(
	provider: AgentSimulationGymProvider,
	logger: Logger,
	fallback?: SimulationBackend,
) {
	const registry = new SimulationBackendRegistry();
	if (fallback) registry.register(fallback);
	return new GymSimulationBackend(provider, logger, registry, mock<TelemetryProxy>());
}

let scenarios = 0;

/**
 * An LLM mock that makes a new scenario for each world that it opens. A saved world keeps its
 * scenario, so a restored world answers as the saved world did.
 */
function scenarioMock(): SimulationBackend {
	const worlds = new Map<string, string>();
	const worldOf = (worldId: string, scenario: string): SimulationWorld => {
		worlds.set(worldId, scenario);
		return {
			worldId,
			backend: 'llm-mock',
			handleRequest: async () => ({
				outcome: 'served',
				source: 'made_up',
				status: 200,
				body: { scenario },
			}),
		};
	};
	return {
		id: 'llm-mock',
		describeTools: async () => [],
		openWorld: vi.fn(async () => worldOf(`llm-mock-${++scenarios}`, `scenario-${scenarios}`)),
		saveWorld: async (worldId) => {
			const scenario = worlds.get(worldId);
			return scenario === undefined ? undefined : JSON.stringify({ scenario });
		},
		restoreWorld: async (worldId, saved) =>
			worldOf(worldId, (saved as { scenario: string }).scenario),
	};
}

/** A call that the Gym cannot serve, so the LLM mock answers it. */
async function unknownHost(world: SimulationWorld) {
	return await world.handleRequest(
		{ protocol: 'http', method: 'GET', url: 'https://unknown.example.com/items' },
		{ toolName: 'HTTP Request', nodeType: 'n8n-nodes-base.httpRequest' },
	);
}

/** A Gym backend of one main, on its own TypeScript AI Gym. */
function startMain(fallback?: SimulationBackend) {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const gym = new TsAiGym(logger);
	const provider = new AgentSimulationGymProvider();
	provider.bind(gym);
	return { gym, backend: backendOn(provider, logger, fallback) };
}

describe('saving and restoring a Gym world', () => {
	const mains: Array<ReturnType<typeof startMain>> = [];
	const main = (fallback?: SimulationBackend) => {
		const started = startMain(fallback);
		mains.push(started);
		return started;
	};

	afterAll(async () => {
		for (const { gym } of mains) await gym.shutdown();
	});

	it('puts the simulated calendar in the instance time zone, also after a restore', async () => {
		const calendar = async (world: SimulationWorld, method: string, body?: unknown) => {
			const reply = await world.handleRequest(
				{
					protocol: 'http',
					method,
					url: 'https://www.googleapis.com/calendar/v3/calendars/primary/events',
					headers: { 'content-type': 'application/json' },
					body,
				},
				{ toolName: 'Calendar', nodeType: 'n8n-nodes-base.googleCalendarTool' },
			);
			if (reply.outcome !== 'served') throw new Error(`The call was ${reply.outcome}`);
			return reply.body;
		};
		const zone = getGlobalState().defaultTimezone;
		try {
			setGlobalState({ defaultTimezone: 'America/New_York' });
			const mainA = main();
			const world = await mainA.backend.openWorld(openInput);
			const event = await calendar(world, 'POST', {
				start: { dateTime: '2026-12-15T14:00:00Z', timeZone: 'America/New_York' },
				end: { dateTime: '2026-12-15T15:00:00Z', timeZone: 'America/New_York' },
			});
			const start = { dateTime: '2026-12-15T09:00:00-05:00', timeZone: 'America/New_York' };
			expect(event).toMatchObject({ start });
			const saved = await mainA.backend.saveWorld(world.worldId);

			// A changed setting changes how the time is written, not the moment.
			setGlobalState({ defaultTimezone: 'Europe/Berlin' });
			const restored = await main().backend.restoreWorld(
				world.worldId,
				JSON.parse(saved!),
				openInput,
			);
			expect(await calendar(restored, 'GET')).toMatchObject({
				timeZone: 'Europe/Berlin',
				items: [{ start: { ...start, dateTime: '2026-12-15T15:00:00+01:00' } }],
			});
		} finally {
			setGlobalState({ defaultTimezone: zone });
		}
	});

	it('restores the world of one main on another main, under the same world ID', async () => {
		const [mainA, mainB] = [main(), main()];
		const world = await mainA.backend.openWorld(openInput);
		await post(world, 'saved');
		const saved = await mainA.backend.saveWorld(world.worldId);
		expect(typeof saved).toBe('string');

		const restored = await mainB.backend.restoreWorld(world.worldId, JSON.parse(saved!), openInput);

		expect(restored.worldId).toBe(world.worldId);
		expect(await history(restored)).toEqual(['saved']);
		// The two copies are apart: a write on one main does not reach the other.
		await post(restored, 'only on B');
		expect(await history(world)).toEqual(['saved']);
	});

	it('restores a world on the main that held an older copy, once it closed that copy', async () => {
		const [mainA, mainB] = [main(), main()];
		const world = await mainA.backend.openWorld(openInput);
		await post(world, 'first');
		const onB = await mainB.backend.restoreWorld(
			world.worldId,
			JSON.parse((await mainA.backend.saveWorld(world.worldId))!),
			openInput,
		);
		await post(onB, 'second');
		const newer = JSON.parse((await mainB.backend.saveWorld(world.worldId))!);

		await mainA.backend.closeWorld(world.worldId);
		const back = await mainA.backend.restoreWorld(world.worldId, newer, openInput);

		expect(await history(back)).toEqual(['second', 'first']);
	});

	it('replaces the older copy that this main still holds when it restores a newer world', async () => {
		const [mainA, mainB] = [main(), main()];
		const world = await mainA.backend.openWorld(openInput);
		await post(world, 'first');
		const onB = await mainB.backend.restoreWorld(
			world.worldId,
			JSON.parse((await mainA.backend.saveWorld(world.worldId))!),
			openInput,
		);
		await post(onB, 'second');
		const newer = JSON.parse((await mainB.backend.saveWorld(world.worldId))!);

		const back = await mainA.backend.restoreWorld(world.worldId, newer, openInput);

		expect(await history(back)).toEqual(['second', 'first']);
		// The older copy is closed, so a request that a stale handler sends is not served.
		await expect(post(world, 'stale')).resolves.toMatchObject({
			outcome: 'unavailable',
			detail: 'The test world is closed.',
		});
	});

	it('limits a restored world to the providers of the chat', async () => {
		const [mainA, mainB] = [main(), main()];
		const world = await mainA.backend.openWorld({ ...openInput, providers: ['slack'] });
		const saved = JSON.parse((await mainA.backend.saveWorld(world.worldId))!);

		const restored = await mainB.backend.restoreWorld(world.worldId, saved, {
			...openInput,
			providers: ['linear'],
		});

		await expect(post(restored, 'blocked')).resolves.toMatchObject({ outcome: 'unsupported' });
	});

	it('fails to save a world that is closed', async () => {
		const { backend } = main();
		const world = await backend.openWorld(openInput);
		await backend.closeWorld(world.worldId);

		await expect(backend.saveWorld(world.worldId)).rejects.toThrow('closed');
	});

	it('closes a tenant whose import finishes after the deadline', async () => {
		vi.useFakeTimers();
		try {
			const tenant = mock<AgentSimulationGymTenant>({ id: 'late' });
			let finishImport!: (tenant: AgentSimulationGymTenant) => void;
			const gym = mock<AgentSimulationGym>({
				importTenant: vi.fn(
					async () =>
						await new Promise<AgentSimulationGymTenant>((resolve) => (finishImport = resolve)),
				),
			});
			const provider = new AgentSimulationGymProvider();
			provider.bind(gym);
			const logger = mock<Logger>();
			logger.scoped.mockReturnValue(logger);
			const backend = backendOn(provider, logger);

			const restoring = backend.restoreWorld('late', {}, openInput);
			const failed = expect(restoring).rejects.toThrow('did not answer in time');
			await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS);
			await failed;
			finishImport(tenant);
			await vi.advanceTimersByTimeAsync(0);

			expect(tenant.close).toHaveBeenCalledTimes(1);
			await expect(backend.saveWorld('late')).rejects.toThrow('closed');
		} finally {
			vi.useRealTimers();
		}
	});

	it('restores a world again while an import of it that passed the deadline still runs', async () => {
		vi.useFakeTimers();
		try {
			// Like the TypeScript AI Gym: an import waits for its services, then takes the tenant
			// ID, and fails when a live tenant holds that ID.
			const live = new Set<string>();
			let loadServices!: () => void;
			const servicesLoaded = new Promise<void>((resolve) => (loadServices = resolve));
			const gym = mock<AgentSimulationGym>({
				importTenant: vi.fn(async (id: string) => {
					await servicesLoaded;
					if (live.has(id)) throw new Error(`tenant ${id} already exists`);
					live.add(id);
					return mock<AgentSimulationGymTenant>({
						id,
						close: vi.fn(async () => {
							live.delete(id);
						}),
					});
				}),
			});
			const provider = new AgentSimulationGymProvider();
			provider.bind(gym);
			const logger = mock<Logger>();
			logger.scoped.mockReturnValue(logger);
			const backend = backendOn(provider, logger);

			const first = backend.restoreWorld('world-1', {}, openInput);
			const failed = expect(first).rejects.toThrow('did not answer in time');
			await vi.advanceTimersByTimeAsync(GYM_CALL_TIMEOUT_MS);
			await failed;

			const retry = backend.restoreWorld('world-1', {}, openInput);
			loadServices();

			await expect(retry).resolves.toMatchObject({ worldId: 'world-1' });
			expect(gym.importTenant).toHaveBeenCalledTimes(2);
			expect([...live]).toEqual(['world-1']);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks the LLM mock for a call of a restored world that the Gym cannot serve', async () => {
		const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });
		llmMock.openWorld.mockResolvedValue({
			worldId: 'llm-mock-1',
			backend: 'llm-mock',
			handleRequest: async () => ({
				outcome: 'served',
				source: 'made_up',
				status: 200,
				body: { items: [] },
			}),
		});
		const [mainA, mainB] = [main(), main(llmMock)];
		const world = await mainA.backend.openWorld(openInput);
		const saved = JSON.parse((await mainA.backend.saveWorld(world.worldId))!);
		const turnInput: OpenWorldInput = { ...openInput, firstMessage: 'List the items' };

		const restored = await mainB.backend.restoreWorld(world.worldId, saved, turnInput);
		const reply = await restored.handleRequest(
			{ protocol: 'http', method: 'GET', url: 'https://unknown.example.com/items' },
			{ toolName: 'HTTP Request', nodeType: 'n8n-nodes-base.httpRequest' },
		);

		// The restored world knows the agent and the chat, so the LLM mock answers for it.
		expect(reply).toMatchObject({
			outcome: 'served',
			source: 'made_up',
			fallbackReason: 'gym_unknown_host',
			body: { items: [] },
		});
		expect(llmMock.openWorld).toHaveBeenCalledWith({
			...turnInput,
			signal: expect.any(AbortSignal),
		});
	});

	it('saves a world that only the LLM mock answers, and restores it on another main', async () => {
		const llmMock = () => {
			const backend = mock<SimulationBackend>({ id: 'llm-mock' });
			backend.openWorld.mockResolvedValue({
				worldId: 'llm-mock-1',
				backend: 'llm-mock',
				handleRequest: async () => ({
					outcome: 'served',
					source: 'made_up',
					status: 200,
					body: {},
				}),
			});
			return backend;
		};
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		// No Gym on main A, so the LLM mock answers each call of the world.
		const mainA = backendOn(new AgentSimulationGymProvider(), logger, llmMock());
		const onB = llmMock();
		const mainB = main(onB);
		const world = await mainA.openWorld(openInput);

		const saved = await mainA.saveWorld(world.worldId);
		expect(typeof saved).toBe('string');
		const turnInput: OpenWorldInput = { ...openInput, firstMessage: 'Post a message' };
		const restored = await mainB.backend.restoreWorld(world.worldId, JSON.parse(saved!), turnInput);

		expect(restored.worldId).toBe(world.worldId);
		await expect(post(restored, 'made up')).resolves.toMatchObject({
			outcome: 'served',
			source: 'made_up',
			fallbackReason: 'gym_not_loaded',
		});
		expect(onB.openWorld).toHaveBeenCalledWith(turnInput);
		// The world closes under its own ID.
		await mainB.backend.closeWorld(world.worldId);
		await expect(post(restored, 'closed')).resolves.toMatchObject({
			outcome: 'unavailable',
			detail: 'The test world is closed.',
		});
	});

	it('keeps the scenario of a world that only the LLM mock answers on another main', async () => {
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		// No Gym on main A, so the LLM mock answers each call of the world.
		const mainA = backendOn(new AgentSimulationGymProvider(), logger, scenarioMock());
		const onB = scenarioMock();
		const mainB = main(onB);
		const world = await mainA.openWorld(openInput);
		const turn1 = await unknownHost(world);
		const saved = JSON.parse((await mainA.saveWorld(world.worldId))!);

		const turnInput: OpenWorldInput = { ...openInput, firstMessage: 'List the items' };
		const restored = await mainB.backend.restoreWorld(world.worldId, saved, turnInput);

		expect(turn1).toMatchObject({ outcome: 'served', body: { scenario: expect.any(String) } });
		await expect(unknownHost(restored)).resolves.toMatchObject({
			outcome: 'served',
			fallbackReason: 'gym_not_loaded',
			body: turn1.outcome === 'served' ? turn1.body : {},
		});
		expect(onB.openWorld).not.toHaveBeenCalled();
	});

	it('keeps the scenario of the LLM mock of a Gym world on other mains', async () => {
		const [onA, onB, onC] = [scenarioMock(), scenarioMock(), scenarioMock()];
		const [mainA, mainB, mainC] = [main(onA), main(onB), main(onC)];
		const world = await mainA.backend.openWorld(openInput);
		await post(world, 'saved');
		const turn1 = await unknownHost(world);
		const savedOnA = JSON.parse((await mainA.backend.saveWorld(world.worldId))!);
		const turnInput: OpenWorldInput = { ...openInput, firstMessage: 'List the items' };

		// Main B saves the world again before a call needs the LLM mock.
		const onMainB = await mainB.backend.restoreWorld(world.worldId, savedOnA, turnInput);
		const savedOnB = JSON.parse((await mainB.backend.saveWorld(world.worldId))!);
		const onMainC = await mainC.backend.restoreWorld(world.worldId, savedOnB, turnInput);

		expect(turn1).toMatchObject({ outcome: 'served', body: { scenario: expect.any(String) } });
		expect(await history(onMainC)).toEqual(['saved']);
		await expect(unknownHost(onMainC)).resolves.toMatchObject({
			outcome: 'served',
			fallbackReason: 'gym_unknown_host',
			body: turn1.outcome === 'served' ? turn1.body : {},
		});
		expect(onMainB.worldId).toBe(world.worldId);
		expect(onB.openWorld).not.toHaveBeenCalled();
		expect(onC.openWorld).not.toHaveBeenCalled();
	});

	it('keeps the saved scenario of a restored world when its LLM mock world does not open before the save', async () => {
		const [onA, onC] = [scenarioMock(), scenarioMock()];
		// On main B, the restore of the LLM mock world never ends.
		const restoreWorld = vi.fn(async () => await new Promise<SimulationWorld>(() => {}));
		const onB = mock<SimulationBackend>({ id: 'llm-mock', restoreWorld });
		const [mainA, mainB, mainC] = [main(onA), main(onB), main(onC)];
		const world = await mainA.backend.openWorld(openInput);
		const turn1 = await unknownHost(world);
		const savedOnA = JSON.parse((await mainA.backend.saveWorld(world.worldId))!);
		const onMainB = await mainB.backend.restoreWorld(world.worldId, savedOnA, openInput);

		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		let savedOnB: string | undefined;
		try {
			const timedOut = unknownHost(onMainB);
			await vi.waitFor(() => expect(restoreWorld).toHaveBeenCalled());
			await vi.advanceTimersByTimeAsync(LLM_MOCK_CALL_TIMEOUT_MS);
			await expect(timedOut).resolves.toMatchObject({ outcome: 'unavailable' });

			let saved = false;
			void mainB.backend.saveWorld(world.worldId).then((data) => {
				savedOnB = data;
				saved = true;
			});
			await vi.waitFor(async () => {
				await vi.advanceTimersByTimeAsync(LLM_MOCK_CALL_TIMEOUT_MS);
				expect(saved).toBe(true);
			});
		} finally {
			vi.useRealTimers();
		}
		const onMainC = await mainC.backend.restoreWorld(
			world.worldId,
			JSON.parse(savedOnB!),
			openInput,
		);

		await expect(unknownHost(onMainC)).resolves.toMatchObject({
			outcome: 'served',
			body: turn1.outcome === 'served' ? turn1.body : {},
		});
		expect(onC.openWorld).not.toHaveBeenCalled();
	});

	it('keeps the scenario of a newer world when the LLM mock world of an older copy opens late', async () => {
		const onA = scenarioMock();
		// The LLM mock on main B keeps each scenario under the world ID that it gets, as the real
		// LLM mock does. The first restore ends only when the test lets it, and it writes its
		// scenario when it ends.
		const scenariosOnB = new Map<string, string>();
		let endFirstRestore = () => {};
		const firstRestoreEnds = new Promise<void>((resolve) => {
			endFirstRestore = resolve;
		});
		let restores = 0;
		const restoreWorld = vi.fn(
			async (worldId: string, saved: unknown): Promise<SimulationWorld> => {
				const { scenario } = saved as { scenario: string };
				if (++restores === 1) await firstRestoreEnds;
				scenariosOnB.set(worldId, scenario);
				return {
					worldId,
					backend: 'llm-mock',
					handleRequest: async () => ({
						outcome: 'served',
						source: 'made_up',
						status: 200,
						body: { scenario },
					}),
				};
			},
		);
		const closeOnB = vi.fn(async (worldId: string) => {
			scenariosOnB.delete(worldId);
		});
		const onB: SimulationBackend = {
			id: 'llm-mock',
			describeTools: async () => [],
			openWorld: vi.fn(),
			saveWorld: async (worldId) => {
				const scenario = scenariosOnB.get(worldId);
				return scenario === undefined ? undefined : JSON.stringify({ scenario });
			},
			restoreWorld,
			closeWorld: closeOnB,
		};
		const [mainA, mainB] = [main(onA), main(onB)];
		const world = await mainA.backend.openWorld(openInput);
		await unknownHost(world);
		const savedOnA = JSON.parse((await mainA.backend.saveWorld(world.worldId))!);

		// Main B holds an older copy. Its LLM mock world does not open before the turn ends.
		const older = await mainB.backend.restoreWorld(world.worldId, savedOnA, openInput);
		const lateCall = unknownHost(older);
		await vi.waitFor(() => expect(restoreWorld).toHaveBeenCalledTimes(1));
		// Another main saved a newer world. Main B drops its older copy and restores the newer one.
		await mainB.backend.closeWorld(world.worldId);
		const newer = await mainB.backend.restoreWorld(
			world.worldId,
			{ ...savedOnA, mock: { scenario: 'newer' } },
			openInput,
		);
		await expect(unknownHost(newer)).resolves.toMatchObject({
			outcome: 'served',
			body: { scenario: 'newer' },
		});

		// The LLM mock world of the older copy opens now. Its close runs before the next timer.
		endFirstRestore();
		await lateCall;
		await new Promise((resolve) => setTimeout(resolve, 0));

		const savedOnB = JSON.parse((await mainB.backend.saveWorld(world.worldId))!);
		expect(savedOnB.mock).toEqual({ scenario: 'newer' });
		// The LLM mock world of the older copy is closed all the same.
		expect(closeOnB).toHaveBeenCalledTimes(1);
		expect([...scenariosOnB.values()]).toEqual(['newer']);
	});

	it('restores a world that only the LLM mock answers from a save without its scenario', async () => {
		const onB = scenarioMock();
		const mainB = main(onB);
		const turnInput: OpenWorldInput = { ...openInput, firstMessage: 'List the items' };

		// A main before the scenario was saved saved only this marker.
		const restored = await mainB.backend.restoreWorld(
			'llm-mock-old',
			{ format: 'n8n-llm-mock-only-world' },
			turnInput,
		);

		expect(restored.worldId).toBe('llm-mock-old');
		await expect(unknownHost(restored)).resolves.toMatchObject({
			outcome: 'served',
			fallbackReason: 'gym_not_loaded',
		});
		expect(onB.openWorld).toHaveBeenCalledWith(turnInput);
	});

	it('cannot restore a world that only the LLM mock answers on a main without the LLM mock', async () => {
		const llmMock = mock<SimulationBackend>({ id: 'llm-mock' });
		llmMock.openWorld.mockResolvedValue({
			worldId: 'llm-mock-1',
			backend: 'llm-mock',
			handleRequest: async () => ({ outcome: 'served', source: 'made_up', status: 200, body: {} }),
		});
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		const mainA = backendOn(new AgentSimulationGymProvider(), logger, llmMock);
		const world = await mainA.openWorld(openInput);
		const saved = JSON.parse((await mainA.saveWorld(world.worldId))!);

		await expect(main().backend.restoreWorld(world.worldId, saved, openInput)).rejects.toThrow(
			'cannot restore',
		);
	});

	it('cannot save or restore with a Gym that has no export and import', async () => {
		const tenant = mock<AgentSimulationGymTenant>({ id: 'tenant-1', export: undefined });
		const gym = mock<AgentSimulationGym>({ importTenant: undefined });
		gym.openTenant.mockResolvedValue(tenant);
		const provider = new AgentSimulationGymProvider();
		provider.bind(gym);
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		const backend = backendOn(provider, logger);
		const world = await backend.openWorld(openInput);

		await expect(backend.saveWorld(world.worldId)).resolves.toBeUndefined();
		await expect(backend.restoreWorld('tenant-1', {}, openInput)).rejects.toThrow('cannot restore');
	});
});
