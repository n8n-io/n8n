import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import * as nodeTypesApi from '@n8n/rest-api-client/api/nodeTypes';
import type { INodeTypeDescription } from 'n8n-workflow';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

const mocks = vi.hoisted(() => ({ workersModuleLoaded: vi.fn() }));

// The factory runs only when the store imports `@/app/workers`, which starts the workers.
vi.mock('@/app/workers', () => {
	mocks.workersModuleLoaded();
	return {};
});
vi.mock('@/app/workers/isDataWorkerEnabled', () => ({ isDataWorkerEnabled: () => false }));
vi.mock('@n8n/rest-api-client/api/nodeTypes');

describe('useNodeTypesStore with the data worker off', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('should load node types over REST and never load the worker module', async () => {
		const nodeType = { name: 'n8n-nodes-base.set', version: 1 } as INodeTypeDescription;
		vi.mocked(nodeTypesApi.getNodeTypes).mockResolvedValue([nodeType]);
		vi.mocked(nodeTypesApi.getNodesInformation).mockResolvedValue([nodeType]);
		const store = useNodeTypesStore();

		await store.loadNodeTypesIfNotLoaded();
		await store.getNodesInformation([{ name: nodeType.name, version: 1 }]);
		await store.removeNodeTypes([nodeType]);

		expect(nodeTypesApi.getNodeTypes).toHaveBeenCalled();
		expect(nodeTypesApi.getNodesInformation).toHaveBeenCalled();
		expect(mocks.workersModuleLoaded).not.toHaveBeenCalled();
	});
});
