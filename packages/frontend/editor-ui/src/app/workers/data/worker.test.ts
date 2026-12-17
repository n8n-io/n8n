import type { INodeTypeDescription } from 'n8n-workflow';
import {
	DATA_DB_LOCK,
	DATA_VFS_PREFIX,
	DATA_WORKER_CHANNEL,
	withBuildScope,
} from '@/app/workers/constants';
import { createFakeLocks } from '@/app/workers/__tests__/fakeLocks';
import { FakeDirectoryHandle, FakeFileHandle } from '@/app/workers/__tests__/fakeOpfs';
import type { DataWorkerContext } from './types';

const mocks = vi.hoisted(() => ({
	vfsCreated: vi.fn(),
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

// The real pool VFS on a fake OPFS. The subclass counts the opens.
vi.mock('wa-sqlite/src/examples/AccessHandlePoolVFS.js', async (importOriginal) => {
	const { AccessHandlePoolVFS } = await importOriginal<{
		AccessHandlePoolVFS: new (name: string, module: unknown) => object;
	}>();
	return {
		AccessHandlePoolVFS: class extends AccessHandlePoolVFS {
			constructor(name: string, module: unknown) {
				super(name, module);
				mocks.vfsCreated(name);
			}
		},
	};
});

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

const BUILD = 'index-build1.js';

/** Starts a data worker as the main thread names it for a build. */
async function startWorker(build = BUILD) {
	vi.resetModules();
	window.name = withBuildScope('n8n-data', build);
	const { dataWorkerApi } = await import('./worker');
	return dataWorkerApi;
}

async function startOwner(workerContext = context, build = BUILD) {
	const worker = await startWorker(build);
	await worker.whenOwner();
	worker.initialize(workerContext);
	return worker;
}

describe('Data worker', () => {
	const fetchMock = vi.fn<typeof fetch>();
	let locks: ReturnType<typeof createFakeLocks>;
	let opfs: FakeDirectoryHandle;

	const directoryOf = (build: string) => opfs.children.get(`${DATA_VFS_PREFIX}-${build}`);
	const poolFiles = (build = BUILD) => {
		const directory = directoryOf(build);
		return directory instanceof FakeDirectoryHandle ? directory.files() : [];
	};

	beforeEach(() => {
		mocks.broadcasts.length = 0;
		mocks.vfsCreated.mockReset();
		fetchMock.mockReset();
		locks = createFakeLocks();
		opfs = new FakeDirectoryHandle();
		vi.stubGlobal('fetch', fetchMock);
		vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
		Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
		Object.defineProperty(navigator, 'storage', {
			value: { getDirectory: async () => opfs },
			configurable: true,
		});
	});

	afterEach(() => {
		window.name = '';
		vi.unstubAllGlobals();
	});

	describe('syncNodeTypes', () => {
		it('should revalidate types/nodes.json without a validator of its own', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));

			await worker.syncNodeTypes();

			const [url, init] = fetchMock.mock.calls[0];
			expect(url).toBe('/types/nodes.json');
			expect(init).toEqual({ cache: 'no-cache', credentials: 'include' });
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

		it('should read a body that does not parse again, and never store its ETag', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1, 'old')]));
			await worker.syncNodeTypes();
			fetchMock
				.mockResolvedValueOnce(nodesJson('"e2"', '[{"name":'))
				.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('a', 1, 'new')]));

			await worker.syncNodeTypes();

			expect(fetchMock).toHaveBeenCalledTimes(3);
			expect((await worker.getAllNodeTypes()).nodeTypes[0].description).toBe('new');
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

		it('should roll back a replace that fails, keep the stored node types and keep serving', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));
			await worker.syncNodeTypes();
			await worker.exec('DROP TABLE nodeTypeVersions');
			fetchMock.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('b', 1)]));

			await expect(worker.syncNodeTypes()).rejects.toThrow();

			const snapshot = await worker.getAllNodeTypes();
			expect(snapshot.etag).toBe('"e1"');
			expect(snapshot.nodeTypes.map(({ name }) => name)).toEqual(['a']);
			// No transaction is left open.
			await expect(worker.exec('BEGIN; COMMIT;')).resolves.toBeUndefined();
		});

		it('should replace the node types when the n8n version changes, also with the same ETag', async () => {
			const worker = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));
			await worker.syncNodeTypes();
			worker.initialize({ ...context, version: '2.0.1' });
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));

			await worker.syncNodeTypes();

			expect(mocks.broadcasts).toHaveLength(2);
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

		it('should not store a translation fetched before a replace', async () => {
			const worker = await startOwner({ ...context, locale: 'de' });
			const translation = Promise.withResolvers<Response>();
			fetchMock
				.mockReturnValueOnce(translation.promise)
				.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]))
				.mockResolvedValueOnce(Response.json({ data: [nodeType('a', 1, 'new')] }));

			const read = worker.getNodesInformation([{ name: 'a', version: 1 }]);
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
			await worker.syncNodeTypes();
			translation.resolve(Response.json({ data: [nodeType('a', 1, 'old')] }));
			await read;

			const [description] = await worker.getNodesInformation([{ name: 'a', version: 1 }]);
			expect(description.description).toBe('new');
			expect(fetchMock).toHaveBeenCalledTimes(3);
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
		/** A first owner creates the pool and the database, then frees them, as a tab that closed. */
		async function createDatabase() {
			const first = await startOwner();
			fetchMock.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]));
			await first.syncNodeTypes();
			await first.close();
			mocks.vfsCreated.mockClear();
		}

		async function holdPoolFileForFirstOpen(busyErrorName: string) {
			const pool = await opfs.getDirectoryHandle(`${DATA_VFS_PREFIX}-${BUILD}`);
			const [, , handle] = [...pool.children.values()];
			if (!(handle instanceof FakeFileHandle)) throw new Error('Expected a pool file');

			handle.file.locked = true;
			handle.file.busyErrorName = busyErrorName;
			const open = handle.createSyncAccessHandle.bind(handle);
			vi.spyOn(handle, 'createSyncAccessHandle').mockImplementationOnce(async () => {
				try {
					return await open();
				} finally {
					handle.file.locked = false;
				}
			});
		}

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
			expect(mocks.vfsCreated).toHaveBeenCalledTimes(1);

			await first.close();
			await secondOwner;

			expect(mocks.vfsCreated).toHaveBeenCalledTimes(2);
		});

		it('should open the database after one file of the pool was still held, with no handle left over', async () => {
			await createDatabase();
			await holdPoolFileForFirstOpen('NoModificationAllowedError');
			const worker = await startWorker();

			await worker.whenOwner();
			worker.initialize(context);

			expect(mocks.vfsCreated).toHaveBeenCalledTimes(2);
			expect((await worker.getAllNodeTypes()).nodeTypes.map(({ name }) => name)).toEqual(['a']);
		});

		it('should free every handle and the lock when a file of the pool stays held', async () => {
			await createDatabase();
			const [, , heldFile] = poolFiles();
			heldFile.locked = true;
			const worker = await startWorker();

			await expect(worker.whenOwner()).rejects.toThrow('The file is in use');

			expect(mocks.vfsCreated).toHaveBeenCalledTimes(5);
			expect(poolFiles().filter((file) => file.locked)).toEqual([heldFile]);
			let granted = false;
			await locks.request(withBuildScope(DATA_DB_LOCK, BUILD), () => {
				granted = true;
			});
			expect(granted).toBe(true);
		});

		it('should free every handle when the database does not open', async () => {
			await createDatabase();
			// Damage the database file, after the pool's header of each file.
			for (const file of poolFiles()) file.data.fill(0xff, 4096);
			const worker = await startWorker();

			await expect(worker.whenOwner()).rejects.toThrow();

			expect(poolFiles().some((file) => file.locked)).toBe(false);
		});

		it('should take the OPFS handles again when Safari reports them as held', async () => {
			await createDatabase();
			await holdPoolFileForFirstOpen('InvalidStateError');
			const worker = await startWorker();

			await worker.whenOwner();

			expect(mocks.vfsCreated).toHaveBeenCalledTimes(2);
		});

		it('should try to open again on the next call after a failed open', async () => {
			await createDatabase();
			const [, , heldFile] = poolFiles();
			heldFile.locked = true;
			const worker = await startWorker();
			await expect(worker.whenOwner()).rejects.toThrow('The file is in use');

			heldFile.locked = false;

			await expect(worker.whenOwner()).resolves.toBeUndefined();
		});

		it('should open the database again after close()', async () => {
			const worker = await startOwner();
			await worker.close();

			await worker.whenOwner();
			worker.initialize(context);

			await expect(worker.getAllNodeTypes()).resolves.toEqual({ etag: null, nodeTypes: [] });
		});

		it('should not try again after another error', async () => {
			Object.defineProperty(navigator, 'storage', {
				value: { getDirectory: async () => await Promise.reject(new Error('no OPFS')) },
				configurable: true,
			});
			const worker = await startWorker();

			await expect(worker.whenOwner()).rejects.toThrow('no OPFS');
			expect(mocks.vfsCreated).toHaveBeenCalledTimes(1);
		});

		it('should open the databases of two builds at the same time, each in its own directory', async () => {
			const older = await startOwner(context, 'index-build1.js');
			const newer = await startOwner(context, 'index-build2.js');
			fetchMock
				.mockResolvedValueOnce(nodesJson('"e1"', [nodeType('a', 1)]))
				.mockResolvedValueOnce(nodesJson('"e2"', [nodeType('b', 1)]));

			await older.syncNodeTypes();
			await newer.syncNodeTypes();

			expect((await older.getAllNodeTypes()).etag).toBe('"e1"');
			expect((await newer.getAllNodeTypes()).etag).toBe('"e2"');
			// The older build still holds its directory, so the newer one keeps it.
			expect(directoryOf('index-build1.js')).toBeDefined();
		});

		it('should remove the databases of other builds that no worker holds', async () => {
			await createDatabase();
			await opfs.getDirectoryHandle(DATA_VFS_PREFIX, { create: true });

			await startOwner(context, 'index-build2.js');

			await vi.waitFor(() => {
				expect(directoryOf(BUILD)).toBeUndefined();
				expect(opfs.children.has(DATA_VFS_PREFIX)).toBe(false);
			});
			expect(directoryOf('index-build2.js')).toBeDefined();
		});
	});
});
