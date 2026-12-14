import type { GymAdmin } from '../gym-admin';
import { HttpRunRegistry, type HttpRunConfig as HttpRunRegistryConfig } from '../http-runs';
import { GMAIL_PROFILE } from '../http-profiles';
import type { HydrationModel } from '../hydration-llm';
import type { PlanHydratorDeps } from '../plan-hydrator';
import { ReplayRecording, ReplayStore } from '../replay-store';
import { SeededEntities } from '../seeded-entities';
import { RunRegistry } from '../runs';
import { LINEAR_PROFILE } from '../services';
import { loadVendorKnowledge } from '../vendor-knowledge';

const hydratorDeps: PlanHydratorDeps[] = [];

// The registries build the hydrator. Keep its deps, to call the hook that they set.
vi.mock('../plan-hydrator', async (importOriginal) => {
	const original = await importOriginal<typeof import('../plan-hydrator')>();
	return {
		...original,
		PlanHydrator: class {
			constructor(deps: PlanHydratorDeps) {
				hydratorDeps.push(deps);
			}

			async hydrate() {}
		},
	};
});

vi.mock('../mcp-upstream', () => ({
	createMcpCaller: vi.fn(() => ({
		listTools: async () => [],
		callTool: async () => ({ content: [] }),
	})),
}));

const model: HydrationModel = { resolve: async () => ({}) as never };

const gymMocks = () => ({
	createTenant: vi.fn(async (..._a: unknown[]) => undefined),
	seed: vi.fn(async (..._a: unknown[]) => ({})),
	issueMcpCredential: vi.fn(async () => 'gym-token'),
	tenantExists: vi.fn(async () => true),
	tenantEpoch: vi.fn(() => 0),
	deleteTenant: vi.fn(async () => undefined),
	forgetTenant: vi.fn(),
});

const admin = () => gymMocks() as unknown as GymAdmin;

const team = { ref: 'team:LHO', id: 'team-1', key: 'LHO' };
const teamOverlay = { world_version: 1, native: { linear: { teams: [team] } } };
const listedProject = {
	world_version: 1,
	native: { linear: { projects: [{ ref: 'project:p', id: 'p-1' }] } },
};

// A recording of two reads: a detail read, then a list read.
const twoReads = () => {
	const recording = new ReplayRecording();
	recording.record('get_team {}', teamOverlay);
	recording.record('list_projects {}', listedProject, true);
	return recording;
};

describe('recording of the overlays of a run', () => {
	beforeEach(() => {
		hydratorDeps.length = 0;
	});

	describe('MCP runs', () => {
		const registryFor = (replay?: ReplayStore) =>
			new RunRegistry({
				profile: LINEAR_PROFILE,
				admin: admin(),
				upstreamMcpUrl: 'https://mcp.linear.app/mcp',
				gymMcpUrl: 'http://127.0.0.1:8080/mcp',
				replay,
			});

		it('stores the overlay under the run id when a recording started', async () => {
			const replay = new ReplayStore();
			const recording = replay.startRecording('agent-1-chat-1');
			await registryFor(replay).getOrCreate('agent-1-chat-1', 'token', model);

			hydratorDeps[0].record?.('get_issue {"id":"A"}', { n: 1 }, false);

			expect(recording.overlays()).toEqual([{ n: 1 }]);
			expect(recording.has('get_issue {"id":"A"}')).toBe(true);
		});

		it('records for a recording that started after the run was made', async () => {
			const replay = new ReplayStore();
			await registryFor(replay).getOrCreate('agent-1-chat-1', 'token', model);
			const recording = replay.startRecording('agent-1-chat-1');

			hydratorDeps[0].record?.('k', { n: 1 }, false);

			expect(recording.overlays()).toEqual([{ n: 1 }]);
		});

		it('records nothing for another run, or when no recording started', async () => {
			const replay = new ReplayStore();
			const other = replay.startRecording('agent-2-chat-2');
			await registryFor(replay).getOrCreate('agent-1-chat-1', 'token', model);

			expect(() => hydratorDeps[0].record?.('k', { n: 1 }, false)).not.toThrow();

			expect(other.overlays()).toEqual([]);
		});

		it('works without a store', async () => {
			await registryFor().getOrCreate('agent-1-chat-1', 'token', model);

			expect(() => hydratorDeps[0].record?.('k', { n: 1 }, false)).not.toThrow();
		});
	});

	describe('node HTTP runs', () => {
		const registryFor = (replay?: ReplayStore) =>
			new HttpRunRegistry({
				profile: GMAIL_PROFILE,
				vendor: loadVendorKnowledge('gmail'),
				admin: admin(),
				gymUrl: 'http://127.0.0.1:8083',
				replay,
			});

		it('stores the overlay under the run id when a recording started', async () => {
			const replay = new ReplayStore();
			const recording = replay.startRecording('agent-1-chat-1');
			await registryFor(replay).getOrCreate('agent-1-chat-1', model);

			hydratorDeps[0].record?.('read_get_object {"path":"/x"}', { n: 1 }, false);

			expect(recording.overlays()).toEqual([{ n: 1 }]);
		});

		it('records for a recording that started after the run was made', async () => {
			const replay = new ReplayStore();
			await registryFor(replay).getOrCreate('agent-1-chat-1', model);
			const recording = replay.startRecording('agent-1-chat-1');

			hydratorDeps[0].record?.('k', { n: 1 }, false);

			expect(recording.overlays()).toEqual([{ n: 1 }]);
		});

		it('works without a store', async () => {
			await registryFor().getOrCreate('agent-1-chat-1', model);

			expect(() => hydratorDeps[0].record?.('k', { n: 1 }, false)).not.toThrow();
		});
	});

	describe('seeding a replay run', () => {
		const mcpRegistry = (gym: ReturnType<typeof gymMocks>, replay?: ReplayStore) =>
			new RunRegistry({
				profile: LINEAR_PROFILE,
				admin: gym as unknown as GymAdmin,
				upstreamMcpUrl: 'https://mcp.linear.app/mcp',
				gymMcpUrl: 'http://127.0.0.1:8080/mcp',
				replay,
			});

		it('MCP: seeds the recorded overlays into the new tenant, in order, after the placeholder', async () => {
			const replay = new ReplayStore();
			replay.startReplay('agent-1-chat-1', twoReads());
			const gym = gymMocks();

			const run = await mcpRegistry(gym, replay).getOrCreate('agent-1-chat-1', 'token', model);

			expect(gym.seed.mock.calls).toEqual([
				[run.tenant, LINEAR_PROFILE.placeholderSeed],
				[run.tenant, teamOverlay],
				[run.tenant, listedProject],
			]);
		});

		it('MCP: tells the hydrator what was seeded, so it does not seed it again', async () => {
			const replay = new ReplayStore();
			replay.startReplay('agent-1-chat-1', twoReads());
			await mcpRegistry(gymMocks(), replay).getOrCreate('agent-1-chat-1', 'token', model);

			const seeded = hydratorDeps[0].seeded;
			expect(seeded).toBeInstanceOf(SeededEntities);
			expect(seeded?.dedupe(teamOverlay)).toEqual({
				world_version: 1,
				native: { linear: { teams: [] } },
			});
		});

		it('MCP: keeps the entities that only a list showed open to a fuller read', async () => {
			const replay = new ReplayStore();
			replay.startReplay('agent-1-chat-1', twoReads());
			await mcpRegistry(gymMocks(), replay).getOrCreate('agent-1-chat-1', 'token', model);

			const detail = hydratorDeps[0].seeded?.dedupe(listedProject, true);
			expect(detail).toEqual(listedProject);
		});

		it('MCP: fails the run when the gym refuses a recorded overlay', async () => {
			const replay = new ReplayStore();
			replay.startReplay('agent-1-chat-1', twoReads());
			const gym = gymMocks();
			gym.seed.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('gym refused'));

			await expect(
				mcpRegistry(gym, replay).getOrCreate('agent-1-chat-1', 'token', model),
			).rejects.toThrow('gym refused');
			expect(gym.deleteTenant).toHaveBeenCalledTimes(1);
		});

		it('MCP: seeds only the placeholder when the run is not a replay', async () => {
			const replay = new ReplayStore();
			replay.startRecording('agent-1-chat-1');
			const gym = gymMocks();

			await mcpRegistry(gym, replay).getOrCreate('agent-1-chat-1', 'token', model);

			expect(gym.seed).toHaveBeenCalledTimes(1);
		});

		const httpRegistry = (
			gym: ReturnType<typeof gymMocks>,
			replay: ReplayStore,
			stateFor?: HttpRunRegistryConfig['stateFor'],
		) =>
			new HttpRunRegistry({
				profile: GMAIL_PROFILE,
				vendor: loadVendorKnowledge('gmail'),
				admin: gym as unknown as GymAdmin,
				gymUrl: 'http://127.0.0.1:8083',
				replay,
				stateFor,
			});

		it('HTTP: seeds the recorded overlays into the new tenant, in order, after the placeholder', async () => {
			const replay = new ReplayStore();
			replay.startReplay('agent-1-chat-1', twoReads());
			const gym = gymMocks();

			await httpRegistry(gym, replay).getOrCreate('agent-1-chat-1', model);

			const tenant = gym.createTenant.mock.calls[0][0];
			expect(gym.seed.mock.calls).toEqual([
				[tenant, GMAIL_PROFILE.placeholderSeed],
				[tenant, teamOverlay],
				[tenant, listedProject],
			]);
		});

		it('HTTP: tells the shared state of the tenant what was seeded', async () => {
			const replay = new ReplayStore();
			replay.startReplay('agent-1-chat-1', twoReads());
			const state = { gymIds: new Set<string>(), seeded: new SeededEntities() };

			await httpRegistry(gymMocks(), replay, () => state).getOrCreate('agent-1-chat-1', model);

			expect(state.seeded.dedupe(teamOverlay)).toEqual({
				world_version: 1,
				native: { linear: { teams: [] } },
			});
		});

		it('HTTP: deletes the new tenant when the gym refuses a recorded overlay', async () => {
			const replay = new ReplayStore();
			replay.startReplay('agent-1-chat-1', twoReads());
			const gym = gymMocks();
			gym.seed.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('gym refused'));

			await expect(httpRegistry(gym, replay).getOrCreate('agent-1-chat-1', model)).rejects.toThrow(
				'gym refused',
			);
			expect(gym.deleteTenant).toHaveBeenCalledTimes(1);
		});
	});
});
