import type { CoordinatorApi } from '@/app/workers/coordinator/worker';
import { createFakeLocks, holdLock } from '@/app/workers/__tests__/fakeLocks';
import { DATA_TAB_LOCK_PREFIX, withBuildScope } from '@/app/workers/constants';

const mocks = vi.hoisted(() => ({
	exposed: [] as unknown[],
	// By default the fake data worker never owns the database, so no call is routed.
	dataWorker: {} as Record<string, unknown>,
}));

vi.mock('comlink', () => ({
	expose: (api: unknown) => mocks.exposed.push(api),
	wrap: () => mocks.dataWorker,
}));

/** Starts the coordinator of one build, as the main thread names it, and connects one tab. */
async function startCoordinator(build: string): Promise<CoordinatorApi> {
	vi.resetModules();
	window.name = withBuildScope('n8n-coordinator', build);
	await import('@/app/workers/coordinator/worker');
	const onconnect = Reflect.get(self, 'onconnect') as (event: { ports: unknown[] }) => void;
	onconnect({ ports: [{}] });
	return mocks.exposed.at(-1) as CoordinatorApi;
}

describe('Coordinator of a build', () => {
	let locks: ReturnType<typeof createFakeLocks>;

	beforeEach(() => {
		locks = createFakeLocks();
		mocks.exposed.length = 0;
		mocks.dataWorker = { whenOwner: async () => await new Promise(() => {}) };
		Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
	});

	afterEach(() => {
		window.name = '';
	});

	it('should answer its tabs while the coordinator of another build lives', async () => {
		const older = await startCoordinator('index-build1.js');
		await older.registerTab('tab-1', {} as MessagePort);

		const newer = await startCoordinator('index-build2.js');

		await expect(newer.registerTab('tab-2', {} as MessagePort)).resolves.toBeUndefined();
	});

	it('should route the SQL calls to the data worker that owns the database', async () => {
		const result = { columns: ['a'], rows: [[1]] };
		const dataWorker = {
			whenOwner: async () => {},
			exec: vi.fn(async () => {}),
			query: vi.fn(async () => result),
			queryWithParams: vi.fn(async () => result),
		};
		mocks.dataWorker = dataWorker;
		const coordinator = await startCoordinator('index-build1.js');
		// The tab holds its lock while it lives.
		await holdLock(locks, `${DATA_TAB_LOCK_PREFIX}tab-1`);
		await coordinator.registerTab('tab-1', {} as MessagePort);

		await coordinator.exec('DELETE FROM metadata');
		await expect(coordinator.query('SELECT 1')).resolves.toBe(result);
		await expect(coordinator.queryWithParams('SELECT ?', [1])).resolves.toBe(result);

		expect(dataWorker.exec).toHaveBeenCalledWith('DELETE FROM metadata');
		expect(dataWorker.query).toHaveBeenCalledWith('SELECT 1');
		expect(dataWorker.queryWithParams).toHaveBeenCalledWith('SELECT ?', [1]);
	});
});
