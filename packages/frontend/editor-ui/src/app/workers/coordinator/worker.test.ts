import type { CoordinatorApi } from '@/app/workers/coordinator/worker';
import { createFakeLocks } from '@/app/workers/__tests__/fakeLocks';
import { withBuildScope } from '@/app/workers/constants';

const mocks = vi.hoisted(() => ({ exposed: [] as unknown[] }));

vi.mock('comlink', () => ({
	expose: (api: unknown) => mocks.exposed.push(api),
	// The fake data worker never owns the database, so no call is routed.
	wrap: () => ({ whenOwner: async () => await new Promise(() => {}) }),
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
	beforeEach(() => {
		mocks.exposed.length = 0;
		Object.defineProperty(navigator, 'locks', { value: createFakeLocks(), configurable: true });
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
});
