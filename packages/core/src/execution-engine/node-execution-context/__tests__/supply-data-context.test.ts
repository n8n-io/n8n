import type {
	INode,
	IWorkflowExecuteAdditionalData,
	IRunExecutionData,
	INodeExecutionData,
	ITaskDataConnections,
	IExecuteData,
	Workflow,
	WorkflowExecuteMode,
	ICredentialsHelper,
	INodeType,
	INodeTypes,
	ICredentialDataDecryptedObject,
	NodeConnectionType,
	IRunData,
	WorkflowExpression,
	ModelUsageNodeRecord,
} from 'n8n-workflow';
import {
	createRunExecutionData,
	ManualExecutionCancelledError,
	NodeConnectionTypes,
	NodeOperationError,
	CONSOLE_OUTPUT_REDACTED_MESSAGE,
} from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { describeCommonTests } from './shared-tests';
import { SupplyDataContext } from '../supply-data-context';
import { GatewayCreditsBackupRefusedError } from '../utils/request-helpers/gateway-credits-backup';

describe('SupplyDataContext', () => {
	const testCredentialType = 'testCredential';
	const nodeType = mock<INodeType>({
		description: {
			credentials: [
				{
					name: testCredentialType,
					required: true,
				},
			],
			properties: [
				{
					name: 'testParameter',
					required: true,
				},
			],
		},
	});
	const nodeTypes = mock<INodeTypes>();
	const expression = mock<WorkflowExpression>();
	const workflow = mock<Workflow>({ expression, nodeTypes });
	const node = mock<INode>({
		name: 'Test Node',
		credentials: {
			[testCredentialType]: {
				id: 'testCredentialId',
			},
		},
	});
	node.parameters = {
		testParameter: 'testValue',
	};
	const credentialsHelper = mock<ICredentialsHelper>();
	const additionalData = mock<IWorkflowExecuteAdditionalData>({
		credentialsHelper,
		webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
		formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
	});
	const mode: WorkflowExecuteMode = 'manual';
	const runExecutionData = mock<IRunExecutionData>({
		resultData: { runData: {} },
	});
	const connectionInputData: INodeExecutionData[] = [];
	const connectionType = NodeConnectionTypes.Main;
	const inputData: ITaskDataConnections = { [connectionType]: [[{ json: { test: 'data' } }]] };
	const executeData = mock<IExecuteData>();
	const runIndex = 0;
	const closeFn = vi.fn();
	const abortSignal = mock<AbortSignal>();

	const supplyDataContext = new SupplyDataContext(
		workflow,
		node,
		additionalData,
		mode,
		runExecutionData,
		runIndex,
		connectionInputData,
		inputData,
		connectionType,
		executeData,
		[closeFn],
		abortSignal,
	);

	beforeEach(() => {
		nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);
		expression.getParameterValue.mockImplementation((value) => value);
	});

	describeCommonTests(supplyDataContext, {
		abortSignal,
		node,
		workflow,
		executeData,
		runExecutionData,
	});

	describe('Gateway credits backup', () => {
		it('gets Gateway credits for the own slot and tells the run of the root node', async () => {
			const slot = { id: 'own-1', name: 'My OpenAI', __aiGatewayFallback: true };
			const chatModel = {
				...node,
				name: 'OpenAI Chat Model',
				credentials: { [testCredentialType]: slot },
			};
			const rootExecuteData = { node: { ...node, name: 'Agent' }, data: {}, source: null };
			credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
			credentialsHelper.getDecrypted.mockResolvedValue({ apiKey: 'gateway-token' });
			const context = new SupplyDataContext(
				workflow,
				chatModel,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				rootExecuteData,
				[closeFn],
				abortSignal,
			);
			const backup = context['getGatewayCreditsBackupContext'](context.hints);

			await expect(backup.getGatewayCredentials(testCredentialType)).resolves.toEqual({
				apiKey: 'gateway-token',
			});
			backup.markUsed();
			backup.markUsed();

			expect(credentialsHelper.getDecrypted).toHaveBeenCalledWith(
				additionalData,
				{ ...slot, __aiGatewayManaged: true },
				testCredentialType,
				mode,
				rootExecuteData,
				false,
				expect.objectContaining({ node: chatModel }),
				undefined,
			);
			expect(rootExecuteData).toMatchObject({
				metadata: { gatewayCreditsFallback: { nodes: ['OpenAI Chat Model'] } },
			});
			expect(context.hints).toEqual([
				expect.objectContaining({ type: 'warning', location: 'outputPane' }),
			]);
		});

		it('keeps the last reason of each node next to the nodes that used the backup', () => {
			const rootExecuteData: IExecuteData = {
				node: { ...node, name: 'Agent' },
				data: {},
				source: null,
				metadata: {
					gatewayCreditsFallback: {
						nodes: ['Other Model'],
						failures: [{ node: 'Third Model', reason: 'region' }],
					},
				},
			};
			const context = new SupplyDataContext(
				workflow,
				{ ...node, name: 'OpenAI Chat Model' },
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				rootExecuteData,
				[closeFn],
				abortSignal,
			);
			const backup = context['getGatewayCreditsBackupContext'](context.hints);

			backup.markFailed('requestFailed');
			backup.markFailed('noCredits');
			expect(rootExecuteData.metadata?.gatewayCreditsFallback?.failures).toEqual([
				{ node: 'Third Model', reason: 'region' },
				{ node: 'OpenAI Chat Model', reason: 'noCredits' },
			]);

			// The node could use the backup in the end, so its failure does not count.
			backup.markUsed();
			expect(rootExecuteData.metadata?.gatewayCreditsFallback).toEqual({
				nodes: ['Other Model', 'OpenAI Chat Model'],
				failures: [{ node: 'Third Model', reason: 'region' }],
			});
		});

		describe('the reason on the runs of a sub-node', () => {
			const model = NodeConnectionTypes.AiLanguageModel;
			const ownUrl = 'https://api.example.com/v1';
			const own = { apiKey: 'own-key-123456', url: ownUrl };
			const gateway = { apiKey: 'gateway-token', url: 'https://gateway.example.com/v1' };

			/** A model below a Model Selector. Its runs do not have the index of the Agent run. */
			function setup(getGatewayCredentials: () => Promise<ICredentialDataDecryptedObject>) {
				const runData: IRunData = {};
				const slot = { id: 'own-1', name: 'My key', __aiGatewayFallback: true };
				credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);
				credentialsHelper.getParentTypes.mockReturnValue([]);
				credentialsHelper.getDecrypted.mockImplementation(async (_, credentials) =>
					credentials.__aiGatewayManaged ? await getGatewayCredentials() : own,
				);
				const context = new SupplyDataContext(
					workflow,
					{ ...node, name: 'Chat Model', credentials: { [testCredentialType]: slot } },
					mock<IWorkflowExecuteAdditionalData>({
						credentialsHelper,
						hooks: undefined,
						currentNodeExecutionIndex: 0,
					}),
					mode,
					createRunExecutionData({ resultData: { runData } }),
					0,
					connectionInputData,
					inputData,
					model,
					{ node: { ...node, name: 'Agent' }, data: {}, source: null },
					[closeFn],
					abortSignal,
					{ ...node, name: 'Model Selector' },
				);
				/** One call of the model: the provider and then the Gateway answer with a status. */
				const call = async (ownStatus: number, gatewayStatus = 200) => {
					const { index } = context.addInputData(model, [[{ json: {} }]]);
					const send = vi.fn(async (url: string, _init?: RequestInit) => {
						await new Promise((resolve) => setImmediate(resolve));
						return new Response('{}', {
							status: url.startsWith(ownUrl) ? ownStatus : gatewayStatus,
						});
					});
					const response = await context.helpers.withGatewayCreditsBackup(testCredentialType, send)(
						`${ownUrl}/chat`,
						{ headers: { Authorization: `Bearer ${own.apiKey}` } },
					);
					context.addOutputData(
						model,
						index,
						response.ok
							? [[{ json: {} }]]
							: new NodeOperationError(
									node,
									Object.assign(new Error('Failed'), { status: response.status }),
								),
					);
				};
				const reasons = () =>
					runData['Chat Model'].map((task) => task.metadata?.gatewayCreditsFallback?.ownFailure);
				return { call, reasons };
			}

			it('is only on the runs in which the backup did not help', async () => {
				const { call, reasons } = setup(async () => gateway);

				await call(500);
				await call(401, 402);
				await call(500);
				await call(200);
				await call(401, 503);

				expect(reasons()).toEqual([undefined, 'noCredits', undefined, undefined, 'requestFailed']);
			});

			it('is on a run for which no Gateway credits are left after the switch', async () => {
				const { call, reasons } = setup(async () => gateway);

				await call(401, 200);
				await call(401, 402);

				expect(reasons()).toEqual([undefined, 'noCredits']);
			});

			it.each(['one after the other', 'in parallel'])(
				'is on each run when the CLI refuses the backup and the runs go %s',
				async (order) => {
					const { call, reasons } = setup(async () => {
						throw new GatewayCreditsBackupRefusedError('No.', 'customUrl');
					});

					if (order === 'in parallel') await Promise.all([call(401), call(401)]);
					else {
						await call(401);
						await call(401);
					}

					expect(reasons()).toEqual(['customUrl', 'customUrl']);
				},
			);
		});

		it('shows the hint on each parallel run that used the backup', () => {
			const chatModel = { ...node, name: 'OpenAI Chat Model' };
			const rootExecuteData = { node: { ...node, name: 'LLM Chain' }, data: {}, source: null };
			// The chain makes one context for each item, and the items run in parallel.
			const contexts = [0, 1, 2].map(
				() =>
					new SupplyDataContext(
						workflow,
						chatModel,
						additionalData,
						mode,
						runExecutionData,
						runIndex,
						connectionInputData,
						inputData,
						connectionType,
						rootExecuteData,
						[closeFn],
						abortSignal,
					),
			);

			for (const context of contexts) {
				context['getGatewayCreditsBackupContext'](context.hints).markUsed();
			}

			for (const context of contexts) {
				expect(context.hints).toHaveLength(1);
			}
			expect(rootExecuteData).toMatchObject({
				metadata: { gatewayCreditsFallback: { nodes: ['OpenAI Chat Model'] } },
			});
		});
	});

	describe('getModelUsageContext', () => {
		it('describes this node for the records of its model calls', () => {
			expect(supplyDataContext.getModelUsageContext()).toMatchObject({
				callerType: 'node',
				nodeName: 'Test Node',
			});
		});
	});

	describe('getModelUsageSink', () => {
		const contextWith = (modelUsage: IWorkflowExecuteAdditionalData['model-usage']) =>
			new SupplyDataContext(
				workflow,
				node,
				mock<IWorkflowExecuteAdditionalData>({ 'model-usage': modelUsage }),
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

		it('returns the sink that the model usage module provides', () => {
			const sink = { write: vi.fn() };
			const record = mock<ModelUsageNodeRecord>();

			contextWith({ sink }).getModelUsageSink()?.write(record);

			expect(sink.write).toHaveBeenCalledWith(record);
		});

		it('returns undefined while the module provides no sink', () => {
			expect(contextWith(undefined).getModelUsageSink()).toBeUndefined();
		});
	});

	describe('getInputData', () => {
		const inputIndex = 0;

		afterEach(() => {
			inputData[connectionType] = [[{ json: { test: 'data' } }]];
		});

		it('should return the input data correctly', () => {
			const expectedData = [{ json: { test: 'data' } }];

			expect(supplyDataContext.getInputData(inputIndex, connectionType)).toEqual(expectedData);
		});

		it('should read input data from a map without a prototype', () => {
			const inputDataWithoutPrototype = { ...inputData };
			Object.setPrototypeOf(inputDataWithoutPrototype, null);
			const context = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputDataWithoutPrototype,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

			expect(context.getInputData(inputIndex, connectionType)).toEqual(inputData.main[inputIndex]);
		});

		it('should return an empty array if the input name does not exist', () => {
			const connectionType = 'nonExistent';
			expect(
				supplyDataContext.getInputData(inputIndex, connectionType as NodeConnectionType),
			).toEqual([]);
		});

		it('should throw an error if the input index is out of range', () => {
			const inputIndex = 2;

			expect(() => supplyDataContext.getInputData(inputIndex, connectionType)).toThrow(
				UnexpectedError,
			);
		});

		it('should throw an error if the input index was not set', () => {
			inputData.main[inputIndex] = null;

			expect(() => supplyDataContext.getInputData(inputIndex, connectionType)).toThrow(
				UnexpectedError,
			);
		});
	});

	describe('getNodeParameter', () => {
		beforeEach(() => {
			nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);
			expression.getParameterValue.mockImplementation((value) => value);
		});

		it('should return parameter value when it exists', () => {
			const parameter = supplyDataContext.getNodeParameter('testParameter', 0);

			expect(parameter).toBe('testValue');
		});

		it('should return the fallback value when the parameter does not exist', () => {
			const parameter = supplyDataContext.getNodeParameter('otherParameter', 0, 'fallback');

			expect(parameter).toBe('fallback');
		});
	});

	describe('getCredentials', () => {
		it('should get decrypted credentials', async () => {
			nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);
			credentialsHelper.getDecrypted.mockResolvedValue({ secret: 'token' });
			credentialsHelper.isCredentialUsableByNode.mockReturnValue(true);

			const credentials = await supplyDataContext.getCredentials<ICredentialDataDecryptedObject>(
				testCredentialType,
				0,
			);

			expect(credentials).toEqual({ secret: 'token' });
		});
	});

	describe('getWorkflowDataProxy', () => {
		it('should return the workflow data proxy correctly', () => {
			const workflowDataProxy = supplyDataContext.getWorkflowDataProxy(0);
			expect(workflowDataProxy.isProxy).toBe(true);
			expect(Object.keys(workflowDataProxy.$input)).toEqual([
				'all',
				'context',
				'first',
				'item',
				'last',
				'params',
			]);
		});
	});

	describe('cloneWith', () => {
		it('should return a new copy', () => {
			const clone = supplyDataContext.cloneWith({ runIndex: 12, inputData: [[{ json: {} }]] });
			expect(clone.runIndex).toBe(12);
			expect(clone).not.toBe(supplyDataContext);
		});
	});

	describe('getNextRunIndex', () => {
		it('should return 0 as the default latest run index', () => {
			const latestRunIndex = supplyDataContext.getNextRunIndex();
			expect(latestRunIndex).toBe(0);
		});

		it('should return the length of the run execution data for the node', () => {
			const runData = mock<IRunData>();
			const runExecutionData = mock<IRunExecutionData>({
				resultData: { runData: { [node.name]: [runData, runData] } },
			});
			const supplyDataContext = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

			const latestRunIndex = supplyDataContext.getNextRunIndex();

			expect(latestRunIndex).toBe(2);
		});
	});

	describe('logNodeOutput', () => {
		it('it should parse JSON', () => {
			const json = '{"key": "value", "nested": {"foo": "bar"}}';
			const expectedParsedObject = { key: 'value', nested: { foo: 'bar' } };
			const numberArg = 42;
			const stringArg = 'hello world!';

			const supplyDataContext = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

			const sendMessageSpy = vi.spyOn(supplyDataContext, 'sendMessageToUI');

			supplyDataContext.logNodeOutput(json, numberArg, stringArg);

			expect(sendMessageSpy.mock.calls[0][0]).toEqual(expectedParsedObject);
			expect(sendMessageSpy.mock.calls[0][1]).toBe(numberArg);
			expect(sendMessageSpy.mock.calls[0][2]).toBe(stringArg);

			sendMessageSpy.mockRestore();
		});
	});

	describe('production stdout gating', () => {
		let logSpy: ReturnType<typeof vi.spyOn>;

		const runDataWith = (production: boolean, manual: boolean) =>
			({
				executionData: {
					runtimeData: { redaction: { version: 2, production, manual } },
				},
			}) as unknown as IRunExecutionData;

		beforeEach(() => {
			process.env.CODE_ENABLE_STDOUT = 'true';
			logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
		});

		afterEach(() => {
			delete process.env.CODE_ENABLE_STDOUT;
			logSpy.mockRestore();
		});

		it('replaces production console output with the marker when the production channel redacts', () => {
			const context = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				'trigger',
				runDataWith(true, false),
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

			context.logNodeOutput('secret-payload');

			expect(logSpy).toHaveBeenCalledWith(
				expect.stringContaining('[Workflow'),
				CONSOLE_OUTPUT_REDACTED_MESSAGE,
			);
			expect(logSpy).not.toHaveBeenCalledWith(expect.anything(), 'secret-payload');
		});

		it('passes production console output through unchanged when no channel redacts', () => {
			const context = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				'trigger',
				runDataWith(false, false),
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

			context.logNodeOutput('hello');

			expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('[Workflow'), 'hello');
		});
	});

	describe('addExecutionDataFunctions', () => {
		it('should record input in a run-data map without a prototype', async () => {
			const runData: IRunData = {};
			Object.setPrototypeOf(runData, null);
			const testRunExecutionData = createRunExecutionData({ resultData: { runData } });
			const testAdditionalData = { ...additionalData, hooks: undefined };
			const context = new SupplyDataContext(
				workflow,
				node,
				testAdditionalData,
				mode,
				testRunExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);
			const data = [[{ json: { test: 'data' } }]];
			const inputType = NodeConnectionTypes.AiTool;

			await context.addExecutionDataFunctions('input', data, inputType, node.name, 0);

			expect(runData[node.name][0].data).toEqual({ [inputType]: data });
		});

		it('should preserve canceled status when execution is aborted and output has error', async () => {
			const errorData = new ManualExecutionCancelledError('Execution was aborted');
			const abortedSignal = mock<AbortSignal>({ aborted: true });
			const mockHooks = {
				runHook: vi.fn().mockResolvedValue(undefined),
			};
			const testAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				credentialsHelper,
				hooks: mockHooks,
				currentNodeExecutionIndex: 0,
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			});
			const testRunExecutionData = mock<IRunExecutionData>({
				resultData: {
					runData: {
						[node.name]: [
							{
								executionStatus: 'canceled',
								startTime: Date.now(),
								executionTime: 0,
								executionIndex: 0,
								error: undefined,
							},
						],
					},
					error: undefined,
				},
				executionData: { metadata: {} },
			});

			const contextWithAbort = new SupplyDataContext(
				workflow,
				node,
				testAdditionalData,
				mode,
				testRunExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				'ai_agent',
				executeData,
				[closeFn],
				abortedSignal,
			);

			await contextWithAbort.addExecutionDataFunctions(
				'output',
				errorData,
				'ai_agent',
				node.name,
				0,
			);

			const taskData = testRunExecutionData.resultData.runData[node.name][0];
			expect(taskData.executionStatus).toBe('canceled');
			expect(taskData.error).toBeUndefined();

			// Verify nodeExecuteAfter hook was called correctly
			expect(mockHooks.runHook).toHaveBeenCalledWith('nodeExecuteAfter', [
				node.name,
				taskData,
				testRunExecutionData,
			]);
		});
	});

	describe('addExecutionHints', () => {
		it('should add single hint to context', () => {
			const testContext = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

			const hint = {
				message: 'Test warning message',
				location: 'outputPane' as const,
			};

			testContext.addExecutionHints(hint);

			expect(testContext.hints).toHaveLength(1);
			expect(testContext.hints[0]).toEqual(hint);
		});

		it('should add multiple hints to context', () => {
			const testContext = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

			const hint1 = {
				message: 'First hint',
				location: 'outputPane' as const,
			};
			const hint2 = {
				message: 'Second hint',
				location: 'inputPane' as const,
				type: 'warning' as const,
			};

			testContext.addExecutionHints(hint1, hint2);

			expect(testContext.hints).toHaveLength(2);
			expect(testContext.hints[0]).toEqual(hint1);
			expect(testContext.hints[1]).toEqual(hint2);
		});

		it('should accumulate hints across multiple calls', () => {
			const testContext = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				connectionType,
				executeData,
				[closeFn],
				abortSignal,
			);

			const hint1 = {
				message: 'First hint',
				location: 'outputPane' as const,
			};
			const hint2 = {
				message: 'Second hint',
				location: 'outputPane' as const,
			};

			testContext.addExecutionHints(hint1);
			testContext.addExecutionHints(hint2);

			expect(testContext.hints).toHaveLength(2);
			expect(testContext.hints[0]).toEqual(hint1);
			expect(testContext.hints[1]).toEqual(hint2);
		});

		it('should attach hints to task data when adding output', async () => {
			const mockHooks = {
				runHook: vi.fn().mockResolvedValue(undefined),
			};
			const testAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				credentialsHelper,
				hooks: mockHooks,
				currentNodeExecutionIndex: 0,
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			});
			const testRunExecutionData = mock<IRunExecutionData>({
				resultData: {
					runData: {
						[node.name]: [
							{
								startTime: Date.now(),
								executionTime: 0,
								executionIndex: 0,
								executionStatus: 'running' as const,
								source: [],
							},
						],
					},
					error: undefined,
				},
				executionData: { metadata: {} },
			});

			const testContext = new SupplyDataContext(
				workflow,
				node,
				testAdditionalData,
				mode,
				testRunExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				NodeConnectionTypes.AiTool,
				executeData,
				[closeFn],
				abortSignal,
			);

			const hint = {
				message: 'Value to match is null or undefined',
				location: 'outputPane' as const,
				type: 'warning' as const,
			};

			// Add hint to context
			testContext.addExecutionHints(hint);

			// Add output data which should trigger storing hints in task data
			await testContext.addExecutionDataFunctions(
				'output',
				[[{ json: { result: 'success' } }]],
				NodeConnectionTypes.AiTool,
				node.name,
				0,
			);

			// Verify hints were stored in task data
			const taskData = testRunExecutionData.resultData.runData[node.name][0];
			expect(taskData.hints).toBeDefined();
			expect(taskData.hints).toHaveLength(1);
			expect(taskData.hints![0]).toEqual(hint);
		});

		it('should not add hints property to task data if no hints exist', async () => {
			const mockHooks = {
				runHook: vi.fn().mockResolvedValue(undefined),
			};
			const testAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				credentialsHelper,
				hooks: mockHooks,
				currentNodeExecutionIndex: 0,
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			});

			// Create run execution data with plain object (not mock) to avoid mock functions
			const testRunExecutionData = createRunExecutionData({
				resultData: {
					runData: {
						[node.name]: [
							{
								startTime: Date.now(),
								executionTime: 0,
								executionIndex: 0,
								executionStatus: 'running' as const,
								source: [],
							},
						],
					},
				},
				executionData: {
					metadata: {},
					contextData: {},
					nodeExecutionStack: [],
					waitingExecution: {},
					waitingExecutionSource: {},
				},
			});

			const testContext = new SupplyDataContext(
				workflow,
				node,
				testAdditionalData,
				mode,
				testRunExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				NodeConnectionTypes.AiTool,
				executeData,
				[closeFn],
				abortSignal,
			);

			// Don't add any hints

			// Add output data
			await testContext.addExecutionDataFunctions(
				'output',
				[[{ json: { result: 'success' } }]],
				NodeConnectionTypes.AiTool,
				node.name,
				0,
			);

			// Verify hints property was not added
			const taskData = testRunExecutionData.resultData.runData[node.name][0];
			expect(taskData.hints).toBeUndefined();
		});

		it('should handle hints when tool is used in AI workflow', async () => {
			// This test simulates the Google Sheets Update Row tool scenario
			const mockHooks = {
				runHook: vi.fn().mockResolvedValue(undefined),
			};
			const testAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				credentialsHelper,
				hooks: mockHooks,
				currentNodeExecutionIndex: 0,
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			});
			const testRunExecutionData = mock<IRunExecutionData>({
				resultData: {
					runData: {},
					error: undefined,
				},
				executionData: { metadata: {} },
			});

			const testContext = new SupplyDataContext(
				workflow,
				node,
				testAdditionalData,
				mode,
				testRunExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				NodeConnectionTypes.AiTool,
				executeData,
				[closeFn],
				abortSignal,
			);

			// Simulate input data being added
			testContext.addInputData(NodeConnectionTypes.AiTool, [[{ json: { query: 'test' } }]]);

			// Simulate the node adding a hint during execution (like Google Sheets does)
			const hint = {
				message: 'Warning: The value of column to match is null or undefined',
				location: 'outputPane' as const,
			};
			testContext.addExecutionHints(hint);

			// Add output data
			const outputData = [[{ json: { response: 'Row updated' } }]];
			await testContext.addExecutionDataFunctions(
				'output',
				outputData,
				NodeConnectionTypes.AiTool,
				node.name,
				0,
			);

			// Verify the hint is stored in task data and accessible
			const taskData = testRunExecutionData.resultData.runData[node.name][0];
			expect(taskData.hints).toBeDefined();
			expect(taskData.hints).toHaveLength(1);
			expect(taskData.hints![0].message).toContain('null or undefined');
			expect(taskData.hints![0].location).toBe('outputPane');
		});
	});

	// Sub-node executions can run during a trigger's webhook phase (e.g. MCP Trigger tool
	// calls), where no engine loop stamps the per-node credential flags — the context must
	// stamp them itself so the persisted execution still gets redacted.
	describe('dynamic credential flag stamping', () => {
		const buildStampingContext = () => {
			const testAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				credentialsHelper,
				hooks: { runHook: vi.fn().mockResolvedValue(undefined) },
				currentNodeExecutionIndex: 0,
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			});
			testAdditionalData.currentNodeUsedDynamicCredentials = false;
			testAdditionalData.currentNodeAttemptedDynamicCredentials = false;
			testAdditionalData.dynamicCredentialsResolvedUserId = undefined;
			testAdditionalData.currentNodeUsedCredentialIds = undefined;

			const testRunExecutionData = createRunExecutionData({
				resultData: {
					runData: {
						[node.name]: [
							{
								startTime: Date.now(),
								executionTime: 0,
								executionIndex: 0,
								executionStatus: 'running' as const,
								source: [],
							},
						],
					},
				},
				executionData: {
					metadata: {},
					contextData: {},
					nodeExecutionStack: [],
					waitingExecution: {},
					waitingExecutionSource: {},
					runtimeData: { version: 1, establishedAt: 0, source: 'trigger' },
				},
			});

			const testContext = new SupplyDataContext(
				workflow,
				node,
				testAdditionalData,
				mode,
				testRunExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				NodeConnectionTypes.AiTool,
				executeData,
				[closeFn],
				abortSignal,
			);

			return { testAdditionalData, testRunExecutionData, testContext };
		};

		it('stamps the flags and resolved user onto the output task data', async () => {
			const { testAdditionalData, testRunExecutionData, testContext } = buildStampingContext();
			testAdditionalData.currentNodeUsedDynamicCredentials = true;
			testAdditionalData.currentNodeAttemptedDynamicCredentials = true;
			testAdditionalData.dynamicCredentialsResolvedUserId = 'resolved-user';

			await testContext.addExecutionDataFunctions(
				'output',
				[[{ json: { result: 'success' } }]],
				NodeConnectionTypes.AiTool,
				node.name,
				0,
			);

			const taskData = testRunExecutionData.resultData.runData[node.name][0];
			expect(taskData.usedDynamicCredentials).toBe(true);
			expect(taskData.attemptedDynamicCredentials).toBe(true);
			expect(testRunExecutionData.executionData?.runtimeData?.executedByUserId).toBe(
				'resolved-user',
			);
		});

		it('stamps the attempted flag on an error output', async () => {
			const { testAdditionalData, testRunExecutionData, testContext } = buildStampingContext();
			testAdditionalData.currentNodeAttemptedDynamicCredentials = true;

			await testContext.addExecutionDataFunctions(
				'output',
				new NodeOperationError(node, 'tool failed'),
				NodeConnectionTypes.AiTool,
				node.name,
				0,
			);

			const taskData = testRunExecutionData.resultData.runData[node.name][0];
			expect(taskData.executionStatus).toBe('error');
			expect(taskData.attemptedDynamicCredentials).toBe(true);
			expect(taskData.usedDynamicCredentials).toBeUndefined();
			expect(testRunExecutionData.executionData?.runtimeData?.executedByUserId).toBeUndefined();
		});

		it('stamps nothing when no credential was attempted', async () => {
			const { testRunExecutionData, testContext } = buildStampingContext();

			await testContext.addExecutionDataFunctions(
				'output',
				[[{ json: { result: 'success' } }]],
				NodeConnectionTypes.AiTool,
				node.name,
				0,
			);

			const taskData = testRunExecutionData.resultData.runData[node.name][0];
			expect(taskData.usedDynamicCredentials).toBeUndefined();
			expect(taskData.attemptedDynamicCredentials).toBeUndefined();
			expect(testRunExecutionData.executionData?.runtimeData?.executedByUserId).toBeUndefined();
		});

		// The flags are execution-shared and only reset per top-level engine node, so a
		// sibling sub-node's earlier resolution must not be attributed to this run's task.
		it('does not stamp flags that were already set before this run started', async () => {
			const { testAdditionalData, testRunExecutionData, testContext } = buildStampingContext();
			testAdditionalData.currentNodeUsedDynamicCredentials = true;
			testAdditionalData.currentNodeAttemptedDynamicCredentials = true;
			testAdditionalData.dynamicCredentialsResolvedUserId = 'sibling-user';

			const { index } = testContext.addInputData(NodeConnectionTypes.AiTool, [
				[{ json: { query: 'test' } }],
			]);
			await testContext.addExecutionDataFunctions(
				'output',
				[[{ json: { result: 'success' } }]],
				NodeConnectionTypes.AiTool,
				node.name,
				index,
			);

			const taskData = testRunExecutionData.resultData.runData[node.name][index];
			expect(taskData.usedDynamicCredentials).toBeUndefined();
			expect(taskData.attemptedDynamicCredentials).toBeUndefined();
			expect(testRunExecutionData.executionData?.runtimeData?.executedByUserId).toBeUndefined();
		});

		it('stamps the credential ids a sub-workflow reported during this run', async () => {
			const { testAdditionalData, testRunExecutionData, testContext } = buildStampingContext();
			testAdditionalData.currentNodeUsedCredentialIds = ['sibling-cred'];

			const { index } = testContext.addInputData(NodeConnectionTypes.AiTool, [
				[{ json: { query: 'test' } }],
			]);
			testAdditionalData.currentNodeUsedCredentialIds = ['sibling-cred', 'child-cred'];
			await testContext.addExecutionDataFunctions(
				'output',
				[[{ json: { result: 'success' } }]],
				NodeConnectionTypes.AiTool,
				node.name,
				index,
			);

			const taskData = testRunExecutionData.resultData.runData[node.name][index];
			expect(taskData.usedCredentialIds).toEqual(['child-cred']);
		});

		it('does not stamp credential ids that were already reported before this run started', async () => {
			const { testAdditionalData, testRunExecutionData, testContext } = buildStampingContext();
			testAdditionalData.currentNodeUsedCredentialIds = ['sibling-cred'];

			const { index } = testContext.addInputData(NodeConnectionTypes.AiTool, [
				[{ json: { query: 'test' } }],
			]);
			await testContext.addExecutionDataFunctions(
				'output',
				[[{ json: { result: 'success' } }]],
				NodeConnectionTypes.AiTool,
				node.name,
				index,
			);

			const taskData = testRunExecutionData.resultData.runData[node.name][index];
			expect(taskData.usedCredentialIds).toBeUndefined();
		});
	});

	describe('isToolExecution', () => {
		it('should return true when connectionType is AiTool', () => {
			const testContext = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				NodeConnectionTypes.AiTool,
				executeData,
				[closeFn],
				abortSignal,
			);

			expect(testContext.isToolExecution()).toBe(true);
		});

		it('should return false when connectionType is Main', () => {
			const testContext = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				NodeConnectionTypes.Main,
				executeData,
				[closeFn],
				abortSignal,
			);

			expect(testContext.isToolExecution()).toBe(false);
		});

		it('should return false when connectionType is AiAgent', () => {
			const testContext = new SupplyDataContext(
				workflow,
				node,
				additionalData,
				mode,
				runExecutionData,
				runIndex,
				connectionInputData,
				inputData,
				NodeConnectionTypes.AiAgent,
				executeData,
				[closeFn],
				abortSignal,
			);

			expect(testContext.isToolExecution()).toBe(false);
		});
	});
});
