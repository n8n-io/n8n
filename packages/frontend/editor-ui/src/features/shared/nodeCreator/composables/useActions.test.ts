import { setActivePinia } from 'pinia';
import { createTestingPinia } from '@pinia/testing';
import { useNodeCreatorStore } from '@/features/shared/nodeCreator/nodeCreator.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useActions } from './useActions';
import { mockRestrictedNodeTypes } from '@n8n/frontend-module-type-availability-policies/__tests__/mocks';
import { mockEngineV2Compatibility } from '@n8n/frontend-module-engine-v2/__tests__/mocks';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { IWorkflowSettings } from 'n8n-workflow';
import {
	AGENT_NODE_TYPE,
	AI_CATEGORY_LANGUAGE_MODELS,
	BASIC_CHAIN_NODE_TYPE,
	GITHUB_TRIGGER_NODE_TYPE,
	HTTP_REQUEST_NODE_TYPE,
	MANUAL_TRIGGER_NODE_TYPE,
	MESSAGE_AN_AGENT_NODE_TYPE,
	NODE_CREATOR_OPEN_SOURCES,
	OPEN_AI_NODE_MESSAGE_ASSISTANT_TYPE,
	OPEN_AI_NODE_TYPE,
	NO_OP_NODE_TYPE,
	OPEN_AI_CHAT_MODEL_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	SLACK_NODE_TYPE,
	SPLIT_IN_BATCHES_NODE_TYPE,
	TRIGGER_NODE_CREATOR_VIEW,
	WEBHOOK_NODE_TYPE,
} from '@/app/constants';
import {
	CHAIN_LLM_LANGCHAIN_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	NodeConnectionTypes,
	type INodeTypeDescription,
} from 'n8n-workflow';
import type { INodeUi } from '@/Interface';

const mockTriggerNodeType = (type: string): Record<number, INodeTypeDescription> => ({
	1: {
		name: type,
		displayName: type,
		group: ['trigger'],
		version: 1,
		defaults: {},
		inputs: [],
		outputs: [],
		properties: [],
		description: '',
	},
});

const mockLanguageModelNodeType = (type: string): Record<number, INodeTypeDescription> => ({
	1: {
		name: type,
		displayName: type,
		group: ['transform'],
		version: 1,
		defaults: {},
		inputs: [],
		outputs: [],
		properties: [],
		description: '',
		codex: { subcategories: { [AI_CATEGORY_LANGUAGE_MODELS]: [type] } },
	},
});

const mockDocumentStoreState = vi.hoisted(() => ({
	allNodes: [] as INodeUi[],
	workflowTriggerNodes: [] as INodeUi[],
	aiNodes: [] as INodeUi[],
	name: '',
	settings: {} as IWorkflowSettings,
	connectionsBySourceNode: {},
	getPinDataSnapshot: () => ({}),
	getNodeById: (_id: string) => undefined as INodeUi | undefined,
	onNodesChange: vi.fn(() => ({ off: vi.fn() })),
}));
vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: () => mockDocumentStoreState,
	createWorkflowDocumentId: (id: string) => `${id}@latest`,
	injectWorkflowDocumentStore: () => ({ value: mockDocumentStoreState }),
}));

describe('useActions', () => {
	beforeAll(() => {
		setActivePinia(createTestingPinia());
	});

	afterEach(() => {
		vi.clearAllMocks();
		vi.mocked(useNodeTypesStore().isNodeTypeUnavailable).mockReset();
		mockDocumentStoreState.allNodes = [];
		mockDocumentStoreState.getNodeById = () => undefined;
		mockDocumentStoreState.settings = {};
		useUIStore().lastInteractedWithNodeId = undefined;
		useNodeCreatorStore().openingContext = null;
	});

	describe('getAddedNodesAndConnections', () => {
		it('adds nothing when any requested type is restricted', () => {
			mockRestrictedNodeTypes({ 'n8n-nodes-base.gmail': 'instance' });
			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: 'n8n-nodes-base.gmail' }])).toEqual({
				nodes: [],
				connections: [],
			});
		});

		describe('engine v2 compatibility', () => {
			beforeEach(() => {
				mockEngineV2Compatibility({ unsupportedNodeTypes: [SLACK_NODE_TYPE] });
				mockDocumentStoreState.workflowTriggerNodes = [{ name: 'Trigger' } as INodeUi];
			});

			afterEach(() => {
				mockDocumentStoreState.workflowTriggerNodes = [];
			});

			it('adds nothing when a requested type is not supported on engine v2', () => {
				vi.mocked(useSettingsStore().isModuleActive).mockReturnValue(true);
				mockDocumentStoreState.settings = { engineType: 'v2' };
				const { getAddedNodesAndConnections } = useActions();

				expect(getAddedNodesAndConnections([{ type: SLACK_NODE_TYPE }])).toEqual({
					nodes: [],
					connections: [],
				});
			});

			it('adds the requested node alone when a node it adds on its own is not supported on engine v2', () => {
				vi.mocked(useSettingsStore().isModuleActive).mockReturnValue(true);
				mockDocumentStoreState.settings = { engineType: 'v2' };
				mockDocumentStoreState.workflowTriggerNodes = [];
				mockEngineV2Compatibility({ unsupportedNodeTypes: [MANUAL_TRIGGER_NODE_TYPE] });
				const nodeCreatorStore = useNodeCreatorStore();
				vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
					NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
				);
				vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(
					TRIGGER_NODE_CREATOR_VIEW,
				);
				const { getAddedNodesAndConnections } = useActions();

				expect(getAddedNodesAndConnections([{ type: HTTP_REQUEST_NODE_TYPE }])).toEqual({
					nodes: [{ type: HTTP_REQUEST_NODE_TYPE, openDetail: true }],
					connections: [],
				});
			});

			it('adds a chat model alone when engine v2 does not run the Chat Trigger and the LLM Chain', () => {
				vi.mocked(useSettingsStore().isModuleActive).mockReturnValue(true);
				mockDocumentStoreState.settings = { engineType: 'v2' };
				mockDocumentStoreState.workflowTriggerNodes = [];
				mockDocumentStoreState.aiNodes = [];
				mockEngineV2Compatibility({
					unsupportedNodeTypes: [CHAT_TRIGGER_NODE_TYPE, CHAIN_LLM_LANGCHAIN_NODE_TYPE],
				});
				useNodeTypesStore().nodeTypes = {
					[OPEN_AI_CHAT_MODEL_NODE_TYPE]: mockLanguageModelNodeType(OPEN_AI_CHAT_MODEL_NODE_TYPE),
				};
				const { getAddedNodesAndConnections } = useActions();

				expect(getAddedNodesAndConnections([{ type: OPEN_AI_CHAT_MODEL_NODE_TYPE }])).toEqual({
					nodes: [{ type: OPEN_AI_CHAT_MODEL_NODE_TYPE, openDetail: true }],
					connections: [],
				});
			});

			it('adds the AI Agent alone when engine v2 does not run the Chat Trigger', () => {
				vi.mocked(useSettingsStore().isModuleActive).mockReturnValue(true);
				mockDocumentStoreState.settings = { engineType: 'v2' };
				mockDocumentStoreState.workflowTriggerNodes = [];
				mockEngineV2Compatibility({ unsupportedNodeTypes: [CHAT_TRIGGER_NODE_TYPE] });
				const { getAddedNodesAndConnections } = useActions();

				expect(getAddedNodesAndConnections([{ type: AGENT_NODE_TYPE }])).toEqual({
					nodes: [{ type: AGENT_NODE_TYPE, openDetail: true }],
					connections: [],
				});
			});

			it('adds nothing when the renamed type is not supported on engine v2', () => {
				vi.mocked(useSettingsStore().isModuleActive).mockReturnValue(true);
				mockDocumentStoreState.settings = { engineType: 'v2' };
				mockEngineV2Compatibility({ unsupportedNodeTypes: [OPEN_AI_NODE_TYPE] });
				const { getAddedNodesAndConnections } = useActions();

				expect(
					getAddedNodesAndConnections([{ type: OPEN_AI_NODE_MESSAGE_ASSISTANT_TYPE }]),
				).toEqual({ nodes: [], connections: [] });
			});

			it.each([
				['the engine-v2 module is off', false, 'v2'],
				['the workflow runs on engine v1', true, 'v1'],
			] as const)('adds the type when %s', (_case, moduleActive, engineType) => {
				vi.mocked(useSettingsStore().isModuleActive).mockReturnValue(moduleActive);
				mockDocumentStoreState.settings = { engineType };
				const { getAddedNodesAndConnections } = useActions();

				expect(getAddedNodesAndConnections([{ type: SLACK_NODE_TYPE }]).nodes).toEqual([
					expect.objectContaining({ type: SLACK_NODE_TYPE }),
				]);
			});
		});

		test('should insert a manual trigger node when there are no triggers', () => {
			const nodeCreatorStore = useNodeCreatorStore();

			mockDocumentStoreState.workflowTriggerNodes = [];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: HTTP_REQUEST_NODE_TYPE }])).toEqual({
				connections: [{ from: { nodeIndex: 0 }, to: { nodeIndex: 1 } }],
				nodes: [
					{ type: MANUAL_TRIGGER_NODE_TYPE, isAutoAdd: true },
					{ type: HTTP_REQUEST_NODE_TYPE, openDetail: true },
				],
			});
		});

		test.each([
			NODE_CREATOR_OPEN_SOURCES.PLUS_ENDPOINT,
			NODE_CREATOR_OPEN_SOURCES.NODE_CONNECTION_ACTION,
			NODE_CREATOR_OPEN_SOURCES.NODE_CONNECTION_DROP,
		])('should not insert a manual trigger when opened from %s', (openSource) => {
			const nodeCreatorStore = useNodeCreatorStore();

			mockDocumentStoreState.workflowTriggerNodes = [];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(openSource);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: HTTP_REQUEST_NODE_TYPE }])).toEqual({
				connections: [],
				nodes: [{ type: HTTP_REQUEST_NODE_TYPE, openDetail: true }],
			});
		});

		test('should not insert a manual trigger node when there is a trigger in the workflow', () => {
			const nodeCreatorStore = useNodeCreatorStore();

			mockDocumentStoreState.workflowTriggerNodes = [{ type: SCHEDULE_TRIGGER_NODE_TYPE } as never];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: HTTP_REQUEST_NODE_TYPE }])).toEqual({
				connections: [],
				nodes: [{ type: HTTP_REQUEST_NODE_TYPE, openDetail: true }],
			});
		});

		test('should fall back to a manual trigger when the Chat Trigger type is not loaded', () => {
			const nodeCreatorStore = useNodeCreatorStore();
			mockDocumentStoreState.workflowTriggerNodes = [];
			mockDocumentStoreState.allNodes = [];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);
			vi.mocked(useNodeTypesStore().isNodeTypeUnavailable).mockImplementation(
				(type) => type === CHAT_TRIGGER_NODE_TYPE,
			);

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: AGENT_NODE_TYPE }])).toEqual({
				connections: [{ from: { nodeIndex: 0 }, to: { nodeIndex: 1 } }],
				nodes: [
					{ type: MANUAL_TRIGGER_NODE_TYPE, isAutoAdd: true },
					{ type: AGENT_NODE_TYPE, openDetail: true },
				],
			});
		});

		test('should insert a ChatTrigger node when an AI Agent is added on an empty canvas', () => {
			mockDocumentStoreState.workflowTriggerNodes = [];
			mockDocumentStoreState.allNodes = [];

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: AGENT_NODE_TYPE }])).toEqual({
				connections: [
					{
						from: {
							nodeIndex: 0,
						},
						to: {
							nodeIndex: 1,
						},
					},
				],
				nodes: [
					{ type: CHAT_TRIGGER_NODE_TYPE, isAutoAdd: true },
					{ type: AGENT_NODE_TYPE, openDetail: true },
				],
			});
		});

		test('should insert a ChatTrigger node when an AI Agent is added with only a Manual Trigger present', () => {
			mockDocumentStoreState.workflowTriggerNodes = [{ type: MANUAL_TRIGGER_NODE_TYPE } as never];
			mockDocumentStoreState.allNodes = [{ type: MANUAL_TRIGGER_NODE_TYPE } as INodeUi];

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: AGENT_NODE_TYPE }])).toEqual({
				connections: [
					{
						from: {
							nodeIndex: 0,
						},
						to: {
							nodeIndex: 1,
						},
					},
				],
				nodes: [
					{ type: CHAT_TRIGGER_NODE_TYPE, isAutoAdd: true },
					{ type: AGENT_NODE_TYPE, openDetail: true },
				],
			});
		});

		test('should NOT insert a ChatTrigger node when connecting a compatible chat node directly to an existing Manual Trigger', () => {
			const nodeTypesStore = useNodeTypesStore();
			nodeTypesStore.nodeTypes = {
				[MANUAL_TRIGGER_NODE_TYPE]: mockTriggerNodeType(MANUAL_TRIGGER_NODE_TYPE),
			};

			const existingTriggerNode = {
				id: '1',
				name: 'Manual Trigger',
				type: MANUAL_TRIGGER_NODE_TYPE,
			} as INodeUi;
			mockDocumentStoreState.workflowTriggerNodes = [existingTriggerNode];
			mockDocumentStoreState.allNodes = [existingTriggerNode];
			mockDocumentStoreState.getNodeById = (id) =>
				id === existingTriggerNode.id ? existingTriggerNode : undefined;
			useUIStore().lastInteractedWithNodeId = existingTriggerNode.id;

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: BASIC_CHAIN_NODE_TYPE }])).toEqual({
				connections: [],
				nodes: [{ type: BASIC_CHAIN_NODE_TYPE, openDetail: true }],
			});
		});

		test('should still prepend a Chat Trigger and Chain LLM wrapper when a language model is added directly to an existing Manual Trigger', () => {
			const nodeTypesStore = useNodeTypesStore();
			nodeTypesStore.nodeTypes = {
				[MANUAL_TRIGGER_NODE_TYPE]: mockTriggerNodeType(MANUAL_TRIGGER_NODE_TYPE),
				[OPEN_AI_CHAT_MODEL_NODE_TYPE]: mockLanguageModelNodeType(OPEN_AI_CHAT_MODEL_NODE_TYPE),
			};

			const existingTriggerNode = {
				id: '1',
				name: 'Manual Trigger',
				type: MANUAL_TRIGGER_NODE_TYPE,
			} as INodeUi;
			mockDocumentStoreState.workflowTriggerNodes = [existingTriggerNode];
			mockDocumentStoreState.allNodes = [existingTriggerNode];
			mockDocumentStoreState.aiNodes = [];
			mockDocumentStoreState.getNodeById = (id) =>
				id === existingTriggerNode.id ? existingTriggerNode : undefined;
			useUIStore().lastInteractedWithNodeId = existingTriggerNode.id;

			const { getAddedNodesAndConnections } = useActions();

			// A language model node has no Main input, so the auto-connect from
			// the existing trigger would silently fail - it always needs its own
			// Chat Trigger + Chain LLM wrapper, even when opened from a trigger.
			expect(getAddedNodesAndConnections([{ type: OPEN_AI_CHAT_MODEL_NODE_TYPE }])).toEqual({
				connections: [
					{
						from: { nodeIndex: 2, type: NodeConnectionTypes.AiLanguageModel },
						to: { nodeIndex: 1 },
					},
					{ from: { nodeIndex: 0 }, to: { nodeIndex: 1 } },
				],
				nodes: [
					{ type: CHAT_TRIGGER_NODE_TYPE, isAutoAdd: true },
					{ type: CHAIN_LLM_LANGCHAIN_NODE_TYPE, isAutoAdd: true },
					{ type: OPEN_AI_CHAT_MODEL_NODE_TYPE, openDetail: true },
				],
			});
		});

		test('should skip an auto-added node whose type is not loaded and keep the other connections', () => {
			const nodeTypesStore = useNodeTypesStore();
			nodeTypesStore.nodeTypes = {
				[OPEN_AI_CHAT_MODEL_NODE_TYPE]: mockLanguageModelNodeType(OPEN_AI_CHAT_MODEL_NODE_TYPE),
			};
			vi.mocked(nodeTypesStore.isNodeTypeUnavailable).mockImplementation(
				(type) => type === CHAT_TRIGGER_NODE_TYPE,
			);
			mockDocumentStoreState.aiNodes = [];

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: OPEN_AI_CHAT_MODEL_NODE_TYPE }])).toEqual({
				connections: [
					{
						from: { nodeIndex: 1, type: NodeConnectionTypes.AiLanguageModel },
						to: { nodeIndex: 0 },
					},
				],
				nodes: [
					{ type: CHAIN_LLM_LANGCHAIN_NODE_TYPE, isAutoAdd: true },
					{ type: OPEN_AI_CHAT_MODEL_NODE_TYPE, openDetail: true },
				],
			});
		});

		test('should not insert a ChatTrigger node when an AI Agent is added with a non-trigger node prseent', () => {
			mockDocumentStoreState.workflowTriggerNodes = [{ type: GITHUB_TRIGGER_NODE_TYPE } as never];
			mockDocumentStoreState.allNodes = [
				{ type: GITHUB_TRIGGER_NODE_TYPE } as INodeUi,
				{ type: HTTP_REQUEST_NODE_TYPE } as INodeUi,
			];

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: AGENT_NODE_TYPE }])).toEqual({
				connections: [],
				nodes: [{ type: AGENT_NODE_TYPE, openDetail: true }],
			});
		});

		test('should not insert a ChatTrigger node when an AI Agent is added with a Chat Trigger already present', () => {
			mockDocumentStoreState.workflowTriggerNodes = [{ type: CHAT_TRIGGER_NODE_TYPE } as never];
			mockDocumentStoreState.allNodes = [{ type: CHAT_TRIGGER_NODE_TYPE } as INodeUi];

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: AGENT_NODE_TYPE }])).toEqual({
				connections: [],
				nodes: [{ type: AGENT_NODE_TYPE, openDetail: true }],
			});
		});

		test('should add a chat model alone when an AI Agent and a Chat Trigger are present', () => {
			useNodeTypesStore().nodeTypes = {
				[OPEN_AI_CHAT_MODEL_NODE_TYPE]: mockLanguageModelNodeType(OPEN_AI_CHAT_MODEL_NODE_TYPE),
				[CHAT_TRIGGER_NODE_TYPE]: mockTriggerNodeType(CHAT_TRIGGER_NODE_TYPE),
			};
			const chatTrigger = { type: CHAT_TRIGGER_NODE_TYPE } as INodeUi;
			const agent = { type: AGENT_NODE_TYPE } as INodeUi;
			mockDocumentStoreState.workflowTriggerNodes = [chatTrigger];
			mockDocumentStoreState.allNodes = [chatTrigger, agent];
			mockDocumentStoreState.aiNodes = [agent];

			const { getAddedNodesAndConnections } = useActions();
			const added = getAddedNodesAndConnections([{ type: OPEN_AI_CHAT_MODEL_NODE_TYPE }]);
			mockDocumentStoreState.aiNodes = [];

			expect(added).toEqual({
				connections: [],
				nodes: [{ type: OPEN_AI_CHAT_MODEL_NODE_TYPE, openDetail: true }],
			});
		});

		test('should insert a ChatTrigger node when a Message an Agent node is added on an empty canvas', () => {
			mockDocumentStoreState.workflowTriggerNodes = [];
			mockDocumentStoreState.allNodes = [];

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: MESSAGE_AN_AGENT_NODE_TYPE }])).toEqual({
				connections: [
					{
						from: {
							nodeIndex: 0,
						},
						to: {
							nodeIndex: 1,
						},
					},
				],
				nodes: [
					{ type: CHAT_TRIGGER_NODE_TYPE, isAutoAdd: true },
					{ type: MESSAGE_AN_AGENT_NODE_TYPE, openDetail: true },
				],
			});
		});

		test('should not insert a ChatTrigger node when a Message an Agent node is added with a non-trigger node present', () => {
			mockDocumentStoreState.workflowTriggerNodes = [{ type: GITHUB_TRIGGER_NODE_TYPE } as never];
			mockDocumentStoreState.allNodes = [
				{ type: GITHUB_TRIGGER_NODE_TYPE } as INodeUi,
				{ type: HTTP_REQUEST_NODE_TYPE } as INodeUi,
			];

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: MESSAGE_AN_AGENT_NODE_TYPE }])).toEqual({
				connections: [],
				nodes: [{ type: MESSAGE_AN_AGENT_NODE_TYPE, openDetail: true }],
			});
		});

		test('should insert a No Op node when a Loop Over Items Node is added', () => {
			const nodeCreatorStore = useNodeCreatorStore();

			mockDocumentStoreState.workflowTriggerNodes = [];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: SPLIT_IN_BATCHES_NODE_TYPE }])).toEqual({
				connections: [
					{ from: { nodeIndex: 0 }, to: { nodeIndex: 1 } },
					{ from: { nodeIndex: 1, outputIndex: 1 }, to: { nodeIndex: 2 } },
					{ from: { nodeIndex: 2 }, to: { nodeIndex: 1 } },
				],
				nodes: [
					{ isAutoAdd: true, type: MANUAL_TRIGGER_NODE_TYPE },
					{ openDetail: true, type: SPLIT_IN_BATCHES_NODE_TYPE },
					{
						isAutoAdd: true,
						name: 'Replace Me',
						type: NO_OP_NODE_TYPE,
						placeholder: true,
						positionOffset: [0, 208],
					},
				],
			});
		});

		test('should insert a No Op node when a Loop Over Items Node is added from a plus endpoint', () => {
			mockDocumentStoreState.workflowTriggerNodes = [{ type: MANUAL_TRIGGER_NODE_TYPE } as never];
			vi.spyOn(useNodeCreatorStore(), 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.PLUS_ENDPOINT,
			);

			const { getAddedNodesAndConnections } = useActions();

			expect(getAddedNodesAndConnections([{ type: SPLIT_IN_BATCHES_NODE_TYPE }])).toEqual({
				connections: [
					{ from: { nodeIndex: 0, outputIndex: 1 }, to: { nodeIndex: 1 } },
					{ from: { nodeIndex: 1 }, to: { nodeIndex: 0 } },
				],
				nodes: [
					{ openDetail: true, type: SPLIT_IN_BATCHES_NODE_TYPE },
					expect.objectContaining({ name: 'Replace Me', type: NO_OP_NODE_TYPE }),
				],
			});
		});

		test('should connect node to schedule trigger when adding them together', () => {
			const nodeCreatorStore = useNodeCreatorStore();
			const nodeTypesStore = useNodeTypesStore();

			mockDocumentStoreState.workflowTriggerNodes = [{ type: SCHEDULE_TRIGGER_NODE_TYPE } as never];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);
			nodeTypesStore.nodeTypes = {
				[SCHEDULE_TRIGGER_NODE_TYPE]: {
					1: {
						name: SCHEDULE_TRIGGER_NODE_TYPE,
						displayName: 'Schedule Trigger',
						group: ['trigger'],
						version: 1,
						defaults: {},
						inputs: [],
						outputs: [],
						properties: [],
						description: '',
					},
				},
			};
			const { getAddedNodesAndConnections } = useActions();

			expect(
				getAddedNodesAndConnections([
					{ type: SCHEDULE_TRIGGER_NODE_TYPE, openDetail: true },
					{ type: SLACK_NODE_TYPE },
				]),
			).toEqual({
				connections: [{ from: { nodeIndex: 0 }, to: { nodeIndex: 1 } }],
				nodes: [{ type: SCHEDULE_TRIGGER_NODE_TYPE, openDetail: true }, { type: SLACK_NODE_TYPE }],
			});
		});

		test('should connect node to webhook trigger when adding them together', () => {
			const nodeCreatorStore = useNodeCreatorStore();
			const nodeTypesStore = useNodeTypesStore();

			mockDocumentStoreState.workflowTriggerNodes = [{ type: SCHEDULE_TRIGGER_NODE_TYPE } as never];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);
			nodeTypesStore.nodeTypes = {
				[WEBHOOK_NODE_TYPE]: {
					1: {
						name: WEBHOOK_NODE_TYPE,
						displayName: 'Webhook',
						group: ['trigger'],
						version: 1,
						defaults: {},
						inputs: [],
						outputs: [],
						properties: [],
						description: '',
					},
				},
			};
			const { getAddedNodesAndConnections } = useActions();

			expect(
				getAddedNodesAndConnections([
					{ type: WEBHOOK_NODE_TYPE, openDetail: true },
					{ type: SLACK_NODE_TYPE },
				]),
			).toEqual({
				connections: [{ from: { nodeIndex: 0 }, to: { nodeIndex: 1 } }],
				nodes: [{ type: WEBHOOK_NODE_TYPE, openDetail: true }, { type: SLACK_NODE_TYPE }],
			});
		});
	});

	describe('setAddedNodeActionParameters', () => {
		// Gmail, like the restricted case above: the policy store mock outlives the test.
		const GMAIL = 'n8n-nodes-base.gmail';
		const action = { name: 'Send a message', key: GMAIL, value: {} };

		it('waits for the node of a type that the node creator adds', () => {
			mockEngineV2Compatibility();
			const { setAddedNodeActionParameters } = useActions();

			setAddedNodeActionParameters({ ...action, key: NO_OP_NODE_TYPE });

			expect(mockDocumentStoreState.onNodesChange).toHaveBeenCalledTimes(1);
		});

		// The node creator adds nothing for these types, so a watcher would wait for a later node.
		it('does not wait for a type that engine v2 does not support', () => {
			vi.mocked(useSettingsStore().isModuleActive).mockReturnValue(true);
			mockDocumentStoreState.settings = { engineType: 'v2' };
			mockEngineV2Compatibility({ unsupportedNodeTypes: [GMAIL] });
			const { setAddedNodeActionParameters } = useActions();

			setAddedNodeActionParameters(action);

			expect(mockDocumentStoreState.onNodesChange).not.toHaveBeenCalled();
		});

		it('does not wait for a type that a policy restricts', () => {
			mockRestrictedNodeTypes({ [GMAIL]: 'instance' });
			const { setAddedNodeActionParameters } = useActions();

			setAddedNodeActionParameters(action);

			expect(mockDocumentStoreState.onNodesChange).not.toHaveBeenCalled();
		});
	});

	describe('getConnectionTriggerNode', () => {
		test('should return undefined when the node creator was not opened by connecting to a node', () => {
			useUIStore().lastInteractedWithNodeId = undefined;

			const { getConnectionTriggerNode } = useActions();

			expect(getConnectionTriggerNode()).toBeUndefined();
		});

		test('should return the node the node creator was opened from when it is a trigger', () => {
			const nodeTypesStore = useNodeTypesStore();
			nodeTypesStore.nodeTypes = {
				[MANUAL_TRIGGER_NODE_TYPE]: mockTriggerNodeType(MANUAL_TRIGGER_NODE_TYPE),
			};

			const node = { id: '1', name: 'Manual Trigger', type: MANUAL_TRIGGER_NODE_TYPE } as INodeUi;
			mockDocumentStoreState.getNodeById = (id: string) => (id === node.id ? node : undefined);
			useUIStore().lastInteractedWithNodeId = node.id;

			const { getConnectionTriggerNode } = useActions();

			expect(getConnectionTriggerNode()).toBe(node);
		});

		test('should return undefined when the last interacted node is not a trigger', () => {
			const nodeTypesStore = useNodeTypesStore();
			nodeTypesStore.nodeTypes = {
				[HTTP_REQUEST_NODE_TYPE]: {
					1: {
						name: HTTP_REQUEST_NODE_TYPE,
						displayName: 'HTTP Request',
						group: ['transform'],
						version: 1,
						defaults: {},
						inputs: [],
						outputs: [],
						properties: [],
						description: '',
					},
				},
			};

			const node = { id: '1', name: 'HTTP Request', type: HTTP_REQUEST_NODE_TYPE } as INodeUi;
			mockDocumentStoreState.getNodeById = (id: string) => (id === node.id ? node : undefined);
			useUIStore().lastInteractedWithNodeId = node.id;

			const { getConnectionTriggerNode } = useActions();

			expect(getConnectionTriggerNode()).toBeUndefined();
		});

		test('should return undefined while a node replacement is in progress', () => {
			const nodeTypesStore = useNodeTypesStore();
			nodeTypesStore.nodeTypes = {
				[MANUAL_TRIGGER_NODE_TYPE]: mockTriggerNodeType(MANUAL_TRIGGER_NODE_TYPE),
			};

			const node = { id: '1', name: 'Manual Trigger', type: MANUAL_TRIGGER_NODE_TYPE } as INodeUi;
			mockDocumentStoreState.getNodeById = (id: string) => (id === node.id ? node : undefined);
			useUIStore().lastInteractedWithNodeId = node.id;
			useNodeCreatorStore().openingContext = 'replacement';

			const { getConnectionTriggerNode } = useActions();

			expect(getConnectionTriggerNode()).toBeUndefined();
		});
	});

	describe('actionDataToNodeTypeSelectedPayload', () => {
		test('should include actionName from ActionData', () => {
			const { actionDataToNodeTypeSelectedPayload } = useActions();

			const actionData = {
				name: 'Create Contact',
				key: 'hubspot',
				value: {
					resource: 'contact',
					operation: 'create',
				},
			};

			const result = actionDataToNodeTypeSelectedPayload(actionData);

			expect(result).toEqual({
				type: 'hubspot',
				actionName: 'Create Contact',
				parameters: {
					resource: 'contact',
					operation: 'create',
				},
			});
		});

		test('should include actionName even when parameters are undefined', () => {
			const { actionDataToNodeTypeSelectedPayload } = useActions();

			const actionData = {
				name: 'Send Message',
				key: 'slack',
				value: {},
			};

			const result = actionDataToNodeTypeSelectedPayload(actionData);

			expect(result).toEqual({
				type: 'slack',
				actionName: 'Send Message',
			});
		});

		test('should preserve existing resource and operation alongside actionName', () => {
			const { actionDataToNodeTypeSelectedPayload } = useActions();

			const actionData = {
				name: 'Update Record',
				key: 'airtable',
				value: {
					resource: 'base',
					operation: 'update',
					someOtherParam: 'value',
				},
			};

			const result = actionDataToNodeTypeSelectedPayload(actionData);

			expect(result).toEqual({
				type: 'airtable',
				actionName: 'Update Record',
				parameters: {
					resource: 'base',
					operation: 'update',
				},
			});
		});
	});

	describe('getAddedNodesAndConnections with actionName', () => {
		test('should preserve actionName in nodes array', () => {
			const nodeCreatorStore = useNodeCreatorStore();

			mockDocumentStoreState.workflowTriggerNodes = [];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);

			const { getAddedNodesAndConnections } = useActions();

			const result = getAddedNodesAndConnections([
				{ type: HTTP_REQUEST_NODE_TYPE, actionName: 'Make API Call' },
			]);

			expect(result).toEqual({
				connections: [{ from: { nodeIndex: 0 }, to: { nodeIndex: 1 } }],
				nodes: [
					{ type: MANUAL_TRIGGER_NODE_TYPE, isAutoAdd: true },
					{ type: HTTP_REQUEST_NODE_TYPE, openDetail: true, actionName: 'Make API Call' },
				],
			});
		});

		test('should preserve actionName when no trigger is prepended', () => {
			const nodeCreatorStore = useNodeCreatorStore();

			mockDocumentStoreState.workflowTriggerNodes = [{ type: MANUAL_TRIGGER_NODE_TYPE } as never];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			vi.spyOn(nodeCreatorStore, 'selectedView', 'get').mockReturnValue(TRIGGER_NODE_CREATOR_VIEW);

			const { getAddedNodesAndConnections } = useActions();

			const result = getAddedNodesAndConnections([
				{ type: SLACK_NODE_TYPE, actionName: 'Post Message' },
			]);

			expect(result).toEqual({
				connections: [],
				nodes: [{ type: SLACK_NODE_TYPE, openDetail: true, actionName: 'Post Message' }],
			});
		});

		test('should work with multiple nodes having actionNames', () => {
			const nodeCreatorStore = useNodeCreatorStore();
			const nodeTypesStore = useNodeTypesStore();

			mockDocumentStoreState.workflowTriggerNodes = [{ type: MANUAL_TRIGGER_NODE_TYPE } as never];
			vi.spyOn(nodeCreatorStore, 'openSource', 'get').mockReturnValue(
				NODE_CREATOR_OPEN_SOURCES.ADD_NODE_BUTTON,
			);
			nodeTypesStore.nodeTypes = {
				[WEBHOOK_NODE_TYPE]: mockTriggerNodeType(WEBHOOK_NODE_TYPE),
			};

			const { getAddedNodesAndConnections } = useActions();

			const result = getAddedNodesAndConnections([
				{ type: WEBHOOK_NODE_TYPE, openDetail: true, actionName: 'Receive Webhook' },
				{ type: SLACK_NODE_TYPE, actionName: 'Send Notification' },
			]);

			expect(result).toEqual({
				connections: [{ from: { nodeIndex: 0 }, to: { nodeIndex: 1 } }],
				nodes: [
					{ type: WEBHOOK_NODE_TYPE, openDetail: true, actionName: 'Receive Webhook' },
					{ type: SLACK_NODE_TYPE, actionName: 'Send Notification' },
				],
			});
		});
	});
});
