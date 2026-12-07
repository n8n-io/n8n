import {
	buildScopeOf,
	DATA_COORDINATOR_LOCK,
	DATA_TAB_LOCK_PREFIX,
	withBuildScope,
} from '@/app/workers/constants';
import { createFakeLocks, holdLock } from '@/app/workers/__tests__/fakeLocks';
import type { DataWorkerContext } from '@/app/workers/data/types';

const mocks = vi.hoisted(() => ({
	coordinators: [] as Array<ReturnType<typeof createFakeCoordinator>>,
	workers: [] as Array<{ terminate: ReturnType<typeof vi.fn>; dispatchEvent: (e: Event) => void }>,
	workerNames: [] as string[],
}));

function createFakeCoordinator() {
	return {
		registerTab: vi.fn(async (_tabId: string, _port: unknown) => {}),
		unregisterTab: vi.fn(async (_tabId: string) => {}),
		initialize: vi.fn(async (_context: DataWorkerContext) => {}),
		getAllNodeTypes: vi.fn(async () => ({ etag: 'e1', nodeTypes: [] as unknown[] })),
	};
}

// Each new SharedWorker connection gets the next fake coordinator.
vi.mock('comlink', () => ({
	wrap: () => {
		const coordinator = createFakeCoordinator();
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
	port = {};
	constructor(_url: URL, options: WorkerOptions) {
		super();
		mocks.workerNames.push(options.name ?? '');
	}
}

// The build scope of the module under test, which is the file name of its URL.
const BUILD_SCOPE = buildScopeOf(new URL('./index.ts', import.meta.url).href);
const COORDINATOR_LOCK = withBuildScope(DATA_COORDINATOR_LOCK, BUILD_SCOPE);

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
	let locks: ReturnType<typeof createFakeLocks>;
	// The test stands in for the live coordinator, which holds its lock while it lives.
	let liveCoordinator: Awaited<ReturnType<typeof holdLock>>;
	// The test setup defines `Worker` as writable but not configurable, so `vi.stubGlobal` can't replace it.
	const { Worker: RealWorker, SharedWorker: RealSharedWorker } = globalThis;

	beforeEach(async () => {
		mocks.coordinators.length = 0;
		mocks.workers.length = 0;
		mocks.workerNames.length = 0;
		locks = createFakeLocks();
		Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
		liveCoordinator = await holdLock(locks, COORDINATOR_LOCK);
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

		expect(BUILD_SCOPE).toBe('index.ts');
		expect(mocks.workerNames.sort()).toEqual([
			withBuildScope('n8n-coordinator', BUILD_SCOPE),
			withBuildScope('n8n-data', BUILD_SCOPE),
		]);
	});

	it('should connect again on the next call after a registration that never answers', async () => {
		vi.useFakeTimers();
		const workers = await loadModule();
		const first = workers.initialize(context);
		mocks.coordinators[0].registerTab.mockReturnValue(new Promise(() => {}));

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
	});

	it('should start a new data worker and register again after a back/forward cache restore', async () => {
		const workers = await loadModule();
		await workers.initialize(context);
		window.dispatchEvent(new Event('pagehide'));

		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
		await workers.getAllNodeTypes();

		expect(mocks.workers).toHaveLength(2);
		expect(mocks.coordinators).toHaveLength(2);
		expect(mocks.coordinators[1].registerTab).toHaveBeenCalled();
		expect(mocks.coordinators[1].initialize).toHaveBeenCalledWith(context);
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
		const call = workers.initialize(context);
		const [coordinator] = mocks.coordinators;
		coordinator.registerTab.mockReturnValue(new Promise(() => {}));

		mocks.workers[0].dispatchEvent(new ErrorEvent('error', { message: 'Failed to fetch' }));

		await expect(call).rejects.toThrow('A worker failed: Failed to fetch');
	});

	it('should register with a new coordinator at once when the coordinator dies', async () => {
		const workers = await loadModule();
		await workers.initialize(context);

		liveCoordinator.release();
		// The next coordinator takes the lock before it answers a tab.
		void holdLock(locks, COORDINATOR_LOCK);

		await vi.waitFor(() => expect(mocks.coordinators[1]?.initialize).toHaveBeenCalledWith(context));
		expect(mocks.coordinators[1].registerTab).toHaveBeenCalledTimes(1);
	});

	it('should connect to a new coordinator and retry the call once when the coordinator dies', async () => {
		const workers = await loadModule();
		await workers.initialize(context);
		mocks.coordinators[0].getAllNodeTypes.mockReturnValue(new Promise(() => {}));

		const call = workers.getAllNodeTypes();
		await vi.waitFor(() => expect(mocks.coordinators[0].getAllNodeTypes).toHaveBeenCalled());
		liveCoordinator.release();
		// The next coordinator takes the lock when it starts.
		void holdLock(locks, COORDINATOR_LOCK);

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
