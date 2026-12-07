import type { INodeTypeDescription } from 'n8n-workflow';
import { DATA_DB_LOCK, DATA_WORKER_CHANNEL } from '../constants';
import { createFakeLocks } from '../__tests__/fakeLocks';
import type { DataWorkerContext } from './types';

const mocks = vi.hoisted(() => ({
	createVfs: vi.fn(),
	broadcasts: [] as Array<{ channel: string; message: unknown }>,
}));

vi.mock('comlink', () => ({ expose: vi.fn() }));

// The real SQLite build. Node can't fetch the wasm file by URL, so the test passes its bytes.
vi.mock('wa-sqlite/dist/wa-sqlite.mjs', async (importOriginal) => {
	const { readFileSync } = await import('node:fs');
	const { createRequire } = await import('node:module');
	const { default: factory } = await importOriginal<{
		default: (config?: object) => Promise<unknown>;
	}>();
	const wasmBinary = readFileSync(
		createRequire(import.meta.url).resolve('wa-sqlite/dist/wa-sqlite.wasm'),
	);
	return { default: async () => await factory({ wasmBinary }) };
});

// OPFS doesn't exist in Node, so the pool VFS is replaced with the in-memory VFS.
vi.mock('wa-sqlite/src/examples/AccessHandlePoolVFS.js', () => ({
	AccessHandlePoolVFS: { create: mocks.createVfs },
}));

async function createMemoryVfs(name: string, module: unknown) {
	const { MemoryVFS } = await import('wa-sqlite/src/examples/MemoryVFS.js');
	return await (
		MemoryVFS as unknown as { create(name: string, module: unknown): Promise<unknown> }
	).create(name, module);
}

class FakeBroadcastChannel {
	constructor(readonly name: string) {}
	postMessage(message: unknown) {
		mocks.broadcasts.push({ channel: this.name, message });
	}
	close() {}
}

const context: DataWorkerContext = {
	version: '2.0.0',
	locale: 'en',
	baseUrl: '/',
	restUrl: '/rest',
	browserId: 'browser-1',
};

function nodeType(name: string, version: number | number[], description = '') {
	return { name, version, displayName: name, description } as INodeTypeDescription;
}

function nodesJson(etag: string, body: unknown) {
	return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
		headers: { etag },
	});
}

async function startWorker() {
	vi.resetModules();
	const { dataWorkerApi } = await import('./worker');
	return dataWorkerApi;
}

async function startOwner(workerContext = context) {
	const worker = await startWorker();
	await worker.whenOwner();
	worker.initialize(workerContext);
	return worker;
}

describe('Data worker', () => {
	const fetchMock = vi.fn<typeof fetch>();
	let locks: ReturnType<typeof createFakeLocks>;

	beforeEach(() => {
		mocks.broadcasts.length = 0;
		mocks.createVfs.mockReset().mockImplementation(createMemoryVfs);
		fetchMock.mockReset();
		locks = createFakeLocks();
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
		Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	describe('syncNodeTypes', () => {
		it('should revalidate types/nodes.json without a validator of its own', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));

			await worker.syncNodeTypes();

			expect(fetchMock).toHaveBeenCalledWith('/types/nodes.json', {
				cache: 'no-cache',
				credentials: 'include',
			});
		});

		it('should store every node type with its ETag, and announce the change', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', [1, 2]), nodeType('b', 1)]));

			await worker.syncNodeTypes();

			const snapshot = await worker.getAllNodeTypes();
			expect(snapshot.etag).toBe('"e1"');
			expect(snapshot.nodeTypes.map(({ name }) => name).sort()).toEqual(['a', 'b']);
			expect(mocks.broadcasts).toEqual([
				{ channel: DATA_WORKER_CHANNEL, message: { type: 'nodeTypesChanged', etag: '"e1"' } },
			]);
		});

		it('should write nothing and cancel the body when the ETag is unchanged', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1, 'first')]));
			await worker.syncNodeTypes();
			const unchanged = nodesJson('"e1"', [nodeType('a', 1, 'second')]);
			const cancel = vi.spyOn(unchanged.body!, 'cancel');
			fetchMock.mockResolvedValueOnce(unchanged);

			await worker.syncNodeTypes();

			expect(cancel).toHaveBeenCalled();
			expect((await worker.getAllNodeTypes()).nodeTypes[0].description).toBe('first');
			expect(mocks.broadcasts).toHaveLength(1);
		});

		it('should replace a description that changed at the same name and version', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1, 'old')]));
			await worker.syncNodeTypes();
			fetchMock.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('a', 1, 'new')]));

			await worker.syncNodeTypes();

			const [description] = await worker.getNodesInformation([{ name: 'a', version: 1 }]);
			expect(description.description).toBe('new');
			expect((await worker.getAllNodeTypes()).etag).toBe('"e2"');
		});

		it('should remove a node type that the file no longer lists', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1), nodeType('b', 1)]));
			await worker.syncNodeTypes();
			fetchMock.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('a', 1)]));

			await worker.syncNodeTypes();

			expect((await worker.getAllNodeTypes()).nodeTypes.map(({ name }) => name)).toEqual(['a']);
			expect(await worker.getNodesInformation([{ name: 'b', version: 1 }])).toEqual([]);
		});

		it('should keep a node type after a removal push while the file still lists it', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('x', 1)]));
			await worker.syncNodeTypes();
			// A removal push only syncs, and the server already rewrote the file before it.
			fetchMock.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('x', 1)]));

			await worker.syncNodeTypes();

			expect((await worker.getAllNodeTypes()).nodeTypes.map(({ name }) => name)).toEqual(['x']);
		});

		it('should read a body that does not parse again, and never store its ETag', async () => {
			const worker = await startOwner();
			fetchMock
				.mockResolvedValueOnce(nodesJson('"half-written"', '[{"name":'))
				.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('a', 1)]));

			await worker.syncNodeTypes();

			expect(fetchMock).toHaveBeenCalledTimes(2);
			expect((await worker.getAllNodeTypes()).etag).toBe('"e2"');
		});

		it('should reject an empty list and keep the stored node types', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));
			await worker.syncNodeTypes();
			fetchMock.mockResolvedValueOnce(nodesJson('"e2"', []));

			await expect(worker.syncNodeTypes()).rejects.toThrow('lists no node types');

			const snapshot = await worker.getAllNodeTypes();
			expect(snapshot.etag).toBe('"e1"');
			expect(snapshot.nodeTypes).toHaveLength(1);
		});

		it('should reject a failed response', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }));

			await expect(worker.syncNodeTypes()).rejects.toThrow('status 401');
		});

		it('should replace the node types when the locale changes, also with the same ETag', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));
			await worker.syncNodeTypes();
			worker.initialize({ ...context, locale: 'de' });
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));

			await worker.syncNodeTypes();

			expect(mocks.broadcasts).toHaveLength(2);
		});

		it('should run one more sync for calls during a sync, and end on the newest file', async () => {
			const worker = await startOwner();
			const firstResponse = Promise.withResolvers<Response>();
			fetchMock
				.mockReturnValueOnce(firstResponse.promise)
				.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('a', 1, 'newer')]));

			const first = worker.syncNodeTypes();
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
			const second = worker.syncNodeTypes();
			const third = worker.syncNodeTypes();
			firstResponse.resolve(nodesJson('"e1"', [nodeType('a', 1, 'older')]));
			await first;
			await Promise.all([second, third]);

			expect(fetchMock).toHaveBeenCalledTimes(2);
			const snapshot = await worker.getAllNodeTypes();
			expect(snapshot.etag).toBe('"e2"');
			expect(snapshot.nodeTypes[0].description).toBe('newer');
		});

		it('should reject without a context', async () => {
			const worker = await startWorker();
			await worker.whenOwner();

			await expect(worker.syncNodeTypes()).rejects.toThrow('No context');
		});
	});

	describe('getNodesInformation', () => {
		const translated = { ...nodeType('a', [1, 2]), translation: { a: 'Ein' } };

		it('should read English descriptions from the stored node types, and leave out unknown ones', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', [1, 2])]));
			await worker.syncNodeTypes();

			const result = await worker.getNodesInformation([
				{ name: 'a', version: 2 },
				{ name: 'unknown', version: 1 },
			]);

			expect(result.map(({ name }) => name)).toEqual(['a']);
			expect(fetchMock).toHaveBeenCalledTimes(1);
		});

		it('should fetch other locales with the browser ID of the latest context, without localStorage', async () => {
			vi.stubGlobal('localStorage', undefined);
			const worker = await startOwner({ ...context, locale: 'de' });
			fetchMock.mockResolvedValueOnce(Response.json({ data: [translated] }));

			const result = await worker.getNodesInformation([{ name: 'a', version: 1 }]);

			expect(result).toEqual([translated]);
			const [url, init] = fetchMock.mock.calls[0];
			expect(url).toBe('/rest/node-types');
			expect(init?.headers).toMatchObject({
				'browser-id': 'browser-1',
				'x-n8n-client': 'editor-ui',
			});
			expect(JSON.parse(String(init?.body))).toEqual({ nodeInfos: [{ name: 'a', version: 1 }] });

			worker.initialize({ ...context, locale: 'de', browserId: 'browser-2' });
			fetchMock.mockResolvedValueOnce(Response.json({ data: [nodeType('b', 1)] }));
			await worker.getNodesInformation([{ name: 'b', version: 1 }]);

			expect(fetchMock.mock.calls[1][1]?.headers).toMatchObject({ 'browser-id': 'browser-2' });
		});

		it('should store translated descriptions until the next replace', async () => {
			const worker = await startOwner({ ...context, locale: 'de' });
			fetchMock.mockResolvedValueOnce(Response.json({ data: [translated] }));
			await worker.getNodesInformation([{ name: 'a', version: 1 }]);

			expect(await worker.getNodesInformation([{ name: 'a', version: 2 }])).toEqual([translated]);
			expect(fetchMock).toHaveBeenCalledTimes(1);

			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', [1, 2])]));
			await worker.syncNodeTypes();
			fetchMock.mockResolvedValueOnce(Response.json({ data: [translated] }));
			await worker.getNodesInformation([{ name: 'a', version: 1 }]);

			expect(fetchMock).toHaveBeenCalledTimes(3);
			expect(mocks.broadcasts).toHaveLength(1);
		});
	});

	it('should run concurrent syncs, translation writes and write queries without nesting transactions', async () => {
		const worker = await startOwner({ ...context, locale: 'de' });
		fetchMock.mockImplementation(async (url) =>
			String(url).endsWith('node-types')
				? Response.json({ data: [nodeType('t', 1)] })
				: nodesJson(`"e${Math.random()}"`, [nodeType('a', 1), nodeType('b', 1)]),
		);

		await expect(
			Promise.all([
				worker.syncNodeTypes(),
				worker.getNodesInformation([{ name: 't', version: 1 }]),
				worker.syncNodeTypes(),
				worker.exec("INSERT OR REPLACE INTO metadata (key, value) VALUES ('k', 'v')"),
				worker.queryWithParams('INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)', [
					'k2',
					'v2',
				]),
				worker.syncNodeTypes(),
			]),
		).resolves.toBeDefined();
		expect((await worker.query("SELECT value FROM metadata WHERE key = 'k'")).rows).toEqual([
			['v'],
		]);
	});

	describe('whenOwner', () => {
		it('should open the database only while it holds the database lock', async () => {
			const first = await startWorker();
			const second = await startWorker();

			await first.whenOwner();
			let secondIsOwner = false;
			const secondOwner = second.whenOwner().then(() => {
				secondIsOwner = true;
			});
			await new Promise((resolve) => setTimeout(resolve, 10));

			expect(secondIsOwner).toBe(false);
			expect(mocks.createVfs).toHaveBeenCalledTimes(1);

			await first.close();
			await secondOwner;

			expect(mocks.createVfs).toHaveBeenCalledTimes(2);
		});

		it('should take the OPFS handles again while the previous owner still frees them', async () => {
			mocks.createVfs.mockRejectedValueOnce(
				new DOMException('Access handles are in use', 'NoModificationAllowedError'),
			);
			const worker = await startWorker();

			await worker.whenOwner();

			expect(mocks.createVfs).toHaveBeenCalledTimes(2);
		});

		it('should reject and free the lock when the OPFS handles stay taken', async () => {
			mocks.createVfs.mockRejectedValue(
				new DOMException('Access handles are in use', 'NoModificationAllowedError'),
			);
			const worker = await startWorker();

			await expect(worker.whenOwner()).rejects.toThrow('Access handles are in use');
			expect(mocks.createVfs).toHaveBeenCalledTimes(5);

			let granted = false;
			await locks.request(DATA_DB_LOCK, () => {
				granted = true;
			});
			expect(granted).toBe(true);
		});

		it('should not try again after another error', async () => {
			mocks.createVfs.mockRejectedValue(new Error('no OPFS'));
			const worker = await startWorker();

			await expect(worker.whenOwner()).rejects.toThrow('no OPFS');
			expect(mocks.createVfs).toHaveBeenCalledTimes(1);
		});
	});
});
