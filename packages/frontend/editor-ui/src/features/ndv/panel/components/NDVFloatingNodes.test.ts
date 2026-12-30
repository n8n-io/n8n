import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';
import { NodeConnectionTypes, type IConnections } from 'n8n-workflow';
import { setActivePinia } from 'pinia';
import { shallowRef } from 'vue';

import { createTestNode, createTestWorkflow, defaultNodeDescriptions } from '@/__tests__/mocks';
import { createComponentRenderer } from '@/__tests__/render';
import { SET_NODE_TYPE } from '@/app/constants';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';

import NDVFloatingNodes from './NDVFloatingNodes.vue';

const nodes = ['Previous', 'Current', 'Next', 'Parent'].map((name) =>
	createTestNode({ id: name, name, type: SET_NODE_TYPE }),
);

const main = (node: string) => ({
	[NodeConnectionTypes.Main]: [[{ node, type: NodeConnectionTypes.Main, index: 0 }]],
});
const connections: IConnections = {
	Previous: main('Current'),
	Current: {
		...main('Next'),
		[NodeConnectionTypes.AiTool]: [
			[{ node: 'Parent', type: NodeConnectionTypes.AiTool, index: 0 }],
		],
	},
};

const render = (rootNode = 'Current') => {
	const pinia = createTestingPinia({ stubActions: false });
	setActivePinia(pinia);
	useNodeTypesStore().setNodeTypes(defaultNodeDescriptions);
	const workflow = createTestWorkflow({ nodes, connections });
	const documentStore = useWorkflowDocumentStore(createWorkflowDocumentId(workflow.id));
	documentStore.hydrate(workflow);

	return createComponentRenderer(NDVFloatingNodes, {
		pinia,
		global: { provide: { [WorkflowDocumentStoreKey as symbol]: shallowRef(documentStore) } },
	})({ props: { rootNode: nodes.find(({ name }) => name === rootNode)! } });
};

const modifiers = { shiftKey: true, altKey: true, metaKey: true };

describe('NDVFloatingNodes', () => {
	it.each([
		{ key: 'ArrowLeft', node: 'Previous', placement: 'inputMain' },
		{ key: 'ArrowRight', node: 'Next', placement: 'outputMain' },
		{ key: 'ArrowUp', node: 'Parent', placement: 'outputSub' },
	])('selects $node with a click and with $key', async ({ key, node, placement }) => {
		const { emitted, getAllByTestId } = render();
		const floatingNode = getAllByTestId('floating-node').find(
			(element) => element.dataset.nodePlacement === placement,
		)!;

		await fireEvent.click(floatingNode);
		await fireEvent.keyDown(document, { key, ...modifiers });
		await fireEvent.keyDown(document, { key, ...modifiers, metaKey: false, ctrlKey: true });

		expect(emitted('switchSelectedNode')).toEqual([[node], [node], [node]]);
	});

	it.each([
		{ reason: 'a modifier is missing', rootNode: 'Current', options: { shiftKey: false } },
		{ reason: 'no node is on that side', rootNode: 'Next', options: {} },
	])('ignores the arrow key when $reason', async ({ rootNode, options }) => {
		const { emitted } = render(rootNode);

		await fireEvent.keyDown(document, { key: 'ArrowRight', ...modifiers, ...options });

		expect(emitted('switchSelectedNode')).toBeUndefined();
	});
});
