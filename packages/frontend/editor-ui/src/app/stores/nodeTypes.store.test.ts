import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { NodeConnectionTypes } from 'n8n-workflow';
import type { INodeTypeDescription } from 'n8n-workflow';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import * as nodeTypesApi from '@n8n/rest-api-client/api/nodeTypes';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import type { CommunityNodeType, User } from '@n8n/api-types';

const mocks = vi.hoisted(() => ({
	rootStore: {
		baseUrl: 'http://localhost:5678/',
		restApiContext: { baseUrl: 'http://localhost:5678', pushRef: 'test' },
		defaultLocale: 'en',
		versionCli: '2.0.0',
	},
	dataWorkerEnabled: false,
	syncNodeTypes: vi.fn(),
	getAllNodeTypes: vi.fn(),
	getNodesInformation: vi.fn(),
}));

vi.mock('@/app/workers/isDataWorkerEnabled', () => ({
	isDataWorkerEnabled: () => mocks.dataWorkerEnabled,
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: vi.fn(() => mocks.rootStore),
}));

vi.mock('@/app/workers', () => ({
	syncNodeTypes: mocks.syncNodeTypes,
	getAllNodeTypes: mocks.getAllNodeTypes,
	getNodesInformation: mocks.getNodesInformation,
}));

vi.mock('@n8n/rest-api-client/api/nodeTypes');

function makeNodeType(
	overrides: Partial<INodeTypeDescription> & Pick<INodeTypeDescription, 'name' | 'outputs'>,
): INodeTypeDescription {
	return {
		displayName: overrides.name,
		group: ['transform'],
		description: '',
		version: 1,
		defaults: {},
		inputs: ['main'],
		properties: [],
		...overrides,
	} as INodeTypeDescription;
}

describe('useNodeTypesStore', () => {
	let store: ReturnType<typeof useNodeTypesStore>;

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: true }));
		store = useNodeTypesStore();
	});

	describe('isNodeTypeUnavailable', () => {
		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			store = useNodeTypesStore();
			store.setNodeTypes([makeNodeType({ name: 'n8n-nodes-test.loaded', outputs: ['main'] })]);
		});

		it('should return false for a loaded node type', () => {
			expect(store.isNodeTypeUnavailable('n8n-nodes-test.loaded')).toBe(false);
		});

		it('should return false for a loaded node type named with the preview token', () => {
			expect(store.isNodeTypeUnavailable('n8n-nodes-preview-test.loaded')).toBe(false);
		});

		it('should return true for a node type that is not loaded', () => {
			expect(store.isNodeTypeUnavailable('n8n-nodes-test.missing')).toBe(true);
		});

		it('should return false before any node types are loaded', () => {
			store.nodeTypes = {};

			expect(store.isNodeTypeUnavailable('n8n-nodes-test.missing')).toBe(false);
		});

		it('should return false for a vetted community node type that is not installed', async () => {
			vi.spyOn(useSettingsStore(), 'isCommunityNodesFeatureEnabled', 'get').mockReturnValue(true);
			vi.mocked(nodeTypesApi.fetchCommunityNodeTypes).mockResolvedValueOnce([
				{ name: 'n8n-nodes-vetted.node', nodeDescription: { name: 'n8n-nodes-vetted.node' } },
			] as CommunityNodeType[]);
			await store.fetchCommunityNodePreviews();

			expect(store.isNodeTypeUnavailable('n8n-nodes-vetted.node')).toBe(false);
		});
	});

	describe('loadCommunityNodePreviewsIfNotLoaded', () => {
		it('sends one request until a package changes', async () => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			store = useNodeTypesStore();
			vi.spyOn(useSettingsStore(), 'isCommunityNodesFeatureEnabled', 'get').mockReturnValue(true);
			vi.mocked(nodeTypesApi.fetchCommunityNodeTypes)
				.mockClear()
				.mockResolvedValue([{ name: 'n8n-nodes-test.node' } as CommunityNodeType]);

			await Promise.all([
				store.loadCommunityNodePreviewsIfNotLoaded(),
				store.loadCommunityNodePreviewsIfNotLoaded(),
			]);
			await store.loadCommunityNodePreviewsIfNotLoaded();

			expect(nodeTypesApi.fetchCommunityNodeTypes).toHaveBeenCalledTimes(1);

			store.invalidateCommunityNodePreviews();
			await store.loadCommunityNodePreviewsIfNotLoaded();
			await store.loadCommunityNodePreviewsIfNotLoaded();

			expect(nodeTypesApi.fetchCommunityNodeTypes).toHaveBeenCalledTimes(2);
		});
	});

	describe('visibleNodeTypes module gating', () => {
		const DATA_TABLE = 'n8n-nodes-base.dataTable';
		const MESSAGE_AN_AGENT = 'n8n-nodes-base.messageAnAgent';
		const decisionNodes = [
			'n8n-nodes-base.agentDecisionTrigger',
			'n8n-nodes-base.agentDecisionResponse',
		];

		let activeModules: string[];

		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			store = useNodeTypesStore();
			store.setNodeTypes([
				makeNodeType({ name: 'n8n-nodes-test.plain', outputs: ['main'] }),
				makeNodeType({ name: DATA_TABLE, outputs: ['main'] }),
				makeNodeType({ name: MESSAGE_AN_AGENT, outputs: ['main'] }),
				...decisionNodes.map((name) => makeNodeType({ name, outputs: ['main'] })),
			]);

			activeModules = ['data-table', 'agents'];
			const settingsStore = useSettingsStore();
			vi.spyOn(settingsStore, 'isModuleActive').mockImplementation((name) =>
				activeModules.includes(name),
			);
			vi.spyOn(settingsStore, 'isAgentsEnabled', 'get').mockImplementation(() =>
				activeModules.includes('agents'),
			);
		});

		const visibleNames = () => store.visibleNodeTypes.map((nodeType) => nodeType.name);

		it('should list module-gated nodes while their modules are enabled', () => {
			expect(visibleNames()).toEqual(
				expect.arrayContaining(['n8n-nodes-test.plain', DATA_TABLE, MESSAGE_AN_AGENT]),
			);
		});

		it('should hide the Data table node while the data-table module is inactive', () => {
			activeModules = ['agents'];

			expect(visibleNames()).not.toContain(DATA_TABLE);
			expect(visibleNames()).toContain(MESSAGE_AN_AGENT);
			expect(store.isNodeTypeModuleDisabled(DATA_TABLE)).toBe(true);
		});

		it('should hide the Message an Agent node while agents are disabled', () => {
			activeModules = ['data-table'];

			expect(visibleNames()).not.toContain(MESSAGE_AN_AGENT);
			expect(visibleNames()).toContain(DATA_TABLE);
			expect(store.isNodeTypeModuleDisabled(MESSAGE_AN_AGENT)).toBe(true);
		});

		it('only offers the approval nodes when Agents and the approval module are enabled', () => {
			const settingsStore = useSettingsStore();
			const gate = vi
				.spyOn(settingsStore, 'isAgentModuleActive')
				.mockImplementation(
					(feature) =>
						feature === 'approval' &&
						activeModules.includes('agents') &&
						activeModules.includes(feature),
				);

			for (const name of decisionNodes) expect(visibleNames()).not.toContain(name);

			activeModules = ['agents', 'approval'];
			for (const name of decisionNodes) expect(store.isNodeTypeModuleDisabled(name)).toBe(false);
			expect(gate).toHaveBeenCalledWith('approval');

			activeModules = ['approval'];
			for (const name of decisionNodes) expect(store.isNodeTypeModuleDisabled(name)).toBe(true);
		});

		it('should never treat a node type without a module as disabled', () => {
			activeModules = [];

			expect(store.isNodeTypeModuleDisabled('n8n-nodes-test.plain')).toBe(false);
		});
	});

	describe('deprecated node types', () => {
		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			store = useNodeTypesStore();
			store.setNodeTypes([
				makeNodeType({ name: 'n8n-nodes-test.plain', outputs: ['main'] }),
				makeNodeType({ name: 'n8n-nodes-test.deprecated', outputs: ['main'], deprecated: true }),
			]);
		});

		it('should report whether a node type version is deprecated', () => {
			expect(store.isNodeDeprecated({ type: 'n8n-nodes-test.deprecated', typeVersion: 1 })).toBe(
				true,
			);
			expect(store.isNodeDeprecated({ type: 'n8n-nodes-test.plain', typeVersion: 1 })).toBe(false);
		});

		it('should omit deprecated node types from visibleNodeTypes', () => {
			const visibleNames = store.visibleNodeTypes.map((nodeType) => nodeType.name);

			expect(visibleNames).toContain('n8n-nodes-test.plain');
			expect(visibleNames).not.toContain('n8n-nodes-test.deprecated');
		});
	});

	describe('isModelNode', () => {
		it('should return true for a node that outputs AiLanguageModel', () => {
			const nodeType = makeNodeType({
				name: '@n8n/n8n-nodes-langchain.lmChatOpenRouter',
				outputs: [NodeConnectionTypes.AiLanguageModel],
			});

			store.nodeTypes = {
				[nodeType.name]: { [nodeType.version as number]: nodeType },
			};

			expect(store.isModelNode(nodeType.name)).toBe(true);
		});

		it('should return true when outputs contain object format with AiLanguageModel type', () => {
			const nodeType = makeNodeType({
				name: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
				outputs: [{ type: NodeConnectionTypes.AiLanguageModel, displayName: 'Model' }],
			});

			store.nodeTypes = {
				[nodeType.name]: { [nodeType.version as number]: nodeType },
			};

			expect(store.isModelNode(nodeType.name)).toBe(true);
		});

		it('should return false for a node that outputs Main', () => {
			const nodeType = makeNodeType({
				name: 'n8n-nodes-base.httpRequest',
				outputs: [NodeConnectionTypes.Main],
			});

			store.nodeTypes = {
				[nodeType.name]: { [nodeType.version as number]: nodeType },
			};

			expect(store.isModelNode(nodeType.name)).toBe(false);
		});

		it('should return false for a tool node', () => {
			const nodeType = makeNodeType({
				name: '@n8n/n8n-nodes-langchain.toolCalculator',
				outputs: [NodeConnectionTypes.AiTool],
			});

			store.nodeTypes = {
				[nodeType.name]: { [nodeType.version as number]: nodeType },
			};

			expect(store.isModelNode(nodeType.name)).toBe(false);
		});

		it('should return false for an unknown node type', () => {
			expect(store.isModelNode('nonexistent.node')).toBe(false);
		});
	});

	describe('isToolNode', () => {
		it('should return true for a node that outputs AiTool', () => {
			const nodeType = makeNodeType({
				name: '@n8n/n8n-nodes-langchain.toolCalculator',
				outputs: [NodeConnectionTypes.AiTool],
			});

			store.nodeTypes = {
				[nodeType.name]: { [nodeType.version as number]: nodeType },
			};

			expect(store.isToolNode(nodeType.name)).toBe(true);
		});

		it('should return false for a model node', () => {
			const nodeType = makeNodeType({
				name: '@n8n/n8n-nodes-langchain.lmChatOpenRouter',
				outputs: [NodeConnectionTypes.AiLanguageModel],
			});

			store.nodeTypes = {
				[nodeType.name]: { [nodeType.version as number]: nodeType },
			};

			expect(store.isToolNode(nodeType.name)).toBe(false);
		});

		it('should return false for a regular main node', () => {
			const nodeType = makeNodeType({
				name: 'n8n-nodes-base.httpRequest',
				outputs: [NodeConnectionTypes.Main],
			});

			store.nodeTypes = {
				[nodeType.name]: { [nodeType.version as number]: nodeType },
			};

			expect(store.isToolNode(nodeType.name)).toBe(false);
		});

		it('should return false for an unknown node type', () => {
			expect(store.isToolNode('nonexistent.node')).toBe(false);
		});
	});

	describe('setNodeTypes / removeNodeTypes', () => {
		const nodeType = makeNodeType({
			name: 'n8n-nodes-base.testNode',
			outputs: [NodeConnectionTypes.Main],
		});

		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
		});

		it('should update computed dependents when the catalog is replaced', async () => {
			const store = useNodeTypesStore();

			// Read before writing so the computeds cache and track the catalog ref
			expect(store.allNodeTypes).toEqual([]);
			expect(store.getNodeType(nodeType.name)).toBeNull();

			store.setNodeTypes([nodeType]);

			expect(store.allNodeTypes).toEqual([nodeType]);
			expect(store.getNodeType(nodeType.name)).toEqual(nodeType);

			await store.removeNodeTypes([nodeType]);

			expect(store.allNodeTypes).toEqual([]);
			expect(store.getNodeType(nodeType.name)).toBeNull();
		});
	});

	describe('getNodeTypes', () => {
		const restNode = makeNodeType({
			name: 'n8n-nodes-base.restNode',
			outputs: [NodeConnectionTypes.Main],
		});
		const dbNode = makeNodeType({
			name: 'n8n-nodes-base.dbNode',
			outputs: [NodeConnectionTypes.Main],
		});

		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			vi.clearAllMocks();
			mocks.dataWorkerEnabled = false;
			mocks.rootStore.defaultLocale = 'en';
			vi.mocked(nodeTypesApi.getNodeTypes).mockResolvedValue([restNode]);
			mocks.syncNodeTypes.mockResolvedValue(undefined);
			mocks.getAllNodeTypes.mockResolvedValue({ etag: 'e1', nodeTypes: [dbNode] });
		});

		it('should load the node types of a language that the instance offers', async () => {
			mocks.rootStore.defaultLocale = 'es';
			useSettingsStore().settings.availableLocales = [{ code: 'en' }, { code: 'es' }];
			const store = useNodeTypesStore();

			await store.getNodeTypes();

			expect(nodeTypesApi.getNodeTypes).toHaveBeenCalledWith(mocks.rootStore.baseUrl, 'es');
		});

		it('should load node types from REST when the data worker is disabled', async () => {
			const store = useNodeTypesStore();

			await store.getNodeTypes();

			expect(nodeTypesApi.getNodeTypes).toHaveBeenCalledWith(mocks.rootStore.baseUrl, undefined);
			expect(mocks.getAllNodeTypes).not.toHaveBeenCalled();
			expect(store.nodeTypes[restNode.name]).toBeDefined();
		});

		it('should sync the data worker, then read the node types from it, when the data worker is enabled', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();

			await store.getNodeTypes();

			expect(mocks.syncNodeTypes).toHaveBeenCalled();
			expect(mocks.getAllNodeTypes).toHaveBeenCalled();
			expect(mocks.syncNodeTypes.mock.invocationCallOrder[0]).toBeLessThan(
				mocks.getAllNodeTypes.mock.invocationCallOrder[0],
			);
			expect(nodeTypesApi.getNodeTypes).not.toHaveBeenCalled();
			expect(store.nodeTypes[dbNode.name]).toBeDefined();
		});

		it('should reject, and not use REST, when the data worker holds no node types', async () => {
			mocks.dataWorkerEnabled = true;
			mocks.getAllNodeTypes.mockResolvedValue({ etag: 'e1', nodeTypes: [] });
			const store = useNodeTypesStore();

			await expect(store.getNodeTypes()).rejects.toThrow('The data worker holds no node types');

			expect(nodeTypesApi.getNodeTypes).not.toHaveBeenCalled();
		});

		it('should reject with the cause, and not use REST, when the sync fails', async () => {
			mocks.dataWorkerEnabled = true;
			const error = new Error('worker unavailable');
			mocks.syncNodeTypes.mockRejectedValue(error);
			const store = useNodeTypesStore();

			await expect(store.getNodeTypes()).rejects.toBe(error);

			expect(nodeTypesApi.getNodeTypes).not.toHaveBeenCalled();
		});

		it('should replace the cache, so a type the data worker no longer has leaves it', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();
			await store.getNodeTypes();
			mocks.getAllNodeTypes.mockResolvedValue({ etag: 'e2', nodeTypes: [restNode] });

			await store.getNodeTypes();

			expect(store.nodeTypes[dbNode.name]).toBeUndefined();
			expect(store.nodeTypes[restNode.name]).toBeDefined();
		});

		it('should throw from setNodeTypes and keep the cache when the data worker is enabled', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();
			await store.getNodeTypes();

			expect(() => store.setNodeTypes([restNode])).toThrow(
				'Node types can only come from the data worker',
			);
			expect(Object.keys(store.nodeTypes)).toEqual([dbNode.name]);
		});

		it('should sync the data worker before it changes the cache when a node type is removed', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();
			await store.getNodeTypes();
			vi.clearAllMocks();
			mocks.getAllNodeTypes.mockResolvedValue({ etag: 'e2', nodeTypes: [restNode] });

			await store.removeNodeTypes([dbNode]);

			expect(mocks.syncNodeTypes.mock.invocationCallOrder[0]).toBeLessThan(
				mocks.getAllNodeTypes.mock.invocationCallOrder[0],
			);
			expect(store.nodeTypes[dbNode.name]).toBeUndefined();
			expect(nodeTypesApi.getNodeTypes).not.toHaveBeenCalled();
		});

		it('should replace the cache once when another tab changed the node types', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();
			await store.getNodeTypes();
			mocks.getAllNodeTypes.mockClear();
			mocks.getAllNodeTypes.mockResolvedValue({ etag: 'e2', nodeTypes: [restNode] });

			store.onDataWorkerNodeTypesChanged('e2');
			await vi.waitFor(() => expect(store.nodeTypes[restNode.name]).toBeDefined());

			expect(mocks.getAllNodeTypes).toHaveBeenCalledTimes(1);
			expect(store.nodeTypes[dbNode.name]).toBeUndefined();
			expect(mocks.syncNodeTypes).toHaveBeenCalledTimes(1);
		});

		it('should not read again for a change notice with the ETag of the cache', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();
			await store.getNodeTypes();
			mocks.getAllNodeTypes.mockClear();

			store.onDataWorkerNodeTypesChanged('e1');
			// A read would start after the worker module loads.
			await vi.dynamicImportSettled();

			expect(mocks.getAllNodeTypes).not.toHaveBeenCalled();
		});

		it('should read again for a change notice without an ETag', async () => {
			mocks.dataWorkerEnabled = true;
			mocks.getAllNodeTypes.mockResolvedValue({ etag: null, nodeTypes: [dbNode] });
			const store = useNodeTypesStore();
			await store.getNodeTypes();
			mocks.getAllNodeTypes.mockClear();
			mocks.getAllNodeTypes.mockResolvedValue({ etag: null, nodeTypes: [restNode] });

			store.onDataWorkerNodeTypesChanged(null);
			await vi.waitFor(() => expect(store.nodeTypes[restNode.name]).toBeDefined());

			expect(mocks.getAllNodeTypes).toHaveBeenCalledTimes(1);
		});

		it('should keep a removed node type that the data worker still has', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();
			await store.getNodeTypes();

			// The worker still lists the type, for example after a failed community package update.
			await store.removeNodeTypes([dbNode]);

			expect(store.nodeTypes[dbNode.name]).toBeDefined();
			expect(mocks.syncNodeTypes).toHaveBeenCalledTimes(2);
		});

		it('should reject with the cause, and not use REST, when the read from the data worker fails', async () => {
			mocks.dataWorkerEnabled = true;
			const error = new Error('read failed');
			mocks.getAllNodeTypes.mockRejectedValue(error);
			const store = useNodeTypesStore();

			await expect(store.getNodeTypes()).rejects.toBe(error);

			expect(nodeTypesApi.getNodeTypes).not.toHaveBeenCalled();
		});

		it('should keep the cache of the newest read when an older read ends last', async () => {
			mocks.dataWorkerEnabled = true;
			const older = Promise.withResolvers<{ etag: string; nodeTypes: INodeTypeDescription[] }>();
			mocks.getAllNodeTypes
				.mockReturnValueOnce(older.promise)
				.mockResolvedValueOnce({ etag: 'e2', nodeTypes: [restNode] });
			const store = useNodeTypesStore();

			const first = store.getNodeTypes();
			await vi.waitFor(() => expect(mocks.getAllNodeTypes).toHaveBeenCalledTimes(1));
			await store.getNodeTypes();
			older.resolve({ etag: 'e1', nodeTypes: [dbNode] });
			await first;

			expect(store.nodeTypes[restNode.name]).toBeDefined();
			expect(store.nodeTypes[dbNode.name]).toBeUndefined();
		});
	});

	describe('loadNodeTypesIfNotLoaded', () => {
		const restNode = makeNodeType({
			name: 'n8n-nodes-base.restNode',
			outputs: [NodeConnectionTypes.Main],
		});

		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			vi.clearAllMocks();
			mocks.dataWorkerEnabled = false;
			mocks.syncNodeTypes.mockResolvedValue(undefined);
			mocks.getAllNodeTypes.mockResolvedValue({ etag: 'e1', nodeTypes: [restNode] });
		});

		it('should share one request between calls that start together', async () => {
			const { promise, resolve } = Promise.withResolvers<INodeTypeDescription[]>();
			vi.mocked(nodeTypesApi.getNodeTypes).mockReturnValueOnce(promise);
			const store = useNodeTypesStore();

			const first = store.loadNodeTypesIfNotLoaded();
			const second = store.loadNodeTypesIfNotLoaded();
			resolve([restNode]);
			await Promise.all([first, second]);

			expect(nodeTypesApi.getNodeTypes).toHaveBeenCalledTimes(1);
			expect(store.nodeTypes[restNode.name]).toBeDefined();
		});

		it('should reject every caller of a failed load, and retry on the next call', async () => {
			const error = new Error('node types');
			vi.mocked(nodeTypesApi.getNodeTypes)
				.mockRejectedValueOnce(error)
				.mockResolvedValueOnce([restNode]);
			const store = useNodeTypesStore();

			const first = store.loadNodeTypesIfNotLoaded();
			const second = store.loadNodeTypesIfNotLoaded();
			await expect(first).rejects.toBe(error);
			await expect(second).rejects.toBe(error);
			expect(nodeTypesApi.getNodeTypes).toHaveBeenCalledTimes(1);

			await store.loadNodeTypesIfNotLoaded();

			expect(nodeTypesApi.getNodeTypes).toHaveBeenCalledTimes(2);
			expect(store.nodeTypes[restNode.name]).toBeDefined();
		});

		it('should send no request when the node types are already loaded', async () => {
			const store = useNodeTypesStore();
			store.setNodeTypes([restNode]);

			await store.loadNodeTypesIfNotLoaded();

			expect(nodeTypesApi.getNodeTypes).not.toHaveBeenCalled();
		});

		it('should load the node types again when a user of a different language signs in', async () => {
			mocks.rootStore.defaultLocale = 'en';
			vi.mocked(nodeTypesApi.getNodeTypes).mockResolvedValue([restNode]);
			useSettingsStore().settings.availableLocales = [{ code: 'en' }, { code: 'fr' }];
			const store = useNodeTypesStore();
			await store.loadNodeTypesIfNotLoaded();

			const usersStore = useUsersStore();
			usersStore.addUsers([{ id: '1', settings: { locale: 'fr' } } as User]);
			usersStore.currentUserId = '1';
			await store.loadNodeTypesIfNotLoaded();
			await store.loadNodeTypesIfNotLoaded();

			expect(vi.mocked(nodeTypesApi.getNodeTypes).mock.calls).toEqual([
				[mocks.rootStore.baseUrl, undefined],
				[mocks.rootStore.baseUrl, 'fr'],
			]);
		});

		it('should sync the data worker once for calls that start together', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();

			await Promise.all([store.loadNodeTypesIfNotLoaded(), store.loadNodeTypesIfNotLoaded()]);

			expect(mocks.syncNodeTypes).toHaveBeenCalledTimes(1);
			expect(store.nodeTypes[restNode.name]).toBeDefined();
		});
	});

	describe('getNodesInformation', () => {
		const nodeInfo = { name: 'n8n-nodes-base.set', version: 1 };
		const otherInfo = { name: 'n8n-nodes-base.if', version: 1 };
		const dbNode = makeNodeType({ name: nodeInfo.name, outputs: [NodeConnectionTypes.Main] });
		const restNode = makeNodeType({ name: otherInfo.name, outputs: [NodeConnectionTypes.Main] });

		beforeEach(() => {
			setActivePinia(createTestingPinia({ stubActions: false }));
			vi.clearAllMocks();
			mocks.dataWorkerEnabled = false;
			mocks.rootStore.defaultLocale = 'en';
			vi.mocked(nodeTypesApi.getNodesInformation).mockResolvedValue([restNode]);
			mocks.getNodesInformation.mockResolvedValue([dbNode]);
		});

		it.each(['en', 'de'])(
			'should read from the data worker, and not use REST, for the locale %s',
			async (locale) => {
				mocks.dataWorkerEnabled = true;
				mocks.rootStore.defaultLocale = locale;
				const store = useNodeTypesStore();

				const result = await store.getNodesInformation([nodeInfo]);

				expect(mocks.getNodesInformation).toHaveBeenCalledWith([nodeInfo]);
				expect(nodeTypesApi.getNodesInformation).not.toHaveBeenCalled();
				expect(result).toEqual([dbNode]);
				expect(store.nodeTypes[dbNode.name]).toBeDefined();
			},
		);

		it('should leave out a type the data worker does not know, and not use REST', async () => {
			mocks.dataWorkerEnabled = true;
			const store = useNodeTypesStore();

			const result = await store.getNodesInformation([nodeInfo, otherInfo]);

			expect(nodeTypesApi.getNodesInformation).not.toHaveBeenCalled();
			expect(result).toEqual([dbNode]);
		});

		it('should use REST when the data worker is disabled', async () => {
			const store = useNodeTypesStore();

			await store.getNodesInformation([nodeInfo]);

			expect(mocks.getNodesInformation).not.toHaveBeenCalled();
			expect(nodeTypesApi.getNodesInformation).toHaveBeenCalledWith(
				mocks.rootStore.restApiContext,
				[nodeInfo],
			);
		});
	});
});
