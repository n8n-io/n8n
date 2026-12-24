import { OutboundHttp, markHttpRequestError } from '@n8n/backend-network';
import type { HttpRequestClient } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import { AuthError, UserError } from '@n8n/errors';
import { RoutingNode, UnrecognizedNodeTypeError } from 'n8n-core';
import type { ErrorReporter, ExecuteContext } from 'n8n-core';
import { ServiceNowBasicApi } from 'n8n-nodes-base/dist/credentials/ServiceNowBasicApi.credentials';
import type {
	ICredentialDataDecryptedObject,
	ICredentialsHelper,
	ICredentialTestFunctions,
	ICredentialType,
	IHttpRequestHelper,
	INode,
	INodeType,
	IWorkflowExecuteAdditionalData,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { RESPONSE_ERROR_MESSAGES } from '@/constants';
import type { CredentialTypes } from '@/credential-types';
import type { CredentialsHelper } from '@/credentials-helper';
import { ManagedAppUnavailableError } from '@/errors/managed-app-unavailable.error';
import type { NodeTypes } from '@/node-types';
import {
	AUTH_PROBE_ACCEPTED_MESSAGE,
	type ConnectionTestOutcome,
	CredentialsTester,
} from '@/services/credentials-tester.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';

vi.mock('n8n-core', async (importOriginal) => {
	const actual = await importOriginal<typeof import('n8n-core')>();
	return { ...actual, RoutingNode: vi.fn() };
});

describe('CredentialsTester', () => {
	const errorReporter = mock<ErrorReporter>();
	const credentialTypes = mock<CredentialTypes>();
	const nodeTypes = mock<NodeTypes>();
	const credentialsHelper = mock<CredentialsHelper>();
	const credentialsTester = new CredentialsTester(
		mock(),
		errorReporter,
		credentialTypes,
		nodeTypes,
		credentialsHelper,
	);

	beforeEach(() => {
		vi.clearAllMocks();
	});

	function captureSecretProvidersSeenOnResolve() {
		credentialsHelper.limitExternalSecretProvidersToCredentialProject.mockImplementation(
			async (additionalData) => {
				additionalData.externalSecretProviderKeysAccessibleByCredential = new Set(['projectVault']);
			},
		);
		const seen: Array<Set<string> | undefined> = [];
		credentialsHelper.applyDefaultsAndOverwrites.mockImplementation(async (base, data) => {
			seen.push(base.externalSecretProviderKeysAccessibleByCredential);
			return data;
		});
		return seen;
	}

	function setupRequestTest() {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue({
			credentialsHelper: {},
		} as IWorkflowExecuteAdditionalData);
		credentialsHelper.applyDefaultsAndOverwrites.mockImplementation(async (_base, data) => data);
		nodeTypes.getByNameAndVersion.mockReturnValue(
			mock<INodeType>({
				description: { name: 'n8n-nodes-base.noOp', version: 1, properties: [] },
			}),
		);
	}

	function mockRoutingNodeResult(outcome: { reject?: unknown; resolve?: unknown }) {
		// Regular function — RoutingNode is instantiated with `new`.
		(RoutingNode as unknown as Mock).mockImplementation(function () {
			return {
				runNode: outcome.reject
					? vi.fn().mockRejectedValue(outcome.reject)
					: vi.fn().mockResolvedValue(outcome.resolve ?? [[{ json: {} }]]),
			};
		});
	}

	describe('testConnection', () => {
		const setupCredentialType = (type: string, credentialTest?: ICredentialType['test']) => {
			setupRequestTest();
			credentialTypes.getByName.mockReturnValue(mock<ICredentialType>({ test: credentialTest }));
			credentialTypes.getSupportedNodes.mockReturnValue(['someNode']);
			credentialTypes.getParentTypes.mockReturnValue(type === 'someOAuth2Api' ? ['oAuth2Api'] : []);
			nodeTypes.getByName.mockReturnValue(
				mock<INodeType>({ description: { credentials: [{ name: type, testedBy: undefined }] } }),
			);
		};

		const testConnection = async (type: string, data: ICredentialDataDecryptedObject) =>
			await credentialsTester.testConnection('user-1', type, {
				id: 'cred-1',
				name: 'Account',
				type,
				data,
			});

		it.each<{
			name: string;
			data: ICredentialDataDecryptedObject;
			expected: ConnectionTestOutcome;
		}>([
			{
				name: 'a stored token',
				data: { grantType: 'authorizationCode', oauthTokenData: { access_token: 'token' } },
				expected: { status: 'token_stored' },
			},
			{
				name: 'no token for a grant that needs a sign-in',
				data: { grantType: 'authorizationCode' },
				expected: {
					status: 'failed',
					message: RESPONSE_ERROR_MESSAGES.OAUTH2_CREDENTIAL_TEST_FAILED,
				},
			},
			{
				name: 'no token for a grant that gets its token on first use',
				data: { grantType: 'clientCredentials' },
				expected: { status: 'untestable', reason: 'token_on_first_use' },
			},
		])('reports an OAuth2 credential with $name', async ({ data, expected }) => {
			setupCredentialType('someOAuth2Api');

			expect(await testConnection('someOAuth2Api', data)).toEqual(expected);
		});

		it('uses the default grant type when the stored data has none', async () => {
			setupCredentialType('someOAuth2Api');
			credentialsHelper.applyDefaultsAndOverwrites.mockImplementation(async (_base, data) => ({
				grantType: 'clientCredentials',
				...data,
			}));

			expect(await testConnection('someOAuth2Api', {})).toEqual({
				status: 'untestable',
				reason: 'token_on_first_use',
			});
		});

		it('reports a credential that n8n cannot resolve as failed', async () => {
			setupCredentialType('someOAuth2Api');
			credentialsHelper.applyDefaultsAndOverwrites.mockRejectedValue(
				new UserError('Could not resolve the secret'),
			);

			expect(await testConnection('someOAuth2Api', { grantType: 'clientCredentials' })).toEqual({
				status: 'failed',
				message: 'Could not resolve the secret',
			});
		});

		it.each([
			{ result: { status: 'OK', message: 'Connected' }, status: 'passed' },
			{ result: { status: 'Error', message: 'Invalid API key' }, status: 'failed' },
		] as const)('reports a live test as $status', async ({ result, status }) => {
			setupCredentialType('someApi', async () => result);

			expect(await testConnection('someApi', {})).toEqual({ status, message: result.message });
		});

		it('reports a credential type without a test as untestable', async () => {
			setupCredentialType('someApi');

			expect(await testConnection('someApi', {})).toEqual({
				status: 'untestable',
				reason: 'no_test',
			});
		});
	});

	it('should find the OAuth2 credential test for a generic OAuth2 API credential', () => {
		credentialTypes.getByName.mockReturnValue(mock<ICredentialType>({ test: undefined }));
		credentialTypes.getSupportedNodes.mockReturnValue(['oAuth2Api']);
		credentialTypes.getParentTypes.mockReturnValue([]);
		nodeTypes.getByName.mockReturnValue(
			mock<INodeType>({
				description: { credentials: [{ name: 'oAuth2Api' }] },
			}),
		);

		const testFn = credentialsTester.getCredentialTestFunction('oAuth2Api');

		if (typeof testFn !== 'function') expect.fail();

		expect(testFn.name).toBe('oauth2CredTest');
	});

	it('should keep resolving supported nodes past one the registry cannot load', () => {
		credentialTypes.getByName.mockReturnValue(mock<ICredentialType>({ test: undefined }));
		// `graphqlTool` is a synthetic tool variant appended to `supportedNodes` by
		// tool generation; `getByName` does not fabricate those, so it throws.
		credentialTypes.getSupportedNodes.mockReturnValue(['graphqlTool', 'graphql']);
		credentialTypes.getParentTypes.mockReturnValue([]);
		const testRequest = { request: { url: '/me' } };
		nodeTypes.getByName.mockImplementation((nodeName: string) => {
			if (nodeName === 'graphqlTool') {
				throw new UnrecognizedNodeTypeError('n8n-nodes-base', 'graphqlTool');
			}
			return mock<INodeType>({
				description: { credentials: [{ name: 'httpHeaderAuth', testedBy: testRequest }] },
			});
		});

		const testFn = credentialsTester.getCredentialTestFunction('httpHeaderAuth');

		expect(testFn).toEqual(expect.objectContaining({ testRequest }));
	});

	it('should report no testing function when every supported node fails to load', async () => {
		credentialTypes.getByName.mockReturnValue(mock<ICredentialType>({ test: undefined }));
		credentialTypes.getSupportedNodes.mockReturnValue(['graphqlTool']);
		credentialTypes.getParentTypes.mockReturnValue([]);
		nodeTypes.getByName.mockImplementation(() => {
			throw new UnrecognizedNodeTypeError('n8n-nodes-base', 'graphqlTool');
		});

		const result = await credentialsTester.testCredentials('user-1', 'httpHeaderAuth', {
			id: 'cred-1',
			name: 'Header Auth account',
			type: 'httpHeaderAuth',
			data: {},
		});

		expect(result).toEqual({
			status: 'Error',
			message: 'No testing function found for this credential.',
		});
	});

	describe('testCredentials', () => {
		let mockTestFunction: Mock;

		beforeEach(() => {
			mockTestFunction = vi.fn();
			credentialTypes.getByName.mockReturnValue(mock<ICredentialType>({ test: undefined }));
			credentialTypes.getSupportedNodes.mockReturnValue(['testCredentials']);
			credentialTypes.getParentTypes.mockReturnValue([]);
			nodeTypes.getByName.mockReturnValue(
				mock<INodeType>({
					methods: {
						credentialTest: {
							testCredentialsFunction: mockTestFunction,
						},
					},
					description: {
						credentials: [{ name: 'testCredentials', testedBy: 'testCredentialsFunction' }],
					},
				}),
			);
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				{} as IWorkflowExecuteAdditionalData,
			);
		});

		it('reports that the user must reconnect when the managed app is no longer available', async () => {
			credentialsHelper.applyDefaultsAndOverwrites.mockRejectedValue(
				new ManagedAppUnavailableError('Reconnect the credential to continue.'),
			);

			const result = await credentialsTester.testCredentials('user-id', 'testCredentials', {
				id: 'credential-id',
				name: 'credential-name',
				type: 'oAuth2Api',
				data: {},
			});

			expect(result).toEqual({ status: 'Error', message: 'Reconnect the credential to continue.' });
			expect(mockTestFunction).not.toHaveBeenCalled();
		});

		it("resolves secrets only from the providers of the credential's project", async () => {
			mockTestFunction.mockResolvedValue({ status: 'OK', message: 'ok' });
			const seenProviders = captureSecretProvidersSeenOnResolve();

			await credentialsTester.testCredentials('user-id', 'testCredentials', {
				id: 'credential-id',
				name: 'credential-name',
				type: 'testCredentials',
				data: { apiKey: '={{ $secrets.otherVault.apiKey }}' },
			});

			expect(
				credentialsHelper.limitExternalSecretProvidersToCredentialProject,
			).toHaveBeenCalledWith(expect.anything(), 'credential-id');
			expect(seenProviders).toEqual([new Set(['projectVault'])]);
		});

		it('should redact secrets in error messages', async () => {
			mockTestFunction.mockResolvedValue({
				status: 'Error',
				message: 'Test failed for apiKey secret_api_key',
			});

			const computedCredentialsData = {
				testNestedData: {
					access_token: 'abc123',
					secretData: {
						apiKey: 'secret_api_key',
					},
				},
			};
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(computedCredentialsData);

			const rawCredentialsData = {
				...computedCredentialsData,
				testNestedData: {
					...computedCredentialsData.testNestedData,
					secretData: {
						apiKey: '{{ $secrets.apiKey }}',
					},
				},
			};
			const redactedMessage = await credentialsTester.testCredentials(
				'user-id',
				'testCredentials',
				{
					id: 'credential-id',
					name: 'credential-name',
					type: 'oAuth2Api',
					data: rawCredentialsData,
				},
			);

			expect(redactedMessage.status).toBe('Error');
			expect(redactedMessage.message).toBe('Test failed for apiKey *****key');
		});

		it('should redact secrets for bracket-notation external secret expressions', async () => {
			mockTestFunction.mockResolvedValue({
				status: 'Error',
				message: 'Test failed for apiKey secret_api_key',
			});

			const computedCredentialsData = {
				testNestedData: {
					access_token: 'abc123',
					secretData: {
						apiKey: 'secret_api_key',
					},
				},
			};
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(computedCredentialsData);

			const rawCredentialsData = {
				...computedCredentialsData,
				testNestedData: {
					...computedCredentialsData.testNestedData,
					secretData: {
						apiKey: "={{ $secrets['vault']['apiKey'] }}",
					},
				},
			};
			const redactedMessage = await credentialsTester.testCredentials(
				'user-id',
				'testCredentials',
				{
					id: 'credential-id',
					name: 'credential-name',
					type: 'oAuth2Api',
					data: rawCredentialsData,
				},
			);

			expect(redactedMessage.status).toBe('Error');
			expect(redactedMessage.message).toBe('Test failed for apiKey *****key');
		});

		// A node-defined credential test function may issue an outbound request to
		// a credential-supplied host. `testCredentials` must hand it a context whose
		// legacy `this.helpers.request` helper routes through the default (safe)
		// `OutboundHttp.requests()` client, so the test honours the same egress
		// policy as node execution.
		it('routes a function-based credential test through the default safe client', async () => {
			const requestLegacy = vi.fn().mockResolvedValue('ok');
			const requests = vi.fn().mockReturnValue(mock<HttpRequestClient>({ requestLegacy }));
			Container.set(OutboundHttp, mock<OutboundHttp>({ requests }));

			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			mockTestFunction.mockImplementation(async function (this: ICredentialTestFunctions) {
				await this.helpers.request({ uri: 'http://internal-service.local/api' });
				return { status: 'OK', message: 'ok' };
			});
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue({ baseUrl: 'http://host' });

			await credentialsTester.testCredentials('user-id', 'testCredentials', {
				id: 'credential-id',
				name: 'credential-name',
				type: 'oAuth2Api',
				data: { baseUrl: 'http://host' },
			});

			expect(mockTestFunction).toHaveBeenCalled();
			expect(requests).toHaveBeenCalledWith();
		});

		it('should keep function-based tests working with the real routing engine untouched', async () => {
			mockTestFunction.mockResolvedValue({ status: 'OK', message: 'fine' });
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue({});

			const result = await credentialsTester.testCredentials('user-id', 'testCredentials', {
				id: 'credential-id',
				name: 'credential-name',
				type: 'testCredentials',
				data: {},
			});

			expect(result).toEqual({ status: 'OK', message: 'fine' });
			expect(RoutingNode).not.toHaveBeenCalled();
		});

		it('tests ServiceNow Basic credentials when the ServiceNow node is excluded', async () => {
			credentialTypes.getByName.mockReturnValue(new ServiceNowBasicApi());
			credentialTypes.getSupportedNodes.mockReturnValue([]);
			nodeTypes.getByName.mockImplementation(() => {
				throw new UnrecognizedNodeTypeError('n8n-nodes-base', 'serviceNow');
			});
			const requestLegacy = vi.fn().mockResolvedValue({ statusCode: 403 });
			Container.set(
				OutboundHttp,
				mock<OutboundHttp>({
					requests: vi.fn().mockReturnValue(mock<HttpRequestClient>({ requestLegacy })),
				}),
			);
			const data = { user: 'test-user', password: 'test-password', subdomain: 'test-instance' };
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(data);

			const result = await credentialsTester.testCredentials('user-id', 'serviceNowBasicApi', {
				id: 'credential-id',
				name: 'ServiceNow integration',
				type: 'serviceNowBasicApi',
				data,
			});

			expect(result).toEqual({ status: 'OK', message: 'Connection successful!' });
			expect(requestLegacy).toHaveBeenCalledExactlyOnceWith(
				expect.objectContaining({
					uri: 'https://test-instance.service-now.com/api/now/table/sys_user',
					followRedirect: false,
					qs: { sysparm_limit: '1', sysparm_fields: 'sys_id' },
					auth: { user: data.user, pass: data.password },
					json: true,
					simple: false,
					resolveWithFullResponse: true,
				}),
				expect.any(Object),
			);
			expect(nodeTypes.getByName).not.toHaveBeenCalled();
		});

		it('should not redact secrets with value shorter than 3 characters', async () => {
			mockTestFunction.mockResolvedValue({
				status: 'Error',
				message: 'Test failed for apiKey se',
			});

			const computedCredentialsData = {
				testNestedData: {
					access_token: 'abc123',
					secretData: {
						apiKey: 'se',
					},
				},
			};
			credentialsHelper.applyDefaultsAndOverwrites.mockResolvedValue(computedCredentialsData);

			const rawCredentialsData = {
				...computedCredentialsData,
				testNestedData: {
					...computedCredentialsData.testNestedData,
					apiKey: '{{ $secrets.apiKey }}',
				},
			};
			const redactedMessage = await credentialsTester.testCredentials(
				'user-id',
				'testCredentials',
				{
					id: 'credential-id',
					name: 'credential-name',
					type: 'oAuth2Api',
					data: rawCredentialsData,
				},
			);

			expect(redactedMessage.status).toBe('Error');
			expect(redactedMessage.message).toBe('Test failed for apiKey se');
		});

		it('hands the routing engine a credentials helper that resolves the posted OAuth2 data, not the stored credential', async () => {
			const posted = { grantType: 'clientCredentials', clientId: 'id', clientSecret: 'posted' };
			const stored = { grantType: 'clientCredentials', clientId: 'id', clientSecret: 'stored' };
			credentialTypes.getByName.mockReturnValue({
				test: { request: { url: 'https://example.test/me' } },
			} as unknown as ICredentialType);
			credentialsHelper.applyDefaultsAndOverwrites.mockImplementation(async (_base, data) => data);
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mock<INodeType>({
					description: { name: 'n8n-nodes-base.noOp', version: 1, properties: [] },
				}),
			);
			const storedGetDecrypted = vi.fn().mockResolvedValue(stored);
			const storedHelper = {
				getDecrypted: storedGetDecrypted,
				getParentTypes: vi.fn().mockReturnValue([]),
			} as unknown as ICredentialsHelper;
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue({
				credentialsHelper: storedHelper,
			} as unknown as IWorkflowExecuteAdditionalData);
			mockRoutingNodeResult({ resolve: [[{ json: {} }]] });

			const result = await credentialsTester.testCredentials('user-id', 'databricksOAuth2Api', {
				id: 'credential-id',
				name: 'Databricks',
				type: 'databricksOAuth2Api',
				data: posted,
			});

			expect(result).toEqual({ status: 'OK', message: 'Connection successful!' });
			const ctx = (RoutingNode as unknown as Mock).mock.calls[0][0] as ExecuteContext;
			await expect(
				ctx.additionalData.credentialsHelper.getDecrypted(
					ctx.additionalData,
					{ id: 'credential-id', name: 'Databricks' },
					'databricksOAuth2Api',
					'internal',
				),
			).resolves.toEqual(posted);
			expect(storedGetDecrypted).not.toHaveBeenCalled();
			// the refresh race check reads raw and must still see the stored token
			await expect(
				ctx.additionalData.credentialsHelper.getDecrypted(
					ctx.additionalData,
					{ id: 'credential-id', name: 'Databricks' },
					'databricksOAuth2Api',
					'internal',
					undefined,
					true,
				),
			).resolves.toEqual(stored);
			expect(storedGetDecrypted).toHaveBeenCalledTimes(1);
			// shared singleton not mutated
			expect(storedHelper.getDecrypted).toBe(storedGetDecrypted);
			// everything else delegates to the real helper
			ctx.additionalData.credentialsHelper.getParentTypes('databricksOAuth2Api');
			expect(storedHelper.getParentTypes).toHaveBeenCalledWith('databricksOAuth2Api');
		});

		it('hands the routing engine a credentials helper that forces the token refresh of an expirable credential', async () => {
			// Otherwise the cached token is sent as-is, and a service that rejects an expired
			// session with a status other than 401 fails a credential that still works.
			const cached = { clientId: 'id', accessToken: 'cached-token' };
			credentialTypes.getByName.mockReturnValue({
				test: { request: { url: 'https://example.test/userinfo' } },
			} as unknown as ICredentialType);
			credentialsHelper.applyDefaultsAndOverwrites.mockImplementation(async (_base, data) => data);
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mock<INodeType>({
					description: { name: 'noOp', version: 1, properties: [] },
				}),
			);
			const storedPreAuthentication = vi.fn().mockResolvedValue({ accessToken: 'fresh-token' });
			const storedHelper = {
				getDecrypted: vi.fn(),
				getParentTypes: vi.fn().mockReturnValue([]),
				preAuthentication: storedPreAuthentication,
			} as unknown as ICredentialsHelper;
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue({
				credentialsHelper: storedHelper,
			} as unknown as IWorkflowExecuteAdditionalData);
			mockRoutingNodeResult({ resolve: [[{ json: {} }]] });

			await credentialsTester.testCredentials('user-id', 'salesforceJwtApi', {
				id: 'credential-id',
				name: 'Salesforce JWT',
				type: 'salesforceJwtApi',
				data: cached,
			});

			const ctx = (RoutingNode as unknown as Mock).mock.calls[0][0] as ExecuteContext;
			const requestHelper = mock<IHttpRequestHelper>();
			const testNode = ctx.getNode();
			// The engine reports the token as not expired before its first request.
			await expect(
				ctx.additionalData.credentialsHelper.preAuthentication(
					requestHelper,
					cached,
					'salesforceJwtApi',
					testNode,
					false,
				),
			).resolves.toEqual({ accessToken: 'fresh-token' });
			expect(storedPreAuthentication).toHaveBeenCalledTimes(1);
			const [helpersUsed, credentialsUsed, typeUsed, nodeUsed, expired] = storedPreAuthentication
				.mock.calls[0] as Parameters<ICredentialsHelper['preAuthentication']>;
			expect([helpersUsed, credentialsUsed, typeUsed, expired]).toEqual([
				requestHelper,
				cached,
				'salesforceJwtApi',
				true,
			]);
			// The helper gets the test node without its credentials, so the minted token is
			// not written to the stored credential; the engine's own node keeps them.
			expect(nodeUsed).toMatchObject({ name: 'Temp-Node', type: 'noOp' });
			expect(nodeUsed.credentials).toBeUndefined();
			expect(testNode.credentials).toEqual({
				salesforceJwtApi: { id: 'credential-id', name: 'Salesforce JWT' },
			});
			// shared singleton not mutated
			expect(storedHelper.preAuthentication).toBe(storedPreAuthentication);
		});

		it('keeps the node type of a request test isolated from a concurrent one', async () => {
			const urls: Record<string, string> = {
				firstApi: 'https://example.test/first',
				secondApi: 'https://example.test/second',
			};
			credentialTypes.getByName.mockImplementation(
				(type) => ({ test: { request: { url: urls[type] } } }) as unknown as ICredentialType,
			);
			credentialsHelper.applyDefaultsAndOverwrites.mockImplementation(async (_base, data) => data);
			nodeTypes.getByNameAndVersion.mockReturnValue(
				mock<INodeType>({
					description: { name: 'n8n-nodes-base.noOp', version: 1, properties: [] },
				}),
			);
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue({
				credentialsHelper: {
					getDecrypted: vi.fn(),
					getParentTypes: vi.fn().mockReturnValue([]),
				} as unknown as ICredentialsHelper,
			} as unknown as IWorkflowExecuteAdditionalData);

			// The first run stays inside the routing engine until the second run has finished.
			let finishFirst!: () => void;
			const firstMayFinish = new Promise<void>((resolve) => {
				finishFirst = resolve;
			});
			(RoutingNode as unknown as Mock)
				.mockImplementationOnce(function () {
					return {
						runNode: vi.fn().mockImplementation(async () => {
							await firstMayFinish;
							return [[{ json: {} }]];
						}),
					};
				})
				.mockImplementationOnce(function () {
					return { runNode: vi.fn().mockResolvedValue([[{ json: {} }]]) };
				});

			const first = credentialsTester.testCredentials('user-id', 'firstApi', {
				id: '1',
				name: 'First',
				type: 'firstApi',
				data: {},
			});
			await vi.waitFor(() => expect(RoutingNode).toHaveBeenCalledTimes(1));

			await expect(
				credentialsTester.testCredentials('user-id', 'secondApi', {
					id: '2',
					name: 'Second',
					type: 'secondApi',
					data: {},
				}),
			).resolves.toEqual({ status: 'OK', message: 'Connection successful!' });

			finishFirst();
			await expect(first).resolves.toEqual({ status: 'OK', message: 'Connection successful!' });

			// Both runs are over. Each engine context must still resolve its own node
			// type copy; with one shared registry the second run deleted the first one's.
			const [firstCtx, secondCtx] = (RoutingNode as unknown as Mock).mock.calls.map(
				(call) => call[0] as ExecuteContext,
			);
			const requestUrl = (ctx: ExecuteContext) =>
				ctx.workflow.nodeTypes.getByNameAndVersion('n8n-nodes-base.noOp', 1).description
					.properties[0].routing?.request?.url;
			expect(requestUrl(firstCtx)).toBe(urls.firstApi);
			expect(requestUrl(secondCtx)).toBe(urls.secondApi);
		});

		describe('request test error reporting', () => {
			const tempNode = mock<INode>({ type: 'n8n-nodes-base.noOp' });

			function wrapped(cause: Error) {
				return new NodeApiError(tempNode, cause as unknown as JsonObject, { httpCode: 'none' });
			}

			async function testFailure(error: Error) {
				mockRoutingNodeResult({ reject: error });
				return await credentialsTester.testCredentials('user-id', 'testApi', {
					id: 'credential-id',
					name: 'Test API Key',
					type: 'testApi',
					data: { apiKey: 'bad-key' },
				});
			}

			beforeEach(() => {
				setupRequestTest();
				credentialTypes.getByName.mockReturnValue(
					mock<ICredentialType>({ test: { request: { url: '/me' }, rules: [] } }),
				);
			});

			it('does not report upstream HTTP response errors via cause.response and keeps the response message', async () => {
				const error = new Error('Request failed', {
					cause: { response: { status: 401, statusText: 'Unauthorized' } },
				});
				const result = await testFailure(error);

				expect(result).toEqual({ status: 'Error', message: 'Unauthorized' });
				expect(errorReporter.error).not.toHaveBeenCalled();
			});

			it.each(['ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED'])(
				'does not report network/DNS/TLS errors via cause.code %s and keeps the error code message',
				async (code) => {
					const error = new Error('Connection failed', { cause: { code } });
					const result = await testFailure(error);

					expect(result).toEqual({ status: 'Error', message: code });
					expect(errorReporter.error).not.toHaveBeenCalled();
				},
			);

			it.each(['ENOTFOUND', 'ECONNREFUSED', 'ETIMEDOUT', 'CERT_HAS_EXPIRED'])(
				'does not report direct network/DNS/TLS error with code %s',
				async (code) => {
					const error = Object.assign(new Error(`Network failure: ${code}`), { code });
					const result = await testFailure(error);

					expect(result).toEqual({ status: 'Error', message: `Network failure: ${code}` });
					expect(errorReporter.error).not.toHaveBeenCalled();
				},
			);

			it.each([
				['httpCode', new NodeApiError(tempNode, { message: 'Forbidden' }, { httpCode: '403' })],
				[
					'context.data.status',
					Object.assign(new Error('Upstream failed'), { context: { data: { status: 502 } } }),
				],
				['response.status', Object.assign(new Error('Forbidden'), { response: { status: 403 } })],
				['direct UserError', new UserError('OAuth credentials not connected')],
				['direct AuthError', new AuthError('Invalid credentials')],
				['direct HttpRequestError', markHttpRequestError(new Error('Network Error'))],
				['wrapped UserError', wrapped(new UserError('OAuth credentials not connected'))],
				['wrapped AuthError', wrapped(new AuthError('Invalid credentials'))],
				['wrapped HttpRequestError', wrapped(markHttpRequestError(new Error('Network Error')))],
			])('returns the message without reporting an expected failure: %s', async (_label, error) => {
				const result = await testFailure(error);

				expect(result).toEqual({ status: 'Error', message: error.message });
				expect(errorReporter.error).not.toHaveBeenCalled();
			});

			it.each([
				['unexpected Error', new Error('Unexpected internal failure')],
				['wrapped TypeError', wrapped(new TypeError('Internal bug'))],
				['httpCode on cause only', new Error('Internal bug', { cause: { httpCode: '403' } })],
				[
					'NodeApiError with null httpCode and no cause response/code',
					new NodeApiError(tempNode, { message: 'Internal bug' }),
				],
				[
					'non-network internal code',
					Object.assign(new Error('Invalid argument type'), { code: 'ERR_INVALID_ARG_TYPE' }),
				],
				['non-string code', Object.assign(new Error('Invalid code'), { code: ['CERT_INVALID'] })],
			])('reports genuine unexpected internal error: %s', async (_label, error) => {
				const result = await testFailure(error);

				expect(result).toEqual({ status: 'Error', message: error.message });
				expect(errorReporter.error).toHaveBeenCalledExactlyOnceWith(error);
			});

			it('reports unexpected internal error carrying a non-network cause.code', async () => {
				const error = new Error('Invalid argument type', {
					cause: { code: 'ERR_INVALID_ARG_TYPE' },
				});
				const result = await testFailure(error);

				expect(result).toEqual({ status: 'Error', message: 'ERR_INVALID_ARG_TYPE' });
				expect(errorReporter.error).toHaveBeenCalledExactlyOnceWith(error);
			});
		});
	});

	describe('probeCredentialAuth', () => {
		const targetUrl = 'https://fal.run/fal-ai/flux/schnell';
		const credentials = () => ({
			id: 'credential-id',
			name: 'fal.ai API Key',
			type: 'httpHeaderAuth',
			data: { name: 'Authorization', value: 'Key abc' },
		});

		function httpError(status: number) {
			const error = new Error(`Request failed with status code ${status}`);
			(error as Error & { cause: unknown }).cause = {
				response: { status, statusText: `HTTP ${status}` },
			};
			return error;
		}

		beforeEach(setupRequestTest);

		it('probes the target URL with the credential applied via the routing engine', async () => {
			mockRoutingNodeResult({ resolve: [[{ json: {} }]] });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
			);

			expect(result.status).toBe('OK');
			// Some services answer 2xx regardless of the credential, so the green
			// verdict states what happened instead of claiming verification.
			expect(result.message).toBe(AUTH_PROBE_ACCEPTED_MESSAGE);
			expect(result.outcome).toBe('accepted');
			const nodeTypeArg = (RoutingNode as unknown as Mock).mock.calls[0][1] as INodeType;
			expect(nodeTypeArg.description.properties[0].routing?.request).toEqual({
				url: targetUrl,
				method: 'GET',
			});
		});

		it("resolves secrets only from the providers of the credential's project", async () => {
			mockRoutingNodeResult({ resolve: [[{ json: {} }]] });
			const seenProviders = captureSecretProvidersSeenOnResolve();

			await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				{
					...credentials(),
					data: { name: 'Authorization', value: '={{ $secrets.otherVault.key }}' },
				},
				targetUrl,
			);

			expect(
				credentialsHelper.limitExternalSecretProvidersToCredentialProject,
			).toHaveBeenCalledWith(expect.anything(), 'credential-id');
			expect(seenProviders).toEqual([new Set(['projectVault'])]);
		});

		it('pins the probe request to the target host', async () => {
			mockRoutingNodeResult({ resolve: [[{ json: {} }]] });

			await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
				{ allowedDomains: 'fal.run' },
			);

			const nodeTypeArg = (RoutingNode as unknown as Mock).mock.calls[0][1] as INodeType;
			expect(nodeTypeArg.description.properties[0].routing?.request).toEqual({
				url: targetUrl,
				method: 'GET',
				allowedDomains: 'fal.run',
			});
		});

		it('fails only on an explicit auth rejection', async () => {
			mockRoutingNodeResult({ reject: httpError(401) });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
			);

			expect(result.status).toBe('Error');
			expect(result.message).toContain('401');
			expect(result.outcome).toBe('rejected');
		});

		it('reports a non-auth error response as unverifiable instead of success', async () => {
			mockRoutingNodeResult({ reject: httpError(405) });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
			);

			expect(result.status).toBe('Error');
			expect(result.message).toContain('405');
			expect(result.message).toContain('could not be verified');
			expect(result.outcome).toBe('unverified');
		});

		it('accepts a declared service-specific status code instead of rejecting on it', async () => {
			mockRoutingNodeResult({ reject: httpError(401) });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
				{ acceptedStatusCodes: [401] },
			);

			expect(result.status).toBe('OK');
			expect(result.outcome).toBe('accepted');
		});

		// The routing engine wraps HTTP failures in NodeApiError: the status is
		// the string `httpCode` (plus context.data.status) — NOT cause.response,
		// which only raw axios errors carry. A wrong Replicate key probed as
		// "inconclusive" in production because the verdict read only the axios
		// shape; these cases pin the real one.
		function nodeApiError(status: number) {
			const node = {
				id: 'temp',
				name: 'Temp-Node',
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			} as INode;
			return new NodeApiError(
				node,
				{ message: `Request failed with status code ${status}` },
				{ httpCode: String(status) },
			);
		}

		it('rejects a NodeApiError-wrapped 401 — the shape the routing engine actually throws', async () => {
			mockRoutingNodeResult({ reject: nodeApiError(401) });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
			);

			expect(result.status).toBe('Error');
			expect(result.message).toContain('401');
			expect(result.outcome).toBe('rejected');
		});

		it('reports a NodeApiError-wrapped non-auth status as unverifiable', async () => {
			mockRoutingNodeResult({ reject: nodeApiError(405) });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
			);

			expect(result.status).toBe('Error');
			expect(result.message).toContain('405');
			expect(result.outcome).toBe('unverified');
		});

		it('accepts a declared code on the NodeApiError shape too', async () => {
			mockRoutingNodeResult({ reject: nodeApiError(401) });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
				{ acceptedStatusCodes: [401] },
			);

			expect(result.status).toBe('OK');
			expect(result.outcome).toBe('accepted');
		});

		it('reports an unreachable service as unverifiable rather than success', async () => {
			const error = new Error('connect ECONNREFUSED');
			(error as Error & { cause: unknown }).cause = { code: 'ECONNREFUSED' };
			mockRoutingNodeResult({ reject: error });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
			);

			expect(result.status).toBe('Error');
			expect(result.message).toContain('Could not reach');
			expect(result.outcome).toBe('unverified');
		});

		it('preserves credential configuration errors', async () => {
			mockRoutingNodeResult({
				reject: new Error('No value set for placeholder {{api_key}}'),
			});

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpTemplatedCustomAuth',
				credentials(),
				targetUrl,
			);

			expect(result).toEqual({
				status: 'Error',
				message: 'No value set for placeholder {{api_key}}',
				outcome: 'unverified',
			});
		});

		it('reports unexpected non-object rejections during auth probe', async () => {
			mockRoutingNodeResult({ reject: 'unexpected primitive failure' });

			const result = await credentialsTester.probeCredentialAuth(
				'user-id',
				'httpHeaderAuth',
				credentials(),
				targetUrl,
			);

			expect(result).toEqual({
				status: 'Error',
				message: 'Could not reach the test URL to verify the credential.',
				outcome: 'unverified',
			});
			expect(errorReporter.error).toHaveBeenCalledExactlyOnceWith('unexpected primitive failure');
		});
	});
});
