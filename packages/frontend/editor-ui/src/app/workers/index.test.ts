import {
	buildScopeOfWorker,
	DATA_COORDINATOR_LOCK,
	DATA_TAB_LOCK_PREFIX,
	DATA_WORKER_CHANNEL,
	withBuildScope,
} from '@/app/workers/constants';
import { createFakeLocks, holdLock } from '@/app/workers/__tests__/fakeLocks';
import type { DataWorkerContext } from '@/app/workers/data/types';

const mocks = vi.hoisted(() => ({
	coordinators: [] as Array<ReturnType<typeof createFakeCoordinator>>,
	workers: [] as Array<{ terminate: ReturnType<typeof vi.fn>; dispatchEvent: (e: Event) => void }>,
	workerNames: [] as string[],
	ports: [] as Array<{ close: ReturnType<typeof vi.fn> }>,
	// Changes the next fake coordinator before the tab connects to it.
	setUpNextCoordinator: undefined as
		| ((coordinator: ReturnType<typeof createFakeCoordinator>) => void)
		| undefined,
}));

let locks: ReturnType<typeof createFakeLocks>;
// A SharedWorker of the same name joins the coordinator that lives, so the fakes of one scope share
// its lock. The real coordinator holds the lock before it answers a tab.
const liveCoordinators = new Map<string, ReturnType<typeof holdLock>>();

/** Stops the coordinator of every scope, as when its process dies. */
async function stopCoordinators() {
	const held = [...liveCoordinators.values()];
	liveCoordinators.clear();
	for (const lock of held) (await lock).release();
}

function createFakeCoordinator(scope: string) {
	return {
		registerTab: vi.fn(async (_tabId: string, _port: unknown) => {
			const lock =
				liveCoordinators.get(scope) ??
				holdLock(locks, withBuildScope(DATA_COORDINATOR_LOCK, scope));
			liveCoordinators.set(scope, lock);
			await lock;
		}),
		unregisterTab: vi.fn(async (_tabId: string) => {}),
		initialize: vi.fn(async (_context: DataWorkerContext) => {}),
		getAllNodeTypes: vi.fn(async () => ({ etag: 'e1', nodeTypes: [] as unknown[] })),
		exec: vi.fn(async (_sql: string) => {}),
		query: vi.fn(async (_sql: string) => ({ columns: [], rows: [] })),
		queryWithParams: vi.fn(async (_sql: string, _params: unknown[]) => ({ columns: [], rows: [] })),
	};
}

// Each new SharedWorker connection gets the next fake coordinator.
vi.mock('comlink', () => ({
	// The SharedWorker was just created, so its name is the last one.
	wrap: () => {
		const coordinator = createFakeCoordinator(buildScopeOfWorker(mocks.workerNames.at(-1) ?? ''));
		mocks.setUpNextCoordinator?.(coordinator);
		mocks.setUpNextCoordinator = undefined;
		mocks.coordinators.push(coordinator);
		return coordinator;
	},
	transfer: (value: unknown) => value,
}));

class FakeWorker extends EventTarget {
	terminate = vi.fn();
	postMessage = vi.fn();
	constructor(_url: URL, options: WorkerOptions) {
		super();
		mocks.workers.push(this);
		mocks.workerNames.push(options.name ?? '');
	}
}

class FakeSharedWorker extends EventTarget {
	port = { close: vi.fn() };
	constructor(_url: URL, options: WorkerOptions) {
		super();
		mocks.workerNames.push(options.name ?? '');
		mocks.ports.push(this.port);
	}
}

const context: DataWorkerContext = {
	version: '2.0.0',
	locale: 'en',
	baseUrl: '/',
	restUrl: '/rest',
	browserId: 'browser-1',
};

async function loadModule() {
	vi.resetModules();
	return await import('./index');
}

describe('Data worker main thread API', () => {
	// The test setup defines `Worker` as writable but not configurable, so `vi.stubGlobal` can't replace it.
	const { Worker: RealWorker, SharedWorker: RealSharedWorker } = globalThis;

	beforeEach(async () => {
		mocks.coordinators.length = 0;
		mocks.workers.length = 0;
		mocks.workerNames.length = 0;
		mocks.ports.length = 0;
		mocks.setUpNextCoordinator = undefined;
		liveCoordinators.clear();
		locks = createFakeLocks();
		Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
		// Each test loads a new copy of the module, which adds its own page listeners.
		vi.spyOn(window, 'addEventListener');
		globalThis.Worker = FakeWorker as unknown as typeof Worker;
		globalThis.SharedWorker = FakeSharedWorker as unknown as typeof SharedWorker;
	});

	afterEach(() => {
		for (const [type, listener] of vi.mocked(window.addEventListener).mock.calls) {
			window.removeEventListener(type, listener);
		}
		vi.restoreAllMocks();
		vi.useRealTimers();
		globalThis.Worker = RealWorker;
		globalThis.SharedWorker = RealSharedWorker;
	});

	it('should register the tab with an ID whose tab lock it holds, and send the context', async () => {
		const workers = await loadModule();

		await workers.initialize(context);

		const [coordinator] = mocks.coordinators;
		const tabId = coordinator.registerTab.mock.calls[0][0];
		expect(coordinator.initialize).toHaveBeenCalledWith(context);
		let granted = false;
		const lockRequest = locks.request(`${DATA_TAB_LOCK_PREFIX}${tabId}`, () => {
			granted = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(granted).toBe(false);

		window.dispatchEvent(new Event('pagehide'));
		await lockRequest;
		expect(granted).toBe(true);
	});

	it('should name both workers with the build scope of this module', async () => {
		const workers = await loadModule();

		await workers.initialize(context);

		const [dataWorkerName, coordinatorName] = mocks.workerNames;
		const scope = buildScopeOfWorker(dataWorkerName);
		expect(decodeURIComponent(scope)).toMatch(/\/workers\/index\.ts$/);
		expect(dataWorkerName).toBe(withBuildScope('n8n-data', scope));
		expect(coordinatorName).toBe(withBuildScope('n8n-coordinator', scope));
	});

	it('should connect again on the next call after a registration that never answers', async () => {
		vi.useFakeTimers();
		const workers = await loadModule();
		mocks.setUpNextCoordinator = (coordinator) => {
			coordinator.registerTab.mockReturnValue(new Promise(() => {}));
		};
		const first = workers.initialize(context);

		const assertion = expect(first).rejects.toThrow('No answer in 60 seconds');
		await vi.advanceTimersByTimeAsync(60_000);
		await assertion;
		vi.useRealTimers();

		await expect(workers.getAllNodeTypes()).resolves.toEqual({ etag: 'e1', nodeTypes: [] });
		expect(mocks.coordinators).toHaveLength(2);
		expect(mocks.coordinators[1].initialize).toHaveBeenCalledWith(context);
	});

	it('should stay registered on beforeunload, and leave only on pagehide', async () => {
		const workers = await loadModule();
		await workers.initialize(context);
		const [coordinator] = mocks.coordinators;
		const [worker] = mocks.workers;

		window.dispatchEvent(new Event('beforeunload'));

		expect(coordinator.unregisterTab).not.toHaveBeenCalled();
		expect(worker.terminate).not.toHaveBeenCalled();

		window.dispatchEvent(new Event('pagehide'));

		expect(coordinator.unregisterTab).toHaveBeenCalledTimes(1);
		expect(coordinator.unregisterTab).toHaveBeenCalledWith(
			coordinator.registerTab.mock.calls[0][0],
		);
		expect(worker.terminate).toHaveBeenCalledTimes(1);
		expect(mocks.ports[0].close).toHaveBeenCalledTimes(1);
	});

	it('should start a new data worker and register again after a back/forward cache restore', async () => {
		const workers = await loadModule();
		await workers.initialize(context);
		window.dispatchEvent(new Event('pagehide'));

		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));

		// The tab registers again with no call of its own.
		await vi.waitFor(() => expect(mocks.coordinators[1]?.initialize).toHaveBeenCalledWith(context));
		expect(mocks.workers).toHaveLength(2);
		expect(mocks.coordinators[1].registerTab).toHaveBeenCalled();
	});

	it('should reject with the cause, and connect again on the next call, after a failed registration', async () => {
		const workers = await loadModule();
		mocks.setUpNextCoordinator = (coordinator) => {
			coordinator.initialize.mockRejectedValue(new Error('database file is damaged'));
		};
		const first = workers.initialize(context);

		await expect(first).rejects.toThrow('database file is damaged');

		await expect(workers.getAllNodeTypes()).resolves.toEqual({ etag: 'e1', nodeTypes: [] });
		expect(mocks.coordinators).toHaveLength(2);
		// The old port is closed, so a late answer can't register a stale tab.
		expect(mocks.ports[0].close).toHaveBeenCalled();
		expect(mocks.ports[1].close).not.toHaveBeenCalled();
	});

	it('should wait for the context before it connects, then answer the call', async () => {
		const workers = await loadModule();

		const call = workers.getAllNodeTypes();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(mocks.coordinators).toHaveLength(0);
		await workers.initialize(context);

		await expect(call).resolves.toEqual({ etag: 'e1', nodeTypes: [] });
		expect(mocks.coordinators[0].initialize).toHaveBeenCalledWith(context);
	});

	it('should send the SQL calls to the coordinator', async () => {
		const workers = await loadModule();
		await workers.initialize(context);

		await workers.exec('DELETE FROM metadata');
		await workers.query('SELECT 1');
		await workers.queryWithParams('SELECT ?', [1]);

		const [coordinator] = mocks.coordinators;
		expect(coordinator.exec).toHaveBeenCalledWith('DELETE FROM metadata');
		expect(coordinator.query).toHaveBeenCalledWith('SELECT 1');
		expect(coordinator.queryWithParams).toHaveBeenCalledWith('SELECT ?', [1]);
	});

	it('should call the listener with the ETag of each change notice', async () => {
		const workers = await loadModule();
		const listener = vi.fn();
		workers.onNodeTypesChanged(listener);

		const channel = new BroadcastChannel(DATA_WORKER_CHANNEL);
		channel.postMessage({ type: 'nodeTypesChanged', etag: '"e2"' });
		channel.postMessage({ type: 'somethingElse' });
		channel.close();

		await vi.waitFor(() => expect(listener).toHaveBeenCalledWith('"e2"'));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it('should reject a call that gets no answer in time', async () => {
		vi.useFakeTimers();
		const workers = await loadModule();
		await workers.initialize(context);
		mocks.coordinators[0].getAllNodeTypes.mockReturnValue(new Promise(() => {}));

		const call = workers.getAllNodeTypes();
		const assertion = expect(call).rejects.toThrow('No answer in 60 seconds');
		await vi.advanceTimersByTimeAsync(60_000);

		await assertion;
	});

	it('should reject calls at once when a worker fails to load', async () => {
		const workers = await loadModule();
		mocks.setUpNextCoordinator = (coordinator) => {
			coordinator.registerTab.mockReturnValue(new Promise(() => {}));
		};
		const call = workers.initialize(context);
		await vi.waitFor(() => expect(mocks.workers).toHaveLength(1));

		mocks.workers[0].dispatchEvent(new ErrorEvent('error', { message: 'Failed to fetch' }));

		await expect(call).rejects.toThrow('A worker failed: Failed to fetch');
	});

	it('should register with a new coordinator at once when the coordinator dies', async () => {
		const workers = await loadModule();
		await workers.initialize(context);

		await stopCoordinators();

		await vi.waitFor(() => expect(mocks.coordinators[1]?.initialize).toHaveBeenCalledWith(context));
		expect(mocks.coordinators[1].registerTab).toHaveBeenCalledTimes(1);
	});

	it('should connect to a new coordinator and retry the call once when the coordinator dies', async () => {
		const workers = await loadModule();
		await workers.initialize(context);
		mocks.coordinators[0].getAllNodeTypes.mockReturnValue(new Promise(() => {}));

		const call = workers.getAllNodeTypes();
		await vi.waitFor(() => expect(mocks.coordinators[0].getAllNodeTypes).toHaveBeenCalled());
		await stopCoordinators();

		await expect(call).resolves.toEqual({ etag: 'e1', nodeTypes: [] });
		const [, second] = mocks.coordinators;
		expect(second.registerTab).toHaveBeenCalledTimes(1);
		expect(second.registerTab.mock.calls[0][0]).not.toBe(
			mocks.coordinators[0].registerTab.mock.calls[0][0],
		);
		expect(second.initialize).toHaveBeenCalledWith(context);
		expect(second.getAllNodeTypes).toHaveBeenCalledTimes(1);
		// The data worker lives on. Only the coordinator connection is new.
		expect(mocks.workers).toHaveLength(1);
	});
});
