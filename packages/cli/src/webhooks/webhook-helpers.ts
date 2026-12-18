import { Logger } from '@n8n/backend-common';
import { EventService, JwtService } from '@n8n/backend-services';
import { OAuth2FlowProxy, ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { ExecutionsConfig, GlobalConfig } from '@n8n/config';
import type { Project } from '@n8n/db';
import { UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { ResourceAdmission, SYSTEM_TRUSTED_SOURCE_ID, TrustedSourceStore } from '@n8n/inbound-auth';
import type { SecurityContext } from '@n8n/permissions';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type express from 'express';
import merge from 'lodash/merge';
import {
	BinaryDataService,
	collectAllowedBinaryDataIds,
	ErrorReporter,
	establishExecutionContext,
	ExecutionContextService,
	WAITING_TOKEN_QUERY_PARAM,
} from 'n8n-core';
import type {
	IBinaryData,
	IDataObject,
	IExecuteData,
	IN8nHttpFullResponse,
	INode,
	INodeExecutionData,
	IPinData,
	IRunExecutionData,
	IWebhookData,
	IWebhookResponseData,
	IWorkflowDataProxyAdditionalKeys,
	IWorkflowExecuteAdditionalData,
	WebhookResponseMode,
	OAuthResourceGrant,
	Workflow,
	WorkflowExecuteMode,
	IWorkflowExecutionDataProcess,
	IWorkflowBase,
	IRun,
	WebhookResponseData,
	IDestinationNode,
	IUser,
	ExecutionStorageLocation,
} from 'n8n-workflow';
import {
	CHAT_TRIGGER_NODE_TYPE,
	createRunExecutionData,
	ExecutionCancelledError,
	FORM_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	getExecutableNodeNames,
	MICROSOFT_AGENT365_TRIGGER_NODE_TYPE,
	NodeOperationError,
	SEND_AND_WAIT_OPERATION,
	tryToParseUrl,
	WAIT_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	WorkflowConfigurationError,
} from 'n8n-workflow';
import type { IncomingHttpHeaders } from 'node:http';
import { Readable } from 'node:stream';
import { finished } from 'stream/promises';

import { ActiveExecutions } from '@/active-executions';
import { AuthService } from '@/auth/auth.service';
import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { MCP_TRIGGER_NODE_TYPE } from '@/constants';
import {
	ResponseError,
	BadRequestError,
	InternalServerError,
	NotFoundError,
	UnsupportedMediaTypeError,
	OperationalError,
	UnexpectedError,
	UserError,
} from '@n8n/errors';
import { PreExecuteBlockedError } from '@/errors/pre-execute-blocked.error';
import {
	createExecutionIdV2,
	isExecutionIdHp,
	isExecutionIdV2,
	type ExecutionIdV2,
} from '@/executions/execution-id';
import { HpEngineDispatcher } from '@/services/hp-engine/hp-engine-dispatcher.service';
import type { PreExecuteResult } from '@/executions/pre-execution-checks';
import type { EngineV2ResumeRequest } from '@/interfaces';
import { parseBody } from '@/middlewares';
import { PolicyCheckFailedError } from '@/policy/policy-check-failed.error';
import { toPublicPolicyResponseError } from '@/policy/policy-refusal-response.error';
import * as ResponseHelper from '@/response-helper';
import { WebhookResponseRelay } from '@/scaling/webhook-response-relay';
import { EngineV2PayloadFiles } from '@/services/engine-v2-payload-files.service';
import { OwnershipService } from '@/services/ownership.service';
import type { WebhookRunOutcome } from '@/modules/engine-v2/webhook-response/webhook-outcome';
import { OAuthClientUsageService } from '@/modules/oauth-server/oauth-client-usage.service';
import type { WebhookResponseWait } from '@/modules/engine-v2/webhook-response/webhook-response-registry.service';
import { WorkflowStatisticsService } from '@/services/workflow-statistics.service';
import { WaitTracker } from '@/wait-tracker';
import { EXECUTION_ENDED_WITHOUT_RESPONSE } from '@/webhooks/constants';
import { createErrorChunk, writeStreamChunk } from '@/webhooks/streaming-webhook-response-chunk';
import { WebhookExecutionContext } from '@/webhooks/webhook-execution-context';
import { createMultiFormDataParser } from '@/webhooks/webhook-form-data';
import { extractWebhookLastNodeResponse } from '@/webhooks/webhook-last-node-response-extractor';
import { extractWebhookOnReceivedResponse } from '@/webhooks/webhook-on-received-response-extractor';
import { createStaticResponse, createStreamResponse } from '@/webhooks/webhook-response';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import * as WorkflowHelpers from '@/workflow-helpers';
import { WorkflowRunner } from '@/workflow-runner';

import { toResponseExpectation } from './engine-v2-response-expectation';
import { EngineV2Webhooks } from './engine-v2-webhooks';
import {
	applySandboxCSP,
	WebhookResponseHeaders,
	type WebhookNodeResponseHeaders,
} from './webhook-response-headers';
import {
	WebhookResponder,
	type WebhookResponseCallback,
	type WebhookCallbackResponseData,
} from './webhook-responder';
import { WebhookService } from './webhook.service';
import type { IWebhookResponseCallbackData, WebhookRequest } from './webhook.types';

const SUPPORTED_RESPONSE_MODES = new Set<WebhookResponseMode>([
	'onReceived',
	'lastNode',
	'responseNode',
	'formPage',
	'streaming',
	'hostedChat',
]);

/** Modes where the caller is answered as soon as the run is enqueued, so the run itself owes no response. */
const IMMEDIATE_RESPONSE_MODES = new Set<WebhookResponseMode>([
	'onReceived',
	'formPage',
	'hostedChat',
]);

interface WebhookInvocationResult {
	webhookResultData: IWebhookResponseData;
	runExecutionDataChanges: WebhookExecutionDataChanges;
	/** If true, the response callback was called with an error. */
	failed: boolean;
}

interface WebhookExecutionDataChanges {
	resultData?: {
		runData: Record<string, never>;
		lastNodeExecuted: string;
		error: Record<string, unknown>;
	};
}

const deferCleanupUntilStreamEnds = (
	stream: Readable,
	res: express.Response,
	cleanup: () => Promise<void>,
) => {
	let cleanupPromise: Promise<void> | undefined;
	const cleanupOnce = async () => {
		cleanupPromise ??= cleanup();
		await cleanupPromise;
	};
	const cleanupOnClose = () => {
		stream.destroy();
		void cleanupOnce();
	};

	void finished(stream).then(cleanupOnce, cleanupOnce);
	res.once('close', cleanupOnClose);
	if (res.closed) {
		res.off('close', cleanupOnClose);
		cleanupOnClose();
	}
};

// Type guards for MCP queue mode data validation
interface McpToolCallPayload {
	toolName: string;
	arguments: Record<string, unknown>;
	sourceNodeName?: string;
}

function isMcpToolCall(value: unknown): value is McpToolCallPayload {
	return (
		typeof value === 'object' &&
		value !== null &&
		'toolName' in value &&
		typeof (value as Record<string, unknown>).toolName === 'string' &&
		'arguments' in value &&
		typeof (value as Record<string, unknown>).arguments === 'object'
	);
}

interface McpRelayPayload {
	sessionId: string;
	messageId: string;
	marker: Record<string, unknown>;
}

function isMcpRelay(value: unknown): value is McpRelayPayload {
	return (
		isRecord(value) &&
		typeof value.sessionId === 'string' &&
		typeof value.messageId === 'string' &&
		isRecord(value.marker)
	);
}

function publicRefusalMessage(error: Error): string {
	const cause = ensureError(PreExecuteBlockedError.unwrap(error));
	const policyMessage = toPublicPolicyResponseError(cause)?.message;
	if (policyMessage !== undefined) {
		if (cause instanceof PolicyCheckFailedError) Container.get(ErrorReporter).error(cause);
		return policyMessage;
	}
	if (cause instanceof ResponseError && cause.httpStatusCode < 500) return cause.message;

	Container.get(ErrorReporter).error(cause);
	return 'There was a problem executing the workflow';
}

/** Adds MCP queue metadata and returns whether the request was handled as a tools relay. */
async function prepareMcpQueueExecution(
	workflowStartNode: INode,
	req: WebhookRequest,
	webhookResultData: IWebhookResponseData,
	runData: IWorkflowExecutionDataProcess,
): Promise<boolean> {
	const executionsConfig = Container.get(ExecutionsConfig);
	if (workflowStartNode.type !== MCP_TRIGGER_NODE_TYPE || executionsConfig.mode !== 'queue') {
		return false;
	}

	const querySessionId = req.query?.sessionId;
	const headerSessionId = req.headers['mcp-session-id'];
	const mcpSessionId =
		typeof querySessionId === 'string'
			? querySessionId
			: typeof headerSessionId === 'string'
				? headerSessionId
				: '';

	const firstItem = webhookResultData.workflowData?.[0]?.[0];
	const mcpMessageId =
		(firstItem && 'json' in firstItem && typeof firstItem.json?.mcpMessageId === 'string'
			? firstItem.json.mcpMessageId
			: null) ?? `mcp-trigger-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;

	runData.isMcpExecution = true;
	runData.mcpType = 'trigger';
	// The worker relays the MCP response when the run ends, so a paused segment would be taken for the result.
	runData.callerAwaitsOutcome = 'completion';
	runData.mcpSessionId = mcpSessionId;
	runData.mcpMessageId = mcpMessageId;

	const mcpToolCallValue = firstItem && 'json' in firstItem ? firstItem.json?.mcpToolCall : null;
	if (isMcpToolCall(mcpToolCallValue)) {
		runData.mcpToolCall = mcpToolCallValue;
	}

	// The worker has no access to the request, so carry the node input the trigger built
	runData.mcpToolInput = webhookResultData.toolInput;

	const { MCP_RELAY_KEYS } = await import('@n8n/n8n-nodes-langchain/mcp/core');
	const mcpRelayValue =
		firstItem && 'json' in firstItem
			? (firstItem.json?.[MCP_RELAY_KEYS.listTools] ?? firstItem.json?.[MCP_RELAY_KEYS.toolRefusal])
			: null;
	if (!isMcpRelay(mcpRelayValue)) return false;

	const { Publisher } = await import('@n8n/backend-services');
	const publisher = Container.get(Publisher);
	await publisher.publishMcpRelay({
		sessionId: mcpRelayValue.sessionId,
		messageId: mcpRelayValue.messageId,
		response: mcpRelayValue.marker,
	});

	return true;
}

export function handleHostedChatResponse(
	res: express.Response,
	responseMode: WebhookResponseMode,
	executionId: string,
	responder: WebhookResponder,
	resumeToken?: string,
): void {
	if (responseMode !== 'hostedChat' || responder.hasResponded) return;

	res.send({ executionStarted: true, executionId, resumeToken });
	process.nextTick(() => res.end());
	// The response is written here, but callers treat the callback as the
	// "response is done" signal — it is what settles their promise and
	// releases the expression isolate in their `finally`.
	responder.respondWithNoResponse();
}

/**
 * Returns all the webhooks which should be created for the given workflow
 */
export function getWorkflowWebhooks(
	workflow: Workflow,
	additionalData: IWorkflowExecuteAdditionalData,
	destinationNode?: IDestinationNode,
	ignoreRestartWebhooks = false,
): IWebhookData[] {
	// Check all the nodes in the workflow if they have webhooks

	const returnData: IWebhookData[] = [];

	let parentNodes: string[] | undefined;
	if (destinationNode !== undefined) {
		parentNodes = workflow.getParentNodes(destinationNode.nodeName);
		// Also add the destination node in case it itself is a webhook node
		if (destinationNode.mode === 'inclusive') {
			parentNodes.push(destinationNode.nodeName);
		}
	}

	for (const node of Object.values(workflow.nodes)) {
		if (parentNodes !== undefined && !parentNodes.includes(node.name)) {
			// If parentNodes are given check only them if they have webhooks
			// and no other ones

			continue;
		}
		returnData.push.apply(
			returnData,
			Container.get(WebhookService).getNodeWebhooks(
				workflow,
				node,
				additionalData,
				ignoreRestartWebhooks,
			),
		);
	}

	return returnData;
}

/** Returns the automatic response mode for a Chat Trigger request. */
const getChatResponseMode = (
	workflowStartNode: INode,
	method: string,
): WebhookResponseMode | undefined => {
	if (workflowStartNode.type !== CHAT_TRIGGER_NODE_TYPE) return undefined;
	if (method === 'GET') return 'onReceived';

	const { options } = workflowStartNode.parameters as {
		options?: { responseMode: string };
	};

	if (method === 'POST' && options?.responseMode === 'responseNodes') {
		return 'hostedChat';
	}

	return undefined;
};

export function shouldUseLastNodeForChatHistory(
	nodeType: string,
	body: unknown,
	responseMode: WebhookResponseMode,
): boolean {
	return (
		nodeType === CHAT_TRIGGER_NODE_TYPE &&
		isRecord(body) &&
		body.action === 'loadPreviousSession' &&
		(responseMode === 'lastNode' || responseMode === 'streaming' || responseMode === 'hostedChat')
	);
}

/** Returns whether the node is an enabled Form node or form-resuming Wait node. */
function isEnabledFormPageNode(node: INode): boolean {
	if (node.disabled) return false;
	if (node.type === FORM_NODE_TYPE) return true;

	return node.type === WAIT_NODE_TYPE && node.parameters.resume === 'form';
}

/** Whether submitting this Form Trigger opens another form page or a Form Ending. */
function formTriggerHasMorePages(workflowStartNode: INode, workflow: Workflow): boolean {
	return (
		workflowStartNode.type === FORM_TRIGGER_NODE_TYPE &&
		autoDetectResponseMode(workflowStartNode, workflow, 'POST') === 'formPage'
	);
}

export function autoDetectResponseMode(
	workflowStartNode: INode,
	workflow: Workflow,
	method: string,
): WebhookResponseMode | undefined {
	const hasChildMatching = (predicate: (node: INode) => boolean) =>
		workflow
			.getChildNodes(workflowStartNode.name)
			.some((nodeName) => predicate(workflow.nodes[nodeName]));

	const isFormTriggerPost = workflowStartNode.type === FORM_TRIGGER_NODE_TYPE && method === 'POST';
	if (isFormTriggerPost && hasChildMatching(isEnabledFormPageNode)) return 'formPage';

	const chatResponseMode = getChatResponseMode(workflowStartNode, method);
	if (chatResponseMode) return chatResponseMode;

	// If there are form nodes connected to a current form node we're dealing with a multipage form
	// and we need to return the formPage response mode when a second page of the form gets submitted
	// to be able to show potential form errors correctly.
	const isFormPost = workflowStartNode.type === FORM_NODE_TYPE && method === 'POST';
	if (isFormPost && hasChildMatching((node) => node.type === FORM_NODE_TYPE && !node.disabled))
		return 'formPage';

	if (workflowStartNode.type === WAIT_NODE_TYPE && workflowStartNode.parameters.resume !== 'form') {
		return undefined;
	}

	if (
		workflowStartNode.type === FORM_NODE_TYPE &&
		workflowStartNode.parameters.operation === 'completion'
	) {
		return 'onReceived';
	}
	const isFormOrWaitPost =
		[FORM_NODE_TYPE, WAIT_NODE_TYPE].includes(workflowStartNode.type) && method === 'POST';
	if (isFormOrWaitPost && hasChildMatching(isEnabledFormPageNode)) return 'responseNode';

	return undefined;
}

/**
 * for formTrigger and form nodes redirection has to be handled by sending redirectURL in response body
 */
export const handleFormRedirectionCase = <T extends IWebhookResponseCallbackData>(
	data: T,
	workflowStartNode: INode,
): T => {
	if (workflowStartNode.type === WAIT_NODE_TYPE && workflowStartNode.parameters.resume !== 'form') {
		return data;
	}

	if (
		[FORM_NODE_TYPE, FORM_TRIGGER_NODE_TYPE, WAIT_NODE_TYPE].includes(workflowStartNode.type) &&
		(data?.headers as IDataObject)?.location &&
		String(data?.responseCode).startsWith('3')
	) {
		const locationUrl = String((data?.headers as IDataObject)?.location);
		let validatedUrl: string | undefined;
		try {
			validatedUrl = tryToParseUrl(locationUrl);
		} catch {
			// Invalid URL, don't redirect
		}

		data.responseCode = 200;
		if (validatedUrl) {
			data.data = {
				redirectURL: validatedUrl,
			};
		}
		delete (data.headers as IDataObject).location;
	}

	return data;
};

const { formDataFileSizeMax } = Container.get(GlobalConfig).endpoints;
const parseFormData = createMultiFormDataParser(formDataFileSizeMax);

function isHttpFullResponse(response: unknown): response is IN8nHttpFullResponse {
	// A missing body means that the response has an empty body.
	return (
		isRecord(response) && isRecord(response.headers) && typeof response.statusCode === 'number'
	);
}

async function sendResponseNodeResponse(
	response: IN8nHttpFullResponse,
	res: express.Response,
	responder: WebhookResponder,
	workflowStartNode: INode,
	executionId: string | undefined,
	workflow: Workflow,
	grantedBinaryDataIds?: string[],
): Promise<void> {
	try {
		const binaryData = (response.body as IDataObject)?.binaryData as IBinaryData;
		if (binaryData?.id) {
			try {
				await Container.get(BinaryDataAccessService).assertIsAllowed(
					binaryData.id,
					workflow.id,
					grantedBinaryDataIds,
				);
				if (response.statusCode) {
					res.status(response.statusCode);
				}
				WebhookResponseHeaders.fromObject(response.headers).applyToResponse(res);
				applySandboxCSP(res);
				const stream = await Container.get(BinaryDataService).getAsStream(binaryData.id);
				await ResponseHelper.sendStreamToResponse(res, stream);
			} finally {
				void Container.get(WebhookResponseRelay).deleteOffloadedBody(response, {
					workflowId: workflow.id,
					executionId,
				});
			}
			responder.respondWithNoResponse();
		} else if (Buffer.isBuffer(response.body)) {
			if (response.statusCode) {
				res.status(response.statusCode);
			}
			WebhookResponseHeaders.fromObject(response.headers).applyToResponse(res);
			applySandboxCSP(res);
			res.end(response.body);
			responder.respondWithNoResponse();
		} else {
			// TODO: This probably needs some more changes depending on the options on the
			//       Webhook Response node

			let data: WebhookCallbackResponseData = {
				data: response.body as IDataObject,
				headers: response.headers,
				responseCode: response.statusCode,
			};

			data = handleFormRedirectionCase(data, workflowStartNode);

			responder.respondWith(data);
		}

		process.nextTick(() => res.end());
	} catch (e: unknown) {
		const error = ensureError(e);
		Container.get(ErrorReporter).error(error);
		Container.get(Logger).error(
			`Error with Webhook-Response for execution "${executionId}": "${error.message}"`,
			{ executionId, workflowId: workflow.id },
		);
		// The client left, or a stream that failed halfway destroyed the response.
		if (res.destroyed) responder.respondWithNoResponse();
		else responder.respondWithError(error);
	}
}

export function setupResponseNodePromise(
	responsePromise: IDeferredPromise<IN8nHttpFullResponse>,
	res: express.Response,
	responder: WebhookResponder,
	workflowStartNode: INode,
	executionId: string | undefined,
	workflow: Workflow,
	grantedBinaryDataIds?: string[],
): void {
	void responsePromise.promise
		.then(async (response) => {
			if (response === EXECUTION_ENDED_WITHOUT_RESPONSE) {
				// The execution ended without the Respond to Webhook node running. The
				// post-execute handler answers instead, because only it knows whether the
				// execution failed.
				return;
			}

			await sendResponseNodeResponse(
				response,
				res,
				responder,
				workflowStartNode,
				executionId,
				workflow,
				grantedBinaryDataIds,
			);
		})
		.catch(async (e: unknown) => {
			const error = ensureError(e);
			Container.get(ErrorReporter).error(error);
			Container.get(Logger).error(
				`Error with Webhook-Response for execution "${executionId}": "${error.message}"`,
				{ executionId, workflowId: workflow.id },
			);
			responder.respondWithError(error);
		});
}

/**
 * Predicate (not an action): checks whether the start node will establish a
 * triggering-user identity from within its `webhook()` method (via
 * `context.establishTriggerIdentity`). Such nodes need their `runExecutionData`
 * created before the webhook runs, and the webhook output merged into the seeded
 * execution stack afterwards.
 *
 * The Webhook node does this only when its opt-in "n8n User Auth (OAuth2)" mode
 * (`n8nOAuth2`) is selected; the MCP / chat / Agent365 triggers always do.
 */
function shouldEstablishTriggerIdentity(workflowStartNode: INode): boolean {
	return (
		workflowStartNode.type === WEBHOOK_NODE_TYPE &&
		workflowStartNode.parameters?.authentication === 'n8nOAuth2'
	);
}

/** Invokes the webhook node and maps invocation errors to execution data. */
export async function invokeWebhook({
	workflow,
	webhookData,
	workflowStartNode,
	additionalData,
	executionMode,
	runExecutionData,
	webhookType,
	responder,
}: {
	workflow: Workflow;
	webhookData: IWebhookData;
	workflowStartNode: INode;
	additionalData: IWorkflowExecuteAdditionalData;
	executionMode: WorkflowExecuteMode;
	runExecutionData: IRunExecutionData | undefined;
	webhookType: 'Form' | 'Webhook';
	responder: WebhookResponder;
}): Promise<WebhookInvocationResult> {
	try {
		const webhookResultData = await Container.get(WebhookService).runWebhook(
			workflow,
			webhookData,
			workflowStartNode,
			additionalData,
			executionMode,
			runExecutionData ?? null,
		);
		Container.get(WorkflowStatisticsService).emit('nodeFetchedData', {
			workflowId: workflow.id,
			node: workflowStartNode,
		});

		return { webhookResultData, runExecutionDataChanges: {}, failed: false };
	} catch (e: unknown) {
		const error = ensureError(e);
		const errorMessage = _privateGetWebhookErrorMessage(error, webhookType);

		if (!(error instanceof WorkflowConfigurationError)) {
			Container.get(ErrorReporter).error(error, {
				extra: {
					nodeName: workflowStartNode.name,
					nodeType: workflowStartNode.type,
					nodeVersion: workflowStartNode.typeVersion,
					workflowId: workflow.id,
				},
			});
		}

		responder.respondWithError(new UnexpectedError(errorMessage));

		return {
			runExecutionDataChanges: {
				resultData: {
					runData: {},
					lastNodeExecuted: workflowStartNode.name,
					error: {
						...error,
						message: error.message,
						stack: error.stack,
					},
				},
			},
			webhookResultData: {
				noWebhookResponse: true,
				workflowData: [[{ json: {} }]],
			},
			failed: true,
		};
	}
}

/** Stops OAuth webhook execution when required trigger credentials are not ready. */
export async function checkTriggerCredentialGate({
	workflowStartNode,
	additionalData,
	res,
	responder,
}: {
	workflowStartNode: INode;
	additionalData: IWorkflowExecuteAdditionalData;
	res: express.Response;
	responder: WebhookResponder;
}): Promise<boolean> {
	if (
		responder.hasResponded ||
		res.headersSent ||
		!shouldEstablishTriggerIdentity(workflowStartNode)
	) {
		return true;
	}

	const credentialGate = await additionalData.checkTriggerCredentialStatus?.();
	if (!credentialGate || credentialGate.readyToExecute) {
		return true;
	}

	responder.respondWith({
		data: credentialGate,
		responseCode: 428,
	});

	return false;
}

/**
 * Sends the immediate webhook response unless a response was already sent. When the
 * node answered the request itself (`noWebhookResponse`), it only reports that to the
 * responder.
 *
 * @returns Whether the workflow must run.
 */
export function handleImmediateWebhookResponse({
	webhookResultData,
	responseCode,
	responder,
}: {
	webhookResultData: IWebhookResponseData;
	responseCode: number;
	responder: WebhookResponder;
}): boolean {
	if (webhookResultData.noWebhookResponse === true && !responder.hasResponded) {
		responder.respondWithNoResponse();
	}

	if (webhookResultData.workflowData !== undefined) return true;

	if (!responder.hasResponded) {
		// Only `undefined` selects the default message. A node can respond with `null`,
		// which `??` would wrongly replace.
		responder.respondWith({
			data:
				webhookResultData.webhookResponse !== undefined
					? (webhookResultData.webhookResponse as IDataObject | IDataObject[])
					: { message: 'Webhook call received' },
			responseCode,
		});
	}

	return false;
}

/**
 * Reconciles a pre-seeded execution stack (identity/context trigger flows) with the
 * webhook node's real output. No-op unless the start node seeded execution data.
 *
 * - MCP / chat / Agent365 (single-output triggers): index-merge the webhook output
 *   into the seeded item so seeded input data is preserved.
 * - n8n Identity webhook: the identity was already established from the seeded
 *   placeholder during the node's `webhook()` call (credentials now live on
 *   `executionData.runtimeData`, a sibling that survives the reassignment). Replace
 *   the seeded stack with the real output instead of index-merging — a naive merge
 *   keeps the empty placeholder in output slot 0 and would spuriously fire that
 *   branch on multi-method webhooks.
 */
function reconcileSeededExecutionStack(
	workflowStartNode: INode,
	runExecutionData: IRunExecutionData | undefined,
	nodeExecutionStack: IExecuteData[],
): void {
	const executionData = runExecutionData?.executionData;
	if (!executionData?.nodeExecutionStack) return;

	if (
		[MCP_TRIGGER_NODE_TYPE, MICROSOFT_AGENT365_TRIGGER_NODE_TYPE, CHAT_TRIGGER_NODE_TYPE].includes(
			workflowStartNode.type,
		)
	) {
		merge(executionData.nodeExecutionStack, nodeExecutionStack);
	} else if (shouldEstablishTriggerIdentity(workflowStartNode)) {
		executionData.nodeExecutionStack = nodeExecutionStack;
	}
}

export function prepareExecutionData(
	executionMode: WorkflowExecuteMode,
	workflowStartNode: INode,
	webhookResultData: IWebhookResponseData,
	runExecutionData: IRunExecutionData | undefined,
	runExecutionDataMerge: object = {},
	destinationNode?: IDestinationNode,
	executionId?: string,
	workflowData?: IWorkflowBase,
	userId?: string,
): { runExecutionData: IRunExecutionData; pinData: IPinData | undefined } {
	// Initialize the data of the webhook node
	const nodeExecutionStack: IExecuteData[] = [
		{
			node: workflowStartNode,
			data: {
				main: webhookResultData.workflowData ?? [],
			},
			source: null,
		},
	];

	reconcileSeededExecutionStack(workflowStartNode, runExecutionData, nodeExecutionStack);

	runExecutionData ??= createRunExecutionData({
		executionData: {
			nodeExecutionStack,
		},
		...(executionMode === 'manual' && userId ? { manualData: { userId } } : {}),
	});
	if (destinationNode && runExecutionData.startData) {
		runExecutionData.startData.destinationNode = destinationNode;
	}

	if (executionId !== undefined) {
		// Set the data the webhook node did return on the waiting node if executionId
		// already exists as it means that we are restarting an existing execution.
		// The resuming node is flagged as disabled to stop the wait from starting over,
		// so mark it to forward every output branch (not just the first). Otherwise items
		// routed to outputs other than 0 are silently dropped.
		// See https://github.com/n8n-io/n8n/issues/12823
		const resumingNodeExecutionData = runExecutionData.executionData!.nodeExecutionStack[0];
		resumingNodeExecutionData.data.main = webhookResultData.workflowData ?? [];
		resumingNodeExecutionData.metadata = {
			...resumingNodeExecutionData.metadata,
			forwardAllOutputs: true,
		};
	}

	if (Object.keys(runExecutionDataMerge).length !== 0) {
		// If data to merge got defined add it to the execution data
		Object.assign(runExecutionData, runExecutionDataMerge);
	}

	let pinData: IPinData | undefined;
	const usePinData = ['manual', 'evaluation'].includes(executionMode);
	if (usePinData) {
		pinData = workflowData?.pinData;
		runExecutionData.resultData.pinData = pinData;
	}

	return { runExecutionData, pinData };
}

/**
 * Only a binding-mode source has a `trusted_source_identity` row the worker gate can re-check.
 * A source that names the user by id has none, and a seal naming one would fail there.
 */
async function bindingOf(
	claim: { sourceId: string; subject: string } | undefined,
): Promise<{ sourceId: string; subject: string } | undefined> {
	if (!claim) return undefined;
	const source = await Container.get(TrustedSourceStore).getById(claim.sourceId);
	if (source?.config.identity.subject !== 'binding') return undefined;
	return { sourceId: claim.sourceId, subject: claim.subject };
}

/**
 * Records Last used for the OAuth client that called a trigger, as the instance MCP
 * server does. Called only after the trigger node accepts the identity. Only n8n's own
 * authorization server creates local consents, so a token from an external source is
 * skipped.
 */
function recordOAuthClientUse(res: express.Response, context: SecurityContext, token: string) {
	if (context.subjectClaim?.sourceId !== SYSTEM_TRUSTED_SOURCE_ID) return;
	if (context.clientId === undefined) return;

	// The admission verified the token, so its `jti` is safe to read here.
	let tokenId: unknown;
	try {
		tokenId = Container.get(JwtService).decodeUnverified<{ jti?: unknown } | null>(token)?.jti;
	} catch {
		return;
	}
	if (typeof tokenId !== 'string') return;

	Container.get(OAuthClientUsageService).recordUseWhenServed(res, {
		userId: context.subject.id,
		clientId: context.clientId,
		tokenId,
		accessToken: token,
	});
}

function toWebhookUser(user: IUser): IUser {
	return {
		id: user.id,
		email: user.email,
		firstName: user.firstName,
		lastName: user.lastName,
	};
}

async function prepareWebhookAdditionalData({
	workflow,
	workflowStartNode,
	executionMode,
	executionId,
	projectId,
	req,
	res,
	encryptedRunnerIdentity,
	getRunExecutionData,
}: {
	workflow: Workflow;
	workflowStartNode: INode;
	executionMode: WorkflowExecuteMode;
	executionId: string | undefined;
	projectId: string;
	req: WebhookRequest;
	res: express.Response;
	encryptedRunnerIdentity?: string;
	getRunExecutionData: () => IRunExecutionData | undefined;
}): Promise<IWorkflowExecuteAdditionalData> {
	const additionalData = await WorkflowExecuteAdditionalData.getBase({ projectId });

	// Guarded: an absent carrier must not clobber one set elsewhere.
	if (encryptedRunnerIdentity) {
		additionalData.encryptedRunnerIdentity = encryptedRunnerIdentity;
	}

	if (executionId) {
		additionalData.executionId = executionId;
	}

	// Add the Response and Request so that this data can be accessed in the node
	additionalData.httpRequest = req;
	additionalData.httpResponse = res;

	const authService = Container.get(AuthService);
	additionalData.validateCookieAuth = async (token: string) => {
		const user = await authService.validateCookieToken(token);
		return toWebhookUser(user);
	};

	additionalData.getUserById = async (id: string) => {
		const user = await Container.get(UserRepository).findByIdWithRole(id);
		return user?.toIUser();
	};

	const oauth2FlowProxy = Container.get(OAuth2FlowProxy);
	additionalData.beginN8nOAuth2Flow = oauth2FlowProxy.begin.bind(oauth2FlowProxy);
	additionalData.completeN8nOAuth2Flow = async (code, state) =>
		await oauth2FlowProxy.complete(code, state, {
			method: req.method,
			url: req.originalUrl,
			ip: req.ip ?? '',
		});
	additionalData.refreshN8nOAuth2Flow = oauth2FlowProxy.refresh.bind(oauth2FlowProxy);

	// Captured here so `establishTriggerIdentity` seals the gate that admitted this
	// request, instead of resolving the resource a second time.
	let admittedBy:
		| {
				resource: string;
				grant?: OAuthResourceGrant;
				binding?: { sourceId: string; subject: string };
				token: string;
				context: SecurityContext;
		  }
		| undefined;

	// The token arrives in a header of the trigger's own choosing (`x-auth-token`, a
	// cookie), so the node hands it over and the surface stamps the inbound request itself.
	// An empty token still answers with the challenge, so a 401 always names the metadata.
	additionalData.validateN8nOAuth2Token = async (token: string, resourceUrl: string) => {
		const resource = await Container.get(ProtectedResourceRegistry).getByResourceUrl(resourceUrl);
		if (!resource) return { valid: false, reason: 'invalid_token' };

		const admission = Container.get(ResourceAdmission);
		const admitted = await admission.admitBearer(
			resource,
			{ method: req.method, url: req.originalUrl, ip: req.ip ?? '' },
			token,
		);
		if (!admitted.ok) {
			return {
				valid: false,
				reason: admitted.reason === 'insufficient_scope' ? 'insufficient_scope' : 'invalid_token',
				challenge: await admission.challenge(admitted),
			};
		}
		const { context } = admitted;

		req.ctx = { ...req.ctx, security: context };
		admittedBy = {
			resource: resourceUrl,
			grant: resource.getGrant?.(),
			binding: await bindingOf(context.subjectClaim),
			token,
			context,
		};
		const { subject } = context;
		return {
			valid: true,
			user: {
				id: subject.id,
				email: subject.email ?? '',
				firstName: subject.firstName ?? '',
				lastName: subject.lastName ?? '',
			},
		};
	};

	additionalData.establishTriggerIdentity = async (
		token: string,
		resource: string,
		subject?: string,
	) => {
		// The run re-verifies this token after the trigger stops listening, so it carries
		// the gate with it. Fall back to a lookup for callers that establish an identity
		// without going through `validateN8nOAuth2Token`.
		const grant =
			admittedBy?.resource === resource
				? admittedBy.grant
				: (await Container.get(ProtectedResourceRegistry).getByResourceUrl(resource))?.getGrant?.();

		if (!grant) {
			// Every trigger resource builds its grant with `triggerResourceGate`, so only a bug
			// gets here. A seal without a grant cannot re-take the admission decision later.
			Container.get(Logger).error('Cannot establish a trigger identity without a resource grant', {
				workflowId: workflow.id,
				resource,
			});
			throw new UnexpectedError('Cannot establish a trigger identity without a resource grant');
		}

		// The binding travels with the seal, so the worker gate re-checks its status without
		// a token. Only the admission that produced it knows it.
		const binding = admittedBy?.resource === resource ? admittedBy.binding : undefined;
		additionalData.encryptedRunnerIdentity = await Container.get(
			ExecutionContextService,
		).buildTriggerIdentityCredentials(token, resource, grant, subject, binding);

		// The node accepted the admitted identity here. A node can still refuse an admitted
		// token, for example the Chat trigger when another user is signed in.
		if (admittedBy?.resource === resource && admittedBy.token === token) {
			recordOAuthClientUse(res, admittedBy.context, token);
			// Use the subject that the admission verified, not the one the node passes.
			additionalData.triggerUserId = admittedBy.context.subject.id;
		}

		const runExecutionData = getRunExecutionData();
		if (runExecutionData) {
			await establishExecutionContext(workflow, runExecutionData, additionalData, executionMode);
		}
	};

	// Eager pre-execution credential-status gate. Uses the execution context that
	// `establishTriggerIdentity` already established (the triggering user's identity),
	// so the check runs on the request-handling main, before any enqueue. Returns
	// `undefined` when the dynamic-credentials module is disabled or no identity was
	// established, in which case the caller proceeds to execute normally.
	additionalData.checkTriggerCredentialStatus = async () => {
		const credentialCheckProxy = additionalData['dynamic-credentials']?.credentialCheckProxy;

		if (!credentialCheckProxy || !workflow.id) {
			return undefined;
		}
		const runExecutionData = getRunExecutionData();
		const executionContext =
			runExecutionData?.executionData?.runtimeData ??
			(additionalData.encryptedRunnerIdentity
				? {
						credentials: additionalData.encryptedRunnerIdentity,
					}
				: undefined);

		if (!executionContext) {
			return undefined;
		}

		if (!executionContext.credentials) {
			return undefined;
		}

		// Check only the nodes the firing trigger can actually reach, taken from THIS
		// executing workflow so the check is pinned to the running version (not a
		// diverging draft re-read from the DB). A disjoint branch or a second trigger's
		// chain isn't reachable, so it never demands accounts this run won't use.
		const rootNodes = [
			...getExecutableNodeNames(
				workflow.connectionsBySourceNode,
				workflow.connectionsByDestinationNode,
				workflowStartNode.name,
			),
		]
			.map((nodeName) => workflow.nodes[nodeName])
			.filter((node): node is INode => node !== undefined);

		return await credentialCheckProxy.checkCredentialStatus(workflow.id, executionContext, {
			rootNodes,
		});
	};

	return additionalData;
}

/**
 * Executes a webhook
 */
// eslint-disable-next-line complexity
export async function executeWebhook(
	workflow: Workflow,
	webhookData: IWebhookData,
	workflowData: IWorkflowBase,
	workflowStartNode: INode,
	executionMode: WorkflowExecuteMode,
	pushRef: string | undefined,
	runExecutionData: IRunExecutionData | undefined,
	executionId: string | undefined,
	req: WebhookRequest,
	res: express.Response,
	responseCallback: WebhookResponseCallback,
	destinationNode?: IDestinationNode,
	options?: {
		/**
		 * Identity of the builder who registered this test webhook, for a manual run that
		 * had to wait for a webhook and so never reached the point where a manual
		 * execution normally picks its identity up from the auth cookie. Only a fallback:
		 * a node that establishes its own carrier below still wins.
		 */
		encryptedRunnerIdentity?: string;
		/** Store recorded on the execution being resumed. Unset for a new execution. */
		storedAt?: ExecutionStorageLocation;
		/** Called before WorkflowRunner.run for an existing execution. */
		onResume?: () => void;
		/** For an engine v2 execution: the wait that the resume ends on the data plane. */
		engineResume?: EngineV2ResumeRequest;
	},
): Promise<string | undefined> {
	const responder = new WebhookResponder(responseCallback);

	// Get the nodeType to know which responseMode is set
	const nodeType = workflow.nodeTypes.getByNameAndVersion(
		workflowStartNode.type,
		workflowStartNode.typeVersion,
	);

	const additionalKeys: IWorkflowDataProxyAdditionalKeys = {
		// oxlint-disable-next-line typescript/no-deprecated -- Keep the alias for existing webhook expressions.
		$executionId: executionId,
	};

	const context = new WebhookExecutionContext(
		workflow,
		workflowStartNode,
		webhookData,
		executionMode,
		additionalKeys,
	);

	let project: Project;
	try {
		project = await Container.get(OwnershipService).getWorkflowProjectCached(workflowData.id);
	} catch {
		throw new NotFoundError('Cannot find workflow');
	}

	// Prepare everything that is needed to run the workflow
	const additionalData = await prepareWebhookAdditionalData({
		workflow,
		workflowStartNode,
		executionMode,
		executionId,
		projectId: project?.id,
		req,
		res,
		encryptedRunnerIdentity: options?.encryptedRunnerIdentity,
		getRunExecutionData: () => runExecutionData,
	});

	let preparedExecution: Promise<PreExecuteResult> | undefined;
	const prepareExecution: WorkflowRunner['prepareNewExecution'] = async (data, loadStaticData) => {
		preparedExecution ??= Container.get(WorkflowRunner).prepareNewExecution(data, loadStaticData);
		return await preparedExecution;
	};

	const isResume = executionId !== undefined;
	additionalData.checkExecutionAdmission = async () => {
		if (isResume) return { allowed: true };

		try {
			await prepareExecution(
				{ executionMode, workflowData, projectId: project?.id, projectType: project?.type },
				true,
			);
			return { allowed: true };
		} catch (error) {
			return { allowed: false, message: publicRefusalMessage(ensureError(error)) };
		}
	};

	const {
		responseMode: configuredResponseMode,
		responseCode,
		responseData,
		checkAllMainOutputs,
		responsePropertyName,
		responseContentType,
		responseBinaryPropertyName,
	} = evaluateResponseOptions(context, req);
	let responseMode = configuredResponseMode;

	if (!SUPPORTED_RESPONSE_MODES.has(responseMode)) {
		// If the mode is not known we error. Is probably best like that instead of using
		// the default that people know as early as possible (probably already testing phase)
		// that something does not resolve properly.
		const errorMessage = `The response mode '${responseMode}' is not valid!`;
		responder.respondWithError(new UnexpectedError(errorMessage));
		throw new InternalServerError(errorMessage);
	}

	/** Whether this run goes to the engine v2 data plane instead of the v1 path. */
	let routesToEngineV2 = false;
	/** The id of the v2 run, set before the webhook node runs. */
	let engineV2ExecutionId: ExecutionIdV2 | undefined;
	/** What the webhook node produced for a v2 run, until the dispatcher takes it. */
	let engineV2Payload: INodeExecutionData[][] | undefined;
	let pendingEngineV2Response: WebhookResponseWait | undefined;
	let runExecutionDataMerge = {};
	const engineV2Webhooks = Container.get(EngineV2Webhooks);
	let cleanupMultipartFiles: (() => Promise<void>) | undefined;
	try {
		// Before the node runs: a streaming node, and the chat, MCP and Agent365
		// triggers, answer the request themselves, so a later refusal could not send
		// the 400. Also before the request body is parsed, so no file is stored for a
		// run that will not start.
		routesToEngineV2 = engineV2Webhooks.handles(workflowData, executionMode);
		if (routesToEngineV2) {
			engineV2Webhooks.assertSupported({
				workflowStartNode,
				responseMode,
				executionId,
				formHasMorePages: formTriggerHasMorePages(workflowStartNode, workflow),
			});
			// A workflow that runs on engine v2 in this mode never starts on v1, so a
			// resume here names a v2 execution. Anything else is a bug.
			if (executionId !== undefined && !isExecutionIdV2(executionId)) {
				throw new UnexpectedError('An engine v2 resume needs a v2 execution id', {
					extra: { executionId },
				});
			}
			// Created before the node runs, so a file the node stores is written under
			// the path of its run from the start, and no rename is needed later. A
			// resume reuses the id of the waiting execution.
			engineV2ExecutionId = executionId ?? createExecutionIdV2();
			additionalData.executionId = engineV2ExecutionId;
		}

		if (
			req.method === 'POST' &&
			requiresMultipartFormData(workflowStartNode) &&
			req.contentType !== 'multipart/form-data'
		) {
			throw new UnsupportedMediaTypeError('Expected multipart/form-data');
		}

		cleanupMultipartFiles = await parseRequestBody(
			req,
			workflowStartNode,
			workflow,
			executionMode,
			additionalKeys,
		);

		// The widget loads history from one JSON response.
		const useLastNodeForChatHistory = shouldUseLastNodeForChatHistory(
			workflowStartNode.type,
			req.body,
			responseMode,
		);
		if (useLastNodeForChatHistory) responseMode = 'lastNode';

		// TODO: remove this hack, and make sure that execution data is properly created before the MCP trigger is executed
		if (
			[
				MCP_TRIGGER_NODE_TYPE,
				MICROSOFT_AGENT365_TRIGGER_NODE_TYPE,
				CHAT_TRIGGER_NODE_TYPE,
			].includes(workflowStartNode.type) ||
			shouldEstablishTriggerIdentity(workflowStartNode)
		) {
			// Initialize the data of the webhook node
			const nodeExecutionStack: IExecuteData[] = [];
			nodeExecutionStack.push({
				node: workflowStartNode,
				data: {
					main: [],
				},
				source: null,
			});
			runExecutionData =
				runExecutionData ??
				createRunExecutionData({
					executionData: {
						nodeExecutionStack,
					},
					...(executionMode === 'manual' && webhookData.userId
						? { manualData: { userId: webhookData.userId } }
						: {}),
				});
		}

		const invocationResult = await invokeWebhook({
			workflow,
			webhookData,
			workflowStartNode,
			additionalData,
			executionMode,
			runExecutionData,
			webhookType: ['formTrigger', 'form'].includes(nodeType.description.name) ? 'Form' : 'Webhook',
			responder,
		});

		if (invocationResult.failed && executionId !== undefined) return;

		const { webhookResultData } = invocationResult;
		runExecutionDataMerge = invocationResult.runExecutionDataChanges;
		if (routesToEngineV2) engineV2Payload = webhookResultData.workflowData;
		const binaryDataAccess = routesToEngineV2
			? []
			: await collectAllowedBinaryDataIds(
					(webhookResultData.workflowData ?? []).flatMap((slot) => slot ?? []),
					additionalData.binaryDataAccess,
					workflowData,
					runExecutionData?.binaryDataAccess,
				);

		if (cleanupMultipartFiles && webhookResultData.webhookResponse instanceof Readable) {
			deferCleanupUntilStreamEnds(webhookResultData.webhookResponse, res, cleanupMultipartFiles);
		} else {
			await cleanupMultipartFiles?.();
		}
		cleanupMultipartFiles = undefined;

		const responseHeaders = evaluateResponseHeaders(context);

		if (!res.headersSent && responseHeaders) {
			// Only set given headers if they haven't been sent yet, e.g. for streaming
			responseHeaders.applyToResponse(res);
		}

		const shouldContinueWorkflowExecution = handleImmediateWebhookResponse({
			webhookResultData,
			responseCode,
			responder,
		});
		if (!shouldContinueWorkflowExecution) return;

		// Reactive credential-status gate. Runs only once we know the workflow will
		// execute (workflowData is defined), so a falsy "Only Run If" short-circuits
		// above without surfacing a misleading 428. Once the webhook node has established
		// the triggering user's identity (n8nOAuth2 mode), block the run if any of that
		// user's resolvable (private) credentials are still unconnected, responding
		// 428 Precondition Required with the missing-credential list and a signed
		// connect link for each.
		const shouldContinueAfterCredentialGate = await checkTriggerCredentialGate({
			workflowStartNode,
			additionalData,
			res,
			responder,
		});
		if (!shouldContinueAfterCredentialGate) return;

		// For "onReceived" mode, we need to defer response sending until after the execution
		// is created, so that `$execution.id` is available in response data expressions.
		const shouldDeferOnReceivedResponse = responseMode === 'onReceived' && !responder.hasResponded;

		// Prepare execution data
		const { runExecutionData: preparedRunExecutionData, pinData } = prepareExecutionData(
			executionMode,
			workflowStartNode,
			webhookResultData,
			runExecutionData,
			runExecutionDataMerge,
			destinationNode,
			executionId,
			workflowData,
			webhookData.userId,
		);
		runExecutionData = preparedRunExecutionData;
		runExecutionData.binaryDataAccess = [
			...new Set([...(runExecutionData.binaryDataAccess ?? []), ...binaryDataAccess]),
		];

		const runData: IWorkflowExecutionDataProcess = {
			...(runExecutionData.binaryDataAccess.length > 0
				? { binaryDataAccess: runExecutionData.binaryDataAccess }
				: {}),
			executionMode,
			executionData: runExecutionData,
			pushRef,
			workflowData,
			pinData,
			projectId: project?.id,
			projectName: project?.name,
			projectType: project?.type,
			userId: webhookData.userId,
			encryptedRunnerIdentity: additionalData.encryptedRunnerIdentity,
			...(additionalData.triggerUserId ? { triggerUserId: additionalData.triggerUserId } : {}),
			callerAwaitsOutcome: IMMEDIATE_RESPONSE_MODES.has(responseMode) ? 'none' : 'response',
			// A queue worker can finish before this handler registers the response mode.
			forceFullExecutionData: useLastNodeForChatHistory,
			// v1 reads this from `executionData.startData`, which `prepareExecutionData`
			// sets, so carrying it here changes nothing for v1. Engine v2 has no way to
			// stop at a node, and its dispatcher refuses the run on this field.
			destinationNode,
		};

		// When resuming from a wait node, copy over the pushRef from the execution-data
		if (!runData.pushRef) {
			runData.pushRef = runExecutionData.pushRef;
		}

		const didPublishMcpRelay = await prepareMcpQueueExecution(
			workflowStartNode,
			req,
			webhookResultData,
			runData,
		);
		if (didPublishMcpRelay) return undefined;

		let responsePromise: IDeferredPromise<IN8nHttpFullResponse> | undefined;
		if (responseMode === 'responseNode' && !routesToEngineV2) {
			responsePromise = createDeferredPromise<IN8nHttpFullResponse>();
			// Mark the request as answered as soon as the node produces a response, before
			// `setupResponseNodePromise` starts writing it. Streaming offloaded binary data
			// takes time, and a node failing during that wait must not answer a second time.
			void responsePromise.promise.then(
				(response) => {
					if (response !== EXECUTION_ENDED_WITHOUT_RESPONSE) responder.markResponded();
				},
				() => {
					responder.markResponded();
				},
			);
			setupResponseNodePromise(
				responsePromise,
				res,
				responder,
				workflowStartNode,
				executionId,
				workflow,
				runExecutionData.binaryDataAccess,
			);
		}

		if (responseMode === 'streaming') {
			Container.get(Logger).debug(
				`Execution of workflow "${workflow.name}" from with ID ${executionId} is set to streaming`,
				{ executionId },
			);
			// TODO: Add check for streaming nodes here
			// On engine v2, the response registry writes the stream instead.
			if (!routesToEngineV2) runData.httpResponse = res;
			runData.streamingEnabled = true;
			// No `responder.respondWith()` here, unlike the formPage and hostedChat
			// branches: streaming requires the trigger to have taken over the
			// response itself, so it returns `noWebhookResponse: true` (see
			// `Webhook.node.ts` and `ChatTrigger.node.ts`) and the handler for
			// that above has already answered. Calling back here would answer a
			// second time.
			responder.markResponded();
		}

		if (engineV2ExecutionId !== undefined) {
			// Before the run, because a short workflow answers before `startExecution`
			// returns and nothing replays a missed response.
			if (
				responseMode === 'lastNode' ||
				responseMode === 'responseNode' ||
				responseMode === 'streaming'
			) {
				// Loaded here, because only an engine v2 run needs the module code.
				const { EngineV2WebhookResponseRegistry } = await import(
					'@/modules/engine-v2/webhook-response/webhook-response-registry.service.js'
				);
				// The registry writes to `res` only when the expectation is `stream`.
				pendingEngineV2Response = await Container.get(
					EngineV2WebhookResponseRegistry,
				).waitForResponse(engineV2ExecutionId, toResponseExpectation(responseMode), res);
				runData.engineV2Response = { responseMode };
			}
			// The files the node stored are under this id, so the run must use it.
			runData.engineV2ExecutionId = engineV2ExecutionId;
		}

		const tracingContext = extractTracingContext(req.headers, additionalData.otel);
		if (tracingContext) runData.tracingContext = tracingContext;

		// From here the dispatcher owns the payload: it deletes the files when the
		// data plane does not accept the run.
		engineV2Payload = undefined;

		if (executionId) options?.onResume?.();

		// Start now to run the workflow
		executionId = await Container.get(WorkflowRunner).run(
			runData,
			true,
			!responder.hasResponded && !shouldDeferOnReceivedResponse,
			// An execution id here means we are resuming one that is waiting on this webhook
			executionId
				? {
						executionId,
						expectedStatus: 'waiting',
						storedAt: options?.storedAt,
						engineResume: options?.engineResume,
					}
				: undefined,
			responsePromise,
			prepareExecution,
		);

		/**
		 * We track the webhook response mode so that `WorkflowRunner` can decide whether it
		 * needs to fetch full execution data from the DB when a job finishes in scaling mdoe.
		 *
		 * A v2 run has no control-plane execution to record it against, and its
		 * response comes back over the execution channel, not from a queue job,
		 * so there is nothing to track.
		 */
		if (!routesToEngineV2 && !isExecutionIdHp(executionId)) {
			Container.get(ActiveExecutions).setResponseMode(executionId, responseMode);
		}

		if (shouldDeferOnReceivedResponse) {
			// oxlint-disable-next-line typescript/no-deprecated
			additionalKeys.$executionId = executionId;
			additionalKeys.$execution = {
				id: executionId,
				mode: executionMode === 'manual' ? 'test' : 'production',
				resumeUrl: `${additionalData.webhookWaitingBaseUrl}/${executionId}`,
				resumeFormUrl: `${additionalData.formWaitingBaseUrl}/${executionId}`,
			};
			const evaluatedResponseData =
				context.evaluateComplexWebhookDescriptionExpression<string>('responseData');

			const responseBody = extractWebhookOnReceivedResponse(
				evaluatedResponseData,
				webhookResultData,
			);
			const webhookResponse = createStaticResponse(responseBody, responseCode, responseHeaders);
			responder.respondWith(webhookResponse);
		}

		Container.get(EventService).emit('workflow-executed', {
			workflowId: workflowData.id,
			workflowName: workflowData.name,
			executionId,
			projectId: project.id,
			projectName: project.name,
			source: 'webhook',
		});

		if (responseMode === 'formPage' && !responder.hasResponded) {
			const formUrl = new URL(`${additionalData.formWaitingBaseUrl}/${executionId}`);
			if (runExecutionData.resumeToken) {
				formUrl.searchParams.set(WAITING_TOKEN_QUERY_PARAM, runExecutionData.resumeToken);
			}
			res.send({ formWaitingUrl: formUrl.toString() });
			process.nextTick(() => res.end());
			// See handleHostedChatResponse: the callback is the contract, not the write.
			responder.respondWithNoResponse();
		}

		handleHostedChatResponse(
			res,
			responseMode,
			executionId,
			responder,
			runExecutionData?.resumeToken,
		);

		Container.get(Logger).debug(
			`Started execution of workflow "${workflow.name}" from webhook with execution ID ${executionId}`,
			{ executionId },
		);

		if (routesToEngineV2 && responseMode === 'onReceived') return executionId;

		/**
		 * A callback to handle the pending execution response from the data plane.
		 * Returns the run data when it arrives. Otherwise, it sends the response
		 * channel error or a 504 timeout to the webhook caller.
		 */
		const waitForDataPlaneRun = async (waiting: WebhookResponseWait) => {
			const outcome = await waiting.outcome;
			if (outcome.status === 'response') {
				if (!isHttpFullResponse(outcome.response)) {
					throw new UnexpectedError('Engine v2 produced an invalid webhook response');
				}

				responder.markResponded();
				await sendResponseNodeResponse(
					outcome.response,
					res,
					responder,
					workflowStartNode,
					executionId,
					workflow,
				);
				return undefined;
			}

			if (outcome.status === 'completed' || outcome.status === 'failed') {
				if (outcome.status === 'completed' && responseMode === 'responseNode') {
					responder.respondWith({ data: undefined, responseCode });
					return undefined;
				}

				return await engineV2Webhooks.toRun(outcome, executionMode);
			}

			const errorResponse = toUnansweredRunResponse(outcome);
			Container.get(Logger).warn(errorResponse.logMessage, {
				executionId,
				workflowId: workflowData.id,
				...(outcome.status === 'undeliverable' ? { error: outcome.error } : {}),
			});
			// The webhook node can answer before the execution starts. Do not send a
			// second response when the execution response later settles. A streaming
			// request is marked as answered, and the registry ends its stream.
			if (!responder.hasResponded) {
				responder.respondWith({
					data: { message: errorResponse.responseMessage },
					responseCode: errorResponse.responseCode,
				});
			}

			return undefined;
		};

		// A run that fails before it starts, e.g. on a credential check, is finalized and
		// removed before `run()` returns, so there is no execution left to wait on.
		// HP Engine runs live in wfrt-rs, never in ActiveExecutions: they are awaited below.
		if (
			!pendingEngineV2Response &&
			!isExecutionIdHp(executionId) &&
			!Container.get(ActiveExecutions).has(executionId)
		) {
			if (!responder.hasResponded) {
				Container.get(Logger).warn('Webhook execution failed before it started', {
					executionId,
					workflowId: workflowData.id,
					responseMode,
				});
				responder.respondWith({ data: { message: 'Error in workflow' }, responseCode: 500 });
			}
			return executionId;
		}

		// Get a promise which resolves when the workflow did execute and send then response.
		// Engine v2 keeps no control-plane execution to wait on, so its answer comes
		// off the response channel, shaped like the run the handler below reads.
		const executePromise = pendingEngineV2Response
			? waitForDataPlaneRun(pendingEngineV2Response)
			: isExecutionIdHp(executionId)
				? Container.get(HpEngineDispatcher).waitForRun(executionId, executionMode)
				: Container.get(ActiveExecutions).getPostExecutePromise(executionId);

		const { parentExecution } = runExecutionData;
		if (WorkflowHelpers.shouldRestartParentExecution(parentExecution)) {
			// on child execution completion, resume parent execution
			void Container.get(WaitTracker).resumeParentExecution(
				parentExecution,
				executePromise,
				{ executionId, workflowId: workflowData.id },
				workflowData,
			);
		}

		if (!responder.hasResponded) {
			executePromise
				.then(async (runData) => {
					if (runData === undefined) {
						if (!responder.hasResponded) {
							responder.respondWith({
								data: {
									message: 'Workflow executed successfully but no data was returned',
								},
								responseCode,
							});
						}
						return undefined;
					}

					if (pinData) {
						runData.data.resultData.pinData = pinData;
					}

					const lastNodeTaskData = WorkflowHelpers.getLastExecutedNodeData(runData);
					if (runData.data.resultData.error || lastNodeTaskData?.error !== undefined) {
						if (!responder.hasResponded) {
							// The node that failed is not named in the response, so log it here:
							// this is the only channel where naming it is safe.
							Container.get(Logger).warn('Webhook execution failed before a response was sent', {
								executionId,
								workflowId: workflowData.id,
								responseMode,
								lastNodeExecuted: runData.data.resultData.lastNodeExecuted,
							});
							responder.respondWith({
								data: {
									message: 'Error in workflow',
								},
								responseCode: 500,
							});
						}
						return runData;
					}

					// An HP Engine run never signals `responsePromise`: answer from the
					// Respond to Webhook node's output in the run the engine returned.
					if (responseMode === 'responseNode' && executionId && isExecutionIdHp(executionId)) {
						if (!responder.hasResponded) {
							responder.respondWith(hpRespondNodeResponse(workflowData, runData, responseCode));
						}
						return undefined;
					}

					// In v1 `responseNode` mode, `responsePromise` sends the response.
					if (responseMode === 'responseNode' && responsePromise) {
						await Promise.allSettled([responsePromise.promise]);
						if (!responder.hasResponded) {
							// The execution succeeded but never reached the Respond to Webhook node,
							// so answer here rather than leaving the caller waiting.
							responder.respondWith({ data: undefined, responseCode });
						}
						return undefined;
					}

					if (lastNodeTaskData === undefined) {
						if (!responder.hasResponded) {
							responder.respondWith({
								data: {
									message:
										'Workflow executed successfully but the last node did not return any data',
								},
								responseCode,
							});
						}
						return runData;
					}

					if (responder.hasResponded) {
						return runData;
					}

					const result = await extractWebhookLastNodeResponse(
						responseData as WebhookResponseData,
						lastNodeTaskData,
						checkAllMainOutputs,
						{
							responsePropertyName,
							responseContentType,
							responseBinaryPropertyName,
							binaryDataAccess: {
								workflowId: workflow.id,
								grantedIds: runData.data.binaryDataAccess,
							},
						},
					);

					if (!result.ok) {
						responder.respondWithError(result.error);
						return runData;
					}

					const response = result.result;
					// Apply potential content-type override
					if (response.contentType) {
						responseHeaders.set('content-type', response.contentType);
					}

					responder.respondWith(
						response.type === 'static'
							? createStaticResponse(response.body, responseCode, responseHeaders)
							: createStreamResponse(response.stream, responseCode, responseHeaders),
					);
					return runData;
				})
				.catch((e: unknown) => {
					const error = ensureError(e);
					Container.get(ErrorReporter).error(error, { executionId });

					if (!responder.hasResponded) {
						responder.respondWithError(
							new OperationalError('There was a problem executing the workflow', {
								cause: error,
							}),
						);
					}

					const internalServerError = new InternalServerError(error.message, error);
					if (error instanceof ExecutionCancelledError) internalServerError.level = 'warning';
					throw internalServerError;
				});
		}
		return executionId;
	} catch (e: unknown) {
		// Nothing will ever answer this one, so stop waiting for it.
		pendingEngineV2Response?.release();

		const error = ensureError(e);
		const policyResponseError = toPublicPolicyResponseError(error);
		if (error instanceof PolicyCheckFailedError) {
			Container.get(ErrorReporter).error(error, { executionId });
		}
		const streamOpen = responseMode === 'streaming' && res.headersSent && !res.writableEnded;
		if (policyResponseError && streamOpen) {
			writeStreamChunk(
				res,
				createErrorChunk(policyResponseError.message, workflowStartNode.id, workflowStartNode.name),
			);
			res.end();
			if (responder.hasResponded) throw policyResponseError;
			return;
		}
		if (policyResponseError) ResponseHelper.setRetryAfterHeader(res, policyResponseError);

		// The trigger already sent the stream headers, so no error response can
		// follow. End the stream, or the caller waits for chunks that never come.
		if (routesToEngineV2 && streamOpen) {
			res.end();
		}

		let responseError: Error;
		if (policyResponseError) {
			responseError = policyResponseError;
		} else if (error instanceof ResponseError && error.httpStatusCode < 500) {
			responseError = error;
		} else if (routesToEngineV2 && error instanceof UserError) {
			// The v2 path never falls back to v1, so its reason is the answer. The
			// branch below would replace it with a generic 500 and report it as a bug.
			responseError = new BadRequestError(error.message);
		} else {
			Container.get(ErrorReporter).error(error, { executionId });
			responseError = new OperationalError('There was a problem executing the workflow', {
				cause: error,
			});
		}
		if (responder.hasResponded) throw responseError;
		responder.respondWithError(responseError);
		return;
	} finally {
		await cleanupMultipartFiles?.();
		// The run never reached the dispatcher, so no run uses the files that the
		// webhook node stored.
		if (engineV2Payload !== undefined) {
			await Container.get(EngineV2PayloadFiles).discard(engineV2Payload);
		}
	}
}

/**
 * Evaluates the response mode, code and data for a webhook node
 */
function evaluateResponseOptions(context: WebhookExecutionContext, req: WebhookRequest) {
	const { workflow, workflowStartNode } = context;

	//check if response mode should be set automatically, e.g. multipage form
	const responseMode =
		autoDetectResponseMode(workflowStartNode, workflow, req.method) ??
		context.evaluateSimpleWebhookDescriptionExpression<WebhookResponseMode>(
			'responseMode',
			undefined,
			'onReceived',
		)!;

	const responseCode = context.evaluateSimpleWebhookDescriptionExpression<number>(
		'responseCode',
		undefined,
		200,
	)!;

	// This parameter is used for two different purposes:
	// 1. as arbitrary string input defined in the workflow in the "respond immediately" mode,
	// 2. as well as WebhookResponseData config in all the other modes
	const responseData = context.evaluateComplexWebhookDescriptionExpression<
		WebhookResponseData | string
	>('responseData', undefined, 'firstEntryJson');

	// This is needed for backward compatibility, where only the first main output was checked for data.
	// We want to keep existing behavior for webhooks, but change for chat triggers, where checking all main outputs makes more sense.
	// We can unify the behavior in the next major release and get rid of this flag
	const checkAllMainOutputs = workflowStartNode.type === CHAT_TRIGGER_NODE_TYPE;

	const responsePropertyName =
		context.evaluateSimpleWebhookDescriptionExpression<string>('responsePropertyName');

	const responseContentType =
		context.evaluateSimpleWebhookDescriptionExpression<string>('responseContentType');

	const responseBinaryPropertyName = context.evaluateSimpleWebhookDescriptionExpression<string>(
		'responseBinaryPropertyName',
		undefined,
		'data',
	);

	return {
		responseMode,
		responseCode,
		responseData,
		checkAllMainOutputs,
		responsePropertyName,
		responseContentType,
		responseBinaryPropertyName,
	};
}

function requiresMultipartFormData(node: INode): boolean {
	if (node.type === FORM_TRIGGER_NODE_TYPE) return true;
	if (node.type === FORM_NODE_TYPE) return node.parameters.operation !== 'completion';
	if (node.type === WAIT_NODE_TYPE) return node.parameters.resume === 'form';

	return (
		node.parameters.operation === SEND_AND_WAIT_OPERATION &&
		node.parameters.responseType === 'customForm'
	);
}

function isParsableContentType(contentType: string | undefined): boolean {
	if (!contentType) return false;

	return (
		contentType.startsWith('application/json') ||
		contentType.startsWith('text/plain') ||
		contentType.startsWith('application/x-www-form-urlencoded') ||
		contentType.endsWith('/xml') ||
		contentType.endsWith('+xml')
	);
}

/**
 * Parses the request body (form, xml, json, form-urlencoded, etc.) if needed
 * into the `req.body` property.
 */
async function parseRequestBody(
	req: WebhookRequest,
	workflowStartNode: INode,
	workflow: Workflow,
	executionMode: WorkflowExecuteMode,
	additionalKeys: IWorkflowDataProxyAdditionalKeys,
) {
	let binaryData: string | number | boolean | unknown[] | undefined;

	const nodeVersion = workflowStartNode.typeVersion;
	if (nodeVersion === 1) {
		// binaryData option is removed in versions higher than 1
		binaryData = workflow.expression.getSimpleParameterValue(
			workflowStartNode,
			'={{$parameter["options"]["binaryData"]}}',
			executionMode,
			additionalKeys,
			undefined,
			false,
		);
	}

	// if `Webhook` or `Wait` node, and binaryData is enabled, skip pre-parse the request-body
	// always falsy for versions higher than 1
	if (binaryData) {
		return;
	}

	const { contentType } = req;
	if (contentType === 'multipart/form-data') {
		const { body, cleanup } = await parseFormData(req);
		req.body = body;
		return cleanup;
	}

	if (nodeVersion > 1 && !isParsableContentType(contentType)) return undefined;

	await parseBody(req);

	return undefined;
}

/**
 * Evaluates the `responseHeaders` parameter of a webhook node
 */
function evaluateResponseHeaders(context: WebhookExecutionContext): WebhookResponseHeaders {
	const headers = new WebhookResponseHeaders();

	if (context.webhookData.webhookDescription.responseHeaders === undefined) {
		return headers;
	}

	const evaluatedHeaders =
		context.evaluateComplexWebhookDescriptionExpression<WebhookNodeResponseHeaders>(
			'responseHeaders',
		);
	if (evaluatedHeaders) {
		headers.addFromNodeHeaders(evaluatedHeaders);
	}

	return headers;
}

/**
 * Either return the original message, or a generic one if we don't want to surface the underlying cause.
 *
 * ONLY EXPORTED FOR TESTING.
 *
 * @param error the error being handled
 */
export function _privateGetWebhookErrorMessage(
	error: unknown,
	webhookType: 'Form' | 'Webhook',
): string {
	// if workflow started manually, show an actual error message
	if (error instanceof NodeOperationError && error.type === 'manual-form-test') {
		return error.message;
	}
	// if the error relates to a configuration error on the workflow, surface it
	if (error instanceof WorkflowConfigurationError) {
		return error.message;
	}
	return `Workflow ${webhookType} Error: Workflow could not be started!`;
}

/** What to answer when an engine v2 run ends without a node's answer. */
function toUnansweredRunResponse(
	outcome: Extract<WebhookRunOutcome, { status: 'undeliverable' | 'cancelled' | 'timeout' }>,
): { logMessage: string; responseMessage: string; responseCode: number } {
	switch (outcome.status) {
		case 'undeliverable':
			return {
				logMessage: 'Could not deliver an engine v2 webhook response',
				responseMessage: outcome.error.message,
				responseCode: 500,
			};
		case 'cancelled':
			return {
				logMessage: 'An engine v2 webhook run was cancelled',
				responseMessage: 'The execution was cancelled',
				responseCode: 500,
			};
		case 'timeout':
			return {
				logMessage: 'No answer arrived for an engine v2 webhook run',
				responseMessage: 'The workflow did not answer in time',
				responseCode: 504,
			};
	}
}

export function extractTracingContext(
	headers: IncomingHttpHeaders,
	otel: IWorkflowExecuteAdditionalData['otel'],
): IWorkflowExecutionDataProcess['tracingContext'] {
	const tracingContext: NonNullable<IWorkflowExecutionDataProcess['tracingContext']> = {};

	const { traceparent, tracestate } = headers;
	if (
		typeof traceparent === 'string' &&
		/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/.test(traceparent)
	) {
		tracingContext.traceparent = traceparent;
		tracingContext.tracestate =
			typeof tracestate === 'string' && tracestate.length <= 512 ? tracestate : undefined;
	}

	const baggage = otel?.extractInboundBaggage(headers.baggage);
	if (baggage) tracingContext.baggage = baggage;

	return tracingContext.traceparent || tracingContext.baggage ? tracingContext : undefined;
}

/**
 * The response a Respond to Webhook node gave in an HP Engine run, read from its output
 * items: the first item for `firstIncomingItem` (and body modes the engine already
 * evaluated into its output), every item for `allIncomingItems`.
 */
function hpRespondNodeResponse(
	workflowData: IWorkflowBase,
	runData: IRun,
	defaultCode: number,
): { data: IDataObject | IDataObject[] | undefined; responseCode: number } {
	const respondNode = workflowData.nodes.find(
		(node) =>
			node.type === 'n8n-nodes-base.respondToWebhook' &&
			runData.data.resultData.runData[node.name] !== undefined,
	);
	if (!respondNode) return { data: undefined, responseCode: defaultCode };
	const runs = runData.data.resultData.runData[respondNode.name];
	const items: INodeExecutionData[] = runs[runs.length - 1]?.data?.main?.[0] ?? [];
	const options = (respondNode.parameters.options ?? {}) as { responseCode?: unknown };
	const responseCode =
		typeof options.responseCode === 'number' ? options.responseCode : defaultCode;
	if (respondNode.parameters.respondWith === 'allIncomingItems') {
		return { data: items.map((item) => item.json), responseCode };
	}
	return { data: items[0]?.json, responseCode };
}
