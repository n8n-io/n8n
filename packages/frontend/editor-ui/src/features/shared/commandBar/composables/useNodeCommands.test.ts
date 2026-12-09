import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useNodeCommands } from './useNodeCommands';
import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { mockEngineV2Compatibility } from '@n8n/frontend-module-engine-v2/__tests__/mocks';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { NodeConnectionTypes, type INodeTypeDescription } from 'n8n-workflow';
import { getResourcePermissions } from '@n8n/permissions';
import { canvasEventBus } from '@/features/workflows/canvas/canvas.eventBus';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { createTestNode } from '@/__tests__/mocks';
import type { CommandBarLocalSource, CommandBarSearchRequest } from '../types';
import CommandBarRestrictedNode from '../components/CommandBarRestrictedNode.vue';

vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowId: () => computed(() => ''),
		useRouteWorkflowId: () => computed(() => ''),
	};
});

const mockAddNodes = vi.fn();
const mockSetNodeActive = vi.fn();

vi.mock('@/app/composables/useCanvasOperations', () => ({
	useCanvasOperations: () => ({
		addNodes: mockAddNodes,
		setNodeActive: mockSetNodeActive,
	}),
}));

vi.mock('@/features/workflows/canvas/canvas.eventBus', () => ({
	canvasEventBus: {
		emit: vi.fn(),
	},
}));

const mockGenerateMergedNodesAndActionsFn = vi.fn().mockReturnValue({ mergedNodes: [] });

vi.mock('@/features/shared/nodeCreator/composables/useActionsGeneration', () => ({
	useActionsGenerator: () => ({
		generateMergedNodesAndActions: mockGenerateMergedNodesAndActionsFn,
	}),
}));

vi.mock('@n8n/permissions', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/permissions')>()),
	getResourcePermissions: vi.fn(),
}));

vi.mock('@n8n/i18n', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/i18n')>();
	return {
		...actual,
		useI18n: () => ({
			baseText: (
				key: Parameters<typeof actual.i18n.baseText>[0],
				options?: Parameters<typeof actual.i18n.baseText>[1],
			) => (options?.interpolate ? actual.i18n.baseText(key, options) : key),
		}),
	};
});

const IN_WORKFLOW_SECTION = 'commandBar.nodes.inWorkflow';
const ADD_NODE_SECTION = 'commandBar.nodes.addNode';

describe('useNodeCommands', () => {
	let mockNodeTypesStore: ReturnType<typeof useNodeTypesStore>;
	let mockSourceControlStore: ReturnType<typeof useSourceControlStore>;
	let mockWorkflowsStore: ReturnType<typeof useWorkflowsStore>;
	let mockGetResourcePermissions: ReturnType<typeof vi.fn>;
	let mockCanvasEventBusEmit: ReturnType<typeof vi.fn>;

	const createMockNodeType = (name: string, displayName: string): INodeTypeDescription => ({
		name,
		displayName,
		description: `Mock ${displayName}`,
		version: 1,
		defaults: {},
		inputs: [],
		outputs: [],
		properties: [],
		group: [],
	});

	const setMergedNodes = (mergedNodes: INodeTypeDescription[]) => {
		mockGenerateMergedNodesAndActionsFn.mockReturnValue({ mergedNodes });
	};

	const setWorkflowNodes = (nodes: Array<{ id: string; name: string; type: string }>) => {
		useWorkflowDocumentStore(createWorkflowDocumentId('123')).setNodes(
			nodes.map((node) => createTestNode({ ...node, typeVersion: 1 })),
		);
	};

	const getNodesSource = (): CommandBarLocalSource => {
		const { source } = useNodeCommands();
		if (source?.isRemote === false) {
			return source;
		}
		throw new Error('Expected a local nodes source');
	};

	const searchNodes = (request: Partial<CommandBarSearchRequest> = {}) =>
		getNodesSource().search({ query: '', offset: 0, limit: 100, ...request });

	const searchNodeIds = (query = '') => searchNodes({ query }).items.map((item) => item.id);

	const denyUpdatePermission = () => {
		mockGetResourcePermissions.mockReturnValue({
			workflow: { update: false, execute: true },
		});
	};

	beforeEach(() => {
		vi.clearAllMocks();

		setActivePinia(createTestingPinia({ stubActions: false }));

		mockGetResourcePermissions = vi.mocked(getResourcePermissions);
		mockCanvasEventBusEmit = vi.mocked(canvasEventBus.emit);

		mockNodeTypesStore = useNodeTypesStore();
		vi.spyOn(mockNodeTypesStore, 'isNodeTypeUnavailable').mockReturnValue(false);
		mockSourceControlStore = useSourceControlStore();
		mockWorkflowsStore = useWorkflowsStore();

		mockGetResourcePermissions.mockReturnValue({
			workflow: { update: true, execute: true },
		});

		setMergedNodes([]);

		Object.defineProperty(mockNodeTypesStore, 'getNodeType', {
			value: vi.fn((type: string) => createMockNodeType(type, type)),
		});

		Object.defineProperty(mockSourceControlStore, 'preferences', {
			value: { branchReadOnly: false },
		});

		Object.defineProperty(mockWorkflowsStore, 'workflow', {
			value: { isArchived: false, scopes: [], nodes: [] },
		});

		Object.defineProperty(mockWorkflowsStore, 'isNewWorkflow', {
			value: false,
		});

		Object.defineProperty(mockWorkflowsStore, 'workflowId', {
			value: '123',
			writable: true,
		});

		Object.defineProperty(mockWorkflowsStore, 'isWorkflowSaved', {
			value: { '123': true },
			writable: true,
		});

		mockAddNodes.mockResolvedValue([{ id: 'node-1' }]);
	});

	describe('add sticky note command', () => {
		it('should return only the add sticky note command with the Shift+S shortcut', () => {
			const { commands } = useNodeCommands();

			expect(commands.value).toEqual([
				expect.objectContaining({
					id: 'add-sticky',
					title: 'commandBar.nodes.addStickyNote',
					section: 'commandBar.sections.nodes',
					shortcut: { shiftKey: true, keys: ['s'] },
				}),
			]);
		});

		it('should not include add sticky note command when the sticky note type is unavailable', () => {
			vi.mocked(mockNodeTypesStore.isNodeTypeUnavailable).mockReturnValue(true);

			const { commands } = useNodeCommands();

			expect(commands.value).toEqual([]);
		});

		it('should not include add sticky note command when user lacks update permission', () => {
			denyUpdatePermission();

			const { commands } = useNodeCommands();

			expect(commands.value).toEqual([]);
		});

		it('should not include add sticky note command when branch is read-only', () => {
			Object.defineProperty(mockSourceControlStore, 'preferences', {
				value: { branchReadOnly: true },
			});

			const { commands } = useNodeCommands();

			expect(commands.value).toEqual([]);
		});

		it('should not include add sticky note command when workflow is archived', () => {
			useWorkflowDocumentStore(createWorkflowDocumentId('123')).setIsArchived(true);

			const { commands } = useNodeCommands();

			expect(commands.value).toEqual([]);
		});

		it('should include add sticky note command for an unsaved workflow without permissions', () => {
			mockGetResourcePermissions.mockReturnValue({
				workflow: { update: false, execute: false },
			});
			Object.defineProperty(mockWorkflowsStore, 'isWorkflowSaved', {
				value: {},
				writable: true,
			});

			const { commands } = useNodeCommands();

			expect(commands.value.map((command) => command.id)).toEqual(['add-sticky']);
		});

		it('should emit create:sticky event when sticky note command is executed', () => {
			const { commands } = useNodeCommands();

			void commands.value[0].handler?.();

			expect(mockCanvasEventBusEmit).toHaveBeenCalledWith('create:sticky');
		});
	});

	describe('nodes source', () => {
		it('should expose an available local source with the nodes id', () => {
			const source = getNodesSource();

			expect(source.id).toBe('nodes');
			expect(source.title).toBe('commandBar.sections.nodes');
			expect(source.isAvailable()).toBe(true);
		});

		it('should return no items when the workflow is empty and no node types exist', () => {
			expect(searchNodes()).toEqual({ items: [], hasMore: false });
		});
	});

	describe('nodes in the workflow', () => {
		beforeEach(() => {
			vi.mocked(mockNodeTypesStore.getNodeType).mockImplementation((type: string) =>
				createMockNodeType(type, type === 'n8n-nodes-base.manualTrigger' ? 'Manual Trigger' : type),
			);
			setWorkflowNodes([
				{ id: 'node-1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' },
				{ id: 'node-2', name: 'Fetch data', type: 'n8n-nodes-base.httpRequest' },
			]);
		});

		it('should list workflow nodes with the node type display name as description', () => {
			const { items } = searchNodes();

			expect(items).toEqual([
				expect.objectContaining({
					id: 'node-1',
					title: 'Start',
					description: 'Manual Trigger',
					section: IN_WORKFLOW_SECTION,
				}),
				expect.objectContaining({
					id: 'node-2',
					title: 'Fetch data',
					section: IN_WORKFLOW_SECTION,
				}),
			]);
		});

		it('should set the node active when a workflow node item is selected', async () => {
			const { items } = searchNodes();

			await items[0].handler?.();

			expect(mockSetNodeActive).toHaveBeenCalledWith('node-1', 'command_bar');
		});

		it('should match workflow nodes by node type display name', () => {
			expect(searchNodeIds('manual trigger')).toEqual(['node-1']);
		});

		it('should keep listing workflow nodes when user lacks update permission', () => {
			setMergedNodes([createMockNodeType('n8n-nodes-base.slack', 'Slack')]);
			denyUpdatePermission();

			expect(searchNodeIds()).toEqual(['node-1', 'node-2']);
		});
	});

	describe('node types to add', () => {
		beforeEach(() => {
			setMergedNodes([
				createMockNodeType('n8n-nodes-base.httpRequest', 'HTTP Request'),
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
			]);
		});

		it('should list node types to add after the nodes in the workflow', () => {
			setWorkflowNodes([{ id: 'node-1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' }]);

			const { items } = searchNodes();

			expect(items.map((item) => [item.id, item.section])).toEqual([
				['node-1', IN_WORKFLOW_SECTION],
				['n8n-nodes-base.httpRequest', ADD_NODE_SECTION],
				['n8n-nodes-base.slack', ADD_NODE_SECTION],
			]);
			expect(items[1].title).toBe('HTTP Request');
			expect(mockGenerateMergedNodesAndActionsFn).toHaveBeenCalled();
		});

		it('should not list node types to add when user lacks update permission', () => {
			denyUpdatePermission();

			expect(searchNodeIds()).toEqual([]);
		});

		it('should not list node types to add when branch is read-only', () => {
			Object.defineProperty(mockSourceControlStore, 'preferences', {
				value: { branchReadOnly: true },
			});

			expect(searchNodeIds()).toEqual([]);
		});

		it('should not list node types to add when workflow is archived', () => {
			useWorkflowDocumentStore(createWorkflowDocumentId('123')).setIsArchived(true);

			expect(searchNodeIds()).toEqual([]);
		});

		it('should list node types to add for an unsaved workflow without permissions', () => {
			mockGetResourcePermissions.mockReturnValue({
				workflow: { update: false, execute: false },
			});
			Object.defineProperty(mockWorkflowsStore, 'isWorkflowSaved', {
				value: {},
				writable: true,
			});

			expect(searchNodeIds()).toEqual(['n8n-nodes-base.httpRequest', 'n8n-nodes-base.slack']);
		});

		it('should add the node and select it when a node type item is selected', async () => {
			const slackItem = searchNodes().items.find((item) => item.id === 'n8n-nodes-base.slack');

			await slackItem?.handler?.();

			expect(mockAddNodes).toHaveBeenCalledWith([{ type: 'n8n-nodes-base.slack' }]);
			expect(mockCanvasEventBusEmit).toHaveBeenCalledWith('nodes:select', { ids: ['node-1'] });
		});

		it('should not select a node when no node was added', async () => {
			mockAddNodes.mockResolvedValue([]);

			await searchNodes().items[0].handler?.();

			expect(mockCanvasEventBusEmit).not.toHaveBeenCalled();
		});
	});

	describe('search ranking', () => {
		it('should rank node types by fuzzy match on the title and exclude non-matching ones', () => {
			setMergedNodes([
				createMockNodeType('n8n-nodes-base.slackTrigger', 'Slack Trigger'),
				createMockNodeType('n8n-nodes-base.httpRequest', 'HTTP Request'),
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
			]);

			expect(searchNodeIds('slack')).toEqual([
				'n8n-nodes-base.slack',
				'n8n-nodes-base.slackTrigger',
			]);
		});

		it('should match node types by their aliases', () => {
			setMergedNodes([
				{
					...createMockNodeType('n8n-nodes-base.httpRequest', 'HTTP Request'),
					codex: { alias: ['cURL', 'API'] },
				},
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
			]);

			const { items } = searchNodes({ query: 'curl' });

			expect(items.map((item) => item.id)).toEqual(['n8n-nodes-base.httpRequest']);
			expect(items[0].keywords).toEqual(['cURL', 'API']);
		});

		it('should list matching workflow nodes before better matching node types', () => {
			setWorkflowNodes([{ id: 'node-1', name: 'Post to Slack', type: 'n8n-nodes-base.slack' }]);
			setMergedNodes([createMockNodeType('n8n-nodes-base.slack', 'Slack')]);

			expect(searchNodeIds('slack')).toEqual(['node-1', 'n8n-nodes-base.slack']);
		});

		it('should list restricted node types last even when they match better', () => {
			setMergedNodes([
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
				createMockNodeType('n8n-nodes-base.slackTrigger', 'Slack Trigger'),
			]);
			mockRestrictedNodeTypes({ 'n8n-nodes-base.slack': 'instance' });

			const { items } = searchNodes({ query: 'slack' });

			expect(items.map((item) => [item.id, item.disabled])).toEqual([
				['n8n-nodes-base.slackTrigger', false],
				['n8n-nodes-base.slack', true],
			]);
		});
	});

	describe('restricted node types', () => {
		it('should list a restricted node type last and disabled instead of hiding it', () => {
			setMergedNodes([
				createMockNodeType('n8n-nodes-base.gmail', 'Gmail'),
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
			]);
			mockRestrictedNodeTypes({ 'n8n-nodes-base.gmail': 'instance' });

			const { items } = searchNodes();

			expect(items.map((item) => [item.id, item.disabled])).toEqual([
				['n8n-nodes-base.slack', false],
				['n8n-nodes-base.gmail', true],
			]);
			expect(items[1].title).toBe('Gmail');
		});

		it('should disable a credential-only node type when HTTP Request is restricted', () => {
			setMergedNodes([
				createMockNodeType('n8n-creds-base.sysdigApi', 'Sysdig'),
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
			]);
			mockRestrictedNodeTypes({ 'n8n-nodes-base.httpRequest': 'instance' });

			const { items } = searchNodes();

			expect(items.map((item) => [item.id, item.disabled])).toEqual([
				['n8n-nodes-base.slack', false],
				['n8n-creds-base.sysdigApi', true],
			]);
		});

		it('should disable a node type the policy restricts', () => {
			setMergedNodes([
				createMockNodeType('n8n-nodes-base.httpRequest', 'HTTP Request'),
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
			]);
			mockRestrictedNodeTypes({ 'n8n-nodes-base.slack': 'instance' });

			const { items } = searchNodes();

			expect(items.map((item) => [item.id, item.disabled])).toEqual([
				['n8n-nodes-base.httpRequest', false],
				['n8n-nodes-base.slack', true],
			]);
		});

		it.each(['instance', 'project'] as const)(
			'should explain a node type restricted in the %s scope at the end of its row',
			(scope) => {
				setMergedNodes([
					createMockNodeType('n8n-nodes-base.httpRequest', 'HTTP Request'),
					createMockNodeType('n8n-nodes-base.slack', 'Slack'),
				]);
				mockRestrictedNodeTypes({ 'n8n-nodes-base.slack': scope });

				const { items } = searchNodes();

				expect(items[0].trailing).toBeUndefined();
				expect(items[1].trailing).toEqual({
					component: CommandBarRestrictedNode,
					props: {
						nodeTypeName: 'Slack',
						restriction: expect.objectContaining({ scope }),
					},
				});
			},
		);
	});

	describe('engine v2 compatibility', () => {
		beforeEach(() => {
			setMergedNodes([
				createMockNodeType('n8n-nodes-base.gmail', 'Gmail'),
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
			]);
			mockEngineV2Compatibility({ unsupportedNodeTypes: ['n8n-nodes-base.gmail'] });
			useSettingsStore().settings.activeModules = ['engine-v2'];
		});

		it('should disable a node type that engine v2 does not support', () => {
			useWorkflowDocumentStore(createWorkflowDocumentId('123')).mergeSettings({
				engineType: 'v2',
			});

			const { items } = searchNodes();

			// Search lists every disabled item last.
			expect(items.map((item) => [item.id, item.disabled])).toEqual([
				['n8n-nodes-base.slack', false],
				['n8n-nodes-base.gmail', true],
			]);
		});

		it('should enable every node type when the workflow runs on engine v1', () => {
			useWorkflowDocumentStore(createWorkflowDocumentId('123')).mergeSettings({
				engineType: 'v1',
			});

			const { items } = searchNodes();

			expect(items.map((item) => [item.id, item.disabled])).toEqual([
				['n8n-nodes-base.gmail', false],
				['n8n-nodes-base.slack', false],
			]);
		});

		it('should enable every node type when the engine-v2 module is off', () => {
			useSettingsStore().settings.activeModules = [];
			useWorkflowDocumentStore(createWorkflowDocumentId('123')).mergeSettings({
				engineType: 'v2',
			});

			const { items } = searchNodes();

			expect(items.map((item) => [item.id, item.disabled])).toEqual([
				['n8n-nodes-base.gmail', false],
				['n8n-nodes-base.slack', false],
			]);
		});

		it('should show no explanation for a node type that is only incompatible', () => {
			useWorkflowDocumentStore(createWorkflowDocumentId('123')).mergeSettings({
				engineType: 'v2',
			});

			const { items } = searchNodes();

			expect(items.find((item) => item.id === 'n8n-nodes-base.gmail')?.trailing).toBeUndefined();
		});

		it('should explain the policy for a node type that is also restricted', () => {
			mockRestrictedNodeTypes({ 'n8n-nodes-base.gmail': 'instance' });
			useWorkflowDocumentStore(createWorkflowDocumentId('123')).mergeSettings({
				engineType: 'v2',
			});

			const { items } = searchNodes();
			const gmail = items.find((item) => item.id === 'n8n-nodes-base.gmail');

			expect(gmail?.disabled).toBe(true);
			expect(gmail?.trailing).toEqual({
				component: CommandBarRestrictedNode,
				props: {
					nodeTypeName: 'Gmail',
					restriction: expect.objectContaining({ scope: 'instance' }),
				},
			});
		});
	});

	describe('pagination', () => {
		beforeEach(() => {
			setWorkflowNodes([{ id: 'node-1', name: 'Start', type: 'n8n-nodes-base.manualTrigger' }]);
			setMergedNodes([
				createMockNodeType('n8n-nodes-base.httpRequest', 'HTTP Request'),
				createMockNodeType('n8n-nodes-base.slack', 'Slack'),
			]);
		});

		it('should return the first page and report more items', () => {
			const { items, hasMore } = searchNodes({ offset: 0, limit: 2 });

			expect(items.map((item) => item.id)).toEqual(['node-1', 'n8n-nodes-base.httpRequest']);
			expect(hasMore).toBe(true);
		});

		it('should return the last page and report no more items', () => {
			const { items, hasMore } = searchNodes({ offset: 2, limit: 2 });

			expect(items.map((item) => item.id)).toEqual(['n8n-nodes-base.slack']);
			expect(hasMore).toBe(false);
		});
	});

	// Regression tests for NODE-6015.
	// Auto-generated HITL tool variants reuse the source node displayName (see hitl-tools.ts).
	// The command bar keeps them addable and gives each variant a distinct title.
	describe('HITL tool variants', () => {
		const createRegularNodeType = (
			name: string,
			displayName: string,
			icon: INodeTypeDescription['icon'],
			description: string,
		): INodeTypeDescription => ({
			...createMockNodeType(name, displayName),
			icon,
			description,
			group: ['transform'],
			defaults: { name: displayName },
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			codex: {
				categories: ['Communication'],
				subcategories: { Communication: ['Messaging'] },
			},
		});

		const createAiToolNodeType = (
			name: string,
			displayName: string,
			icon: INodeTypeDescription['icon'],
			description: string,
		): INodeTypeDescription => ({
			...createMockNodeType(`${name}Tool`, `${displayName} Tool`),
			icon,
			description,
			group: ['transform'],
			defaults: { name: displayName },
			inputs: [],
			outputs: [NodeConnectionTypes.AiTool],
			codex: {
				categories: ['AI'],
				subcategories: {
					AI: ['Tools'],
					Tools: ['Other Tools'],
				},
				resources: {},
			},
		});

		const createHitlToolNodeType = (
			name: string,
			displayName: string,
			icon: INodeTypeDescription['icon'],
		): INodeTypeDescription => ({
			...createMockNodeType(`${name}HitlTool`, displayName),
			icon,
			subtitle: 'Send and wait',
			description: 'Request human approval for tools',
			group: ['transform'],
			defaults: { name: displayName },
			skipNameGeneration: true,
			inputs: [
				{
					displayName: 'Tool',
					type: NodeConnectionTypes.AiTool,
					required: true,
				},
			],
			outputs: [
				{
					displayName: 'Human review',
					type: NodeConnectionTypes.AiTool,
					filter: {
						nodes: ['@n8n/n8n-nodes-langchain.agent', '@n8n/n8n-nodes-langchain.agentTool'],
					},
				},
			],
			codex: {
				categories: ['AI'],
				subcategories: {
					AI: ['Tools'],
					Tools: ['Human in the Loop'],
				},
				resources: {},
			},
		});

		const setVisibleNodeTypes = (nodeTypes: INodeTypeDescription[]) => {
			mockNodeTypesStore.setNodeTypes(nodeTypes);
			vi.mocked(mockNodeTypesStore.getNodeType).mockImplementation(
				(type: string) =>
					nodeTypes.find((nodeType) => nodeType.name === type) ?? createMockNodeType(type, type),
			);
			mockGenerateMergedNodesAndActionsFn.mockImplementation(
				(visibleTypes: INodeTypeDescription[]) => ({ mergedNodes: visibleTypes }),
			);
		};

		const findIndistinguishableDuplicates = (query: string, baseNodeId: string) => {
			const addNodeItems = searchNodes({ query }).items.filter(
				(item) => item.section === ADD_NODE_SECTION,
			);
			const baseItem = addNodeItems.find((item) => item.id === baseNodeId);
			expect(baseItem).toBeDefined();

			return addNodeItems
				.filter((item) => item.id !== baseItem?.id)
				.filter(
					(item) =>
						item.title === baseItem?.title &&
						(item.description?.trim() ?? '') === (baseItem?.description?.trim() ?? ''),
				)
				.map((item) => ({
					id: item.id,
					title: item.title,
					description: item.description,
				}));
		};

		it('should return unambiguous entries for regular nodes without HITL variants', () => {
			setVisibleNodeTypes([
				createRegularNodeType(
					'n8n-nodes-base.gmail',
					'Gmail',
					'file:gmail.svg',
					'Consume the Gmail API',
				),
				createRegularNodeType(
					'n8n-nodes-base.slack',
					'Slack',
					'file:slack.svg',
					'Consume Slack API',
				),
			]);

			const { items } = searchNodes({ query: 'gmail' });

			expect(items.map((item) => ({ id: item.id, title: item.title }))).toEqual([
				{ id: 'n8n-nodes-base.gmail', title: 'Gmail' },
			]);
			expect(findIndistinguishableDuplicates('gmail', 'n8n-nodes-base.gmail')).toEqual([]);
		});

		it('should give the Gmail HITL tool variant a distinct title and keep it searchable', () => {
			setVisibleNodeTypes([
				createRegularNodeType(
					'n8n-nodes-base.gmail',
					'Gmail',
					'file:gmail.svg',
					'Consume the Gmail API',
				),
				createHitlToolNodeType('n8n-nodes-base.gmail', 'Gmail', 'file:gmail.svg'),
				createAiToolNodeType(
					'n8n-nodes-base.gmail',
					'Gmail',
					'file:gmail.svg',
					'Consume the Gmail API',
				),
			]);

			expect(findIndistinguishableDuplicates('gmail', 'n8n-nodes-base.gmail')).toEqual([]);
			expect(
				searchNodes({ query: 'gmail' }).items.map((item) => ({ id: item.id, title: item.title })),
			).toEqual([
				{ id: 'n8n-nodes-base.gmail', title: 'Gmail' },
				{ id: 'n8n-nodes-base.gmailTool', title: 'Gmail Tool' },
				{ id: 'n8n-nodes-base.gmailHitlTool', title: 'Gmail (Human review tool)' },
			]);
		});

		it.each([
			{
				query: 'slack',
				name: 'n8n-nodes-base.slack',
				displayName: 'Slack',
				icon: 'file:slack.svg' as const,
				description: 'Consume Slack API',
			},
			{
				query: 'discord',
				name: 'n8n-nodes-base.discord',
				displayName: 'Discord',
				icon: 'file:discord.svg' as const,
				description: 'Sends data to Discord',
			},
			{
				query: 'telegram',
				name: 'n8n-nodes-base.telegram',
				displayName: 'Telegram',
				icon: 'file:telegram.svg' as const,
				description: 'Sends data to Telegram',
			},
			{
				query: 'chat',
				name: '@n8n/n8n-nodes-langchain.chat',
				displayName: 'Chat',
				icon: 'file:chat.svg' as const,
				description: 'Send a message into the chat',
			},
		])(
			'should distinguish the $displayName HITL tool variant by title',
			({ query, name, displayName, icon, description }) => {
				setVisibleNodeTypes([
					createRegularNodeType(name, displayName, icon, description),
					createHitlToolNodeType(name, displayName, icon),
				]);

				expect(findIndistinguishableDuplicates(query, name)).toEqual([]);
				expect(
					searchNodes({ query }).items.map((item) => ({ id: item.id, title: item.title })),
				).toEqual([
					{ id: name, title: displayName },
					{ id: `${name}HitlTool`, title: `${displayName} (Human review tool)` },
				]);
			},
		);

		it('should match HITL tool variants when searching for human review or hitl', () => {
			setVisibleNodeTypes([
				createRegularNodeType(
					'n8n-nodes-base.gmail',
					'Gmail',
					'file:gmail.svg',
					'Consume the Gmail API',
				),
				createHitlToolNodeType('n8n-nodes-base.gmail', 'Gmail', 'file:gmail.svg'),
				createAiToolNodeType(
					'n8n-nodes-base.gmail',
					'Gmail',
					'file:gmail.svg',
					'Consume the Gmail API',
				),
				createRegularNodeType(
					'@n8n/n8n-nodes-langchain.chat',
					'Chat',
					'file:chat.svg',
					'Send a message into the chat',
				),
				createHitlToolNodeType('@n8n/n8n-nodes-langchain.chat', 'Chat', 'file:chat.svg'),
			]);

			expect(searchNodeIds('human review')).toEqual([
				'@n8n/n8n-nodes-langchain.chatHitlTool',
				'n8n-nodes-base.gmailHitlTool',
			]);
			expect(searchNodeIds('hitl')).toEqual([
				'@n8n/n8n-nodes-langchain.chatHitlTool',
				'n8n-nodes-base.gmailHitlTool',
			]);
		});

		it('should add and select the HITL tool node when selected from the command bar', async () => {
			setVisibleNodeTypes([
				createRegularNodeType(
					'n8n-nodes-base.gmail',
					'Gmail',
					'file:gmail.svg',
					'Consume the Gmail API',
				),
				createHitlToolNodeType('n8n-nodes-base.gmail', 'Gmail', 'file:gmail.svg'),
			]);

			const hitlItem = searchNodes({ query: 'gmail' }).items.find(
				(item) => item.id === 'n8n-nodes-base.gmailHitlTool',
			);

			await hitlItem?.handler?.();

			expect(mockAddNodes).toHaveBeenCalledWith([{ type: 'n8n-nodes-base.gmailHitlTool' }]);
			expect(mockCanvasEventBusEmit).toHaveBeenCalledWith('nodes:select', { ids: ['node-1'] });
		});

		it('should list a policy-restricted HITL tool variant last and disabled with its distinct title', () => {
			setVisibleNodeTypes([
				createRegularNodeType(
					'n8n-nodes-base.gmail',
					'Gmail',
					'file:gmail.svg',
					'Consume the Gmail API',
				),
				createHitlToolNodeType('n8n-nodes-base.gmail', 'Gmail', 'file:gmail.svg'),
			]);
			mockRestrictedNodeTypes({ 'n8n-nodes-base.gmailHitlTool': 'instance' });

			const { items } = searchNodes({ query: 'gmail' });

			expect(items.map((item) => [item.id, item.title, item.disabled])).toEqual([
				['n8n-nodes-base.gmail', 'Gmail', false],
				['n8n-nodes-base.gmailHitlTool', 'Gmail (Human review tool)', true],
			]);
			expect(items[1].trailing).toEqual({
				component: CommandBarRestrictedNode,
				props: {
					nodeTypeName: 'Gmail (Human review tool)',
					restriction: expect.objectContaining({ scope: 'instance' }),
				},
			});
		});

		it('should distinguish an existing HITL tool node in the workflow by its type description', () => {
			setVisibleNodeTypes([
				createRegularNodeType(
					'n8n-nodes-base.gmail',
					'Gmail',
					'file:gmail.svg',
					'Consume the Gmail API',
				),
				createHitlToolNodeType('n8n-nodes-base.gmail', 'Gmail', 'file:gmail.svg'),
			]);
			setWorkflowNodes([
				{ id: 'regular-node-1', name: 'Gmail', type: 'n8n-nodes-base.gmail' },
				{ id: 'hitl-node-1', name: 'Gmail1', type: 'n8n-nodes-base.gmailHitlTool' },
			]);

			const { items } = searchNodes({ query: 'gmail' });

			expect(
				items.map((item) => ({
					id: item.id,
					title: item.title,
					description: item.description,
					section: item.section,
				})),
			).toEqual([
				{
					id: 'regular-node-1',
					title: 'Gmail',
					description: 'Gmail',
					section: IN_WORKFLOW_SECTION,
				},
				{
					id: 'hitl-node-1',
					title: 'Gmail1',
					description: 'Gmail (Human review tool)',
					section: IN_WORKFLOW_SECTION,
				},
				{
					id: 'n8n-nodes-base.gmail',
					title: 'Gmail',
					description: undefined,
					section: ADD_NODE_SECTION,
				},
				{
					id: 'n8n-nodes-base.gmailHitlTool',
					title: 'Gmail (Human review tool)',
					description: undefined,
					section: ADD_NODE_SECTION,
				},
			]);
		});
	});
});
