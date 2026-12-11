import { nextTick } from 'vue';
import type { Pinia } from 'pinia';
import { createPinia, setActivePinia } from 'pinia';
import { screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';

import {
	ADD_EMPTY_GROUP_NODE_CREATOR_ITEM,
	AI_CATEGORY_MCP_NODES,
	AI_CATEGORY_OTHER_TOOLS,
	AI_CATEGORY_ROOT_NODES,
	AI_CATEGORY_TOOLS,
	AI_MCP_TOOL_NODE_TYPE,
	AI_OTHERS_NODE_CREATOR_VIEW,
	AI_SUBCATEGORY,
	CORE_NODES_CATEGORY,
	HTTP_REQUEST_NODE_TYPE,
	MESSAGE_AN_AGENT_NODE_TYPE,
	REGULAR_NODE_CREATOR_VIEW,
	REQUEST_NODE_FORM_URL,
	SUGGEST_SERVICE_FORM_URL_REMOTE_CONFIG_KEY,
	TRIGGER_NODE_CREATOR_VIEW,
} from '@/app/constants';
import type { CommandCreateElement, INodeUi, NodeCreateElement } from '@/Interface';
import { useViewStacks } from '@/features/shared/nodeCreator/composables/useViewStacks';
import { useKeyboardNavigation } from '@/features/shared/nodeCreator/composables/useKeyboardNavigation';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { createComponentRenderer } from '@/__tests__/render';
import { waitAllPromises } from '@n8n/frontend-test-utils';
import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { mockEngineV2Compatibility } from '@n8n/frontend-module-engine-v2/__tests__/mocks';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { NodeConnectionTypes, type IWorkflowSettings } from 'n8n-workflow';
import { mockSimplifiedNodeType } from '../../__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import NodesMode from './NodesMode.vue';

const mockIsFeatureEnabled = vi.hoisted(() => vi.fn(() => true));

const mockDocumentStoreState = {
	allNodes: [],
	connectionsBySourceNode: {},
	settings: {} as IWorkflowSettings,
	workflowTriggerNodes: [],
	aiNodes: [] as INodeUi[],
	getExpressionHandler: () => null,
};
vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: () => mockDocumentStoreState,
	createWorkflowDocumentId: (id: string) => `${id}@latest`,
	injectWorkflowDocumentStore: () => ({ value: mockDocumentStoreState }),
}));

vi.mock('@/app/composables/useExternalHooks', () => ({
	useExternalHooks: () => ({ run: vi.fn().mockResolvedValue(undefined) }),
}));

vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({
		isFeatureEnabled: mockIsFeatureEnabled,
		getFeatureFlagPayload: (key: string) =>
			key === SUGGEST_SERVICE_FORM_URL_REMOTE_CONFIG_KEY
				? 'https://example.com/suggest-service'
				: undefined,
	}),
}));

vi.mock('vue-router', () => ({
	useRoute: vi.fn(() => ({ query: {}, params: {} })),
	useRouter: vi.fn(),
	RouterLink: vi.fn(),
}));

const render = createComponentRenderer(NodesMode);

function messageAnAgentElement(): NodeCreateElement {
	return {
		key: MESSAGE_AN_AGENT_NODE_TYPE,
		type: 'node',
		subcategory: '*',
		properties: mockSimplifiedNodeType({
			name: MESSAGE_AN_AGENT_NODE_TYPE,
			displayName: 'AI Agent V2',
			group: ['transform'],
		}),
	};
}

function mcpClientElement(): NodeCreateElement {
	return {
		key: AI_MCP_TOOL_NODE_TYPE,
		type: 'node',
		subcategory: AI_CATEGORY_MCP_NODES,
		properties: mockSimplifiedNodeType({
			name: AI_MCP_TOOL_NODE_TYPE,
			displayName: 'MCP Client Tool',
			group: ['transform'],
		}),
	};
}

function groupCommandElement(): CommandCreateElement {
	return {
		key: ADD_EMPTY_GROUP_NODE_CREATOR_ITEM,
		type: 'command',
		properties: {
			title: 'Group',
			description: 'Add an organisational container to your workflow',
			icon: 'group',
		},
	};
}

describe('NodesMode', () => {
	let pinia: Pinia;

	beforeEach(() => {
		vi.clearAllMocks();
		mockIsFeatureEnabled.mockReturnValue(true);
		pinia = createPinia();
		setActivePinia(pinia);
		vi.spyOn(useNodeTypesStore(), 'isNodeTypeUnavailable').mockReturnValue(false);
	});

	afterEach(() => {
		useKeyboardNavigation().detachKeydownEvent();
	});

	it('opens the agent picker sub-panel instead of adding the Message an Agent node', async () => {
		useViewStacks().pushViewStack({
			title: 'What happens next?',
			mode: 'nodes',
			rootView: REGULAR_NODE_CREATOR_VIEW,
			hasSearch: true,
			items: [messageAnAgentElement()],
		});

		const { emitted } = render({ pinia });
		await nextTick();

		await userEvent.click(screen.getByText('AI Agent V2'));

		expect(emitted('nodeTypeSelected')).toBeUndefined();

		const activeStack = useViewStacks().activeViewStack;
		expect(activeStack.mode).toBe('agents');
		expect(activeStack.title).toBe('AI Agent V2');
		expect(activeStack.hasSearch).toBe(true);
		expect(activeStack.rootView).toBe(REGULAR_NODE_CREATOR_VIEW);
	});

	it('still adds other nodes directly', async () => {
		useViewStacks().pushViewStack({
			title: 'What happens next?',
			mode: 'nodes',
			rootView: REGULAR_NODE_CREATOR_VIEW,
			hasSearch: true,
			items: [
				{
					key: 'n8n-nodes-base.set',
					type: 'node',
					subcategory: '*',
					properties: mockSimplifiedNodeType({
						name: 'n8n-nodes-base.set',
						displayName: 'Edit Fields',
						group: ['transform'],
					}),
				},
			],
		});

		const { emitted } = render({ pinia });
		await nextTick();

		await userEvent.click(screen.getByText('Edit Fields'));

		expect(emitted('nodeTypeSelected')).toEqual([[[{ type: 'n8n-nodes-base.set' }]]]);
	});

	describe('restricted node types', () => {
		function setNodeElement(): NodeCreateElement {
			return {
				key: 'n8n-nodes-base.set',
				type: 'node',
				subcategory: '*',
				properties: mockSimplifiedNodeType({
					name: 'n8n-nodes-base.set',
					displayName: 'Edit Fields',
					group: ['transform'],
				}),
			};
		}

		// Browsing hides a restricted type, so the row is only there to click while searching.
		function pushSearchStackWith(items: NodeCreateElement[]) {
			useViewStacks().pushViewStack({
				title: 'What happens next?',
				mode: 'nodes',
				rootView: REGULAR_NODE_CREATOR_VIEW,
				hasSearch: true,
				search: 'Edit Fields',
				items,
			});
		}

		async function pressEnterOnFirstItem() {
			const keyboardNavigation = useKeyboardNavigation();
			keyboardNavigation.attachKeydownEvent();
			await keyboardNavigation.setActiveItemIndex(0);
			document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			// Keyboard navigation refreshes its selectable items on a zero-delay timer.
			await waitAllPromises();
			await nextTick();
		}

		it('does not add a restricted node on click', async () => {
			mockRestrictedNodeTypes({ 'n8n-nodes-base.set': 'instance' });
			pushSearchStackWith([setNodeElement()]);

			const { emitted } = render({ pinia });
			await nextTick();

			await userEvent.click(screen.getByText('Edit Fields'));

			expect(emitted('nodeTypeSelected')).toBeUndefined();
		});

		it('does not add a restricted node on Enter', async () => {
			mockRestrictedNodeTypes({ 'n8n-nodes-base.set': 'instance' });
			pushSearchStackWith([setNodeElement()]);

			const { emitted } = render({ pinia });
			await nextTick();

			await pressEnterOnFirstItem();

			expect(emitted('nodeTypeSelected')).toBeUndefined();
		});

		it('drops a restricted node from the empty-search suggestions', async () => {
			mockRestrictedNodeTypes({ [HTTP_REQUEST_NODE_TYPE]: 'instance' });
			useViewStacks().pushViewStack({
				title: 'What triggers this workflow?',
				mode: 'nodes',
				rootView: TRIGGER_NODE_CREATOR_VIEW,
				search: 'missing node',
				items: [],
			});

			const { emitted } = render({ pinia });
			await nextTick();

			expect(screen.getByText('No results for "missing node"')).toBeInTheDocument();
			expect(screen.queryByText('HTTP Request')).not.toBeInTheDocument();

			await userEvent.click(screen.getByText('Webhook'));
			expect(emitted('nodeTypeSelected')).toEqual([[[{ type: 'n8n-nodes-base.webhook' }]]]);
		});

		it('drops a node type that is not loaded from the empty-search suggestions', async () => {
			vi.mocked(useNodeTypesStore().isNodeTypeUnavailable).mockImplementation(
				(type) => type === HTTP_REQUEST_NODE_TYPE,
			);
			useViewStacks().pushViewStack({
				title: 'What triggers this workflow?',
				mode: 'nodes',
				rootView: TRIGGER_NODE_CREATOR_VIEW,
				search: 'missing node',
				items: [],
			});

			render({ pinia });
			await nextTick();

			expect(screen.getByText('No results for "missing node"')).toBeInTheDocument();
			expect(screen.queryByText('HTTP Request')).not.toBeInTheDocument();
			expect(screen.getByText('Webhook')).toBeInTheDocument();
		});

		it('still adds an available node on Enter', async () => {
			pushSearchStackWith([setNodeElement()]);

			const { emitted } = render({ pinia });
			await nextTick();

			await pressEnterOnFirstItem();

			expect(emitted('nodeTypeSelected')).toEqual([[[{ type: 'n8n-nodes-base.set' }]]]);
		});

		describe('engine v2 compatibility', () => {
			beforeEach(() => {
				mockEngineV2Compatibility({ unsupportedNodeTypes: ['n8n-nodes-base.set'] });
				useSettingsStore().settings.activeModules = ['engine-v2'];
				mockDocumentStoreState.settings = { engineType: 'v2' };
			});

			afterEach(() => {
				mockDocumentStoreState.settings = {};
			});

			it('does not add an incompatible node on click', async () => {
				pushSearchStackWith([setNodeElement()]);

				const { emitted } = render({ pinia });
				await nextTick();

				await userEvent.click(screen.getByText('Edit Fields'));

				expect(emitted('nodeTypeSelected')).toBeUndefined();
				expect(useViewStacks().activeViewStack.mode).toBe('nodes');
			});

			it('does not add an incompatible node on Enter', async () => {
				pushSearchStackWith([setNodeElement()]);

				const { emitted } = render({ pinia });
				await nextTick();

				await pressEnterOnFirstItem();

				expect(emitted('nodeTypeSelected')).toBeUndefined();
			});

			it('adds the node when the workflow runs on engine v1', async () => {
				mockDocumentStoreState.settings = { engineType: 'v1' };
				pushSearchStackWith([setNodeElement()]);

				const { emitted } = render({ pinia });
				await nextTick();

				await userEvent.click(screen.getByText('Edit Fields'));

				expect(emitted('nodeTypeSelected')).toEqual([[[{ type: 'n8n-nodes-base.set' }]]]);
			});
		});
	});

	it('emits an empty-group selection for the Group item', async () => {
		useViewStacks().pushViewStack({
			title: 'What happens next?',
			mode: 'nodes',
			rootView: REGULAR_NODE_CREATOR_VIEW,
			hasSearch: true,
			items: [groupCommandElement()],
		});

		const { emitted } = render({ pinia });
		await nextTick();

		await userEvent.click(screen.getByText('Group'));

		expect(emitted('emptyGroupSelected')).toEqual([[]]);
		expect(emitted('nodeTypeSelected')).toBeUndefined();
	});

	it.each(['Enter', 'ArrowRight'])('activates the Group command with %s', async (key) => {
		useViewStacks().pushViewStack({
			title: 'What happens next?',
			mode: 'nodes',
			rootView: REGULAR_NODE_CREATOR_VIEW,
			hasSearch: true,
			items: [groupCommandElement()],
		});

		const { emitted } = render({ pinia });
		await nextTick();

		const keyboardNavigation = useKeyboardNavigation();
		keyboardNavigation.attachKeydownEvent();
		await keyboardNavigation.setActiveItemIndex(0);
		document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
		await waitAllPromises();
		await nextTick();

		expect(emitted('emptyGroupSelected')).toEqual([[]]);
		expect(emitted('nodeTypeSelected')).toBeUndefined();
	});

	it.each([TRIGGER_NODE_CREATOR_VIEW, REGULAR_NODE_CREATOR_VIEW] as const)(
		'does not render the Group item when empty groups are disabled in the %s view',
		async (rootView) => {
			mockIsFeatureEnabled.mockReturnValue(false);
			useViewStacks().pushViewStack({
				title: 'What happens next?',
				mode: 'nodes',
				rootView,
				hasSearch: true,
				items: [groupCommandElement()],
			});

			render({ pinia });
			await nextTick();

			expect(screen.queryByText('Group')).not.toBeInTheDocument();
		},
	);

	it('does not render the Group item during node replacement', async () => {
		useNodeCreatorStore().openingContext = 'replacement';
		useViewStacks().pushViewStack({
			title: 'Replace node',
			mode: 'nodes',
			rootView: REGULAR_NODE_CREATOR_VIEW,
			hasSearch: true,
			items: [groupCommandElement()],
		});

		render({ pinia });
		await nextTick();

		expect(screen.queryByText('Group')).not.toBeInTheDocument();
	});

	it.each(['group', 'organisational', 'container'])(
		'shows the Group item when searching for %s',
		async (search) => {
			const groupItem = groupCommandElement();

			useViewStacks().pushViewStack({
				title: 'What happens next?',
				mode: 'nodes',
				rootView: REGULAR_NODE_CREATOR_VIEW,
				hasSearch: true,
				search,
				items: [groupItem],
				searchItems: [
					{
						key: 'n8n-nodes-base.set',
						type: 'node',
						subcategory: '*',
						properties: mockSimplifiedNodeType({
							name: 'n8n-nodes-base.set',
							displayName: 'Edit Fields',
						}),
					},
					groupItem,
				],
			});

			render({ pinia });
			await nextTick();

			expect(screen.getByText('Group')).toBeInTheDocument();
		},
	);

	it('keeps the MCP client pinned once and shows the MCP empty state for no results', async () => {
		const mcpClient = mcpClientElement();
		const viewStacks = useViewStacks();
		viewStacks.pushViewStack({
			title: 'MCP Servers',
			mode: 'nodes',
			rootView: AI_OTHERS_NODE_CREATOR_VIEW,
			subcategory: AI_CATEGORY_MCP_NODES,
			search: 'MCP Client',
			items: [
				{
					key: AI_MCP_TOOL_NODE_TYPE,
					type: 'section',
					title: '',
					children: [mcpClient],
					showSeparator: true,
					hideHeader: true,
				},
			],
		});

		render({ pinia });
		await nextTick();

		expect(screen.getAllByText('MCP Client Tool')).toHaveLength(1);

		viewStacks.updateCurrentViewStack({ search: 'missing server' });
		await nextTick();

		expect(screen.getByText('MCP Client Tool')).toBeInTheDocument();
		expect(screen.getByText('No results for "missing server"')).toBeInTheDocument();
		expect(screen.getByText('Need another capability?')).toBeInTheDocument();
		expect(screen.getByText('Suggest a tool')).toBeInTheDocument();
		expect(screen.queryByText("We didn't make that... yet")).not.toBeInTheDocument();
	});

	it('shows the node suggestion footer for other empty searches', async () => {
		useViewStacks().pushViewStack({
			title: 'What happens next?',
			mode: 'nodes',
			rootView: REGULAR_NODE_CREATOR_VIEW,
			search: 'missing node',
			items: [],
		});

		render({ pinia });
		await nextTick();

		expect(screen.getByText('Need a native integration?')).toBeInTheDocument();
		expect(screen.getByText('Suggest a node').closest('a')).toHaveAttribute(
			'href',
			REQUEST_NODE_FORM_URL,
		);
	});

	// Regression tests for NODE-6853: remove temporary "New" badges from MCP servers
	// subcategory tile and MCP server nodes in node creator.
	describe('MCP servers badges', () => {
		function mcpRegistryServerElement(): NodeCreateElement {
			const properties = mockSimplifiedNodeType({
				name: '@n8n/mcp-registry.acme',
				displayName: 'Acme MCP',
				description: 'Connect tools from Acme over MCP',
				group: ['output'],
				outputs: [NodeConnectionTypes.AiTool],
				codex: {
					categories: [AI_SUBCATEGORY],
					subcategories: {
						[AI_SUBCATEGORY]: [AI_CATEGORY_MCP_NODES],
					},
					alias: ['MCP', 'Model Context Protocol'],
				},
			});

			return {
				key: properties.name,
				type: 'node',
				subcategory: AI_CATEGORY_MCP_NODES,
				properties,
			};
		}

		function mcpClientToolElement(): NodeCreateElement {
			const properties = mockSimplifiedNodeType({
				name: AI_MCP_TOOL_NODE_TYPE,
				displayName: 'MCP Client Tool',
				description: 'Connect tools from an MCP Server',
				group: ['output'],
				outputs: [NodeConnectionTypes.AiTool],
				codex: {
					categories: [AI_SUBCATEGORY],
					subcategories: {
						[AI_SUBCATEGORY]: [AI_CATEGORY_MCP_NODES],
					},
					alias: ['Model Context Protocol', 'MCP Client'],
				},
			});

			return {
				key: properties.name,
				type: 'node',
				subcategory: AI_CATEGORY_MCP_NODES,
				properties,
			};
		}

		function mcpTriggerElement(): NodeCreateElement {
			const properties = mockSimplifiedNodeType({
				name: '@n8n/n8n-nodes-langchain.mcpTrigger',
				displayName: 'MCP Server Trigger',
				description: 'Expose n8n tools as an MCP Server endpoint',
				group: ['trigger'],
				outputs: [NodeConnectionTypes.Main],
				codex: {
					categories: [AI_SUBCATEGORY, CORE_NODES_CATEGORY],
					subcategories: {
						[AI_SUBCATEGORY]: [AI_CATEGORY_ROOT_NODES, AI_CATEGORY_MCP_NODES],
					},
					alias: ['Model Context Protocol', 'MCP Server'],
				},
			});

			return {
				key: properties.name,
				type: 'node',
				subcategory: AI_CATEGORY_MCP_NODES,
				properties,
			};
		}

		function expectItemWithoutNewBadge(name: string) {
			const item = screen
				.getByText(name)
				.closest<HTMLElement>('[data-test-id="item-iterator-item"]');
			if (!item) {
				expect.fail(`Expected node creator item "${name}" to render`);
			}

			expect(within(item).queryByText('New')).not.toBeInTheDocument();
		}

		beforeEach(() => {
			mockDocumentStoreState.aiNodes = [{} as INodeUi];
		});

		afterEach(() => {
			mockDocumentStoreState.aiNodes = [];
		});

		it('does not show a "New" badge on MCP Server Trigger in global search', async () => {
			useViewStacks().pushViewStack({
				title: 'What happens next?',
				mode: 'nodes',
				rootView: REGULAR_NODE_CREATOR_VIEW,
				hasSearch: true,
				search: 'MCP Server Trigger',
				items: [],
				searchItems: [mcpTriggerElement()],
			});

			render({ pinia });
			await nextTick();

			expectItemWithoutNewBadge('MCP Server Trigger');
		});

		it('does not show a "New" badge on the MCP servers subcategory tile in the Tools view', async () => {
			useViewStacks().pushViewStack({
				title: AI_CATEGORY_TOOLS,
				mode: 'nodes',
				rootView: AI_OTHERS_NODE_CREATOR_VIEW,
				connectionType: NodeConnectionTypes.AiTool,
				items: [mcpClientToolElement(), mcpRegistryServerElement()],
			});

			render({ pinia });
			await nextTick();

			expectItemWithoutNewBadge('MCP servers');
		});

		it('does not show a "New" badge on MCP server nodes in Tools search', async () => {
			useViewStacks().pushViewStack({
				title: AI_CATEGORY_TOOLS,
				mode: 'nodes',
				rootView: AI_OTHERS_NODE_CREATOR_VIEW,
				connectionType: NodeConnectionTypes.AiTool,
				hasSearch: true,
				search: 'MCP',
				items: [mcpClientToolElement(), mcpRegistryServerElement()],
			});

			render({ pinia });
			await nextTick();

			expectItemWithoutNewBadge('Acme MCP');
			expectItemWithoutNewBadge('MCP Client Tool');
		});

		it('does not show a "New" badge on MCP server nodes in global search', async () => {
			useViewStacks().pushViewStack({
				title: 'What happens next?',
				mode: 'nodes',
				rootView: REGULAR_NODE_CREATOR_VIEW,
				hasSearch: true,
				search: 'MCP',
				items: [],
				searchItems: [mcpClientToolElement(), mcpRegistryServerElement()],
			});

			render({ pinia });
			await nextTick();

			expectItemWithoutNewBadge('Acme MCP');
			expectItemWithoutNewBadge('MCP Client Tool');
		});

		it('does not show a "New" badge on MCP server nodes inside the MCP servers view', async () => {
			const viewStacks = useViewStacks();
			viewStacks.pushViewStack({
				title: 'MCP servers',
				mode: 'nodes',
				rootView: AI_OTHERS_NODE_CREATOR_VIEW,
				subcategory: AI_CATEGORY_MCP_NODES,
				items: [
					{
						key: AI_MCP_TOOL_NODE_TYPE,
						type: 'section',
						title: '',
						children: [mcpClientToolElement()],
						showSeparator: true,
						hideHeader: true,
					},
					mcpRegistryServerElement(),
				],
			});

			render({ pinia });
			await nextTick();

			expectItemWithoutNewBadge('MCP Client Tool');
			expectItemWithoutNewBadge('Acme MCP');

			viewStacks.updateCurrentViewStack({ search: 'Acme' });
			await nextTick();

			expectItemWithoutNewBadge('Acme MCP');
		});
	});

	describe('restricted tools in the sub-node slot', () => {
		function toolElement(
			name: string,
			displayName: string,
			subcategories: string[],
		): NodeCreateElement {
			return {
				key: name,
				type: 'node',
				subcategory: AI_CATEGORY_TOOLS,
				properties: mockSimplifiedNodeType({
					name,
					displayName,
					group: ['output'],
					outputs: [NodeConnectionTypes.AiTool],
					codex: {
						categories: [AI_SUBCATEGORY],
						subcategories: {
							[AI_SUBCATEGORY]: subcategories,
							[AI_CATEGORY_TOOLS]: [AI_CATEGORY_OTHER_TOOLS],
						},
					},
				}),
			};
		}

		const gmailTool = () =>
			toolElement('n8n-nodes-base.gmailTool', 'Gmail Tool', [AI_CATEGORY_TOOLS]);
		const slackTool = () =>
			toolElement('n8n-nodes-base.slackTool', 'Slack Tool', [AI_CATEGORY_TOOLS]);

		async function openOtherTools({ showRestrictedNodes }: { showRestrictedNodes: boolean }) {
			useViewStacks().pushViewStack({
				title: AI_CATEGORY_TOOLS,
				mode: 'nodes',
				rootView: AI_OTHERS_NODE_CREATOR_VIEW,
				connectionType: NodeConnectionTypes.AiTool,
				showRestrictedNodes,
				items: [gmailTool(), slackTool()],
			});

			return openSubcategory('Action in an app');
		}

		// NodesListPanel keys NodesMode by the uuid of the active stack, so a pushed stack gets a new instance.
		async function openSubcategory(title: string) {
			const { unmount } = render({ pinia });
			await nextTick();
			await userEvent.click(screen.getByText(title));
			unmount();
			const rendered = render({ pinia });
			await nextTick();
			return rendered;
		}

		beforeEach(() => {
			mockDocumentStoreState.aiNodes = [{} as INodeUi];
			mockRestrictedNodeTypes({ 'n8n-nodes-base.gmailTool': 'instance' });
		});

		afterEach(() => {
			mockDocumentStoreState.aiNodes = [];
		});

		it('shows a restricted tool last, locked', async () => {
			await openOtherTools({ showRestrictedNodes: true });

			const rows = screen.getAllByTestId('item-iterator-item');
			expect(rows.map((row) => row.textContent)).toEqual([
				expect.stringContaining('Slack Tool'),
				expect.stringContaining('Gmail Tool'),
			]);
			expect(within(rows[1]).getByTestId('node-creator-restricted-item')).toBeInTheDocument();
		});

		it('does not add a restricted tool on click', async () => {
			const { emitted } = await openOtherTools({ showRestrictedNodes: true });

			await userEvent.click(screen.getByText('Gmail Tool'));

			expect(emitted('nodeTypeSelected')).toBeUndefined();
		});

		it('does not add a restricted tool on Enter', async () => {
			const { emitted } = await openOtherTools({ showRestrictedNodes: true });
			const keyboardNavigation = useKeyboardNavigation();
			keyboardNavigation.attachKeydownEvent();
			await waitAllPromises();
			const gmailIndex = Array.from(
				document.querySelectorAll('[data-keyboard-nav-type]'),
			).findIndex((row) => row.textContent?.includes('Gmail Tool'));

			await keyboardNavigation.setActiveItemIndex(gmailIndex);
			document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			await waitAllPromises();
			await nextTick();

			expect(gmailIndex).toBeGreaterThanOrEqual(0);
			expect(emitted('nodeTypeSelected')).toBeUndefined();
		});

		it('hides a restricted tool when the stack does not show restricted nodes', async () => {
			await openOtherTools({ showRestrictedNodes: false });

			expect(screen.getByText('Slack Tool')).toBeInTheDocument();
			expect(screen.queryByText('Gmail Tool')).not.toBeInTheDocument();
		});

		it('shows a restricted MCP Client Tool last in the MCP servers list', async () => {
			mockRestrictedNodeTypes({ [AI_MCP_TOOL_NODE_TYPE]: 'instance' });
			useViewStacks().pushViewStack({
				title: AI_CATEGORY_TOOLS,
				mode: 'nodes',
				rootView: AI_OTHERS_NODE_CREATOR_VIEW,
				connectionType: NodeConnectionTypes.AiTool,
				showRestrictedNodes: true,
				items: [
					toolElement(AI_MCP_TOOL_NODE_TYPE, 'MCP Client Tool', [AI_CATEGORY_MCP_NODES]),
					toolElement('@n8n/mcp-registry.acme', 'Acme MCP', [AI_CATEGORY_MCP_NODES]),
				],
			});

			await openSubcategory('MCP servers');

			const rows = screen.getAllByTestId('item-iterator-item');
			expect(rows.map((row) => row.textContent)).toEqual([
				expect.stringContaining('Acme MCP'),
				expect.stringContaining('MCP Client Tool'),
			]);
		});
	});
});
