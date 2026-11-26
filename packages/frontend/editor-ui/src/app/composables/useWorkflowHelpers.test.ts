import type { IWorkflowDb } from '@/Interface';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';
import type { WorkflowData } from '@n8n/rest-api-client/api/workflows';
import {
	resolveParameter,
	resolveRequiredParameters,
	useWorkflowHelpers,
	convergedSourcesFromGraph,
	nodesInCanvasOrder,
} from '@/app/composables/useWorkflowHelpers';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useTagsStore } from '@/features/shared/tags/tags.store';
import { useUIStore } from '@/app/stores/ui.store';
import { createTestNode, createTestWorkflow, mockNodeTypeDescription } from '@/__tests__/mocks';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { CHAT_TRIGGER_NODE_TYPE, WEBHOOK_NODE_TYPE } from 'n8n-workflow';
import type {
	AssignmentCollectionValue,
	IConnections,
	INode,
	INodeExecutionData,
	INodeProperties,
	IRunData,
	ISourceData,
	ITaskData,
} from 'n8n-workflow';
import * as apiWebhooks from '@n8n/rest-api-client/api/webhooks';
import { mockedStore } from '@/__tests__/utils';
import { SET_NODE_TYPE, SLACK_TRIGGER_NODE_TYPE } from '../constants';
import {
	useWorkflowDocumentStore,
	createWorkflowDocumentId,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';

// The current workflow id is resolved via the route/document store. These tests
// drive it through `workflowsStore.workflowId`, so resolve it from there.
vi.mock('@/app/composables/useWorkflowId', async () => {
	const { computed } = await import('vue');
	const { useWorkflowsStore } = await import('@/app/stores/workflows.store');
	return {
		useWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
		useRouteWorkflowId: () => computed(() => useWorkflowsStore().workflowId),
	};
});

describe('useWorkflowHelpers', () => {
	let workflowsStore: ReturnType<typeof mockedStore<typeof useWorkflowsStore>>;
	let workflowsListStore: ReturnType<typeof mockedStore<typeof useWorkflowsListStore>>;
	let tagsStore: ReturnType<typeof useTagsStore>;
	let uiStore: ReturnType<typeof mockedStore<typeof useUIStore>>;

	beforeAll(() => {
		setActivePinia(createTestingPinia());
		workflowsStore = mockedStore(useWorkflowsStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);

		tagsStore = useTagsStore();
		uiStore = mockedStore(useUIStore);
	});

	afterEach(() => {
		vi.clearAllMocks();
		workflowsStore.workflowId = '';
	});

	describe('updateNodePositions', () => {
		it('places the bounding-box top-left at the requested position', () => {
			const nodes = [
				createTestNode({ name: 'Top', position: [400, 0] }),
				createTestNode({ name: 'Left', position: [0, 200] }),
			];

			useWorkflowHelpers().updateNodePositions({ nodes, connections: {} }, [256, 352]);

			expect(nodes.map((node) => node.position)).toEqual([
				[656, 352],
				[256, 552],
			]);
		});
	});

	describe('getNodeParametersWithResolvedExpressions', () => {
		it('should correctly detect and resolve expressions in a regular node ', async () => {
			const nodeParameters = {
				curlImport: '',
				method: 'GET',
				url: '={{ $json.name }}',
				authentication: 'none',
				provideSslCertificates: false,
				sendQuery: false,
				sendHeaders: false,
				sendBody: false,
				options: {},
				infoMessage: '',
			};
			const workflowHelpers = useWorkflowHelpers();
			const resolvedParameters =
				await workflowHelpers.getNodeParametersWithResolvedExpressions(nodeParameters);
			expect(resolvedParameters.url).toHaveProperty('resolvedExpressionValue');
		});

		it('should correctly detect and resolve expressions in a node with assignments (set node) ', async () => {
			const nodeParameters = {
				mode: 'manual',
				duplicateItem: false,
				assignments: {
					assignments: [
						{
							id: '25d2d012-089b-424d-bfc6-642982a0711f',
							name: 'date',
							value:
								"={{ DateTime.fromFormat('2023-12-12', 'dd/MM/yyyy').toISODate().plus({7, 'days' }) }}",
							type: 'number',
						},
					],
				},
				includeOtherFields: false,
				options: {},
			};
			const workflowHelpers = useWorkflowHelpers();
			const resolvedParameters =
				await workflowHelpers.getNodeParametersWithResolvedExpressions(nodeParameters);
			expect(resolvedParameters).toHaveProperty('assignments');
			const assignments = resolvedParameters.assignments as AssignmentCollectionValue;
			expect(assignments).toHaveProperty('assignments');
			expect(assignments.assignments[0].value).toHaveProperty('resolvedExpressionValue');
		});

		it('should correctly detect and resolve expressions in a node with filter component', async () => {
			const nodeParameters = {
				mode: 'rules',
				rules: {
					values: [
						{
							conditions: {
								options: {
									caseSensitive: true,
									leftValue: '',
									typeValidation: 'strict',
									version: 2,
								},
								conditions: [
									{
										leftValue: "={{ $('Edit Fields 1').item.json.name }}",
										rightValue: 12,
										operator: {
											type: 'number',
											operation: 'equals',
										},
									},
								],
								combinator: 'and',
							},
							renameOutput: false,
						},
					],
				},
				looseTypeValidation: false,
				options: {},
			};
			const workflowHelpers = useWorkflowHelpers();
			const resolvedParameters = (await workflowHelpers.getNodeParametersWithResolvedExpressions(
				nodeParameters,
			)) as typeof nodeParameters;
			expect(resolvedParameters).toHaveProperty('rules');
			expect(resolvedParameters.rules).toHaveProperty('values');
			expect(resolvedParameters.rules.values[0].conditions.conditions[0].leftValue).toHaveProperty(
				'resolvedExpressionValue',
			);
		});
		it('should correctly detect and resolve expressions in a node with resource locator component', async () => {
			const nodeParameters = {
				authentication: 'oAuth2',
				resource: 'sheet',
				operation: 'read',
				documentId: {
					__rl: true,
					value: "={{ $('Edit Fields').item.json.document }}",
					mode: 'id',
				},
				sheetName: {
					__rl: true,
					value: "={{ $('Edit Fields').item.json.sheet }}",
					mode: 'id',
				},
				filtersUI: {},
				combineFilters: 'AND',
				options: {},
			};
			const workflowHelpers = useWorkflowHelpers();
			const resolvedParameters = (await workflowHelpers.getNodeParametersWithResolvedExpressions(
				nodeParameters,
			)) as typeof nodeParameters;
			expect(resolvedParameters.documentId.value).toHaveProperty('resolvedExpressionValue');
			expect(resolvedParameters.sheetName.value).toHaveProperty('resolvedExpressionValue');
		});
		it('should correctly detect and resolve expressions in a node with resource mapper component', async () => {
			const nodeParameters = {
				authentication: 'oAuth2',
				resource: 'sheet',
				operation: 'read',
				documentId: {
					__rl: true,
					value: '1BAjxEhlUu5tXDCMQcjqjguIZDFuct3FYkdo7flxl3yc',
					mode: 'list',
					cachedResultName: 'Mapping sheet',
					cachedResultUrl:
						'https://docs.google.com/spreadsheets/d/1BAjxEhlUu5tXDCMQcjqjguIZDFuct3FYkdo7flxl3yc/edit?usp=drivesdk',
				},
				sheetName: {
					__rl: true,
					value: 'gid=0',
					mode: 'list',
					cachedResultName: 'Users',
					cachedResultUrl:
						'https://docs.google.com/spreadsheets/d/1BAjxEhlUu5tXDCMQcjqjguIZDFuct3FYkdo7flxl3yc/edit#gid=0',
				},
				filtersUI: {
					values: [
						{
							lookupColumn: 'First name',
							lookupValue: "={{ $('Edit Fields 1').item.json.userName }}",
						},
					],
				},
				combineFilters: 'AND',
				options: {},
			};
			const workflowHelpers = useWorkflowHelpers();
			const resolvedParameters = (await workflowHelpers.getNodeParametersWithResolvedExpressions(
				nodeParameters,
			)) as typeof nodeParameters;
			expect(resolvedParameters.filtersUI.values[0].lookupValue).toHaveProperty(
				'resolvedExpressionValue',
			);
		});
	});

	describe('initState', () => {
		it('should initialize workflow state with provided data', async () => {
			const { initState } = useWorkflowHelpers();

			const workflowData = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				pinData: {},
				meta: {},
				scopes: ['workflow:create'],
				usedCredentials: [],
				sharedWithProjects: [],
				tags: [],
			});
			const addWorkflowSpy = vi.spyOn(workflowsListStore, 'addWorkflow');
			const setWorkflowIdSpy = vi.spyOn(workflowsStore, 'setWorkflowId');
			const upsertTagsSpy = vi.spyOn(tagsStore, 'upsertTags');

			const { workflowDocumentStore } = await initState(workflowData);

			expect(addWorkflowSpy).toHaveBeenCalledWith(workflowData);
			expect(setWorkflowIdSpy).toHaveBeenCalledWith('1');
			// name is now managed by workflowDocumentStore via setName
			expect(workflowDocumentStore.setName).toHaveBeenCalledWith('Test Workflow');
			// versionId is now managed by workflowDocumentStore
			expect(workflowDocumentStore.setVersionData).toHaveBeenCalledWith({
				versionId: 'v1',
				name: null,
				description: null,
			});
			// sharedWithProjects is now managed by workflowDocumentStore
			expect(workflowDocumentStore.setSharedWithProjects).toHaveBeenCalledWith([]);
			// Tags are now managed by workflowDocumentStore
			expect(upsertTagsSpy).toHaveBeenCalledWith([]);
		});

		it('should handle missing `usedCredentials` and `sharedWithProjects` gracefully', async () => {
			const { initState } = useWorkflowHelpers();

			const workflowData = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				pinData: {},
				meta: {},
				scopes: [],
				tags: [],
			});

			const { workflowDocumentStore } = await initState(workflowData);

			// When sharedWithProjects is undefined, it defaults to empty array
			expect(workflowDocumentStore.setSharedWithProjects).toHaveBeenCalledWith([]);
		});

		it('should handle missing `tags` gracefully', async () => {
			const { initState } = useWorkflowHelpers();

			const workflowData = createTestWorkflow({
				id: '1',
				name: 'Test Workflow',
				active: true,
				pinData: {},
				meta: {},
				scopes: [],
			});
			const upsertTagsSpy = vi.spyOn(tagsStore, 'upsertTags');

			await initState(workflowData);

			// Tags are now managed by workflowDocumentStore
			expect(upsertTagsSpy).toHaveBeenCalledWith([]);
		});
	});

	describe('checkConflictingWebhooks', () => {
		it('should return null if no conflicts', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [],
			} as unknown as IWorkflowDb);
			expect(await workflowHelpers.checkConflictingWebhooks('12345')).toEqual(null);
		});

		it('should return conflicting webhook data and workflow id is different', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: WEBHOOK_NODE_TYPE,
						webhookId: '1',
						parameters: {
							httpMethod: 'GET',
							path: 'test-path',
						},
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue({
				method: 'GET',
				webhookPath: 'test-path',
				node: 'Webhook 1',
				workflowId: '456',
			});
			expect(await workflowHelpers.checkConflictingWebhooks('123')).toEqual({
				conflict: {
					method: 'GET',
					node: 'Webhook 1',
					webhookPath: 'test-path',
					workflowId: '456',
				},
				trigger: {
					parameters: {
						httpMethod: 'GET',
						path: 'test-path',
					},
					type: 'n8n-nodes-base.webhook',
					webhookId: '1',
				},
			});
		});

		it('should return conflicting webhook data and workflow id is different in trigger', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: SLACK_TRIGGER_NODE_TYPE,
						webhookId: '1',
						parameters: {},
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue({
				method: 'POST',
				webhookPath: '1/webhook',
				node: 'Webhook 1',
				workflowId: '456',
			});
			expect(await workflowHelpers.checkConflictingWebhooks('123')).toEqual({
				conflict: {
					method: 'POST',
					node: 'Webhook 1',
					webhookPath: '1/webhook',
					workflowId: '456',
				},
				trigger: {
					parameters: {},
					type: SLACK_TRIGGER_NODE_TYPE,
					webhookId: '1',
				},
			});
		});

		it('should return conflicting webhook data and workflow id is different in chat', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: CHAT_TRIGGER_NODE_TYPE,
						webhookId: '1',
						parameters: {},
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue({
				method: 'POST',
				webhookPath: '1/chat',
				node: 'Webhook 1',
				workflowId: '456',
			});
			expect(await workflowHelpers.checkConflictingWebhooks('123')).toEqual({
				conflict: {
					method: 'POST',
					node: 'Webhook 1',
					webhookPath: '1/chat',
					workflowId: '456',
				},
				trigger: {
					parameters: {},
					type: CHAT_TRIGGER_NODE_TYPE,
					webhookId: '1',
				},
			});
		});

		it('should return null if webhook already exist but workflow id is the same', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: WEBHOOK_NODE_TYPE,
						webhookId: '1',
						parameters: {
							httpMethod: 'GET',
							path: 'test-path',
						},
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue({
				method: 'GET',
				webhookPath: 'test-path',
				node: 'Webhook 1',
				workflowId: '123',
			});
			expect(await workflowHelpers.checkConflictingWebhooks('123')).toEqual(null);
		});

		it('should call workflowDocumentStore.serialize if state is dirty', async () => {
			const workflowId = '12345';
			workflowsStore.workflowId = workflowId;
			const workflowHelpers = useWorkflowHelpers();
			const stateIsDirtySpy = vi.spyOn(uiStore, 'stateIsDirty', 'get').mockReturnValue(true);
			const workflowDocumentStore = useWorkflowDocumentStore(createWorkflowDocumentId(workflowId));
			vi.mocked(workflowDocumentStore.serialize).mockReturnValue({
				nodes: [],
			} as unknown as WorkflowData);
			expect(await workflowHelpers.checkConflictingWebhooks(workflowId)).toEqual(null);
			stateIsDirtySpy.mockRestore();
		});

		it('should return null if no conflicts with FORM_TRIGGER_NODE_TYPE', async () => {
			const workflowHelpers = useWorkflowHelpers();
			const uiStore = mockedStore(useUIStore);
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: 'n8n-nodes-base.formTrigger',
						parameters: {
							options: {
								path: 'test-path',
							},
						},
						webhookId: '123',
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue(null);
			expect(await workflowHelpers.checkConflictingWebhooks('12345')).toEqual(null);
		});

		it('should return conflicting webhook data and workflow id is different with FORM_TRIGGER_NODE_TYPE', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: 'n8n-nodes-base.formTrigger',
						parameters: {
							options: {
								path: 'test-path',
							},
						},
						webhookId: '123',
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue({
				method: 'GET',
				webhookPath: 'test-path',
				node: 'Form Trigger 1',
				workflowId: '456',
			});
			expect(await workflowHelpers.checkConflictingWebhooks('123')).toEqual({
				conflict: {
					method: 'GET',
					node: 'Form Trigger 1',
					webhookPath: 'test-path',
					workflowId: '456',
				},
				trigger: {
					parameters: {
						options: {
							path: 'test-path',
						},
					},
					type: 'n8n-nodes-base.formTrigger',
					webhookId: '123',
				},
			});
		});

		it('should return null if webhook already exist but workflow id is the same with FORM_TRIGGER_NODE_TYPE', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: 'n8n-nodes-base.formTrigger',
						parameters: {
							options: {
								path: 'test-path',
							},
						},
						webhookId: '123',
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue({
				method: 'GET',
				webhookPath: 'test-path',
				node: 'Form Trigger 1',
				workflowId: '123',
			});
			expect(await workflowHelpers.checkConflictingWebhooks('123')).toEqual(null);
		});

		it('should return trigger.parameters.path when both trigger.parameters.path and trigger.webhookId are strings', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: WEBHOOK_NODE_TYPE,
						parameters: {
							httpMethod: 'GET',
							path: 'test-path',
						},
						webhookId: 'test-webhook-id',
					},
				],
			} as unknown as IWorkflowDb);
			const findWebhookSpy = vi.spyOn(apiWebhooks, 'findWebhook');
			findWebhookSpy.mockResolvedValue(null);
			expect(await workflowHelpers.checkConflictingWebhooks('12345')).toEqual(null);
			expect(findWebhookSpy).toBeCalledWith(expect.anything(), {
				method: 'GET',
				path: 'test-path',
			});
			findWebhookSpy.mockRestore();
		});

		it('should return trigger.webhookId when trigger.parameters.path is an empty string', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: WEBHOOK_NODE_TYPE,
						parameters: {
							httpMethod: 'GET',
							path: '',
						},
						webhookId: 'test-webhook-id',
					},
				],
			} as unknown as IWorkflowDb);
			const findWebhookSpy = vi.spyOn(apiWebhooks, 'findWebhook');
			findWebhookSpy.mockResolvedValue(null);
			expect(await workflowHelpers.checkConflictingWebhooks('12345')).toEqual(null);
			expect(findWebhookSpy).toBeCalledWith(expect.anything(), {
				method: 'GET',
				path: 'test-webhook-id',
			});
			findWebhookSpy.mockRestore();
		});

		it('should find conflicting webhook data with multiple methods', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: WEBHOOK_NODE_TYPE,
						webhookId: '1',
						parameters: {
							httpMethod: ['PUT', 'PATCH'],
							path: 'test-path',
							multipleMethods: true,
						},
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue({
				method: 'PATCH',
				webhookPath: 'test-path',
				node: 'Webhook 1',
				workflowId: '456',
			});
			expect(await workflowHelpers.checkConflictingWebhooks('123')).toEqual({
				conflict: {
					method: 'PATCH',
					node: 'Webhook 1',
					webhookPath: 'test-path',
					workflowId: '456',
				},
				trigger: {
					parameters: {
						httpMethod: ['PUT', 'PATCH'],
						path: 'test-path',
						multipleMethods: true,
					},
					type: 'n8n-nodes-base.webhook',
					webhookId: '1',
				},
			});
		});

		it('should return null if no conflicts with multiple methods', async () => {
			const workflowHelpers = useWorkflowHelpers();
			uiStore.markStateClean();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: WEBHOOK_NODE_TYPE,
						webhookId: '1',
						parameters: {
							httpMethod: ['PUT', 'PATCH'],
							path: 'test-path',
							multipleMethods: true,
						},
					},
				],
			} as unknown as IWorkflowDb);
			vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue(null);
			expect(await workflowHelpers.checkConflictingWebhooks('123')).toEqual(null);
		});

		it('should fallback to GET, POST if httpMethod is not set and multipleMethods is true', async () => {
			const workflowHelpers = useWorkflowHelpers();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: WEBHOOK_NODE_TYPE,
						webhookId: '1',
						parameters: {
							path: 'test-path',
							multipleMethods: true,
						},
					},
				],
			} as unknown as IWorkflowDb);
			const spy = vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue(null);
			await workflowHelpers.checkConflictingWebhooks('123');
			expect(spy).toHaveBeenCalledWith(expect.anything(), {
				method: 'GET',
				path: 'test-path',
			});
			expect(spy).toHaveBeenCalledWith(expect.anything(), {
				method: 'POST',
				path: 'test-path',
			});
		});

		it('should fallback to GET if httpMethod is not set and multipleMethods is false', async () => {
			const workflowHelpers = useWorkflowHelpers();
			vi.spyOn(workflowsListStore, 'fetchWorkflow').mockResolvedValue({
				nodes: [
					{
						type: WEBHOOK_NODE_TYPE,
						webhookId: '1',
						parameters: {
							path: 'test-path',
						},
					},
				],
			} as unknown as IWorkflowDb);
			const spy = vi.spyOn(apiWebhooks, 'findWebhook').mockResolvedValue(null);
			await workflowHelpers.checkConflictingWebhooks('123');
			expect(spy).toHaveBeenCalledWith(expect.anything(), {
				method: 'GET',
				path: 'test-path',
			});
		});
	});

	describe('executeData', () => {
		// Production reads run data from the execution-state store (keyed by document
		// id), not the workflows store. `createTestingPinia` exposes store getters as
		// writable for stubbing, so override the computed run data directly (mirrors
		// how this suite previously stubbed the removed `workflowsStore.getWorkflowRunData`).
		function seedActiveRunData(runData: IRunData | null) {
			const executionStateStore = useWorkflowExecutionStateStore(
				createWorkflowDocumentId(workflowsStore.workflowId),
			);
			(
				executionStateStore as unknown as { activeExecutionRunData: IRunData | null }
			).activeExecutionRunData = runData;
		}

		it('should return empty execute data if no parent nodes', () => {
			const { executeData } = useWorkflowHelpers();

			const parentNodes: string[] = [];
			const currentNode = 'Set';
			const inputName = 'main';
			const runIndex = 0;

			const result = executeData({}, parentNodes, currentNode, inputName, runIndex);

			expect(result).toEqual({
				node: {},
				data: {},
				source: null,
			});
		});

		it('should return the correct execution data with one parent node', () => {
			const { executeData } = useWorkflowHelpers();

			const parentNodes = ['Start'];
			const currentNode = 'Set';
			const inputName = 'main';
			const runIndex = 0;
			const jsonData = {
				name: 'Test',
			};

			const connectionsBySourceNode: IConnections = {
				Start: {
					main: [[{ node: 'Set', index: 0, type: 'main' }]],
				},
				Set: {
					main: [[{ node: 'Start', index: 0, type: 'main' }]],
				},
			};

			seedActiveRunData({
				[parentNodes[0]]: [
					{
						startTime: 0,
						executionTime: 0,
						data: {
							main: [
								{
									json: jsonData,
									index: 0,
								},
							],
						},
						source: [],
					},
				],
			} as unknown as IRunData);

			const result = executeData(
				connectionsBySourceNode,
				parentNodes,
				currentNode,
				inputName,
				runIndex,
			);

			expect(result).toEqual({
				node: {},
				data: {
					main: [
						{
							index: 0,
							json: jsonData,
						},
					],
				},
				source: {
					main: [
						{
							previousNode: parentNodes[0],
							previousNodeOutput: 0,
							previousNodeRun: 0,
						},
					],
				},
			});
		});

		it('should return the correct execution data with multiple parent nodes, only one with execution data', () => {
			const { executeData } = useWorkflowHelpers();

			const parentNodes = ['Parent A', 'Parent B'];
			const currentNode = 'Set';
			const inputName = 'main';
			const runIndex = 0;
			const jsonData = {
				name: 'Test',
			};

			const connectionsBySourceNode: IConnections = {
				Start: {
					main: [[{ node: 'Set', index: 0, type: 'main' }]],
				},
				Set: {
					main: [[{ node: 'Start', index: 0, type: 'main' }]],
				},
			};

			seedActiveRunData({
				[parentNodes[1]]: [
					{
						startTime: 0,
						executionTime: 0,
						data: {
							main: [
								{
									json: jsonData,
									index: 0,
								},
							],
						},
						source: [],
					},
				],
			} as unknown as IRunData);

			const result = executeData(
				connectionsBySourceNode,
				parentNodes,
				currentNode,
				inputName,
				runIndex,
			);

			expect(result).toEqual({
				node: {},
				data: {
					main: [
						{
							index: 0,
							json: jsonData,
						},
					],
				},
				source: {
					main: [
						{
							previousNode: parentNodes[1],
							previousNodeOutput: undefined,
							previousNodeRun: 0,
						},
					],
				},
			});
		});

		it('should return the correct execution data with multiple parent nodes, all with execution data', () => {
			const { executeData } = useWorkflowHelpers();

			const parentNodes = ['Parent A', 'Parent B'];
			const currentNode = 'Set';
			const inputName = 'main';
			const runIndex = 0;

			const jsonDataA = {
				name: 'Test A',
			};

			const jsonDataB = {
				name: 'Test B',
			};

			const connectionsBySourceNode: IConnections = {
				'Parent A': {
					main: [[{ node: 'Set', type: 'main', index: 0 }]],
				},
				'Parent B': {
					main: [[{ node: 'Set', type: 'main', index: 1 }]],
				},
				Set: {
					main: [
						[{ node: 'Set', type: 'main', index: 0 }],
						[{ node: 'Set', type: 'main', index: 1 }],
					],
				},
			};

			seedActiveRunData({
				[parentNodes[0]]: [
					{
						startTime: 0,
						executionTime: 0,
						data: {
							main: [
								{
									json: jsonDataA,
									index: 0,
								},
							],
						},
						source: [],
					},
				],
				[parentNodes[1]]: [
					{
						startTime: 0,
						executionTime: 0,
						data: {
							main: [
								{
									json: jsonDataB,
									index: 0,
								},
							],
						},
						source: [],
					},
				],
			} as unknown as IRunData);

			const result = executeData(
				connectionsBySourceNode,
				parentNodes,
				currentNode,
				inputName,
				runIndex,
			);

			expect(result).toEqual({
				node: {},
				data: {
					main: [
						{
							index: 0,
							json: jsonDataA,
						},
					],
				},
				source: {
					main: [
						{
							previousNode: parentNodes[0],
							previousNodeOutput: 0,
							previousNodeRun: 0,
						},
					],
				},
			});
		});

		it('should return data from pinnedWorkflowData if available', () => {
			const { executeData } = useWorkflowHelpers();

			const parentNodes = ['ParentNode'];
			const currentNode = 'CurrentNode';
			const inputName = 'main';
			const runIndex = 0;

			workflowsStore.workflowId = 'test-workflow';
			const workflowDocumentStore = useWorkflowDocumentStore(
				createWorkflowDocumentId('test-workflow'),
			);
			vi.mocked(workflowDocumentStore.getPinDataSnapshot).mockReturnValue({
				ParentNode: [{ json: { key: 'value' } }],
			});

			const result = executeData({}, parentNodes, currentNode, inputName, runIndex);

			expect(result.data).toEqual({ main: [[{ json: { key: 'value' } }]] });
			expect(result.source).toEqual({ main: [{ previousNode: 'ParentNode' }] });
		});

		it('should return data from getWorkflowRunData if pinnedWorkflowData is not available', () => {
			const { executeData } = useWorkflowHelpers();

			const parentNodes = ['ParentNode'];
			const currentNode = 'CurrentNode';
			const inputName = 'main';
			const runIndex = 0;

			seedActiveRunData({
				ParentNode: [
					{
						data: { main: [[{ json: { key: 'valueFromRunData' } }]] },
					} as never,
				],
			});

			const connectionsBySourceNode: IConnections = {
				CurrentNode: {
					main: [[{ node: 'CurrentNode', index: 0, type: 'main' }]],
				},
				ParentNode: {
					main: [[{ node: 'CurrentNode', index: 0, type: 'main' }]],
				},
			};

			const result = executeData(
				connectionsBySourceNode,
				parentNodes,
				currentNode,
				inputName,
				runIndex,
			);

			expect(result.data).toEqual({ main: [[{ json: { key: 'valueFromRunData' } }]] });
			expect(result.source).toEqual({
				main: [{ previousNode: 'ParentNode', previousNodeOutput: 0, previousNodeRun: 0 }],
			});
		});
		it('should use provided parentRunIndex ', () => {
			const { executeData } = useWorkflowHelpers();

			const parentNodes = ['ParentNode'];
			const currentNode = 'CurrentNode';
			const inputName = 'main';
			const runIndex = 0;
			const parentRunIndex = 1;

			seedActiveRunData({
				ParentNode: [
					{ data: {} } as never,
					{
						data: { main: [[{ json: { key: 'valueFromRunData' } }]] },
					} as never,
				],
			});

			const connectionsBySourceNode: IConnections = {
				CurrentNode: {
					main: [[{ node: 'CurrentNode', index: 0, type: 'main' }]],
				},
				ParentNode: {
					main: [[], [{ node: 'CurrentNode', index: 1, type: 'main' }]],
				},
			};

			const result = executeData(
				connectionsBySourceNode,
				parentNodes,
				currentNode,
				inputName,
				runIndex,
				parentRunIndex,
			);

			expect(result.data).toEqual({ main: [[{ json: { key: 'valueFromRunData' } }]] });
			expect(result.source).toEqual({
				main: [{ previousNode: 'ParentNode', previousNodeOutput: 1, previousNodeRun: 1 }],
			});
		});

		// A node that ran recorded where its input came from: parent, output and
		// run. The preview of that run must show that input, not the input of the
		// parent the pane happens to select at the same run index.
		describe('when the current node ran at runIndex', () => {
			const run = (
				items: Array<Record<string, unknown>>,
				source: Array<{
					previousNode: string;
					previousNodeOutput?: number;
					previousNodeRun?: number;
				}> = [],
			) =>
				({
					startTime: 0,
					executionTime: 0,
					data: { main: [items.map((json) => ({ json }))] },
					source,
				}) as unknown as IRunData[string][number];

			const fanIn: IConnections = {
				A: { main: [[{ node: 'C', type: 'main', index: 0 }]] },
				B: { main: [[{ node: 'C', type: 'main', index: 0 }]] },
			};

			it('takes the input of one parent from the run the node consumed', () => {
				const { executeData } = useWorkflowHelpers();
				seedActiveRunData({
					A: [run([{ via: 'A' }])],
					C: [
						run([{ out: 1 }], [{ previousNode: 'A', previousNodeOutput: 0, previousNodeRun: 0 }]),
					],
				});

				const result = executeData(fanIn, ['A'], 'C', 'main', 0, 0);

				expect(result.data).toEqual({ main: [[{ json: { via: 'A' } }]] });
				expect(result.source).toEqual({
					main: [{ previousNode: 'A', previousNodeOutput: 0, previousNodeRun: 0 }],
				});
			});

			it('takes the input of the parent the run came from when two parents are live', () => {
				const { executeData } = useWorkflowHelpers();
				// If → A | B → C, both branches live on engine v1: C ran from A, then from B.
				seedActiveRunData({
					A: [run([{ via: 'A' }])],
					B: [run([{ via: 'B' }])],
					C: [
						run([{ out: 1 }], [{ previousNode: 'A', previousNodeOutput: 0, previousNodeRun: 0 }]),
						run([{ out: 2 }], [{ previousNode: 'B', previousNodeOutput: 0, previousNodeRun: 0 }]),
					],
				});

				const result = executeData(fanIn, ['A', 'B'], 'C', 'main', 1, 0);

				expect(result.data).toEqual({ main: [[{ json: { via: 'B' } }]] });
				expect(result.source).toEqual({
					main: [{ previousNode: 'B', previousNodeOutput: 0, previousNodeRun: 0 }],
				});
			});

			it('takes the pass of a loop parent the run came from', () => {
				const { executeData } = useWorkflowHelpers();
				seedActiveRunData({
					Loop: [run([{ n: 1 }]), run([{ n: 2 }]), run([{ n: 3 }])],
					C: [0, 1, 2].map((pass) =>
						run(
							[{ out: pass }],
							[{ previousNode: 'Loop', previousNodeOutput: 1, previousNodeRun: pass }],
						),
					),
				});
				const loop: IConnections = {
					Loop: { main: [[], [{ node: 'C', type: 'main', index: 0 }]] },
					C: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
				};

				const result = executeData(loop, ['Loop'], 'C', 'main', 2, 0);

				expect(result.data).toEqual({ main: [[{ json: { n: 3 } }]] });
				expect(result.source).toEqual({
					main: [{ previousNode: 'Loop', previousNodeOutput: 1, previousNodeRun: 2 }],
				});
			});

			it('keeps the pin of the parent the run came from', () => {
				const { executeData } = useWorkflowHelpers();
				workflowsStore.workflowId = 'test-workflow';
				const workflowDocumentStore = useWorkflowDocumentStore(
					createWorkflowDocumentId('test-workflow'),
				);
				vi.mocked(workflowDocumentStore.getPinDataSnapshot).mockReturnValue({
					B: [{ json: { via: 'B pinned' } }],
				});
				seedActiveRunData({
					A: [run([{ via: 'A' }])],
					B: [run([{ via: 'B pinned' }])],
					C: [
						run([{ out: 1 }], [{ previousNode: 'A', previousNodeOutput: 0, previousNodeRun: 0 }]),
						run([{ out: 2 }], [{ previousNode: 'B', previousNodeOutput: 0, previousNodeRun: 0 }]),
					],
				});

				const result = executeData(fanIn, ['A', 'B'], 'C', 'main', 1, 0);

				expect(result.data).toEqual({ main: [[{ json: { via: 'B pinned' } }]] });
				expect(result.source).toEqual({ main: [{ previousNode: 'B' }] });
			});
		});

		it('should return empty data if neither pinnedWorkflowData nor getWorkflowRunData is available', () => {
			const { executeData } = useWorkflowHelpers();

			const parentNodes = ['ParentNode'];
			const currentNode = 'CurrentNode';
			const inputName = 'main';
			const runIndex = 0;

			seedActiveRunData(null);

			const result = executeData({}, parentNodes, currentNode, inputName, runIndex);

			expect(result.data).toEqual({});
			expect(result.source).toBeNull();
		});
	});

	// Engine v2 runs a node once with the items of every live edge into a slot,
	// one after the other. The preview input is rebuilt the same way from the
	// sources of that slot, each item linked to its own source.
	describe('connectionInputData with the sources of a converged slot', () => {
		const run = (items: Array<Record<string, unknown>>, source: ISourceData[] = []) =>
			({
				startTime: 0,
				executionTime: 0,
				data: { main: [items.map((json) => ({ json }))] },
				source,
			}) as unknown as IRunData[string][number];
		const A: ISourceData = { previousNode: 'A', previousNodeOutput: 0 };
		const B: ISourceData = { previousNode: 'B', previousNodeOutput: 0 };
		const fanIn: IConnections = {
			A: { main: [[{ node: 'C', type: 'main', index: 0 }]] },
			B: { main: [[{ node: 'C', type: 'main', index: 0 }]] },
		};
		const linked = (json: Record<string, unknown>, item: number, sourceOverwrite: ISourceData) => ({
			json,
			pairedItem: { item, sourceOverwrite },
		});

		it('concatenates the items of both live edges, each linked to its own source', () => {
			const { connectionInputData } = useWorkflowHelpers();
			const runData = {
				A: [run([{ via: 'A' }])],
				B: [run([{ via: 'B' }])],
				C: [run([{ out: 1 }, { out: 2 }], [A])],
			};

			const input = connectionInputData(
				fanIn,
				['A'],
				'C',
				'main',
				0,
				undefined,
				runData,
				undefined,
				[A, B],
			);

			expect(input).toEqual([linked({ via: 'A' }, 0, A), linked({ via: 'B' }, 0, B)]);
		});

		it('keeps the one live edge when the first edge is dead', () => {
			const { connectionInputData } = useWorkflowHelpers();
			const runData = {
				B: [run([{ via: 'B' }])],
				C: [run([{ out: 2 }], [B])],
			};

			// one source: nothing converged, the recorded source is read as before
			const input = connectionInputData(
				fanIn,
				['B'],
				'C',
				'main',
				0,
				undefined,
				runData,
				undefined,
				undefined,
			);

			expect(input).toEqual([{ json: { via: 'B' }, pairedItem: { item: 0, input: 0 } }]);
		});

		it('reads the pass of each source inside a loop', () => {
			const { connectionInputData } = useWorkflowHelpers();
			const X1: ISourceData = { previousNode: 'X', previousNodeOutput: 0, previousNodeRun: 1 };
			const Y1: ISourceData = { previousNode: 'Y', previousNodeOutput: 0, previousNodeRun: 1 };
			const runData = {
				X: [run([{ x: 0 }]), run([{ x: 1 }])],
				Y: [run([{ y: 0 }]), run([{ y: 1 }])],
				C: [run([{ out: 0 }], [{ ...A, previousNode: 'X' }]), run([{ out: 1 }], [X1])],
			};

			const input = connectionInputData({}, ['X'], 'C', 'main', 1, undefined, runData, undefined, [
				X1,
				Y1,
			]);

			expect(input).toEqual([linked({ x: 1 }, 0, X1), linked({ y: 1 }, 0, Y1)]);
		});

		it('takes the pin of a pinned source', () => {
			const { connectionInputData } = useWorkflowHelpers();
			const pinnedB: ISourceData = { previousNode: 'B' };
			const runData = {
				A: [run([{ via: 'A' }])],
				C: [run([{ out: 1 }, { out: 2 }], [A])],
			};

			const input = connectionInputData(
				fanIn,
				['A'],
				'C',
				'main',
				0,
				{ B: [{ json: { via: 'B pinned' } }] },
				runData,
				undefined,
				[A, pinnedB],
			);

			expect(input).toEqual([linked({ via: 'A' }, 0, A), linked({ via: 'B pinned' }, 0, pinnedB)]);
		});
	});

	describe('convergedSourcesFromGraph', () => {
		const run = (items: Array<Record<string, unknown>>) =>
			({
				startTime: 0,
				executionTime: 0,
				data: { main: [items.map((json) => ({ json }))] },
				source: [],
			}) as unknown as IRunData[string][number];
		const edge = (node: string, index = 0) => ({ node, type: 'main' as const, index });
		const node = (name: string, x: number, y: number): INode =>
			createTestNode({ name, position: [x, y] });
		const at = (overrides: Partial<Parameters<typeof convergedSourcesFromGraph>[0]>) =>
			convergedSourcesFromGraph({
				connectionsByDestination: { C: { main: [[edge('B'), edge('A')]] } },
				getAncestors: () => [],
				nodesInCanvasOrder: ['A', 'B', 'C'],
				workflowRunData: { A: [run([{ via: 'A' }])], B: [run([{ via: 'B' }])] },
				pinData: undefined,
				nodeName: 'C',
				runIndex: 0,
				inputName: 'main',
				...overrides,
			});

		it('orders nodes top to bottom, then left to right, creation order on ties', () => {
			expect(
				nodesInCanvasOrder([
					node('right', 500, 300),
					node('low', 100, 400),
					node('top', 900, 200),
					node('tie', 100, 400),
				]),
			).toEqual(['top', 'right', 'low', 'tie']);
		});

		it('lists both live edges in canvas order, not connection order', () => {
			expect(at({})).toEqual([
				{ previousNode: 'A', previousNodeOutput: 0 },
				{ previousNode: 'B', previousNodeOutput: 0 },
			]);
		});

		it('lists nothing when only one edge sent items', () => {
			expect(at({ workflowRunData: { B: [run([{ via: 'B' }])] } })).toBeUndefined();
			expect(at({ workflowRunData: { A: [run([])], B: [run([{ via: 'B' }])] } })).toBeUndefined();
		});

		it('reads the same pass of a parent in the same loop, and the last pass of a parent that loops alone', () => {
			const sources = at({
				connectionsByDestination: { C: { main: [[edge('X'), edge('Y')]] } },
				nodesInCanvasOrder: ['X', 'Y', 'C'],
				// X loops with C; Y loops without C
				getAncestors: (name) => ({ X: ['X', 'C'], Y: ['Y'] })[name] ?? [],
				workflowRunData: {
					X: [run([{ x: 0 }]), run([{ x: 1 }]), run([{ x: 2 }])],
					Y: [run([{ y: 0 }]), run([{ y: 1 }])],
				},
				runIndex: 1,
			});

			expect(sources).toEqual([
				{ previousNode: 'X', previousNodeOutput: 0, previousNodeRun: 1 },
				{ previousNode: 'Y', previousNodeOutput: 0, previousNodeRun: 1 },
			]);
		});

		it('counts a pinned parent as live', () => {
			expect(
				at({
					workflowRunData: { A: [run([{ via: 'A' }])] },
					pinData: { B: [{ json: { via: 'B pinned' } }] },
				}),
			).toEqual([
				{ previousNode: 'A', previousNodeOutput: 0 },
				{ previousNode: 'B', previousNodeOutput: 0 },
			]);
		});
	});

	describe('removeForeignCredentialsFromWorkflow', () => {
		const ownedCredential = { id: 'cred-1', name: 'Mine' } as ICredentialsResponse;
		const gatewayCredential = { id: null, name: '', __aiGatewayManaged: true as const };

		it('keeps n8n credits credentials that have no stored id', () => {
			const workflow: WorkflowData = {
				nodes: [
					createTestNode({
						credentials: { openAiApi: gatewayCredential },
					}),
				],
				connections: {},
			};

			useWorkflowHelpers().removeForeignCredentialsFromWorkflow(workflow, [ownedCredential]);

			expect(workflow.nodes[0].credentials).toEqual({ openAiApi: gatewayCredential });
		});

		it('drops credentials the user cannot use', () => {
			const workflow: WorkflowData = {
				nodes: [
					createTestNode({
						credentials: {
							openAiApi: gatewayCredential,
							slackApi: { id: 'foreign', name: 'Someone else' },
						},
					}),
				],
				connections: {},
			};

			useWorkflowHelpers().removeForeignCredentialsFromWorkflow(workflow, [ownedCredential]);

			expect(workflow.nodes[0].credentials).toEqual({ openAiApi: gatewayCredential });
		});

		it('keeps owned credentials alongside n8n credits', () => {
			const workflow: WorkflowData = {
				nodes: [
					createTestNode({
						credentials: {
							openAiApi: gatewayCredential,
							slackApi: { id: ownedCredential.id, name: ownedCredential.name },
						},
					}),
				],
				connections: {},
			};

			useWorkflowHelpers().removeForeignCredentialsFromWorkflow(workflow, [ownedCredential]);

			expect(workflow.nodes[0].credentials).toEqual({
				openAiApi: gatewayCredential,
				slackApi: { id: ownedCredential.id, name: ownedCredential.name },
			});
		});
	});

	describe('getNodeTypes() - getByNameAndVersion', () => {
		let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;

		beforeEach(() => {
			nodeTypesStore = mockedStore(useNodeTypesStore);
			nodeTypesStore.getAllNodeTypes = vi.fn().mockImplementation(() => ({
				nodeTypes: {},
				init: async () => {},
				getByNameAndVersion: (nodeType: string, version?: number) => {
					const nodeTypeDescription =
						nodeTypesStore.getNodeType(nodeType, version) ??
						nodeTypesStore.communityNodeType(nodeType)?.nodeDescription ??
						null;
					if (nodeTypeDescription === null) {
						return undefined;
					}
					return { description: nodeTypeDescription };
				},
			}));
		});

		it('should return node type for core nodes', () => {
			const mockNodeType = mockNodeTypeDescription({
				name: 'n8n-nodes-base.httpRequest',
				displayName: 'HTTP Request',
			});

			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(mockNodeType);

			const nodeTypes = useWorkflowHelpers().getNodeTypes();
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-base.httpRequest', 1);

			expect(result).toBeDefined();
			expect(result?.description.name).toBe('n8n-nodes-base.httpRequest');
		});

		it('should fallback to community node type when core node not found', () => {
			const mockCommunityNodeDescription = mockNodeTypeDescription({
				name: 'n8n-nodes-test.test',
				displayName: 'Test Node',
			});

			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(null);

			nodeTypesStore.communityNodeType = vi.fn().mockReturnValue({
				name: 'n8n-nodes-test.test',
				packageName: 'n8n-nodes-test',
				checksum: 'test-checksum',
				npmVersion: '1.0.0',
				createdAt: '2024-01-01',
				updatedAt: '2024-01-01',
				numberOfStars: 0,
				numberOfDownloads: 0,
				authorGithubUrl: '',
				authorName: '',
				description: '',
				displayName: 'Test Node',
				isOfficialNode: false,
				nodeDescription: mockCommunityNodeDescription,
				isInstalled: false,
			});

			const nodeTypes = useWorkflowHelpers().getNodeTypes();
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-test.test');

			expect(result).toBeDefined();
			expect(result?.description.name).toBe('n8n-nodes-test.test');
		});

		it('should return undefined when node type is not found', () => {
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(null);

			nodeTypesStore.communityNodeType = vi.fn().mockReturnValue(undefined);

			const nodeTypes = useWorkflowHelpers().getNodeTypes();
			const result = nodeTypes.getByNameAndVersion('non-existent-node');

			expect(result).toBeUndefined();
		});

		it('should use community node description when available and core node is null', () => {
			const mockCommunityNodeDescription = mockNodeTypeDescription({
				name: 'n8n-nodes-community.customNode',
				displayName: 'Custom Community Node',
				inputs: ['main'],
				outputs: ['main'],
			});

			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(null);

			nodeTypesStore.communityNodeType = vi.fn().mockReturnValue({
				name: 'n8n-nodes-community.customNode',
				packageName: 'n8n-nodes-community',
				checksum: 'test-checksum',
				npmVersion: '1.0.0',
				createdAt: '2024-01-01',
				updatedAt: '2024-01-01',
				numberOfStars: 10,
				numberOfDownloads: 100,
				authorGithubUrl: '',
				authorName: '',
				description: '',
				displayName: 'Custom Community Node',
				isOfficialNode: false,
				nodeDescription: mockCommunityNodeDescription,
				isInstalled: true,
			});

			const nodeTypes = useWorkflowHelpers().getNodeTypes();
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-community.customNode');

			expect(result).toBeDefined();
			expect(result?.description.name).toBe('n8n-nodes-community.customNode');
			expect(result?.description.displayName).toBe('Custom Community Node');
		});
	});
});

describe(resolveParameter, () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	// If → A | B → C on engine v2: C ran once with A's item then B's item. The
	// item the pane selects in B must preview with B's data and B's origin.
	describe('a converged slot on engine v2', () => {
		const task = (
			items: INodeExecutionData[],
			source: ISourceData[],
			extra: Partial<ITaskData> = {},
		): ITaskData => ({
			startTime: 0,
			executionTime: 0,
			executionIndex: 0,
			source,
			data: { main: [items] },
			...extra,
		});
		const twoOutputs = (first: INodeExecutionData[], second: INodeExecutionData[]): ITaskData => ({
			startTime: 0,
			executionTime: 0,
			executionIndex: 0,
			source: [{ previousNode: 'Split Out', previousNodeOutput: 0 }],
			data: { main: [first, second] },
		});
		const runData: IRunData = {
			'Split Out': [task([{ json: { numbers: 1 } }, { json: { numbers: 2 } }], [])],
			If: [
				twoOutputs(
					[{ json: { numbers: 1 }, pairedItem: { item: 0 } }],
					[{ json: { numbers: 2 }, pairedItem: { item: 1 } }],
				),
			],
			A: [
				task(
					[{ json: { via: 'A' }, pairedItem: { item: 0 } }],
					[{ previousNode: 'If', previousNodeOutput: 0 }],
				),
			],
			B: [
				task(
					[{ json: { via: 'B' }, pairedItem: { item: 0 } }],
					[{ previousNode: 'If', previousNodeOutput: 1 }],
				),
			],
			C: [
				task(
					[
						{
							json: { via: 'A' },
							pairedItem: {
								item: 0,
								sourceOverwrite: { previousNode: 'A', previousNodeOutput: 0 },
							},
						},
						{
							json: { via: 'B' },
							pairedItem: {
								item: 0,
								sourceOverwrite: { previousNode: 'B', previousNodeOutput: 0 },
							},
						},
					],
					[{ previousNode: 'A', previousNodeOutput: 0 }],
					{},
				),
			],
		};
		const mainTo = (target: string) => ({
			main: [[{ node: target, type: 'main' as const, index: 0 }]],
		});
		const workflowData = createTestWorkflow({
			id: 'converged',
			nodes: [
				createTestNode({ name: 'Split Out', position: [440, 300] }),
				createTestNode({ name: 'If', position: [660, 300] }),
				createTestNode({ name: 'A', position: [880, 200] }),
				createTestNode({ name: 'B', position: [880, 400] }),
				createTestNode({ name: 'C', position: [1100, 300] }),
			],
			connections: {
				'Split Out': mainTo('If'),
				If: {
					main: [[{ node: 'A', type: 'main', index: 0 }], [{ node: 'B', type: 'main', index: 0 }]],
				},
				B: mainTo('C'),
				A: mainTo('C'),
			},
			settings: { engineType: 'v2' },
		});
		const fields = {
			via: '={{ $json.via }}',
			origin: "={{ $('Split Out').item.json.numbers }}",
			prevNode: '={{ $prevNode.name }}',
		};

		async function previewOf(inputNodeName: string | undefined) {
			const documentId = createWorkflowDocumentId(workflowData.id);
			useWorkflowDocumentStore(documentId).hydrate(workflowData);
			useWorkflowExecutionStateStore(documentId).setWorkflowExecutionData({
				id: 'exec-1',
				workflowData,
				mode: 'manual',
				status: 'success',
				finished: true,
				startedAt: new Date(),
				data: { resultData: { runData } },
			} as unknown as IExecutionResponse);
			return await resolveParameter(fields, documentId, {
				contextNodeName: 'C',
				inputNodeName,
				inputRunIndex: inputNodeName === undefined ? undefined : 0,
				inputBranchIndex: inputNodeName === undefined ? undefined : 0,
			});
		}

		it("previews B's item with B's data and origin when B is the selected input", async () => {
			expect(await previewOf('B')).toEqual({ via: 'B', origin: 2, prevNode: 'A' });
		});

		it("previews A's item when A is the selected input, and by default", async () => {
			expect(await previewOf('A')).toEqual({ via: 'A', origin: 1, prevNode: 'A' });
			expect(await previewOf(undefined)).toEqual({ via: 'A', origin: 1, prevNode: 'A' });
		});
	});

	describe('with local resolve context', () => {
		it('should resolve parameter without execution data', async () => {
			const workflowData = createTestWorkflow({
				nodes: [createTestNode({ name: 'n0' })],
			});
			const workflowDocumentStore = useWorkflowDocumentStore(
				createWorkflowDocumentId(workflowData.id),
			);
			workflowDocumentStore.hydrate(workflowData);
			const result = await resolveParameter(
				{
					f0: '={{ 2 + 2 }}',
					f2: '={{ String($exotic).toUpperCase() }}',
				},
				workflowDocumentStore.documentId,
				{
					localResolve: true,
					additionalKeys: {
						$exotic: true,
					},
					nodeName: 'n0',
				},
			);

			expect(result).toEqual({ f0: 4, f2: 'TRUE' });
		});

		it('should include $tool in additionalKeys for hitl tool node types', async () => {
			const toolNodeType = 'n8n-nodes-base.someHitlTool';
			const workflowData = createTestWorkflow({
				nodes: [createTestNode({ name: 'toolNode', type: toolNodeType })],
			});
			const workflowDocumentStore = useWorkflowDocumentStore(
				createWorkflowDocumentId(workflowData.id),
			);
			workflowDocumentStore.hydrate(workflowData);
			const result = await resolveParameter(
				{
					toolName: '={{ $tool.name }}',
					toolParams: '={{ $tool.parameters }}',
				},
				workflowDocumentStore.documentId,
				{
					localResolve: true,
					nodeName: 'toolNode',
					additionalKeys: {},
				},
			);

			expect(result?.toolName).toBeDefined();
			expect(result?.toolParams).toBeDefined();
		});

		it('should not include $tool in additionalKeys for non-tool node types', async () => {
			const workflowData = createTestWorkflow({
				nodes: [createTestNode({ name: 'regularNode', type: SET_NODE_TYPE })],
			});
			const workflowDocumentStore = useWorkflowDocumentStore(
				createWorkflowDocumentId(workflowData.id),
			);
			workflowDocumentStore.hydrate(workflowData);
			const result = await resolveParameter(
				{
					toolCheck: '={{ $tool }}',
				},
				workflowDocumentStore.documentId,
				{
					localResolve: true,
					nodeName: 'regularNode',
					additionalKeys: {},
				},
			);

			expect(result?.toolCheck).toBeUndefined();
		});

		it('should resolve $tool.name expression for tool nodes', async () => {
			const toolNodeType = 'n8n-nodes-base.someHitlTool';
			const workflowData = createTestWorkflow({
				nodes: [createTestNode({ name: 'hitlTool', type: toolNodeType })],
			});
			const workflowDocumentStore = useWorkflowDocumentStore(
				createWorkflowDocumentId(workflowData.id),
			);
			workflowDocumentStore.hydrate(workflowData);

			const result = await resolveParameter(
				{
					message: '={{ "The agent wants to call " + $tool.name }}',
				},
				workflowDocumentStore.documentId,
				{
					localResolve: true,
					nodeName: 'hitlTool',
					additionalKeys: {},
				},
			);

			expect(result?.message).toContain('The agent wants to call');
		});

		it('should resolve $tool.parameters expression for hitl tool nodes', async () => {
			const toolNodeType = 'n8n-nodes-base.someHitlTool';
			const workflowData = createTestWorkflow({
				nodes: [createTestNode({ name: 'someTool', type: toolNodeType })],
			});
			const workflowDocumentStore = useWorkflowDocumentStore(
				createWorkflowDocumentId(workflowData.id),
			);
			workflowDocumentStore.hydrate(workflowData);

			const result = await resolveParameter(
				{
					params: '={{ $tool.parameters }}',
				},
				workflowDocumentStore.documentId,
				{
					localResolve: true,
					nodeName: 'someTool',
					additionalKeys: {},
				},
			);

			expect(result?.params).toBeDefined();
		});
	});

	describe('bare identifier resolution', () => {
		const resolveExpression = async (
			expression: string,
			additionalKeys: Record<string, string> = {},
		) => {
			const workflowData = createTestWorkflow({
				nodes: [createTestNode({ name: 'n0' })],
			});
			const workflowDocumentStore = useWorkflowDocumentStore(
				createWorkflowDocumentId(workflowData.id),
			);
			workflowDocumentStore.hydrate(workflowData);

			const result = await resolveParameter(
				{ value: expression },
				workflowDocumentStore.documentId,
				{
					localResolve: true,
					additionalKeys,
					nodeName: 'n0',
				},
			);

			return result?.value;
		};

		// Each name is a real jsdom global, so resolving against the realm instead of the data
		// context would surface it.
		it.each([
			[
				'a let binding in a nested block',
				'crypto',
				"(() => { { let crypto = 'block scoped'; } return crypto; })()",
			],
			[
				'a function declaration in a block',
				'performance',
				"(() => { { function performance() { return 'block scoped'; } } return performance; })()",
			],
			[
				'a generator declaration in a block',
				'localStorage',
				'(() => { { function* localStorage() {} } return localStorage; })()',
			],
			[
				'an async function declaration in a block',
				'navigator',
				'(() => { { async function navigator() {} } return navigator; })()',
			],
			[
				'a let binding enclosing a block with a function declaration of the same name',
				'history',
				"(() => { { let history = 'outer block'; { function history() {} } } return history; })()",
			],
			[
				'a lexical for-head binding enclosing the loop body',
				'screen',
				'(() => { for (let screen = 0; screen < 1; screen++) { let step = screen; } return screen; })()',
			],
		])(
			'should read %s from the data context once out of its declaring block',
			async (_shape, name, body) => {
				const expression = `={{ ${body} }}`;

				await expect(resolveExpression(expression, { [name]: 'from data context' })).resolves.toBe(
					'from data context',
				);

				await expect(resolveExpression(expression)).resolves.toBeUndefined();
			},
		);

		it('should keep a function declared at function-body level callable in that body', async () => {
			const result = await resolveExpression(
				"={{ (() => { function location() { return 'local function'; } return location(); })() }}",
				{ location: 'from data context' },
			);

			expect(result).toBe('local function');
		});
	});
});

describe('resolveRequiredParameters', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	const createParameter = (loadOptionsDependsOn: string[]): INodeProperties => ({
		displayName: 'Fallback Output',
		name: 'fallbackOutput',
		type: 'options',
		default: 'none',
		typeOptions: { loadOptionsDependsOn },
	});

	const createResolveContext = () => {
		const workflowData = createTestWorkflow({
			nodes: [createTestNode({ name: 'Switch' })],
		});
		const workflowDocumentStore = useWorkflowDocumentStore(
			createWorkflowDocumentId(workflowData.id),
		);
		workflowDocumentStore.hydrate(workflowData);

		return {
			workflowDocumentId: workflowDocumentStore.documentId,
			opts: {
				localResolve: true as const,
				nodeName: 'Switch',
				additionalKeys: {},
			},
		};
	};

	it('should preserve structure and resolve available leaves when an optional expression fails', async () => {
		const { workflowDocumentId, opts } = createResolveContext();

		const result = await resolveRequiredParameters(
			createParameter(['rules.values']),
			{
				rules: {
					values: [
						{
							conditions: {
								leftValue: '={{ $json.missing.toUpperCase() }}',
								rightValue: '={{ 2 + 2 }}',
							},
							outputKey: 'Matched',
						},
					],
				},
			},
			workflowDocumentId,
			opts,
		);

		expect(result).toEqual({
			rules: {
				values: [
					{
						conditions: { leftValue: null, rightValue: 4 },
						outputKey: 'Matched',
					},
				],
			},
		});
	});

	it('should reject when a required parameter cannot be resolved', async () => {
		const { workflowDocumentId, opts } = createResolveContext();

		await expect(
			resolveRequiredParameters(
				createParameter(['rules']),
				{ rules: '={{ $json.missing.toUpperCase() }}' },
				workflowDocumentId,
				opts,
			),
		).rejects.toThrow();
	});
});
