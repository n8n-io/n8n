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
	REGULAR_NODE_CREATOR_VIEW,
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
import { useTriggerPickerScheduleFirstStore } from '@/experiments/triggerPickerScheduleFirst/stores/triggerPickerScheduleFirst.store'; // Experiment cleanup (P-GROX-1969 trigger picker schedule first)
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
		const mcpCodex = {
			categories: [AI_SUBCATEGORY],
			subcategories: { [AI_SUBCATEGORY]: [AI_CATEGORY_MCP_NODES] },
		};
		const modelCodex = {
			categories: [AI_SUBCATEGORY],
			subcategories: { [AI_SUBCATEGORY]: [AI_CATEGORY_LANGUAGE_MODELS] },
		};
		const ACME_MODEL = '@n8n/n8n-nodes-langchain.lmChatAcme';
		const ZETA_MODEL = '@n8n/n8n-nodes-langchain.lmChatZeta';

		function addNodes(
			connectionType: NodeConnectionType,
			codex: INodeTypeDescription['codex'],
			nodes: Array<[name: string, displayName: string]>,
		) {
			const params = nodes.map(([name, displayName]) => ({
				name,
				displayName,
				outputs: [connectionType],
				codex,
			}));
			useNodeTypesStore().setNodeTypes(params.map((node) => mockNodeTypeDescription(node)));
			useNodeCreatorStore().setMergeNodes(params.map((node) => mockSimplifiedNodeType(node)));
		}

		function addChatModels() {
			addNodes(NodeConnectionTypes.AiLanguageModel, modelCodex, [
				[ACME_MODEL, 'Acme Chat Model'],
				[ZETA_MODEL, 'Zeta Chat Model'],
			]);
		}

		function openSubcategory(key: string) {
			const viewStacks = useViewStacks();
			const tile = viewStacks.activeViewStack.items?.find((item) => item.key === key);
			if (tile?.type !== 'subcategory') throw new Error(`${key} tile is missing`);
			viewStacks.pushViewStack(
				viewStacks.subcategoryStack(tile, viewStacks.activeViewStack.rootView),
			);
			return viewStacks.activeViewStack.items ?? [];
		}

		beforeEach(() => {
			mockDocumentStoreState.aiNodes = [{} as INodeUi];
		});

		afterEach(() => {
			mockDocumentStoreState.aiNodes = [];
		});

		it('lists a restricted tool last in the tool slot', async () => {
			addNodes(NodeConnectionTypes.AiTool, toolCodex, [
				['n8n-nodes-base.gmailTool', 'Gmail Tool'],
				['n8n-nodes-base.slackTool', 'Slack Tool'],
			]);
			mockRestrictedNodeTypes({ 'n8n-nodes-base.gmailTool': 'instance' });

			await useViewStacks().gotoCompatibleConnectionView(NodeConnectionTypes.AiTool);

			expect(openSubcategory(AI_CATEGORY_OTHER_TOOLS).map((item) => item.key)).toEqual([
				'n8n-nodes-base.slackTool',
				'n8n-nodes-base.gmailTool',
			]);
		});

		it('does not pin a restricted MCP Client Tool above the other servers', async () => {
			addNodes(NodeConnectionTypes.AiTool, mcpCodex, [
				[AI_MCP_TOOL_NODE_TYPE, 'MCP Client Tool'],
				['n8n-nodes-base.zetaMcpServer', 'Zeta MCP Server'],
			]);
			mockRestrictedNodeTypes({ [AI_MCP_TOOL_NODE_TYPE]: 'instance' });

			await useViewStacks().gotoCompatibleConnectionView(NodeConnectionTypes.AiTool);

			const items = openSubcategory(AI_CATEGORY_MCP_NODES);
			expect(items.map((item) => item.type)).toEqual(['node', 'node']);
			expect(items.map((item) => item.key)).toEqual([
				'n8n-nodes-base.zetaMcpServer',
				AI_MCP_TOOL_NODE_TYPE,
			]);
		});

		it('keeps a subcategory tile whose only node is restricted', async () => {
			addNodes(NodeConnectionTypes.AiTool, mcpCodex, [[AI_MCP_TOOL_NODE_TYPE, 'MCP Client Tool']]);
			mockRestrictedNodeTypes({ [AI_MCP_TOOL_NODE_TYPE]: 'instance' });

			await useViewStacks().gotoCompatibleConnectionView(NodeConnectionTypes.AiTool);

			expect(openSubcategory(AI_CATEGORY_MCP_NODES).map((item) => item.key)).toEqual([
				AI_MCP_TOOL_NODE_TYPE,
			]);
		});

		it('lists a restricted chat model last in the model slot', async () => {
			addChatModels();
			mockRestrictedNodeTypes({ [ACME_MODEL]: 'instance' });
			const viewStacks = useViewStacks();

			await viewStacks.gotoCompatibleConnectionView(NodeConnectionTypes.AiLanguageModel);

			const nodeKeys = flattenCreateElements(viewStacks.activeViewStack.items ?? []).map(
				(item) => item.key,
			);
			expect(nodeKeys).toEqual([ZETA_MODEL, ACME_MODEL]);
		});

		it('lists a restricted chat model last in the "Included in n8n" section', async () => {
			addChatModels();
			const settingsStore = useSettingsStore();
			settingsStore.setSettings({
				...settingsStore.settings,
				aiGateway: { enabled: true, budget: 0, cloudUbbEnabled: false },
			});
			useAiGatewayStore().config = {
				nodes: [ACME_MODEL, ZETA_MODEL],
				credentialTypes: [],
				providerConfig: {},
			};
			mockRestrictedNodeTypes({ [ACME_MODEL]: 'instance' });
			const viewStacks = useViewStacks();

			await viewStacks.gotoCompatibleConnectionView(NodeConnectionTypes.AiLanguageModel);

			const [section] = viewStacks.activeViewStack.items ?? [];
			if (section?.type !== 'section') throw new Error('"Included in n8n" section is missing');
			expect(section.key).toBe('n8nConnect');
			expect(section.children.map((item) => item.key)).toEqual([ZETA_MODEL, ACME_MODEL]);
		});
	});

	// Experiment cleanup (P-GROX-1969 trigger picker schedule first)
	describe('trigger picker exposure', () => {
		it('counts the exposure when the trigger list is shown', () => {
			const trackExposed = vi.spyOn(useTriggerPickerScheduleFirstStore(), 'trackExposed');
			const viewStacks = useViewStacks();

			const triggerStack = viewStacks.viewStackByKey(TRIGGER_NODE_CREATOR_VIEW);
			expect(trackExposed).not.toHaveBeenCalled();

			viewStacks.pushViewStack(triggerStack!, { resetStacks: true });
			expect(trackExposed).toHaveBeenCalledTimes(1);
		});

		it('does not count the exposure when only the regular list is shown', () => {
			const trackExposed = vi.spyOn(useTriggerPickerScheduleFirstStore(), 'trackExposed');
			const viewStacks = useViewStacks();

			// The regular list has an "Add another trigger" entry, which builds the trigger view
			viewStacks.pushViewStack(viewStacks.viewStackByKey(REGULAR_NODE_CREATOR_VIEW)!, {
				resetStacks: true,
			});
			void viewStacks.activeViewStack.items;

			expect(trackExposed).not.toHaveBeenCalled();
		});
	});
	// EOF Experiment cleanup
});
