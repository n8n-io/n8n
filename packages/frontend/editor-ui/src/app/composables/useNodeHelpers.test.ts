import { shallowRef, computed } from 'vue';
import { setActivePinia } from 'pinia';
import type {
	ExecutionStatus,
	IRunData,
	INode,
	INodeParameters,
	INodeTypeDescription,
	Workflow,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeHelpers, mapConnectionsByDestination } from 'n8n-workflow';
import { createTestingPinia } from '@pinia/testing';
import { useNodeHelpers } from '@/app/composables/useNodeHelpers';
import { i18nInstance, setLanguage } from '@n8n/i18n';
import { createTestNode, createMockEnterpriseSettings } from '@/__tests__/mocks';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { CUSTOM_API_CALL_KEY, EnterpriseEditionFeature } from '@/app/constants';
import { mockedStore } from '@/__tests__/utils';
import { mock } from 'vitest-mock-extended';
import { faker } from '@faker-js/faker';
import type { WorkflowObjectAccessors } from '@/app/types/workflow';
import type { INodeUi } from '@/Interface';
import type {
	IUsedCredential,
	ICredentialsResponse,
} from '@/features/credentials/credentials.types';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

vi.mock('@/features/resolvers/composables/usePrivateCredentials', () => ({
	usePrivateCredentials: vi.fn(),
}));

import { usePrivateCredentials } from '@/features/resolvers/composables/usePrivateCredentials';

const mockedUseDynamicCredentials = vi.mocked(usePrivateCredentials);

const mockDocumentStoreUsedCredentials: Record<string, IUsedCredential> = {};

const mockDocumentStore = {
	name: '',
	settings: {},
	pinnedDataByNodeName: {},
	usedCredentials: mockDocumentStoreUsedCredentials,
	allNodes: [] as INodeUi[],
	workflowTriggerNodes: [] as INodeUi[],
	connectionsBySourceNode: {} as Record<string, unknown>,
	connectionsByDestinationNode: {} as Record<string, unknown>,
	getNodeByName: vi.fn(),
	setNodeIssue: vi.fn(),
	updateNodeProperties: vi.fn(),
	getExpressionHandler: vi.fn(() => ({})),
	getPinDataSnapshot: vi.fn().mockReturnValue({}),
	getWorkflowObjectAccessorSnapshot: vi.fn(() => ({}) as unknown as WorkflowObjectAccessors),
};

vi.mock('@/app/stores/workflowDocument.store', async () => {
	const actual = await vi.importActual('@/app/stores/workflowDocument.store');
	return {
		...actual,
		useWorkflowDocumentStore: vi.fn(() => mockDocumentStore),
		injectWorkflowDocumentStore: () => shallowRef(mockDocumentStore),
	};
});

const mockInjectedRunData = { value: null as IRunData | null };

vi.mock('@/app/stores/workflowExecutionState.store', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return {
		...actual,
		injectWorkflowExecutionStateStore: vi.fn(() => ({
			// Plain accessor (not `computed`) so per-test reassignment of the
			// non-reactive holder is always picked up.
			get value() {
				return { activeExecutionRunData: mockInjectedRunData.value };
			},
		})),
	};
});

describe('useNodeHelpers()', () => {
	beforeAll(() => {
		setActivePinia(createTestingPinia());
		mockedStore(useWorkflowsStore).workflowId = 'workflow-id';
	});

	beforeEach(() => {
		mockedUseDynamicCredentials.mockReturnValue({
			isEnabled: computed(() => true),
		} as ReturnType<typeof usePrivateCredentials>);
	});

	afterEach(() => {
		vi.clearAllMocks();
		mockInjectedRunData.value = null;
		// Clear mock document store state
		for (const key of Object.keys(mockDocumentStoreUsedCredentials)) {
			delete mockDocumentStoreUsedCredentials[key];
		}
	});

	describe('isNodeExecutable()', () => {
		it('should return true if the node is null but explicitly executable', () => {
			const { isNodeExecutable } = useNodeHelpers();

			const result = isNodeExecutable(null, true, []);
			expect(result).toBe(true);
		});

		it('should return false if node has no Main input and is not trigger or tool', () => {
			const { isNodeExecutable } = useNodeHelpers();

			const node: INodeUi = {
				id: 'node-id',
				name: 'Code',
				type: 'n8n-nodes-base.code',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			mockDocumentStore.getNodeByName = vi.fn().mockReturnValue(node);
			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue({});
			mockedStore(useNodeTypesStore).isTriggerNode = vi.fn().mockReturnValue(false);
			mockedStore(useNodeTypesStore).isToolNode = vi.fn().mockReturnValue(false);
			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([]);
			vi.spyOn(NodeHelpers, 'getConnectionTypes').mockReturnValue([NodeConnectionTypes.AiDocument]);

			const result = isNodeExecutable(node, true, []);
			expect(result).toBe(false);
		});

		it('should return true if node has Main input and is marked executable', () => {
			const { isNodeExecutable } = useNodeHelpers();

			const node: INodeUi = {
				id: 'node-id',
				name: 'Code',
				type: 'n8n-nodes-base.code',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue({});
			mockedStore(useNodeTypesStore).isTriggerNode = vi.fn().mockReturnValue(false);
			mockedStore(useNodeTypesStore).isToolNode = vi.fn().mockReturnValue(false);
			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([]);
			vi.spyOn(NodeHelpers, 'getConnectionTypes').mockReturnValue([NodeConnectionTypes.Main]);

			const result = isNodeExecutable(node, true, []);
			expect(result).toBe(true);
		});

		it('should return true if node has foreign credentials even if not marked executable', () => {
			const { isNodeExecutable } = useNodeHelpers();

			const node: INodeUi = {
				id: 'node-id',
				name: 'Code',
				type: 'n8n-nodes-base.code',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue({});
			mockedStore(useNodeTypesStore).isTriggerNode = vi.fn().mockReturnValue(false);
			mockedStore(useNodeTypesStore).isToolNode = vi.fn().mockReturnValue(false);
			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([]);
			vi.spyOn(NodeHelpers, 'getConnectionTypes').mockReturnValue([NodeConnectionTypes.Main]);

			const result = isNodeExecutable(node, false, ['foreign-cred-id']);
			expect(result).toBe(true);
		});

		it('should return true for trigger nodes regardless of inputs', () => {
			const { isNodeExecutable } = useNodeHelpers();

			const triggerNode: INodeUi = {
				id: 'node-id',
				name: 'Manual Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue({});
			mockedStore(useNodeTypesStore).isTriggerNode = vi.fn().mockReturnValue(true);
			mockedStore(useNodeTypesStore).isToolNode = vi.fn().mockReturnValue(false);
			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([]);
			vi.spyOn(NodeHelpers, 'getConnectionTypes').mockReturnValue([]);

			const result = isNodeExecutable(triggerNode, true, []);
			expect(result).toBe(true);
		});

		it('should return true for tool nodes regardless of inputs', () => {
			const { isNodeExecutable } = useNodeHelpers();

			const toolNode: INodeUi = {
				id: 'node-id',
				name: 'Tool Node',
				type: 'n8n-nodes-base.ai-tool',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue({});
			mockedStore(useNodeTypesStore).isTriggerNode = vi.fn().mockReturnValue(false);
			mockedStore(useNodeTypesStore).isToolNode = vi.fn().mockReturnValue(true);
			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([]);
			vi.spyOn(NodeHelpers, 'getConnectionTypes').mockReturnValue([]);

			const result = isNodeExecutable(toolNode, true, []);
			expect(result).toBe(true);
		});

		it('should return true if node is structurally valid and has foreign credentials, even if not executable', () => {
			const { isNodeExecutable } = useNodeHelpers();

			const node: INodeUi = {
				id: 'node-id',
				name: 'Code',
				type: 'n8n-nodes-base.code',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};

			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue({});
			mockedStore(useNodeTypesStore).isTriggerNode = vi.fn().mockReturnValue(false);
			mockedStore(useNodeTypesStore).isToolNode = vi.fn().mockReturnValue(false);
			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([]);
			vi.spyOn(NodeHelpers, 'getConnectionTypes').mockReturnValue([NodeConnectionTypes.Main]);

			const result = isNodeExecutable(node, false, ['cred-1']);
			expect(result).toBe(true);
		});
	});

	describe('getForeignCredentialsIfSharingEnabled()', () => {
		it('should return an empty array when user has the wrong license', () => {
			const { getForeignCredentialsIfSharingEnabled } = useNodeHelpers();

			const credentialWithoutAccess: IUsedCredential = {
				id: faker.string.alphanumeric(10),
				credentialType: 'generic',
				name: faker.lorem.words(2),
				currentUserCanUse: false,
			};

			mockedStore(useSettingsStore).isEnterpriseFeatureEnabled = createMockEnterpriseSettings({
				[EnterpriseEditionFeature.Sharing]: false,
			});
			Object.assign(mockDocumentStoreUsedCredentials, {
				[credentialWithoutAccess.id]: credentialWithoutAccess,
			});

			const result = getForeignCredentialsIfSharingEnabled({
				[credentialWithoutAccess.id]: {
					id: credentialWithoutAccess.id,
					name: credentialWithoutAccess.name,
				},
			});
			expect(result).toEqual([]);
		});

		it('should return an empty array when credentials are undefined', () => {
			const { getForeignCredentialsIfSharingEnabled } = useNodeHelpers();

			mockedStore(useSettingsStore).isEnterpriseFeatureEnabled = createMockEnterpriseSettings({
				[EnterpriseEditionFeature.Sharing]: true,
			});

			const result = getForeignCredentialsIfSharingEnabled(undefined);
			expect(result).toEqual([]);
		});

		it('should return an empty array when user can use all credentials', () => {
			const { getForeignCredentialsIfSharingEnabled } = useNodeHelpers();

			const credentialWithAccess1: IUsedCredential = {
				id: faker.string.alphanumeric(10),
				credentialType: 'generic',
				name: faker.lorem.words(2),
				currentUserCanUse: true,
			};

			const credentialWithAccess2: IUsedCredential = {
				id: faker.string.alphanumeric(10),
				credentialType: 'generic',
				name: faker.lorem.words(2),
				currentUserCanUse: true,
			};

			mockedStore(useSettingsStore).isEnterpriseFeatureEnabled = createMockEnterpriseSettings({
				[EnterpriseEditionFeature.Sharing]: true,
			});
			Object.assign(mockDocumentStoreUsedCredentials, {
				[credentialWithAccess1.id]: credentialWithAccess1,
				[credentialWithAccess2.id]: credentialWithAccess2,
			});

			const result = getForeignCredentialsIfSharingEnabled({
				[credentialWithAccess1.id]: {
					id: credentialWithAccess1.id,
					name: credentialWithAccess1.name,
				},
				[credentialWithAccess2.id]: {
					id: credentialWithAccess2.id,
					name: credentialWithAccess2.name,
				},
			});
			expect(result).toEqual([]);
		});

		it('should return an array of foreign credentials', () => {
			const { getForeignCredentialsIfSharingEnabled } = useNodeHelpers();

			const credentialWithAccess: IUsedCredential = {
				id: faker.string.alphanumeric(10),
				credentialType: 'generic',
				name: faker.lorem.words(2),
				currentUserCanUse: true,
			};

			const credentialWithoutAccess: IUsedCredential = {
				id: faker.string.alphanumeric(10),
				credentialType: 'generic',
				name: faker.lorem.words(2),
				currentUserCanUse: false,
			};

			mockedStore(useSettingsStore).isEnterpriseFeatureEnabled = createMockEnterpriseSettings({
				[EnterpriseEditionFeature.Sharing]: true,
			});
			Object.assign(mockDocumentStoreUsedCredentials, {
				[credentialWithAccess.id]: credentialWithAccess,
				[credentialWithoutAccess.id]: credentialWithoutAccess,
			});

			const result = getForeignCredentialsIfSharingEnabled({
				[credentialWithAccess.id]: {
					id: credentialWithAccess.id,
					name: credentialWithAccess.name,
				},
				[credentialWithoutAccess.id]: {
					id: credentialWithoutAccess.id,
					name: credentialWithoutAccess.name,
				},
			});
			expect(result).toEqual([credentialWithoutAccess.id]);
		});
	});

	describe('isCustomApiCallSelected', () => {
		test('should return `true` when resource includes `CUSTOM_API_CALL_KEY`', () => {
			const nodeValues = {
				parameters: { resource: CUSTOM_API_CALL_KEY },
			};
			expect(useNodeHelpers().isCustomApiCallSelected(nodeValues)).toBe(true);
		});

		test('should return `true` when operation includes `CUSTOM_API_CALL_KEY`', () => {
			const nodeValues = {
				parameters: {
					operation: CUSTOM_API_CALL_KEY,
				},
			};
			expect(useNodeHelpers().isCustomApiCallSelected(nodeValues)).toBe(true);
		});

		test('should return `false` when neither resource nor operation includes `CUSTOM_API_CALL_KEY`', () => {
			const nodeValues = {
				parameters: {
					resource: 'users',
					operation: 'get',
				},
			};
			expect(useNodeHelpers().isCustomApiCallSelected(nodeValues)).toBe(false);
		});
	});

	describe('getNodeInputData()', () => {
		it('should return an empty array when node is null', () => {
			const { getNodeInputData } = useNodeHelpers();

			const result = getNodeInputData(null);
			expect(result).toEqual([]);
		});

		it('should return an empty array when runData is not available', () => {
			mockInjectedRunData.value = null;
			const { getNodeInputData } = useNodeHelpers();
			const node = createTestNode({
				name: 'test',
				type: 'test',
			});

			const result = getNodeInputData(node);
			expect(result).toEqual([]);
		});

		it('should return an empty array when taskData is unavailable', () => {
			const nodeName = 'Code';
			mockInjectedRunData.value = mock<IRunData>({
				[nodeName]: [],
			});
			const { getNodeInputData } = useNodeHelpers();
			const node = createTestNode({
				name: nodeName,
				type: 'test',
			});

			const result = getNodeInputData(node);
			expect(result).toEqual([]);
		});

		it('should return an empty array when taskData.data is unavailable', () => {
			const nodeName = 'Code';
			mockInjectedRunData.value = mock<IRunData>({
				[nodeName]: [{ data: undefined }],
			});
			const { getNodeInputData } = useNodeHelpers();
			const node = createTestNode({
				name: nodeName,
				type: 'test',
			});

			const result = getNodeInputData(node);
			expect(result).toEqual([]);
		});

		it('should return input data from inputOverride', () => {
			const nodeName = 'Code';
			const data = [{ json: { hello: 'world' } }];
			mockInjectedRunData.value = mock<IRunData>({
				[nodeName]: [
					{
						inputOverride: {
							main: [data],
						},
					},
				],
			});
			const { getNodeInputData } = useNodeHelpers();
			const node = createTestNode({
				name: nodeName,
				type: 'test',
			});

			const result = getNodeInputData(node, 0, 0, 'input');
			expect(result).toEqual(data);
		});

		it.each(['example', 'example.withdot', 'example.with.dots', 'example.with.dots and spaces'])(
			'should return input data for "%s" node name, with given connection type and output index',
			(nodeName) => {
				const data = [{ json: { hello: 'world' } }];
				mockInjectedRunData.value = mock<IRunData>({
					[nodeName]: [{ data: { main: [data] } }],
				});
				const { getNodeInputData } = useNodeHelpers();
				const node = createTestNode({
					name: nodeName,
					type: 'test',
				});

				const result = getNodeInputData(node);
				expect(result).toEqual(data);
			},
		);
	});

	describe('getLastRunIndexWithData()', () => {
		const mockData = [{ json: { hello: 'world' } }];
		it('should return the last runIndex with data', () => {
			const nodeName = 'Test Node';
			const { getLastRunIndexWithData } = useNodeHelpers();

			mockInjectedRunData.value = mock<IRunData>({
				[nodeName]: [{ data: { main: [mockData] } }, { data: { main: [mockData] } }],
			});
			expect(getLastRunIndexWithData(nodeName)).toEqual(1);
		});

		it('should return -1 when there are no runs', () => {
			const nodeName = 'Test Node';
			const { getLastRunIndexWithData } = useNodeHelpers();

			mockInjectedRunData.value = mock<IRunData>({
				[nodeName]: [],
			});
			expect(getLastRunIndexWithData(nodeName)).toEqual(-1);
		});

		it('should return -1 when there is no runData', () => {
			const nodeName = 'Test Node';
			const { getLastRunIndexWithData } = useNodeHelpers();

			mockInjectedRunData.value = null;
			expect(getLastRunIndexWithData(nodeName)).toEqual(-1);
		});

		it('should work with custom outputIndex', () => {
			const nodeName = 'Test Node';
			const { getLastRunIndexWithData } = useNodeHelpers();

			mockInjectedRunData.value = mock<IRunData>({
				[nodeName]: [
					{ data: { main: [mockData, []] } },
					{ data: { main: [mockData, []] } },
					{ data: { main: [mockData, mockData] } },
					{ data: { main: [[], mockData] } },
					{ data: { main: [[], []] } },
				],
			});
			expect(getLastRunIndexWithData(nodeName, 1)).toEqual(3);
		});

		it('should work with custom connectionType', () => {
			const nodeName = 'Test Node';
			const { getLastRunIndexWithData } = useNodeHelpers();

			mockInjectedRunData.value = mock<IRunData>({
				[nodeName]: [
					{ data: { main: [mockData], ai_tool: [mockData] } },
					{ data: { ai_tool: [mockData] } },
					{ data: { main: [mockData] } },
				],
			});
			expect(getLastRunIndexWithData(nodeName, 0, 'ai_tool')).toEqual(1);
		});
	});

	describe('hasNodeExecuted()', () => {
		it('should return false when runData is not available', () => {
			const nodeName = 'Test Node';
			mockInjectedRunData.value = null;
			const { hasNodeExecuted } = useNodeHelpers();
			expect(hasNodeExecuted(nodeName)).toBe(false);
		});

		it.each<{ status?: ExecutionStatus; expected: boolean }>([
			{ status: undefined, expected: false },
			{ status: 'waiting', expected: false },
			{ status: 'running', expected: false },
			{ status: 'error', expected: true },
			{ status: 'success', expected: true },
		])('should return $expected when execution status is $status', ({ status, expected }) => {
			const nodeName = 'Test Node';

			mockInjectedRunData.value = mock<IRunData>({
				[nodeName]: [{ executionStatus: status }],
			});
			const { hasNodeExecuted } = useNodeHelpers();
			expect(hasNodeExecuted(nodeName)).toBe(expected);
		});
	});

	describe('assignNodeId()', () => {
		it('should assign a unique id to the node', () => {
			const { assignNodeId } = useNodeHelpers();
			const node = createTestNode({
				id: '',
			});

			assignNodeId(node);
			expect(node.id).not.toBe('');
			expect(node.id).toMatch(/\w+(-\w+)+/);
		});
	});

	describe('assignWebhookId', () => {
		it('should assign a unique id to the webhook', () => {
			const { assignWebhookId } = useNodeHelpers();
			const webhook = createTestNode({
				id: '',
			});

			assignWebhookId(webhook);
			expect(webhook.webhookId).not.toBe('');
			expect(webhook.webhookId).toMatch(/\w+(-\w+)+/);
		});
	});

	describe('isSingleExecution', () => {
		let isSingleExecution: ReturnType<typeof useNodeHelpers>['isSingleExecution'];
		beforeEach(() => {
			isSingleExecution = useNodeHelpers().isSingleExecution;
		});

		test('should determine based on node parameters if it would be executed once', () => {
			expect(isSingleExecution('n8n-nodes-base.code', {})).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.code', { mode: 'runOnceForEachItem' })).toEqual(
				false,
			);
			expect(isSingleExecution('n8n-nodes-base.executeWorkflow', {})).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.executeWorkflow', { mode: 'each' })).toEqual(false);
			expect(isSingleExecution('n8n-nodes-base.crateDb', {})).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.crateDb', { operation: 'update' })).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.timescaleDb', {})).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.timescaleDb', { operation: 'update' })).toEqual(
				true,
			);
			expect(isSingleExecution('n8n-nodes-base.microsoftSql', {})).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.microsoftSql', { operation: 'update' })).toEqual(
				true,
			);
			expect(isSingleExecution('n8n-nodes-base.microsoftSql', { operation: 'delete' })).toEqual(
				true,
			);
			expect(isSingleExecution('n8n-nodes-base.questDb', {})).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.mongoDb', { operation: 'insert' })).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.mongoDb', { operation: 'update' })).toEqual(true);
			expect(isSingleExecution('n8n-nodes-base.redis', {})).toEqual(true);
		});
	});

	describe('getNodeHints', () => {
		let getNodeHints: ReturnType<typeof useNodeHelpers>['getNodeHints'];
		beforeEach(() => {
			getNodeHints = useNodeHelpers().getNodeHints;
		});

		//TODO: Add more tests here when hints are added to some node types
		test('should return node hints if present in node type', () => {
			const testType = {
				hints: [
					{
						message: 'TEST HINT',
					},
				],
			} as INodeTypeDescription;

			const workflow = {} as unknown as Workflow;

			const node: INode = {
				name: 'Test Node Hints',
			} as INode;
			const nodeType = testType;

			const hints = getNodeHints(workflow, node, nodeType);

			expect(hints).toHaveLength(1);
			expect(hints[0].message).toEqual('TEST HINT');
		});
		test('should not include hint if displayCondition is false', () => {
			const testType = {
				hints: [
					{
						message: 'TEST HINT',
						displayCondition: 'FALSE DISPLAY CONDITION EXPESSION',
					},
				],
			} as INodeTypeDescription;

			const workflow = {
				expression: {
					getSimpleParameterValue(
						_node: string,
						_parameter: string,
						_mode: string,
						_additionalData = {},
					) {
						return false;
					},
				},
			} as unknown as Workflow;

			const node: INode = {
				name: 'Test Node Hints',
			} as INode;
			const nodeType = testType;

			const hints = getNodeHints(workflow, node, nodeType);

			expect(hints).toHaveLength(0);
		});
		test('should include hint if displayCondition is true', () => {
			const testType = {
				hints: [
					{
						message: 'TEST HINT',
						displayCondition: 'TRUE DISPLAY CONDITION EXPESSION',
					},
				],
			} as INodeTypeDescription;

			const workflow = {
				expression: {
					getSimpleParameterValue(
						_node: string,
						_parameter: string,
						_mode: string,
						_additionalData = {},
					) {
						return true;
					},
				},
			} as unknown as Workflow;

			const node: INode = {
				name: 'Test Node Hints',
			} as INode;
			const nodeType = testType;

			const hints = getNodeHints(workflow, node, nodeType);

			expect(hints).toHaveLength(1);
		});
	});

	describe('input issues in getNodeIssues', () => {
		const nodeTypeWithRequiredInput: INodeTypeDescription = {
			displayName: 'Agent',
			name: 'agent',
			group: ['transform'],
			version: 1,
			description: 'Agent node',
			defaults: { name: 'Agent' },
			inputs: [
				NodeConnectionTypes.Main,
				{ type: NodeConnectionTypes.AiLanguageModel, displayName: 'Model', required: true },
			],
			outputs: [NodeConnectionTypes.Main],
			properties: [],
		};

		it('reports a required input with nothing connected', () => {
			const node = createTestNode({ name: 'Agent', type: 'agent' });
			const workflow = {
				getNode: () => node,
				connectionsByDestinationNode: {},
			} as unknown as Workflow;

			const { getNodeIssues } = useNodeHelpers();
			const result = getNodeIssues(nodeTypeWithRequiredInput, node, workflow, [
				'typeUnknown',
				'parameters',
				'credentials',
				'execution',
			]);

			expect(result?.input?.[NodeConnectionTypes.AiLanguageModel]).toBeDefined();
		});

		it('reports both unconnected inputs when they share a connection type', () => {
			// An agent with a fallback declares Chat Model and Fallback Model, both
			// `ai_languageModel`. Keyed by type, so one must not hide the other.
			const node = createTestNode({ name: 'Agent', type: 'agent' });
			const workflow = {
				getNode: () => node,
				connectionsByDestinationNode: {},
			} as unknown as Workflow;

			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([
				{ type: NodeConnectionTypes.AiLanguageModel, displayName: 'Chat Model', required: true },
				{
					type: NodeConnectionTypes.AiLanguageModel,
					displayName: 'Fallback Model',
					required: true,
				},
			]);

			const { getNodeIssues } = useNodeHelpers();
			const result = getNodeIssues(nodeTypeWithRequiredInput, node, workflow, [
				'typeUnknown',
				'parameters',
				'credentials',
				'execution',
			]);

			expect(result?.input?.[NodeConnectionTypes.AiLanguageModel]).toHaveLength(2);
		});

		it('records the input issue when a parameter change makes an input required', () => {
			// The NDV calls this after a parameter change, so a newly required input
			// shows its warning without a workflow reload.
			const node = createTestNode({ name: 'Agent', type: 'agent' });
			const gatedType: INodeTypeDescription = {
				...nodeTypeWithRequiredInput,
				inputs: `={{ $parameter.hasOutputParser ? [{ type: "${NodeConnectionTypes.AiLanguageModel}", displayName: "Model", required: true }] : [] }}`,
			};

			mockDocumentStore.getNodeByName = vi.fn().mockReturnValue(node);
			mockDocumentStore.setNodeIssue = vi.fn();
			mockDocumentStore.getWorkflowObjectAccessorSnapshot = vi.fn().mockReturnValue({
				getNode: () => node,
				connectionsByDestinationNode: {},
			});
			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue(gatedType);
			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([
				{ type: NodeConnectionTypes.AiLanguageModel, displayName: 'Model', required: true },
			]);

			const { updateNodeInputIssuesByName } = useNodeHelpers();
			updateNodeInputIssuesByName('Agent');

			expect(mockDocumentStore.setNodeIssue).toHaveBeenCalledWith({
				node: 'Agent',
				type: 'input',
				value: expect.objectContaining({
					[NodeConnectionTypes.AiLanguageModel]: expect.anything(),
				}),
			});
		});

		it('clears the input issue once the required input is satisfied', () => {
			const node = createTestNode({ name: 'Agent', type: 'agent' });

			mockDocumentStore.getNodeByName = vi.fn().mockReturnValue(node);
			mockDocumentStore.setNodeIssue = vi.fn();
			mockDocumentStore.getWorkflowObjectAccessorSnapshot = vi.fn().mockReturnValue({
				getNode: (name: string) =>
					name === 'Model' ? createTestNode({ name: 'Model', type: 'model' }) : node,
				connectionsByDestinationNode: {
					Agent: {
						[NodeConnectionTypes.AiLanguageModel]: [
							[{ node: 'Model', type: NodeConnectionTypes.AiLanguageModel, index: 0 }],
						],
					},
				},
			});
			mockedStore(useNodeTypesStore).getNodeType = vi
				.fn()
				.mockReturnValue(nodeTypeWithRequiredInput);
			vi.spyOn(NodeHelpers, 'getNodeInputs').mockReturnValue([
				{ type: NodeConnectionTypes.AiLanguageModel, displayName: 'Model', required: true },
			]);

			const { updateNodeInputIssuesByName } = useNodeHelpers();
			updateNodeInputIssuesByName('Agent');

			expect(mockDocumentStore.setNodeIssue).toHaveBeenCalledWith({
				node: 'Agent',
				type: 'input',
				value: null,
			});
		});

		it('skips the input check when input issues are ignored', () => {
			// The tool-config panel passes an accessor built from getNode alone and
			// opts out of input issues. The shared check reads the connection map,
			// so it must not run against such a partial accessor.
			const node = createTestNode({ name: 'Agent', type: 'agent' });
			const partialAccessor = { getNode: () => node } as unknown as Workflow;

			const { getNodeIssues } = useNodeHelpers();
			const result = getNodeIssues(nodeTypeWithRequiredInput, node, partialAccessor, [
				'typeUnknown',
				'parameters',
				'credentials',
				'execution',
				'input',
			]);

			expect(result?.input).toBeUndefined();
		});
	});

	describe('credential issues with AI Gateway', () => {
		const nodeTypeWithCreds: INodeTypeDescription = {
			displayName: 'Google AI',
			name: 'googleAi',
			group: ['transform'],
			version: 1,
			description: 'Google AI node',
			defaults: { name: 'Google AI' },
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			credentials: [{ name: 'googlePalmApi', required: true }],
			properties: [],
		};

		it('should return null (no credential issues) when credential is AI Gateway-managed', () => {
			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue(nodeTypeWithCreds);

			const node: INodeUi = createTestNode({
				type: 'googleAi',
				credentials: {
					googlePalmApi: { id: null, name: '', __aiGatewayManaged: true },
				},
			});

			const mockWorkflow = mock<Workflow>();
			const { getNodeIssues } = useNodeHelpers();
			const result = getNodeIssues(nodeTypeWithCreds, node, mockWorkflow, ['parameters']);

			expect(result?.credentials).toBeUndefined();
		});

		it('should report credential issue when required credential is not set', () => {
			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue(nodeTypeWithCreds);

			const node: INodeUi = createTestNode({
				type: 'googleAi',
				credentials: {},
			});

			const mockWorkflow = mock<Workflow>();
			const { getNodeIssues } = useNodeHelpers();
			const result = getNodeIssues(nodeTypeWithCreds, node, mockWorkflow, ['parameters']);

			expect(result?.credentials?.googlePalmApi).toBeDefined();
		});
	});

	describe('updateNodeParameterIssues()', () => {
		it('should pass nodeTypeDescription to validation and respect @feature conditions', () => {
			const nodeTypeWithFeatures: INodeTypeDescription = {
				displayName: 'Test Node',
				name: 'testNode',
				group: ['transform'],
				version: [1, 2],
				description: 'Test node',
				defaults: { name: 'Test' },
				inputs: [NodeConnectionTypes.Main],
				outputs: [NodeConnectionTypes.Main],
				features: {
					testFeature: { '@version': [{ _cnd: { gte: 2 } }] },
				},
				properties: [
					{
						displayName: 'Field Hidden When Feature Enabled',
						name: 'fieldHiddenWhenFeatureOn',
						type: 'string',
						default: '',
						required: true,
						displayOptions: {
							show: {
								'@feature': [{ _cnd: { not: 'testFeature' } }],
							},
						},
					},
				],
			};

			const node: INodeUi = {
				id: 'test-node-id',
				name: 'Test Node',
				type: 'testNode',
				typeVersion: 2, // Feature enabled at version >= 2, so field should be hidden
				position: [0, 0],
				parameters: {
					fieldHiddenWhenFeatureOn: '', // Empty required field, but should be hidden
				},
			};

			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue(nodeTypeWithFeatures);
			const getNodeParametersIssuesSpy = vi.spyOn(NodeHelpers, 'getNodeParametersIssues');

			const { updateNodeParameterIssues } = useNodeHelpers();

			updateNodeParameterIssues(node);

			expect(getNodeParametersIssuesSpy).toHaveBeenCalledWith(
				nodeTypeWithFeatures.properties,
				node,
				nodeTypeWithFeatures,
			);

			const issues = getNodeParametersIssuesSpy.mock.results[0].value as ReturnType<
				typeof NodeHelpers.getNodeParametersIssues
			>;
			expect(issues).toBeNull();

			getNodeParametersIssuesSpy.mockRestore();
		});
	});

	describe('private credentials', () => {
		const NOTION_API = 'notionApi';
		const MANUAL_TRIGGER = 'n8n-nodes-base.manualTrigger';
		const MANUAL_CHAT_TRIGGER = '@n8n/n8n-nodes-langchain.manualChatTrigger';
		const CHAT_TRIGGER = '@n8n/n8n-nodes-langchain.chatTrigger';
		const MCP_TRIGGER = '@n8n/n8n-nodes-langchain.mcpTrigger';
		const WEBHOOK_TRIGGER = 'n8n-nodes-base.webhook';
		const EXECUTE_WORKFLOW_TRIGGER = 'n8n-nodes-base.executeWorkflowTrigger';
		const FORM_TRIGGER = 'n8n-nodes-base.formTrigger';

		const notionNodeType: INodeTypeDescription = {
			displayName: 'Notion',
			name: 'n8n-nodes-base.notion',
			group: ['transform'],
			version: 1,
			description: 'Notion node',
			defaults: { name: 'Notion' },
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			credentials: [{ name: NOTION_API, required: true }],
			properties: [],
		};

		const httpRequestNodeType: INodeTypeDescription = {
			displayName: 'HTTP Request',
			name: 'n8n-nodes-base.httpRequest',
			group: ['transform'],
			version: 3,
			description: 'HTTP Request node',
			defaults: { name: 'HTTP Request' },
			inputs: [NodeConnectionTypes.Main],
			outputs: [NodeConnectionTypes.Main],
			credentials: [],
			properties: [],
		};

		const makePrivateCred = (overrides: Partial<ICredentialsResponse> = {}): ICredentialsResponse =>
			({
				id: 'cred-123',
				name: 'My Notion',
				type: NOTION_API,
				isResolvable: true,
				connectedByMe: false,
				...overrides,
			}) as ICredentialsResponse;

		const buildNotionNode = (name = 'Notion'): INodeUi =>
			createTestNode({
				name,
				type: 'n8n-nodes-base.notion',
				credentials: { [NOTION_API]: { id: 'cred-123', name: 'My Notion' } },
			});

		const buildTriggerNode = (type: string, overrides: Partial<INodeUi> = {}): INodeUi =>
			createTestNode({ name: 'Trigger', type, ...overrides });

		// Wires source nodes straight into `target` so the graph reflects reachability.
		// Only the mixed-trigger path reads connections; single-trigger tests can skip this.
		const wire = (target: INodeUi, ...sources: INodeUi[]) => {
			const bySource: Record<string, unknown> = {};
			for (const source of sources) {
				bySource[source.name] = {
					main: [[{ node: target.name, type: NodeConnectionTypes.Main, index: 0 }]],
				};
			}
			mockDocumentStore.connectionsBySourceNode = bySource;
			mockDocumentStore.connectionsByDestinationNode = mapConnectionsByDestination(
				bySource as never,
			);
		};

		beforeEach(() => {
			// Every type resolves to notionNodeType (which carries creds) — the
			// incompatible-trigger issue is copy about the workflow, so it doesn't read
			// anything off the trigger's node type.
			mockedStore(useNodeTypesStore).getNodeType = vi.fn(() => notionNodeType);
		});

		afterEach(() => {
			mockDocumentStore.workflowTriggerNodes = [];
			mockDocumentStore.connectionsBySourceNode = {};
			mockDocumentStore.connectionsByDestinationNode = {};
			mockDocumentStore.settings = {};
		});

		describe('not connected', () => {
			it('emits no issue when declared-credential node has private cred not connected', () => {
				const cred = makePrivateCred({ connectedByMe: false });
				mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(cred);
				mockedStore(useCredentialsStore).getCredentialsByType = vi.fn().mockReturnValue([cred]);

				const { getNodeIssues } = useNodeHelpers();
				const result = getNodeIssues(notionNodeType, buildNotionNode(), mock<Workflow>(), [
					'parameters',
				]);

				// An unconnected private credential is surfaced as a warning in the UI,
				// not as a node issue.
				expect(result?.credentials).toBeUndefined();
			});

			it('emits no issue when declared-credential node has private cred connected', () => {
				const cred = makePrivateCred({ connectedByMe: true });
				mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(cred);
				mockedStore(useCredentialsStore).getCredentialsByType = vi.fn().mockReturnValue([cred]);

				const { getNodeIssues } = useNodeHelpers();
				const result = getNodeIssues(notionNodeType, buildNotionNode(), mock<Workflow>(), [
					'parameters',
				]);

				expect(result?.credentials).toBeUndefined();
			});

			it('emits no issue for predefined-OAuth private credential not connected (HTTP Request, not in node type credentials array)', () => {
				mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue(httpRequestNodeType);

				const cred = makePrivateCred({ type: 'slackOAuth2Api', connectedByMe: false });
				mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(cred);

				const node: INodeUi = createTestNode({
					type: 'n8n-nodes-base.httpRequest',
					parameters: {
						authentication: 'predefinedCredentialType',
						nodeCredentialType: 'slackOAuth2Api',
					},
					credentials: { slackOAuth2Api: { id: 'cred-123', name: 'My Notion' } },
				});

				const { getNodeIssues } = useNodeHelpers();
				const result = getNodeIssues(httpRequestNodeType, node, mock<Workflow>(), ['parameters']);

				expect(result?.credentials?.slackOAuth2Api).toBeUndefined();
			});

			it('emits no issue for static (non-resolvable) credential regardless of connectedByMe', () => {
				const cred = makePrivateCred({ isResolvable: false, connectedByMe: false });
				mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(cred);
				mockedStore(useCredentialsStore).getCredentialsByType = vi.fn().mockReturnValue([cred]);

				const { getNodeIssues } = useNodeHelpers();
				const result = getNodeIssues(notionNodeType, buildNotionNode(), mock<Workflow>(), [
					'parameters',
				]);

				expect(result?.credentials).toBeUndefined();
			});

			it('emits no issue for AI-gateway managed private credential', () => {
				const cred = makePrivateCred({ connectedByMe: false });
				mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(cred);
				mockedStore(useCredentialsStore).getCredentialsByType = vi.fn().mockReturnValue([cred]);

				const node: INodeUi = createTestNode({
					type: 'n8n-nodes-base.notion',
					credentials: {
						[NOTION_API]: { id: 'cred-123', name: 'My Notion', __aiGatewayManaged: true },
					},
				});

				const { getNodeIssues } = useNodeHelpers();
				const result = getNodeIssues(notionNodeType, node, mock<Workflow>(), ['parameters']);

				expect(result?.credentials).toBeUndefined();
			});

			it('preserves declared-loop notSet issue and does not overwrite with private check', () => {
				mockedStore(useCredentialsStore).getCredentialsByType = vi.fn().mockReturnValue([]);

				const node: INodeUi = createTestNode({
					type: 'n8n-nodes-base.notion',
					credentials: {},
				});

				const { getNodeIssues } = useNodeHelpers();
				const result = getNodeIssues(notionNodeType, node, mock<Workflow>(), ['parameters']);

				expect(result?.credentials?.[NOTION_API]).toBeDefined();
				expect(result?.credentials?.[NOTION_API][0]).toContain('Notion');
			});

			it('emits no issue when dynamic credentials feature is disabled', () => {
				mockedUseDynamicCredentials.mockReturnValue({
					isEnabled: computed(() => false),
				} as ReturnType<typeof usePrivateCredentials>);

				const cred = makePrivateCred({ connectedByMe: false });
				mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(cred);
				mockedStore(useCredentialsStore).getCredentialsByType = vi.fn().mockReturnValue([cred]);

				const { getNodeIssues } = useNodeHelpers();
				const result = getNodeIssues(notionNodeType, buildNotionNode(), mock<Workflow>(), [
					'parameters',
				]);
				expect(result?.credentials?.[NOTION_API]).toBeUndefined();
			});
		});

		describe('trigger compatibility', () => {
			const mockConnectedPrivateCred = (isResolvable: boolean) => {
				const cred = makePrivateCred({ isResolvable, connectedByMe: true });
				const credentialsStore = mockedStore(useCredentialsStore);
				credentialsStore.getCredentialById = vi.fn().mockReturnValue(cred);
				credentialsStore.getCredentialsByType = vi.fn().mockReturnValue([cred]);
				credentialsStore.getCredentialTypeByName = vi
					.fn()
					.mockReturnValue({ name: NOTION_API, displayName: 'Notion API' });
			};

			it('does not warn when a private credential is used under a manual trigger', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(MANUAL_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			it('does not warn when a private credential is used under a manual chat trigger', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(MANUAL_CHAT_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			it('warns when a private credential is used under a chat trigger not available in Chat Hub', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(CHAT_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result?.credentials?.[NOTION_API]).toEqual([
					"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
				]);
			});

			it('does not warn when a private credential is used under an execute workflow trigger', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(EXECUTE_WORKFLOW_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			it('warns with the base message when a private credential is used under a webhook trigger not using n8n User Auth', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result?.credentials?.[NOTION_API]).toEqual([
					"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
				]);
			});

			it('warns when a private credential is used under an MCP trigger without n8n user auth', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [
					buildTriggerNode(MCP_TRIGGER, { parameters: { authentication: 'bearerAuth' } }),
				];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result?.credentials?.[NOTION_API]).toEqual([
					"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
				]);
			});

			it('does not warn when a private credential is used under an MCP trigger with n8n user auth', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [
					buildTriggerNode(MCP_TRIGGER, { parameters: { authentication: 'n8nOAuth2' } }),
				];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			describe('webhook trigger', () => {
				const buildOAuth2Webhook = () =>
					buildTriggerNode(WEBHOOK_TRIGGER, { parameters: { authentication: 'n8nOAuth2' } });

				it('does not warn for n8nOAuth2', () => {
					// The webhook's n8nOAuth2 mode seeds the triggering user's identity, so the
					// system resolver can resolve end-user credentials — same as the MCP trigger.
					mockConnectedPrivateCred(true);
					mockDocumentStore.workflowTriggerNodes = [buildOAuth2Webhook()];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

					expect(result).toBeNull();
				});
			});

			describe('form trigger', () => {
				const buildFormTrigger = (authentication: string) =>
					buildTriggerNode(FORM_TRIGGER, { parameters: { authentication } });

				it('does not warn for n8nUserAuth', () => {
					mockConnectedPrivateCred(true);
					mockDocumentStore.workflowTriggerNodes = [buildFormTrigger('n8nUserAuth')];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

					expect(result).toBeNull();
				});

				it.each(['none', 'basicAuth'])('warns for authentication %s', (authentication) => {
					mockConnectedPrivateCred(true);
					mockDocumentStore.workflowTriggerNodes = [buildFormTrigger(authentication)];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

					expect(result?.credentials?.[NOTION_API]).toEqual([
						"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
					]);
				});
			});

			describe('chat trigger n8nUserAuth', () => {
				// `isPublic` has no default: an omitted arg leaves the `public` key out of
				// `parameters` entirely (the "stripped at its default" shape a saved node can
				// carry), which a JS default parameter can't express since it also fires for an
				// explicitly-passed `undefined`.
				const buildChatUserAuthTrigger = (
					authentication: string,
					mode?: string,
					isPublic?: boolean,
				) =>
					buildTriggerNode(CHAT_TRIGGER, {
						parameters: {
							...(isPublic === undefined ? {} : { public: isPublic }),
							authentication,
							mode,
						},
					});

				// A chat trigger establishes no identity at runtime through `none`/`basicAuth`.
				it.each(['none', 'basicAuth'])('warns for authentication %s', (authentication) => {
					mockConnectedPrivateCred(true);
					mockDocumentStore.workflowTriggerNodes = [buildChatUserAuthTrigger(authentication)];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

					expect(result?.credentials?.[NOTION_API]).toEqual([
						"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
					]);
				});

				it.each([undefined, 'hostedChat'])(
					'does not warn for public n8nUserAuth in hosted-chat mode (mode: %s)',
					(mode) => {
						mockConnectedPrivateCred(true);
						mockDocumentStore.workflowTriggerNodes = [
							buildChatUserAuthTrigger('n8nUserAuth', mode, true),
						];

						const { getNodeCredentialIssues } = useNodeHelpers();
						const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

						expect(result).toBeNull();
					},
				);

				// A non-public trigger 404s on every production request and skips auth
				// entirely in test mode, so it never reaches the code that establishes identity.
				it.each([undefined, false])(
					'warns for n8nUserAuth in hosted-chat mode when not public (public: %s)',
					(isPublic) => {
						mockConnectedPrivateCred(true);
						mockDocumentStore.workflowTriggerNodes = [
							buildChatUserAuthTrigger('n8nUserAuth', 'hostedChat', isPublic),
						];

						const { getNodeCredentialIssues } = useNodeHelpers();
						const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

						expect(result?.credentials?.[NOTION_API]).toEqual([
							"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
						]);
					},
				);

				// Embedded/webhook-mode chat has no hosted page to run the OAuth2 handshake
				// on, so `n8nUserAuth` establishes no identity there despite being selected.
				it('warns for n8nUserAuth in webhook mode', () => {
					mockConnectedPrivateCred(true);
					mockDocumentStore.workflowTriggerNodes = [
						buildChatUserAuthTrigger('n8nUserAuth', 'webhook', true),
					];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

					expect(result?.credentials?.[NOTION_API]).toEqual([
						"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
					]);
				});
			});

			it('does not warn when a private credential is used under a Chat Trigger with availableInChat', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [
					buildTriggerNode(CHAT_TRIGGER, { parameters: { availableInChat: true } }),
				];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			it('warns when a private credential is used under a trigger with only an identity extractor', () => {
				// A context-establishment hook provides an external identity, not the n8n
				// user identity the system resolver needs — so private creds still warn,
				// matching the backend's system-resolver publish check.
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [
					buildTriggerNode(WEBHOOK_TRIGGER, {
						parameters: {
							executionsHooksVersion: 1,
							contextEstablishmentHooks: { hooks: [{ hookName: 'credentials.bearerToken' }] },
						},
					}),
				];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result?.credentials?.[NOTION_API]).toBeDefined();
			});

			it('does not warn under a custom resolver when the trigger extracts an external identity', () => {
				// A custom (non-system) resolver keys on the identity extracted from the
				// trigger, so a webhook with a context-establishment hook is compatible —
				// even though it does not provide the n8n user identity.
				mockConnectedPrivateCred(true);
				mockDocumentStore.settings = { credentialResolverId: 'custom-resolver' };
				mockDocumentStore.workflowTriggerNodes = [
					buildTriggerNode(WEBHOOK_TRIGGER, {
						parameters: {
							executionsHooksVersion: 1,
							contextEstablishmentHooks: { hooks: [{ hookName: 'credentials.bearerToken' }] },
						},
					}),
				];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			it('warns with the identity-extractor message under a custom resolver when the trigger provides no external identity', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.settings = { credentialResolverId: 'custom-resolver' };
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result?.credentials?.[NOTION_API]?.[0]).toContain(
					'need a trigger that extracts an identity',
				);
			});

			it('does not warn when a static (non-resolvable) credential is used under a non-manual trigger', () => {
				mockConnectedPrivateCred(false);
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			it('ignores disabled non-manual triggers when computing compatibility', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [
					buildTriggerNode(WEBHOOK_TRIGGER, { disabled: true }),
					buildTriggerNode(MANUAL_TRIGGER),
				];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			it('does not warn when no triggers are present', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			// IAM-1277: with a compatible trigger present, only nodes an incompatible
			// trigger can actually reach are warned — the valid branch is left alone.
			it('warns a node reachable from the incompatible trigger in a mixed-trigger workflow', () => {
				mockConnectedPrivateCred(true);
				const manual = buildTriggerNode(MANUAL_TRIGGER, { name: 'Manual' });
				const webhook = buildTriggerNode(WEBHOOK_TRIGGER, { name: 'Webhook' });
				const notion = buildNotionNode('Notion');
				mockDocumentStore.workflowTriggerNodes = [manual, webhook];
				// Notion sits on the incompatible (webhook) branch.
				wire(notion, webhook);

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(notion, notionNodeType);

				expect(result?.credentials?.[NOTION_API]?.[0]).toContain(
					"End-user credentials aren't supported by this workflow's trigger",
				);
			});

			it('does not warn a node reachable only from the compatible trigger in a mixed-trigger workflow', () => {
				mockConnectedPrivateCred(true);
				const manual = buildTriggerNode(MANUAL_TRIGGER, { name: 'Manual' });
				const webhook = buildTriggerNode(WEBHOOK_TRIGGER, { name: 'Webhook' });
				const notion = buildNotionNode('Notion');
				mockDocumentStore.workflowTriggerNodes = [manual, webhook];
				// Notion sits only on the compatible (manual) branch; the incompatible
				// webhook trigger is a separate, disjoint chain.
				wire(notion, manual);

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(notion, notionNodeType);

				expect(result).toBeNull();
			});

			it('leaves a form-trigger branch alone when a separate polling trigger is incompatible', () => {
				// The exact IAM-1277 scenario: a supported Form trigger plus a separate
				// unsupported polling trigger. The node on the form branch must stay clean.
				mockConnectedPrivateCred(true);
				const form = buildTriggerNode(FORM_TRIGGER, {
					name: 'Form',
					parameters: { authentication: 'n8nUserAuth' },
				});
				const polling = buildTriggerNode('n8n-nodes-base.gmailTrigger', { name: 'Gmail Trigger' });
				const notion = buildNotionNode('Notion');
				mockDocumentStore.workflowTriggerNodes = [form, polling];
				wire(notion, form);

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(notion, notionNodeType);

				expect(result).toBeNull();
			});

			it('warns a shared node reachable from both compatible and incompatible triggers', () => {
				mockConnectedPrivateCred(true);
				const manual = buildTriggerNode(MANUAL_TRIGGER, { name: 'Manual' });
				const webhook = buildTriggerNode(WEBHOOK_TRIGGER, { name: 'Webhook' });
				const notion = buildNotionNode('Notion');
				mockDocumentStore.workflowTriggerNodes = [manual, webhook];
				// Both branches converge on Notion — the incompatible run still reaches it.
				wire(notion, manual, webhook);

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(notion, notionNodeType);

				expect(result?.credentials?.[NOTION_API]?.[0]).toContain(
					"End-user credentials aren't supported by this workflow's trigger",
				);
			});

			it('does not warn a disjoint node that a reachable node serves as an ai_tool', () => {
				// Webhook (incompatible) → Notion (main); Notion is ALSO the ai_tool SOURCE
				// feeding DisjointAgent, which runs on its own branch. A forward walk must not
				// cross Notion's outgoing ai_tool edge and pull DisjointAgent into the blocked
				// set. (A plain 'ALL' walk would; the main-only walk here does not.)
				mockConnectedPrivateCred(true);
				const manual = buildTriggerNode(MANUAL_TRIGGER, { name: 'Manual' });
				const webhook = buildTriggerNode(WEBHOOK_TRIGGER, { name: 'Webhook' });
				const notion = buildNotionNode('Notion');
				const disjoint = buildNotionNode('DisjointAgent');
				mockDocumentStore.workflowTriggerNodes = [manual, webhook];
				const bySource = {
					Webhook: { main: [[{ node: 'Notion', type: NodeConnectionTypes.Main, index: 0 }]] },
					Notion: {
						[NodeConnectionTypes.AiTool]: [
							[{ node: 'DisjointAgent', type: NodeConnectionTypes.AiTool, index: 0 }],
						],
					},
				};
				mockDocumentStore.connectionsBySourceNode = bySource;
				mockDocumentStore.connectionsByDestinationNode = mapConnectionsByDestination(
					bySource as never,
				);

				const { getNodeCredentialIssues } = useNodeHelpers();

				// DisjointAgent is not reachable from the incompatible Webhook trigger.
				expect(getNodeCredentialIssues(disjoint, notionNodeType)).toBeNull();
				// Sanity: Notion, on the webhook branch, is still warned.
				expect(
					getNodeCredentialIssues(notion, notionNodeType)?.credentials?.[NOTION_API]?.[0],
				).toContain("End-user credentials aren't supported by this workflow's trigger");
			});

			it('warns when no trigger in a multi-trigger workflow is compatible', () => {
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [
					buildTriggerNode(WEBHOOK_TRIGGER),
					buildTriggerNode('n8n-nodes-base.scheduleTrigger'),
				];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result?.credentials?.[NOTION_API]?.[0]).toContain(
					"End-user credentials aren't supported by this workflow's trigger",
				);
			});

			it('does not warn when dynamic credentials feature is disabled', () => {
				mockedUseDynamicCredentials.mockReturnValue({
					isEnabled: computed(() => false),
				} as ReturnType<typeof usePrivateCredentials>);
				mockConnectedPrivateCred(true);
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				expect(result).toBeNull();
			});

			describe('HTTP Request node generic / predefined credential auth', () => {
				const OAUTH2_API = 'oAuth2Api';

				const httpRequestWithSslAuth: INodeTypeDescription = {
					displayName: 'HTTP Request',
					name: 'httpRequest',
					group: ['transform'],
					version: 4.4,
					description: 'HTTP Request node',
					defaults: { name: 'HTTP Request' },
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
					credentials: [
						{
							name: 'httpSslAuth',
							required: true,
							displayOptions: { show: { provideSslCertificates: [true] } },
						},
					],
					properties: [],
				};

				const buildGenericAuthNode = (): INodeUi =>
					createTestNode({
						type: 'httpRequest',
						typeVersion: 4.4,
						parameters: {
							authentication: 'genericCredentialType',
							genericAuthType: OAUTH2_API,
						},
						credentials: { [OAUTH2_API]: { id: 'cred-1', name: 'My OAuth2' } },
					});

				const buildPredefinedAuthNode = (): INodeUi =>
					createTestNode({
						type: 'httpRequest',
						typeVersion: 4.4,
						parameters: {
							authentication: 'predefinedCredentialType',
							nodeCredentialType: OAUTH2_API,
						},
						credentials: { [OAUTH2_API]: { id: 'cred-1', name: 'My OAuth2' } },
					});

				const mockHttpCredential = (isResolvable: boolean) => {
					const cred = {
						id: 'cred-1',
						name: 'My OAuth2',
						type: OAUTH2_API,
						isResolvable,
						connectedByMe: true,
					};
					const credentialsStore = mockedStore(useCredentialsStore);
					credentialsStore.getCredentialTypeByName = vi
						.fn()
						.mockReturnValue({ name: OAUTH2_API, displayName: 'OAuth2 API' });
					credentialsStore.getCredentialsByType = vi.fn().mockReturnValue([cred as never]);
					credentialsStore.getCredentialById = vi.fn().mockReturnValue(cred as never);
					mockedStore(useNodeTypesStore).getNodeType = vi.fn((type: string) =>
						type === WEBHOOK_TRIGGER
							? ({ ...httpRequestWithSslAuth, displayName: 'Webhook' } as never)
							: (httpRequestWithSslAuth as never),
					);
				};

				it('warns when a private credential is bound via genericCredentialType under a non-manual trigger', () => {
					mockHttpCredential(true);
					mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildGenericAuthNode(), httpRequestWithSslAuth);

					expect(result?.credentials?.[OAUTH2_API]).toEqual([
						"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
					]);
				});

				it('does not warn when a static credential is bound via genericCredentialType under a non-manual trigger', () => {
					mockHttpCredential(false);
					mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildGenericAuthNode(), httpRequestWithSslAuth);

					expect(result).toBeNull();
				});

				it('does not warn when a private credential is bound via genericCredentialType under a manual trigger', () => {
					mockHttpCredential(true);
					mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(MANUAL_TRIGGER)];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildGenericAuthNode(), httpRequestWithSslAuth);

					expect(result).toBeNull();
				});

				it('warns when a private credential is bound via predefinedCredentialType under a non-manual trigger', () => {
					mockHttpCredential(true);
					mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildPredefinedAuthNode(), httpRequestWithSslAuth);

					expect(result?.credentials?.[OAUTH2_API]).toEqual([
						"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
					]);
				});

				it('does not warn when a static credential is bound via predefinedCredentialType under a non-manual trigger', () => {
					mockHttpCredential(false);
					mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

					const { getNodeCredentialIssues } = useNodeHelpers();
					const result = getNodeCredentialIssues(buildPredefinedAuthNode(), httpRequestWithSslAuth);

					expect(result).toBeNull();
				});
			});
		});

		describe('precedence', () => {
			it('warns for a not-connected private credential under an incompatible trigger', () => {
				const cred = makePrivateCred({ connectedByMe: false });
				mockedStore(useCredentialsStore).getCredentialById = vi.fn().mockReturnValue(cred);
				mockedStore(useCredentialsStore).getCredentialsByType = vi.fn().mockReturnValue([cred]);
				mockDocumentStore.workflowTriggerNodes = [buildTriggerNode(WEBHOOK_TRIGGER)];

				const { getNodeCredentialIssues } = useNodeHelpers();
				const result = getNodeCredentialIssues(buildNotionNode(), notionNodeType);

				// Trigger incompatibility blocks publish regardless of who connected the
				// credential, so the editor warns even when the user did not connect it.
				expect(result?.credentials?.[NOTION_API]?.[0]).toContain(
					"End-user credentials aren't supported by this workflow's trigger",
				);
			});
		});
	});
	describe('localized default node names', () => {
		const locale = 'xx-node-names';
		const type = 'n8n-nodes-base.mailer';
		const actionKey = (resource: string, operation: string) =>
			`nodeTypes.${type}.nodeView.resource.options.${resource}.operation.options.${operation}.action`;

		const nodeType = {
			name: type,
			group: ['output'],
			description: '',
			inputs: [],
			outputs: [],
			displayName: 'Mailer',
			defaults: { name: 'Mailer' },
			version: 1,
			properties: [
				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					options: [
						{ name: 'Message', value: 'message' },
						{ name: 'Label', value: 'label' },
					],
					default: 'message',
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: { show: { resource: ['message'] } },
					options: [{ name: 'Send', value: 'send', action: 'Send a message' }],
					default: 'send',
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: { show: { resource: ['label'] } },
					options: [{ name: 'Get', value: 'get', action: 'Get a label' }],
					default: 'get',
				},
			],
		} as INodeTypeDescription;

		const node = (parameters: INodeParameters) =>
			createTestNode({ type, typeVersion: 1, parameters });

		beforeEach(() => {
			mockedStore(useNodeTypesStore).getNodeType = vi.fn().mockReturnValue(nodeType);
			i18nInstance.global.setLocaleMessage(locale, {
				[actionKey('message', 'send')]: 'Enviar un mensaje',
				[`nodeTypes.${type}.header.displayName`]: 'Correo',
			});
			setLanguage(locale);
		});

		afterEach(() => {
			setLanguage('en');
		});

		it('should translate a default action name and keep its number suffix', () => {
			const { localizeDefaultNodeName } = useNodeHelpers();
			const sendNode = node({ resource: 'message', operation: 'send' });

			expect(localizeDefaultNodeName(sendNode, 'Send a message')).toBe('Enviar un mensaje');
			expect(localizeDefaultNodeName(sendNode, 'Send a message2')).toBe('Enviar un mensaje2');
		});

		it('should keep a name that the user chose', () => {
			const { localizeDefaultNodeName } = useNodeHelpers();
			const sendNode = node({ resource: 'message', operation: 'send' });

			expect(localizeDefaultNodeName(sendNode, 'Notify the team')).toBe('Notify the team');
			expect(localizeDefaultNodeName(sendNode, 'Mailer')).toBe('Mailer');
		});

		it('should show the English action when the catalog has no action key', () => {
			const { localizeDefaultNodeName } = useNodeHelpers();

			expect(
				localizeDefaultNodeName(node({ resource: 'label', operation: 'get' }), 'Get a label'),
			).toBe('Get a label');
		});

		it('should translate the node type name when the name has no action', () => {
			const { localizeDefaultNodeName } = useNodeHelpers();
			const withoutAction = node({ resource: 'message', operation: 'unknown' });
			mockedStore(useNodeTypesStore).getNodeType = vi
				.fn()
				.mockReturnValue({ ...nodeType, skipNameGeneration: true });

			expect(localizeDefaultNodeName(withoutAction, 'Mailer')).toBe('Correo');
			expect(localizeDefaultNodeName(withoutAction, 'Mailer1')).toBe('Correo1');
		});

		it('should treat the English and the localized default names as default names', () => {
			const { isLocalizedDefaultNodeName, makeLocalizedNodeName } = useNodeHelpers();
			const parameters = { resource: 'message', operation: 'send' };

			expect(makeLocalizedNodeName(parameters, nodeType)).toBe('Enviar un mensaje');
			expect(isLocalizedDefaultNodeName('Enviar un mensaje3', nodeType, parameters)).toBe(true);
			expect(isLocalizedDefaultNodeName('Send a message', nodeType, parameters)).toBe(true);
			expect(isLocalizedDefaultNodeName('Enviar un correo', nodeType, parameters)).toBe(false);
		});
	});
});
