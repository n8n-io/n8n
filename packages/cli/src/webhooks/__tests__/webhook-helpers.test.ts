import { Logger } from '@n8n/backend-common';
import {
	EventService,
	JwtService,
	Publisher,
	type WorkflowPublishedDataService,
	type WorkflowVersionedSettingsService,
} from '@n8n/backend-services';
import {
	OAuth2FlowProxy,
	type ProtectedResource,
	ProtectedResourceRegistry,
} from '@n8n/backend-services/auth';
import { mockInstance } from '@n8n/backend-test-utils';
import {
	EngineConfig,
	ExecutionsConfig,
	type ExpressionEngineConfig,
	type WorkflowsConfig,
} from '@n8n/config';
import type {
	IExecutionResponse,
	Project,
	WebhookEntity,
	WorkflowEntity,
	WorkflowRepository,
} from '@n8n/db';
import { Person, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	ResourceAdmission,
	SsoNotAvailableError,
	SYSTEM_TRUSTED_SOURCE_ID,
	TrustedSourceStore,
	type Refused,
	type TrustedSource,
} from '@n8n/inbound-auth';
import type { Principal, SecurityContext } from '@n8n/permissions';
import type { EndedMessage, ExecutionResponse } from '@n8n/engine';
import express from 'express';
import {
	BinaryDataService,
	ErrorReporter,
	establishExecutionContext,
	ExecutionContextService,
	getHtmlSandboxCSP,
	isWebhookHtmlSandboxingDisabled,
	PLACEHOLDER_EMPTY_EXECUTION_ID,
	type StorageConfig,
	WAITING_TOKEN_QUERY_PARAM,
} from 'n8n-core';

import type { ExecutionResponseReceiver } from '@/modules/engine-v2/execution-channel/execution-response-receiver';

vi.mock('n8n-core', async () => ({
	...(await vi.importActual<typeof import('n8n-core')>('n8n-core')),
	isWebhookHtmlSandboxingDisabled: vi.fn(),
	getHtmlSandboxCSP: vi.fn(),
}));
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type {
	INode,
	INodeType,
	INodeTypes,
	IDataObject,
	IWebhookResponseData,
	WebhookResponseMode,
	IN8nHttpFullResponse,
	IWorkflowBase,
	IRunExecutionData,
	IExecuteData,
	ITaskData,
	IWebhookData,
	IWorkflowExecuteAdditionalData,
	CredentialCheckResult,
	IRun,
	IExecuteResponsePromiseData,
	IDestinationNode,
} from 'n8n-workflow';
import {
	FORM_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	WAIT_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	MCP_TRIGGER_NODE_TYPE,
	WorkflowConfigurationError,
	NodeOperationError,
	MICROSOFT_AGENT365_TRIGGER_NODE_TYPE,
	SEND_AND_WAIT_OPERATION,
	createRunExecutionData,
	ExpressionError,
	Workflow,
	WorkflowExpression,
} from 'n8n-workflow';
import { Readable } from 'stream';
import { mock, type MockProxy } from 'vitest-mock-extended';

import { AdmissionLimitError } from '@/errors/admission-limit.error';
import { ActiveExecutions } from '@/active-executions';
import { AuthService } from '@/auth/auth.service';
import { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import * as ExecutionLifecycleHooks from '@/execution-lifecycle/execution-lifecycle-hooks';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import type {
	CredentialsPermissionChecker,
	PreExecuteResult,
} from '@/executions/pre-execution-checks';
import { PreExecuteBlockedError } from '@/errors/pre-execute-blocked.error';
import type { ExternalHooks } from '@/external-hooks';
import type { EngineV2ResumeRequest } from '@/interfaces';
import { rawBodyReader } from '@/middlewares';
import type { NodeTypes } from '@/node-types';
import {
	type ResponseError,
	BadRequestError,
	OperationalError,
	UnexpectedError,
	UserError,
} from '@n8n/errors';
import { PolicyCheckFailedError } from '@/policy/policy-check-failed.error';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { PoolConfigService } from '@/scaling/pool-config.service.ee';
import { ScalingService } from '@/scaling/scaling.service';
import type { Job } from '@/scaling/scaling.types';
import { WebhookResponseRelay } from '@/scaling/webhook-response-relay';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import { EngineV2WebhookResponseRegistry } from '@/modules/engine-v2/webhook-response/webhook-response-registry.service';
import { OAuthClientUsageService } from '@/modules/oauth-server/oauth-client-usage.service';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowStatisticsService } from '@/services/workflow-statistics.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowRunner } from '@/workflow-runner';
import type { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import type { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';
import {
	createLargeTempFile,
	disconnectBeforeResponse,
	failingStream,
	readFirstChunkAndDisconnect,
	readWholeBody,
	startServer,
	waitForClose,
} from '@test/file-stream-server';

import { EXECUTION_ENDED_WITHOUT_RESPONSE } from '../constants';
import { LiveWebhooks } from '../live-webhooks';
import {
	autoDetectResponseMode,
	shouldUseLastNodeForChatHistory,
	handleFormRedirectionCase,
	setupResponseNodePromise,
	prepareExecutionData,
	handleHostedChatResponse,
	executeWebhook,
	_privateGetWebhookErrorMessage,
	invokeWebhook,
	handleImmediateWebhookResponse,
	checkTriggerCredentialGate,
	extractTracingContext,
} from '../webhook-helpers';
import { WebhookResponder, type WebhookResponseCallback } from '../webhook-responder';
import { createWebhookHandlerFor } from '../webhook-request-handler';
import { isWebhookResponse, isWebhookStaticResponse } from '../webhook-response';
import { WebhookService } from '../webhook.service';
import type { IWebhookResponseCallbackData, WebhookRequest } from '../webhook.types';

vi.mock('stream/promises', async (importOriginal) => ({
	...(await importOriginal<typeof import('stream/promises')>()),
	finished: vi.fn(),
}));

describe('autoDetectResponseMode', () => {
	let workflow: MockProxy<Workflow>;

	beforeEach(() => {
		workflow = mock<Workflow>();
		workflow.nodes = {};
	});

	test('should return hostedChat when start node is CHAT_TRIGGER_NODE_TYPE, method is POST, and public is true', () => {
		const workflowStartNode = mock<INode>({
			type: CHAT_TRIGGER_NODE_TYPE,
			parameters: { options: { responseMode: 'responseNodes' } },
		});
		const result = autoDetectResponseMode(workflowStartNode, workflow, 'POST');
		expect(result).toBe('hostedChat');
	});

	test('should return formPage for an enabled form child after a disabled child', () => {
		const workflowStartNode = mock<INode>({ type: FORM_TRIGGER_NODE_TYPE, name: 'startNode' });
		workflow.getChildNodes.mockReturnValue(['disabledChild']);
		workflow.nodes.disabledChild = mock<INode>({ type: FORM_NODE_TYPE, disabled: true });
		expect(autoDetectResponseMode(workflowStartNode, workflow, 'POST')).toBeUndefined();

		workflow.getChildNodes.mockReturnValue(['disabledChild', 'enabledChild']);
		workflow.nodes.enabledChild = mock<INode>({ type: FORM_NODE_TYPE, disabled: false });

		expect(autoDetectResponseMode(workflowStartNode, workflow, 'POST')).toBe('formPage');
	});

	test('should return undefined if start node is WAIT_NODE_TYPE with resume not equal to form', () => {
		const workflowStartNode = mock<INode>({
			type: WAIT_NODE_TYPE,
			parameters: { resume: 'webhook' },
		});
		const result = autoDetectResponseMode(workflowStartNode, workflow, 'POST');
		expect(result).toBeUndefined();
	});

	test('should return responseNode when start node is FORM_NODE_TYPE and method is POST', () => {
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			name: 'startNode',
			parameters: {},
		});
		workflow.getChildNodes.mockReturnValue(['childNode']);
		workflow.nodes.childNode = mock<INode>({
			type: WAIT_NODE_TYPE,
			parameters: { resume: 'form' },
			disabled: false,
		});
		const result = autoDetectResponseMode(workflowStartNode, workflow, 'POST');
		expect(result).toBe('responseNode');
	});

	test('should return responseNode when a matching child follows a non-matching child', () => {
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			name: 'startNode',
			parameters: {},
		});
		workflow.getChildNodes.mockReturnValue(['disabledChild', 'enabledChild']);
		workflow.nodes.disabledChild = mock<INode>({ type: WAIT_NODE_TYPE, disabled: true });
		workflow.nodes.enabledChild = mock<INode>({
			type: WAIT_NODE_TYPE,
			parameters: { resume: 'form' },
			disabled: false,
		});
		const result = autoDetectResponseMode(workflowStartNode, workflow, 'POST');
		expect(result).toBe('responseNode');
	});

	test('should return formPage when start node is FORM_NODE_TYPE and method is POST and there is a following FORM_NODE_TYPE node', () => {
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			name: 'startNode',
			parameters: {},
		});
		workflow.getChildNodes.mockReturnValue(['childNode']);
		workflow.nodes.childNode = mock<INode>({
			type: FORM_NODE_TYPE,
			parameters: {
				operation: 'completion',
			},
			disabled: false,
		});
		const result = autoDetectResponseMode(workflowStartNode, workflow, 'POST');
		expect(result).toBe('formPage');
	});

	test('should return undefined when start node is FORM_NODE_TYPE with no other form child nodes', () => {
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			name: 'startNode',
			parameters: {},
		});
		workflow.getChildNodes.mockReturnValue([]);
		const result = autoDetectResponseMode(workflowStartNode, workflow, 'POST');
		expect(result).toBeUndefined();
	});

	test('should return undefined for non-matching node type and method', () => {
		const workflowStartNode = mock<INode>({ type: 'someOtherNodeType', parameters: {} });
		const result = autoDetectResponseMode(workflowStartNode, workflow, 'GET');
		expect(result).toBeUndefined();
	});
});

describe('shouldUseLastNodeForChatHistory', () => {
	const historyRequest = { action: 'loadPreviousSession', sessionId: 's1' };

	test.each<[WebhookResponseMode, boolean]>([
		['streaming', true],
		['hostedChat', true],
		['lastNode', true],
		['responseNode', false],
	])('uses the last node for %s chat history: %s', (responseMode, usesLastNode) => {
		expect(
			shouldUseLastNodeForChatHistory(CHAT_TRIGGER_NODE_TYPE, historyRequest, responseMode),
		).toBe(usesLastNode);
	});

	test.each([
		{ label: 'no body', body: undefined },
		{ label: 'a null body', body: null },
		{ label: 'a text body', body: JSON.stringify(historyRequest) },
		{ label: 'an array body', body: [historyRequest] },
		{ label: 'an array action', body: { action: [historyRequest.action] } },
	])('keeps the mode for $label', ({ body }) => {
		expect(shouldUseLastNodeForChatHistory(CHAT_TRIGGER_NODE_TYPE, body, 'streaming')).toBe(false);
	});
});

describe('handleFormRedirectionCase', () => {
	test('should return data unchanged if start node is WAIT_NODE_TYPE with resume not equal to form', () => {
		const data: IWebhookResponseCallbackData = {
			responseCode: 302,
			headers: { location: 'http://example.com' },
		};
		const workflowStartNode = mock<INode>({
			type: WAIT_NODE_TYPE,
			parameters: { resume: 'webhook' },
		});
		const result = handleFormRedirectionCase(data, workflowStartNode);
		expect(result).toEqual(data);
	});

	test('should modify data if start node type matches and responseCode is a redirect', () => {
		const data: IWebhookResponseCallbackData = {
			responseCode: 302,
			headers: { location: 'http://example.com' },
		};
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			parameters: {},
		});
		const result = handleFormRedirectionCase(data, workflowStartNode);
		expect(result.responseCode).toBe(200);
		expect(result.data).toEqual({ redirectURL: 'http://example.com' });
		expect((result?.headers as IDataObject)?.location).toBeUndefined();
	});

	test('should not modify data if location header is missing', () => {
		const data: IWebhookResponseCallbackData = { responseCode: 302, headers: {} };
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			parameters: {},
		});
		const result = handleFormRedirectionCase(data, workflowStartNode);
		expect(result).toEqual(data);
	});

	test('should block javascript: URLs for security', () => {
		const data: IWebhookResponseCallbackData = {
			responseCode: 302,
			headers: { location: 'javascript:alert(document.domain)' },
		};
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			parameters: {},
		});
		const result = handleFormRedirectionCase(data, workflowStartNode);
		expect(result.responseCode).toBe(200);
		expect(result.data).toBeUndefined();
		expect((result?.headers as IDataObject)?.location).toBeUndefined();
	});

	test('should block data: URLs for security', () => {
		const data: IWebhookResponseCallbackData = {
			responseCode: 302,
			headers: { location: 'data:text/html,<script>alert(1)</script>' },
		};
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			parameters: {},
		});
		const result = handleFormRedirectionCase(data, workflowStartNode);
		expect(result.responseCode).toBe(200);
		expect(result.data).toBeUndefined();
		expect((result?.headers as IDataObject)?.location).toBeUndefined();
	});

	test('should allow https: URLs', () => {
		const data: IWebhookResponseCallbackData = {
			responseCode: 302,
			headers: { location: 'https://example.com/callback' },
		};
		const workflowStartNode = mock<INode>({
			type: FORM_NODE_TYPE,
			parameters: {},
		});
		const result = handleFormRedirectionCase(data, workflowStartNode);
		expect(result.responseCode).toBe(200);
		expect(result.data).toEqual({ redirectURL: 'https://example.com/callback' });
	});
});

describe('setupResponseNodePromise', () => {
	const workflowId = 'test-workflow-id';
	const executionId = 'test-execution-id';
	const res = mock<express.Response>();
	const responseCallback = vi.fn();
	const workflowStartNode = mock<INode>();
	const workflow = mock<Workflow>({ id: workflowId });
	const binaryDataService = mockInstance(BinaryDataService);
	const binaryDataAccessService = mockInstance(BinaryDataAccessService);
	const webhookResponseRelay = mockInstance(WebhookResponseRelay);
	const errorReporter = mockInstance(ErrorReporter);
	const logger = mockInstance(Logger);

	let responsePromise: IDeferredPromise<IN8nHttpFullResponse>;

	beforeEach(() => {
		vi.resetAllMocks();

		vi.mocked(isWebhookHtmlSandboxingDisabled).mockReturnValue(false);
		vi.mocked(getHtmlSandboxCSP).mockReturnValue('sandbox allow-forms allow-scripts');

		responsePromise = createDeferredPromise<IN8nHttpFullResponse>();

		res.header.mockReturnValue(res);
		res.end.mockReturnValue(res);
		res.destroyed = false;
		binaryDataAccessService.assertIsAllowed.mockResolvedValue();
	});

	test('should handle regular response object', async () => {
		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve({
			body: { data: 'test data' },
			headers: { 'content-type': 'application/json' },
			statusCode: 200,
		});
		await new Promise(process.nextTick);

		expect(responseCallback).toHaveBeenCalledWith(null, {
			data: { data: 'test data' },
			headers: { 'content-type': 'application/json' },
			responseCode: 200,
		});
		expect(res.end).toHaveBeenCalled();
	});

	test('should reclaim an offloaded body once it has been streamed', async () => {
		binaryDataService.getAsStream.mockResolvedValue(mock<Readable>());
		const response = {
			body: { binaryData: { id: 'binary-123' } },
			headers: {},
			statusCode: 200,
		} as unknown as IN8nHttpFullResponse;

		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve(response);
		await new Promise(process.nextTick);

		expect(webhookResponseRelay.deleteOffloadedBody).toHaveBeenCalledWith(response, {
			workflowId,
			executionId,
		});
	});

	test('should reclaim inaccessible binary data without streaming it', async () => {
		binaryDataAccessService.assertIsAllowed.mockRejectedValue(new Error('denied'));
		const response = {
			body: { binaryData: { id: 'binary-123' } },
			headers: {},
			statusCode: 200,
		} as unknown as IN8nHttpFullResponse;

		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve(response);
		await new Promise(process.nextTick);

		expect(binaryDataService.getAsStream).not.toHaveBeenCalled();
		expect(webhookResponseRelay.deleteOffloadedBody).toHaveBeenCalledWith(response, {
			workflowId,
			executionId,
		});
		expect(responseCallback).toHaveBeenCalledWith(expect.any(Error), {});
	});

	test('should reclaim an offloaded body even when streaming fails', async () => {
		binaryDataService.getAsStream.mockRejectedValue(new Error('store is down'));

		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve({
			body: { binaryData: { id: 'binary-123' } },
			headers: {},
			statusCode: 200,
		} as unknown as IN8nHttpFullResponse);
		await new Promise(process.nextTick);

		expect(webhookResponseRelay.deleteOffloadedBody).toHaveBeenCalled();
		expect(responseCallback).toHaveBeenCalledWith(expect.any(Error), {});
	});

	test('should apply the status code to binary data responses', async () => {
		binaryDataService.getAsStream.mockResolvedValue(mock<Readable>());

		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve({
			body: { binaryData: { id: 'binary-123' } },
			headers: {},
			statusCode: 201,
		});
		await new Promise(process.nextTick);

		expect(res.status).toHaveBeenCalledWith(201);
	});

	test('should not set sandbox CSP header on binary stream responses when sandboxing is disabled', async () => {
		vi.mocked(isWebhookHtmlSandboxingDisabled).mockReturnValue(true);
		const mockStream = mock<Readable>();
		binaryDataService.getAsStream.mockResolvedValue(mockStream);

		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve({
			body: { binaryData: { id: 'binary-123' } },
			headers: { 'content-type': 'text/html' },
			statusCode: 200,
		});
		await new Promise(process.nextTick);

		expect(res.setHeader).not.toHaveBeenCalledWith('Content-Security-Policy', expect.anything());
	});

	test('should handle buffer response', async () => {
		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		const buffer = Buffer.from('test buffer');
		responsePromise.resolve({
			body: buffer,
			headers: { 'content-type': 'text/plain' },
			statusCode: 200,
		});
		await new Promise(process.nextTick);

		expect(res.setHeaders).toHaveBeenCalledWith(new Map([['content-type', 'text/plain']]));
		expect(res.setHeader).toHaveBeenCalledWith('Content-Security-Policy', getHtmlSandboxCSP());
		expect(res.end).toHaveBeenCalledWith(buffer);
		expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
	});

	test('should apply the status code to buffer responses', async () => {
		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve({
			body: Buffer.from('created'),
			headers: {},
			statusCode: 201,
		});
		await new Promise(process.nextTick);

		expect(res.status).toHaveBeenCalledWith(201);
	});

	test('should not set sandbox CSP header on buffer responses when sandboxing is disabled', async () => {
		vi.mocked(isWebhookHtmlSandboxingDisabled).mockReturnValue(true);

		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve({
			body: Buffer.from('<html></html>'),
			headers: { 'content-type': 'text/html' },
			statusCode: 200,
		});
		await new Promise(process.nextTick);

		expect(res.setHeader).not.toHaveBeenCalledWith('Content-Security-Policy', expect.anything());
	});

	test('should handle errors properly', async () => {
		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		const error = new Error('Test error');
		responsePromise.reject(error);
		await new Promise(process.nextTick);

		expect(errorReporter.error).toHaveBeenCalledWith(error);
		expect(logger.error).toHaveBeenCalledWith(
			`Error with Webhook-Response for execution "${executionId}": "${error.message}"`,
			{ executionId, workflowId },
		);
		expect(responseCallback).toHaveBeenCalledWith(error, {});
	});

	test('should normalize non-Error rejections', async () => {
		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		const rejection = 'Test rejection';
		responsePromise.reject(rejection as unknown as Error);
		await new Promise(process.nextTick);

		const error = errorReporter.error.mock.calls[0][0];
		expect(error).toBeInstanceOf(Error);
		expect(error).toMatchObject({
			message: 'Error that was not an instance of Error was thrown',
			cause: new Error(rejection),
		});
		expect(logger.error).toHaveBeenCalledWith(
			`Error with Webhook-Response for execution "${executionId}": "Error that was not an instance of Error was thrown"`,
			{ executionId, workflowId },
		);
		expect(responseCallback).toHaveBeenCalledWith(error, {});
	});

	// When an execution ends without the Respond to Webhook node having run,
	// `ActiveExecutions.resolveExecutionResponsePromise` settles this promise with a
	// sentinel. The post-execute handler answers in that case, so this one must not.
	test('should not respond when the execution ended without a response', async () => {
		setupResponseNodePromise(
			responsePromise,
			res,
			new WebhookResponder(responseCallback),
			workflowStartNode,
			executionId,
			workflow,
		);

		responsePromise.resolve(EXECUTION_ENDED_WITHOUT_RESPONSE as IN8nHttpFullResponse);
		await new Promise(process.nextTick);

		expect(errorReporter.error).not.toHaveBeenCalled();
		expect(responseCallback).not.toHaveBeenCalled();
	});

	describe('binary data responses over a real connection', () => {
		const binaryDataResponse = {
			body: { binaryData: { id: 'binary-123' } },
			headers: { 'content-type': 'image/jpeg' },
			statusCode: 200,
		} as unknown as IN8nHttpFullResponse;

		let file: Awaited<ReturnType<typeof createLargeTempFile>>;
		let server: Awaited<ReturnType<typeof startServer>> | undefined;
		let streams: Readable[];

		const openStream = async () => {
			const stream = await file.openStream();
			streams.push(stream);
			return stream;
		};

		/** Serves a Respond to Webhook binary response. `beforeRespond` runs first on each response. */
		const serveBinaryData = async (beforeRespond?: (res: express.Response) => void) => {
			const app = express();
			app.get('/', (_req, res) => {
				beforeRespond?.(res);
				const deferred = createDeferredPromise<IN8nHttpFullResponse>();
				setupResponseNodePromise(
					deferred,
					res,
					new WebhookResponder(responseCallback),
					workflowStartNode,
					executionId,
					workflow,
				);
				deferred.resolve(binaryDataResponse);
			});
			server = await startServer(app);
			return server.url;
		};

		const endWithStatus500OnError = (res: express.Response) => {
			responseCallback.mockImplementation((error: Error | null) => {
				if (error) res.status(500).end();
			});
		};

		const expectDisconnectHandledQuietly = async () => {
			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalled());
			expect(responseCallback).toHaveBeenCalledTimes(1);
			expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
			expect(errorReporter.error).not.toHaveBeenCalled();
			expect(logger.error).not.toHaveBeenCalled();
			expect(webhookResponseRelay.deleteOffloadedBody).toHaveBeenCalledWith(binaryDataResponse, {
				workflowId,
				executionId,
			});
		};

		beforeAll(async () => {
			file = await createLargeTempFile();
		});

		afterAll(async () => {
			await file.remove();
		});

		beforeEach(() => {
			streams = [];
		});

		afterEach(async () => {
			for (const stream of streams) stream.destroy();
			await server?.close();
			server = undefined;
		});

		test('should send the whole file with its headers and close the source file', async () => {
			const stream = await openStream();
			binaryDataService.getAsStream.mockResolvedValue(stream);
			const url = await serveBinaryData();

			const response = await fetch(url);

			expect(response.headers.get('content-type')).toBe('image/jpeg');
			expect(response.headers.get('content-security-policy')).toBe(getHtmlSandboxCSP());
			expect((await response.arrayBuffer()).byteLength).toBe(file.sizeInBytes);
			expect(binaryDataService.getAsStream).toHaveBeenCalledWith('binary-123');
			expect(await waitForClose(stream)).toBe(true);
			expect(responseCallback).toHaveBeenCalledTimes(1);
			expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
			expect(errorReporter.error).not.toHaveBeenCalled();
		});

		test('should close the source file without an error when the client disconnects mid-download', async () => {
			const stream = await openStream();
			binaryDataService.getAsStream.mockResolvedValue(stream);
			const url = await serveBinaryData();

			await readFirstChunkAndDisconnect(url);

			expect(await waitForClose(stream)).toBe(true);
			await expectDisconnectHandledQuietly();
		});

		test('should close the source file without an error when the client disconnects before the stream opens', async () => {
			const stream = await openStream();
			const streamRequested = createDeferredPromise();
			const releaseStream = createDeferredPromise();
			binaryDataService.getAsStream.mockImplementation(async () => {
				streamRequested.resolve();
				await releaseStream.promise;
				return stream;
			});
			const responseClosed = createDeferredPromise();
			const url = await serveBinaryData((res) => res.once('close', () => responseClosed.resolve()));

			await disconnectBeforeResponse(url, streamRequested.promise);
			await responseClosed.promise;
			releaseStream.resolve();

			expect(await waitForClose(stream)).toBe(true);
			await expectDisconnectHandledQuietly();
		});

		test('should report a stream error that happens when the client disconnects', async () => {
			const stream = await openStream();
			binaryDataService.getAsStream.mockResolvedValue(stream);
			const url = await serveBinaryData((res) =>
				res.once('close', () => stream.destroy(new Error('read failed'))),
			);

			await readFirstChunkAndDisconnect(url);

			expect(await waitForClose(stream)).toBe(true);
			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalled());
			expect(responseCallback).toHaveBeenCalledTimes(1);
			expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'read failed' }),
			);
		});

		test('should end the response and report the error when the file fails during the download', async () => {
			const stream = failingStream(3);
			binaryDataService.getAsStream.mockResolvedValue(stream);
			const url = await serveBinaryData();

			await expect(readWholeBody(url)).rejects.toThrow();

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalled());
			expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'read failed' }),
			);
			expect(logger.error).toHaveBeenCalledTimes(1);
		});

		test('should report a failure to open the stream while the client is connected', async () => {
			binaryDataService.getAsStream.mockRejectedValue(new Error('store is down'));
			const url = await serveBinaryData(endWithStatus500OnError);

			const response = await fetch(url);

			expect(response.status).toBe(500);
			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'store is down' }),
			);
			expect(responseCallback).toHaveBeenCalledWith(expect.any(Error), {});
		});

		test('should report a stream failure while the client is connected', async () => {
			const failingStream = new Readable({
				read() {
					this.destroy(new Error('read failed'));
				},
			});
			binaryDataService.getAsStream.mockResolvedValue(failingStream);
			const url = await serveBinaryData(endWithStatus500OnError);

			const response = await fetch(url);

			expect(response.status).toBe(500);
			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'read failed' }),
			);
			expect(responseCallback).toHaveBeenCalledWith(expect.any(Error), {});
		});
	});
});

describe('executeWebhook', () => {
	beforeEach(() => {
		vi.resetAllMocks();
	});

	it('maps pending onReceived admission limit errors to HTTP 429', async () => {
		webhookService.runWebhook.mockResolvedValue({ workflowData: [[{ json: { ok: true } }]] });
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			{} as IWorkflowExecuteAdditionalData,
		);

		// Mock WorkflowRunner.run via Container
		workflowRunner.run.mockRejectedValue(new AdmissionLimitError());

		const workflowStartNode = mock<INode>({
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 2,
			parameters: {},
		});
		const workflow = mock<Workflow>({
			id: 'workflow-id',
			name: 'Webhook workflow',
			nodes: { [workflowStartNode.name]: workflowStartNode },
			nodeTypes: {
				getByNameAndVersion: vi.fn().mockReturnValue({
					description: { name: 'webhook' },
				}),
			},
			expression: {
				getSimpleParameterValue: vi
					.fn()
					.mockReturnValueOnce('onReceived')
					.mockReturnValueOnce(200)
					.mockReturnValue(undefined),
				getComplexParameterValue: vi.fn().mockReturnValue('firstEntryJson'),
			},
		});
		const workflowData = mock<IWorkflowBase>({
			id: 'workflow-id',
			name: 'Webhook workflow',
			nodes: [workflowStartNode],
			connections: {},
			active: true,
			activeVersionId: null,
			isArchived: false,
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		const webhookData = mock<IWebhookData>({
			httpMethod: 'POST',
			node: workflowStartNode.name,
			path: 'test-webhook',
			webhookDescription: {
				responseMode: 'onReceived',
				responseCode: '200',
				responseData: 'firstEntryJson',
			},
			workflowId: workflowData.id,
			workflowExecuteAdditionalData: {} as IWorkflowExecuteAdditionalData,
			userId: 'user-id',
		});
		const req = mock<WebhookRequest>({
			method: 'POST',
			params: { path: 'test-webhook' },
			headers: {},
			contentType: '',
		});
		const res = mock<express.Response>({
			headersSent: false,
		});
		const responseCallback = vi.fn();

		await executeWebhook(
			workflow,
			webhookData,
			workflowData,
			workflowStartNode,
			'webhook',
			undefined,
			undefined,
			undefined,
			req,
			res,
			responseCallback,
		);

		expect(responseCallback).toHaveBeenCalledWith(null, {
			data: { message: 'Too many pending onReceived executions' },
			responseCode: 429,
			headers: { 'Retry-After': '5' },
		});
	});
});

describe('handleHostedChatResponse', () => {
	it('should send executionStarted: true, executionId, and resumeToken when responseMode is hostedChat', async () => {
		const res = {
			send: vi.fn(),
			end: vi.fn(),
		} as unknown as express.Response;
		const responseMode = 'hostedChat';
		const executionId = '123';
		const resumeToken = 'a'.repeat(64);

		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);

		handleHostedChatResponse(res, responseMode, executionId, responder, resumeToken);

		expect(res.send).toHaveBeenCalledWith({ executionStarted: true, executionId, resumeToken });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(res.end).toHaveBeenCalled();
		expect(responder.hasResponded).toBe(true);
		// The contract callers depend on: writing the response is not enough,
		// the callback is what settles their promise and frees the isolate.
		expect(responseCallback).toHaveBeenCalledTimes(1);
		expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
	});

	it('should not send response when responseMode is not hostedChat', () => {
		const res = {
			send: vi.fn(),
			end: vi.fn(),
		} as unknown as express.Response;
		const executionId = 'testExecutionId';
		const responseMode = 'responseNode';
		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);

		handleHostedChatResponse(res, responseMode, executionId, responder);

		expect(res.send).not.toHaveBeenCalled();
		expect(res.end).not.toHaveBeenCalled();
		expect(responder.hasResponded).toBe(false);
		expect(responseCallback).not.toHaveBeenCalled();
	});

	it('should not send response when a response was already sent', () => {
		const res = {
			send: vi.fn(),
			end: vi.fn(),
		} as unknown as express.Response;
		const executionId = 'testExecutionId';
		const responseMode = 'hostedChat';
		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);
		responder.markResponded();

		handleHostedChatResponse(res, responseMode, executionId, responder);

		expect(res.send).not.toHaveBeenCalled();
		expect(res.end).not.toHaveBeenCalled();
		expect(responder.hasResponded).toBe(true);
		// Someone else already responded and already called back.
		expect(responseCallback).not.toHaveBeenCalled();
	});
});

describe('prepareExecutionData', () => {
	const workflowStartNode = mock<INode>({ name: 'Start' });
	const webhookResultData: IWebhookResponseData = {
		workflowData: [[{ json: { data: 'test' } }]],
	};
	const workflowData = mock<IWorkflowBase>({
		id: 'workflow1',
		pinData: { nodeA: [{ json: { pinned: true } }] },
	});

	test('should create new execution data when not provided', () => {
		const { runExecutionData, pinData } = prepareExecutionData(
			'manual',
			workflowStartNode,
			webhookResultData,
			undefined,
		);

		const nodeExecuteData = runExecutionData.executionData?.nodeExecutionStack?.[0];
		expect(nodeExecuteData).toBeDefined();
		expect(nodeExecuteData?.node).toBe(workflowStartNode);
		expect(nodeExecuteData?.data.main).toBe(webhookResultData.workflowData);
		expect(pinData).toBeUndefined();
	});

	test('preserves existing binary grants without collecting IDs from webhook output', () => {
		const existingRunExecutionData = createRunExecutionData({
			binaryDataAccess: ['existing-id', 'shared-id'],
			executionData: { nodeExecutionStack: [] },
		});
		const webhookData: IWebhookResponseData = {
			workflowData: [
				[
					{
						json: {},
						binary: {
							shared: { data: '', mimeType: 'text/plain', id: 'shared-id' },
							added: { data: '', mimeType: 'text/plain', id: 'new-id' },
						},
					},
				],
			],
		};

		const { runExecutionData } = prepareExecutionData(
			'webhook',
			workflowStartNode,
			webhookData,
			existingRunExecutionData,
		);

		expect(runExecutionData.binaryDataAccess).toEqual(['existing-id', 'shared-id']);
	});

	test('does not grant binary IDs from webhook output', () => {
		const webhookData: IWebhookResponseData = {
			workflowData: [
				[
					{
						json: {},
						binary: {
							unavailable: { data: '', mimeType: 'text/plain', id: 'unavailable-id' },
						},
					},
				],
			],
		};

		const { runExecutionData } = prepareExecutionData(
			'webhook',
			workflowStartNode,
			webhookData,
			undefined,
		);

		expect(runExecutionData.binaryDataAccess).toBeUndefined();
	});

	test('should update existing runExecutionData when executionId is defined', () => {
		const executionId = 'test-execution-id';
		const nodeExecutionStack: IExecuteData[] = [
			{
				node: workflowStartNode,
				data: { main: [[{ json: { oldData: true } }]] },
				source: null,
			},
		];
		const existingRunExecutionData = {
			startData: {},
			resultData: { runData: {} },
			executionData: {
				contextData: {},
				nodeExecutionStack,
				waitingExecution: {},
			},
		} as IRunExecutionData;

		prepareExecutionData(
			'manual',
			workflowStartNode,
			webhookResultData,
			existingRunExecutionData,
			undefined,
			undefined,
			executionId,
		);

		expect(nodeExecutionStack[0]?.data.main).toBe(webhookResultData.workflowData);
		// On resume the node is disabled to stop the wait restarting; flag it so the
		// engine forwards every output branch instead of only the first.
		// See https://github.com/n8n-io/n8n/issues/12823
		expect(nodeExecutionStack[0]?.metadata?.forwardAllOutputs).toBe(true);
	});

	test('should set destination node when provided', () => {
		const { runExecutionData } = prepareExecutionData(
			'manual',
			workflowStartNode,
			webhookResultData,
			undefined,
			{},
			{ nodeName: 'targetNode', mode: 'inclusive' },
		);

		expect(runExecutionData.startData?.destinationNode).toEqual({
			nodeName: 'targetNode',
			mode: 'inclusive',
		});
	});

	test('should update execution data with execution data merge', () => {
		const runExecutionDataMerge = {
			resultData: {
				error: { message: 'Test error' },
			},
		};

		const { runExecutionData } = prepareExecutionData(
			'manual',
			workflowStartNode,
			webhookResultData,
			undefined,
			runExecutionDataMerge,
		);

		expect(runExecutionData.resultData.error).toEqual({ message: 'Test error' });
	});

	test('should set pinData when execution mode is manual', () => {
		const { runExecutionData, pinData } = prepareExecutionData(
			'manual',
			workflowStartNode,
			webhookResultData,
			undefined,
			{},
			undefined,
			undefined,
			workflowData,
		);

		expect(pinData).toBe(workflowData.pinData);
		expect(runExecutionData.resultData.pinData).toBe(workflowData.pinData);
	});

	test('should not set pinData when execution mode is not manual or evaluation', () => {
		const { runExecutionData, pinData } = prepareExecutionData(
			'webhook',
			workflowStartNode,
			webhookResultData,
			undefined,
			{},
			undefined,
			undefined,
			workflowData,
		);

		expect(pinData).toBeUndefined();
		expect(runExecutionData.resultData.pinData).toBeUndefined();
	});

	test('should populate manualData.userId for manual executions when userId is provided', () => {
		const { runExecutionData } = prepareExecutionData(
			'manual',
			workflowStartNode,
			webhookResultData,
			undefined,
			{},
			undefined,
			undefined,
			workflowData,
			'user-abc',
		);

		expect(runExecutionData.manualData).toEqual({ userId: 'user-abc' });
	});

	test('should not populate manualData when userId is undefined', () => {
		const { runExecutionData } = prepareExecutionData(
			'manual',
			workflowStartNode,
			webhookResultData,
			undefined,
			{},
			undefined,
			undefined,
			workflowData,
			undefined,
		);

		expect(runExecutionData.manualData).toBeUndefined();
	});

	test('should not populate manualData for non-manual execution modes', () => {
		const { runExecutionData } = prepareExecutionData(
			'webhook',
			workflowStartNode,
			webhookResultData,
			undefined,
			{},
			undefined,
			undefined,
			workflowData,
			'user-abc',
		);

		expect(runExecutionData.manualData).toBeUndefined();
	});

	describe('seeded execution stack merge condition', () => {
		test.each([
			MICROSOFT_AGENT365_TRIGGER_NODE_TYPE,
			MCP_TRIGGER_NODE_TYPE,
			CHAT_TRIGGER_NODE_TYPE,
		])(
			'should merge nodeExecutionStack when node type is %s and runExecutionData exists',
			(type) => {
				const seededTriggerNode = mock<INode>({ name: 'Seeded Trigger', type });

				const existingNodeExecutionStack: IExecuteData[] = [
					{
						node: mock<INode>({ name: 'ExistingNode' }),
						data: {
							main: [[{ json: { existing: 'data' } }]],
						},
						source: null,
					},
				];

				const existingRunExecutionData: IRunExecutionData = {
					version: 1,
					startData: {},
					resultData: { runData: {} },
					executionData: {
						contextData: {},
						metadata: {},
						nodeExecutionStack: existingNodeExecutionStack,
						waitingExecution: {},
						waitingExecutionSource: {},
					},
				} as IRunExecutionData;

				const { runExecutionData } = prepareExecutionData(
					'trigger',
					seededTriggerNode,
					webhookResultData,
					existingRunExecutionData,
				);

				expect(runExecutionData.executionData?.nodeExecutionStack).toHaveLength(1);
				expect(runExecutionData.executionData?.nodeExecutionStack[0].node.name).toBe(
					'Seeded Trigger',
				);
				expect(runExecutionData.executionData?.nodeExecutionStack[0].node.type).toBe(type);
				expect(runExecutionData.executionData?.nodeExecutionStack[0].data.main[0]).toHaveLength(1);
				expect(
					runExecutionData.executionData?.nodeExecutionStack[0].data.main[0]?.[0]?.json,
				).toEqual({
					existing: 'data',
					data: 'test',
				});
			},
		);

		test('should not merge when node type is MICROSOFT_AGENT365_TRIGGER_NODE_TYPE but runExecutionData is undefined', () => {
			const microsoftAgentNode = mock<INode>({
				name: 'Microsoft Agent 365',
				type: MICROSOFT_AGENT365_TRIGGER_NODE_TYPE,
			});

			const { runExecutionData } = prepareExecutionData(
				'trigger',
				microsoftAgentNode,
				webhookResultData,
				undefined,
			);

			expect(runExecutionData.executionData?.nodeExecutionStack).toHaveLength(1);
			expect(runExecutionData.executionData?.nodeExecutionStack[0].node).toEqual(
				microsoftAgentNode,
			);
		});

		test('should not merge when node type is MICROSOFT_AGENT365_TRIGGER_NODE_TYPE but nodeExecutionStack is undefined', () => {
			const microsoftAgentNode = mock<INode>({
				name: 'Microsoft Agent 365',
				type: MICROSOFT_AGENT365_TRIGGER_NODE_TYPE,
			});

			const existingRunExecutionData: IRunExecutionData = {
				version: 1,
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					metadata: {},
					nodeExecutionStack: undefined as any,
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			} as IRunExecutionData;

			const { runExecutionData } = prepareExecutionData(
				'trigger',
				microsoftAgentNode,
				webhookResultData,
				existingRunExecutionData,
			);

			expect(runExecutionData.executionData?.nodeExecutionStack).toBeUndefined();
		});

		test('should not merge when node type is not MICROSOFT_AGENT365_TRIGGER_NODE_TYPE', () => {
			const regularNode = mock<INode>({
				name: 'Regular Webhook',
				type: 'n8n-nodes-base.webhook',
			});

			const existingNodeExecutionStack: IExecuteData[] = [
				{
					node: mock<INode>({ name: 'ExistingNode' }),
					data: {
						main: [[{ json: { existing: 'data' } }]],
					},
					source: null,
				},
			];

			const existingRunExecutionData: IRunExecutionData = {
				version: 1,
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					metadata: {},
					nodeExecutionStack: existingNodeExecutionStack,
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			} as IRunExecutionData;

			const { runExecutionData } = prepareExecutionData(
				'trigger',
				regularNode,
				webhookResultData,
				existingRunExecutionData,
			);

			expect(runExecutionData.executionData?.nodeExecutionStack).toHaveLength(1);
			expect(runExecutionData.executionData?.nodeExecutionStack?.[0]?.node.name).toBe(
				'ExistingNode',
			);

			expect(runExecutionData.executionData?.nodeExecutionStack?.[0]?.data.main).toEqual([
				[{ json: { existing: 'data' } }],
			]);
		});

		test('should replace the seeded stack (not merge) for a Webhook node using n8nOAuth2 auth, preserving runtimeData', () => {
			const identityWebhookNode = mock<INode>({
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				parameters: { authentication: 'n8nOAuth2' },
			});

			// After the node's webhook() call the identity is already established: the
			// seeder's placeholder item has been consumed by the hook (leaving an empty
			// item) and the resolved credentials live on executionData.runtimeData.
			const existingNodeExecutionStack: IExecuteData[] = [
				{
					node: mock<INode>({ name: 'ExistingNode' }),
					data: {
						main: [[{ json: {} }]],
					},
					source: null,
				},
			];

			const existingRunExecutionData: IRunExecutionData = {
				version: 1,
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					metadata: {},
					nodeExecutionStack: existingNodeExecutionStack,
					waitingExecution: {},
					waitingExecutionSource: {},
					// eslint-disable-next-line @typescript-eslint/no-explicit-any
					runtimeData: { version: 1, credentials: { source: 'n8n-oauth' } } as any,
				},
			} as IRunExecutionData;

			const { runExecutionData } = prepareExecutionData(
				'trigger',
				identityWebhookNode,
				webhookResultData,
				existingRunExecutionData,
			);

			expect(runExecutionData.executionData?.nodeExecutionStack).toHaveLength(1);
			// The seeded placeholder is discarded; only the webhook's real output remains.
			expect(runExecutionData.executionData?.nodeExecutionStack[0].data.main).toEqual([
				[{ json: { data: 'test' } }],
			]);
			// The established identity (runtimeData) is preserved across the replace.
			expect(runExecutionData.executionData?.runtimeData).toEqual({
				version: 1,
				credentials: { source: 'n8n-oauth' },
			});
		});

		test('should not leak the seeded placeholder into output slot 0 for a multi-method n8nOAuth2 webhook', () => {
			const identityWebhookNode = mock<INode>({
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				parameters: { authentication: 'n8nOAuth2' },
			});

			// Seeded placeholder sits in output slot 0.
			const existingNodeExecutionStack: IExecuteData[] = [
				{
					node: mock<INode>({ name: 'ExistingNode' }),
					data: {
						main: [[{ json: {} }]],
					},
					source: null,
				},
			];

			const existingRunExecutionData: IRunExecutionData = {
				version: 1,
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					metadata: {},
					nodeExecutionStack: existingNodeExecutionStack,
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			} as IRunExecutionData;

			// A multi-method webhook routes the request to a non-first output slot; e.g.
			// a POST on a ['GET','POST'] node puts the item in slot 1, slot 0 stays empty.
			const multiMethodResult: IWebhookResponseData = {
				workflowData: [[], [{ json: { method: 'POST' } }]],
			};

			const { runExecutionData } = prepareExecutionData(
				'trigger',
				identityWebhookNode,
				multiMethodResult,
				existingRunExecutionData,
			);

			// Slot 0 must be empty (no phantom placeholder firing the GET branch).
			expect(runExecutionData.executionData?.nodeExecutionStack[0].data.main).toEqual([
				[],
				[{ json: { method: 'POST' } }],
			]);
		});

		test('should merge existing data with new data for MICROSOFT_AGENT365_TRIGGER_NODE_TYPE', () => {
			const microsoftAgentNode = mock<INode>({
				name: 'Microsoft Agent 365',
				type: MICROSOFT_AGENT365_TRIGGER_NODE_TYPE,
			});

			const existingData: IExecuteData = {
				node: mock<INode>({ name: 'ExistingNode' }),
				data: {
					main: [[{ json: { existing: 'preserved' } }]],
				},
				source: { main: [{ previousNode: 'test' }] },
			};

			const existingRunExecutionData: IRunExecutionData = {
				version: 1,
				startData: {},
				resultData: { runData: {} },
				executionData: {
					contextData: {},
					metadata: {},
					nodeExecutionStack: [existingData],
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			} as IRunExecutionData;

			const { runExecutionData } = prepareExecutionData(
				'trigger',
				microsoftAgentNode,
				webhookResultData,
				existingRunExecutionData,
			);

			expect(runExecutionData.executionData?.nodeExecutionStack).toHaveLength(1);

			expect(runExecutionData.executionData?.nodeExecutionStack?.[0]?.node.name).toBe(
				'Microsoft Agent 365',
			);
			expect(runExecutionData.executionData?.nodeExecutionStack?.[0]?.node.type).toBe(
				MICROSOFT_AGENT365_TRIGGER_NODE_TYPE,
			);

			expect(runExecutionData.executionData?.nodeExecutionStack?.[0]?.data.main[0]).toHaveLength(1);
			expect(
				runExecutionData.executionData?.nodeExecutionStack?.[0]?.data.main[0]?.[0]?.json,
			).toEqual({
				existing: 'preserved',
				data: 'test',
			});

			expect(runExecutionData.executionData?.nodeExecutionStack?.[0]?.source).toBeNull();
		});
	});
});

describe('getWebhookErrorMessage', () => {
	const workflowStartNode = mock<INode>({ name: 'Start' });
	it('should surface WorkflowConfigurationError', () => {
		const err = new WorkflowConfigurationError(workflowStartNode, new Error('test'));
		expect(_privateGetWebhookErrorMessage(err, 'Webhook')).toEqual(err.message);
	});

	it('should obfuscate other errors', () => {
		const err = new NodeOperationError(workflowStartNode, new Error('test'));
		expect(_privateGetWebhookErrorMessage(err, 'Webhook')).toContain(
			'Error: Workflow could not be started',
		);
	});
});

describe('extractTracingContext', () => {
	const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
	const otel = {
		injectTraceHeaders: vi.fn(),
		extractInboundBaggage: vi.fn((header: string | string[] | undefined) =>
			header === 'tenant=acme' ? 'tenant=acme' : undefined,
		),
	};

	it('returns undefined without trace headers', () => {
		expect(extractTracingContext({}, otel)).toBeUndefined();
	});

	it('reads traceparent and tracestate', () => {
		expect(extractTracingContext({ traceparent, tracestate: 'vendor=1' }, otel)).toEqual({
			traceparent,
			tracestate: 'vendor=1',
		});
	});

	it('ignores an invalid traceparent', () => {
		expect(extractTracingContext({ traceparent: 'not-a-traceparent' }, otel)).toBeUndefined();
	});

	it('ignores baggage when the otel module is not loaded', () => {
		expect(extractTracingContext({ traceparent, baggage: 'tenant=acme' }, undefined)).toEqual({
			traceparent,
		});
	});

	it('reads the baggage that the otel module returns', () => {
		expect(extractTracingContext({ traceparent, baggage: 'tenant=acme' }, otel)).toEqual({
			traceparent,
			baggage: 'tenant=acme',
		});
		expect(otel.extractInboundBaggage).toHaveBeenCalledWith('tenant=acme');
	});

	it('reads baggage without a traceparent', () => {
		expect(extractTracingContext({ baggage: 'tenant=acme' }, otel)).toEqual({
			baggage: 'tenant=acme',
		});
	});

	it('returns undefined when the otel module returns no baggage', () => {
		expect(extractTracingContext({ baggage: 'n8n.workflow.id=forged' }, otel)).toBeUndefined();
	});
});

// Shared by the two `executeWebhook` blocks below: `mockInstance` overwrites the
// container binding, so registering these per-describe would leave the first block
// holding a mock the code under test no longer resolves.
const ownershipService = mockInstance(OwnershipService);
const webhookService = mockInstance(WebhookService);
const workflowRunner = mockInstance(WorkflowRunner);
const activeExecutions = mockInstance(ActiveExecutions);
const resourceRegistry = mockInstance(ProtectedResourceRegistry);
// Off by default: every block but the engine v2 one exercises the v1 path.
const engineV2Dispatcher = mockInstance(EngineV2Dispatcher);
const engineDataPlaneProxy = mockInstance(EngineDataPlaneProxyService);
const executionContextService = mockInstance(ExecutionContextService);
const userRepository = mockInstance(UserRepository);
const oauth2FlowProxy = mockInstance(OAuth2FlowProxy);
mockInstance(AuthService);
mockInstance(EventService);
const workflowStatisticsService = mockInstance(WorkflowStatisticsService);

const WORKFLOW_ID = 'wf-1';
const EXECUTION_ID = 'exec-1';

describe('invokeWebhook', () => {
	const workflowStartNode = mock<INode>({
		name: 'Webhook',
		type: WEBHOOK_NODE_TYPE,
		typeVersion: 2,
		parameters: {},
	});
	const workflow = mock<Workflow>({ id: WORKFLOW_ID });
	const webhookData = mock<IWebhookData>();
	const additionalData = mock<IWorkflowExecuteAdditionalData>();

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('returns webhook data and emits the success event', async () => {
		const webhookResultData = { workflowData: [[{ json: { ok: true } }]] };
		webhookService.runWebhook.mockResolvedValue(webhookResultData);
		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);

		const result = await invokeWebhook({
			workflow,
			webhookData,
			workflowStartNode,
			additionalData,
			executionMode: 'webhook',
			runExecutionData: undefined,
			webhookType: 'Webhook',
			responder,
		});

		expect(webhookService.runWebhook).toHaveBeenCalledWith(
			workflow,
			webhookData,
			workflowStartNode,
			additionalData,
			'webhook',
			null,
		);
		expect(result).toEqual({
			webhookResultData,
			runExecutionDataChanges: {},
			failed: false,
		});
		expect(responseCallback).not.toHaveBeenCalled();
		expect(responder.hasResponded).toBe(false);
		expect(workflowStatisticsService.emit).toHaveBeenCalledWith('nodeFetchedData', {
			workflowId: WORKFLOW_ID,
			node: workflowStartNode,
		});
	});

	it.each([
		{
			name: 'masks and reports an internal error',
			error: new Error('private details'),
			expectedMessage: 'Workflow Webhook Error: Workflow could not be started!',
			shouldReport: true,
		},
		{
			name: 'exposes a workflow configuration error without reporting it',
			error: new WorkflowConfigurationError(
				workflowStartNode,
				new Error('Unused Respond to Webhook node found in the workflow'),
				{
					description:
						'Set the “Respond” parameter to “Using Respond to Webhook Node” or remove the Respond to Webhook node',
				},
			),
			expectedMessage: 'Unused Respond to Webhook node found in the workflow',
			shouldReport: false,
		},
	])('$name', async ({ error, expectedMessage, shouldReport }) => {
		webhookService.runWebhook.mockRejectedValue(error);
		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);

		const result = await invokeWebhook({
			workflow,
			webhookData,
			workflowStartNode,
			additionalData,
			executionMode: 'webhook',
			runExecutionData: undefined,
			webhookType: 'Webhook',
			responder,
		});

		expect(responseCallback).toHaveBeenCalledWith(
			expect.objectContaining({ message: expectedMessage }),
			{},
		);
		expect(responder.hasResponded).toBe(true);
		expect(result.failed).toBe(true);
		expect(result.webhookResultData).toEqual({
			noWebhookResponse: true,
			workflowData: [[{ json: {} }]],
		});
		expect(result.runExecutionDataChanges.resultData).toEqual(
			expect.objectContaining({ lastNodeExecuted: 'Webhook', error: expect.any(Object) }),
		);
		if (shouldReport) {
			expect(Container.get(ErrorReporter).error).toHaveBeenCalledWith(error, {
				extra: {
					nodeName: workflowStartNode.name,
					nodeType: workflowStartNode.type,
					nodeVersion: workflowStartNode.typeVersion,
					workflowId: WORKFLOW_ID,
				},
			});
		} else {
			expect(Container.get(ErrorReporter).error).not.toHaveBeenCalled();
			expect(result.runExecutionDataChanges.resultData?.error).toEqual(
				expect.objectContaining({
					name: 'WorkflowConfigurationError',
					message: 'Unused Respond to Webhook node found in the workflow',
					description:
						'Set the “Respond” parameter to “Using Respond to Webhook Node” or remove the Respond to Webhook node',
				}),
			);
		}
		expect(workflowStatisticsService.emit).not.toHaveBeenCalledWith(
			'nodeFetchedData',
			expect.any(Object),
		);
	});

	it('normalizes and reports non-error rejections', async () => {
		webhookService.runWebhook.mockRejectedValue('failure');

		await invokeWebhook({
			workflow,
			webhookData,
			workflowStartNode,
			additionalData,
			executionMode: 'webhook',
			runExecutionData: undefined,
			webhookType: 'Webhook',
			responder: new WebhookResponder(vi.fn()),
		});

		expect(Container.get(ErrorReporter).error).toHaveBeenCalledWith(
			expect.any(Error),
			expect.any(Object),
		);
		expect(workflowStatisticsService.emit).not.toHaveBeenCalledWith(
			'nodeFetchedData',
			expect.any(Object),
		);
	});
});

describe('handleImmediateWebhookResponse', () => {
	it.each([
		{ name: 'continues with workflow data', workflowData: [[{ json: {} }]], shouldContinue: true },
		{ name: 'stops without workflow data', workflowData: undefined, shouldContinue: false },
	])('reports a no-response result once and $name', ({ workflowData, shouldContinue }) => {
		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);

		const shouldContinueWorkflowExecution = handleImmediateWebhookResponse({
			webhookResultData: { noWebhookResponse: true, workflowData },
			responseCode: 200,
			responder,
		});

		expect(responseCallback).toHaveBeenCalledOnce();
		expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
		expect(responder.hasResponded).toBe(true);
		expect(shouldContinueWorkflowExecution).toBe(shouldContinue);
	});

	it.each([
		{ name: 'the default response', webhookResultData: {}, shouldContinue: false },
		{
			name: 'a no-response result',
			webhookResultData: { noWebhookResponse: true, workflowData: [[{ json: {} }]] },
			shouldContinue: true,
		},
	])(
		'does not call back for $name when a response was already sent',
		({ webhookResultData, shouldContinue }) => {
			const responseCallback = vi.fn();
			const responder = new WebhookResponder(responseCallback);
			responder.markResponded();

			const shouldContinueWorkflowExecution = handleImmediateWebhookResponse({
				webhookResultData,
				responseCode: 200,
				responder,
			});

			expect(responseCallback).not.toHaveBeenCalled();
			expect(shouldContinueWorkflowExecution).toBe(shouldContinue);
		},
	);

	it.each([
		{
			name: 'a custom response',
			webhookResultData: { webhookResponse: { ok: true } },
			expectedData: { ok: true },
		},
		{
			name: 'the default response',
			webhookResultData: {},
			expectedData: { message: 'Webhook call received' },
		},
		{
			name: 'an explicit null response',
			webhookResultData: { webhookResponse: null },
			expectedData: null,
		},
	])('sends $name and stops execution', ({ webhookResultData, expectedData }) => {
		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);

		const shouldContinueWorkflowExecution = handleImmediateWebhookResponse({
			webhookResultData,
			responseCode: 201,
			responder,
		});

		expect(responseCallback).toHaveBeenCalledWith(null, {
			data: expectedData,
			responseCode: 201,
		});
		expect(responder.hasResponded).toBe(true);
		expect(shouldContinueWorkflowExecution).toBe(false);
	});
});

describe('checkTriggerCredentialGate', () => {
	const oauthWebhook = mock<INode>({
		name: 'Webhook',
		type: WEBHOOK_NODE_TYPE,
		parameters: { authentication: 'n8nOAuth2' },
	});

	it.each([
		{ name: 'a response was sent', didSendResponse: true, headersSent: false },
		{ name: 'headers were sent', didSendResponse: false, headersSent: true },
	])('skips the gate when $name', async ({ didSendResponse, headersSent }) => {
		const checkTriggerCredentialStatus = vi.fn();
		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);
		if (didSendResponse) responder.markResponded();

		const result = await checkTriggerCredentialGate({
			workflowStartNode: oauthWebhook,
			additionalData: mock<IWorkflowExecuteAdditionalData>({ checkTriggerCredentialStatus }),
			res: mock<express.Response>({ headersSent }),
			responder,
		});

		expect(checkTriggerCredentialStatus).not.toHaveBeenCalled();
		expect(responseCallback).not.toHaveBeenCalled();
		expect(result).toBe(true);
	});

	it('sends 428 when trigger credentials are not ready', async () => {
		const credentialGate = { readyToExecute: false };
		const responseCallback = vi.fn();
		const responder = new WebhookResponder(responseCallback);

		const result = await checkTriggerCredentialGate({
			workflowStartNode: oauthWebhook,
			additionalData: mock<IWorkflowExecuteAdditionalData>({
				checkTriggerCredentialStatus: vi.fn().mockResolvedValue(credentialGate),
			}),
			res: mock<express.Response>({ headersSent: false }),
			responder,
		});

		expect(responseCallback).toHaveBeenCalledWith(null, {
			data: credentialGate,
			responseCode: 428,
		});
		expect(responder.hasResponded).toBe(true);
		expect(result).toBe(false);
	});
});

describe('executeWebhook form content type', () => {
	const runRequest = async (startNode: INode, rawBody = '{') => {
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>({ otel: undefined }),
		);
		webhookService.runWebhook.mockResolvedValue({});

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			nodes: { [startNode.name]: startNode },
			getChildNodes: vi.fn().mockReturnValue([]),
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'formTrigger' } })),
			},
			expression: {
				getSimpleParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getSimpleParameterValue']>) =>
						args[1] ?? args[5],
				),
				getComplexParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getComplexParameterValue']>) => args[1],
				),
			},
		});
		const req = mock<WebhookRequest>({
			method: 'POST',
			contentType: 'application/json',
			headers: {},
		});
		req.readRawBody.mockImplementation(async () => {
			req.rawBody = Buffer.from(rawBody);
			req.encoding = 'utf8';
		});
		const responseCallback = vi.fn();

		await executeWebhook(
			workflow,
			{
				webhookDescription: { name: 'default', responseMode: 'onReceived' },
				workflowId: WORKFLOW_ID,
			} as unknown as IWebhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			startNode,
			'webhook',
			undefined,
			undefined,
			undefined,
			req,
			mock<express.Response>({ headersSent: false }),
			responseCallback,
		);

		return { req, responseCallback };
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	it.each([
		['a Form Trigger', FORM_TRIGGER_NODE_TYPE, {}],
		['a Form page', FORM_NODE_TYPE, { operation: 'page' }],
		['a Wait form', WAIT_NODE_TYPE, { resume: 'form' }],
		[
			'a custom send-and-wait form',
			'n8n-nodes-base.gmail',
			{ operation: SEND_AND_WAIT_OPERATION, responseType: 'customForm' },
		],
	])('returns 415 before parsing malformed JSON for %s', async (_name, type, parameters) => {
		const { req, responseCallback } = await runRequest(
			mock<INode>({ name: 'Form', type, typeVersion: 2, parameters }),
		);

		expect(req.readRawBody).not.toHaveBeenCalled();
		expect(webhookService.runWebhook).not.toHaveBeenCalled();
		expect(responseCallback).toHaveBeenCalledWith(
			expect.objectContaining({
				httpStatusCode: 415,
				message: 'Expected multipart/form-data',
			}),
			{},
		);
	});

	it.each([
		['a Form completion', FORM_NODE_TYPE, { operation: 'completion' }],
		['a webhook Wait', WAIT_NODE_TYPE, { resume: 'webhook' }],
		[
			'a send-and-wait approval',
			'n8n-nodes-base.gmail',
			{ operation: SEND_AND_WAIT_OPERATION, responseType: 'approval' },
		],
	])('continues parsing JSON for %s', async (_name, type, parameters) => {
		const { req, responseCallback } = await runRequest(
			mock<INode>({ name: 'Form', type, typeVersion: 2, parameters }),
			'{}',
		);

		expect(req.readRawBody).toHaveBeenCalledOnce();
		expect(webhookService.runWebhook).toHaveBeenCalledOnce();
		expect(responseCallback).not.toHaveBeenCalledWith(
			expect.objectContaining({ httpStatusCode: 415 }),
			{},
		);
	});
});

describe('executeWebhook credential-status gate', () => {
	const missingGateResult: CredentialCheckResult = {
		readyToExecute: false,
		credentials: [
			{
				credentialId: 'cred-1',
				credentialName: 'My Gmail',
				credentialType: 'gmailOAuth2',
				resolverId: 'resolver-1',
				status: 'missing',
				authorizationUrl:
					'https://n8n.test/rest/credentials/cred-1/authorize?token=signed-connect-token',
			},
		],
	};

	const readyGateResult: CredentialCheckResult = {
		readyToExecute: true,
		credentials: [
			{
				credentialId: 'cred-1',
				credentialName: 'My Gmail',
				credentialType: 'gmailOAuth2',
				resolverId: 'resolver-1',
				status: 'configured',
			},
		],
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();

		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		// The gate only runs when the webhook decided the workflow should execute
		// (workflowData present). Cases that pass the gate continue into WorkflowRunner.
		webhookService.runWebhook.mockResolvedValue({ workflowData: [[{ json: {} }]] });
		workflowRunner.run.mockResolvedValue(EXECUTION_ID);
		activeExecutions.getPostExecutePromise.mockReturnValue(new Promise(() => {}));
	});

	/**
	 * Drives `executeWebhook` for a Webhook node with the given authentication mode and
	 * wires the dynamic-credentials credential-check proxy to return `gateResult`.
	 * Returns the spied proxy and the captured `responseCallback`.
	 */
	const runGate = async (options: {
		authentication: string;
		gateResult?: CredentialCheckResult;
		webhookResult?: IWebhookResponseData;
		responseMode?: WebhookResponseMode;
		startNodeType?: string;
	}) => {
		const checkCredentialStatus = vi.fn().mockResolvedValue(options.gateResult);

		const additionalData = {
			'dynamic-credentials': { credentialCheckProxy: { checkCredentialStatus } },
			encryptedRunnerIdentity: 'encrypted-runner-identity',
			webhookWaitingBaseUrl: 'https://n8n.test/webhook-waiting',
			formWaitingBaseUrl: 'https://n8n.test/form-waiting',
		} as unknown as IWorkflowExecuteAdditionalData;
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

		if (options.webhookResult !== undefined) {
			webhookService.runWebhook.mockResolvedValue(options.webhookResult);
		}

		const workflowStartNode = mock<INode>({
			name: 'Webhook',
			type: options.startNodeType ?? WEBHOOK_NODE_TYPE,
			typeVersion: 2,
			parameters: { authentication: options.authentication },
		});

		// Force a valid `onReceived` response mode; the deep mock would otherwise return undefined.
		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			connectionsBySourceNode: {},
			connectionsByDestinationNode: {},
			// The gate reads the reachable nodes off the executing workflow, so `nodes` must
			// resolve the start node by name (a bare deep mock would auto-vivify a fake node).
			nodes: { Webhook: workflowStartNode },
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'webhook' } })),
			},
			expression: {
				getSimpleParameterValue: vi.fn().mockReturnValue(options.responseMode ?? 'onReceived'),
				getComplexParameterValue: vi.fn().mockReturnValue('firstEntryJson'),
			},
		});

		const webhookData = {
			webhookDescription: { name: 'default' },
			workflowId: WORKFLOW_ID,
		} as unknown as IWebhookData;

		const workflowData = mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' });
		const req = mock<WebhookRequest>({ method: 'POST', contentType: undefined });
		const res = mock<express.Response>({ headersSent: false });
		const responseCallback = vi.fn();

		await executeWebhook(
			workflow,
			webhookData,
			workflowData,
			workflowStartNode,
			'manual',
			undefined,
			undefined,
			undefined,
			req,
			res,
			responseCallback,
		);

		return { checkCredentialStatus, responseCallback, workflowStartNode };
	};

	it('responds 428 with the missing-credential list and signed connect links when the caller has unconnected credentials', async () => {
		const { checkCredentialStatus, responseCallback, workflowStartNode } = await runGate({
			authentication: 'n8nOAuth2',
			gateResult: missingGateResult,
		});

		// Checked using the established identity and the workflow being called, scoped to the
		// nodes of the executing workflow the trigger can reach (here: just the start node).
		expect(checkCredentialStatus).toHaveBeenCalledWith(
			WORKFLOW_ID,
			{ credentials: 'encrypted-runner-identity' },
			{ rootNodes: [workflowStartNode] },
		);

		expect(responseCallback).toHaveBeenCalledWith(null, {
			data: missingGateResult,
			responseCode: 428,
		});

		// The 428 body carries a valid signed connect link for each missing credential.
		const [, callbackData] = responseCallback.mock.calls[0] as [
			unknown,
			IWebhookResponseCallbackData,
		];
		expect(callbackData.data).toBe(missingGateResult);
		expect(missingGateResult.credentials[0].authorizationUrl).toContain(
			'/credentials/cred-1/authorize?token=',
		);
		expect(workflowRunner.run).not.toHaveBeenCalled();
	});

	it('proceeds without a 428 when all resolvable credentials are connected', async () => {
		const { checkCredentialStatus, responseCallback } = await runGate({
			authentication: 'n8nOAuth2',
			gateResult: readyGateResult,
		});

		expect(checkCredentialStatus).toHaveBeenCalledTimes(1);
		expect(responseCallback).not.toHaveBeenCalledWith(
			null,
			expect.objectContaining({ responseCode: 428 }),
		);
		// Execution continued past the gate into the workflow runner.
		expect(workflowRunner.run).toHaveBeenCalled();
	});

	it.each(['onReceived', 'hostedChat'] as const)(
		'marks a %s run as owing no webhook response, since main answers at enqueue',
		async (responseMode) => {
			void runGate({ authentication: 'none', gateResult: missingGateResult, responseMode });
			await vi.waitFor(() => expect(workflowRunner.run).toHaveBeenCalled());

			const [runData] = vi.mocked(workflowRunner.run).mock.calls[0];
			expect(runData.callerAwaitsOutcome).toBe('none');
		},
	);

	describe('in queue mode', () => {
		const executionsConfig = Container.get(ExecutionsConfig);

		beforeEach(() => {
			executionsConfig.mode = 'queue';
		});

		afterEach(() => {
			executionsConfig.mode = 'regular';
		});

		it('marks an MCP Trigger run as awaited to completion, since the worker relays the MCP response', async () => {
			void runGate({
				authentication: 'none',
				gateResult: missingGateResult,
				startNodeType: MCP_TRIGGER_NODE_TYPE,
			});
			await vi.waitFor(() => expect(workflowRunner.run).toHaveBeenCalled());

			const [runData] = vi.mocked(workflowRunner.run).mock.calls[0];
			expect(runData.callerAwaitsOutcome).toBe('completion');
		});
	});

	it('marks a lastNode run as owing a webhook response', async () => {
		void runGate({
			authentication: 'none',
			gateResult: missingGateResult,
			responseMode: 'lastNode',
		});
		await vi.waitFor(() => expect(workflowRunner.run).toHaveBeenCalled());

		const [runData] = vi.mocked(workflowRunner.run).mock.calls[0];
		expect(runData.callerAwaitsOutcome).toBe('response');
	});

	it('does not gate webhooks that do not establish a triggering identity', async () => {
		const { checkCredentialStatus, responseCallback } = await runGate({
			authentication: 'none',
			gateResult: missingGateResult,
		});

		expect(checkCredentialStatus).not.toHaveBeenCalled();
		expect(responseCallback).not.toHaveBeenCalledWith(
			null,
			expect.objectContaining({ responseCode: 428 }),
		);
		expect(workflowRunner.run).toHaveBeenCalled();
	});

	it('does not gate when Only Run If prevents the workflow from executing', async () => {
		const { checkCredentialStatus, responseCallback } = await runGate({
			authentication: 'n8nOAuth2',
			gateResult: missingGateResult,
			// Bare `{}` is what Webhook.node returns when Only Run If evaluates falsy.
			webhookResult: {},
		});

		expect(checkCredentialStatus).not.toHaveBeenCalled();
		expect(responseCallback).not.toHaveBeenCalledWith(
			null,
			expect.objectContaining({ responseCode: 428 }),
		);
		expect(responseCallback).toHaveBeenCalledWith(
			null,
			expect.objectContaining({
				data: { message: 'Webhook call received' },
			}),
		);
		expect(workflowRunner.run).not.toHaveBeenCalled();
	});
});

describe('executeWebhook establishTriggerIdentity', () => {
	const RESOURCE_URL = 'https://n8n.test/webhook-test/abc?method=POST';
	const GRANT = { audiences: [RESOURCE_URL], executeAccessWorkflowId: WORKFLOW_ID };

	const resourceWithoutGrant: ProtectedResource = {
		id: `workflow-webhook-test:${WORKFLOW_ID}:abc`,
		surface: 'trigger',
		getResourceUrl: () => RESOURCE_URL,
		getAudiences: () => [RESOURCE_URL],
		scopes: [],
		authorize: async () => true,
	};

	const resourceWithGrant: ProtectedResource = { ...resourceWithoutGrant, getGrant: () => GRANT };

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();

		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		workflowRunner.run.mockResolvedValue(EXECUTION_ID);
		activeExecutions.getPostExecutePromise.mockReturnValue(new Promise(() => {}));
		executionContextService.buildTriggerIdentityCredentials.mockResolvedValue('sealed-context');
		// `establishExecutionContext` binds the execution id onto the sealed context; with no
		// execution id yet (or no sealed subject) it hands the context straight back.
		executionContextService.maybeBindExecutionId.mockImplementation(async (context) => context);
		// `establishExecutionContext` runs the hook pass over the seeded stack.
		executionContextService.augmentExecutionContextWithHooks.mockImplementation(
			async (_workflow, _startItem, context) => ({ context, triggerItems: null }),
		);
	});

	/**
	 * Drives `executeWebhook` for an `n8nOAuth2` Webhook node whose `webhook()` seeds the
	 * run with the caller it just authenticated — what `n8nOAuth2Auth` plus
	 * `context.establishTriggerIdentity` do in the node.
	 */
	const runWithTriggerIdentity = async (
		resource: ProtectedResource | undefined,
		options: { registrationIdentity?: string; establishesIdentity?: boolean } = {},
	) => {
		const { registrationIdentity, establishesIdentity = true } = options;
		let establishError: unknown;

		resourceRegistry.getByResourceUrl.mockResolvedValue(resource);

		const additionalData = {
			webhookWaitingBaseUrl: 'https://n8n.test/webhook-waiting',
			formWaitingBaseUrl: 'https://n8n.test/form-waiting',
		} as unknown as IWorkflowExecuteAdditionalData;
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

		webhookService.runWebhook.mockImplementation(async (_workflow, _webhookData, _node, data) => {
			if (establishesIdentity) {
				try {
					await data.establishTriggerIdentity!('caller-token', RESOURCE_URL);
				} catch (error) {
					establishError = error;
					throw error;
				}
			}
			return { workflowData: [[{ json: {} }]] };
		});

		const workflowStartNode = mock<INode>({
			name: 'Webhook',
			type: WEBHOOK_NODE_TYPE,
			typeVersion: 2,
			parameters: { authentication: 'n8nOAuth2' },
		});

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			connectionsBySourceNode: {},
			connectionsByDestinationNode: {},
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'webhook' } })),
			},
			expression: {
				getSimpleParameterValue: vi.fn().mockReturnValue('onReceived'),
				getComplexParameterValue: vi.fn().mockReturnValue('firstEntryJson'),
			},
		});

		await executeWebhook(
			workflow,
			{
				webhookDescription: { name: 'default' },
				workflowId: WORKFLOW_ID,
			} as unknown as IWebhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			workflowStartNode,
			'manual',
			undefined,
			undefined,
			undefined,
			mock<WebhookRequest>({ method: 'POST', contentType: undefined }),
			mock<express.Response>({ headersSent: false }),
			vi.fn(),
			undefined,
			{ encryptedRunnerIdentity: registrationIdentity },
		);

		return { additionalData, establishError };
	};

	it('seals the resource grant, so the run can still verify itself once the trigger is gone', async () => {
		const { additionalData } = await runWithTriggerIdentity(resourceWithGrant);

		expect(resourceRegistry.getByResourceUrl).toHaveBeenCalledWith(RESOURCE_URL);
		expect(executionContextService.buildTriggerIdentityCredentials).toHaveBeenCalledWith(
			'caller-token',
			RESOURCE_URL,
			GRANT,
			undefined,
			undefined,
		);
		expect(additionalData.encryptedRunnerIdentity).toBe('sealed-context');
	});

	it('hands the sealed context to the runner, so it survives the queue hop', async () => {
		await runWithTriggerIdentity(resourceWithGrant);

		const [runData] = workflowRunner.run.mock.calls[0];

		// Both the field the worker reads and the context persisted with the execution.
		expect(runData.encryptedRunnerIdentity).toBe('sealed-context');
		expect(runData.executionData?.executionData?.runtimeData?.credentials).toBe('sealed-context');
		expect(runData.executionData?.resultData.error).toBeUndefined();
	});

	it.each([
		['the resource has no grant', resourceWithoutGrant],
		['the resource has already stopped resolving', undefined],
	])('refuses to establish an identity when %s', async (_label, resource) => {
		const { additionalData, establishError } = await runWithTriggerIdentity(resource);

		expect(establishError).toBeInstanceOf(UnexpectedError);
		expect(executionContextService.buildTriggerIdentityCredentials).not.toHaveBeenCalled();
		expect(additionalData.encryptedRunnerIdentity).toBeUndefined();
		expect(Container.get(Logger).error).toHaveBeenCalledWith(
			'Cannot establish a trigger identity without a resource grant',
			{ workflowId: WORKFLOW_ID, resource: RESOURCE_URL },
		);
	});

	it('lets a node override the identity carried on the test-webhook registration', async () => {
		await runWithTriggerIdentity(resourceWithGrant, {
			registrationIdentity: 'registration-context',
		});

		const [runData] = workflowRunner.run.mock.calls[0];

		// The registration carrier is only a fallback: a node that authenticates the caller
		// itself establishes the stronger sealed carrier, and that is what the run uses.
		expect(runData.encryptedRunnerIdentity).toBe('sealed-context');
	});

	it('carries the test-webhook registration identity when no node establishes one', async () => {
		const { additionalData } = await runWithTriggerIdentity(resourceWithGrant, {
			registrationIdentity: 'registration-context',
			establishesIdentity: false,
		});

		const [runData] = workflowRunner.run.mock.calls[0];

		expect(executionContextService.buildTriggerIdentityCredentials).not.toHaveBeenCalled();
		expect(additionalData.encryptedRunnerIdentity).toBe('registration-context');
		expect(runData.encryptedRunnerIdentity).toBe('registration-context');
	});
});

// A trigger that establishes the caller's identity from inside `webhook()` gets its
// context before it produces items. The runner's establishment call must then run the
// context hooks against the real items, for both the replace and the merge paths.
describe('executeWebhook context hooks for an identity-establishing trigger', () => {
	const RESOURCE_URL = 'https://n8n.test/webhook/abc?method=POST';
	const resource: ProtectedResource = {
		id: `workflow-webhook:${WORKFLOW_ID}:abc`,
		surface: 'trigger',
		getResourceUrl: () => RESOURCE_URL,
		getAudiences: () => [RESOURCE_URL],
		scopes: [],
		authorize: async () => true,
		getGrant: () => ({ audiences: [RESOURCE_URL], executeAccessWorkflowId: WORKFLOW_ID }),
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();

		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		workflowRunner.run.mockResolvedValue(EXECUTION_ID);
		activeExecutions.getPostExecutePromise.mockReturnValue(new Promise(() => {}));
		resourceRegistry.getByResourceUrl.mockResolvedValue(resource);
		executionContextService.buildTriggerIdentityCredentials.mockResolvedValue('sealed-context');
		executionContextService.maybeBindExecutionId.mockImplementation(async (context) => context);
		// Behaves like the sensitive-field hook: it clears `headers.user-agent` from the items
		// it gets and stores a secure artifact when it found one.
		executionContextService.augmentExecutionContextWithHooks.mockImplementation(
			async (_workflow, startItem, context) => {
				const items = startItem.data.main[0];
				if (!items) return { context, triggerItems: [] };
				let found = false;
				for (const item of items) {
					const headers = item.json.headers as Record<string, unknown> | undefined;
					if (headers?.['user-agent'] !== undefined) {
						found = true;
						headers['user-agent'] = undefined;
					}
				}
				return {
					context: found ? { ...context, secureArtifacts: 'encrypted-artifacts' } : context,
					triggerItems: items,
				};
			},
		);
	});

	it.each([
		['Webhook with n8nOAuth2 (replace)', WEBHOOK_NODE_TYPE, { authentication: 'n8nOAuth2' }],
		['MCP Trigger (merge)', MCP_TRIGGER_NODE_TYPE, { authentication: 'n8nOAuth2' }],
		['Chat Trigger (merge)', CHAT_TRIGGER_NODE_TYPE, {}],
	])(
		'should apply the context hooks to the real trigger items for %s',
		async (_label, type, parameters) => {
			const additionalData = {
				webhookWaitingBaseUrl: 'https://n8n.test/webhook-waiting',
				formWaitingBaseUrl: 'https://n8n.test/form-waiting',
			} as unknown as IWorkflowExecuteAdditionalData;
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

			webhookService.runWebhook.mockImplementation(async (_workflow, _webhookData, _node, data) => {
				await data.establishTriggerIdentity!('caller-token', RESOURCE_URL);
				return {
					workflowData: [[{ json: { headers: { 'user-agent': 'raw-agent', host: 'n8n.test' } } }]],
				};
			});

			const workflowStartNode = mock<INode>({ name: 'Trigger', type, typeVersion: 2, parameters });
			const workflow = mock<Workflow>({
				id: WORKFLOW_ID,
				name: 'Test Workflow',
				connectionsBySourceNode: {},
				connectionsByDestinationNode: {},
				nodeTypes: {
					getByNameAndVersion: vi
						.fn()
						.mockReturnValue(mock<INodeType>({ description: { name: 'trigger' } })),
				},
				expression: {
					getSimpleParameterValue: vi.fn().mockReturnValue('onReceived'),
					getComplexParameterValue: vi.fn().mockReturnValue('firstEntryJson'),
				},
			});

			await executeWebhook(
				workflow,
				{
					webhookDescription: { name: 'default' },
					workflowId: WORKFLOW_ID,
				} as unknown as IWebhookData,
				mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
				workflowStartNode,
				'webhook',
				undefined,
				undefined,
				undefined,
				mock<WebhookRequest>({ method: 'POST', contentType: undefined }),
				mock<express.Response>({ headersSent: false }),
				vi.fn(),
			);

			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			const [runData] = workflowRunner.run.mock.calls[0];
			const runExecutionData = runData.executionData!;
			const startItem = () => runExecutionData.executionData!.nodeExecutionStack[0];

			// The identity was established against the placeholder, so the real items still
			// carry the field and the context waits for them.
			expect(runExecutionData.executionData!.runtimeData?.triggerItemHooksPending).toBe(true);
			expect(startItem().data.main[0]?.[0].json.headers).toMatchObject({
				'user-agent': 'raw-agent',
			});

			// What WorkflowRunner.run does before it persists the execution.
			await establishExecutionContext(
				workflow,
				runExecutionData,
				{ encryptedRunnerIdentity: runData.encryptedRunnerIdentity },
				runData.executionMode,
			);

			const context = runExecutionData.executionData!.runtimeData!;
			expect(startItem().data.main[0]).toHaveLength(1);
			expect(startItem().data.main[0]?.[0].json.headers).toEqual({
				'user-agent': undefined,
				host: 'n8n.test',
			});
			expect(context.secureArtifacts).toBe('encrypted-artifacts');
			expect(context.credentials).toBe('sealed-context');
			expect(context.triggerItemHooksPending).toBeUndefined();
		},
	);
});

describe('executeWebhook additional data', () => {
	/**
	 * Drives `executeWebhook` far enough for the node's `webhook()` to be called, and
	 * hands back the `additionalData` that the webhook layer extended.
	 */
	const resolveAdditionalData = async ({
		req = mock<WebhookRequest>({
			method: 'POST',
			contentType: undefined,
			originalUrl: '/form/abc',
			ip: '203.0.113.7',
		}),
		res = mock<express.Response>({ headersSent: false }),
		workflowStartNode = mock<INode>({
			name: 'Chat Trigger',
			type: CHAT_TRIGGER_NODE_TYPE,
			typeVersion: 1.5,
			parameters: { authentication: 'n8nUserAuth' },
		}),
		executionId,
		webhookResult = { workflowData: [[{ json: {} }]] },
	}: {
		req?: WebhookRequest;
		res?: express.Response;
		workflowStartNode?: INode;
		executionId?: string;
		webhookResult?: IWebhookResponseData;
	} = {}) => {
		resourceRegistry.getByResourceUrl.mockResolvedValue(undefined);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1', type: 'team' }),
		);
		workflowRunner.run.mockResolvedValue(EXECUTION_ID);
		activeExecutions.getPostExecutePromise.mockReturnValue(new Promise(() => {}));
		executionContextService.maybeBindExecutionId.mockImplementation(async (context) => context);
		executionContextService.augmentExecutionContextWithHooks.mockImplementation(
			async (_workflow, _startItem, context) => ({ context, triggerItems: null }),
		);

		const additionalData = {
			webhookWaitingBaseUrl: 'https://n8n.test/webhook-waiting',
			formWaitingBaseUrl: 'https://n8n.test/form-waiting',
		} as unknown as IWorkflowExecuteAdditionalData;
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);

		webhookService.runWebhook.mockResolvedValue(webhookResult);

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'chatTrigger' } })),
			},
			expression: {
				getSimpleParameterValue: vi.fn().mockReturnValue('onReceived'),
				getComplexParameterValue: vi.fn().mockReturnValue('firstEntryJson'),
			},
		});

		await executeWebhook(
			workflow,
			{
				webhookDescription: { name: 'default' },
				workflowId: WORKFLOW_ID,
			} as unknown as IWebhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			workflowStartNode,
			'manual',
			undefined,
			undefined,
			executionId,
			req,
			res,
			vi.fn(),
			undefined,
			{},
		);

		return additionalData;
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	it('projects the looked-up user down to the four public fields', async () => {
		userRepository.findByIdWithRole.mockResolvedValue(
			Object.assign(new Person(), {
				id: 'user-1',
				email: 'user@example.com',
				firstName: 'Test',
				lastName: 'User',
				// Extra entity fields, so the assertion below fails if the projection is dropped.
				password: 'hashed',
				mfaSecret: 'totp-secret',
				disabled: false,
			}),
		);

		const { getUserById } = await resolveAdditionalData();

		await expect(getUserById!('user-1')).resolves.toEqual({
			id: 'user-1',
			email: 'user@example.com',
			firstName: 'Test',
			lastName: 'User',
		});
		expect(userRepository.findByIdWithRole).toHaveBeenCalledWith('user-1');
	});

	it('resolves undefined for an id that no longer maps to a user', async () => {
		userRepository.findByIdWithRole.mockResolvedValue(null);

		const { getUserById } = await resolveAdditionalData();

		await expect(getUserById!('gone')).resolves.toBeUndefined();
	});

	it('returns the OAuth flow proxy refresh promise without replacement', async () => {
		const refreshPromise = new Promise<never>(() => {});
		oauth2FlowProxy.refresh.mockReturnValue(refreshPromise);

		const additionalData = await resolveAdditionalData();

		expect(additionalData.refreshN8nOAuth2Flow!('refresh-token', 'resource-url')).toBe(
			refreshPromise,
		);
	});

	it('begins the flow with the OAuth flow proxy', async () => {
		oauth2FlowProxy.begin.mockResolvedValue('https://idp.example/authorize');

		const additionalData = await resolveAdditionalData();

		await expect(
			additionalData.beginN8nOAuth2Flow!('resource-url', { query: 'a=b' }),
		).resolves.toBe('https://idp.example/authorize');
		expect(oauth2FlowProxy.begin).toHaveBeenCalledWith('resource-url', { query: 'a=b' });
	});

	it('shows "SSO is not available" to the caller of the trigger as a configuration error', async () => {
		const workflowStartNode = mock<INode>({ name: 'On form submission' });
		oauth2FlowProxy.begin.mockRejectedValue(new SsoNotAvailableError());

		const additionalData = await resolveAdditionalData({ workflowStartNode });
		const begin = additionalData.beginN8nOAuth2Flow!('resource-url', undefined);

		await expect(begin).rejects.toThrow(WorkflowConfigurationError);
		await expect(begin).rejects.toThrow('SSO is not available');
	});

	it('passes other errors of the flow start as they are', async () => {
		const error = new Error('Unknown trusted source: x');
		oauth2FlowProxy.begin.mockRejectedValue(error);

		const additionalData = await resolveAdditionalData();

		await expect(additionalData.beginN8nOAuth2Flow!('resource-url', undefined)).rejects.toBe(error);
	});

	it('completes the flow with the callback request', async () => {
		oauth2FlowProxy.complete.mockResolvedValue({ valid: false, reason: 'invalid_state' });

		const additionalData = await resolveAdditionalData();

		await expect(additionalData.completeN8nOAuth2Flow!('code', 'state')).resolves.toEqual({
			valid: false,
			reason: 'invalid_state',
		});
		expect(oauth2FlowProxy.complete).toHaveBeenCalledWith('code', 'state', {
			method: 'POST',
			url: '/form/abc',
			ip: '203.0.113.7',
		});
	});

	describe('execution admission', () => {
		const admission = mock<PreExecuteResult['admission']>();

		it('runs the admission check one time and gives the same result to the runner', async () => {
			workflowRunner.prepareNewExecution.mockResolvedValue({ admission });

			const { checkExecutionAdmission } = await resolveAdditionalData();

			await expect(checkExecutionAdmission!()).resolves.toEqual({ allowed: true });
			const [runData, , , , , , prepareExecution] = workflowRunner.run.mock.calls[0];
			expect(workflowRunner.prepareNewExecution).toHaveBeenCalledWith(
				{
					executionMode: 'manual',
					workflowData: runData.workflowData,
					projectId: 'project-1',
					projectType: 'team',
				},
				true,
			);
			expect(workflowRunner.prepareNewExecution.mock.calls[0][0].workflowData).toBe(
				runData.workflowData,
			);
			await expect(prepareExecution!(runData, true)).resolves.toEqual({ admission });
			expect(workflowRunner.prepareNewExecution).toHaveBeenCalledTimes(1);
		});

		it.each([
			{
				error: new PreExecuteBlockedError(
					new PolicyViolationError([
						{
							kind: 'execution-limit',
							checkId: 'execution-limit',
							message: 'The execution limit is reached',
							projectId: 'project-secret',
							matchedRuleId: 'rule-secret',
						},
					]),
				),
				message: 'The execution limit is reached',
				reported: false,
			},
			{
				error: new PolicyCheckFailedError('executionAdmission', ['correlation-1']),
				message: 'Could not verify policy, so the action was blocked',
				reported: true,
			},
			{
				error: new PreExecuteBlockedError(
					new BadRequestError('The quota of this instance is used up'),
				),
				message: 'The quota of this instance is used up',
				reported: false,
			},
			{
				error: new PreExecuteBlockedError(new Error('The quota service at 10.0.0.5 is down')),
				message: 'There was a problem executing the workflow',
				reported: true,
			},
			{
				error: new Error('The database is down'),
				message: 'There was a problem executing the workflow',
				reported: true,
			},
		])('refuses with "$message"', async ({ error, message, reported }) => {
			workflowRunner.prepareNewExecution.mockRejectedValue(error);

			const { checkExecutionAdmission } = await resolveAdditionalData();

			await expect(checkExecutionAdmission!()).resolves.toEqual({ allowed: false, message });
			expect(Container.get(ErrorReporter).error).toHaveBeenCalledTimes(reported ? 1 : 0);
		});

		it('admits a resumed execution without a new admission check', async () => {
			const { checkExecutionAdmission } = await resolveAdditionalData({
				executionId: EXECUTION_ID,
			});

			await expect(checkExecutionAdmission!()).resolves.toEqual({ allowed: true });
			expect(workflowRunner.prepareNewExecution).not.toHaveBeenCalled();
		});

		it('relays a cross-main refusal in queue mode to the main that holds the SSE session', async () => {
			const executionsConfig = Container.get(ExecutionsConfig);
			const publisher = mockInstance(Publisher);
			const marker = { _mcpToolRefusal: true, message: 'The execution limit is reached' };
			executionsConfig.mode = 'queue';
			try {
				await resolveAdditionalData({
					workflowStartNode: mock<INode>({
						name: 'MCP Server Trigger',
						type: MCP_TRIGGER_NODE_TYPE,
						typeVersion: 2,
						parameters: {},
					}),
					webhookResult: {
						noWebhookResponse: true,
						workflowData: [
							[
								{
									json: { mcpRefusalRelay: { sessionId: 'session-1', messageId: 'msg-1', marker } },
								},
							],
						],
					},
				});

				expect(publisher.publishMcpRelay).toHaveBeenCalledWith({
					sessionId: 'session-1',
					messageId: 'msg-1',
					response: marker,
				});
				expect(workflowRunner.run).not.toHaveBeenCalled();
			} finally {
				executionsConfig.mode = 'regular';
			}
		});
	});

	describe('validateN8nOAuth2Token', () => {
		const RESOURCE_URL = 'https://n8n.test/form/abc';
		const GRANT = { audiences: [RESOURCE_URL], executeAccessWorkflowId: WORKFLOW_ID };
		const CALLBACK_REQUEST = { method: 'POST', url: '/form/abc', ip: '203.0.113.7' };

		// The module init binds the contract; this harness loads no module.
		const admission = mock<ResourceAdmission>();
		Container.set(ResourceAdmission, admission);
		const trustedSourceStore = mock<TrustedSourceStore>();
		Container.set(TrustedSourceStore, trustedSourceStore);

		const resource = mock<ProtectedResource>({
			surface: 'trigger',
			getResourceUrl: () => RESOURCE_URL,
			getAudiences: () => [RESOURCE_URL],
			getAcceptedSourceIds: () => ['idp-1'],
			getGrant: () => GRANT,
		});

		const context: SecurityContext = {
			subject: {
				id: 'user-1',
				type: 'person',
				email: 'alice@example.com',
				firstName: 'Alice',
				lastName: 'Example',
			} as Principal,
			authMethod: 'oauth-access-token',
			subjectClaim: { sourceId: 'idp-1', issuer: 'https://idp.example', subject: 'idp-alice' },
			tokenScopes: [],
		};

		const sourceWithIdentity = (subject: 'binding' | 'n8n-user-id') =>
			({ config: { identity: { subject } } }) as unknown as TrustedSource;

		const request = () =>
			mock<WebhookRequest>({
				method: 'POST',
				contentType: undefined,
				originalUrl: '/form/abc',
				ip: '203.0.113.7',
				ctx: undefined,
			});

		/** The harness resets the registry; the resource is set after it ran. */
		const resolveWithResource = async (
			req = request(),
			res = mock<express.Response>({ headersSent: false }),
		) => {
			const additionalData = await resolveAdditionalData({ req, res });
			resourceRegistry.getByResourceUrl.mockResolvedValue(resource);
			return additionalData;
		};

		describe('Last used of the OAuth client', () => {
			const clientUsage = mockInstance(OAuthClientUsageService);
			const jwtService = mockInstance(JwtService);

			/** A context from n8n's own authorization server, which owns the local consents. */
			const localContext: SecurityContext = {
				...context,
				subjectClaim: {
					sourceId: SYSTEM_TRUSTED_SOURCE_ID,
					issuer: 'https://n8n.test',
					subject: 'user-1',
				},
				clientId: 'client-1',
			};

			beforeEach(() => {
				jwtService.decodeUnverified.mockReturnValue({ jti: 'token-1' });
			});

			it('records the use of a local grant when the trigger accepts the identity', async () => {
				admission.admitBearer.mockResolvedValue({ ok: true, context: localContext });
				const res = mock<express.Response>({ headersSent: false });
				const { validateN8nOAuth2Token, establishTriggerIdentity } = await resolveWithResource(
					request(),
					res,
				);

				await validateN8nOAuth2Token!('the-token', RESOURCE_URL);
				await establishTriggerIdentity!('the-token', RESOURCE_URL, 'user-1');

				expect(jwtService.decodeUnverified).toHaveBeenCalledWith('the-token');
				expect(clientUsage.recordUseWhenServed).toHaveBeenCalledWith(res, {
					userId: 'user-1',
					clientId: 'client-1',
					tokenId: 'token-1',
					accessToken: 'the-token',
				});
			});

			it('does not record the use of a token that the trigger does not accept', async () => {
				admission.admitBearer.mockResolvedValue({ ok: true, context: localContext });
				const { validateN8nOAuth2Token } = await resolveWithResource();

				await validateN8nOAuth2Token!('the-token', RESOURCE_URL);

				expect(clientUsage.recordUseWhenServed).not.toHaveBeenCalled();
			});

			it('does not record the use when the trigger accepts a different token', async () => {
				admission.admitBearer.mockResolvedValue({ ok: true, context: localContext });
				const { validateN8nOAuth2Token, establishTriggerIdentity } = await resolveWithResource();

				await validateN8nOAuth2Token!('the-token', RESOURCE_URL);
				await establishTriggerIdentity!('other-token', RESOURCE_URL, 'user-1');

				expect(clientUsage.recordUseWhenServed).not.toHaveBeenCalled();
			});

			it.each([
				{ name: 'from an external trusted source', admitted: context },
				{
					name: 'without a client id',
					admitted: { ...localContext, clientId: undefined },
				},
			])('does not record the use of a token $name', async ({ admitted }) => {
				admission.admitBearer.mockResolvedValue({ ok: true, context: admitted });
				const { validateN8nOAuth2Token, establishTriggerIdentity } = await resolveWithResource();

				await validateN8nOAuth2Token!('the-token', RESOURCE_URL);
				await establishTriggerIdentity!('the-token', RESOURCE_URL, 'user-1');

				expect(clientUsage.recordUseWhenServed).not.toHaveBeenCalled();
			});

			it('does not record the use of a token without a token id', async () => {
				admission.admitBearer.mockResolvedValue({ ok: true, context: localContext });
				jwtService.decodeUnverified.mockReturnValue({});
				const { validateN8nOAuth2Token, establishTriggerIdentity } = await resolveWithResource();

				await validateN8nOAuth2Token!('the-token', RESOURCE_URL);
				await establishTriggerIdentity!('the-token', RESOURCE_URL, 'user-1');

				expect(clientUsage.recordUseWhenServed).not.toHaveBeenCalled();
			});

			it('does not record the use of a refused token', async () => {
				admission.admitBearer.mockResolvedValue({
					ok: false,
					reason: 'revoked',
					advertised: {
						surface: 'trigger',
						resource: { url: RESOURCE_URL, acceptedAudiences: [RESOURCE_URL] },
					},
				});
				const { validateN8nOAuth2Token } = await resolveWithResource();

				await validateN8nOAuth2Token!('the-token', RESOURCE_URL);

				expect(clientUsage.recordUseWhenServed).not.toHaveBeenCalled();
			});
		});

		describe('trigger user', () => {
			it('records the admitted subject when the trigger accepts the identity', async () => {
				const additionalData = await resolveWithResource();

				await additionalData.validateN8nOAuth2Token!('the-token', RESOURCE_URL);
				// The node passes another subject. The admitted one wins.
				await additionalData.establishTriggerIdentity!('the-token', RESOURCE_URL, 'user-2');

				expect(additionalData.triggerUserId).toBe('user-1');
			});

			it('records no user when the trigger accepts a different token', async () => {
				const additionalData = await resolveWithResource();

				await additionalData.validateN8nOAuth2Token!('the-token', RESOURCE_URL);
				await additionalData.establishTriggerIdentity!('other-token', RESOURCE_URL, 'user-1');

				expect(additionalData.triggerUserId).toBeUndefined();
			});

			it('records no user when the token is only validated', async () => {
				const additionalData = await resolveWithResource();

				await additionalData.validateN8nOAuth2Token!('the-token', RESOURCE_URL);

				expect(additionalData.triggerUserId).toBeUndefined();
			});
		});

		beforeEach(() => {
			admission.admitBearer.mockResolvedValue({ ok: true, context });
			trustedSourceStore.getById.mockResolvedValue(sourceWithIdentity('binding'));
			executionContextService.buildTriggerIdentityCredentials.mockResolvedValue('sealed');
		});

		it('admits the bearer against the trigger resource and answers with the admitted user', async () => {
			const req = request();
			const { validateN8nOAuth2Token } = await resolveWithResource(req);

			const result = await validateN8nOAuth2Token!('the-token', RESOURCE_URL);

			expect(result).toEqual({
				valid: true,
				user: {
					id: 'user-1',
					email: 'alice@example.com',
					firstName: 'Alice',
					lastName: 'Example',
				},
			});
			expect(admission.admitBearer).toHaveBeenCalledWith(resource, CALLBACK_REQUEST, 'the-token');
			expect(req.ctx?.security).toBe(context);
		});

		// The admission decides and builds the challenge; the surface maps the reason to its answer.
		it.each([
			{ reason: 'source-not-accepted', answer: 'invalid_token' },
			{ reason: 'insufficient_scope', answer: 'insufficient_scope' },
		] as const)(
			'answers a $reason refusal with $answer and the challenge',
			async ({ reason, answer }) => {
				const refusal: Refused = {
					ok: false,
					reason,
					advertised: {
						surface: 'trigger',
						resource: { url: RESOURCE_URL, acceptedAudiences: [RESOURCE_URL] },
						acceptedSourceIds: ['idp-1'],
					},
				};
				admission.admitBearer.mockResolvedValue(refusal);
				admission.challenge.mockResolvedValue('the-challenge');
				const req = request();
				const { validateN8nOAuth2Token } = await resolveWithResource(req);

				const result = await validateN8nOAuth2Token!('the-token', RESOURCE_URL);

				expect(result).toEqual({ valid: false, reason: answer, challenge: 'the-challenge' });
				expect(admission.challenge).toHaveBeenCalledWith(refusal);
				expect(req.ctx).toBeUndefined();
			},
		);

		it('rejects a token for a resource that does not resolve', async () => {
			const { validateN8nOAuth2Token } = await resolveWithResource();
			resourceRegistry.getByResourceUrl.mockResolvedValue(undefined);

			const result = await validateN8nOAuth2Token!('the-token', RESOURCE_URL);

			expect(result).toEqual({ valid: false, reason: 'invalid_token' });
			expect(admission.admitBearer).not.toHaveBeenCalled();
		});

		// Only a binding-mode source has a row the worker gate can re-check.
		it.each([
			{
				name: 'seals the binding of a binding-mode source',
				subject: 'binding',
				binding: { sourceId: 'idp-1', subject: 'idp-alice' },
			},
			{
				name: 'seals no binding for a source that names the user by id',
				subject: 'n8n-user-id',
				binding: undefined,
			},
		] as const)('$name into the trigger identity', async ({ subject, binding }) => {
			trustedSourceStore.getById.mockResolvedValue(sourceWithIdentity(subject));
			const { validateN8nOAuth2Token, establishTriggerIdentity } = await resolveWithResource();

			await validateN8nOAuth2Token!('the-token', RESOURCE_URL);
			await establishTriggerIdentity!('the-token', RESOURCE_URL, 'user-1');

			expect(trustedSourceStore.getById).toHaveBeenCalledWith('idp-1');
			expect(executionContextService.buildTriggerIdentityCredentials).toHaveBeenCalledWith(
				'the-token',
				RESOURCE_URL,
				GRANT,
				'user-1',
				binding,
			);
		});
	});
});

// Reproduction for CAT-4050 / GitHub issue #36175: in `responseNode` mode, when
// a node fails before the Respond to Webhook node has run, the execution never
// sends a response. These tests pin down what the HTTP caller receives instead.
describe('executeWebhook in responseNode mode when the Respond node never runs', () => {
	// `mockInstance(Logger)` above already replaced the container binding.
	const logger = Container.get(Logger);
	/** An execution that failed at a node, as the reported agent branch does. */
	const erroredRun = mock<IRun>({
		mode: 'webhook',
		finished: false,
		status: 'error',
		data: {
			resultData: {
				error: new NodeOperationError(mock<INode>({ name: 'Agent' }), 'Model call failed'),
				runData: {},
				lastNodeExecuted: 'Agent',
			},
		},
	});

	/**
	 * Drives `executeWebhook` up to the point where the workflow is running, then
	 * hands back the deferred response promise that `executeWebhook` passed to
	 * `WorkflowRunner`, plus the post-execute deferred and the response callback.
	 * The caller decides in which order the two settle.
	 */
	const startWebhook = async ({
		responseMode = 'responseNode',
		startError,
	}: {
		responseMode?: string;
		/** Models a run that fails before it starts, as `WorkflowRunner.run` does it. */
		startError?: Error;
	} = {}) => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>({ otel: undefined }),
		);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		webhookService.runWebhook.mockResolvedValue({ workflowData: [[{ json: {} }]] });
		workflowRunner.run.mockImplementation(
			async (_runData, _loadStaticData, _realtime, _restartData, responsePromise) => {
				if (startError) responsePromise?.reject(startError);
				return EXECUTION_ID;
			},
		);

		const postExecute = createDeferredPromise<IRun | undefined>();
		activeExecutions.has.mockReturnValue(startError === undefined);
		activeExecutions.getPostExecutePromise.mockReturnValue(postExecute.promise);

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'webhook' } })),
			},
			expression: {
				// Return the webhook description value, so `responseMode` below applies.
				getSimpleParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getSimpleParameterValue']>) =>
						args[1] /* paramValue */ ?? args[5] /* defaultValue */,
				),
				getComplexParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getComplexParameterValue']>) =>
						args[1] /* paramValue */,
				),
			},
		});

		const webhookData = {
			webhookDescription: { name: 'default', responseMode },
			workflowId: WORKFLOW_ID,
		} as unknown as IWebhookData;

		const responseCallback = vi.fn();

		const returned = await executeWebhook(
			workflow,
			webhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			mock<INode>({ name: 'Webhook', type: WEBHOOK_NODE_TYPE, typeVersion: 2, parameters: {} }),
			'webhook',
			undefined,
			undefined,
			undefined,
			mock<WebhookRequest>({ method: 'POST', contentType: undefined, headers: {} }),
			mock<express.Response>({ headersSent: false }),
			responseCallback,
		);

		// Argument 5 of `WorkflowRunner.run` is the deferred response promise.
		const responsePromise = workflowRunner.run.mock
			.calls[0][4] as IDeferredPromise<IExecuteResponsePromiseData>;

		return { responsePromise, postExecute, responseCallback, returned };
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	// `WorkflowRunner` calls `resolveExecutionResponsePromise` before
	// `finalizeExecution`, so the sentinel usually settles first. Either ordering must
	// produce the same answer.
	it('responds 500 when the response promise settles first', async () => {
		const { responsePromise, postExecute, responseCallback } = await startWebhook();

		responsePromise.resolve(EXECUTION_ENDED_WITHOUT_RESPONSE);
		postExecute.resolve(erroredRun);
		await new Promise(process.nextTick);

		expect(responseCallback.mock.calls[0]).toEqual([
			null,
			{ data: { message: 'Error in workflow' }, responseCode: 500 },
		]);
		expect(logger.warn).toHaveBeenCalledWith(
			'Webhook execution failed before a response was sent',
			{
				executionId: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				responseMode: 'responseNode',
				lastNodeExecuted: 'Agent',
			},
		);
	});

	it('responds 500 without a lookup when the run failed before it started', async () => {
		const { responseCallback, returned } = await startWebhook({
			responseMode: 'lastNode',
			startError: new Error('Credential is not accessible'),
		});

		// Test webhooks read an undefined id as "the workflow did not run".
		expect(returned).toBe(EXECUTION_ID);
		expect(responseCallback).toHaveBeenCalledExactlyOnceWith(null, {
			data: { message: 'Error in workflow' },
			responseCode: 500,
		});
		expect(logger.warn).toHaveBeenCalledWith('Webhook execution failed before it started', {
			executionId: EXECUTION_ID,
			workflowId: WORKFLOW_ID,
			responseMode: 'lastNode',
		});
		expect(activeExecutions.getPostExecutePromise).not.toHaveBeenCalled();
		expect(Container.get(ErrorReporter).error).not.toHaveBeenCalled();
	});

	it('answers once with the start error when the run failed before it started', async () => {
		const startError = new Error('Credential is not accessible');

		const { responseCallback } = await startWebhook({ startError });
		await new Promise(process.nextTick);

		expect(responseCallback).toHaveBeenCalledExactlyOnceWith(startError, {});
		expect(activeExecutions.getPostExecutePromise).not.toHaveBeenCalled();
	});

	it('responds 500 when the post-execute promise settles first', async () => {
		const { responsePromise, postExecute, responseCallback } = await startWebhook();

		postExecute.resolve(erroredRun);
		await new Promise(process.nextTick);
		responsePromise.resolve(EXECUTION_ENDED_WITHOUT_RESPONSE);
		await new Promise(process.nextTick);

		expect(responseCallback.mock.calls[0]).toEqual([
			null,
			{ data: { message: 'Error in workflow' }, responseCode: 500 },
		]);
	});

	it('responds only once when the Respond to Webhook node answered before the failure', async () => {
		const { responsePromise, postExecute, responseCallback } = await startWebhook();

		responsePromise.resolve({ body: { ok: true }, headers: {}, statusCode: 200 });
		await new Promise(process.nextTick);
		postExecute.resolve(erroredRun);
		await new Promise(process.nextTick);

		expect(responseCallback).toHaveBeenCalledTimes(1);
		expect(responseCallback.mock.calls[0]).toEqual([
			null,
			{ data: { ok: true }, headers: {}, responseCode: 200 },
		]);
	});

	it('responds with an empty body when a successful execution never reached the node', async () => {
		const { responsePromise, postExecute, responseCallback } = await startWebhook();

		const successfulRun = mock<IRun>({
			mode: 'webhook',
			finished: true,
			status: 'success',
			data: { resultData: { error: undefined, runData: {}, lastNodeExecuted: 'Agent' } },
		});

		responsePromise.resolve(EXECUTION_ENDED_WITHOUT_RESPONSE);
		postExecute.resolve(successfulRun);
		await new Promise(process.nextTick);

		expect(responseCallback.mock.calls[0]).toEqual([null, { data: undefined, responseCode: 200 }]);
	});

	it('does not answer again while an offloaded binary response is still streaming', async () => {
		// The stream never arrives, so the binary branch has not answered yet when the
		// execution fails. The post-execute handler must not answer in its place.
		vi.mocked(Container.get(BinaryDataService).getAsStream).mockReturnValue(
			new Promise<Readable>(() => {}),
		);

		const { responsePromise, postExecute, responseCallback } = await startWebhook();

		responsePromise.resolve({
			body: { binaryData: { id: 'binary-1' } },
			headers: {},
			statusCode: 200,
		});
		await new Promise(process.nextTick);
		postExecute.resolve(erroredRun);
		await new Promise(process.nextTick);

		expect(responseCallback).not.toHaveBeenCalled();
	});

	it('does not answer twice when the node responded and the execution then succeeded', async () => {
		const { responsePromise, postExecute, responseCallback } = await startWebhook();

		const successfulRun = mock<IRun>({
			mode: 'webhook',
			finished: true,
			status: 'success',
			data: { resultData: { error: undefined, runData: {}, lastNodeExecuted: 'Agent' } },
		});

		responsePromise.resolve({ body: { ok: true }, headers: {}, statusCode: 200 });
		await new Promise(process.nextTick);
		postExecute.resolve(successfulRun);
		await new Promise(process.nextTick);

		expect(responseCallback).toHaveBeenCalledTimes(1);
	});
});

// AGENT-1495: Manual chat history must use the workflow's JSON response in every mode.
describe('executeWebhook manual chat history', () => {
	const historyRequest = { action: 'loadPreviousSession', sessionId: 's1' };
	const history = {
		data: [
			{
				lc: 1,
				type: 'constructor',
				id: ['langchain_core', 'messages', 'HumanMessage'],
				kwargs: { content: 'Earlier question', additional_kwargs: {} },
			},
			{
				lc: 1,
				type: 'constructor',
				id: ['langchain_core', 'messages', 'AIMessage'],
				kwargs: { content: 'Earlier reply', additional_kwargs: {} },
			},
		],
	};

	const successfulRun: IRun = {
		mode: 'webhook',
		status: 'success',
		startedAt: new Date(0),
		storedAt: 'db',
		data: createRunExecutionData({
			resultData: {
				lastNodeExecuted: 'Load History',
				runData: {
					'Load History': [
						{
							startTime: 0,
							executionIndex: 0,
							executionTime: 0,
							source: [],
							data: { main: [[{ json: history }]] },
						},
					],
				},
			},
		}),
	};

	const createChatTrigger = (responseMode: string): INode => ({
		id: 'chat-trigger',
		name: 'Chat Trigger',
		type: CHAT_TRIGGER_NODE_TYPE,
		typeVersion: 1.4,
		position: [0, 0],
		parameters: {
			public: true,
			mode: 'webhook',
			options: { responseMode, loadPreviousSession: 'manually', allowedOrigins: '*' },
		},
	});

	const createWebhookData = (node: INode, responseMode: string): IWebhookData => ({
		httpMethod: 'POST',
		node: node.name,
		path: 'chat',
		webhookDescription: {
			httpMethod: 'POST',
			path: 'chat',
			name: 'default',
			responseMode,
			responseData: 'firstEntryJson',
		},
		workflowId: WORKFLOW_ID,
		workflowExecuteAdditionalData: mock<IWorkflowExecuteAdditionalData>(),
	});

	let postExecute: IDeferredPromise<IRun | undefined>;

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();

		postExecute = createDeferredPromise<IRun | undefined>();
		activeExecutions.has.mockReturnValue(true);
		activeExecutions.getPostExecutePromise.mockReturnValue(postExecute.promise);
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>({ otel: undefined }),
		);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		webhookService.runWebhook.mockResolvedValue({ workflowData: [[{ json: historyRequest }]] });
		workflowRunner.run.mockImplementation(
			async (_runData, _loadStaticData, _realtime, _restartData, responsePromise) => {
				responsePromise?.resolve({
					body: history,
					headers: { 'content-type': 'application/json' },
					statusCode: 200,
				});
				return EXECUTION_ID;
			},
		);
	});

	const startWebhook = async (
		responseMode: string,
		body: IDataObject = historyRequest,
		type = CHAT_TRIGGER_NODE_TYPE,
	) => {
		const workflowStartNode = { ...createChatTrigger(responseMode), type };
		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Chat history workflow',
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'chatTrigger' } })),
			},
			expression: {
				getSimpleParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getSimpleParameterValue']>) =>
						args[1] ?? args[5],
				),
				getComplexParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getComplexParameterValue']>) =>
						args[1] ?? args[5],
				),
			},
		});
		const req = mock<WebhookRequest>({
			method: 'POST',
			contentType: 'application/json',
			headers: {},
		});
		req.readRawBody.mockImplementation(async () => {
			req.rawBody = Buffer.from(JSON.stringify(body));
			req.encoding = 'utf8';
		});
		const res = mock<express.Response>({ headersSent: false });
		const responseCallback = vi.fn<WebhookResponseCallback>();

		await executeWebhook(
			workflow,
			createWebhookData(workflowStartNode, responseMode),
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Chat history workflow' }),
			workflowStartNode,
			'webhook',
			undefined,
			undefined,
			undefined,
			req,
			res,
			responseCallback,
		);

		return { req, res, responseCallback };
	};

	it.each(['lastNode', 'responseNode', 'streaming', 'responseNodes'])(
		'returns the workflow history as plain JSON in %s mode',
		async (responseMode) => {
			const { req, res, responseCallback } = await startWebhook(responseMode);
			postExecute.resolve(successfulRun);
			await new Promise(process.nextTick);

			expect(req.body).toEqual(historyRequest);
			expect(res.send).not.toHaveBeenCalled();
			const [runData] = workflowRunner.run.mock.calls[0];
			expect(runData.streamingEnabled).not.toBe(true);
			expect(runData.httpResponse).toBeUndefined();
			expect(runData.callerAwaitsOutcome).toBe('response');
			if (responseMode === 'responseNode') expect(runData.forceFullExecutionData).not.toBe(true);
			expect(activeExecutions.setResponseMode).toHaveBeenCalledWith(
				EXECUTION_ID,
				responseMode === 'responseNode' ? 'responseNode' : 'lastNode',
			);
			expect(responseCallback).toHaveBeenCalledOnce();
			const [error, response] = responseCallback.mock.calls[0];
			expect(error).toBeNull();
			let body: unknown;
			if (isWebhookStaticResponse(response)) body = response.body;
			else if (!isWebhookResponse(response)) body = response.data;
			expect(body).toEqual(history);
		},
	);

	it.each(['lastNode', 'streaming', 'responseNodes'])(
		'returns history in %s mode when the worker already finished',
		async (responseMode) => {
			const scalingService = mockInstance(ScalingService);
			scalingService.addJob.mockResolvedValueOnce(mock<Job>({ id: 'job-1' }));
			scalingService.waitForJob.mockResolvedValueOnce();
			scalingService.popJobResult.mockReturnValueOnce({
				success: true,
				status: 'success',
				startedAt: successfulRun.startedAt,
				stoppedAt: new Date(1),
				lastNodeExecuted: successfulRun.data.resultData.lastNodeExecuted,
			});

			const executionPersistence = mock<ExecutionPersistence>();
			const persistedRun: IExecutionResponse = {
				...successfulRun,
				id: EXECUTION_ID,
				workflowId: WORKFLOW_ID,
				workflowData: mock<IWorkflowBase>(),
				createdAt: successfulRun.startedAt,
				finished: true,
				customData: {},
				annotation: { tags: [] },
			};
			executionPersistence.findSingleExecution.mockResolvedValueOnce(persistedRun);
			const credentialsPermissionChecker = mock<CredentialsPermissionChecker>();
			credentialsPermissionChecker.check.mockResolvedValueOnce({ personalCredentialsCount: 0 });

			const runner = new WorkflowRunner(
				mock(),
				mock(),
				activeExecutions,
				mock(),
				executionPersistence,
				mock(),
				mock(),
				credentialsPermissionChecker,
				mock(),
				mock(),
				mock(),
				mock(),
				mock<ExecutionsConfig>({ mode: 'queue' }),
				mock<StorageConfig>({ modeTag: 'db' }),
				mock<ExternalHooks>({ hasHook: () => false }),
				engineV2Dispatcher,
				mock(),
				mock(),
			);
			mockInstance(PoolConfigService).resolvePoolForExecution.mockResolvedValueOnce({
				queueName: 'jobs',
				poolName: undefined,
			});
			vi.spyOn(ExecutionLifecycleHooks, 'getLifecycleHooksForScalingMain').mockReturnValueOnce(
				mock(),
			);
			vi.spyOn(runner, 'establishContextForPersistence').mockResolvedValueOnce(undefined);
			workflowRunner.prepareNewExecution.mockResolvedValueOnce({ admission: mock() });
			workflowRunner.run.mockImplementationOnce(runner.run.bind(runner));

			activeExecutions.addNewRun.mockResolvedValueOnce(EXECUTION_ID);
			activeExecutions.finalizeExecution.mockImplementationOnce((_, run) =>
				postExecute.resolve(run),
			);
			const { responseCallback } = await startWebhook(responseMode);
			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalled());

			expect(scalingService.popJobResult).toHaveBeenCalledBefore(activeExecutions.setResponseMode);
			expect(responseCallback).toHaveBeenCalledExactlyOnceWith(
				null,
				expect.objectContaining({ body: history, code: 200 }),
			);
		},
	);

	it.each(['streaming', 'responseNodes'])(
		'keeps %s mode for normal chat messages',
		async (responseMode) => {
			const { res } = await startWebhook(responseMode, {
				action: 'sendMessage',
				chatInput: 'Hello',
				sessionId: 's1',
			});
			postExecute.resolve(successfulRun);

			const [runData] = workflowRunner.run.mock.calls[0];
			expect(runData.forceFullExecutionData).not.toBe(true);
			if (responseMode === 'streaming') {
				expect(runData.streamingEnabled).toBe(true);
				expect(runData.httpResponse).toBe(res);
			} else {
				expect(res.send).toHaveBeenCalledWith(
					expect.objectContaining({ executionStarted: true, executionId: EXECUTION_ID }),
				);
			}
		},
	);

	it('keeps streaming for other webhook node types with the same action', async () => {
		const { res } = await startWebhook('streaming', historyRequest, WEBHOOK_NODE_TYPE);
		postExecute.resolve(successfulRun);

		const [runData] = workflowRunner.run.mock.calls[0];
		expect(runData.forceFullExecutionData).not.toBe(true);
		expect(runData.streamingEnabled).toBe(true);
		expect(runData.httpResponse).toBe(res);
	});

	it.each(['lastNode', 'responseNode', 'streaming', 'responseNodes'])(
		'sends JSON through live webhooks and the HTTP response handler in %s mode',
		async (responseMode) => {
			const trigger = createChatTrigger(responseMode);
			const nodeTypes = mock<NodeTypes>();
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mock<INodeType>({
					description: {
						name: 'chatTrigger',
						properties: [
							{
								displayName: 'Options',
								name: 'options',
								type: 'collection',
								default: {},
								options: [
									{
										displayName: 'Response Mode',
										name: 'responseMode',
										type: 'string',
										default: '',
									},
									{
										displayName: 'Load Previous Session',
										name: 'loadPreviousSession',
										type: 'string',
										default: 'manually',
									},
								],
							},
						],
					},
				}),
			);
			const workflowRepository = mock<WorkflowRepository>();
			workflowRepository.get.mockResolvedValue(
				mock<WorkflowEntity>({
					id: WORKFLOW_ID,
					name: 'Chat history workflow',
					activeVersionId: 'v1',
					staticData: {},
					shared: [],
					activeVersion: { versionId: 'v1', nodes: [trigger], connections: {} },
				}),
			);
			webhookService.findWebhook.mockResolvedValue(
				mock<WebhookEntity>({ workflowId: WORKFLOW_ID, node: trigger.name, webhookPath: 'chat' }),
			);
			webhookService.getNodeWebhooks.mockReturnValue([createWebhookData(trigger, responseMode)]);
			activeExecutions.getPostExecutePromise.mockResolvedValue(successfulRun);
			vi.spyOn(WorkflowExpression.prototype, 'acquireIsolate').mockResolvedValue(true);
			vi.spyOn(WorkflowExpression.prototype, 'releaseIsolate').mockResolvedValue();
			vi.mocked(isWebhookHtmlSandboxingDisabled).mockReturnValue(true);
			const liveWebhooks = new LiveWebhooks(
				mock<Logger>(),
				nodeTypes,
				webhookService,
				workflowRepository,
				mock<WorkflowStaticDataService>(),
				mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
				mock<WorkflowPublishedDataService>(),
				mock<ExpressionEngineConfig>(),
				mock<WorkflowPublisherService>(),
				mock<WorkflowVersionedSettingsService>(),
			);
			const app = express();
			app.use(rawBodyReader);
			app.post('/:path', createWebhookHandlerFor(liveWebhooks));
			const server = await startServer(app);
			try {
				const response = await fetch(`${server.url}chat`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(historyRequest),
					signal: AbortSignal.timeout(5000),
				});

				expect(Container.get(Logger).error).not.toHaveBeenCalled();
				expect(response.status).toBe(200);
				expect(response.headers.get('content-type')).toContain('application/json');
				expect(response.headers.get('transfer-encoding')).toBeNull();
				await expect(response.json()).resolves.toEqual(history);
			} finally {
				await server.close();
			}
		},
	);
});

describe('executeWebhook response-mode callback contract', () => {
	/**
	 * Callers treat the response callback as the "response is done" signal: it
	 * settles the promise they await and releases the expression isolate in their
	 * `finally`. Modes that write the response themselves used to return without
	 * calling back, so that promise stayed pending forever and the isolate — a
	 * native `isolated-vm` resource that only `dispose()` frees — was stranded for
	 * the life of the process.
	 *
	 * One case per self-responding mode, so the next mode that forgets is caught
	 * here rather than in production memory.
	 */
	const startWebhook = async (
		responseMode: string,
		webhookResult: IWebhookResponseData = { workflowData: [[{ json: {} }]] },
	) => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>({
				// A real string: the formPage branch builds a URL from it.
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
				otel: undefined,
			}),
		);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		webhookService.runWebhook.mockResolvedValue(webhookResult);
		workflowRunner.run.mockResolvedValue(EXECUTION_ID);
		activeExecutions.getPostExecutePromise.mockReturnValue(
			createDeferredPromise<IRun | undefined>().promise,
		);

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'webhook' } })),
			},
			expression: {
				// Return the webhook description value, so `responseMode` below applies.
				getSimpleParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getSimpleParameterValue']>) =>
						args[1] ?? args[5],
				),
				getComplexParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getComplexParameterValue']>) => args[1],
				),
			},
		});

		const responseCallback = vi.fn();

		await executeWebhook(
			workflow,
			{
				webhookDescription: { name: 'default', responseMode },
				workflowId: WORKFLOW_ID,
			} as unknown as IWebhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			mock<INode>({ name: 'Webhook', type: WEBHOOK_NODE_TYPE, typeVersion: 2, parameters: {} }),
			'webhook',
			undefined,
			undefined,
			undefined,
			mock<WebhookRequest>({ method: 'POST', contentType: undefined, headers: {} }),
			mock<express.Response>({ headersSent: false }),
			responseCallback,
		);

		await new Promise(process.nextTick);

		return { responseCallback };
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	it('invokes the response callback exactly once in formPage mode', async () => {
		const { responseCallback } = await startWebhook('formPage');

		expect(responseCallback).toHaveBeenCalledTimes(1);
		expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
	});

	it('invokes the response callback exactly once when the node answered itself in onReceived mode', async () => {
		const { responseCallback } = await startWebhook('onReceived', {
			noWebhookResponse: true,
			workflowData: [[{ json: {} }]],
		});

		expect(responseCallback).toHaveBeenCalledTimes(1);
		expect(responseCallback).toHaveBeenCalledWith(null, { noWebhookResponse: true });
	});
});

describe('executeWebhook onReceived response body', () => {
	const startTriggerWebhook = async (
		webhookResult: IWebhookResponseData,
		responseData?: string,
	) => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>({
				otel: undefined,
				webhookWaitingBaseUrl: 'http://localhost/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost/form-waiting',
			}),
		);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		webhookService.runWebhook.mockResolvedValue(webhookResult);
		workflowRunner.run.mockResolvedValue(EXECUTION_ID);

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'typeformTrigger' } })),
			},
			// Apply the default only for an unset parameter, as the real implementation does.
			expression: {
				getSimpleParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getSimpleParameterValue']>) =>
						args[1] === undefined ? args[5] : args[1],
				),
				getComplexParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getComplexParameterValue']>) =>
						args[1] === undefined ? args[5] : args[1],
				),
			},
		});

		const responseCallback = vi.fn();

		await executeWebhook(
			workflow,
			{
				webhookDescription: {
					name: 'default',
					httpMethod: 'POST',
					responseMode: 'onReceived',
					path: 'webhook',
					responseData,
				},
				workflowId: WORKFLOW_ID,
			} as unknown as IWebhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			mock<INode>({
				name: 'Typeform Trigger',
				type: 'n8n-nodes-base.typeformTrigger',
				typeVersion: 1,
				parameters: {},
			}),
			'webhook',
			undefined,
			undefined,
			undefined,
			mock<WebhookRequest>({ method: 'POST', contentType: undefined, headers: {} }),
			mock<express.Response>({ headersSent: false }),
			responseCallback,
		);

		await new Promise(process.nextTick);

		return { responseCallback };
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	it.each([
		[
			'the default message when no response is set',
			undefined,
			{ workflowData: [[{ json: {} }]] },
			{ message: 'Workflow was started' },
		],
		[
			'the webhook response that the trigger returns',
			undefined,
			{ workflowData: [[{ json: {} }]], webhookResponse: { accepted: true } },
			{ accepted: true },
		],
		['the configured response data', 'thanks!', { workflowData: [[{ json: {} }]] }, 'thanks!'],
	])('answers with %s', async (_label, responseData, webhookResult, body) => {
		const { responseCallback } = await startTriggerWebhook(webhookResult, responseData);

		expect(responseCallback).toHaveBeenCalledTimes(1);
		expect(responseCallback).toHaveBeenCalledWith(null, expect.objectContaining({ body }));
	});

	describe('when the response data is an expression', () => {
		const WAITING_URL = 'http://localhost/webhook-waiting';

		const signedResumeUrl = (resumeToken: string) => {
			const url = new URL(`${WAITING_URL}/${EXECUTION_ID}`);
			url.searchParams.set(WAITING_TOKEN_QUERY_PARAM, resumeToken);
			return url.toString();
		};

		/** Runs the webhook with the real expression engine and returns the response body. */
		const respondWithExpression = async ({
			responseData,
			nodeResponse,
			nodeType = WEBHOOK_NODE_TYPE,
			waitingRunData,
		}: {
			responseData: string;
			/** What the node itself evaluated the response data to, before the run starts. */
			nodeResponse: unknown;
			nodeType?: string;
			/** The data of the waiting execution that the webhook resumes. */
			waitingRunData?: IRunExecutionData;
		}) => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>({
					otel: undefined,
					variables: { project_id: 'abc' },
					webhookWaitingBaseUrl: WAITING_URL,
					formWaitingBaseUrl: 'http://localhost/form-waiting',
				}),
			);
			ownershipService.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-1', name: 'Project 1' }),
			);
			webhookService.runWebhook.mockResolvedValue({
				workflowData: [[{ json: {} }]],
				webhookResponse: nodeResponse,
			});
			workflowRunner.run.mockResolvedValue(EXECUTION_ID);

			const startNode: INode = {
				id: 'webhook-node',
				name: 'Webhook',
				type: nodeType,
				typeVersion: 2,
				position: [0, 0],
				parameters: { options: { responseData } },
			};
			// A plain object: a deep mock returns truthy values for unset property flags,
			// and the Workflow constructor then removes the `=` from the expression.
			const nodeTypeDescription = {
				description: {
					name: 'webhook',
					properties: [
						{
							displayName: 'Options',
							name: 'options',
							type: 'collection',
							default: {},
							options: [
								{ displayName: 'Response Data', name: 'responseData', type: 'string', default: '' },
							],
						},
					],
				},
			} as unknown as INodeType;
			const workflow = new Workflow({
				id: WORKFLOW_ID,
				name: 'Test Workflow',
				nodes: [startNode],
				connections: {},
				active: true,
				nodeTypes: mock<INodeTypes>({ getByNameAndVersion: () => nodeTypeDescription }),
			});
			const responseCallback = vi.fn();

			await executeWebhook(
				workflow,
				{
					webhookDescription: {
						name: 'default',
						httpMethod: 'POST',
						responseMode: 'onReceived',
						path: 'webhook',
						responseData: '={{ $parameter.options.responseData }}',
					},
					workflowId: WORKFLOW_ID,
				} as unknown as IWebhookData,
				mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
				startNode,
				'webhook',
				undefined,
				waitingRunData,
				waitingRunData ? EXECUTION_ID : undefined,
				mock<WebhookRequest>({ method: 'POST', contentType: undefined, headers: {} }),
				mock<express.Response>({ headersSent: false }),
				responseCallback,
			);
			await new Promise(process.nextTick);

			expect(responseCallback).toHaveBeenCalledTimes(1);
			const [error, response] = responseCallback.mock.calls[0];
			expect(error).toBeNull();
			return response.body as unknown;
		};

		it('answers with the execution id and the variables', async () => {
			const body = await respondWithExpression({
				responseData: '={{ { projectId: $vars.project_id, executionId: $execution.id } }}',
				nodeResponse: { projectId: 'abc', executionId: PLACEHOLDER_EMPTY_EXECUTION_ID },
			});

			expect(body).toEqual({ projectId: 'abc', executionId: EXECUTION_ID });
		});

		it.each([
			'={{ { url: $execution.resumeUrl } }}',
			'={{ { url: $execution.resumeUrl, projectId: $vars.project_id } }}',
			'={{ { url: $execution.resumeFormUrl, projectId: $vars.project_id } }}',
			'={{ { url: $resumeWebhookUrl } }}',
			'={{ { execution: $execution, projectId: $vars.project_id } }}',
		])('answers without the resume token of a new execution for %s', async (responseData) => {
			const body = await respondWithExpression({ responseData, nodeResponse: 'node response' });

			const { resumeToken } = workflowRunner.run.mock.calls[0][0].executionData!;
			expect(resumeToken).toEqual(expect.any(String));
			// The body comes from the evaluation after the run starts, not from the node.
			expect(JSON.stringify(body)).toContain(EXECUTION_ID);
			expect(JSON.stringify(body)).not.toContain(resumeToken);
		});

		it.each([
			[
				'$execution.resumeUrl with a variable',
				'={{ { projectId: $vars.project_id, resumeUrl: $execution.resumeUrl } }}',
				{ projectId: 'abc', resumeUrl: signedResumeUrl('resume-token') },
			],
			['$resumeWebhookUrl', '={{ $resumeWebhookUrl }}', signedResumeUrl('resume-token')],
		])(
			'keeps the resume URL of a resumed Wait node valid for %s',
			async (_, responseData, body) => {
				const waitingRunData = createRunExecutionData({
					resumeToken: 'resume-token',
					executionData: {
						nodeExecutionStack: [
							{
								node: mock<INode>({ name: 'Webhook' }),
								data: { main: [[{ json: {} }]] },
								source: null,
							},
						],
					},
				});

				await expect(
					respondWithExpression({
						responseData,
						nodeResponse: body,
						nodeType: WAIT_NODE_TYPE,
						waitingRunData,
					}),
				).resolves.toEqual(body);
			},
		);
	});
});

describe('executeWebhook policy refusals', () => {
	const NOW = new Date('2026-12-01T00:00:00.000Z');
	const startNode = mock<INode>({
		id: 'node-1',
		name: 'Webhook',
		type: WEBHOOK_NODE_TYPE,
		typeVersion: 2,
		parameters: {},
	});

	const refusal = (resetsAt?: string) =>
		new PolicyViolationError([
			{
				kind: 'execution-limit',
				checkId: 'execution-limit',
				message: 'The execution limit is reached',
				projectId: 'project-secret',
				matchedRuleId: 'rule-secret',
				...(resetsAt ? { resetsAt } : {}),
			},
			{ kind: 'other-policy', checkId: 'other', message: 'Another policy blocked it' },
		]);

	const startStreamingWebhook = async (error: Error) => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>({ otel: undefined }),
		);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		webhookService.runWebhook.mockResolvedValue({
			workflowData: [[{ json: {} }]],
			noWebhookResponse: true,
		});
		workflowRunner.run.mockRejectedValue(error);

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'webhook' } })),
			},
			expression: {
				getSimpleParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getSimpleParameterValue']>) =>
						args[1] ?? args[5],
				),
				getComplexParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getComplexParameterValue']>) => args[1],
				),
			},
		});

		const res = mock<express.Response>({ headersSent: true, writableEnded: false });

		const thrown = await executeWebhook(
			workflow,
			{
				webhookDescription: { name: 'default', responseMode: 'streaming' },
				workflowId: WORKFLOW_ID,
			} as unknown as IWebhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			startNode,
			'webhook',
			undefined,
			undefined,
			undefined,
			mock<WebhookRequest>({ method: 'POST', contentType: undefined, headers: {} }),
			res,
			vi.fn(),
		).then(
			() => undefined,
			(e: unknown) => e,
		);

		return { res, thrown };
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
		vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		[
			'a policy violation',
			refusal('2026-12-01T00:05:00.000Z'),
			'The execution limit is reached',
			false,
		],
		[
			'a failed policy check',
			new PolicyCheckFailedError('executionAdmission', ['correlation-1']),
			'Could not verify policy',
			true,
		],
	])(
		'writes an error chunk and ends an open stream on %s',
		async (_label, error, content, reported) => {
			const { res, thrown } = await startStreamingWebhook(error);

			expect(thrown).toBeInstanceOf(Error);
			expect(Container.get(ErrorReporter).error).toHaveBeenCalledTimes(reported ? 1 : 0);

			expect(res.write).toHaveBeenCalledTimes(1);
			const written = String(vi.mocked(res.write).mock.calls[0][0]);
			expect(written.endsWith('\n')).toBe(true);
			const chunk = JSON.parse(written) as Record<string, unknown>;
			expect(chunk).toEqual({
				type: 'error',
				content: expect.stringContaining(content),
				metadata: {
					nodeId: 'node-1',
					nodeName: 'Webhook',
					runIndex: 0,
					itemIndex: 0,
					timestamp: NOW.getTime(),
				},
			});
			expect(written).not.toContain('executionAdmission');
			expect(res.flush).toHaveBeenCalled();
			expect(res.end).toHaveBeenCalled();
			expect(res.setHeader).not.toHaveBeenCalledWith('Retry-After', expect.anything());
		},
	);
});

describe('executeWebhook on engine v2', () => {
	const errorReporter = Container.get(ErrorReporter);
	/** Response handlers registered by the responder, by execution ID. */
	let dataPlane: Map<string, (response: ExecutionResponse) => void>;
	let unsubscribe = vi.fn<() => void>();
	/** The data plane mints uuidv7 ids, not the numeric ids v1 uses. */
	const ENGINE_EXECUTION_ID = '019606a1-0000-7000-8000-000000000001';
	/** What the webhook node produces for a request that uploaded a file. */
	const filePayload = {
		workflowData: [
			[{ json: {}, binary: { data: { id: 'filesystem:abc', data: '', mimeType: 'image/png' } } }],
		],
	} as IWebhookResponseData;
	/** A header expression that reads a property of a missing value, so it throws. */
	const BROKEN_HEADER_EXPRESSION = '={{ $json.missing.name }}';

	const webhookNode = (type = WEBHOOK_NODE_TYPE, parameters: INode['parameters'] = {}): INode => ({
		id: 'webhook-node-id',
		name: 'Webhook',
		type,
		typeVersion: 2,
		position: [0, 0],
		parameters,
	});

	const startWebhook = async ({
		responseMode = 'onReceived',
		startNode = webhookNode(),
		webhookResult = { workflowData: [[{ json: { body: 'hi' } }]] } as IWebhookResponseData,
		executionId,
		engineResume,
		destinationNode,
		responseHeaders,
		response = mock<express.Response>({ headersSent: false, writableEnded: false }),
		method = 'POST',
		childNodes = [],
	}: {
		responseMode?: string;
		startNode?: INode;
		webhookResult?: IWebhookResponseData;
		executionId?: string;
		engineResume?: EngineV2ResumeRequest;
		destinationNode?: IDestinationNode;
		/** The response headers configured on the webhook node, as an expression. */
		responseHeaders?: string;
		response?: express.Response;
		method?: 'GET' | 'POST';
		/** The nodes after the start node. */
		childNodes?: INode[];
	} = {}) => {
		webhookService.runWebhook.mockResolvedValue(webhookResult);

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			getChildNodes: vi.fn(() => childNodes.map((node) => node.name)),
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'webhook' } })),
			},
			expression: {
				getSimpleParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getSimpleParameterValue']>) =>
						args[1] ?? args[5],
				),
				getComplexParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getComplexParameterValue']>) => {
						if (args[1] === BROKEN_HEADER_EXPRESSION) {
							throw new ExpressionError("Cannot read properties of undefined (reading 'name')");
						}
						return args[1];
					},
				),
			},
		});

		// Set after `mock()`, which would wrap the nodes so that every unset property is truthy.
		workflow.nodes = Object.fromEntries(childNodes.map((node) => [node.name, node]));

		const responseReceived = createDeferredPromise();
		const responseCallback = vi.fn<WebhookResponseCallback>(() => responseReceived.resolve());

		const returned = await executeWebhook(
			workflow,
			{
				webhookDescription: { name: 'default', responseMode, responseHeaders },
				workflowId: WORKFLOW_ID,
			} as unknown as IWebhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			startNode,
			'webhook',
			undefined,
			executionId === undefined
				? undefined
				: createRunExecutionData({
						executionData: {
							nodeExecutionStack: [
								{ node: startNode, data: { main: [[{ json: {} }]] }, source: null },
							],
						},
					}),
			executionId,
			mock<WebhookRequest>({ method, contentType: undefined, headers: {} }),
			response,
			responseCallback,
			destinationNode,
			{ engineResume },
		);

		return { response, responseCallback, responseReceived: responseReceived.promise, returned };
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();

		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>({
				otel: undefined,
				webhookWaitingBaseUrl: 'http://localhost/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost/form-waiting',
			}),
		);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		// The webhook path asks before it can build the run data, so it goes through
		// `handlesWorkflow`, not `routesToEngineV2`.
		engineV2Dispatcher.handlesWorkflow.mockReturnValue(true);
		engineDataPlaneProxy.isAvailable.mockReturnValue(true);
		workflowRunner.run.mockResolvedValue(ENGINE_EXECUTION_ID);
		// A v2 run keeps no control-plane execution.
		activeExecutions.has.mockReturnValue(false);
		dataPlane = new Map();
		unsubscribe = vi.fn();
	});

	/**
	 * Makes the next wait time out, as the registry does when no answer arrives
	 * within the response timeout.
	 */
	const timeOutNextWait = () =>
		vi
			.spyOn(Container.get(EngineV2WebhookResponseRegistry), 'waitForResponse')
			.mockImplementationOnce(async (executionId) => ({
				executionId,
				outcome: Promise.resolve({ status: 'timeout' as const }),
				release: vi.fn(),
			}));

	/** Ends the run the request is waiting on, as the data plane would. */
	const answerRun = (status: EndedMessage['status'], lastStep: EndedMessage['lastStep']): void => {
		const executionId = workflowRunner.run.mock.calls[0][0].engineV2ExecutionId as string;
		dataPlane.get(executionId)?.({
			type: 'ended',
			executionId,
			workflowId: WORKFLOW_ID,
			status,
			lastStep,
		});
	};

	beforeAll(() => {
		// The host hands the response registry its receiver at boot. Keeping each run's
		// handler is how a test plays the data plane answering.
		Container.get(EngineV2WebhookResponseRegistry).useReceiver(
			mock<ExecutionResponseReceiver>({
				receive: vi.fn(async (executionId: string, handler: (r: ExecutionResponse) => void) => {
					dataPlane.set(executionId, handler);
					// Reassigned for each test, so read it when the listener goes.
					return () => unsubscribe();
				}),
			}),
		);
	});

	describe('onReceived', () => {
		it('answers on receipt and returns the data plane execution id', async () => {
			const { responseCallback, returned } = await startWebhook();

			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			expect(returned).toBe(ENGINE_EXECUTION_ID);
			expect(responseCallback).toHaveBeenCalledTimes(1);
			expect(responseCallback.mock.calls[0][0]).toBeNull();
		});

		it('carries the destination node, so the dispatcher can refuse a partial run', async () => {
			const destinationNode: IDestinationNode = { nodeName: 'Edit Fields', mode: 'inclusive' };

			await startWebhook({ destinationNode });

			// `prepareExecutionData` only stores it on `executionData.startData`, where
			// the dispatcher's guard cannot see it.
			expect(workflowRunner.run.mock.calls[0][0].destinationNode).toEqual(destinationNode);
		});

		it('resumes under the id of the waiting execution', async () => {
			const engineResume = { stepId: 'step-1', token: 't' };

			await startWebhook({
				startNode: webhookNode(WAIT_NODE_TYPE),
				executionId: ENGINE_EXECUTION_ID,
				engineResume,
			});

			expect(workflowRunner.run.mock.calls[0][0].engineV2ExecutionId).toBe(ENGINE_EXECUTION_ID);
			expect(workflowRunner.run.mock.calls[0][3]).toEqual(
				expect.objectContaining({ executionId: ENGINE_EXECUTION_ID, engineResume }),
			);
		});

		it('reports a resume with a v1 execution id as a bug, before the node runs', async () => {
			await startWebhook({ startNode: webhookNode(WAIT_NODE_TYPE), executionId: '42' });

			expect(errorReporter.error).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'An engine v2 resume needs a v2 execution id' }),
				expect.anything(),
			);
			expect(webhookService.runWebhook).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it('dispatches the run without a response expectation, because nobody listens', async () => {
			await startWebhook();

			expect(workflowRunner.run.mock.calls[0][0].engineV2Response).toBeUndefined();
			expect(dataPlane.size).toBe(0);
		});

		it('does not touch the control-plane execution registry', async () => {
			await startWebhook();

			expect(activeExecutions.setResponseMode).not.toHaveBeenCalled();
			expect(activeExecutions.getPostExecutePromise).not.toHaveBeenCalled();
		});
	});

	describe('the execution id', () => {
		it.each(['onReceived', 'lastNode'])(
			'exists before the webhook node runs, and the run is dispatched under it, in %s mode',
			async (responseMode) => {
				await startWebhook({ responseMode });

				// The node writes its files under this id, so the run must use the same one.
				const additionalData = webhookService.runWebhook.mock.calls[0][3];
				expect(additionalData.executionId).toBeDefined();
				expect(workflowRunner.run.mock.calls[0][0].engineV2ExecutionId).toBe(
					additionalData.executionId,
				);
			},
		);
	});

	describe('a payload with a file', () => {
		it('starts the run and keeps the file', async () => {
			const binaryDataService = Container.get(BinaryDataService);

			const { responseCallback } = await startWebhook({ webhookResult: filePayload });

			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			expect(responseCallback.mock.calls[0][0]).toBeNull();
			expect(binaryDataService.deleteManyByBinaryDataId).not.toHaveBeenCalled();
		});
	});

	describe('lastNode', () => {
		it('dispatches the run under the id the answer is listened for on', async () => {
			await startWebhook({ responseMode: 'lastNode' });

			// The listener is created before the run starts, and the run has to use
			// the id it listens under, so a fast answer is not lost.
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			const dispatchedId = workflowRunner.run.mock.calls[0][0].engineV2ExecutionId as string;
			expect(dataPlane.has(dispatchedId)).toBe(true);
		});

		it('tells the dispatcher that the caller waits for the run end', async () => {
			const waitForResponse = vi.spyOn(
				Container.get(EngineV2WebhookResponseRegistry),
				'waitForResponse',
			);

			const { response } = await startWebhook({ responseMode: 'lastNode' });

			const { engineV2Response, engineV2ExecutionId } = workflowRunner.run.mock.calls[0][0];
			expect(engineV2Response).toEqual({ responseMode: 'lastNode' });
			expect(waitForResponse).toHaveBeenCalledWith(
				engineV2ExecutionId,
				{ kind: 'runEnd' },
				response,
			);
		});

		it('answers with a 500 when a Respond node fails because the caller waits for the run end', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'lastNode' });

			// The engine refuses the Respond node's response, so the node fails the run.
			answerRun('failed', {
				nodeId: 'respond',
				nodeName: 'Respond to Webhook',
				status: 'failed',
				outputs: null,
				error: {
					name: 'UserError',
					message: 'The Webhook node answers when the last node finishes, not with this node.',
				},
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback.mock.calls[0]).toEqual([
				null,
				{ data: { message: 'Error in workflow' }, responseCode: 500 },
			]);
		});

		it('answers with the data of the step the run ended on', async () => {
			const { responseCallback, responseReceived } = await startWebhook({
				responseMode: 'lastNode',
			});

			answerRun('completed', {
				nodeId: 'edit-fields',
				nodeName: 'Edit Fields',
				status: 'completed',
				outputs: [[{ json: { ok: true } }]],
			});

			// The first response with step data loads the compatibility module on demand.
			await responseReceived;
			expect(responseCallback).toHaveBeenCalledTimes(1);
			expect(responseCallback).toHaveBeenCalledWith(
				null,
				expect.objectContaining({ body: [{ ok: true }], code: 200 }),
			);
		});

		it('answers that nothing was returned when the step produced no data', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'lastNode' });

			answerRun('completed', {
				nodeId: 'edit-fields',
				nodeName: 'Edit Fields',
				status: 'skipped',
				outputs: null,
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback.mock.calls[0]).toEqual([
				null,
				{
					data: {
						message: 'Workflow executed successfully but the last node did not return any data',
					},
					responseCode: 200,
				},
			]);
		});

		it('answers with a failure when the run ended on a failed step', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'lastNode' });

			answerRun('failed', {
				nodeId: 'edit-fields',
				nodeName: 'Edit Fields',
				status: 'failed',
				outputs: null,
				error: { name: 'NodeOperationError', message: 'it broke' },
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback.mock.calls[0]).toEqual([
				null,
				{ data: { message: 'Error in workflow' }, responseCode: 500 },
			]);
		});

		it('answers with a timeout when the run does not send an ended message', async () => {
			timeOutNextWait();
			const { responseCallback } = await startWebhook({ responseMode: 'lastNode' });

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback.mock.calls[0]).toEqual([
				null,
				{
					data: { message: 'The workflow did not answer in time' },
					responseCode: 504,
				},
			]);
		});

		it('answers with the channel error when the response is undeliverable', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'lastNode' });
			const executionId = workflowRunner.run.mock.calls[0][0].engineV2ExecutionId as string;

			dataPlane.get(executionId)?.({
				type: 'undeliverable',
				executionId,
				error: { code: 'RESPONSE_TOO_LARGE', message: 'The response is too large.' },
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback.mock.calls[0]).toEqual([
				null,
				{
					data: { message: 'The response is too large.' },
					responseCode: 500,
				},
			]);
		});

		it('answers with an error when the run is cancelled', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'lastNode' });
			const executionId = workflowRunner.run.mock.calls[0][0].engineV2ExecutionId as string;

			dataPlane.get(executionId)?.({
				type: 'ended',
				executionId,
				workflowId: 'wf-1',
				status: 'cancelled',
				lastStep: null,
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback.mock.calls[0]).toEqual([
				null,
				{ data: { message: 'The execution was cancelled' }, responseCode: 500 },
			]);
		});
	});

	describe('responseNode', () => {
		it('tells the dispatcher that the caller waits for a step response', async () => {
			const waitForResponse = vi.spyOn(
				Container.get(EngineV2WebhookResponseRegistry),
				'waitForResponse',
			);

			const { response } = await startWebhook({ responseMode: 'responseNode' });

			const { engineV2Response, engineV2ExecutionId } = workflowRunner.run.mock.calls[0][0];
			expect(engineV2Response).toEqual({ responseMode: 'responseNode' });
			expect(waitForResponse).toHaveBeenCalledWith(
				engineV2ExecutionId,
				{ kind: 'stepResponse' },
				response,
			);
		});

		it('answers with the response published by the data plane', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'responseNode' });
			const executionId = workflowRunner.run.mock.calls[0][0].engineV2ExecutionId as string;

			dataPlane.get(executionId)?.({
				type: 'response',
				executionId,
				payload: { body: { ok: true }, headers: {}, statusCode: 200 },
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(workflowRunner.run).toHaveBeenCalledTimes(1);
			expect(responseCallback).toHaveBeenCalledWith(null, {
				data: { ok: true },
				headers: {},
				responseCode: 200,
			});
		});

		it('answers with an empty body when the response has no body key', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'responseNode' });
			const executionId = workflowRunner.run.mock.calls[0][0].engineV2ExecutionId as string;

			dataPlane.get(executionId)?.({
				type: 'response',
				executionId,
				payload: { headers: { location: 'https://example.com' }, statusCode: 307 },
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback).toHaveBeenCalledWith(null, {
				data: undefined,
				headers: { location: 'https://example.com' },
				responseCode: 307,
			});
		});

		it('answers with an empty body when the Respond node never runs', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'responseNode' });

			// The engine leaves the outputs out, because this caller waits for a step response.
			answerRun('completed', {
				nodeId: 'edit-fields',
				nodeName: 'Edit Fields',
				status: 'completed',
				outputs: null,
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback).toHaveBeenCalledWith(null, {
				data: undefined,
				responseCode: 200,
			});
		});

		it('answers with the channel error when the response is undeliverable', async () => {
			const { responseCallback } = await startWebhook({ responseMode: 'responseNode' });
			const executionId = workflowRunner.run.mock.calls[0][0].engineV2ExecutionId as string;

			dataPlane.get(executionId)?.({
				type: 'undeliverable',
				executionId,
				error: { code: 'RESPONSE_TOO_LARGE', message: 'The response is too large.' },
			});

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback).toHaveBeenCalledWith(null, {
				data: { message: 'The response is too large.' },
				responseCode: 500,
			});
		});

		it('answers with a timeout when no terminal outcome arrives', async () => {
			timeOutNextWait();
			const { responseCallback } = await startWebhook({ responseMode: 'responseNode' });

			await vi.waitFor(() => expect(responseCallback).toHaveBeenCalledTimes(1));
			expect(responseCallback).toHaveBeenCalledWith(null, {
				data: { message: 'The workflow did not answer in time' },
				responseCode: 504,
			});
		});
	});

	describe('streaming', () => {
		it('tells the dispatcher that the caller waits for a stream', async () => {
			const waitForResponse = vi.spyOn(
				Container.get(EngineV2WebhookResponseRegistry),
				'waitForResponse',
			);

			const { response } = await startWebhook({ responseMode: 'streaming' });

			const { engineV2Response, engineV2ExecutionId } = workflowRunner.run.mock.calls[0][0];
			expect(engineV2Response).toEqual({ responseMode: 'streaming' });
			expect(waitForResponse).toHaveBeenCalledWith(
				engineV2ExecutionId,
				{ kind: 'stream' },
				response,
			);

			// End the run, so its heartbeat and listener do not outlive the test.
			answerRun('completed', {
				nodeId: 'webhook-node-id',
				nodeName: 'Webhook',
				status: 'completed',
				outputs: null,
			});
			await vi.waitFor(() => expect(unsubscribe).toHaveBeenCalledTimes(1));
		});

		it('ends the stream when the run cannot start', async () => {
			// The streaming node sends the headers before the run starts.
			const response = mock<express.Response>({ headersSent: true, writableEnded: false });
			workflowRunner.run.mockRejectedValueOnce(new Error('start failed'));

			await expect(startWebhook({ responseMode: 'streaming', response })).rejects.toThrow(
				'There was a problem executing the workflow',
			);

			expect(response.end).toHaveBeenCalledTimes(1);
			expect(unsubscribe).toHaveBeenCalledTimes(1);
		});

		it('ends the stream when the responder cannot listen for the run', async () => {
			const response = mock<express.Response>({ headersSent: true, writableEnded: false });
			vi.spyOn(
				Container.get(EngineV2WebhookResponseRegistry),
				'waitForResponse',
			).mockRejectedValueOnce(new OperationalError('Engine v2 is at capacity'));

			await expect(startWebhook({ responseMode: 'streaming', response })).rejects.toThrow(
				'There was a problem executing the workflow',
			);

			expect(response.end).toHaveBeenCalledTimes(1);
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it('completes with one error record when the failed run already sent one', async () => {
			const { response } = await startWebhook({ responseMode: 'streaming' });
			const executionId = workflowRunner.run.mock.calls[0][0].engineV2ExecutionId as string;
			expect(workflowRunner.run.mock.calls[0][0].httpResponse).toBeUndefined();
			const errorChunk = {
				type: 'error' as const,
				content: 'it broke',
				metadata: {
					nodeId: 'edit-fields',
					nodeName: 'Edit Fields',
					runIndex: 0,
					itemIndex: 0,
					timestamp: 1,
				},
			};

			dataPlane.get(executionId)?.({ type: 'chunk', executionId, payload: errorChunk });
			answerRun('failed', {
				nodeId: 'edit-fields',
				nodeName: 'Edit Fields',
				status: 'failed',
				outputs: null,
				error: { name: 'NodeOperationError', message: 'it broke' },
			});

			expect(response.write).toHaveBeenCalledTimes(1);
			expect(response.write).toHaveBeenCalledWith(`${JSON.stringify(errorChunk)}\n`);
			expect(response.flush).toHaveBeenCalledTimes(1);
			expect(response.end).toHaveBeenCalledTimes(1);
		});

		it('ends an open response and releases its listener on timeout', async () => {
			vi.useFakeTimers();
			const engineConfig = Container.get(EngineConfig);
			const previousTimeout = engineConfig.webhookResponseTimeout;
			engineConfig.webhookResponseTimeout = 10;

			try {
				const { response, responseCallback } = await startWebhook({ responseMode: 'streaming' });
				await vi.advanceTimersByTimeAsync(10);

				expect(response.end).toHaveBeenCalledTimes(1);
				expect(unsubscribe).toHaveBeenCalledTimes(1);
				expect(responseCallback).not.toHaveBeenCalled();
			} finally {
				engineConfig.webhookResponseTimeout = previousTimeout;
				vi.useRealTimers();
			}
		});
	});

	describe('rejections', () => {
		const reasonFrom = (responseCallback: ReturnType<typeof vi.fn>) => {
			const error = responseCallback.mock.calls[0][0] as ResponseError;
			return { status: error.httpStatusCode, message: error.message };
		};

		it.each([
			{
				name: 'the hostedChat response mode',
				options: { responseMode: 'hostedChat' },
				message:
					"Engine v2 does not support the 'hostedChat' response mode yet. Respond immediately instead.",
			},
			{
				name: 'a chat trigger',
				options: { startNode: webhookNode(CHAT_TRIGGER_NODE_TYPE) },
				message: 'Engine v2 cannot run the "Webhook" trigger yet.',
			},
			{
				name: 'an MCP trigger',
				options: { startNode: webhookNode(MCP_TRIGGER_NODE_TYPE) },
				message: 'Engine v2 cannot run the "Webhook" trigger yet.',
			},
			{
				name: 'an identity webhook',
				options: { startNode: webhookNode(WEBHOOK_NODE_TYPE, { authentication: 'n8nOAuth2' }) },
				message:
					'Engine v2 cannot run the "Webhook" trigger yet, because it takes credentials from the request.',
			},
			{
				name: 'a resume answered by a Respond to Webhook node',
				options: { executionId: ENGINE_EXECUTION_ID, responseMode: 'responseNode' },
				message:
					'Engine v2 cannot answer a resume request from a Respond to Webhook node or from the next form page yet.',
			},
			{
				name: 'a resume answered with the last node',
				options: { executionId: ENGINE_EXECUTION_ID, responseMode: 'lastNode' },
				message:
					'Engine v2 cannot answer a resume request with the last node yet. Set the waiting node to respond immediately.',
			},
			{
				name: 'a resume answered by the next form page',
				options: { executionId: ENGINE_EXECUTION_ID, responseMode: 'formPage' },
				message:
					'Engine v2 cannot answer a resume request from a Respond to Webhook node or from the next form page yet.',
			},
			{
				name: 'a trigger that takes credentials from the request',
				options: {
					startNode: webhookNode(WEBHOOK_NODE_TYPE, {
						contextEstablishmentHooks: { hooks: [{ hookName: 'HttpHeaderExtractor' }] },
					}),
				},
				message:
					'Engine v2 cannot run the "Webhook" trigger yet, because it takes credentials from the request.',
			},
		])('answers 400 for $name before the node runs', async ({ options, message }) => {
			const { responseCallback } = await startWebhook(options);

			expect(reasonFrom(responseCallback)).toEqual({ status: 400, message });
			// A streaming node, and the chat/MCP/Agent365 triggers, answer the request
			// themselves. Refusing after that could not send this 400.
			expect(webhookService.runWebhook).not.toHaveBeenCalled();
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		// The GET only renders the form, so a refusal on the submit alone would come
		// after the person filled it in.
		it.each(['GET', 'POST'] as const)(
			'answers 400 for a %s to a form trigger followed by a Form Ending',
			async (method) => {
				const { responseCallback } = await startWebhook({
					method,
					startNode: webhookNode(FORM_TRIGGER_NODE_TYPE),
					childNodes: [
						{ ...webhookNode(FORM_NODE_TYPE, { operation: 'completion' }), name: 'Form Ending' },
					],
				});

				expect(reasonFrom(responseCallback)).toEqual({
					status: 400,
					message: 'Engine v2 cannot run a form that has more pages or a Form Ending yet.',
				});
				expect(webhookService.runWebhook).not.toHaveBeenCalled();
			},
		);

		it('answers 400, not 500, when the engine-v2 module is disabled', async () => {
			engineDataPlaneProxy.isAvailable.mockReturnValue(false);

			const { responseCallback } = await startWebhook();

			expect(reasonFrom(responseCallback)).toEqual({
				status: 400,
				message:
					'Engine v2 is not available. Enable the `engine-v2` module with N8N_ENABLED_MODULES.',
			});
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it('deletes the stored file when the run fails after the node stored it', async () => {
			const binaryDataService = Container.get(BinaryDataService);

			// The headers are evaluated after the node ran and before the run is
			// dispatched, so the control plane still owns the file.
			const { responseCallback } = await startWebhook({
				webhookResult: filePayload,
				responseHeaders: BROKEN_HEADER_EXPRESSION,
			});

			// Not a refusal with a status: the generic failure the catch block sends.
			expect(reasonFrom(responseCallback)).toEqual({
				status: undefined,
				message: 'There was a problem executing the workflow',
			});
			// No execution will ever own the file, so nothing else would prune it.
			expect(binaryDataService.deleteManyByBinaryDataId).toHaveBeenCalledExactlyOnceWith([
				'filesystem:abc',
			]);
			expect(workflowRunner.run).not.toHaveBeenCalled();
		});

		it('keeps the reason when the stored file cannot be deleted', async () => {
			vi.mocked(Container.get(BinaryDataService).deleteManyByBinaryDataId).mockRejectedValueOnce(
				new Error('disk gone'),
			);

			const { responseCallback } = await startWebhook({
				webhookResult: filePayload,
				responseHeaders: BROKEN_HEADER_EXPRESSION,
			});

			expect(reasonFrom(responseCallback)).toEqual({
				status: undefined,
				message: 'There was a problem executing the workflow',
			});
		});

		it('surfaces the reason a rejected dispatch gives, rather than a generic failure', async () => {
			workflowRunner.run.mockRejectedValueOnce(
				new UserError('Engine v2 is not available. Enable the `engine-v2` module.'),
			);

			const { responseCallback } = await startWebhook();

			expect(reasonFrom(responseCallback)).toEqual({
				status: 400,
				message: 'Engine v2 is not available. Enable the `engine-v2` module.',
			});
			expect(errorReporter.error).not.toHaveBeenCalled();
		});
	});
});

describe('executeWebhook when the node webhook throws', () => {
	const startNode = mock<INode>({
		name: 'Form Ending',
		type: FORM_NODE_TYPE,
		typeVersion: 2,
		parameters: { operation: 'completion' },
	});

	const runRequest = async ({
		runExecutionData,
		executionId,
		method = 'GET',
		onResume,
		webhookResult,
	}: {
		runExecutionData?: IRunExecutionData;
		executionId?: string;
		method?: 'GET' | 'POST';
		onResume?: () => void;
		webhookResult?: IWebhookResponseData;
	}) => {
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-1', name: 'Project 1' }),
		);
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>({ otel: undefined }),
		);
		engineV2Dispatcher.handlesWorkflow.mockReturnValue(false);
		if (webhookResult !== undefined) {
			webhookService.runWebhook.mockResolvedValue(webhookResult);
		} else {
			webhookService.runWebhook.mockRejectedValue(
				new Error('No binary data with field data found.'),
			);
		}
		workflowRunner.run.mockResolvedValue(EXECUTION_ID);

		const workflow = mock<Workflow>({
			id: WORKFLOW_ID,
			name: 'Test Workflow',
			nodes: { [startNode.name]: startNode },
			getChildNodes: vi.fn().mockReturnValue([]),
			nodeTypes: {
				getByNameAndVersion: vi
					.fn()
					.mockReturnValue(mock<INodeType>({ description: { name: 'form' } })),
			},
			expression: {
				getSimpleParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getSimpleParameterValue']>) =>
						args[1] ?? args[5],
				),
				getComplexParameterValue: vi.fn(
					(...args: Parameters<Workflow['expression']['getComplexParameterValue']>) => args[1],
				),
			},
		});
		const responseCallback = vi.fn();

		await executeWebhook(
			workflow,
			{
				webhookDescription: { name: 'default', responseMode: 'onReceived' },
				workflowId: WORKFLOW_ID,
			} as unknown as IWebhookData,
			mock<IWorkflowBase>({ id: WORKFLOW_ID, name: 'Test Workflow' }),
			startNode,
			'webhook',
			undefined,
			runExecutionData,
			executionId,
			mock<WebhookRequest>({ method, headers: {}, contentType: undefined, body: {} }),
			mock<express.Response>({ headersSent: false }),
			responseCallback,
			undefined,
			{ onResume },
		);

		return { responseCallback };
	};

	const expectErrorResponse = (responseCallback: ReturnType<typeof vi.fn>) => {
		expect(responseCallback).toHaveBeenCalledTimes(1);
		expect(responseCallback).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'Workflow Form Error: Workflow could not be started!' }),
			{},
		);
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.clearAllMocks();
	});

	it('should leave a finished execution as it was', async () => {
		const runExecutionData = createRunExecutionData({
			executionData: { nodeExecutionStack: [] },
		});

		const { responseCallback } = await runRequest({ runExecutionData, executionId: EXECUTION_ID });

		expectErrorResponse(responseCallback);
		expect(workflowRunner.run).not.toHaveBeenCalled();
		expect(runExecutionData.executionData?.nodeExecutionStack).toEqual([]);
		expect(Container.get(ErrorReporter).error).toHaveBeenCalledTimes(1);
	});

	// On a POST resume, `disableNode` has already disabled the waiting node.
	it.each([
		{ method: 'GET' as const, disabled: false },
		{ method: 'POST' as const, disabled: true },
	])('should leave a waiting execution as it was on $method', async ({ method, disabled }) => {
		const runData = { Trigger: [mock<ITaskData>()] };
		const savedRunData = { Trigger: [...runData.Trigger] };
		const waitingNode = { ...startNode, disabled };
		const runExecutionData = createRunExecutionData({
			executionData: {
				nodeExecutionStack: [
					{ node: waitingNode, data: { main: [[{ json: { submitted: true } }]] }, source: null },
				],
			},
			resultData: { runData, lastNodeExecuted: 'Form Ending' },
		});

		const onResume = vi.fn();
		const { responseCallback } = await runRequest({
			runExecutionData,
			executionId: EXECUTION_ID,
			method,
			onResume,
		});

		expect(onResume).not.toHaveBeenCalled();

		expectErrorResponse(responseCallback);
		expect(workflowRunner.run).not.toHaveBeenCalled();
		expect(runExecutionData.resultData.runData).toBe(runData);
		expect(runExecutionData.resultData.runData).toEqual(savedRunData);
		expect(runExecutionData.resultData.error).toBeUndefined();
		expect(runExecutionData.executionData?.nodeExecutionStack[0].data.main).toEqual([
			[{ json: { submitted: true } }],
		]);
	});

	it('should call onResume once before a waiting execution resumes', async () => {
		const runExecutionData = createRunExecutionData({
			executionData: {
				nodeExecutionStack: [{ node: startNode, data: { main: [[]] }, source: null }],
			},
			resultData: { runData: {}, lastNodeExecuted: 'Form Ending' },
		});
		const onResume = vi.fn();

		await runRequest({
			runExecutionData,
			executionId: EXECUTION_ID,
			method: 'POST',
			onResume,
			webhookResult: { workflowData: [[{ json: { ok: true } }]] },
		});

		expect(onResume).toHaveBeenCalledTimes(1);
		expect(workflowRunner.run).toHaveBeenCalledTimes(1);
		expect(onResume.mock.invocationCallOrder[0]).toBeLessThan(
			workflowRunner.run.mock.invocationCallOrder[0],
		);
	});

	it('should not resume when the node returns no workflow data', async () => {
		const runExecutionData = createRunExecutionData({
			executionData: {
				nodeExecutionStack: [{ node: startNode, data: { main: [[]] }, source: null }],
			},
		});
		const onResume = vi.fn();

		await runRequest({
			runExecutionData,
			executionId: EXECUTION_ID,
			onResume,
			webhookResult: {},
		});

		expect(workflowRunner.run).not.toHaveBeenCalled();
		expect(onResume).not.toHaveBeenCalled();
	});

	it('should still record a new execution as failed', async () => {
		const { responseCallback } = await runRequest({});

		expectErrorResponse(responseCallback);
		expect(workflowRunner.run).toHaveBeenCalledTimes(1);
		expect(workflowRunner.run.mock.calls[0][0].executionData?.resultData).toEqual(
			expect.objectContaining({
				lastNodeExecuted: 'Form Ending',
				error: expect.objectContaining({ message: 'No binary data with field data found.' }),
			}),
		);
	});
});
