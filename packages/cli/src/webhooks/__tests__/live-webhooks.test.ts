import type { ModuleName, ModuleRegistry } from '@n8n/backend-common';
import { mockLogger } from '@n8n/backend-test-utils';
import type { ExpressionEngineConfig, WorkflowsConfig } from '@n8n/config';
import type { WebhookEntity, WorkflowEntity, WorkflowHistory, WorkflowRepository } from '@n8n/db';
import type { Response } from 'express';
import type {
	IConnections,
	IHttpRequestMethods,
	INode,
	INodeParameters,
	INodeProperties,
	INodeType,
	IWebhookData,
	IWebhookDescription,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import {
	fromFunction,
	fromParameter,
	WEBHOOK_NODE_TYPE,
	webhookDescriptionFields,
	WorkflowExpression,
} from 'n8n-workflow';
import type { Mock, MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { WebhookNotFoundError } from '@/errors/response-errors/webhook-not-found.error';
import type { NodeTypes } from '@/node-types';
import { LiveWebhooks } from '@/webhooks/live-webhooks';
import * as WebhookHelpers from '@/webhooks/webhook-helpers';
import type { WebhookService } from '@/webhooks/webhook.service';
import type { WebhookRequest } from '@/webhooks/webhook.types';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import {
	type WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import type { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import type { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

vi.mock('@/webhooks/webhook-helpers');
vi.mock('@/workflow-execute-additional-data');

const WORKFLOW_ID = 'workflow-1';
const NODE_NAME = 'Webhook';
const WEBHOOK_PATH = 'test-webhook';

describe('LiveWebhooks', () => {
	const workflowRepository = mock<WorkflowRepository>();
	const webhookService = mock<WebhookService>();
	const nodeTypes = mock<NodeTypes>();
	const workflowStaticDataService = mock<WorkflowStaticDataService>();
	const workflowsConfig = mock<WorkflowsConfig>({ useWorkflowPublicationService: false });
	const workflowPublishedDataService = mock<WorkflowPublishedDataService>();
	const expressionEngineConfig = mock<ExpressionEngineConfig>({
		allowWebhookIsolateSkip: true,
	});
	const workflowPublisherService = mock<WorkflowPublisherService>();
	const eligibleModules: ModuleName[] = [];
	const moduleRegistry = mock<ModuleRegistry>({ eligibleModules });

	let liveWebhooks: LiveWebhooks;

	beforeEach(() => {
		vi.clearAllMocks();
		// `clearAllMocks` resets call history, not properties set on a mock
		expressionEngineConfig.allowWebhookIsolateSkip = true;
		eligibleModules.length = 0;
		liveWebhooks = new LiveWebhooks(
			mockLogger(),
			nodeTypes,
			webhookService,
			workflowRepository,
			workflowStaticDataService,
			workflowsConfig,
			workflowPublishedDataService,
			expressionEngineConfig,
			workflowPublisherService,
			new WorkflowVersionedSettingsService(moduleRegistry),
		);

		// Mock WorkflowExecuteAdditionalData.getBase to avoid DI issues
		(WorkflowExecuteAdditionalData.getBase as Mock).mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);
	});

	/**
	 * Wires up the standard `executeWebhook` mock setup (`findWebhook`,
	 * `getWebhookMethods`, `get`, `getByNameAndVersion`, `getNodeWebhooks`,
	 * and the `WebhookHelpers.executeWebhook` shim that drives the callback).
	 *
	 * Callers supply the `workflowEntity` for the case they're exercising and
	 * optionally an `onExecuteWebhook` hook to capture what the shim sees.
	 */
	function setupExecuteWebhookMocks(
		workflowEntity: WorkflowEntity,
		{
			httpMethod = 'GET',
			onExecuteWebhook,
		}: {
			httpMethod?: IHttpRequestMethods;
			onExecuteWebhook?: (args: {
				workflow: Workflow;
				webhookData: IWebhookData;
				workflowData: IWorkflowBase;
			}) => void;
		} = {},
	): WebhookRequest {
		const webhookEntity = mock<WebhookEntity>({
			workflowId: WORKFLOW_ID,
			node: NODE_NAME,
			webhookPath: WEBHOOK_PATH,
			method: httpMethod,
			isDynamic: false,
		});

		const webhookNodeType = mock<INodeType>({
			description: { name: NODE_NAME, properties: [] },
			webhook: vi.fn(),
		});

		const webhookData = mock<IWebhookData>({
			httpMethod,
			path: WEBHOOK_PATH,
			node: NODE_NAME,
			webhookDescription: { nodeType: undefined } as never,
			workflowId: WORKFLOW_ID,
		});

		webhookService.findWebhook.mockResolvedValue(webhookEntity);
		webhookService.getWebhookMethods.mockResolvedValue([httpMethod]);
		workflowRepository.get.mockResolvedValue(workflowEntity);
		nodeTypes.getByNameAndVersion.mockReturnValue(webhookNodeType);
		webhookService.getNodeWebhooks.mockImplementation((_, node) =>
			node.name === NODE_NAME ? [webhookData] : [],
		);

		(WebhookHelpers.executeWebhook as Mock).mockImplementation(
			// eslint-disable-next-line @typescript-eslint/require-await
			async (
				workflow: Workflow,
				wd: IWebhookData,
				workflowData: IWorkflowBase,
				...args: unknown[]
			) => {
				onExecuteWebhook?.({ workflow, webhookData: wd, workflowData });
				const webhookCallback = args[args.length - 1] as (
					error: Error | null,
					data: object,
				) => void;
				void webhookCallback(null, {});
			},
		);

		return mock<WebhookRequest>({
			method: httpMethod,
			params: { path: WEBHOOK_PATH },
		});
	}

	describe('executeWebhook', () => {
		it('should use active version nodes when executing webhook', async () => {
			const httpMethod: IHttpRequestMethods = 'GET';

			const createWebhookNode = (id: string, position: [number, number]): INode => ({
				id,
				name: NODE_NAME,
				type: 'n8n-nodes-base.webhook',
				typeVersion: 1,
				position,
				parameters: { path: WEBHOOK_PATH, httpMethod },
			});

			const draftNodes = [createWebhookNode('webhook-node-draft', [0, 0])];
			const activeNodes = [createWebhookNode('webhook-node-active', [100, 200])];

			const activeVersion = mock<WorkflowHistory>({
				versionId: 'v1',
				workflowId: WORKFLOW_ID,
				nodes: activeNodes,
				connections: {},
				authors: 'test-user',
				createdAt: new Date(),
				updatedAt: new Date(),
			});

			const workflowEntity = mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				name: 'Test Workflow',
				active: true,
				activeVersionId: activeVersion.versionId,
				nodes: draftNodes,
				connections: {},
				staticData: {},
				activeVersion,
				shared: [{ role: 'workflow:owner', project: { id: 'project-1', projectRelations: [] } }],
			});

			let capturedNodes: INode[] = [];
			const request = setupExecuteWebhookMocks(workflowEntity, {
				httpMethod,
				onExecuteWebhook: ({ workflow }) => {
					capturedNodes = Object.values(workflow.nodes);
				},
			});

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(capturedNodes[0].id).toBe('webhook-node-active');
			// The allowed-methods lookup is reserved for 404 responses
			expect(webhookService.getWebhookMethods).not.toHaveBeenCalled();
		});

		/** Minimal published workflow the webhook path can actually execute. */
		function publishedWorkflowEntity() {
			const nodes: INode[] = [
				{
					id: 'webhook-node',
					name: NODE_NAME,
					type: 'n8n-nodes-base.webhook',
					typeVersion: 1,
					position: [0, 0],
					parameters: { path: WEBHOOK_PATH, httpMethod: 'GET' },
				},
			];
			return mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'v1',
				nodes,
				connections: {},
				staticData: {},
				activeVersion: mock<WorkflowHistory>({
					versionId: 'v1',
					workflowId: WORKFLOW_ID,
					nodes,
					connections: {},
				}),
				shared: [{ role: 'workflow:owner', project: { id: 'project-1', projectRelations: [] } }],
			});
		}

		describe('engine of the run', () => {
			const runEngine = async () => {
				const workflowEntity = publishedWorkflowEntity();
				workflowEntity.settings = { engineType: 'v2' };
				workflowEntity.activeVersion!.settings = { engineType: 'v1' };

				const engines: Array<string | undefined> = [];
				const request = setupExecuteWebhookMocks(workflowEntity, {
					onExecuteWebhook: ({ workflow, workflowData }) => {
						engines.push(workflowData.settings?.engineType, workflow.settings.engineType);
					},
				});
				await liveWebhooks.executeWebhook(request, mock<Response>());
				return engines;
			};

			it('runs the engine of the published version with the engine-v2 module', async () => {
				eligibleModules.push('engine-v2');

				expect(await runEngine()).toEqual(['v1', 'v1']);
			});

			it('runs the draft engine without the engine-v2 module, as before', async () => {
				expect(await runEngine()).toEqual(['v2', 'v2']);
			});
		});

		// A production webhook is fired by a third party, so the run is attributed
		// to whoever published the workflow.
		it('passes the publishing user into the execution context', async () => {
			workflowPublisherService.findPublisherUserId.mockResolvedValue('publisher-1');

			const workflowEntity = publishedWorkflowEntity();
			const request = setupExecuteWebhookMocks(workflowEntity);

			await liveWebhooks.executeWebhook(request, mock<Response>());

			// The version comes from the workflow the webhook path already loaded,
			// so this costs no extra query.
			expect(workflowPublisherService.findPublisherUserId).toHaveBeenCalledWith(WORKFLOW_ID, 'v1');
			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith(
				expect.objectContaining({ userId: 'publisher-1' }),
			);
		});

		describe('stale webhook routes', () => {
			beforeEach(() => {
				workflowsConfig.useWorkflowPublicationService = true;
			});

			afterEach(() => {
				workflowsConfig.useWorkflowPublicationService = false;
			});

			function route(node: string, workflowId = WORKFLOW_ID) {
				return mock<WebhookEntity>({
					workflowId,
					node,
					webhookPath: WEBHOOK_PATH,
					method: 'GET',
					isDynamic: false,
				});
			}

			function setupPublishedRequest() {
				const workflow = publishedWorkflowEntity();
				const executed: string[] = [];
				const request = setupExecuteWebhookMocks(workflow, {
					onExecuteWebhook: ({ webhookData }) => executed.push(webhookData.node),
				});
				workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue({
					workflow,
					publishedVersion: workflow.activeVersion!,
				});
				webhookService.findStaticWebhookInDb.mockResolvedValue(route(NODE_NAME));
				return { request, executed, node: workflow.activeVersion!.nodes[0] };
			}

			function dynamicRoute(node = NODE_NAME, webhookPath = 'users/:id') {
				return mock<WebhookEntity>({
					workflowId: WORKFLOW_ID,
					node,
					webhookPath,
					webhookId: 'original',
					method: 'GET',
					isDynamic: true,
				});
			}

			function setupDynamicRequest(webhookId = 'original', path = 'users/:id') {
				const { request, executed, node } = setupPublishedRequest();
				node.webhookId = webhookId;
				request.params.path = 'original/users/42/';
				webhookService.findWebhook.mockResolvedValue(dynamicRoute(NODE_NAME, path));
				webhookService.getNodeWebhooks.mockReturnValue([
					mock<IWebhookData>({ node: NODE_NAME, path, webhookId, httpMethod: 'GET' }),
				]);
				return { request, executed };
			}

			it('serves a matching dynamic route with one lookup', async () => {
				const { request, executed } = setupDynamicRequest();

				await liveWebhooks.executeWebhook(request, mock<Response>());

				expect(executed).toEqual(['Webhook']);
				expect(request.params).toEqual({ id: '42' });
				expect(webhookService.findWebhook).toHaveBeenCalledExactlyOnceWith(
					'GET',
					'original/users/42',
				);
				expect(workflowPublishedDataService.getPublishedWorkflowData).toHaveBeenCalledTimes(1);
			});

			it('rejects a previous webhook ID even when the node name and template are unchanged', async () => {
				const { request, executed } = setupDynamicRequest('replacement');
				webhookService.findWebhook.mockResolvedValueOnce(dynamicRoute()).mockResolvedValue(null);

				await expect(liveWebhooks.executeWebhook(request, mock<Response>())).rejects.toBeInstanceOf(
					WebhookNotFoundError,
				);

				expect(executed).toEqual([]);
				expect(webhookService.findWebhook).toHaveBeenCalledTimes(2);
			});

			it('resolves a renamed dynamic node with the original request URL', async () => {
				const { request, executed } = setupDynamicRequest();
				webhookService.findWebhook.mockResolvedValueOnce(dynamicRoute('Previous node'));

				await liveWebhooks.executeWebhook(request, mock<Response>());

				expect(executed).toEqual(['Webhook']);
				expect(request.params).toEqual({ id: '42' });
				expect(webhookService.findWebhook).toHaveBeenNthCalledWith(2, 'GET', 'original/users/42');
				expect(workflowPublishedDataService.getPublishedWorkflowData).toHaveBeenCalledTimes(1);
			});

			it('uses the replacement template for request parameters without evaluating the node twice', async () => {
				const { request, executed } = setupDynamicRequest('original', 'users/:userId');
				webhookService.findWebhook.mockResolvedValueOnce(dynamicRoute());

				await liveWebhooks.executeWebhook(request, mock<Response>());

				expect(executed).toEqual(['Webhook']);
				expect(request.params).toEqual({ userId: '42' });
				expect(webhookService.getNodeWebhooks).toHaveBeenCalledTimes(1);
			});

			it('executes the renamed node once when the cache still names the previous node', async () => {
				const { request, executed } = setupPublishedRequest();
				const stale = route('Old name');
				webhookService.findWebhook.mockResolvedValueOnce(stale);

				await liveWebhooks.executeWebhook(request, mock<Response>());

				expect(executed).toEqual(['Webhook']);
				expect(workflowPublishedDataService.getPublishedWorkflowData).toHaveBeenCalledTimes(1);
				expect(webhookService.invalidateWebhookCache).toHaveBeenCalledWith([stale]);
			});

			it('does not send an in-flight request to another workflow', async () => {
				const { request, executed } = setupPublishedRequest();
				webhookService.findWebhook.mockResolvedValueOnce(route('Previous node'));
				webhookService.findStaticWebhookInDb.mockResolvedValueOnce(
					route(NODE_NAME, 'different-workflow'),
				);

				await expect(liveWebhooks.executeWebhook(request, mock<Response>())).rejects.toBeInstanceOf(
					WebhookNotFoundError,
				);

				expect(executed).toEqual([]);
			});

			it('evicts the route if the workflow is no longer published', async () => {
				const { request, executed } = setupPublishedRequest();
				workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValueOnce(null);

				await expect(liveWebhooks.executeWebhook(request, mock<Response>())).rejects.toBeInstanceOf(
					WebhookNotFoundError,
				);

				expect(executed).toEqual([]);
				expect(webhookService.invalidateWebhookCache).toHaveBeenCalledWith([
					expect.objectContaining({ webhookPath: WEBHOOK_PATH, method: 'GET' }),
				]);
			});

			it.each([
				{ path: 'changed', httpMethod: 'GET' },
				{ path: WEBHOOK_PATH, httpMethod: 'POST' },
			] as const)('returns 404 if the node now serves $httpMethod $path', async (description) => {
				const { request, executed } = setupPublishedRequest();
				webhookService.getNodeWebhooks.mockReturnValue([
					mock<IWebhookData>({ ...description, node: NODE_NAME }),
				]);

				await expect(liveWebhooks.executeWebhook(request, mock<Response>())).rejects.toBeInstanceOf(
					WebhookNotFoundError,
				);

				expect(executed).toEqual([]);
				expect(webhookService.getNodeWebhooks).toHaveBeenCalledTimes(1);
			});
		});

		// Publication writes `workflow.activeVersionId` first and swaps the published
		// version after, so mid-publication the row names a version whose nodes are
		// not the ones this request runs.
		it('attributes the run to the publisher of the version it runs, not the row pointer', async () => {
			workflowPublisherService.findPublisherUserId.mockResolvedValue('publisher-of-running');

			const workflowEntity = publishedWorkflowEntity();
			// The row already points at the version being published.
			workflowEntity.activeVersionId = 'version-publishing';
			const publishedVersion = mock<WorkflowHistory>({
				versionId: 'version-running',
				workflowId: WORKFLOW_ID,
				nodes: workflowEntity.activeVersion!.nodes,
				connections: {},
			});
			const request = setupExecuteWebhookMocks(workflowEntity);
			// After the helper, which seeds this mock from the entity's active version.
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue({
				workflow: workflowEntity,
				publishedVersion,
			});
			// Only the publication path can hold a row pointer and a published
			// version that disagree; the old path resolves one from the other.
			Object.assign(workflowsConfig, { useWorkflowPublicationService: true });

			try {
				await liveWebhooks.executeWebhook(request, mock<Response>());
			} finally {
				Object.assign(workflowsConfig, { useWorkflowPublicationService: false });
			}

			expect(workflowPublisherService.findPublisherUserId).toHaveBeenCalledWith(
				WORKFLOW_ID,
				'version-running',
			);
			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith(
				expect.objectContaining({ userId: 'publisher-of-running' }),
			);
		});

		it('leaves the context without a user when nobody published the workflow', async () => {
			workflowPublisherService.findPublisherUserId.mockResolvedValue(undefined);

			const workflowEntity = publishedWorkflowEntity();
			const request = setupExecuteWebhookMocks(workflowEntity);

			await liveWebhooks.executeWebhook(request, mock<Response>());

			// Asserted as well as the empty context, so this still fails if the path
			// ever stops asking and hardcodes an unattributed run.
			expect(workflowPublisherService.findPublisherUserId).toHaveBeenCalledWith(WORKFLOW_ID, 'v1');
			expect(WorkflowExecuteAdditionalData.getBase).toHaveBeenCalledWith(
				expect.objectContaining({ userId: undefined }),
			);
		});

		it('should look up allowed methods and include them in the 404 when no webhook is registered', async () => {
			webhookService.findWebhook.mockResolvedValue(null);
			webhookService.getWebhookMethods.mockResolvedValue(['POST', 'PUT']);

			const request = mock<WebhookRequest>({
				method: 'GET',
				params: { path: WEBHOOK_PATH },
			});

			const error: unknown = await liveWebhooks
				.executeWebhook(request, mock<Response>())
				.then(() => null)
				.catch((e: unknown) => e);

			expect(error).toBeInstanceOf(WebhookNotFoundError);
			expect((error as WebhookNotFoundError).message).toBe(
				'This webhook is not registered for GET requests. Did you mean to make a POST or PUT request?',
			);
			expect(webhookService.getWebhookMethods).toHaveBeenCalledWith(WEBHOOK_PATH);
		});

		it('should pass the active content and revision to executeWebhook', async () => {
			const httpMethod: IHttpRequestMethods = 'POST';

			const createWebhookNode = (id: string, name: string): INode => ({
				id,
				name,
				type: 'n8n-nodes-base.webhook',
				typeVersion: 1,
				position: [0, 0],
				parameters: { path: WEBHOOK_PATH, httpMethod },
			});

			const createSetNode = (id: string, name: string, value: string): INode => ({
				id,
				name,
				type: 'n8n-nodes-base.set',
				typeVersion: 1,
				position: [200, 0],
				parameters: {
					assignments: {
						assignments: [{ name: 'version', value, type: 'string' }],
					},
				},
			});

			// Draft version has different nodes than active version
			const draftNodes = [
				createWebhookNode('webhook-node-draft', 'Webhook'),
				createSetNode('set-node-draft', 'Set Draft', 'draft-version'),
			];
			const draftConnections: IConnections = {
				Webhook: { main: [[{ node: 'Set Draft', type: 'main' as const, index: 0 }]] },
			};

			// Active version nodes
			const activeNodes = [
				createWebhookNode('webhook-node-active', 'Webhook'),
				createSetNode('set-node-active', 'Set Active', 'published-version'),
			];
			const activeConnections: IConnections = {
				Webhook: { main: [[{ node: 'Set Active', type: 'main' as const, index: 0 }]] },
			};

			const activeVersion = mock<WorkflowHistory>({
				versionId: 'v1',
				workflowId: WORKFLOW_ID,
				nodes: activeNodes,
				connections: activeConnections,
				authors: 'test-user',
				createdAt: new Date(),
				updatedAt: new Date(),
			});

			const workflowEntity = mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'v1',
				nodes: draftNodes,
				connections: draftConnections,
				versionId: 'v-draft',
				staticData: {},
				activeVersion,
				shared: [{ role: 'workflow:owner', project: { id: 'project-1', projectRelations: [] } }],
			});

			let capturedWorkflowData: IWorkflowBase | undefined;
			const request = setupExecuteWebhookMocks(workflowEntity, {
				httpMethod,
				onExecuteWebhook: ({ workflowData }) => {
					capturedWorkflowData = workflowData;
				},
			});

			await liveWebhooks.executeWebhook(request, mock<Response>());

			// Verify that workflowData passed to executeWebhook has activeVersion nodes/connections
			expect(capturedWorkflowData?.nodes).toHaveLength(2);
			expect(capturedWorkflowData!.nodes[0].id).toBe('webhook-node-active');
			expect(capturedWorkflowData!.nodes[1].id).toBe('set-node-active');
			expect(capturedWorkflowData!.connections).toEqual(activeConnections);
			expect(capturedWorkflowData!.versionId).toBe(activeVersion.versionId);
			expect(workflowEntity.versionId).toBe('v-draft');

			// Verify it does NOT have draft nodes
			expect(capturedWorkflowData!.nodes[0].id).not.toBe('webhook-node-draft');
			expect(capturedWorkflowData!.nodes[1].id).not.toBe('set-node-draft');
		});

		it('rejects (does not hang) when executeWebhook throws before invoking the callback', async () => {
			const webhookNode: INode = {
				id: 'webhook-node',
				name: NODE_NAME,
				type: 'n8n-nodes-base.webhook',
				typeVersion: 1,
				position: [0, 0],
				parameters: { path: WEBHOOK_PATH, httpMethod: 'GET' },
			};

			const activeVersion = mock<WorkflowHistory>({
				versionId: 'v1',
				workflowId: WORKFLOW_ID,
				nodes: [webhookNode],
				connections: {},
			});

			const workflowEntity = mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				name: 'Test Workflow',
				active: true,
				activeVersionId: activeVersion.versionId,
				nodes: [webhookNode],
				connections: {},
				staticData: {},
				activeVersion,
				shared: [{ role: 'workflow:owner', project: { id: 'project-1', projectRelations: [] } }],
			});

			const request = setupExecuteWebhookMocks(workflowEntity);
			const preCallbackError = new Error('response option expression failed');
			(WebhookHelpers.executeWebhook as Mock).mockRejectedValue(preCallbackError);

			await expect(liveWebhooks.executeWebhook(request, mock<Response>())).rejects.toBe(
				preCallbackError,
			);
		});
	});

	describe('executeWebhook (with publication service)', () => {
		beforeEach(() => {
			Object.assign(workflowsConfig, { useWorkflowPublicationService: true });
		});

		afterEach(() => {
			Object.assign(workflowsConfig, { useWorkflowPublicationService: false });
		});

		it('should use the published content and revision when executing webhook', async () => {
			const activeNodes: INode[] = [
				{
					id: 'webhook-node-active',
					name: NODE_NAME,
					type: 'n8n-nodes-base.webhook',
					typeVersion: 1,
					position: [100, 200],
					parameters: { path: WEBHOOK_PATH, httpMethod: 'GET' },
				},
			];

			const workflowEntity = mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'v1',
				isArchived: false,
				versionId: 'v-draft',
				staticData: {},
				shared: [{ role: 'workflow:owner', project: { id: 'project-1', projectRelations: [] } }],
			});

			const publishedVersion = mock<WorkflowHistory>({
				versionId: 'v1',
				workflowId: WORKFLOW_ID,
				nodes: activeNodes,
				connections: {},
			});
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue({
				workflow: workflowEntity,
				publishedVersion,
			});

			let capturedNodes: INode[] = [];
			let capturedVersionId: string | undefined;
			const request = setupExecuteWebhookMocks(workflowEntity, {
				onExecuteWebhook: ({ workflow, workflowData }) => {
					capturedNodes = Object.values(workflow.nodes);
					capturedVersionId = workflowData.versionId;
				},
			});

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(capturedNodes[0].id).toBe('webhook-node-active');
			expect(capturedVersionId).toBe(publishedVersion.versionId);
			expect(workflowEntity.versionId).toBe('v-draft');
		});
	});

	describe('findAccessControlOptions', () => {
		const httpMethod: IHttpRequestMethods = 'GET';

		const buildWebhookNode = (id: string, allowedOrigins: string): INode => ({
			id,
			name: NODE_NAME,
			type: 'n8n-nodes-base.webhook',
			typeVersion: 1,
			position: [0, 0],
			parameters: {
				path: WEBHOOK_PATH,
				httpMethod,
				options: { allowedOrigins },
			},
		});

		const setupFindAccessControlMocks = (workflowEntity: WorkflowEntity | null) => {
			const webhookEntity = mock<WebhookEntity>({
				workflowId: WORKFLOW_ID,
				node: NODE_NAME,
				webhookPath: WEBHOOK_PATH,
				method: httpMethod,
				isDynamic: false,
			});

			webhookService.findWebhook.mockResolvedValue(webhookEntity);
			webhookService.getWebhookMethods.mockResolvedValue([httpMethod]);
			workflowRepository.findOne.mockResolvedValue(workflowEntity);
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mock<INodeType>({
					description: { name: NODE_NAME, properties: [] },
					webhook: vi.fn(),
				}),
			);
		};

		it('returns access control options from the active version, not the draft', async () => {
			const draftOrigin = 'https://draft.example.com';
			const activeOrigin = 'https://active.example.com';

			const workflowEntity = {
				id: WORKFLOW_ID,
				activeVersionId: 'v1',
				nodes: [buildWebhookNode('webhook-node-draft', draftOrigin)],
				activeVersion: {
					versionId: 'v1',
					workflowId: WORKFLOW_ID,
					nodes: [buildWebhookNode('webhook-node-active', activeOrigin)],
					connections: {},
				},
			} as unknown as WorkflowEntity;

			setupFindAccessControlMocks(workflowEntity);

			const result = await liveWebhooks.findAccessControlOptions(WEBHOOK_PATH, httpMethod);

			expect(result).toEqual({ allowedOrigins: activeOrigin });
			expect(workflowRepository.findOne).toHaveBeenCalledWith(
				expect.objectContaining({ relations: { activeVersion: true } }),
			);
		});

		it('uses the published origin while publication is pending', async () => {
			const workflow = mock<WorkflowEntity>({
				id: WORKFLOW_ID,
				activeVersion: mock<WorkflowHistory>({
					nodes: [buildWebhookNode('pending', 'https://pending.example.com')],
				}),
			});
			setupFindAccessControlMocks(workflow);
			workflowPublishedDataService.getPublishedWorkflowData.mockResolvedValue({
				workflow,
				publishedVersion: mock<WorkflowHistory>({
					nodes: [buildWebhookNode('published', 'https://published.example.com')],
				}),
			});
			workflowsConfig.useWorkflowPublicationService = true;
			try {
				const options = await liveWebhooks.findAccessControlOptions(WEBHOOK_PATH, httpMethod);
				expect(options.allowedOrigins).toBe('https://published.example.com');
			} finally {
				workflowsConfig.useWorkflowPublicationService = false;
			}
		});

		it('returns undefined when the workflow has no active version', async () => {
			const workflowEntity = {
				id: WORKFLOW_ID,
				activeVersionId: null,
				nodes: [buildWebhookNode('webhook-node-draft', 'https://draft.example.com')],
				activeVersion: null,
			} as unknown as WorkflowEntity;

			setupFindAccessControlMocks(workflowEntity);

			const result = await liveWebhooks.findAccessControlOptions(WEBHOOK_PATH, httpMethod);

			expect(result).toBeUndefined();
		});
	});

	describe('route family scoping', () => {
		const workflowId = 'workflow-1';
		const nodeName = 'Trigger';
		const webhookPath = 'my-path';
		const httpMethod: IHttpRequestMethods = 'GET';

		const setupMocks = (
			declaredNodeType: 'form' | 'webhook' | 'mcp' | undefined,
			nodeTypeName = 'n8n-nodes-base.webhook',
		) => {
			const node: INode = {
				id: 'trigger-node',
				name: nodeName,
				type: nodeTypeName,
				typeVersion: 1,
				position: [0, 0],
				parameters: { path: webhookPath, httpMethod },
			};

			const activeVersion = mock<WorkflowHistory>({
				versionId: 'v1',
				workflowId,
				nodes: [node],
				connections: {},
			});

			const workflowEntity = mock<WorkflowEntity>({
				id: workflowId,
				name: 'Test Workflow',
				active: true,
				activeVersionId: 'v1',
				nodes: [node],
				connections: {},
				staticData: {},
				activeVersion,
				shared: [{ role: 'workflow:owner', project: { id: 'project-1', projectRelations: [] } }],
			});

			const webhookEntity = mock<WebhookEntity>({
				workflowId,
				node: nodeName,
				webhookPath,
				method: httpMethod,
				isDynamic: false,
			});

			const webhookNodeType = mock<INodeType>({
				description: {
					name: nodeTypeName,
					properties: [],
					webhooks: [{ nodeType: declaredNodeType, name: 'default' } as never],
				},
				webhook: vi.fn(),
			});

			const webhookData = mock<IWebhookData>({
				httpMethod,
				path: webhookPath,
				node: nodeName,
				webhookDescription: { nodeType: declaredNodeType } as never,
				workflowId,
			});

			webhookService.findWebhook.mockResolvedValue(webhookEntity);
			webhookService.getWebhookMethods.mockResolvedValue([httpMethod]);
			workflowRepository.get.mockResolvedValue(workflowEntity);
			nodeTypes.getByNameAndVersion.mockReturnValue(webhookNodeType);
			webhookService.getNodeWebhooks.mockReturnValue([webhookData]);

			// eslint-disable-next-line @typescript-eslint/require-await
			(WebhookHelpers.executeWebhook as Mock).mockImplementation(async (...args: unknown[]) => {
				const webhookCallback = args[args.length - 1] as (
					error: Error | null,
					data: object,
				) => void;
				void webhookCallback(null, {});
			});
		};

		const buildRequest = () =>
			mock<WebhookRequest>({ method: httpMethod, params: { path: webhookPath } });

		it('executes a form trigger on the form route family', async () => {
			setupMocks('form', 'n8n-nodes-base.formTrigger');

			await expect(
				liveWebhooks.executeWebhook(buildRequest(), mock<Response>(), 'form'),
			).resolves.toBeDefined();
		});

		it('returns a not-found error when a form trigger is requested on the webhook route family', async () => {
			setupMocks('form', 'n8n-nodes-base.formTrigger');

			await expect(
				liveWebhooks.executeWebhook(buildRequest(), mock<Response>(), 'webhook'),
			).rejects.toBeInstanceOf(WebhookNotFoundError);
		});

		it('executes a regular webhook on the webhook route family', async () => {
			setupMocks(undefined);

			await expect(
				liveWebhooks.executeWebhook(buildRequest(), mock<Response>(), 'webhook'),
			).resolves.toBeDefined();
		});

		it('returns a not-found error when a regular webhook is requested on the form route family', async () => {
			setupMocks(undefined);

			await expect(
				liveWebhooks.executeWebhook(buildRequest(), mock<Response>(), 'form'),
			).rejects.toBeInstanceOf(WebhookNotFoundError);
		});

		it('executes an mcp trigger on the mcp route family', async () => {
			setupMocks('mcp', '@n8n/n8n-nodes-langchain.mcpTrigger');

			await expect(
				liveWebhooks.executeWebhook(buildRequest(), mock<Response>(), 'mcp'),
			).resolves.toBeDefined();
		});

		it('returns a not-found error when an mcp trigger is requested on the form route family', async () => {
			setupMocks('mcp', '@n8n/n8n-nodes-langchain.mcpTrigger');

			await expect(
				liveWebhooks.executeWebhook(buildRequest(), mock<Response>(), 'form'),
			).rejects.toBeInstanceOf(WebhookNotFoundError);
		});

		it('executes without family scoping when expectedNodeType is not provided', async () => {
			setupMocks('form', 'n8n-nodes-base.formTrigger');

			await expect(
				liveWebhooks.executeWebhook(buildRequest(), mock<Response>()),
			).resolves.toBeDefined();
		});
	});

	describe('webhook-phase isolate acquisition', () => {
		const nodeName = 'Trigger';
		const webhookPath = 'my-path';
		const httpMethod: IHttpRequestMethods = 'GET';

		const nodeProperties: INodeProperties[] = [
			{ displayName: 'Path', name: 'path', type: 'string', default: '' },
			{ displayName: 'Method', name: 'httpMethod', type: 'string', default: 'GET' },
			{ displayName: 'Code', name: 'responseCode', type: 'number', default: 200 },
			{ displayName: 'Auth', name: 'authentication', type: 'string', default: 'none' },
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [{ displayName: 'Only Run If', name: 'onlyRunIf', type: 'string', default: '' }],
			},
		];

		// Mirrors the real Webhook node's description: every templated field is
		// declared once, so it carries a native resolver.
		const nativelyResolvableWebhooks: IWebhookDescription[] = [
			{
				name: 'default',
				isFullPath: true,
				...webhookDescriptionFields({
					path: fromParameter('path'),
					httpMethod: fromParameter('httpMethod', 'GET'),
					responseCode: fromFunction((p: INodeParameters) => p.responseCode as number),
				}),
			},
		];

		const setupMocks = ({
			nodeType = WEBHOOK_NODE_TYPE,
			typeVersion = 2.1,
			parameters = { path: webhookPath, httpMethod },
			webhooks = nativelyResolvableWebhooks,
			credentials,
		}: {
			nodeType?: string;
			typeVersion?: number;
			parameters?: INodeParameters;
			webhooks?: IWebhookDescription[];
			credentials?: INode['credentials'];
		} = {}) => {
			const node: INode = {
				id: 'trigger-node',
				name: nodeName,
				type: nodeType,
				typeVersion,
				position: [0, 0],
				parameters,
				credentials,
			};

			const activeVersion = mock<WorkflowHistory>({
				versionId: 'v1',
				workflowId: WORKFLOW_ID,
				nodes: [node],
				connections: {},
			});

			workflowRepository.get.mockResolvedValue(
				mock<WorkflowEntity>({
					id: WORKFLOW_ID,
					active: true,
					activeVersionId: 'v1',
					nodes: [node],
					connections: {},
					staticData: {},
					activeVersion,
					shared: [{ role: 'workflow:owner', project: { id: 'project-1', projectRelations: [] } }],
				}),
			);

			webhookService.findWebhook.mockResolvedValue(
				mock<WebhookEntity>({
					workflowId: WORKFLOW_ID,
					node: nodeName,
					webhookPath,
					method: httpMethod,
					isDynamic: false,
				}),
			);
			webhookService.getWebhookMethods.mockResolvedValue([httpMethod]);
			nodeTypes.getByNameAndVersion.mockReturnValue({
				description: {
					displayName: 'Trigger',
					name: nodeType,
					group: ['trigger'],
					version: 2.1,
					description: '',
					defaults: { name: 'Trigger' },
					inputs: [],
					outputs: ['main'],
					properties: nodeProperties,
					webhooks,
				},
				webhook: vi.fn(),
			});
			webhookService.getNodeWebhooks.mockReturnValue([
				mock<IWebhookData>({
					httpMethod,
					path: webhookPath,
					node: nodeName,
					webhookDescription: { nodeType: undefined } as never,
					workflowId: WORKFLOW_ID,
				}),
			]);

			// eslint-disable-next-line @typescript-eslint/require-await
			(WebhookHelpers.executeWebhook as Mock).mockImplementation(async (...args: unknown[]) => {
				const webhookCallback = args[args.length - 1] as (
					error: Error | null,
					data: object,
				) => void;
				void webhookCallback(null, {});
			});

			return mock<WebhookRequest>({ method: httpMethod, params: { path: webhookPath } });
		};

		let acquireIsolate: MockInstance<WorkflowExpression['acquireIsolate']>;
		let releaseIsolate: MockInstance<WorkflowExpression['releaseIsolate']>;

		beforeEach(() => {
			acquireIsolate = vi
				.spyOn(WorkflowExpression.prototype, 'acquireIsolate')
				.mockResolvedValue(true);
			releaseIsolate = vi
				.spyOn(WorkflowExpression.prototype, 'releaseIsolate')
				.mockResolvedValue(undefined);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it('skips acquisition for a Webhook node with no expression parameters', async () => {
			const request = setupMocks();

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).not.toHaveBeenCalled();
			// Still released: a no-op here, but correct if the phase acquired one.
			expect(releaseIsolate).toHaveBeenCalled();
		});

		it('acquires when a node parameter holds an expression', async () => {
			const request = setupMocks({
				parameters: {
					path: webhookPath,
					httpMethod,
					options: { onlyRunIf: '={{ $json.body.id === 1 }}' },
				},
			});

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).toHaveBeenCalled();
		});

		it('acquires for typeVersion 1, whose body parsing evaluates a template', async () => {
			const request = setupMocks({ typeVersion: 1 });

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).toHaveBeenCalled();
		});

		it('still skips for the n8nOAuth2 authentication mode', async () => {
			const request = setupMocks({
				parameters: { path: webhookPath, httpMethod, authentication: 'n8nOAuth2' },
			});

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).not.toHaveBeenCalled();
		});

		it('acquires for a trigger type that is not on the allowlist', async () => {
			const request = setupMocks({ nodeType: 'n8n-nodes-base.formTrigger' });

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).toHaveBeenCalled();
		});

		it('acquires when a webhook description has a template it cannot resolve natively', async () => {
			const request = setupMocks({
				webhooks: [
					{
						name: 'default',
						httpMethod: 'POST',
						path: '={{$parameter["path"]}}',
						responseCode: '={{(function (p) { return p.responseCode; })($parameter)}}',
					},
				],
			});

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).toHaveBeenCalled();
		});

		it('acquires when a webhook description nests a template it cannot resolve natively', async () => {
			const request = setupMocks({
				webhooks: [
					{
						name: 'default',
						httpMethod: 'POST',
						path: '={{$parameter["path"]}}',
						responseHeaders: { entries: [{ name: 'x-a', value: '={{ $json.body.a }}' }] },
					} as unknown as IWebhookDescription,
				],
			});

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).toHaveBeenCalled();
		});

		it('acquires when the node type declares no webhooks', async () => {
			const request = setupMocks({ webhooks: [] });

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).toHaveBeenCalled();
		});

		it('still skips for a node that uses credentials', async () => {
			const request = setupMocks({ credentials: { httpHeaderAuth: { id: '1', name: 'auth' } } });

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).not.toHaveBeenCalled();
		});

		it('acquires when the kill switch is off', async () => {
			expressionEngineConfig.allowWebhookIsolateSkip = false;
			const request = setupMocks();

			await liveWebhooks.executeWebhook(request, mock<Response>());

			expect(acquireIsolate).toHaveBeenCalled();
		});
	});
});
