import { DATA_DB_LOCK, DATA_TAB_LOCK_PREFIX } from '@/app/workers/constants';
import { createFakeLocks, holdLock } from '@/app/workers/__tests__/fakeLocks';
import type { DataWorkerContext } from '@/app/workers/data/types';
import { createCoordinatorState, registerTab, routeToOwner, unregisterTab } from './tabs';

// The tests pass fake data workers as ports.
vi.mock('comlink', () => ({ wrap: (port: unknown) => port }));

const context: DataWorkerContext = {
	version: '2.0.0',
	locale: 'en',
	baseUrl: '/',
	restUrl: '/rest',
	browserId: 'browser-1',
};

type Locks = ReturnType<typeof createFakeLocks>;

/** A data worker that owns the database while it holds `DATA_DB_LOCK`, as the real one does. */
function createDataWorker(locks: Locks, answer: unknown) {
	let die = () => {};
	let dead = false;
	let ownership: Promise<void> | undefined;
	// A dead worker never answers.
	const answerUnlessDead = async <T>(value: T) =>
		dead ? await new Promise<never>(() => {}) : value;
	return {
		whenOwner: vi.fn(async () => {
			ownership ??= new Promise<void>((resolve) => {
				void locks.request(DATA_DB_LOCK, async () => {
					resolve();
					await new Promise<void>((release) => {
						die = release;
					});
				});
			});
			await ownership;
		}),
		initialize: vi.fn(async () => await answerUnlessDead(undefined)),
		getAllNodeTypes: vi.fn(async () => await answerUnlessDead(answer)),
		die: () => {
			dead = true;
			die();
		},
	};
}

type FakeDataWorker = ReturnType<typeof createDataWorker>;

/** A tab holds its tab lock while it lives, then the coordinator gets it. */
async function openTab(
	locks: Locks,
	state: ReturnType<typeof createCoordinatorState>,
	tabId: string,
	worker: FakeDataWorker,
) {
	const tabLock = await holdLock(locks, `${DATA_TAB_LOCK_PREFIX}${tabId}`);
	registerTab(state, tabId, worker as unknown as MessagePort);
	return {
		crash: () => {
			tabLock.release();
			worker.die();
		},
	};
}

describe('Coordinator tabs', () => {
	let locks: Locks;

	beforeEach(() => {
		locks = createFakeLocks();
		Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
	});

	it('should make the tab whose data worker gets the database lock active', async () => {
		const state = createCoordinatorState();
		const first = createDataWorker(locks, 'first');
		const second = createDataWorker(locks, 'second');
		await openTab(locks, state, 'tab-1', first);
		await openTab(locks, state, 'tab-2', second);

		await expect(
			routeToOwner(state, async (worker) => await worker.getAllNodeTypes()),
		).resolves.toBe('first');
		expect(state.activeTabId).toBe('tab-1');
		expect(second.getAllNodeTypes).not.toHaveBeenCalled();
	});

	it('should hand over to the next tab when the active tab dies, and retry its call there once', async () => {
		const state = createCoordinatorState();
		const first = createDataWorker(locks, 'first');
		const second = createDataWorker(locks, 'second');
		const firstTab = await openTab(locks, state, 'tab-1', first);
		await openTab(locks, state, 'tab-2', second);
		await state.owner.promise;
		// A dead port never answers.
		first.getAllNodeTypes.mockReturnValue(new Promise(() => {}));

		const call = routeToOwner(state, async (worker) => await worker.getAllNodeTypes());
		await vi.waitFor(() => expect(first.getAllNodeTypes).toHaveBeenCalled());
		firstTab.crash();

		await expect(call).resolves.toBe('second');
		expect(state.activeTabId).toBe('tab-2');
		expect(state.tabs.has('tab-1')).toBe(false);
		expect(second.getAllNodeTypes).toHaveBeenCalledTimes(1);
	});

	it('should send the latest context to a new owner before it routes a call there', async () => {
		const state = createCoordinatorState();
		state.context = context;
		const first = createDataWorker(locks, 'first');
		const second = createDataWorker(locks, 'second');
		const firstTab = await openTab(locks, state, 'tab-1', first);
		await openTab(locks, state, 'tab-2', second);
		await state.owner.promise;

		firstTab.crash();
		await routeToOwner(state, async (worker) => await worker.getAllNodeTypes());

		expect(second.initialize).toHaveBeenCalledWith(context);
		expect(second.initialize.mock.invocationCallOrder[0]).toBeLessThan(
			second.getAllNodeTypes.mock.invocationCallOrder[0],
		);
	});

	it('should hand over when only the data worker of the active tab dies', async () => {
		const state = createCoordinatorState();
		const first = createDataWorker(locks, 'first');
		const second = createDataWorker(locks, 'second');
		await openTab(locks, state, 'tab-1', first);
		await openTab(locks, state, 'tab-2', second);
		await state.owner.promise;

		const call = routeToOwner(state, async (worker) => await worker.getAllNodeTypes());
		first.getAllNodeTypes.mockReturnValue(new Promise(() => {}));
		first.die();

		await expect(call).resolves.toBe('second');
		await expect(
			routeToOwner(state, async (worker) => await worker.getAllNodeTypes()),
		).resolves.toBe('second');
	});

	it('should hand over when the active tab unregisters and its data worker ends', async () => {
		const state = createCoordinatorState();
		const first = createDataWorker(locks, 'first');
		const second = createDataWorker(locks, 'second');
		await openTab(locks, state, 'tab-1', first);
		await openTab(locks, state, 'tab-2', second);
		await state.owner.promise;

		unregisterTab(state, 'tab-1');
		first.die();

		await expect(
			routeToOwner(state, async (worker) => await worker.getAllNodeTypes()),
		).resolves.toBe('second');
	});

	it('should make the tab whose data worker still holds the database lock active after a coordinator restart', async () => {
		const before = createCoordinatorState();
		const owner = createDataWorker(locks, 'owner');
		const other = createDataWorker(locks, 'other');
		await openTab(locks, before, 'tab-1', owner);
		await openTab(locks, before, 'tab-2', other);
		await before.owner.promise;

		// The new coordinator has no state. The tabs register again, the other tab first.
		const after = createCoordinatorState();
		await openTab(locks, after, 'tab-2b', other);
		await openTab(locks, after, 'tab-1b', owner);

		await expect(
			routeToOwner(after, async (worker) => await worker.getAllNodeTypes()),
		).resolves.toBe('owner');
		expect(after.activeTabId).toBe('tab-1b');
	});

	it('should reject calls at once with the cause when no tab can open the database, then serve a tab that can', async () => {
		const state = createCoordinatorState();
		const broken = createDataWorker(locks, 'broken');
		broken.whenOwner.mockRejectedValue(new Error('database file is damaged'));
		const waiting = routeToOwner(state, async (worker) => await worker.getAllNodeTypes());
		await openTab(locks, state, 'tab-1', broken);

		await expect(waiting).rejects.toThrow('database file is damaged');
		await expect(
			routeToOwner(state, async (worker) => await worker.getAllNodeTypes()),
		).rejects.toThrow('database file is damaged');

		await openTab(locks, state, 'tab-2', createDataWorker(locks, 'second'));

		await expect(
			routeToOwner(state, async (worker) => await worker.getAllNodeTypes()),
		).resolves.toBe('second');
	});

	it('should keep calls waiting while another tab can still open the database', async () => {
		const state = createCoordinatorState();
		const owner = createDataWorker(locks, 'owner');
		await openTab(locks, state, 'tab-1', owner);
		await state.owner.promise;
		const broken = createDataWorker(locks, 'broken');
		broken.whenOwner.mockRejectedValue(new Error('database file is damaged'));
		await openTab(locks, state, 'tab-2', broken);
		const waiting = createDataWorker(locks, 'waiting');
		await openTab(locks, state, 'tab-3', waiting);

		unregisterTab(state, 'tab-1');
		owner.die();

		await expect(
			routeToOwner(state, async (worker) => await worker.getAllNodeTypes()),
		).resolves.toBe('waiting');
	});

	it('should wait for a tab before it routes a call', async () => {
		const state = createCoordinatorState();
		const call = routeToOwner(state, async (worker) => await worker.getAllNodeTypes());

		await openTab(locks, state, 'tab-1', createDataWorker(locks, 'first'));

		await expect(call).resolves.toBe('first');
	});

	it('should not retry a call that failed for another reason', async () => {
		const state = createCoordinatorState();
		const worker = createDataWorker(locks, 'first');
		worker.getAllNodeTypes.mockRejectedValue(new Error('query failed'));
		await openTab(locks, state, 'tab-1', worker);

		await expect(
			routeToOwner(state, async (dataWorker) => await dataWorker.getAllNodeTypes()),
		).rejects.toThrow('query failed');
		expect(worker.getAllNodeTypes).toHaveBeenCalledTimes(1);
	});
});
