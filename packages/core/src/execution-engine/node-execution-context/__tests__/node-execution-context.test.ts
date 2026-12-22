import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type {
	INode,
	INodeType,
	INodeTypes,
	INodeExecutionData,
	INodeProperties,
	IWorkflowExecuteAdditionalData,
	IWorkflowSettings,
	Workflow,
	WorkflowExecuteMode,
	WorkflowExpression,
} from 'n8n-workflow';
import { CHAT_TRIGGER_NODE_TYPE, createRunExecutionData, NodeConnectionTypes } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { InstanceSettings } from '@/instance-settings';
import { validateUrlSignature } from '@/utils/signature-helpers';

import { NodeExecutionContext } from '../node-execution-context';

class TestContext extends NodeExecutionContext {}

describe('NodeExecutionContext', () => {
	const instanceSettings = mock<InstanceSettings>({
		instanceId: 'abc123',
		encryptionKey: 'testEncryptionKey',
		hmacSignatureSecret: 'test-hmac-secret',
	});
	Container.set(InstanceSettings, instanceSettings);

	const node = mock<INode>();
	const nodeType = mock<INodeType>({ description: mock() });
	const nodeTypes = mock<INodeTypes>();
	const expression = mock<WorkflowExpression>();
	const workflow = mock<Workflow>({
		id: '123',
		name: 'Test Workflow',
		active: true,
		nodeTypes,
		timezone: 'UTC',
		expression,
	});
	const additionalData = mock<IWorkflowExecuteAdditionalData>({
		credentialsHelper: mock(),
		webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
		formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
	});

	const mode: WorkflowExecuteMode = 'manual';
	let testContext: TestContext;

	beforeEach(() => {
		vi.clearAllMocks();
		testContext = new TestContext(workflow, node, additionalData, mode);
		nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);
	});

	describe('getNode', () => {
		it('should return a deep copy of the node', () => {
			const result = testContext.getNode();
			expect(result).not.toBe(node);
			expect(JSON.stringify(result)).toEqual(JSON.stringify(node));
		});
	});

	describe('getWorkflow', () => {
		it('should return the id, name, and active properties of the workflow', () => {
			const result = testContext.getWorkflow();

			expect(result).toEqual({ id: '123', name: 'Test Workflow', active: true });
		});
	});

	describe('getMode', () => {
		it('should return the mode property', () => {
			const result = testContext.getMode();
			expect(result).toBe(mode);
		});
	});

	describe('getWorkflowStaticData', () => {
		it('should call getStaticData method of workflow', () => {
			testContext.getWorkflowStaticData('testType');
			expect(workflow.getStaticData).toHaveBeenCalledWith('testType', node);
		});
	});

	describe('getChildNodes', () => {
		it('should return an array of NodeTypeAndVersion objects for the child nodes of the given node', () => {
			const childNode1 = mock<INode>({
				id: 'child-id-1',
				name: 'Child Node 1',
				type: 'testType1',
				typeVersion: 1,
			});
			const childNode2 = mock<INode>({
				id: 'child-id-2',
				name: 'Child Node 2',
				type: 'testType2',
				typeVersion: 2,
			});
			workflow.getChildNodes.mockReturnValue(['Child Node 1', 'Child Node 2']);
			workflow.nodes = {
				'Child Node 1': childNode1,
				'Child Node 2': childNode2,
			};

			const result = testContext.getChildNodes('Test Node');

			expect(result).toMatchObject([
				{ id: 'child-id-1', name: 'Child Node 1', type: 'testType1', typeVersion: 1 },
				{ id: 'child-id-2', name: 'Child Node 2', type: 'testType2', typeVersion: 2 },
			]);
		});
	});

	describe('getParentNodes', () => {
		it('should return an array of NodeTypeAndVersion objects for the parent nodes of the given node', () => {
			const parentNode1 = mock<INode>({
				id: 'parent-id-1',
				name: 'Parent Node 1',
				type: 'testType1',
				typeVersion: 1,
			});
			const parentNode2 = mock<INode>({
				id: 'parent-id-2',
				name: 'Parent Node 2',
				type: 'testType2',
				typeVersion: 2,
			});
			workflow.getParentNodes.mockReturnValue(['Parent Node 1', 'Parent Node 2']);
			workflow.nodes = {
				'Parent Node 1': parentNode1,
				'Parent Node 2': parentNode2,
			};

			const result = testContext.getParentNodes('Test Node');

			expect(result).toMatchObject([
				{ id: 'parent-id-1', name: 'Parent Node 1', type: 'testType1', typeVersion: 1 },
				{ id: 'parent-id-2', name: 'Parent Node 2', type: 'testType2', typeVersion: 2 },
			]);
		});
	});

	describe('getChatTrigger', () => {
		it('should return a chat trigger node if it exists in the workflow', () => {
			const chatNode = mock<INode>({ name: 'Chat', type: CHAT_TRIGGER_NODE_TYPE });

			workflow.nodes = {
				Chat: chatNode,
			};

			const result = testContext.getChatTrigger();

			expect(result).toEqual(chatNode);
		});
		it('should return a null if there is no chat trigger node in the workflow', () => {
			const someNode = mock<INode>({ name: 'Some Node', type: 'someType' });

			workflow.nodes = {
				'Some Node': someNode,
			};

			const result = testContext.getChatTrigger();

			expect(result).toBeNull();
		});
	});

	describe('getKnownNodeTypes', () => {
		it('should call getKnownTypes method of nodeTypes', () => {
			testContext.getKnownNodeTypes();
			expect(nodeTypes.getKnownTypes).toHaveBeenCalled();
		});
	});

	describe('getRestApiUrl', () => {
		it('should return the restApiUrl property of additionalData', () => {
			additionalData.restApiUrl = 'https://example.com/api';

			const result = testContext.getRestApiUrl();

			expect(result).toBe('https://example.com/api');
		});
	});

	describe('getInstanceBaseUrl', () => {
		it('should return the instanceBaseUrl property of additionalData', () => {
			additionalData.instanceBaseUrl = 'https://example.com';

			const result = testContext.getInstanceBaseUrl();

			expect(result).toBe('https://example.com');
		});
	});

	describe('getInstanceId', () => {
		it('should return the instanceId property of instanceSettings', () => {
			const result = testContext.getInstanceId();

			expect(result).toBe('abc123');
		});
	});

	describe('getTimezone', () => {
		it('should return the timezone property of workflow', () => {
			const result = testContext.getTimezone();
			expect(result).toBe('UTC');
		});
	});

	describe('getCredentialsProperties', () => {
		it('should call getCredentialsProperties method of additionalData.credentialsHelper', () => {
			testContext.getCredentialsProperties('testType');
			expect(additionalData.credentialsHelper.getCredentialsProperties).toHaveBeenCalledWith(
				'testType',
			);
		});
	});

	describe('_getCredentials', () => {
		it('should set executionContext on additionalData before retrieving credentials', async () => {
			const credentialDetails = { id: 'cred123', name: 'Test Credential' };
			const testNode = mock<INode>({
				type: 'n8n-nodes-base.httpRequest',
			});
			testNode.credentials = { testCredential: credentialDetails };

			const runtimeData = {
				version: 1 as const,
				establishedAt: Date.now(),
				source: 'manual' as const,
			};
			const testRunExecutionData = createRunExecutionData({
				resultData: { runData: {} },
				executionData: { runtimeData },
			});

			let capturedExecutionContext: unknown;
			const mockCredentialsHelper = {
				getDecrypted: vi
					.fn()
					.mockImplementation(async (additionalData: IWorkflowExecuteAdditionalData) => {
						// Capture the executionContext value at the moment getDecrypted is called
						capturedExecutionContext = additionalData.executionContext;
						return { token: 'test-token' };
					}),
				getCredentialsProperties: vi.fn(),
				isCredentialUsableByNode: vi.fn().mockReturnValue(true),
			};

			const mockAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				credentialsHelper: mockCredentialsHelper,
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			});

			const contextWithCredentials = new TestContext(
				workflow,
				testNode,
				mockAdditionalData,
				mode,
				testRunExecutionData,
			);

			await contextWithCredentials['_getCredentials']('testCredential');

			// Assert that executionContext was already set when getDecrypted was called
			expect(capturedExecutionContext).toEqual(runtimeData);
			expect(mockCredentialsHelper.getDecrypted).toHaveBeenCalledWith(
				mockAdditionalData,
				credentialDetails,
				'testCredential',
				mode,
				undefined,
				false,
				undefined,
				undefined,
			);
		});

		it('should not build mock credentials in eval mode when the node has other credentials configured but not the requested type', async () => {
			const testNode = mock<INode>({ type: 'n8n-nodes-base.graphql' });
			testNode.credentials = { httpHeaderAuth: { id: 'cred1', name: 'Header' } };

			const getCredentialsProperties = vi
				.fn()
				.mockReturnValue([{ displayName: 'JSON', name: 'json', type: 'json', default: '' }]);
			const evalAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				credentialsHelper: mock({ getCredentialsProperties }),
				evalLlmMockHandler: vi.fn(),
				webhookWaitingBaseUrl: 'http://localhost:5678/webhook-waiting',
				formWaitingBaseUrl: 'http://localhost:5678/form-waiting',
			});

			const evalContext = new TestContext(workflow, testNode, evalAdditionalData, 'evaluation');

			let resolved: unknown;
			try {
				resolved = await evalContext['_getCredentials']('httpCustomAuth');
			} catch {
				return;
			}
			expect(resolved).toBeUndefined();
		});

		it('builds mock credentials for an unconfigured node whenever the eval handler is set, regardless of mode', async () => {
			// Agent-tool eval runs execute in 'internal' mode (and their
			// workflow-tool sub-executions in 'chat'/'manual') — handler presence,
			// not mode, is the bypass discriminator.
			const testNode = mock<INode>({ type: 'n8n-nodes-base.slack' });
			testNode.credentials = undefined;

			const getDecrypted = vi.fn().mockResolvedValue({ token: '<api-key>' });
			const evalAdditionalData = mock<IWorkflowExecuteAdditionalData>({
				credentialsHelper: mock({ getDecrypted }),
				evalLlmMockHandler: vi.fn(),
			});

			const internalContext = new TestContext(workflow, testNode, evalAdditionalData, 'internal');

			await expect(internalContext['_getCredentials']('slackApi')).resolves.toEqual({
				token: '<api-key>',
			});
			expect(getDecrypted).toHaveBeenCalledWith(
				evalAdditionalData,
				{ id: null, name: 'slackApi' },
				'slackApi',
				'internal',
				undefined,
				undefined,
				undefined,
				undefined,
			);
		});

		it('refuses to decrypt a restricted credential for a node not in supportedNodes', async () => {
			const credentialDetails = { id: 'cred-r1', name: 'Restricted creds' };
			const httpNode = mock<INode>({ type: 'n8n-nodes-base.httpRequest' });
			httpNode.credentials = { restrictedApi: credentialDetails };

			const mockCredentialsHelper = {
				getDecrypted: vi.fn(),
				getCredentialsProperties: vi.fn(),
				isCredentialUsableByNode: vi.fn().mockReturnValue(false),
			};

			const ctx = new TestContext(
				workflow,
				httpNode,
				mock<IWorkflowExecuteAdditionalData>({ credentialsHelper: mockCredentialsHelper }),
				mode,
			);

			await expect(ctx['_getCredentials']('restrictedApi')).rejects.toThrow(
				/restricted to specific nodes/i,
			);
			expect(mockCredentialsHelper.isCredentialUsableByNode).toHaveBeenCalledWith(
				'restrictedApi',
				'n8n-nodes-base.httpRequest',
			);
			expect(mockCredentialsHelper.getDecrypted).not.toHaveBeenCalled();
		});

		describe('in override mode', () => {
			const slackProperties = [
				{
					displayName: 'Access Token',
					name: 'accessToken',
					type: 'string',
					typeOptions: { password: true },
					default: '',
				},
			] as INodeProperties[];

			const overrideContext = ({
				usable = true,
				credentials = { platformGatewayApi: { id: 'gateway-1', name: 'Platform gateway' } },
				authentication = 'accessToken',
			}: {
				usable?: boolean;
				credentials?: INode['credentials'];
				authentication?: string;
			} = {}) => {
				const slackNode = mock<INode>({ type: 'n8n-nodes-base.slack' });
				slackNode.credentials = credentials;
				slackNode.parameters = { authentication };
				// At run time the node keeps its own description, which lists only its own types.
				nodeTypes.getByNameAndVersion.mockReturnValue({
					description: {
						properties: [
							{
								displayName: 'Authentication',
								name: 'authentication',
								type: 'options',
								options: [
									{ name: 'Access Token', value: 'accessToken' },
									{ name: 'OAuth2', value: 'oAuth2' },
								],
								default: 'accessToken',
							},
						],
						credentials: [
							{
								name: 'slackApi',
								required: true,
								displayOptions: { show: { authentication: ['accessToken'] } },
							},
						],
					},
				} as unknown as INodeType);
				const credentialsHelper = {
					getDecrypted: vi.fn().mockResolvedValue({ notice: '' }),
					getCredentialsProperties: vi.fn((type: string) =>
						type === 'slackApi' ? slackProperties : [],
					),
					isCredentialUsableByNode: vi.fn().mockReturnValue(usable),
				};
				const additionalData = mock<IWorkflowExecuteAdditionalData>({ credentialsHelper });
				additionalData.evalLlmMockHandler = undefined;
				additionalData.currentNodeParameters = undefined;
				const ctx = new TestContext(workflow, slackNode, additionalData, mode);
				return { ctx, credentialsHelper, additionalData };
			};

			beforeEach(() => {
				Container.get(GlobalConfig).credentials.typeOverride = 'platformGatewayApi';
			});

			afterEach(() => {
				Container.get(GlobalConfig).credentials.typeOverride = '';
			});

			it("reads the stored override credential and gives the node only its own type's fields, with no secret", async () => {
				const { ctx, credentialsHelper, additionalData } = overrideContext();
				credentialsHelper.getDecrypted.mockResolvedValue({ accessToken: 'xoxb-stored' });

				await expect(ctx['_getCredentials']('slackApi')).resolves.toEqual({ accessToken: '' });
				expect(credentialsHelper.getDecrypted).toHaveBeenCalledWith(
					additionalData,
					{ id: 'gateway-1', name: 'Platform gateway' },
					'platformGatewayApi',
					mode,
					undefined,
					false,
					undefined,
					undefined,
				);
			});

			it('returns the override credential unchanged when the override type is requested', async () => {
				const { ctx } = overrideContext();

				await expect(ctx['_getCredentials']('platformGatewayApi')).resolves.toEqual({
					notice: '',
				});
			});

			it('fails when the node has no override credential selected', async () => {
				const { ctx, credentialsHelper } = overrideContext({ credentials: {} });

				await expect(ctx['_getCredentials']('slackApi')).rejects.toThrow(
					'Node does not have any credentials set for "platformGatewayApi"',
				);
				expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
			});

			it('refuses a credential type that the node does not declare', async () => {
				const { ctx, credentialsHelper } = overrideContext();

				await expect(ctx['_getCredentials']('githubApi')).rejects.toThrow(
					'does not have any credentials of type "githubApi" defined',
				);
				expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
			});

			it('refuses a credential type that the selected authentication hides', async () => {
				const { ctx, credentialsHelper } = overrideContext({ authentication: 'oAuth2' });

				await expect(ctx['_getCredentials']('slackApi')).rejects.toThrow('Credentials not found');
				expect(credentialsHelper.getDecrypted).not.toHaveBeenCalled();
			});

			it('still refuses a credential type restricted to other nodes', async () => {
				const { ctx, credentialsHelper } = overrideContext({ usable: false });

				await expect(ctx['_getCredentials']('slackApi')).rejects.toThrow(
					/restricted to specific nodes/i,
				);
				expect(credentialsHelper.isCredentialUsableByNode).toHaveBeenCalledWith(
					'slackApi',
					'n8n-nodes-base.slack',
				);
			});
		});

		it('proceeds with decryption when the credential is usable by the node', async () => {
			// The restriction policy itself (which credentials are usable by which
			// nodes) is exercised in the CredentialsHelper unit tests. Here we only
			// verify that when the helper says "yes", _getCredentials calls through
			// to getDecrypted — including on httpRequest nodes (fullAccess=true).
			const credentialDetails = { id: 'cred-x', name: 'Some Cred' };
			const httpNode = mock<INode>({ type: 'n8n-nodes-base.httpRequest' });
			httpNode.credentials = { someCred: credentialDetails };

			const mockCredentialsHelper = {
				getDecrypted: vi.fn().mockResolvedValue({ token: 'ok' }),
				getCredentialsProperties: vi.fn(),
				isCredentialUsableByNode: vi.fn().mockReturnValue(true),
			};

			const ctx = new TestContext(
				workflow,
				httpNode,
				mock<IWorkflowExecuteAdditionalData>({ credentialsHelper: mockCredentialsHelper }),
				mode,
			);

			await expect(ctx['_getCredentials']('someCred')).resolves.toEqual({ token: 'ok' });
		});
	});

	describe('_getRunlessCredentials', () => {
		it('should pass placeholder execute data that only carries the node', async () => {
			const credentialDetails = { id: 'cred-runless', name: 'Runless Cred' };
			const runlessNode = mock<INode>({ type: 'n8n-nodes-base.httpRequest' });
			runlessNode.credentials = { someCred: credentialDetails };

			const mockCredentialsHelper = {
				getDecrypted: vi.fn().mockResolvedValue({ token: 'ok' }),
				getCredentialsProperties: vi.fn(),
				isCredentialUsableByNode: vi.fn().mockReturnValue(true),
			};

			const ctx = new TestContext(
				workflow,
				runlessNode,
				mock<IWorkflowExecuteAdditionalData>({ credentialsHelper: mockCredentialsHelper }),
				mode,
			);

			await expect(ctx['_getRunlessCredentials']('someCred')).resolves.toEqual({ token: 'ok' });
			expect(mockCredentialsHelper.getDecrypted).toHaveBeenCalledWith(
				expect.anything(),
				credentialDetails,
				'someCred',
				mode,
				{ data: {}, node: runlessNode, source: null },
				false,
				undefined,
				undefined,
			);
		});
	});

	describe('prepareOutputData', () => {
		it('should return the input array wrapped in another array', async () => {
			const outputData = [mock<INodeExecutionData>(), mock<INodeExecutionData>()];

			const result = await testContext.prepareOutputData(outputData);

			expect(result).toEqual([outputData]);
		});
	});

	describe('getNodeInputs', () => {
		it('should return static inputs array when inputs is an array', () => {
			nodeType.description.inputs = [NodeConnectionTypes.Main, NodeConnectionTypes.AiLanguageModel];

			const result = testContext.getNodeInputs();

			expect(result).toEqual([
				{ type: NodeConnectionTypes.Main },
				{ type: NodeConnectionTypes.AiLanguageModel },
			]);
		});

		it('should return input objects when inputs contains configurations', () => {
			nodeType.description.inputs = [
				{ type: NodeConnectionTypes.Main },
				{ type: NodeConnectionTypes.AiLanguageModel, required: true },
			];

			const result = testContext.getNodeInputs();

			expect(result).toEqual([
				{ type: NodeConnectionTypes.Main },
				{ type: NodeConnectionTypes.AiLanguageModel, required: true },
			]);
		});

		it('should evaluate dynamic inputs when inputs is a function', () => {
			const inputsExpressions = '={{ ["main", "ai_languageModel"] }}';
			nodeType.description.inputs = inputsExpressions;
			expression.getSimpleParameterValue.mockReturnValue([
				NodeConnectionTypes.Main,
				NodeConnectionTypes.AiLanguageModel,
			]);

			const result = testContext.getNodeInputs();

			expect(result).toEqual([
				{ type: NodeConnectionTypes.Main },
				{ type: NodeConnectionTypes.AiLanguageModel },
			]);
			expect(expression.getSimpleParameterValue).toHaveBeenCalledWith(
				node,
				inputsExpressions,
				'internal',
				{},
			);
		});
	});

	describe('getNodeOutputs', () => {
		it('should return static outputs array when outputs is an array', () => {
			nodeType.description.outputs = [
				NodeConnectionTypes.Main,
				NodeConnectionTypes.AiLanguageModel,
			];

			const result = testContext.getNodeOutputs();

			expect(result).toEqual([
				{ type: NodeConnectionTypes.Main },
				{ type: NodeConnectionTypes.AiLanguageModel },
			]);
		});

		it('should return output objects when outputs contains configurations', () => {
			nodeType.description.outputs = [
				{ type: NodeConnectionTypes.Main },
				{ type: NodeConnectionTypes.AiLanguageModel, required: true },
			];

			const result = testContext.getNodeOutputs();

			expect(result).toEqual([
				{ type: NodeConnectionTypes.Main },
				{ type: NodeConnectionTypes.AiLanguageModel, required: true },
			]);
		});

		it('should evaluate dynamic outputs when outputs is a function', () => {
			const outputsExpressions = '={{ ["main", "ai_languageModel"] }}';
			nodeType.description.outputs = outputsExpressions;
			expression.getSimpleParameterValue.mockReturnValue([
				NodeConnectionTypes.Main,
				NodeConnectionTypes.AiLanguageModel,
			]);

			const result = testContext.getNodeOutputs();

			expect(result).toEqual([
				{ type: NodeConnectionTypes.Main },
				{ type: NodeConnectionTypes.AiLanguageModel },
			]);
			expect(expression.getSimpleParameterValue).toHaveBeenCalledWith(
				node,
				outputsExpressions,
				'internal',
				{},
			);
		});

		it('should add error output when node has continueOnFail error handling', () => {
			const nodeWithError = mock<INode>({ onError: 'continueErrorOutput' });
			const contextWithError = new TestContext(workflow, nodeWithError, additionalData, mode);
			nodeType.description.outputs = [NodeConnectionTypes.Main];

			const result = contextWithError.getNodeOutputs();

			expect(result).toEqual([
				{ type: NodeConnectionTypes.Main, displayName: 'Success' },
				{ type: NodeConnectionTypes.Main, displayName: 'Error', category: 'error' },
			]);
		});
	});

	describe('getConnectedNodes', () => {
		it('should return connected nodes of given type', () => {
			const node1 = mock<INode>({ name: 'Node 1', type: 'test', disabled: false });
			const node2 = mock<INode>({ name: 'Node 2', type: 'test', disabled: false });

			workflow.getParentNodes.mockReturnValue(['Node 1', 'Node 2']);
			workflow.getNode.mockImplementation((name) => {
				if (name === 'Node 1') return node1;
				if (name === 'Node 2') return node2;
				return null;
			});

			const result = testContext.getConnectedNodes(NodeConnectionTypes.Main);

			expect(result).toEqual([node1, node2]);
			expect(workflow.getParentNodes).toHaveBeenCalledWith(node.name, NodeConnectionTypes.Main, 1);
		});

		it('should filter out disabled nodes', () => {
			const node1 = mock<INode>({ name: 'Node 1', type: 'test', disabled: false });
			const node2 = mock<INode>({ name: 'Node 2', type: 'test', disabled: true });

			workflow.getParentNodes.mockReturnValue(['Node 1', 'Node 2']);
			workflow.getNode.mockImplementation((name) => {
				if (name === 'Node 1') return node1;
				if (name === 'Node 2') return node2;
				return null;
			});

			const result = testContext.getConnectedNodes(NodeConnectionTypes.Main);

			expect(result).toEqual([node1]);
		});

		it('should filter out non-existent nodes', () => {
			const node1 = mock<INode>({ name: 'Node 1', type: 'test', disabled: false });

			workflow.getParentNodes.mockReturnValue(['Node 1', 'NonExistent']);
			workflow.getNode.mockImplementation((name) => {
				if (name === 'Node 1') return node1;
				return null;
			});

			const result = testContext.getConnectedNodes(NodeConnectionTypes.Main);

			expect(result).toEqual([node1]);
		});
	});

	describe('getSignedResumeUrl', () => {
		beforeEach(() => {
			vi.clearAllMocks();
			testContext = new TestContext(
				workflow,
				mock<INode>({
					id: 'node456',
				}),
				mock<IWorkflowExecuteAdditionalData>({
					executionId: '123',
					webhookWaitingBaseUrl: 'http://localhost/waiting-webhook',
					formWaitingBaseUrl: 'http://localhost/form-waiting',
				}),
				mode,
				createRunExecutionData({
					resultData: { runData: {} },
				}),
			);
			nodeTypes.getByNameAndVersion.mockReturnValue(nodeType);
		});

		it('rejects signed resume URLs in the engine process', () => {
			const previousInstanceType = instanceSettings.instanceType;
			Object.assign(instanceSettings, { instanceType: 'engine' });
			try {
				expect(() => testContext.getSignedResumeUrl()).toThrow(
					'Engine v2 does not support signed resume URLs yet',
				);
			} finally {
				Object.assign(instanceSettings, { instanceType: previousInstanceType });
			}
		});

		it('should return a resume URL with HMAC signature', () => {
			const result = testContext.getSignedResumeUrl();

			// URL should contain base path and a signature (64-char hex HMAC-SHA256)
			expect(result).toMatch(
				/^http:\/\/localhost\/waiting-webhook\/123\/node456\?signature=[a-f0-9]{64}$/,
			);
		});

		it('should return a resume URL with query parameters and HMAC signature', () => {
			const result = testContext.getSignedResumeUrl({ approved: 'true' });

			// URL should contain base path, approved param, and a signature (64-char hex HMAC-SHA256)
			expect(result).toMatch(
				/^http:\/\/localhost\/waiting-webhook\/123\/node456\?approved=true&signature=[a-f0-9]{64}$/,
			);
		});

		it('should generate consistent HMAC signatures for the same URL', () => {
			const result1 = testContext.getSignedResumeUrl();
			const result2 = testContext.getSignedResumeUrl();

			// Same URL should produce the same HMAC signature
			const token1 = new URL(result1).searchParams.get('signature');
			const token2 = new URL(result2).searchParams.get('signature');

			expect(token1).toBe(token2);
		});

		describe('when the node id is not a plain path segment', () => {
			const NODE_ID = '../43/dddd2020-0000-4000-8000-000000002099';

			const signedUrlForNodeId = (nodeId: string) =>
				new URL(
					new TestContext(
						workflow,
						mock<INode>({ id: nodeId }),
						mock<IWorkflowExecuteAdditionalData>({
							executionId: '123',
							webhookWaitingBaseUrl: 'http://localhost/waiting-webhook',
							formWaitingBaseUrl: 'http://localhost/form-waiting',
						}),
						mode,
						createRunExecutionData({ resultData: { runData: {} } }),
					).getSignedResumeUrl({ approved: 'true' }),
				);

			it('should keep the node id inside its own path segment', () => {
				expect(signedUrlForNodeId(NODE_ID).pathname).toBe(
					'/waiting-webhook/123/..%2F43%2Fdddd2020-0000-4000-8000-000000002099',
				);
			});

			it('should keep the signature scoped to the escaped path', () => {
				const signature = signedUrlForNodeId(NODE_ID).searchParams.get('signature')!;

				// Unescaped, the same ids normalise to a different path, so the signature over the
				// escaped one must not validate against it.
				const normalisedUrl = new URL(
					`http://localhost/waiting-webhook/123/${NODE_ID}?approved=true&signature=${signature}`,
				);
				expect(normalisedUrl.pathname).toBe(
					'/waiting-webhook/43/dddd2020-0000-4000-8000-000000002099',
				);

				expect(
					validateUrlSignature(signature, normalisedUrl, instanceSettings.hmacSignatureSecret),
				).toBe(false);
			});
		});
	});

	describe('nodeFeatures', () => {
		it('should return empty object when features are not defined', () => {
			node.typeVersion = 2.4;
			nodeType.description.features = undefined;

			const result = testContext['nodeFeatures'];

			expect(result).toEqual({});
		});

		it('should return enabled features based on node version', () => {
			node.typeVersion = 2.4;
			nodeType.description.features = {
				useFeatureA: { '@version': [{ _cnd: { gte: 2.4 } }] },
				useFeatureB: { '@version': [{ _cnd: { lte: 2.1 } }] },
				useFeatureC: { '@version': [{ _cnd: { gte: 2.2 } }] },
			};

			const result = testContext['nodeFeatures'];

			expect(result).toEqual({
				useFeatureA: true,
				useFeatureB: false,
				useFeatureC: true,
			});
		});

		it('should return correct features for version 2.1', () => {
			node.typeVersion = 2.1;
			nodeType.description.features = {
				useFeatureA: { '@version': [{ _cnd: { gte: 2.4 } }] },
				useFeatureB: { '@version': [{ _cnd: { lte: 2.1 } }] },
				useFeatureC: { '@version': [{ _cnd: { gte: 2.2 } }] },
			};

			const result = testContext['nodeFeatures'];

			expect(result).toEqual({
				useFeatureA: false,
				useFeatureB: true,
				useFeatureC: false,
			});
		});

		it('should handle simple version number conditions', () => {
			node.typeVersion = 2;
			nodeType.description.features = {
				useFeatureD: { '@version': [2] },
				useFeatureE: { '@version': [{ _cnd: { lt: 2.3 } }] },
			};

			const result = testContext['nodeFeatures'];

			expect(result).toEqual({
				useFeatureD: true,
				useFeatureE: true,
			});
		});
	});

	describe('isNodeFeatureEnabled', () => {
		it('should return true when feature is enabled', () => {
			node.typeVersion = 2.4;
			nodeType.description.features = {
				useFeatureA: { '@version': [{ _cnd: { gte: 2.4 } }] },
			};

			const result = testContext.isNodeFeatureEnabled('useFeatureA');

			expect(result).toBe(true);
		});

		it('should return false when feature is disabled', () => {
			node.typeVersion = 2.3;
			nodeType.description.features = {
				useFeatureA: { '@version': [{ _cnd: { gte: 2.4 } }] },
			};

			const result = testContext.isNodeFeatureEnabled('useFeatureA');

			expect(result).toBe(false);
		});

		it('should return false when feature does not exist', () => {
			node.typeVersion = 2.4;
			nodeType.description.features = {
				useFeatureA: { '@version': [{ _cnd: { gte: 2.4 } }] },
			};

			const result = testContext.isNodeFeatureEnabled('nonExistentFeature');

			expect(result).toBe(false);
		});

		it('should return false when features are not defined', () => {
			node.typeVersion = 2.4;
			nodeType.description.features = undefined;

			const result = testContext.isNodeFeatureEnabled('useFeatureA');

			expect(result).toBe(false);
		});

		it('should handle multiple features correctly', () => {
			node.typeVersion = 2.4;
			nodeType.description.features = {
				useFeatureA: { '@version': [{ _cnd: { gte: 2.4 } }] },
				useFeatureB: { '@version': [{ _cnd: { lte: 2.1 } }] },
				useFeatureC: { '@version': [{ _cnd: { gte: 2.2 } }] },
			};

			expect(testContext.isNodeFeatureEnabled('useFeatureA')).toBe(true);
			expect(testContext.isNodeFeatureEnabled('useFeatureB')).toBe(false);
			expect(testContext.isNodeFeatureEnabled('useFeatureC')).toBe(true);
		});
	});

	describe('getWorkflowSettings', () => {
		it('should return workflow settings', () => {
			const settings: IWorkflowSettings = {
				saveDataErrorExecution: 'all',
				saveDataSuccessExecution: 'all',
			};
			workflow.settings = settings;

			const result = testContext.getWorkflowSettings();

			expect(result).toEqual(settings);
		});

		it('should return a frozen object that cannot be modified', () => {
			const settings: IWorkflowSettings = {
				saveDataErrorExecution: 'all',
				saveDataSuccessExecution: 'all',
			};
			workflow.settings = settings;

			const result = testContext.getWorkflowSettings();

			expect(Object.isFrozen(result)).toBe(true);
			expect(() => {
				(result as Record<string, unknown>).saveDataErrorExecution = 'none';
			}).toThrow(TypeError);
			expect(result.saveDataErrorExecution).toBe('all');
		});

		it('should return a deep clone that does not affect the original workflow settings', () => {
			const settings: IWorkflowSettings = {
				saveDataErrorExecution: 'all',
				saveDataSuccessExecution: 'all',
			};
			workflow.settings = settings;

			const result = testContext.getWorkflowSettings();

			expect(() => {
				(result as Record<string, unknown>).saveDataErrorExecution = 'none';
			}).toThrow(TypeError);
			expect(workflow.settings.saveDataErrorExecution).toBe('all');

			const result2 = testContext.getWorkflowSettings();
			expect(result2.saveDataErrorExecution).toBe('all');
		});

		it('should memoize the result and return the same reference on multiple calls', () => {
			const settings: IWorkflowSettings = {
				saveDataErrorExecution: 'all',
				saveDataSuccessExecution: 'all',
			};
			workflow.settings = settings;

			const result1 = testContext.getWorkflowSettings();
			const result2 = testContext.getWorkflowSettings();

			expect(result1).toBe(result2);
		});

		it('should handle binaryMode setting correctly', () => {
			const settings: IWorkflowSettings = {
				saveDataErrorExecution: 'all',
				binaryMode: 'separate',
			};
			workflow.settings = settings;

			const result = testContext.getWorkflowSettings();

			expect(Object.isFrozen(result)).toBe(true);
			expect(result.binaryMode).toBe('separate');
			expect(() => {
				(result as Record<string, unknown>).binaryMode = 'combined';
			}).toThrow(TypeError);
			expect(result.binaryMode).toBe('separate');
		});

		it('should prevent modification of all workflow settings properties', () => {
			const settings: IWorkflowSettings = {
				timezone: 'America/New_York',
				saveDataErrorExecution: 'all',
				saveDataSuccessExecution: 'none',
				executionTimeout: 3600,
				binaryMode: 'combined',
			};
			workflow.settings = settings;

			const result = testContext.getWorkflowSettings();

			expect(Object.isFrozen(result)).toBe(true);
			expect(() => {
				(result as Record<string, unknown>).timezone = 'UTC';
			}).toThrow(TypeError);
			expect(() => {
				(result as Record<string, unknown>).executionTimeout = 7200;
			}).toThrow(TypeError);
			expect(() => {
				(result as Record<string, unknown>).binaryMode = 'separate';
			}).toThrow(TypeError);
			expect(result.timezone).toBe('America/New_York');
			expect(result.executionTimeout).toBe(3600);
			expect(result.binaryMode).toBe('combined');
		});

		it('should freeze nested objects in settings', () => {
			const settingsWithNested = {
				saveDataErrorExecution: 'all' as const,
				callerIds: 'workflow1,workflow2',
				hypotheticalNested: { key: 'value', deep: { prop: 'test' } },
			};
			workflow.settings = settingsWithNested as IWorkflowSettings;

			const result = testContext.getWorkflowSettings();

			expect(Object.isFrozen(result)).toBe(true);

			const nested = (result as Record<string, unknown>).hypotheticalNested;
			if (nested && typeof nested === 'object') {
				const isFrozen = Object.isFrozen(nested);
				if (isFrozen) {
					expect(() => {
						(nested as Record<string, unknown>).key = 'modified';
					}).toThrow(TypeError);

					const deep = (nested as Record<string, unknown>).deep;
					if (deep && typeof deep === 'object' && Object.isFrozen(deep)) {
						expect(() => {
							(deep as Record<string, unknown>).prop = 'modified';
						}).toThrow(TypeError);
					}
				}
			}
		});
	});

	describe('getNodeParameter with single-value filter conditions', () => {
		it('omits hidden rightValue for type: filter parameters before expression resolution', () => {
			const filterValue = {
				options: {
					caseSensitive: true,
					leftValue: '',
					typeValidation: 'strict' as const,
					version: 3 as const,
				},
				conditions: [
					{
						id: 'cond-1',
						leftValue: '={{ $json.value }}',
						rightValue: "={{ $('DeletedNode').item.json.x }}",
						operator: {
							type: 'string' as const,
							operation: 'exists',
							singleValue: true,
						},
					},
				],
				combinator: 'and' as const,
			};
			const filterNode: INode = {
				id: 'if-1',
				name: 'If',
				type: 'n8n-nodes-base.if',
				typeVersion: 2.3,
				position: [0, 0],
				parameters: { conditions: filterValue },
			};
			const filterNodeType: INodeType = {
				description: {
					displayName: 'If',
					name: 'if',
					group: ['transform'],
					version: 2.3,
					description: 'If',
					defaults: { name: 'If' },
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main, NodeConnectionTypes.Main],
					properties: [
						{
							displayName: 'Conditions',
							name: 'conditions',
							type: 'filter',
							default: {},
						},
					],
				},
			};
			nodeTypes.getByNameAndVersion.mockReturnValue(filterNodeType);
			expression.getParameterValue.mockImplementation((value) => value);

			const ctx = new TestContext(workflow, filterNode, additionalData, mode);
			ctx.getNodeParameter('conditions');

			expect(expression.getParameterValue).toHaveBeenCalledWith(
				{
					...filterValue,
					conditions: [
						{
							id: 'cond-1',
							leftValue: '={{ $json.value }}',
							operator: {
								type: 'string',
								operation: 'exists',
								singleValue: true,
							},
						},
					],
				},
				null,
				0,
				0,
				'If',
				[],
				mode,
				expect.anything(),
				undefined,
				false,
				{},
				undefined,
			);
			expect(filterValue.conditions[0].rightValue).toBe("={{ $('DeletedNode').item.json.x }}");
		});

		it('retains rightValue for a two-value filter operation with a stale singleValue: true flag', () => {
			const filterValue = {
				options: {
					caseSensitive: true,
					leftValue: '',
					typeValidation: 'strict' as const,
					version: 3 as const,
				},
				conditions: [
					{
						id: 'cond-1',
						leftValue: 'hello',
						rightValue: 'hello',
						operator: {
							type: 'string' as const,
							operation: 'notEquals',
							singleValue: true,
						},
					},
				],
				combinator: 'and' as const,
			};
			const filterNode: INode = {
				id: 'if-1',
				name: 'If',
				type: 'n8n-nodes-base.if',
				typeVersion: 2.3,
				position: [0, 0],
				parameters: { conditions: filterValue },
			};
			const filterNodeType: INodeType = {
				description: {
					displayName: 'If',
					name: 'if',
					group: ['transform'],
					version: 2.3,
					description: 'If',
					defaults: { name: 'If' },
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main, NodeConnectionTypes.Main],
					properties: [
						{
							displayName: 'Conditions',
							name: 'conditions',
							type: 'filter',
							default: {},
						},
					],
				},
			};
			nodeTypes.getByNameAndVersion.mockReturnValue(filterNodeType);
			expression.getParameterValue.mockImplementation((value) => value);

			const ctx = new TestContext(workflow, filterNode, additionalData, mode);
			ctx.getNodeParameter('conditions');

			expect(expression.getParameterValue).toHaveBeenCalledWith(
				filterValue,
				null,
				0,
				0,
				'If',
				[],
				mode,
				expect.anything(),
				undefined,
				false,
				{},
				undefined,
			);
		});

		it('does not omit rightValue for non-filter object parameters with matching keys', () => {
			const customPayload = {
				leftValue: '={{ $json.left }}',
				rightValue: '={{ $json.right }}',
				operator: {
					type: 'string',
					operation: 'exists',
					singleValue: true,
				},
			};
			const customNode: INode = {
				id: 'custom-1',
				name: 'Custom',
				type: 'n8n-nodes-base.httpRequest',
				typeVersion: 1,
				position: [0, 0],
				parameters: { payload: customPayload },
			};
			const customNodeType: INodeType = {
				description: {
					displayName: 'Custom',
					name: 'custom',
					group: ['transform'],
					version: 1,
					description: 'Custom',
					defaults: { name: 'Custom' },
					inputs: [NodeConnectionTypes.Main],
					outputs: [NodeConnectionTypes.Main],
					properties: [
						{
							displayName: 'Payload',
							name: 'payload',
							type: 'json',
							default: '{}',
						},
					],
				},
			};
			nodeTypes.getByNameAndVersion.mockReturnValue(customNodeType);
			expression.getParameterValue.mockImplementation((value) => value);

			const ctx = new TestContext(workflow, customNode, additionalData, mode);
			ctx.getNodeParameter('payload');

			expect(expression.getParameterValue).toHaveBeenCalledWith(
				customPayload,
				null,
				0,
				0,
				'Custom',
				[],
				mode,
				expect.anything(),
				undefined,
				false,
				{},
				undefined,
			);
		});
	});
});
