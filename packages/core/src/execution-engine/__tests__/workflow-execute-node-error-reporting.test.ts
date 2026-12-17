/**
 * Verifies how errors in WorkflowExecute decides what gets forwarded to ErrorReporter
 */

vi.mock('@n8n/di', () => ({
	Container: {
		get: vi.fn(),
	},
	Service: () => (target: unknown) => target,
}));

import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import {
	ApplicationError,
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	Workflow,
	WorkflowConfigurationError,
	createRunExecutionData,
} from 'n8n-workflow';
import { OperationalError, UnexpectedError, UserError } from '@n8n/errors';
import type {
	ExecutionError,
	IExecuteFunctions,
	INode,
	INodeType,
	INodeTypes,
	IWorkflowExecuteAdditionalData,
	IWorkflowSettings,
	IRun,
	JsonObject,
} from 'n8n-workflow';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ExecutionLifecycleHooks } from '@/execution-engine/execution-lifecycle-hooks';

import { createNodeData } from '../partial-execution-utils/__tests__/helpers';
import { WorkflowExecute } from '../workflow-execute';

const mockContainer = Container as Mocked<typeof Container>;

function makeAdditionalData(
	waitPromise: ReturnType<typeof createDeferredPromise<IRun>>,
	overrides: Partial<IWorkflowExecuteAdditionalData> = {},
): IWorkflowExecuteAdditionalData {
	const hooks = new ExecutionLifecycleHooks('trigger', '1', mock());
	hooks.addHandler('workflowExecuteAfter', (fullRunData) => waitPromise.resolve(fullRunData));
	return mock<IWorkflowExecuteAdditionalData>({ hooks, ...overrides });
}

describe('WorkflowExecute node error forwarding to ErrorReporter', () => {
	let mockErrorReporter: { error: ReturnType<typeof vi.fn> };
	let mockNodeTypes: Mocked<INodeTypes>;
	let mockLogger: { error: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
	let mockExecutionContextService: {
		augmentExecutionContextWithHooks: ReturnType<typeof vi.fn>;
		maybeBindExecutionId: ReturnType<typeof vi.fn>;
	};

	beforeEach(() => {
		vi.clearAllMocks();

		mockErrorReporter = { error: vi.fn() };
		mockLogger = { error: vi.fn(), warn: vi.fn() };

		// establishExecutionContext is called before any node runs and does
		// Container.get(ExecutionContextService).augmentExecutionContextWithHooks()
		// Without this the call throws and aborts the run
		mockExecutionContextService = {
			augmentExecutionContextWithHooks: vi.fn().mockResolvedValue({
				context: { version: 1, establishedAt: Date.now(), source: 'manual' },
				triggerItems: undefined,
			}),
			// establishExecutionContext also binds the execution id onto an already
			// established context; pass through so the run isn't aborted.
			maybeBindExecutionId: vi.fn(async (context) => context),
		};

		mockContainer.get.mockImplementation((token) => {
			const name = typeof token === 'function' ? token.name : token;
			if (name === 'ErrorReporter') return mockErrorReporter;
			if (name === 'Logger') return mockLogger;
			if (name === 'ExecutionContextService') return mockExecutionContextService;
			return { error: vi.fn(), warn: vi.fn() };
		});

		mockNodeTypes = mock<INodeTypes>();
	});

	/**
	 * Runs a workflow with a single node rejecting with `error`, then resolves
	 * once execution has finished. Wires the throwing node into mockNodeTypes and
	 * suppresses checkForWorkflowIssues
	 */
	async function runWorkflowThatThrows(
		error: unknown,
		additionalDataOverrides: Partial<IWorkflowExecuteAdditionalData> = {},
		workflowSettings: IWorkflowSettings = {},
		nodeTypeName = 'n8n-nodes-base.manualTrigger',
	): Promise<IRun> {
		const nodeType = mock<INodeType>({
			description: {
				name: nodeTypeName.split('.').pop() ?? 'manualTrigger',
				displayName: 'Manual Trigger',
				defaultVersion: 1,
				properties: [],
				inputs: [],
				outputs: [{ type: NodeConnectionTypes.Main }],
			},
			execute: vi.fn().mockRejectedValue(error) as unknown as INodeType['execute'],
		});
		mockNodeTypes.getByNameAndVersion.mockReturnValue(nodeType);

		const triggerNode = createNodeData({
			name: 'ThrowingNode',
			type: nodeTypeName,
		});
		const workflow = new Workflow({
			id: 'test-error',
			nodes: [triggerNode],
			connections: {},
			active: false,
			nodeTypes: mockNodeTypes,
			settings: workflowSettings,
		});

		const waitPromise = createDeferredPromise<IRun>();
		const additionalData = makeAdditionalData(waitPromise, additionalDataOverrides);
		const workflowExecute = new WorkflowExecute(additionalData, 'manual');

		vi.spyOn(
			workflowExecute as unknown as { checkForWorkflowIssues: () => void },
			'checkForWorkflowIssues',
		).mockImplementation(() => {});

		await workflowExecute.run({ workflow, startNode: triggerNode });
		return await waitPromise.promise;
	}

	function createAxiosError() {
		return Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
			name: 'AxiosError',
			isAxiosError: true,
			code: 'ECONNREFUSED',
			config: {
				headers: { 'x-request-header': 'payload' },
				data: '{"requestField":"payload"}',
			},
			options: {
				headers: { 'x-request-header': 'payload' },
				data: '{"requestField":"payload"}',
			},
		});
	}

	it('should report a Error instance as class + stack only, without its message', async () => {
		const rawError = new Error('raw error message');

		await runWorkflowThatThrows(rawError);

		expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
		const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
		expect(reported).toBeInstanceOf(Error);
		expect(reported.message).not.toContain('raw error message');
		expect(reported.message).toBe('Error');
		expect(reported.stack).toBeDefined();
	});

	it('should report an ApplicationError wrapping a raw Error', async () => {
		const causeError = new Error('underlying third-party error');
		const wrappedError = new ApplicationError('wrapper', { cause: causeError });

		await runWorkflowThatThrows(wrappedError);

		expect(mockErrorReporter.error).toHaveBeenCalledWith(
			causeError,
			expect.objectContaining({
				tags: { node_type: 'n8n-nodes-base.manualTrigger', node_origin: 'first-party' },
				extra: expect.objectContaining({
					nodeName: 'ThrowingNode',
					nodeVersion: expect.any(Number),
					workflowId: 'test-error',
				}),
			}),
		);
	});

	it.each([
		['UnexpectedError', new UnexpectedError('unexpected')],
		['OperationalError', new OperationalError('operational')],
		['UserError', new UserError('user')],
	])('should report a %s (BaseError subclass) as-is', async (_name, baseError) => {
		await runWorkflowThatThrows(baseError);

		expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
		const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
		expect(reported).toBe(baseError);
	});

	describe('when the run is redacted', () => {
		// The engine runs in manual mode here, so 'all' covers the run and
		// 'non-manual' does not.
		const redactAll: IWorkflowSettings = { redactionPolicy: 'all' };

		it('should report a BaseError as class + stack only, without its message', async () => {
			const baseError = new UnexpectedError('secret value');

			await runWorkflowThatThrows(baseError, {}, redactAll);

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).not.toBe(baseError);
			expect(reported.name).toBe('UnexpectedError');
			expect(reported.message).toBe('UnexpectedError');
			expect(reported.stack).not.toContain('secret value');
			expect(reported.stack).toMatch(/^UnexpectedError\n\s+at /);
		});

		it('should label the report with the class when the error name was changed', async () => {
			const baseError = Object.assign(new UnexpectedError('secret value'), { name: 'secret name' });

			await runWorkflowThatThrows(baseError, {}, redactAll);

			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported.name).toBe('UnexpectedError');
			expect(reported.message).toBe('UnexpectedError');
			expect(reported.stack).not.toContain('secret');
		});

		it('should not report a BaseError that must not reach Sentry', async () => {
			const baseError = new OperationalError('secret value');
			expect(baseError.shouldReport).toBe(false);

			await runWorkflowThatThrows(baseError, {}, redactAll);

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
		});

		it('should not report a warning-level BaseError that Sentry would ignore', async () => {
			// `NodeOperationError` keeps `shouldReport` true while it sets `level` to
			// 'warning' after construction, so the level check must run here.
			const node = createNodeData({ name: 'ThrowingNode', type: 'n8n-nodes-base.manualTrigger' });
			const baseError = new NodeOperationError(node, 'secret value');
			expect(baseError.shouldReport).toBe(true);
			expect(baseError.level).toBe('warning');

			await runWorkflowThatThrows(baseError, {}, redactAll);

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
		});

		it('should not report an ApplicationError whose cause is an axios error', async () => {
			const wrappedError = new ApplicationError('wrapper', { cause: createAxiosError() });

			await runWorkflowThatThrows(wrappedError, {}, redactAll);

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
		});

		it('should not report an ApplicationError whose cause must not reach Sentry', async () => {
			const wrappedError = new ApplicationError('wrapper', {
				cause: new OperationalError('secret value'),
			});

			await runWorkflowThatThrows(wrappedError, {}, redactAll);

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
		});

		it('should report the cause of an ApplicationError as class + stack only', async () => {
			const causeError = new Error('secret value');
			const wrappedError = new ApplicationError('wrapper', { cause: causeError });

			await runWorkflowThatThrows(wrappedError, {}, redactAll);

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).not.toBe(causeError);
			expect(reported.message).toBe('Error');
			expect(reported.stack).not.toContain('secret value');
		});

		it('should report a BaseError as-is when the policy does not cover the run mode', async () => {
			const baseError = new UnexpectedError('visible value');

			await runWorkflowThatThrows(baseError, {}, { redactionPolicy: 'non-manual' });

			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).toBe(baseError);
		});
	});

	it('should not report an axios error', async () => {
		const axiosError = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), {
			name: 'AxiosError',
			isAxiosError: true,
		});

		await runWorkflowThatThrows(axiosError);

		expect(mockErrorReporter.error).not.toHaveBeenCalled();
	});

	it('should store unhandled axios errors as NodeApiError', async () => {
		const run = await runWorkflowThatThrows(createAxiosError());
		const nodeError = run.data.resultData.runData.ThrowingNode[0].error;
		const resultError = run.data.resultData.error;

		expect(nodeError?.name).toBe('NodeApiError');
		expect(resultError?.name).toBe('NodeApiError');
	});

	it('should omit axios config from stored errors', async () => {
		const run = await runWorkflowThatThrows(createAxiosError());
		const nodeError = run.data.resultData.runData.ThrowingNode[0].error;
		const resultError = run.data.resultData.error;

		expect(nodeError).not.toHaveProperty('config');
		expect(resultError).not.toHaveProperty('config');
	});

	it('should omit legacy request options from stored errors', async () => {
		const run = await runWorkflowThatThrows(createAxiosError());
		const nodeError = run.data.resultData.runData.ThrowingNode[0].error;
		const resultError = run.data.resultData.error;

		expect(nodeError).not.toHaveProperty('options');
		expect(resultError).not.toHaveProperty('options');
	});

	it('should omit request values from serialized execution errors', async () => {
		const run = await runWorkflowThatThrows(createAxiosError());

		expect(JSON.stringify(run.data.resultData)).not.toContain('payload');
	});

	it('should not report an ApplicationError with no cause', async () => {
		const plainAppError = new ApplicationError('plain operational error', { level: 'error' });

		await runWorkflowThatThrows(plainAppError);

		expect(mockErrorReporter.error).not.toHaveBeenCalled();
	});

	it('should forward an error to Sentry with no message', async () => {
		const payloadError = new Error('Failed to parse: {"key":"value"}');

		await runWorkflowThatThrows(payloadError);

		expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
		const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
		expect(reported.message).not.toContain('Failed to parse');
		expect(reported.message).not.toContain('"value"');
	});

	it('should strip the message from the reported stack', async () => {
		const payloadError = new Error('Failed to parse: {"key1":"single-line-value"}');

		await runWorkflowThatThrows(payloadError);

		const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
		expect(reported.stack).toBeDefined();
		expect(reported.stack).not.toContain('Failed to parse');
		expect(reported.stack).not.toContain('single-line-value');
	});

	it('should strip a multi-line message from the reported stack', async () => {
		const payloadError = new Error('Failed to parse. Text: first-value\nMore text: second-value');

		await runWorkflowThatThrows(payloadError);

		const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
		expect(reported.stack).toBeDefined();
		expect(reported.stack).not.toContain('first-value');
		expect(reported.stack).not.toContain('second-value');
		expect(reported.stack).toContain('at '); // call frame
	});

	it('should include executionId and a deep-link executionUrl when both are available', async () => {
		const baseError = new UnexpectedError('boom');

		await runWorkflowThatThrows(baseError, {
			executionId: 'exec-42',
			instanceBaseUrl: 'https://n8n.example.com/',
		});

		expect(mockErrorReporter.error).toHaveBeenCalledWith(
			baseError,
			expect.objectContaining({
				extra: expect.objectContaining({
					executionId: 'exec-42',
					workflowId: 'test-error',
					executionUrl: 'https://n8n.example.com/workflow/test-error/executions/exec-42',
				}),
			}),
		);
	});

	it('should omit executionUrl when instanceBaseUrl is not known', async () => {
		const baseError = new UnexpectedError('boom');

		await runWorkflowThatThrows(baseError, {
			executionId: 'exec-42',
			instanceBaseUrl: '',
		});

		const [, options] = mockErrorReporter.error.mock.calls[0] as [Error, { extra: object }];
		expect(options.extra).toMatchObject({ executionId: 'exec-42' });
		expect((options.extra as { executionUrl?: string }).executionUrl).toBeUndefined();
	});

	it.each([
		['n8n-nodes-base.httpRequest', 'first-party'],
		['@n8n/n8n-nodes-langchain.agent', 'first-party'],
		['n8n-nodes-acme.acmeApi', 'community'],
		['@acme/n8n-nodes-acme.acmeApi', 'community'],
		['CUSTOM.localNode', 'community'],
	])(
		'should tag the error from %s with the node type and the %s origin, and keep the IDs in extra',
		async (nodeType, nodeOrigin) => {
			const baseError = new UnexpectedError('boom');

			await runWorkflowThatThrows(baseError, { executionId: 'exec-42' }, {}, nodeType);

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [, options] = mockErrorReporter.error.mock.calls[0] as [
				Error,
				{ tags: object; extra: object },
			];
			expect(options.tags).toEqual({ node_type: nodeType, node_origin: nodeOrigin });
			expect(options.extra).toMatchObject({
				nodeName: 'ThrowingNode',
				workflowId: 'test-error',
				executionId: 'exec-42',
			});
			expect(options.extra).not.toHaveProperty('nodeType');
		},
	);

	describe('Stop and Error node', () => {
		const payload: JsonObject = { buyer: 'ACME', 'supplier-id': 'S-1', 'svix-id': 'msg_1' };
		const expectedMessage = `Error: ${JSON.stringify(payload)}`;

		it.each<[string, IWorkflowSettings, 'error' | undefined]>([
			['without redaction policy (default level)', {}, undefined],
			['with redactionPolicy all (default level)', { redactionPolicy: 'all' }, undefined],
			['without redaction policy (error level)', {}, 'error'],
			['with redactionPolicy all (error level)', { redactionPolicy: 'all' }, 'error'],
		])(
			'should not report StopAndError NodeOperationError %s and should preserve the user-facing message',
			async (_label, workflowSettings, level) => {
				const stopNode = createNodeData({
					name: 'ThrowingNode',
					type: 'n8n-nodes-base.stopAndError',
				});
				const stopError = new NodeOperationError(stopNode, expectedMessage, {
					...(level ? { level } : {}),
					metadata: payload,
				});

				const run = await runWorkflowThatThrows(
					stopError,
					{},
					workflowSettings,
					'n8n-nodes-base.stopAndError',
				);

				expect(mockErrorReporter.error).not.toHaveBeenCalled();
				expect(run.status).toBe('error');
				expect(run.data.resultData.error?.message).toBe(expectedMessage);
				expect(run.data.resultData.runData.ThrowingNode[0].error?.message).toBe(expectedMessage);
			},
		);

		it('should still report a NodeOperationError with level error from an HTTP Request node', async () => {
			const httpNode = createNodeData({
				name: 'ThrowingNode',
				type: 'n8n-nodes-base.httpRequest',
			});
			const httpError = new NodeOperationError(httpNode, 'Request failed', { level: 'error' });

			await runWorkflowThatThrows(httpError, {}, {}, 'n8n-nodes-base.httpRequest');

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).toBe(httpError);
		});

		it('should still report an UnexpectedError thrown during StopAndError execution', async () => {
			const unexpectedError = new UnexpectedError('internal engine failure');

			await runWorkflowThatThrows(unexpectedError, {}, {}, 'n8n-nodes-base.stopAndError');

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).toBe(unexpectedError);
		});
	});

	describe('execution cancellation', () => {
		async function runAndCancelDuringExecution(
			buildError: (node: INode, reason: Error) => Error,
		): Promise<IRun> {
			const nodeStarted = createDeferredPromise<boolean>();
			const throwingNode = createNodeData({
				name: 'ThrowingNode',
				type: 'n8n-nodes-base.httpRequest',
			});

			const nodeType = mock<INodeType>({
				description: {
					name: 'httpRequest',
					displayName: 'HTTP Request',
					defaultVersion: 1,
					properties: [],
					inputs: [],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				execute: vi.fn(async function (this: IExecuteFunctions) {
					const signal = this.getExecutionCancelSignal();
					nodeStarted.resolve(true);
					await new Promise<never>((_resolve, reject) => {
						const onAbort = () => reject(buildError(throwingNode, signal?.reason as Error));
						if (signal?.aborted) {
							onAbort();
							return;
						}
						signal?.addEventListener('abort', onAbort, { once: true });
					});
					return [[]];
				}) as unknown as INodeType['execute'],
			});
			mockNodeTypes.getByNameAndVersion.mockReturnValue(nodeType);

			const workflow = new Workflow({
				id: 'test-cancel',
				nodes: [throwingNode],
				connections: {},
				active: false,
				nodeTypes: mockNodeTypes,
			});

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = makeAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'manual');

			vi.spyOn(
				workflowExecute as unknown as { checkForWorkflowIssues: () => void },
				'checkForWorkflowIssues',
			).mockImplementation(() => {});

			const execution = workflowExecute.run({ workflow, startNode: throwingNode });
			await nodeStarted.promise;
			execution.cancel();
			return await execution;
		}

		it('should not report a NodeOperationError wrapping the abort DOMException when cancelled', async () => {
			const run = await runAndCancelDuringExecution(
				(node, reason) => new NodeOperationError(node, reason, { level: 'error' }),
			);

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
			expect(run.data.resultData.error?.message).toBe('This operation was aborted');
			expect(run.data.resultData.runData.ThrowingNode[0].error?.message).toBe(
				'This operation was aborted',
			);
		});

		it('should not report a raw abort DOMException when cancelled', async () => {
			const run = await runAndCancelDuringExecution((_node, reason) => reason);

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
			expect(run.data.resultData.error?.message).toBe('This operation was aborted');
			expect(run.data.resultData.runData.ThrowingNode[0].error?.message).toBe(
				'This operation was aborted',
			);
		});

		it('should not report an ApplicationError wrapping the abort DOMException when cancelled', async () => {
			await runAndCancelDuringExecution(
				(_node, reason) => new ApplicationError('wrapper', { cause: reason }),
			);

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
		});

		it.each<[string, (node: INode) => Error]>([
			[
				'a NodeOperationError wrapping an ERR_CANCELED error',
				(node) =>
					new NodeOperationError(
						node,
						Object.assign(new Error('canceled'), { name: 'CanceledError', code: 'ERR_CANCELED' }),
						{ level: 'error' },
					),
			],
			[
				'a NodeApiError wrapping a plain ERR_CANCELED errorResponse',
				(node) =>
					new NodeApiError(
						node,
						{ name: 'CanceledError', code: 'ERR_CANCELED', message: 'canceled' },
						{ level: 'error' },
					),
			],
		])('should not report %s when cancelled', async (_label, createError) => {
			await runAndCancelDuringExecution((node) => createError(node));

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
		});

		it('should still report a cleanup TypeError whose cause is the abort error after cancellation', async () => {
			await runAndCancelDuringExecution(
				(_node, reason) =>
					new TypeError("Cannot read properties of undefined (reading 'close')", {
						cause: reason,
					}),
			);

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).toBeInstanceOf(Error);
			expect(reported.name).toBe('TypeError');
		});

		it('should still report a NodeOperationError wrapping a cleanup TypeError caused by the abort error', async () => {
			let wrappedError: NodeOperationError | undefined;
			await runAndCancelDuringExecution((node, reason) => {
				wrappedError = new NodeOperationError(
					node,
					new TypeError('cleanup bug', { cause: reason }),
					{ level: 'error' },
				);
				return wrappedError;
			});

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).toBe(wrappedError);
		});

		it('should still report a NodeApiError with a non-abort errorResponse after cancellation', async () => {
			let apiError: NodeApiError | undefined;
			await runAndCancelDuringExecution((node) => {
				apiError = new NodeApiError(
					node,
					{ status: 500, message: 'Internal Server Error' },
					{ httpCode: '500', level: 'error' },
				);
				return apiError;
			});

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).toBe(apiError);
		});

		it('should still report an abort error when the execution was not cancelled', async () => {
			const httpNode = createNodeData({
				name: 'ThrowingNode',
				type: 'n8n-nodes-base.httpRequest',
			});
			const abortError = new DOMException('This operation was aborted', 'AbortError');
			const wrappedError = new NodeOperationError(httpNode, abortError, { level: 'error' });

			await runWorkflowThatThrows(wrappedError, {}, {}, 'n8n-nodes-base.httpRequest');

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).toBe(wrappedError);
		});
	});

	describe('previously failed webhook node (rethrowLastNodeError)', () => {
		async function runWithPreviousWebhookError(serializedError: ExecutionError): Promise<IRun> {
			const webhookNodeType = mock<INodeType>({
				description: {
					name: 'webhook',
					displayName: 'Webhook',
					defaultVersion: 2,
					properties: [],
					inputs: [],
					outputs: [{ type: NodeConnectionTypes.Main }],
				},
				webhook: vi.fn(),
			});
			mockNodeTypes.getByNameAndVersion.mockReturnValue(webhookNodeType);

			const webhookNode = createNodeData({
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
			});
			const workflow = new Workflow({
				id: 'test-webhook-error',
				nodes: [webhookNode],
				connections: {},
				active: true,
				nodeTypes: mockNodeTypes,
				settings: {},
			});

			const runExecutionData = createRunExecutionData({
				executionData: {
					nodeExecutionStack: [
						{
							node: webhookNode,
							data: { main: [[{ json: {} }]] },
							source: null,
						},
					],
				},
				resultData: {
					runData: {},
					lastNodeExecuted: webhookNode.name,
					error: serializedError,
				},
			});

			const waitPromise = createDeferredPromise<IRun>();
			const additionalData = makeAdditionalData(waitPromise);
			const workflowExecute = new WorkflowExecute(additionalData, 'webhook', runExecutionData);

			vi.spyOn(
				workflowExecute as unknown as { checkForWorkflowIssues: () => void },
				'checkForWorkflowIssues',
			).mockImplementation(() => {});

			await workflowExecute.processRunExecutionData(workflow);
			return await waitPromise.promise;
		}

		it('should not report a serialized WorkflowConfigurationError and should preserve its message and description', async () => {
			const webhookNode = createNodeData({
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
			});
			const configError = new WorkflowConfigurationError(
				webhookNode,
				new Error('Unused Respond to Webhook node found in the workflow'),
				{
					description:
						'Set the “Respond” parameter to “Using Respond to Webhook Node” or remove the Respond to Webhook node',
				},
			);
			const serializedError = {
				...configError,
				message: configError.message,
				stack: configError.stack,
			} as unknown as ExecutionError;

			const run = await runWithPreviousWebhookError(serializedError);

			expect(mockErrorReporter.error).not.toHaveBeenCalled();
			expect(run.status).toBe('error');
			expect(run.data.resultData.error?.name).toBe('WorkflowConfigurationError');
			expect(run.data.resultData.error?.message).toBe(
				'Unused Respond to Webhook node found in the workflow',
			);
			expect(run.data.resultData.error?.description).toBe(
				'Set the “Respond” parameter to “Using Respond to Webhook Node” or remove the Respond to Webhook node',
			);
			expect(run.data.resultData.runData.Webhook[0].error?.message).toBe(
				'Unused Respond to Webhook node found in the workflow',
			);
		});

		it('should still report a serialized genuine 5xx webhook failure to ErrorReporter', async () => {
			const serverError = new UnexpectedError('internal webhook failure');
			const serializedError = {
				...serverError,
				message: serverError.message,
				stack: serverError.stack,
			} as unknown as ExecutionError;

			const run = await runWithPreviousWebhookError(serializedError);

			expect(mockErrorReporter.error).toHaveBeenCalledTimes(1);
			const [reported] = mockErrorReporter.error.mock.calls[0] as [Error];
			expect(reported).toBeInstanceOf(Error);
			expect(reported.stack).toContain('workflow-execute-node-error-reporting.test.ts');
			expect(run.status).toBe('error');
			expect(run.data.resultData.error?.message).toBe('internal webhook failure');
		});
	});
});
