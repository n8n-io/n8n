import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, type MockedStore } from '@/__tests__/utils';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { createTestingPinia } from '@pinia/testing';
import type { INodeUi } from '@/Interface';
import { defineComponent } from 'vue';
import { useNodeUsesGatewayCredits } from './useNodeUsesGatewayCredits';

const WORKFLOW_ID = 'test-workflow-id';

const TestComponent = defineComponent({
	setup() {
		return { usesGatewayCredits: useNodeUsesGatewayCredits(() => 'Read web page') };
	},
	template: '<span data-test-id="uses-gateway-credits">{{ usesGatewayCredits }}</span>',
});

const renderComponent = createComponentRenderer(TestComponent, {
	pinia: createTestingPinia(),
});

describe('useNodeUsesGatewayCredits', () => {
	let aiGatewayStore: MockedStore<typeof useAiGatewayStore>;
	let workflowDocumentStore: ReturnType<typeof useWorkflowDocumentStore>;

	const node = {
		name: 'Read web page',
		type: '@n8n/mcp-registry.n8nConnectReadWebPage',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: {
			n8nConnectReadWebPageMcpAiGatewayApi: {
				id: null,
				name: 'Gateway credits',
				__aiGatewayManaged: true,
			},
		},
	} as unknown as INodeUi;

	beforeEach(() => {
		mockedStore(useWorkflowsStore).workflowId = WORKFLOW_ID;
		aiGatewayStore = mockedStore(useAiGatewayStore);
		workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(WORKFLOW_ID));
	});

	// The store owns the rule: a node runs on Gateway credits when one credential is managed.
	it('asks the store about the named node of the workflow', () => {
		vi.mocked(workflowDocumentStore.getNodeByName).mockReturnValue(node);
		aiGatewayStore.hasGatewayManagedCredential.mockReturnValue(true);

		const { getByTestId } = renderComponent();

		expect(getByTestId('uses-gateway-credits')).toHaveTextContent('true');
		expect(workflowDocumentStore.getNodeByName).toHaveBeenCalledWith('Read web page');
		expect(aiGatewayStore.hasGatewayManagedCredential).toHaveBeenCalledWith(node);
	});

	it('is false for a node that the workflow does not have', () => {
		vi.mocked(workflowDocumentStore.getNodeByName).mockReturnValue(null);
		aiGatewayStore.hasGatewayManagedCredential.mockReturnValue(false);

		const { getByTestId } = renderComponent();

		expect(getByTestId('uses-gateway-credits')).toHaveTextContent('false');
		expect(aiGatewayStore.hasGatewayManagedCredential).toHaveBeenCalledWith(null);
	});
});
