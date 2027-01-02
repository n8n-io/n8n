import { Logger } from '@n8n/backend-common';
import { ExpressionEngineConfig, WorkflowsConfig } from '@n8n/config';
import {
	WorkflowRepository,
	type WebhookEntity,
	type WorkflowEntity,
	type WorkflowHistory,
} from '@n8n/db';
import { Service } from '@n8n/di';
import type { Response } from 'express';
import {
	Workflow,
	CHAT_TRIGGER_NODE_TYPE,
	CHAT_TRIGGER_PATH_SUFFIX,
	WEBHOOK_NODE_TYPE,
	nodeParametersAreStatic,
	webhookDescriptionIsNativelyResolvable,
} from 'n8n-workflow';
import type { INode, IHttpRequestMethods, IWebhookData, IWorkflowBase } from 'n8n-workflow';

import { NotFoundError } from '@n8n/errors';
import { WebhookNotFoundError } from '@/errors/response-errors/webhook-not-found.error';
import { NodeTypes } from '@/node-types';
import * as WebhookHelpers from '@/webhooks/webhook-helpers';
import { WebhookService } from '@/webhooks/webhook.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import {
	WorkflowPublishedDataService,
	WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

import { authAllowlistedNodes } from './constants';
import { matchesExpectedNodeType } from './node-type-matcher';
import type { ExpectedWebhookNodeType } from './node-type-matcher';
import { sanitizeWebhookRequest } from './webhook-request-sanitizer';
import type {
	IWebhookResponseCallbackData,
	IWebhookManager,
	WebhookAccessControlOptions,
	WebhookRequest,
} from './webhook.types';

/**
 * Service for handling the execution of live webhooks, i.e. webhooks
 * that belong to activated workflows and use the production URL
 * (https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/#webhook-urls)
 */
@Service()
export class LiveWebhooks implements IWebhookManager {
	constructor(
		private readonly logger: Logger,
		private readonly nodeTypes: NodeTypes,
		private readonly webhookService: WebhookService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly workflowStaticDataService: WorkflowStaticDataService,
		private readonly workflowsConfig: WorkflowsConfig,
		private readonly workflowPublishedDataService: WorkflowPublishedDataService,
		private readonly expressionEngineConfig: ExpressionEngineConfig,
		private readonly workflowPublisherService: WorkflowPublisherService,
		private readonly workflowVersionedSettings: WorkflowVersionedSettingsService,
	) {}

	async getWebhookMethods(path: string) {
		return await this.webhookService.getWebhookMethods(path);
	}

	async findAccessControlOptions(path: string, httpMethod: IHttpRequestMethods) {
		const webhook = await this.findWebhook(path, httpMethod);

		const nodes = this.workflowsConfig.useWorkflowPublicationService
			? (await this.workflowPublishedDataService.getPublishedWorkflowData(webhook.workflowId))
					?.publishedVersion.nodes
			: (
					await this.workflowRepository.findOne({
						where: { id: webhook.workflowId },
						relations: { activeVersion: true },
					})
				)?.activeVersion?.nodes;

		const isChatWebhookNode = (type: string, webhookId?: string) =>
			type === CHAT_TRIGGER_NODE_TYPE && `${webhookId}/${CHAT_TRIGGER_PATH_SUFFIX}` === path;

		const webhookNode = nodes?.find(
			({ type, parameters, typeVersion, webhookId }) =>
				(parameters?.path === path &&
					(parameters?.httpMethod ?? 'GET') === httpMethod &&
					'webhook' in this.nodeTypes.getByNameAndVersion(type, typeVersion)) ||
				// Chat Trigger uses the webhook ID in its path.
				isChatWebhookNode(type, webhookId),
		);

		return webhookNode?.parameters?.options as WebhookAccessControlOptions;
	}

	/**
	 * Checks if a webhook for the given method and path exists and executes the workflow.
	 */
	async executeWebhook(
		request: WebhookRequest,
		response: Response,
		expectedNodeType?: ExpectedWebhookNodeType,
	): Promise<IWebhookResponseCallbackData> {
		const httpMethod = request.method;
		const path = request.params.path;

		this.logger.debug(`Received webhook "${httpMethod}" for path "${path}"`);

		// Reset request parameters
		request.params = {} as WebhookRequest['params'];

		const webhook = await this.findWebhook(path, httpMethod);

		response.locals.workflowId = webhook.workflowId;

		const data = this.workflowsConfig.useWorkflowPublicationService
			? await this.workflowPublishedDataService.getPublishedWorkflowData(webhook.workflowId)
			: await this.loadFromActiveVersion(webhook.workflowId);
		if (!data) {
			if (!webhook.isDynamic) await this.webhookService.invalidateWebhookCache([webhook]);
			throw await this.webhookNotFound(path, httpMethod);
		}

		const { workflow: workflowData, publishedVersion } = data;
		const { nodes, connections, versionId } = publishedVersion;
		const settings = this.workflowVersionedSettings.forPublishedRun(
			workflowData.settings,
			publishedVersion,
		);

		// Use the published revision for execution content, metadata and the version-scoped settings.
		const activeWorkflowData: IWorkflowBase = {
			...workflowData,
			nodes,
			connections,
			versionId,
			settings,
		};

		const workflow = new Workflow({
			id: webhook.workflowId,
			name: workflowData.name,
			nodes,
			connections,
			active: workflowData.activeVersionId !== null,
			nodeTypes: this.nodeTypes,
			staticData: workflowData.staticData,
			settings,
		});

		const ownerProjectId = workflowData.shared?.find(
			(share) => share.role === 'workflow:owner',
		)?.projectId;
		const additionalData = await WorkflowExecuteAdditionalData.getBase({
			projectId: ownerProjectId,
			// A production webhook is fired by a third party, so the run is attributed
			// to whoever published the version it runs — the same published revision
			// used for the content above, not the workflow row's pointer, which can
			// already name the next version mid-publication.
			userId: await this.workflowPublisherService.findPublisherUserId(
				webhook.workflowId,
				versionId,
			),
		});

		// A new template can use the same node. Evaluate its expressions only once.
		let evaluated: { node: INode; webhooks: IWebhookData[] } | undefined;
		const resolveWebhook = async (route: WebhookEntity) => {
			const node = workflow.getNode(route.node);
			if (!node || (route.isDynamic && node.webhookId !== route.webhookId)) return;
			if (evaluated?.node !== node) {
				if (this.webhookPhaseNeedsIsolate(node)) await workflow.expression.acquireIsolate();
				evaluated = {
					node,
					webhooks: this.webhookService.getNodeWebhooks(workflow, node, additionalData),
				};
			}

			const webhookData = evaluated.webhooks.find(
				(w) => w.httpMethod === httpMethod && w.path === route.webhookPath,
			);
			return webhookData && { startNode: node, webhookData, route };
		};

		try {
			let match = await resolveWebhook(webhook);
			if (!match && this.workflowsConfig.useWorkflowPublicationService) {
				// Publication can change the route between the route lookup and the version read.
				// Check the replacement once against the same published revision.
				const current = await this.reloadWebhook(webhook, path, httpMethod);
				if (current?.workflowId === webhook.workflowId) {
					match = await resolveWebhook(current);
				}
			}

			if (
				!match ||
				(expectedNodeType &&
					!matchesExpectedNodeType(expectedNodeType, match.webhookData.webhookDescription.nodeType))
			) {
				throw await this.webhookNotFound(path, httpMethod);
			}

			const { startNode, webhookData, route } = match;
			if (route.isDynamic) {
				const pathElements = path.split('/').slice(1);
				route.webhookPath.split('/').forEach((segment, index) => {
					if (segment.startsWith(':')) request.params[segment.slice(1)] = pathElements[index];
				});
			}

			if (!authAllowlistedNodes.has(startNode.type)) {
				sanitizeWebhookRequest(request);
			}

			return await new Promise((resolve, reject) => {
				const executionMode = 'webhook';
				WebhookHelpers.executeWebhook(
					workflow,
					webhookData,
					activeWorkflowData, // Use activeWorkflowData instead of workflowData
					startNode,
					executionMode,
					undefined,
					undefined,
					undefined,
					request,
					response,
					async (error: Error | null, data: object) => {
						if (error !== null) {
							return reject(error);
						}
						// Save static data if it changed
						await this.workflowStaticDataService.saveStaticData(workflow);
						resolve(data);
					},
				).catch(reject); // ensure the Promise settles even if executeWebhook throws
			});
		} finally {
			// A no-op when the acquire was skipped.
			await workflow.expression.releaseIsolate();
		}
	}

	/**
	 * Expression Engine VM acquisition builds a V8 isolate per request, which is
	 * worth skipping when the webhook phase provably evaluates nothing: every
	 * description field of the trigger resolves natively (see
	 * `webhookDescriptionFields` in n8n-workflow) and the node's own parameters
	 * contain no expressions. Anything not proven below acquires eagerly.
	 *
	 * TODO(native-evaluation rollout, CAT-4699): delete this gate and its flag; under
	 * lazy acquisition with native evaluation the prediction is unnecessary.
	 */
	private webhookPhaseNeedsIsolate(startNode: INode): boolean {
		if (!this.expressionEngineConfig.allowWebhookIsolateSkip) return true;

		// Extend only after reviewing the node type's webhook() for
		// evaluateExpression() calls or other internal evaluations.
		if (startNode.type !== WEBHOOK_NODE_TYPE) return true;

		// typeVersion 1 body parsing evaluates a hardcoded template.
		if (startNode.typeVersion === 1) return true;

		if (!nodeParametersAreStatic(startNode)) return true;

		const webhooks = this.nodeTypes.getByNameAndVersion(startNode.type, startNode.typeVersion)
			?.description.webhooks;
		if (!webhooks?.length) return true;

		return !webhooks.every(webhookDescriptionIsNativelyResolvable);
	}

	private async loadFromActiveVersion(
		workflowId: string,
	): Promise<{ workflow: WorkflowEntity; publishedVersion: WorkflowHistory }> {
		const workflowData = await this.workflowRepository.get(
			{ id: workflowId },
			{ relations: { activeVersion: true, shared: true } },
		);
		if (workflowData === null) {
			throw new NotFoundError(`Could not find workflow with id "${workflowId}"`);
		}
		if (!workflowData.activeVersion) {
			throw new NotFoundError(`Active version not found for workflow with id "${workflowId}"`);
		}
		return { workflow: workflowData, publishedVersion: workflowData.activeVersion };
	}

	private async reloadWebhook(webhook: WebhookEntity, path: string, method: IHttpRequestMethods) {
		if (webhook.isDynamic) {
			const current = await this.findWebhook(path, method);
			return current.isDynamic && current.webhookId === webhook.webhookId ? current : null;
		}
		await this.webhookService.invalidateWebhookCache([webhook]);
		return await this.webhookService.findStaticWebhookInDb(method, webhook.webhookPath);
	}

	private async findWebhook(path: string, httpMethod: IHttpRequestMethods) {
		// Remove trailing slash
		if (path.endsWith('/')) {
			path = path.slice(0, -1);
		}

		const webhook = await this.webhookService.findWebhook(httpMethod, path);
		if (webhook === null) throw await this.webhookNotFound(path, httpMethod);
		return webhook;
	}

	private async webhookNotFound(path: string, httpMethod: IHttpRequestMethods) {
		// Query the allowed methods only for a 404 response.
		const webhookMethods = await this.getWebhookMethods(path);
		return new WebhookNotFoundError({ path, httpMethod, webhookMethods }, { hint: 'production' });
	}
}
