import type { AiGatewayConfigDto } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createPinia, setActivePinia } from 'pinia';
import {
	NodeConnectionTypes,
	type INodeTypeDescription,
	type NodeConnectionType,
} from 'n8n-workflow';

import {
	AI_CATEGORY_LANGUAGE_MODELS,
	AI_CATEGORY_MCP_NODES,
	AI_CATEGORY_OTHER_TOOLS,
	AI_CATEGORY_TOOLS,
	AI_MCP_TOOL_NODE_TYPE,
	AI_SUBCATEGORY,
	DEFAULT_SUBCATEGORY,
	TRIGGER_NODE_CREATOR_VIEW,
} from '@/app/constants';
import { mockNodeTypeDescription } from '@/__tests__/mocks';
import type { INodeUi } from '@/Interface';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { flattenCreateElements } from '@/features/shared/nodeCreator/nodeCreator.utils';
import {
	mockActionCreateElement,
	mockSimplifiedNodeType,
	mockSubcategoryCreateElement,
} from '@/features/shared/nodeCreator/__tests__/utils';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { useViewStacks } from './useViewStacks';

const mockDocumentStoreState = {
	allNodes: [],
	workflowTriggerNodes: [],
	aiNodes: [] as INodeUi[],
	getExpressionHandler: () => null,
};
vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: () => mockDocumentStoreState,
	createWorkflowDocumentId: (id: string) => `${id}@latest`,
	injectWorkflowDocumentStore: () => ({ value: mockDocumentStoreState }),
}));

const TRIGGER_NAME = 'n8n-nodes-base.acmeTrigger';

describe('useViewStacks', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
	});

	it('does not accumulate forceIncludeNodes when the same stack is opened twice', () => {
		const nodeCreatorStore = useNodeCreatorStore();
		nodeCreatorStore.setMergeNodes([
			mockSimplifiedNodeType({ name: 'nodeA' }),
			mockSimplifiedNodeType({ name: 'nodeB' }),
		]);

		const viewStacks = useViewStacks();
		const openStack = () =>
			viewStacks.pushViewStack(
				{
					subcategory: DEFAULT_SUBCATEGORY,
					title: 'Subcategory',
					forceIncludeNodes: ['nodeB'],
				},
				{ resetStacks: true },
			);

		openStack();
		const firstOpen = viewStacks.activeViewStack.items?.map((item) => item.key);

		openStack();
		const secondOpen = viewStacks.activeViewStack.items?.map((item) => item.key);

		expect(secondOpen).toEqual(firstOpen);
	});

	describe('trigger name in a subcategory', () => {
		beforeEach(() => {
			const nodeCreatorStore = useNodeCreatorStore();
			nodeCreatorStore.setMergeNodes([
				mockSimplifiedNodeType({
					name: TRIGGER_NAME,
					displayName: 'Acme Trigger',
					group: ['trigger'],
				}),
			]);
			nodeCreatorStore.setActions({
				[TRIGGER_NAME]: [
					mockActionCreateElement().properties,
					mockActionCreateElement().properties,
				],
			});
		});

		function openAppTriggerSubcategory() {
			const viewStacks = useViewStacks();
			viewStacks.pushViewStack(
				viewStacks.subcategoryStack(
					{
						...mockSubcategoryCreateElement({ title: 'App Trigger Nodes' }),
						key: DEFAULT_SUBCATEGORY,
					},
					TRIGGER_NODE_CREATOR_VIEW,
				),
			);

			return viewStacks.activeViewStack.baselineItems?.flatMap((item) =>
				item.type === 'node' ? [item.properties.displayName] : [],
			);
		}

		it('drops "Trigger" from the name when the trigger is allowed', () => {
			mockRestrictedNodeTypes();

			expect(openAppTriggerSubcategory()).toEqual(['Acme']);
		});

		it('keeps the full name when the app node of the trigger is restricted', () => {
			mockRestrictedNodeTypes({ 'n8n-nodes-base.acme': 'instance' });

			expect(openAppTriggerSubcategory()).toEqual(['Acme Trigger']);
		});

		it('keeps the full name when the trigger is restricted', () => {
			mockRestrictedNodeTypes({ [TRIGGER_NAME]: 'instance' });

			expect(openAppTriggerSubcategory()).toEqual(['Acme Trigger']);
		});
	});

	describe('restricted nodes in a sub-node slot', () => {
		const toolCodex = {
			categories: [AI_SUBCATEGORY],
			subcategories: {
				[AI_SUBCATEGORY]: [AI_CATEGORY_TOOLS],
				[AI_CATEGORY_TOOLS]: [AI_CATEGORY_OTHER_TOOLS],
			},
		};

		function addNodes(
			nodes: Array<{
				name: string;
				displayName: string;
				connectionType: NodeConnectionType;
				codex: INodeTypeDescription['codex'];
			}>,
		) {
			const descriptions = nodes.map(({ name, displayName, connectionType, codex }) =>
				mockNodeTypeDescription({ name, displayName, outputs: [connectionType], codex }),
			);
			useNodeTypesStore().setNodeTypes(descriptions);
			useNodeCreatorStore().setMergeNodes(
				nodes.map(({ name, displayName, connectionType, codex }) =>
					mockSimplifiedNodeType({ name, displayName, outputs: [connectionType], codex }),
				),
			);
		}

		beforeEach(() => {
			mockDocumentStoreState.aiNodes = [{} as INodeUi];
		});

		afterEach(() => {
			mockDocumentStoreState.aiNodes = [];
		});

		it('lists a restricted tool in the tool slot', async () => {
			addNodes([
				{
					name: 'n8n-nodes-base.gmailTool',
					displayName: 'Gmail Tool',
					connectionType: NodeConnectionTypes.AiTool,
					codex: toolCodex,
				},
				{
					name: 'n8n-nodes-base.slackTool',
					displayName: 'Slack Tool',
					connectionType: NodeConnectionTypes.AiTool,
					codex: toolCodex,
				},
			]);
			mockRestrictedNodeTypes({ 'n8n-nodes-base.gmailTool': 'instance' });
			const viewStacks = useViewStacks();

			await viewStacks.gotoCompatibleConnectionView(NodeConnectionTypes.AiTool);

			const otherTools = viewStacks.activeViewStack.items?.find(
				(item) => item.key === AI_CATEGORY_OTHER_TOOLS,
			);
			const otherToolItems =
				otherTools?.type === 'subcategory' ? (otherTools.properties.items ?? []) : [];
			expect(otherToolItems.map((item) => item.key)).toEqual([
				'n8n-nodes-base.gmailTool',
				'n8n-nodes-base.slackTool',
			]);
		});

		it('does not pin a restricted MCP Client Tool above the other servers', async () => {
			const mcpCodex = {
				categories: [AI_SUBCATEGORY],
				subcategories: { [AI_SUBCATEGORY]: [AI_CATEGORY_MCP_NODES] },
			};
			addNodes([
				{
					name: AI_MCP_TOOL_NODE_TYPE,
					displayName: 'MCP Client Tool',
					connectionType: NodeConnectionTypes.AiTool,
					codex: mcpCodex,
				},
				{
					name: 'n8n-nodes-base.zetaMcpServer',
					displayName: 'Zeta MCP Server',
					connectionType: NodeConnectionTypes.AiTool,
					codex: mcpCodex,
				},
			]);
			mockRestrictedNodeTypes({ [AI_MCP_TOOL_NODE_TYPE]: 'instance' });
			const viewStacks = useViewStacks();

			await viewStacks.gotoCompatibleConnectionView(NodeConnectionTypes.AiTool);

			const mcpServers = viewStacks.activeViewStack.items?.find(
				(item) => item.key === AI_CATEGORY_MCP_NODES,
			);
			if (mcpServers?.type !== 'subcategory') throw new Error('MCP servers tile is missing');
			viewStacks.pushViewStack({
				...viewStacks.subcategoryStack(mcpServers, viewStacks.activeViewStack.rootView),
				showRestrictedNodes: viewStacks.activeViewStack.showRestrictedNodes,
			});

			const items = viewStacks.activeViewStack.items ?? [];
			expect(items.map((item) => item.type)).toEqual(['node', 'node']);
			expect(items.map((item) => item.key)).toEqual([
				'n8n-nodes-base.zetaMcpServer',
				AI_MCP_TOOL_NODE_TYPE,
			]);
		});

		it('keeps a subcategory tile whose only node is restricted', async () => {
			addNodes([
				{
					name: AI_MCP_TOOL_NODE_TYPE,
					displayName: 'MCP Client Tool',
					connectionType: NodeConnectionTypes.AiTool,
					codex: {
						categories: [AI_SUBCATEGORY],
						subcategories: { [AI_SUBCATEGORY]: [AI_CATEGORY_MCP_NODES] },
					},
				},
			]);
			mockRestrictedNodeTypes({ [AI_MCP_TOOL_NODE_TYPE]: 'instance' });
			const viewStacks = useViewStacks();

			await viewStacks.gotoCompatibleConnectionView(NodeConnectionTypes.AiTool);

			const mcpServers = viewStacks.activeViewStack.items?.find(
				(item) => item.key === AI_CATEGORY_MCP_NODES,
			);
			if (mcpServers?.type !== 'subcategory') throw new Error('MCP servers tile is missing');
			viewStacks.pushViewStack({
				...viewStacks.subcategoryStack(mcpServers, viewStacks.activeViewStack.rootView),
				showRestrictedNodes: viewStacks.activeViewStack.showRestrictedNodes,
			});

			expect(viewStacks.activeViewStack.items?.map((item) => item.key)).toEqual([
				AI_MCP_TOOL_NODE_TYPE,
			]);
		});

		it('lists a restricted chat model last in the model slot', async () => {
			const modelCodex = {
				categories: [AI_SUBCATEGORY],
				subcategories: { [AI_SUBCATEGORY]: [AI_CATEGORY_LANGUAGE_MODELS] },
			};
			addNodes([
				{
					name: '@n8n/n8n-nodes-langchain.lmChatAcme',
					displayName: 'Acme Chat Model',
					connectionType: NodeConnectionTypes.AiLanguageModel,
					codex: modelCodex,
				},
				{
					name: '@n8n/n8n-nodes-langchain.lmChatZeta',
					displayName: 'Zeta Chat Model',
					connectionType: NodeConnectionTypes.AiLanguageModel,
					codex: modelCodex,
				},
			]);
			mockRestrictedNodeTypes({ '@n8n/n8n-nodes-langchain.lmChatAcme': 'instance' });
			const viewStacks = useViewStacks();

			await viewStacks.gotoCompatibleConnectionView(NodeConnectionTypes.AiLanguageModel);

			const nodeKeys = flattenCreateElements(viewStacks.activeViewStack.items ?? []).map(
				(item) => item.key,
			);
			expect(nodeKeys).toEqual([
				'@n8n/n8n-nodes-langchain.lmChatZeta',
				'@n8n/n8n-nodes-langchain.lmChatAcme',
			]);
		});

		it('lists a restricted chat model last in the "Included in n8n" section', async () => {
			const modelCodex = {
				categories: [AI_SUBCATEGORY],
				subcategories: { [AI_SUBCATEGORY]: [AI_CATEGORY_LANGUAGE_MODELS] },
			};
			addNodes([
				{
					name: '@n8n/n8n-nodes-langchain.lmChatAcme',
					displayName: 'Acme Chat Model',
					connectionType: NodeConnectionTypes.AiLanguageModel,
					codex: modelCodex,
				},
				{
					name: '@n8n/n8n-nodes-langchain.lmChatZeta',
					displayName: 'Zeta Chat Model',
					connectionType: NodeConnectionTypes.AiLanguageModel,
					codex: modelCodex,
				},
			]);
			const settingsStore = useSettingsStore();
			settingsStore.setSettings({
				...settingsStore.settings,
				aiGateway: { enabled: true, budget: 0, cloudUbbEnabled: false },
			});
			useAiGatewayStore().config = {
				nodes: ['@n8n/n8n-nodes-langchain.lmChatAcme', '@n8n/n8n-nodes-langchain.lmChatZeta'],
				credentialTypes: [],
				providerConfig: {},
			} as unknown as AiGatewayConfigDto;
			mockRestrictedNodeTypes({ '@n8n/n8n-nodes-langchain.lmChatAcme': 'instance' });
			const viewStacks = useViewStacks();

			await viewStacks.gotoCompatibleConnectionView(NodeConnectionTypes.AiLanguageModel);

			const [section] = viewStacks.activeViewStack.items ?? [];
			if (section?.type !== 'section') throw new Error('"Included in n8n" section is missing');
			expect(section.key).toBe('n8nConnect');
			expect(section.children.map((item) => item.key)).toEqual([
				'@n8n/n8n-nodes-langchain.lmChatZeta',
				'@n8n/n8n-nodes-langchain.lmChatAcme',
			]);
		});
	});
});
