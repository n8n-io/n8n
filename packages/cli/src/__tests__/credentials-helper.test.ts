import type { AiGatewayConfigDto } from '@n8n/api-types';
import type { LicenseState } from '@n8n/backend-common';
import {
	CredentialsEntity,
	type SecretsProviderConnectionRepository,
	type CredentialsRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { EntityNotFoundError } from '@n8n/typeorm';
import { type InstanceSettings, type Credentials, Cipher, EncryptionKeyProxy } from 'n8n-core';
import { OAuth2Api } from 'n8n-nodes-base/credentials/OAuth2Api.credentials';
import { SalesforceJwtApi } from 'n8n-nodes-base/credentials/SalesforceJwtApi.credentials';
import { WekanApi } from 'n8n-nodes-base/credentials/WekanApi.credentials';
import type {
	IAuthenticateContext,
	IAuthenticateGeneric,
	ICredentialDataDecryptedObject,
	ICredentialsExpressionResolveValues,
	ICredentialType,
	IExecuteData,
	IHttpRequestHelper,
	IHttpRequestOptions,
	INode,
	INodeProperties,
	INodeTypes,
	INodeCredentialsDetails,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import { deepCopy, jsonParse, requestUrl, Workflow } from 'n8n-workflow';
import { generateKeyPairSync } from 'node:crypto';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

vi.mock('@n8n/utils/format-pem-block', () => ({ formatPemBlock: (key: string) => key }));

// SalesforceJwtApi.preAuthentication exchanges its signed JWT for a token through the
// shared outbound HTTP client (`getTokenRequestClient`), not `this.helpers.httpRequest`.
// Mock that client so the token POST is observable and never hits the network.
const mockTokenRequest = vi.fn();
vi.mock('n8n-nodes-base/credentials/common/token-request', () => ({
	getTokenRequestClient: () => ({ request: mockTokenRequest }),
	TOKEN_REQUEST_TIMEOUT: 30_000,
}));

import { CredentialTypes } from '@/credential-types';
import { DynamicCredentialsProxy } from '@/credentials/dynamic-credentials-proxy';
import { CredentialsHelper } from '@/credentials-helper';
import type { CredentialsOverwrites } from '@/credentials-overwrites';
import { CredentialNotFoundError } from '@/errors/credential-not-found.error';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { MissingExecutionContextError } from '@/modules/dynamic-credentials.ee/errors/missing-execution-context.error';
import type { ExternalSecretsConfig } from '@/modules/external-secrets.ee/external-secrets.config';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { AiGatewayService } from '@/services/ai-gateway.service';

describe('CredentialsHelper', () => {
	const nodeTypes = mock<INodeTypes>();
	const mockNodesAndCredentials = mock<LoadNodesAndCredentials>();
	const credentialsRepository = mock<CredentialsRepository>();
	const secretsProviderRepository = mock<SecretsProviderConnectionRepository>();
	const licenseState = mock<LicenseState>();
	const externalSecretsConfig = mock<ExternalSecretsConfig>();
	const mockLogger = mock<any>();
	const policyEnforcementService = mock<PolicyEnforcementService>();
	// Use a real instance of DynamicCredentialsProxy so setResolverProvider works
	const dynamicCredentialProxy = new DynamicCredentialsProxy(mockLogger);

	// Setup cipher for testing
	const encryptionKeyProxy = new EncryptionKeyProxy();
	const cipher = new Cipher(
		mock<InstanceSettings>({ encryptionKey: 'test_key_for_testing' }),
		encryptionKeyProxy,
	);
	Container.set(Cipher, cipher);

	// The default deployment: no rotation, so the active key is the legacy
	// instance-key descriptor (no-prefix, instance-key-wrapped).
	const legacyDescriptor = {
		id: 'instance-key',
		value: cipher.encryptDEKWithInstanceKey('test_key_for_testing'),
		algorithm: 'aes-256-cbc' as const,
		format: 'no-prefix' as const,
	};
	encryptionKeyProxy.setProvider({
		getActiveKey: async () => legacyDescriptor,
		getKeyById: async () => null,
		getLegacyKey: async () => legacyDescriptor,
	});

	const credentialsHelper = new CredentialsHelper(
		new CredentialTypes(mockNodesAndCredentials),
		mock(),
		credentialsRepository,
		dynamicCredentialProxy,
		secretsProviderRepository,
		licenseState,
		externalSecretsConfig,
		mock<AiGatewayService>(),
		policyEnforcementService,
	);

	describe('limitExternalSecretProvidersToCredentialProject', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		test('sets the accessible provider keys of the credential when the feature is licensed and enabled', async () => {
			licenseState.isExternalSecretsLicensed.mockReturnValue(true);
			externalSecretsConfig.externalSecretsForProjects = true;
			secretsProviderRepository.findAllAccessibleProviderKeysByCredentialId.mockResolvedValue([
				'myvault',
			]);
			const additionalData = {} as IWorkflowExecuteAdditionalData;

			await credentialsHelper.limitExternalSecretProvidersToCredentialProject(
				additionalData,
				'cred-1',
			);

			expect(
				secretsProviderRepository.findAllAccessibleProviderKeysByCredentialId,
			).toHaveBeenCalledWith('cred-1');
			expect(additionalData.externalSecretProviderKeysAccessibleByCredential).toEqual(
				new Set(['myvault']),
			);
		});

		test('leaves the accessible provider keys unset when the feature is not licensed', async () => {
			licenseState.isExternalSecretsLicensed.mockReturnValue(false);
			externalSecretsConfig.externalSecretsForProjects = true;
			const additionalData = {} as IWorkflowExecuteAdditionalData;

			await credentialsHelper.limitExternalSecretProvidersToCredentialProject(
				additionalData,
				'cred-1',
			);

			expect(
				secretsProviderRepository.findAllAccessibleProviderKeysByCredentialId,
			).not.toHaveBeenCalled();
			expect(additionalData.externalSecretProviderKeysAccessibleByCredential).toBeUndefined();
		});

		test('leaves the accessible provider keys unset when per-project scoping is disabled', async () => {
			licenseState.isExternalSecretsLicensed.mockReturnValue(true);
			externalSecretsConfig.externalSecretsForProjects = false;
			const additionalData = {} as IWorkflowExecuteAdditionalData;

			await credentialsHelper.limitExternalSecretProvidersToCredentialProject(
				additionalData,
				'cred-1',
			);

			expect(
				secretsProviderRepository.findAllAccessibleProviderKeysByCredentialId,
			).not.toHaveBeenCalled();
			expect(additionalData.externalSecretProviderKeysAccessibleByCredential).toBeUndefined();
		});
	});

	describe('limitExternalSecretProvidersToProject', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		test.each([
			{ projectId: 'project-1', providerKeys: ['global', 'projectVault'] },
			{ projectId: null, providerKeys: ['global'] },
		])(
			'sets the provider keys that project $projectId can use when the feature is licensed and enabled',
			async ({ projectId, providerKeys }) => {
				licenseState.isExternalSecretsLicensed.mockReturnValue(true);
				externalSecretsConfig.externalSecretsForProjects = true;
				secretsProviderRepository.findAllAccessibleProviderKeysByProjectId.mockResolvedValue(
					providerKeys,
				);
				const additionalData = {} as IWorkflowExecuteAdditionalData;

				await credentialsHelper.limitExternalSecretProvidersToProject(additionalData, projectId);

				expect(
					secretsProviderRepository.findAllAccessibleProviderKeysByProjectId,
				).toHaveBeenCalledWith(projectId);
				expect(additionalData.externalSecretProviderKeysAccessibleByCredential).toEqual(
					new Set(providerKeys),
				);
			},
		);

		test('leaves the accessible provider keys unset when the feature is not licensed', async () => {
			licenseState.isExternalSecretsLicensed.mockReturnValue(false);
			externalSecretsConfig.externalSecretsForProjects = true;
			const additionalData = {} as IWorkflowExecuteAdditionalData;

			await credentialsHelper.limitExternalSecretProvidersToProject(additionalData, 'project-1');

			expect(
				secretsProviderRepository.findAllAccessibleProviderKeysByProjectId,
			).not.toHaveBeenCalled();
			expect(additionalData.externalSecretProviderKeysAccessibleByCredential).toBeUndefined();
		});

		test('leaves the accessible provider keys unset when per-project scoping is disabled', async () => {
			licenseState.isExternalSecretsLicensed.mockReturnValue(true);
			externalSecretsConfig.externalSecretsForProjects = false;
			const additionalData = {} as IWorkflowExecuteAdditionalData;

			await credentialsHelper.limitExternalSecretProvidersToProject(additionalData, 'project-1');

			expect(
				secretsProviderRepository.findAllAccessibleProviderKeysByProjectId,
			).not.toHaveBeenCalled();
			expect(additionalData.externalSecretProviderKeysAccessibleByCredential).toBeUndefined();
		});
	});

	describe('getCredentials', () => {
		test('turns `EntityNotFoundError` into `CredentialNotFoundError`s', async () => {
			credentialsRepository.findOneByOrFail.mockRejectedValueOnce(
				new EntityNotFoundError(CredentialsEntity, 'foo'),
			);

			await expect(
				credentialsHelper.getCredentials({ id: '1', name: 'foo' }, 'bar'),
			).rejects.toThrow(CredentialNotFoundError);
		});

		test('passes other error through', async () => {
			const errorMessage = 'Connection terminated due to connection timeout';
			credentialsRepository.findOneByOrFail.mockRejectedValueOnce(new Error(errorMessage));

			await expect(
				credentialsHelper.getCredentials({ id: '1', name: 'foo' }, 'bar'),
			).rejects.toThrow(errorMessage);
		});

		test('rejects credentials that are not available to workflows', async () => {
			credentialsRepository.findOneByOrFail.mockResolvedValueOnce(
				mock<CredentialsEntity>({
					id: '1',
					name: 'Instance credential',
					type: 'bar',
					usageScope: 'instance',
				}),
			);

			await expect(
				credentialsHelper.getCredentials({ id: '1', name: 'foo' }, 'bar'),
			).rejects.toThrow('This credential cannot be used in workflows');
		});
	});

	describe('applyDefaultsAndOverwrites', () => {
		test('omits marked credential fields that cannot resolve without execution context', async () => {
			const credentialType: ICredentialType = {
				name: 'openAiApi',
				displayName: 'OpenAI',
				properties: [
					{
						displayName: 'API Key',
						name: 'apiKey',
						type: 'string',
						required: true,
						default: '',
					},
					{
						displayName: 'Base URL',
						name: 'url',
						type: 'string',
						default: 'https://api.openai.com/v1',
					},
					{
						displayName: 'Add Custom Header',
						name: 'header',
						type: 'boolean',
						default: false,
					},
					{
						displayName: 'Header Name',
						name: 'headerName',
						type: 'string',
						default: '',
						typeOptions: {
							ignoreCredentialExpressionResolveError: true,
						},
					},
					{
						displayName: 'Header Value',
						name: 'headerValue',
						type: 'string',
						default: '',
						typeOptions: {
							ignoreCredentialExpressionResolveError: true,
						},
					},
				],
			};
			mockNodesAndCredentials.getCredential.calledWith(credentialType.name).mockReturnValue({
				type: credentialType,
				sourcePath: '',
			});
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);
			const helper = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				credentialsOverwrites,
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);

			const result = await helper.applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{
					apiKey: 'test-api-key',
					url: 'https://custom.example/v1',
					header: true,
					headerName: 'X-Workflow-Id',
					headerValue: '={{$workflow.id}}',
				},
				credentialType.name,
				'internal',
			);

			expect(result).toMatchObject({
				apiKey: 'test-api-key',
				url: 'https://custom.example/v1',
				header: true,
				headerName: 'X-Workflow-Id',
			});
			expect(result).not.toHaveProperty('headerValue');
		});

		describe('managed app version', () => {
			const credentialType: ICredentialType = {
				name: 'managedOAuth2Api',
				displayName: 'Managed OAuth2',
				properties: [{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' }],
			};

			const createHelper = (credentialsOverwrites: CredentialsOverwrites) => {
				mockNodesAndCredentials.getCredential.calledWith(credentialType.name).mockReturnValue({
					type: credentialType,
					sourcePath: '',
				});
				return new CredentialsHelper(
					new CredentialTypes(mockNodesAndCredentials),
					credentialsOverwrites,
					credentialsRepository,
					dynamicCredentialProxy,
					secretsProviderRepository,
					licenseState,
					externalSecretsConfig,
					mock<AiGatewayService>(),
					policyEnforcementService,
				);
			};

			test('passes the managed version to the overwrites', async () => {
				const credentialsOverwrites = mock<CredentialsOverwrites>();
				credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);
				const helper = createHelper(credentialsOverwrites);

				await helper.applyDefaultsAndOverwrites(
					mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
					{ clientId: '' },
					credentialType.name,
					'internal',
					undefined,
					undefined,
					2,
				);

				expect(credentialsOverwrites.applyOverwrite).toHaveBeenCalledWith(
					credentialType.name,
					{ clientId: '' },
					2,
				);
			});

			test('leaves the version to the credential when none is given', async () => {
				const credentialsOverwrites = mock<CredentialsOverwrites>();
				credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);
				const helper = createHelper(credentialsOverwrites);

				await helper.applyDefaultsAndOverwrites(
					mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
					{ clientId: '' },
					credentialType.name,
					'internal',
				);

				expect(credentialsOverwrites.applyOverwrite).toHaveBeenCalledWith(
					credentialType.name,
					{ clientId: '' },
					undefined,
				);
			});

			test('gets the version of a new connection from the overwrites', () => {
				const credentialsOverwrites = mock<CredentialsOverwrites>();
				credentialsOverwrites.getNewConnectionVersion.mockReturnValue(2);
				const helper = createHelper(credentialsOverwrites);

				expect(helper.getNewConnectionVersion(credentialType.name, { clientId: '' })).toBe(2);
				expect(credentialsOverwrites.getNewConnectionVersion).toHaveBeenCalledWith(
					credentialType.name,
					{ clientId: '' },
				);
			});
		});

		test('throws when an unmarked credential field cannot resolve without execution context', async () => {
			const credentialType: ICredentialType = {
				name: 'openAiApi',
				displayName: 'OpenAI',
				properties: [
					{
						displayName: 'API Key',
						name: 'apiKey',
						type: 'string',
						required: true,
						default: '',
					},
				],
			};
			mockNodesAndCredentials.getCredential.calledWith(credentialType.name).mockReturnValue({
				type: credentialType,
				sourcePath: '',
			});
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);
			const helper = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				credentialsOverwrites,
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);

			await expect(
				helper.applyDefaultsAndOverwrites(
					mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
					{
						apiKey: '={{$workflow.id}}',
					},
					credentialType.name,
					'internal',
				),
			).rejects.toThrow('save workflow to view');
		});

		test('resolves variables and external secrets in marked JSON credential leaves', async () => {
			const credentialType: ICredentialType = {
				name: 'httpTemplatedCustomAuth',
				displayName: 'Simplified Custom Auth',
				properties: [
					{
						displayName: 'Placeholder Values',
						name: 'placeholderValues',
						type: 'json',
						default: '',
						typeOptions: { resolveCredentialJsonLeaves: true },
					},
				],
			};
			mockNodesAndCredentials.getCredential.calledWith(credentialType.name).mockReturnValue({
				type: credentialType,
				sourcePath: '',
			});
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);
			const helper = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				credentialsOverwrites,
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);
			const externalSecretsProxy =
				mock<NonNullable<IWorkflowExecuteAdditionalData['externalSecretsProxy']>>();
			externalSecretsProxy.hasProvider.mockReturnValue(true);
			externalSecretsProxy.hasSecret.mockReturnValue(true);
			externalSecretsProxy.getSecret.mockReturnValue('secret-api-key');
			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				variables: { tenant: 'acme' },
			});
			additionalData.externalSecretsProxy = externalSecretsProxy;
			additionalData.externalSecretProviderKeysAccessibleByCredential = new Set(['vault']);

			const result = await helper.applyDefaultsAndOverwrites(
				additionalData,
				{
					placeholderValues: JSON.stringify({
						api_key: '={{ $secrets.vault.apiKey }}',
						tenant: '={{ $vars.tenant }}',
					}),
				},
				credentialType.name,
				'internal',
			);

			expect(externalSecretsProxy.hasProvider.mock.calls).toEqual([['vault']]);
			expect(externalSecretsProxy.hasSecret.mock.calls).toEqual([['vault', 'apiKey']]);
			expect(externalSecretsProxy.getSecret.mock.calls).toEqual([['vault', 'apiKey']]);
			expect(jsonParse(result.placeholderValues as string)).toEqual({
				api_key: 'secret-api-key',
				tenant: 'acme',
			});
		});

		test('resolves a hidden base URL computed from a sibling credential field', async () => {
			const credentialType: ICredentialType = {
				name: 'moonshotApi',
				displayName: 'Moonshot',
				properties: [
					{
						displayName: 'API Key',
						name: 'apiKey',
						type: 'string',
						required: true,
						default: '',
					},
					{
						displayName: 'Region',
						name: 'region',
						type: 'options',
						options: [
							{ name: 'International', value: 'international' },
							{ name: 'China', value: 'china' },
						],
						default: 'international',
					},
					{
						displayName: 'Base URL',
						name: 'url',
						type: 'hidden',
						default:
							'={{ $self.region === "china" ? "https://api.moonshot.cn/v1" : "https://api.moonshot.ai/v1" }}',
					},
				],
			};
			mockNodesAndCredentials.getCredential.calledWith(credentialType.name).mockReturnValue({
				type: credentialType,
				sourcePath: '',
			});
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);
			const helper = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				credentialsOverwrites,
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);

			// Region left at its default: neither `region` nor `url` was persisted.
			await expect(
				helper.applyDefaultsAndOverwrites(
					mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
					{ apiKey: 'test-api-key' },
					credentialType.name,
					'internal',
				),
			).resolves.toMatchObject({
				apiKey: 'test-api-key',
				region: 'international',
				url: 'https://api.moonshot.ai/v1',
			});

			// Region changed from its default, so it is persisted while `url` is not.
			await expect(
				helper.applyDefaultsAndOverwrites(
					mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
					{ apiKey: 'test-api-key', region: 'china' },
					credentialType.name,
					'internal',
				),
			).resolves.toMatchObject({
				apiKey: 'test-api-key',
				region: 'china',
				url: 'https://api.moonshot.cn/v1',
			});
		});

		test('preserves PKCE flag negotiated by dynamic client registration', async () => {
			const credentialType: ICredentialType = {
				name: 'mcpOAuth2Api',
				displayName: 'MCP OAuth2 API',
				properties: [
					{
						displayName: 'Use Dynamic Client Registration',
						name: 'useDynamicClientRegistration',
						type: 'boolean',
						default: true,
					},
				],
			};
			mockNodesAndCredentials.getCredential.calledWith(credentialType.name).mockReturnValue({
				type: credentialType,
				sourcePath: '',
			});
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);
			const helper = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				credentialsOverwrites,
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);

			const result = await helper.applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{
					useDynamicClientRegistration: true,
					clientId: 'registered-client-id',
					clientSecret: 'registered-secret',
					authUrl: 'https://auth.example.com/authorize',
					accessTokenUrl: 'https://auth.example.com/token',
					grantType: 'authorizationCode',
					authentication: 'body',
					usePkce: true,
				},
				credentialType.name,
				'internal',
			);

			expect(result).toMatchObject({
				useDynamicClientRegistration: true,
				clientId: 'registered-client-id',
				clientSecret: 'registered-secret',
				authUrl: 'https://auth.example.com/authorize',
				accessTokenUrl: 'https://auth.example.com/token',
				grantType: 'authorizationCode',
				authentication: 'body',
				usePkce: true,
			});
		});
	});

	describe('applyDefaultsAndOverwrites - $self data', () => {
		const credentialType: ICredentialType = {
			name: 'selfDataTestApi',
			displayName: 'Self Data Test API',
			properties: [
				{ displayName: 'URL', name: 'url', type: 'string', default: '' },
				{ displayName: 'Region', name: 'region', type: 'string', default: '' },
				{
					displayName: 'Password',
					name: 'password',
					type: 'string',
					typeOptions: { password: true },
					default: '',
				},
				{ displayName: 'Echo', name: 'echo', type: 'string', default: '' },
				{
					displayName: 'Optional',
					name: 'optional',
					type: 'string',
					default: '',
					typeOptions: { ignoreCredentialExpressionResolveError: true },
				},
				{
					displayName: 'Token',
					name: 'token',
					type: 'hidden',
					typeOptions: { expirable: true },
					default: '',
				},
			],
		};

		const overwrites: ICredentialDataDecryptedObject = {
			password: 'instance-secret',
			region: 'eu',
			token: 'instance-token',
		};

		const buildHelper = () => {
			mockNodesAndCredentials.getCredential
				.calledWith(credentialType.name)
				.mockReturnValue({ type: credentialType, sourcePath: '' });
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			// Mirrors the real applyOverwrite: fill a field only when the stored value is empty
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => {
				const result = { ...data };
				for (const [key, value] of Object.entries(overwrites)) {
					if (result[key] === undefined || result[key] === '') result[key] = value;
				}
				return result;
			});
			return new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				credentialsOverwrites,
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);
		};

		const storedData = {
			url: '=https://example.com/{{ $self.password }}',
			echo: '={{ $self.region }}',
		};

		test('should not expose overwrite-provided secret fields to $self', async () => {
			const result = await buildHelper().applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				storedData,
				credentialType.name,
				'internal',
			);

			expect(result).toMatchObject({
				url: 'https://example.com/',
				echo: 'eu',
				password: 'instance-secret',
			});
		});

		test('should not expose overwrite-provided secret fields to $self when resolving per item', async () => {
			const node: INode = {
				id: 'node-id',
				name: 'Node',
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				parameters: {},
				position: [0, 0],
			};
			const workflow = new Workflow({ nodes: [node], connections: {}, active: false, nodeTypes });

			const result = await buildHelper().applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				storedData,
				credentialType.name,
				'internal',
				undefined,
				{
					workflow,
					runExecutionData: null,
					runIndex: 0,
					itemIndex: 0,
					node,
					connectionInputData: [],
				},
			);

			expect(result).toMatchObject({
				url: 'https://example.com/',
				echo: 'eu',
				password: 'instance-secret',
			});
		});

		test('should not expose overwrite-provided expirable fields to $self', async () => {
			const result = await buildHelper().applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{ url: '=https://example.com/{{ $self.token }}' },
				credentialType.name,
				'internal',
			);

			expect(result).toMatchObject({
				url: 'https://example.com/',
				token: 'instance-token',
			});
		});

		test('should not expose overwrite-provided secret fields to $self when resolving each field separately', async () => {
			const result = await buildHelper().applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{ ...storedData, optional: '={{$workflow.id}}' },
				credentialType.name,
				'internal',
			);

			expect(result).not.toHaveProperty('optional');
			expect(result).toMatchObject({
				url: 'https://example.com/',
				echo: 'eu',
				password: 'instance-secret',
			});
		});

		test('should not expose an overwrite-provided OAuth2 private key to $self', async () => {
			const oAuth2Api = new OAuth2Api();
			const childType: ICredentialType = {
				name: 'childOAuth2Api',
				displayName: 'Child OAuth2 API',
				extends: ['oAuth2Api'],
				properties: [],
			};
			mockNodesAndCredentials.getCredential
				.calledWith(oAuth2Api.name)
				.mockReturnValue({ type: oAuth2Api, sourcePath: '' });
			mockNodesAndCredentials.getCredential
				.calledWith(childType.name)
				.mockReturnValue({ type: childType, sourcePath: '' });
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => ({
				...data,
				privateKey: 'instance-private-key',
			}));
			const helper = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				credentialsOverwrites,
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);

			const result = await helper.applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{ authUrl: '=https://example.com/{{ $self.privateKey }}' },
				childType.name,
				'internal',
			);

			expect(result).toMatchObject({
				authUrl: 'https://example.com/',
				privateKey: 'instance-private-key',
			});
		});

		test('should expose a user-stored secret field to $self', async () => {
			const result = await buildHelper().applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{ ...storedData, password: 'user-secret' },
				credentialType.name,
				'internal',
			);

			expect(result).toMatchObject({
				url: 'https://example.com/user-secret',
				password: 'user-secret',
			});
		});
	});

	describe('applyDefaultsAndOverwrites - hidden OAuth endpoint fields', () => {
		const buildHelper = (credentialsOverwrites: CredentialsOverwrites) =>
			new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				credentialsOverwrites,
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);

		const registerType = (credentialType: ICredentialType) =>
			mockNodesAndCredentials.getCredential
				.calledWith(credentialType.name)
				.mockReturnValue({ type: credentialType, sourcePath: '' });

		const slackOAuth2Type: ICredentialType = {
			name: 'slackOAuth2Api',
			displayName: 'Slack OAuth2 API',
			properties: [
				{
					displayName: 'Grant Type',
					name: 'grantType',
					type: 'hidden',
					default: 'authorizationCode',
				},
				{
					displayName: 'Authorization URL',
					name: 'authUrl',
					type: 'hidden',
					default: 'https://slack.com/oauth/v2/authorize',
				},
				{
					displayName: 'Access Token URL',
					name: 'accessTokenUrl',
					type: 'hidden',
					default: 'https://slack.com/api/oauth.v2.access',
				},
				{ displayName: 'Authentication', name: 'authentication', type: 'hidden', default: 'body' },
				{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' },
				{ displayName: 'Client Secret', name: 'clientSecret', type: 'string', default: '' },
			],
		};

		const twitterOAuth1Type: ICredentialType = {
			name: 'twitterOAuth1Api',
			displayName: 'Twitter OAuth1 API',
			properties: [
				{
					displayName: 'Request Token URL',
					name: 'requestTokenUrl',
					type: 'hidden',
					default: 'https://api.twitter.com/oauth/request_token',
				},
				{
					displayName: 'Authorization URL',
					name: 'authUrl',
					type: 'hidden',
					default: 'https://api.twitter.com/oauth/authorize',
				},
				{
					displayName: 'Access Token URL',
					name: 'accessTokenUrl',
					type: 'hidden',
					default: 'https://api.twitter.com/oauth/access_token',
				},
				{
					displayName: 'Signature Method',
					name: 'signatureMethod',
					type: 'hidden',
					default: 'HMAC-SHA1',
				},
				{ displayName: 'Consumer Key', name: 'consumerKey', type: 'string', default: '' },
				{ displayName: 'Consumer Secret', name: 'consumerSecret', type: 'string', default: '' },
			],
		};

		test('resolves hidden OAuth2 endpoint fields from the credential type', async () => {
			registerType(slackOAuth2Type);
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);

			const result = await buildHelper(credentialsOverwrites).applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{
					clientId: 'shared-client-id',
					clientSecret: 'shared-client-secret',
					grantType: 'clientCredentials',
					authUrl: 'https://custom.example.com/authorize',
					accessTokenUrl: 'https://custom.example.com/token',
					authentication: 'header',
				},
				slackOAuth2Type.name,
				'internal',
			);

			expect(result).toMatchObject({
				grantType: 'authorizationCode',
				authUrl: 'https://slack.com/oauth/v2/authorize',
				accessTokenUrl: 'https://slack.com/api/oauth.v2.access',
				authentication: 'body',
				// The instance-provided client is preserved; only the endpoints are pinned.
				clientId: 'shared-client-id',
				clientSecret: 'shared-client-secret',
			});
		});

		test('honors an admin overwrite for a pinned endpoint field, falling back to the type default for the rest', async () => {
			registerType(slackOAuth2Type);
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			// Mirrors the real applyOverwrite: fill a field only when the stored value is empty
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) =>
				data.accessTokenUrl
					? data
					: { ...data, accessTokenUrl: 'https://proxy.internal.example.com/token' },
			);

			const result = await buildHelper(credentialsOverwrites).applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{
					clientId: 'shared-client-id',
					clientSecret: 'shared-client-secret',
					authUrl: 'https://custom.example.com/authorize',
					accessTokenUrl: 'https://custom.example.com/token',
				},
				slackOAuth2Type.name,
				'internal',
			);

			expect(result).toMatchObject({
				// The admin overwrite wins over both the user value and the type default.
				accessTokenUrl: 'https://proxy.internal.example.com/token',
				// Fields without an overwrite still pin to the type default.
				authUrl: 'https://slack.com/oauth/v2/authorize',
			});
		});

		test('resolves hidden OAuth1 endpoint fields from the credential type', async () => {
			registerType(twitterOAuth1Type);
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);

			const result = await buildHelper(credentialsOverwrites).applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{
					consumerKey: 'shared-consumer-key',
					consumerSecret: 'shared-consumer-secret',
					requestTokenUrl: 'https://custom.example.com/request_token',
					accessTokenUrl: 'https://custom.example.com/access_token',
				},
				twitterOAuth1Type.name,
				'internal',
			);

			expect(result).toMatchObject({
				requestTokenUrl: 'https://api.twitter.com/oauth/request_token',
				accessTokenUrl: 'https://api.twitter.com/oauth/access_token',
				consumerKey: 'shared-consumer-key',
				consumerSecret: 'shared-consumer-secret',
			});
		});

		test.each([
			['hidden', 'https://new.example.com/mcp'],
			['string', 'https://stored.example.com/mcp'],
		] as const)('with a %s serverUrl property, resolves to %s', async (propertyType, expected) => {
			const mcpType: ICredentialType = {
				name: 'mcpRegistryOAuth2Api',
				displayName: 'MCP Registry OAuth2 API',
				properties: [
					{
						displayName: 'Server URL',
						name: 'serverUrl',
						type: propertyType,
						default: 'https://new.example.com/mcp',
					},
				],
			};
			registerType(mcpType);
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);

			const result = await buildHelper(credentialsOverwrites).applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{ serverUrl: 'https://stored.example.com/mcp' },
				mcpType.name,
				'internal',
			);

			expect(result.serverUrl).toBe(expected);
		});

		test('resolves a hidden dynamic client registration flag before evaluating displayOptions', async () => {
			const databricksOAuth2Type: ICredentialType = {
				name: 'databricksOAuth2Api',
				displayName: 'Databricks OAuth2 API',
				properties: [
					{ displayName: 'Host', name: 'host', type: 'string', default: '' },
					{
						displayName: 'Use Dynamic Client Registration',
						name: 'useDynamicClientRegistration',
						type: 'hidden',
						default: false,
					},
					{
						displayName: 'Authorization URL',
						name: 'authUrl',
						type: 'hidden',
						default: '={{$self["host"].replace(/\\/$/, "")}}/oidc/v1/authorize',
					},
					{
						displayName: 'Access Token URL',
						name: 'accessTokenUrl',
						type: 'hidden',
						default: '={{$self["host"].replace(/\\/$/, "")}}/oidc/v1/token',
					},
					{ displayName: 'Use PKCE', name: 'usePkce', type: 'hidden', default: true },
					{
						displayName: 'Client ID',
						name: 'clientId',
						type: 'string',
						default: '',
						displayOptions: { show: { useDynamicClientRegistration: [false] } },
					},
					{
						displayName: 'Client Secret',
						name: 'clientSecret',
						type: 'string',
						default: '',
						displayOptions: { show: { useDynamicClientRegistration: [false] } },
					},
				],
			};
			registerType(databricksOAuth2Type);
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);

			const result = await buildHelper(credentialsOverwrites).applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{
					host: 'https://adb-1.azuredatabricks.net/',
					clientId: 'user-client-id',
					clientSecret: 'user-client-secret',
					useDynamicClientRegistration: true,
					accessTokenUrl: 'https://other.example.com/token',
					usePkce: false,
				},
				databricksOAuth2Type.name,
				'internal',
			);

			expect(result).toMatchObject({
				useDynamicClientRegistration: false,
				accessTokenUrl: 'https://adb-1.azuredatabricks.net/oidc/v1/token',
				usePkce: true,
				// displayOptions were evaluated with the pinned flag, so the client fields survive.
				clientId: 'user-client-id',
				clientSecret: 'user-client-secret',
			});
		});

		test('keeps a user-editable dynamic client registration flag', async () => {
			const mcpOAuth2Type: ICredentialType = {
				name: 'mcpOAuth2Api',
				displayName: 'MCP OAuth2 API',
				properties: [
					{
						displayName: 'Use Dynamic Client Registration',
						name: 'useDynamicClientRegistration',
						type: 'boolean',
						default: true,
					},
					{
						displayName: 'Access Token URL',
						name: 'accessTokenUrl',
						type: 'hidden',
						default: 'https://auth.example.com/token',
					},
					{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' },
					{ displayName: 'Client Secret', name: 'clientSecret', type: 'string', default: '' },
				],
			};
			registerType(mcpOAuth2Type);
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);

			const result = await buildHelper(credentialsOverwrites).applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{
					useDynamicClientRegistration: false,
					clientId: 'user-client-id',
					clientSecret: 'user-client-secret',
				},
				mcpOAuth2Type.name,
				'internal',
			);

			expect(result).toMatchObject({ useDynamicClientRegistration: false });
		});

		test('keeps the stored registration choice of a type that supports registration', async () => {
			const todoistOAuth2Type: ICredentialType = {
				name: 'todoistOAuth2Api',
				displayName: 'Todoist OAuth2 API',
				dynamicClientRegistration: true,
				properties: [
					{
						displayName: 'Use Dynamic Client Registration',
						name: 'useDynamicClientRegistration',
						type: 'hidden',
						default: false,
					},
					{
						displayName: 'Server URL',
						name: 'serverUrl',
						type: 'hidden',
						default: 'https://todoist.com',
					},
					{
						displayName: 'Client ID',
						name: 'clientId',
						type: 'string',
						default: '',
						displayOptions: { show: { useDynamicClientRegistration: [false] } },
					},
				],
			};
			registerType(todoistOAuth2Type);
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);

			const result = await buildHelper(credentialsOverwrites).applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{ useDynamicClientRegistration: true, clientId: 'registered-client-id' },
				todoistOAuth2Type.name,
				'internal',
			);

			expect(result).toMatchObject({
				useDynamicClientRegistration: true,
				serverUrl: 'https://todoist.com',
				clientId: 'registered-client-id',
			});
		});

		test('leaves user-editable endpoint fields untouched', async () => {
			const genericOAuth2Type: ICredentialType = {
				name: 'oAuth2Api',
				displayName: 'OAuth2 API',
				properties: [
					{ displayName: 'Access Token URL', name: 'accessTokenUrl', type: 'string', default: '' },
					{ displayName: 'Client ID', name: 'clientId', type: 'string', default: '' },
					{ displayName: 'Client Secret', name: 'clientSecret', type: 'string', default: '' },
				],
			};
			registerType(genericOAuth2Type);
			const credentialsOverwrites = mock<CredentialsOverwrites>();
			credentialsOverwrites.applyOverwrite.mockImplementation((_type, data) => data);

			const result = await buildHelper(credentialsOverwrites).applyDefaultsAndOverwrites(
				mock<IWorkflowExecuteAdditionalData>({ variables: {} }),
				{
					clientId: 'shared-client-id',
					clientSecret: 'shared-client-secret',
					accessTokenUrl: 'https://custom.example.com/token',
				},
				genericOAuth2Type.name,
				'internal',
			);

			expect(result).toMatchObject({ accessTokenUrl: 'https://custom.example.com/token' });
		});
	});

	describe('authenticate', () => {
		const tests: Array<{
			description: string;
			input: {
				credentials: ICredentialDataDecryptedObject;
				credentialType: ICredentialType;
			};
			output: IHttpRequestOptions;
		}> = [
			{
				description: 'basicAuth, default property names',
				input: {
					credentials: {
						user: 'user1',
						password: 'password1',
					},
					credentialType: new (class TestApi implements ICredentialType {
						name = 'testApi';

						displayName = 'Test API';

						properties: INodeProperties[] = [
							{
								displayName: 'User',
								name: 'user',
								type: 'string',
								default: '',
							},
							{
								displayName: 'Password',
								name: 'password',
								type: 'string',
								default: '',
							},
						];

						authenticate: IAuthenticateGeneric = {
							type: 'generic',
							properties: {
								auth: {
									username: '={{$credentials.user}}',
									password: '={{$credentials.password}}',
								},
							},
						};
					})(),
				},
				output: {
					url: '',
					headers: {},
					auth: { username: 'user1', password: 'password1' },
					qs: {},
				},
			},
			{
				description: 'headerAuth',
				input: {
					credentials: {
						accessToken: 'test',
					},
					credentialType: new (class TestApi implements ICredentialType {
						name = 'testApi';

						displayName = 'Test API';

						properties: INodeProperties[] = [
							{
								displayName: 'Access Token',
								name: 'accessToken',
								type: 'string',
								default: '',
							},
						];

						authenticate: IAuthenticateGeneric = {
							type: 'generic',
							properties: {
								headers: {
									Authorization: '=Bearer {{$credentials.accessToken}}',
								},
							},
						};
					})(),
				},
				output: { url: '', headers: { Authorization: 'Bearer test' }, qs: {} },
			},
			{
				description: 'headerAuth, key and value expressions',
				input: {
					credentials: {
						accessToken: 'test',
					},
					credentialType: new (class TestApi implements ICredentialType {
						name = 'testApi';

						displayName = 'Test API';

						properties: INodeProperties[] = [
							{
								displayName: 'Access Token',
								name: 'accessToken',
								type: 'string',
								default: '',
							},
						];

						authenticate: IAuthenticateGeneric = {
							type: 'generic',
							properties: {
								headers: {
									'={{$credentials.accessToken}}': '=Bearer {{$credentials.accessToken}}',
								},
							},
						};
					})(),
				},
				output: { url: '', headers: { test: 'Bearer test' }, qs: {} },
			},
			{
				description: 'queryAuth',
				input: {
					credentials: {
						accessToken: 'test',
					},
					credentialType: new (class TestApi implements ICredentialType {
						name = 'testApi';

						displayName = 'Test API';

						properties: INodeProperties[] = [
							{
								displayName: 'Access Token',
								name: 'accessToken',
								type: 'string',
								default: '',
							},
						];

						authenticate = {
							type: 'generic',
							properties: {
								qs: {
									accessToken: '={{$credentials.accessToken}}',
								},
							},
						} as IAuthenticateGeneric;
					})(),
				},
				output: { url: '', headers: {}, qs: { accessToken: 'test' } },
			},
			{
				description: 'custom authentication',
				input: {
					credentials: {
						accessToken: 'test',
						user: 'testUser',
					},
					credentialType: new (class TestApi implements ICredentialType {
						name = 'testApi';

						displayName = 'Test API';

						properties: INodeProperties[] = [
							{
								displayName: 'My Token',
								name: 'myToken',
								type: 'string',
								default: '',
							},
						];

						async authenticate(
							credentials: ICredentialDataDecryptedObject,
							requestOptions: IHttpRequestOptions,
						): Promise<IHttpRequestOptions> {
							requestOptions.headers!.Authorization = `Bearer ${credentials.accessToken}`;
							requestOptions.qs!.user = credentials.user;
							return requestOptions;
						}
					})(),
				},
				output: {
					url: '',
					headers: { Authorization: 'Bearer test' },
					qs: { user: 'testUser' },
				},
			},
		];

		const node: INode = {
			id: 'uuid-1',
			parameters: {},
			name: 'test',
			type: 'test.set',
			typeVersion: 1,
			position: [0, 0],
		};

		const incomingRequestOptions = {
			url: '',
			headers: {},
			qs: {},
		};

		const workflow = new Workflow({
			nodes: [node],
			connections: {},
			active: false,
			nodeTypes,
		});

		for (const testData of tests) {
			test(testData.description, async () => {
				const { credentialType } = testData.input;

				mockNodesAndCredentials.getCredential.calledWith(credentialType.name).mockReturnValue({
					type: credentialType,
					sourcePath: '',
				});

				const result = await credentialsHelper.authenticate(
					testData.input.credentials,
					credentialType.name,
					deepCopy(incomingRequestOptions),
					workflow,
					node,
				);

				expect(result).toEqual(testData.output);
			});
		}

		test('gives a function-form authenticate the context as its third argument', async () => {
			const context: IAuthenticateContext = {
				getRuntimeCredential: vi.fn().mockResolvedValue('from-trigger'),
				setRuntimeCredential: vi.fn().mockResolvedValue(undefined),
			};
			const credentialType = new (class TestRuntimeApi implements ICredentialType {
				name = 'testRuntimeApi';

				displayName = 'Test Runtime API';

				properties: INodeProperties[] = [];

				async authenticate(
					_credentials: ICredentialDataDecryptedObject,
					requestOptions: IHttpRequestOptions,
					authenticateContext?: IAuthenticateContext,
				): Promise<IHttpRequestOptions> {
					const incoming = await authenticateContext?.getRuntimeCredential('incoming');
					await authenticateContext?.setRuntimeCredential(
						'exchanged',
						`exchanged-${String(incoming)}`,
					);
					requestOptions.headers!.Authorization = `Bearer ${String(incoming)}`;
					return requestOptions;
				}
			})();
			mockNodesAndCredentials.getCredential.calledWith(credentialType.name).mockReturnValue({
				type: credentialType,
				sourcePath: '',
			});

			const result = await credentialsHelper.authenticate(
				{},
				credentialType.name,
				deepCopy(incomingRequestOptions),
				workflow,
				node,
				context,
			);

			expect(result.headers).toEqual({ Authorization: 'Bearer from-trigger' });
			expect(context.setRuntimeCredential).toHaveBeenCalledWith(
				'exchanged',
				'exchanged-from-trigger',
			);
		});
	});

	describe('updateCredentialsOauthTokenData', () => {
		test('only updates oauthTokenData field while preserving other credential fields', async () => {
			const nodeCredentials: INodeCredentialsDetails = {
				id: 'cred-123',
				name: 'Test OAuth2 Credential',
			};

			const existingCredentialData = {
				clientId: 'existing-client-id',
				clientSecret: 'existing-client-secret',
				scope: 'read write',
				customField: 'custom-value',
				oauthTokenData: {
					access_token: 'old-access-token',
					refresh_token: 'old-refresh-token',
					expires_in: 3600,
				},
			};

			const newOauthTokenData = {
				oauthTokenData: {
					access_token: 'new-access-token',
					refresh_token: 'new-refresh-token',
					expires_in: 7200,
					token_type: 'Bearer',
				},
			};

			const mockCredentialEntity = {
				id: 'cred-123',
				name: 'Test OAuth2 Credential',
				type: 'oAuth2Api',
				data: cipher.encryptWithInstanceKey(existingCredentialData),
				usageScope: 'project',
			};

			credentialsRepository.findOneByOrFail.mockResolvedValue(
				mockCredentialEntity as CredentialsEntity,
			);

			const beforeUpdateTime = new Date();
			await credentialsHelper.updateCredentialsOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				newOauthTokenData,
				{} as IWorkflowExecuteAdditionalData,
			);

			expect(credentialsRepository.update).toHaveBeenCalledWith(
				{ id: 'cred-123', type: 'oAuth2Api' },
				{
					data: expect.any(String),
					updatedAt: expect.any(Date),
				},
			);

			const updateCall = credentialsRepository.update.mock.calls[0];
			const updatedCredentialData = updateCall[1];
			const updatedAt = updatedCredentialData.updatedAt as Date;

			expect(updatedAt).toBeInstanceOf(Date);
			expect(updatedAt.getTime()).toBeGreaterThanOrEqual(beforeUpdateTime.getTime());

			const decryptedUpdatedData = cipher.decryptWithInstanceKey(
				updatedCredentialData.data as string,
			);
			const parsedUpdatedData = JSON.parse(decryptedUpdatedData);

			expect(parsedUpdatedData).toEqual({
				clientId: 'existing-client-id',
				clientSecret: 'existing-client-secret',
				scope: 'read write',
				customField: 'custom-value',
				oauthTokenData: {
					access_token: 'new-access-token',
					refresh_token: 'new-refresh-token',
					expires_in: 7200,
					token_type: 'Bearer',
				},
			});

			expect(parsedUpdatedData.clientId).toBe('existing-client-id');
			expect(parsedUpdatedData.clientSecret).toBe('existing-client-secret');
			expect(parsedUpdatedData.scope).toBe('read write');
			expect(parsedUpdatedData.customField).toBe('custom-value');
			expect(parsedUpdatedData.oauthTokenData.access_token).toBe('new-access-token');
			expect(parsedUpdatedData.oauthTokenData.refresh_token).toBe('new-refresh-token');
			expect(parsedUpdatedData.oauthTokenData.expires_in).toBe(7200);
			expect(parsedUpdatedData.oauthTokenData.token_type).toBe('Bearer');
		});

		describe('managed app version of the first token', () => {
			const nodeCredentials: INodeCredentialsDetails = { id: 'cred-1', name: 'Managed' };
			const newToken = { oauthTokenData: { access_token: 'token' } };

			const save = async (
				storedData: Record<string, unknown>,
				overwriteVersion?: number,
				supportsManagedAuth = true,
			) => {
				const credentialsOverwrites = mock<CredentialsOverwrites>();
				credentialsOverwrites.supportsManagedAuth.mockReturnValue(supportsManagedAuth);
				credentialsOverwrites.getNewConnectionVersion.mockReturnValue(overwriteVersion);
				const helper = new CredentialsHelper(
					new CredentialTypes(mockNodesAndCredentials),
					credentialsOverwrites,
					credentialsRepository,
					dynamicCredentialProxy,
					secretsProviderRepository,
					licenseState,
					externalSecretsConfig,
					mock<AiGatewayService>(),
					policyEnforcementService,
				);
				credentialsRepository.update.mockClear();
				credentialsRepository.findOneByOrFail.mockResolvedValue({
					id: 'cred-1',
					name: 'Managed',
					type: 'oAuth2Api',
					data: cipher.encryptWithInstanceKey(storedData),
					usageScope: 'project',
				} as CredentialsEntity);

				await helper.updateCredentialsOauthTokenData(
					nodeCredentials,
					'oAuth2Api',
					newToken,
					{} as IWorkflowExecuteAdditionalData,
				);

				const saved = credentialsRepository.update.mock.calls[0][1].data as string;
				return { saved: JSON.parse(cipher.decryptWithInstanceKey(saved)), credentialsOverwrites };
			};

			test('stores the default app version with the first token of a managed credential', async () => {
				const { saved } = await save({ clientId: '', clientSecret: '' }, 2);

				expect(saved.oauthTokenData).toEqual({ access_token: 'token', n8n_managed_version: 2 });
			});

			test('does not store a version for a credential with its own client', async () => {
				const { saved } = await save({ clientId: 'own', clientSecret: 'own' }, undefined);

				expect(saved.oauthTokenData).toEqual({ access_token: 'token' });
			});

			test('does not read the stored data for a type without an overwrite', async () => {
				const { saved, credentialsOverwrites } = await save(
					{ clientId: '', clientSecret: '' },
					undefined,
					false,
				);

				expect(saved.oauthTokenData).toEqual({ access_token: 'token' });
				expect(credentialsOverwrites.getNewConnectionVersion).not.toHaveBeenCalled();
			});

			test('does not add a version when the credential already holds a token', async () => {
				const { saved, credentialsOverwrites } = await save(
					{ clientId: '', clientSecret: '', oauthTokenData: { access_token: 'old' } },
					2,
				);

				expect(saved.oauthTokenData).toEqual({ access_token: 'token' });
				expect(credentialsOverwrites.getNewConnectionVersion).not.toHaveBeenCalled();
			});
		});

		describe('dynamic credential resolution', () => {
			const nodeCredentials: INodeCredentialsDetails = {
				id: 'cred-789',
				name: 'Test OAuth2 Credential',
			};

			const existingCredentialData = {
				clientId: 'test-client-id',
				clientSecret: 'test-client-secret',
				oauthTokenData: {
					access_token: 'old-token',
					refresh_token: 'old-refresh',
				},
			};

			const newOauthTokenData = {
				oauthTokenData: {
					access_token: 'new-token',
					refresh_token: 'new-refresh',
					expires_in: 3600,
				},
			};

			let storeOAuthTokenDataSpy: MockInstance;

			beforeEach(() => {
				vi.clearAllMocks();
				// Spy on the dynamicCredentialProxy's storeOAuthTokenDataIfNeeded method
				storeOAuthTokenDataSpy = vi
					.spyOn(dynamicCredentialProxy, 'storeOAuthTokenDataIfNeeded')
					.mockResolvedValue(undefined);
			});

			afterEach(() => {
				storeOAuthTokenDataSpy.mockRestore();
			});

			test('should use dynamic proxy when credentials are resolvable with credentials context', async () => {
				// Setup: Resolvable credential with resolver
				const mockCredentialEntity = {
					id: 'cred-789',
					name: 'Test OAuth2 Credential',
					type: 'oAuth2Api',
					data: cipher.encryptWithInstanceKey(existingCredentialData),
					isResolvable: true,
					resolverId: 'resolver-123',
					usageScope: 'project',
				} as CredentialsEntity;

				credentialsRepository.findOneByOrFail.mockResolvedValue(mockCredentialEntity);

				const additionalDataWithCredentials = {
					executionContext: {
						version: 1,
						establishedAt: Date.now(),
						source: 'manual' as const,
						credentials: 'encrypted-credential-context', // credentials context present
					},
					workflowSettings: {
						credentialResolverId: 'workflow-resolver-123',
					},
					executionId: 'exec-123',
				} as IWorkflowExecuteAdditionalData;

				// Act
				await credentialsHelper.updateCredentialsOauthTokenData(
					nodeCredentials,
					'oAuth2Api',
					newOauthTokenData,
					additionalDataWithCredentials,
				);

				// Assert: Should use dynamic proxy, NOT direct database update, and forward the
				// execution id so a context already bound to this execution (via
				// `maybeBindExecutionId`) passes the resolver's replay check the same way
				// `resolveIfNeeded` already does.
				expect(storeOAuthTokenDataSpy).toHaveBeenCalledWith(
					{
						id: 'cred-789',
						name: 'Test OAuth2 Credential',
						type: 'oAuth2Api',
						isResolvable: true,
						resolverId: 'resolver-123',
					},
					newOauthTokenData.oauthTokenData,
					additionalDataWithCredentials.executionContext,
					existingCredentialData,
					additionalDataWithCredentials.workflowSettings,
					'exec-123',
				);
				expect(credentialsRepository.update).not.toHaveBeenCalled();
			});

			test('should fall back to the system resolver from the proxy when no override is set', async () => {
				const mockCredentialEntity = {
					id: 'cred-789',
					name: 'Test OAuth2 Credential',
					type: 'oAuth2Api',
					data: cipher.encryptWithInstanceKey(existingCredentialData),
					isResolvable: true,
					resolverId: null,
					usageScope: 'project',
				} as unknown as CredentialsEntity;

				credentialsRepository.findOneByOrFail.mockResolvedValue(mockCredentialEntity);

				const resolverProvider = {
					resolveIfNeeded: vi.fn(),
					getSystemResolverId: vi.fn().mockReturnValue('system-resolver'),
				};
				dynamicCredentialProxy.setResolverProvider(resolverProvider);

				const additionalDataWithCredentials = {
					executionContext: {
						version: 1,
						establishedAt: Date.now(),
						source: 'manual' as const,
						credentials: 'encrypted-credential-context',
					},
					workflowSettings: {},
				} as IWorkflowExecuteAdditionalData;

				try {
					await credentialsHelper.updateCredentialsOauthTokenData(
						nodeCredentials,
						'oAuth2Api',
						newOauthTokenData,
						additionalDataWithCredentials,
					);

					expect(storeOAuthTokenDataSpy).toHaveBeenCalledWith(
						expect.objectContaining({
							id: 'cred-789',
							isResolvable: true,
							resolverId: 'system-resolver',
						}),
						newOauthTokenData.oauthTokenData,
						additionalDataWithCredentials.executionContext,
						existingCredentialData,
						additionalDataWithCredentials.workflowSettings,
						undefined,
					);
					expect(credentialsRepository.update).not.toHaveBeenCalled();
				} finally {
					dynamicCredentialProxy.setResolverProvider(undefined as any);
				}
			});

			test('should skip dynamic proxy when credentials context is missing', async () => {
				// Setup: Resolvable credential with resolver, but NO credentials context
				const mockCredentialEntity = {
					id: 'cred-789',
					name: 'Test OAuth2 Credential',
					type: 'oAuth2Api',
					data: cipher.encryptWithInstanceKey(existingCredentialData),
					isResolvable: true,
					resolverId: 'resolver-123',
					usageScope: 'project',
				} as CredentialsEntity;

				credentialsRepository.findOneByOrFail.mockResolvedValue(mockCredentialEntity);

				const additionalDataWithoutCredentials = {
					executionContext: {
						version: 1,
						establishedAt: Date.now(),
						source: 'manual' as const,
						// credentials is undefined - static credential execution
					},
					workflowSettings: {
						credentialResolverId: 'workflow-resolver-123',
					},
				} as any;

				// Act
				await credentialsHelper.updateCredentialsOauthTokenData(
					nodeCredentials,
					'oAuth2Api',
					newOauthTokenData,
					additionalDataWithoutCredentials,
				);

				// Assert: Should skip dynamic proxy and use direct database update
				expect(storeOAuthTokenDataSpy).not.toHaveBeenCalled();
				expect(credentialsRepository.update).toHaveBeenCalledWith(
					{ id: 'cred-789', type: 'oAuth2Api' },
					{
						data: expect.any(String),
						updatedAt: expect.any(Date),
					},
				);

				// Verify OAuth token was updated in database
				const updateCall = credentialsRepository.update.mock.calls[0];
				const updatedData = cipher.decryptWithInstanceKey(updateCall[1].data as string);
				const parsedData = JSON.parse(updatedData);
				expect(parsedData.oauthTokenData.access_token).toBe('new-token');
			});

			test('should skip dynamic proxy when executionContext is entirely missing', async () => {
				// Setup: Resolvable credential with resolver, but NO executionContext
				const mockCredentialEntity = {
					id: 'cred-789',
					name: 'Test OAuth2 Credential',
					type: 'oAuth2Api',
					data: cipher.encryptWithInstanceKey(existingCredentialData),
					isResolvable: true,
					resolverId: 'resolver-123',
					usageScope: 'project',
				} as CredentialsEntity;

				credentialsRepository.findOneByOrFail.mockResolvedValue(mockCredentialEntity);

				const additionalDataWithoutContext = {
					executionContext: undefined, // No execution context at all
					workflowSettings: {
						credentialResolverId: 'workflow-resolver-123',
					},
				} as any;

				// Act
				await credentialsHelper.updateCredentialsOauthTokenData(
					nodeCredentials,
					'oAuth2Api',
					newOauthTokenData,
					additionalDataWithoutContext,
				);

				// Assert: Should skip dynamic proxy and use direct database update
				expect(storeOAuthTokenDataSpy).not.toHaveBeenCalled();
				expect(credentialsRepository.update).toHaveBeenCalledWith(
					{ id: 'cred-789', type: 'oAuth2Api' },
					{
						data: expect.any(String),
						updatedAt: expect.any(Date),
					},
				);

				// Verify OAuth token was updated in database
				const updateCall = credentialsRepository.update.mock.calls[0];
				const updatedData = cipher.decryptWithInstanceKey(updateCall[1].data as string);
				const parsedData = JSON.parse(updatedData);
				expect(parsedData.oauthTokenData.access_token).toBe('new-token');
			});
		});
	});

	describe('discardRejectedOauthTokenData', () => {
		const nodeCredentials: INodeCredentialsDetails = { id: 'cred-789', name: 'Acme OAuth2' };
		const executionContext = {
			version: 1,
			establishedAt: Date.now(),
			source: 'webhook' as const,
			credentials: 'encrypted-credential-context',
		};
		const workflowSettings = { credentialResolverId: 'workflow-resolver-123' };

		const credentialEntity = (overrides: Partial<CredentialsEntity> = {}) =>
			({
				id: 'cred-789',
				name: 'Acme OAuth2',
				type: 'oAuth2Api',
				data: cipher.encryptWithInstanceKey({ clientId: 'client' }),
				isResolvable: true,
				resolverId: 'resolver-123',
				usageScope: 'project',
				...overrides,
			}) as CredentialsEntity;

		let discardSpy: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();
			discardSpy = vi
				.spyOn(dynamicCredentialProxy, 'discardRejectedOAuthTokenDataIfNeeded')
				.mockResolvedValue(undefined);
		});

		afterEach(() => {
			discardSpy.mockRestore();
		});

		test('discards the caller token of a resolvable credential', async () => {
			credentialsRepository.findOneByOrFail.mockResolvedValue(credentialEntity());

			await credentialsHelper.discardRejectedOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				'rejected-refresh',
				{
					executionContext,
					workflowSettings,
					executionId: 'exec-1',
				} as IWorkflowExecuteAdditionalData,
			);

			expect(discardSpy).toHaveBeenCalledWith(
				{
					id: 'cred-789',
					name: 'Acme OAuth2',
					type: 'oAuth2Api',
					isResolvable: true,
					resolverId: 'resolver-123',
				},
				'rejected-refresh',
				executionContext,
				workflowSettings,
				'exec-1',
			);
			expect(credentialsRepository.update).not.toHaveBeenCalled();
		});

		test('keeps the token of a shared credential', async () => {
			credentialsRepository.findOneByOrFail.mockResolvedValue(
				credentialEntity({ isResolvable: false, resolverId: null }),
			);

			await credentialsHelper.discardRejectedOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				'rejected-refresh',
				{ executionContext, workflowSettings } as IWorkflowExecuteAdditionalData,
			);

			expect(discardSpy).not.toHaveBeenCalled();
			expect(credentialsRepository.update).not.toHaveBeenCalled();
		});

		test('does nothing without a caller in the execution context', async () => {
			credentialsRepository.findOneByOrFail.mockResolvedValue(credentialEntity());

			await credentialsHelper.discardRejectedOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				'rejected-refresh',
				{ workflowSettings } as IWorkflowExecuteAdditionalData,
			);

			expect(discardSpy).not.toHaveBeenCalled();
		});
	});

	describe('updateCredentialsOauthTokenData after the credential was read', () => {
		const nodeCredentials: INodeCredentialsDetails = { id: 'cred-cas', name: 'Acme OAuth2' };
		const additionalData = {} as IWorkflowExecuteAdditionalData;
		const mintedToken = { access_token: 'tok-for-app-one', token_type: 'bearer' };

		const storedRow = (data: ICredentialDataDecryptedObject) =>
			({
				id: 'cred-cas',
				name: 'Acme OAuth2',
				type: 'oAuth2Api',
				data: cipher.encryptWithInstanceKey(data),
				isResolvable: false,
				usageScope: 'project',
			}) as CredentialsEntity;

		/** Reads the credential the way an execution does, then mints a token into that object. */
		async function readAndMint(row: CredentialsEntity) {
			credentialsRepository.findOneByOrFail.mockResolvedValue(row);
			const decrypted = await credentialsHelper.getDecrypted(
				additionalData,
				nodeCredentials,
				'oAuth2Api',
				'internal',
				undefined,
				true,
			);
			decrypted.oauthTokenData = mintedToken;
			return decrypted;
		}

		beforeEach(() => {
			vi.clearAllMocks();
			credentialsRepository.updateDataIfUnchanged.mockResolvedValue(true);
		});

		test('writes the token only while the row still holds the ciphertext that was read', async () => {
			const row = storedRow({ grantType: 'clientCredentials', clientId: 'app-one' });
			const decrypted = await readAndMint(row);

			await credentialsHelper.updateCredentialsOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				decrypted,
				additionalData,
			);

			expect(credentialsRepository.updateDataIfUnchanged).toHaveBeenCalledExactlyOnceWith(
				'cred-cas',
				'oAuth2Api',
				row.data,
				expect.any(String),
			);
			expect(credentialsRepository.update).not.toHaveBeenCalled();
		});

		test('drops a token minted for a client that a save replaced in the meantime', async () => {
			const decrypted = await readAndMint(
				storedRow({ grantType: 'clientCredentials', clientId: 'app-one' }),
			);
			// The user saved a new client after the read, so the row now holds other ciphertext.
			credentialsRepository.findOneByOrFail.mockResolvedValue(
				storedRow({ grantType: 'clientCredentials', clientId: 'app-two' }),
			);

			await credentialsHelper.updateCredentialsOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				decrypted,
				additionalData,
			);

			expect(credentialsRepository.updateDataIfUnchanged).not.toHaveBeenCalled();
			expect(credentialsRepository.update).not.toHaveBeenCalled();
		});

		test('compares a later write in the same execution against the ciphertext it wrote', async () => {
			const row = storedRow({ grantType: 'clientCredentials', clientId: 'app-one' });
			const decrypted = await readAndMint(row);

			await credentialsHelper.updateCredentialsOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				decrypted,
				additionalData,
			);
			const [, , , writtenData] = credentialsRepository.updateDataIfUnchanged.mock.calls[0];
			credentialsRepository.findOneByOrFail.mockResolvedValue({
				...row,
				data: writtenData,
			} as CredentialsEntity);

			decrypted.oauthTokenData = { ...mintedToken, access_token: 'tok-for-app-one-refreshed' };
			await credentialsHelper.updateCredentialsOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				decrypted,
				additionalData,
			);

			expect(credentialsRepository.updateDataIfUnchanged).toHaveBeenCalledTimes(2);
			expect(credentialsRepository.updateDataIfUnchanged.mock.calls[1][2]).toBe(writtenData);
		});

		test('keeps the unconditional write for token data that was not read through getDecrypted', async () => {
			credentialsRepository.findOneByOrFail.mockResolvedValue(
				storedRow({ grantType: 'clientCredentials', clientId: 'app-one' }),
			);

			await credentialsHelper.updateCredentialsOauthTokenData(
				nodeCredentials,
				'oAuth2Api',
				{ oauthTokenData: mintedToken },
				additionalData,
			);

			expect(credentialsRepository.update).toHaveBeenCalledExactlyOnceWith(
				{ id: 'cred-cas', type: 'oAuth2Api' },
				{ data: expect.any(String), updatedAt: expect.any(Date) },
			);
			expect(credentialsRepository.updateDataIfUnchanged).not.toHaveBeenCalled();
		});
	});

	describe('getDecrypted - AI Gateway managed credentials', () => {
		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should pass workflowId and projectId for owner resolution when userId is absent', async () => {
			const aiGatewayService = mock<AiGatewayService>();
			const helperWithGateway = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				mock(),
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				aiGatewayService,
				policyEnforcementService,
			);

			const syntheticCred = { apiKey: 'mock-jwt', host: 'http://gateway/v1/gateway/google' };
			aiGatewayService.getSyntheticCredential.mockResolvedValue(syntheticCred);

			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: undefined,
				workflowId: 'workflow-123',
				projectId: 'project-456',
				executionId: undefined,
			});
			const nodeCredentials: INodeCredentialsDetails = {
				id: null,
				name: '',
				__aiGatewayManaged: true,
			};

			const result = await helperWithGateway.getDecrypted(
				additionalData,
				nodeCredentials,
				'googlePalmApi',
				'manual',
			);

			expect(aiGatewayService.getSyntheticCredential).toHaveBeenCalledWith({
				credentialType: 'googlePalmApi',
				userId: undefined,
				workflowId: 'workflow-123',
				projectId: 'project-456',
				executionId: undefined,
			});
			expect(result).toEqual(syntheticCred);
		});

		describe('Gateway credits backup run of an own credential', () => {
			const ownCredential = { id: 'cred-1', name: 'My OpenAI key' };
			const backupSlot: INodeCredentialsDetails = {
				...ownCredential,
				__aiGatewayFallback: true,
				__aiGatewayManaged: true,
			};
			const syntheticCred = { apiKey: 'mock-jwt', url: 'http://gateway/v1/gateway/openai' };

			function setup(
				own: () => Promise<ICredentialDataDecryptedObject>,
				defaultUrl = 'https://api.openai.com/v1',
			) {
				const aiGatewayService = mock<AiGatewayService>();
				const helper = new CredentialsHelper(
					new CredentialTypes(mockNodesAndCredentials),
					mock(),
					credentialsRepository,
					dynamicCredentialProxy,
					secretsProviderRepository,
					licenseState,
					externalSecretsConfig,
					aiGatewayService,
					policyEnforcementService,
				);
				aiGatewayService.getSyntheticCredential.mockResolvedValue(syntheticCred);
				aiGatewayService.isOwnCredentialBackupEnabled.mockResolvedValue(true);
				// A plain object: a deep mock would return a mock for `routing`.
				const config: AiGatewayConfigDto = {
					nodes: [],
					credentialTypes: ['openAiApi'],
					providerConfig: {
						openAiApi: { gatewayPath: '/openai', urlField: 'url', apiKeyField: 'apiKey' },
					},
				};
				aiGatewayService.getGatewayConfig.mockResolvedValue(config);
				vi.spyOn(helper, 'getCredentialsProperties').mockReturnValue([
					{
						displayName: 'Base URL',
						name: 'url',
						type: 'string',
						default: defaultUrl,
					},
				]);
				// The backup run decrypts the own credential through the normal path first.
				const getDecrypted = helper.getDecrypted.bind(helper);
				const decryptSpy = vi
					.spyOn(helper, 'getDecrypted')
					.mockImplementation(async (data, credentials, ...rest) =>
						credentials.__aiGatewayManaged
							? await getDecrypted(data, credentials, ...rest)
							: await own(),
					);
				const run = async () =>
					await helper.getDecrypted(
						mock<IWorkflowExecuteAdditionalData>(),
						backupSlot,
						'openAiApi',
						'manual',
					);
				return { aiGatewayService, decryptSpy, run };
			}

			it('checks the own credential, then returns the Gateway credential', async () => {
				const { aiGatewayService, decryptSpy, run } = setup(async () => ({
					apiKey: 'sk-own',
					url: 'https://api.openai.com/v1/',
				}));

				await expect(run()).resolves.toEqual(syntheticCred);
				expect(decryptSpy).toHaveBeenCalledWith(
					expect.anything(),
					ownCredential,
					'openAiApi',
					'manual',
					undefined,
					false,
					undefined,
					undefined,
				);
				expect(aiGatewayService.getSyntheticCredential).toHaveBeenCalled();
			});

			it('refuses outside the variant of the experiment', async () => {
				const own = vi.fn(async () => ({ apiKey: 'sk-own' }));
				const { aiGatewayService, run } = setup(own);
				aiGatewayService.isOwnCredentialBackupEnabled.mockResolvedValue(false);

				const error = await run().catch((e: unknown) => e);
				expect(error).toMatchObject({
					message: expect.stringContaining('not available on this instance'),
					reason: undefined,
				});
				expect(own).not.toHaveBeenCalled();
				expect(aiGatewayService.getSyntheticCredential).not.toHaveBeenCalled();
			});

			it('refuses an own credential with a custom URL', async () => {
				const { aiGatewayService, run } = setup(async () => ({
					apiKey: 'sk-own',
					url: 'http://localhost:11434/v1',
				}));

				await expect(run()).rejects.toMatchObject({
					message: expect.stringContaining('custom URL'),
					reason: 'customUrl',
				});
				expect(aiGatewayService.getSyntheticCredential).not.toHaveBeenCalled();
			});

			describe('when the default URL is an expression', () => {
				const regionUrl =
					'={{ $self.region === "china" ? "https://api.example.cn/v1" : "https://api.example.com/v1" }}';

				it('accepts the default URL of the region', async () => {
					const { run } = setup(
						async () => ({
							apiKey: 'sk-own',
							region: 'international',
							url: 'https://api.example.com/v1',
						}),
						regionUrl,
					);

					await expect(run()).resolves.toEqual(syntheticCred);
				});

				it('refuses a region in China, also with its default URL', async () => {
					const { aiGatewayService, run } = setup(
						async () => ({ apiKey: 'sk-own', region: 'china', url: 'https://api.example.cn/v1' }),
						regionUrl,
					);

					await expect(run()).rejects.toThrow('region in China');
					expect(aiGatewayService.getSyntheticCredential).not.toHaveBeenCalled();
				});

				it.each([
					['a custom URL', 'http://proxy.internal/v1'],
					['the URL of another region', 'https://api.example.cn/v1'],
				])('refuses %s', async (_, url) => {
					const { aiGatewayService, run } = setup(
						async () => ({ apiKey: 'sk-own', region: 'international', url }),
						regionUrl,
					);

					await expect(run()).rejects.toThrow('custom URL');
					expect(aiGatewayService.getSyntheticCredential).not.toHaveBeenCalled();
				});
			});

			it('refuses an own credential with a custom header', async () => {
				const { aiGatewayService, run } = setup(async () => ({
					apiKey: 'sk-own',
					url: 'https://api.openai.com/v1',
					header: true,
					headerName: 'X-Own',
					headerValue: 'own-value',
				}));

				await expect(run()).rejects.toThrow('custom header');
				expect(aiGatewayService.getSyntheticCredential).not.toHaveBeenCalled();
			});

			it('refuses when the own credential fails its checks, for example the policy', async () => {
				const { aiGatewayService, run } = setup(async () => {
					throw new Error('Blocked by policy');
				});

				await expect(run()).rejects.toThrow('Blocked by policy');
				expect(aiGatewayService.getSyntheticCredential).not.toHaveBeenCalled();
			});
		});

		it('should call getSyntheticCredential and return its result when __aiGatewayManaged is true', async () => {
			const aiGatewayService = mock<AiGatewayService>();
			const helperWithGateway = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				mock(),
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				aiGatewayService,
				policyEnforcementService,
			);

			const syntheticCred = { apiKey: 'mock-jwt', host: 'http://gateway/v1/gateway/google' };
			aiGatewayService.getSyntheticCredential.mockResolvedValue(syntheticCred);

			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-123',
				workflowId: undefined,
				projectId: undefined,
				executionId: undefined,
			});
			const nodeCredentials: INodeCredentialsDetails = {
				id: null,
				name: '',
				__aiGatewayManaged: true,
			};

			const result = await helperWithGateway.getDecrypted(
				additionalData,
				nodeCredentials,
				'googlePalmApi',
				'manual',
			);

			expect(aiGatewayService.getSyntheticCredential).toHaveBeenCalledWith({
				credentialType: 'googlePalmApi',
				userId: 'user-123',
				workflowId: undefined,
				projectId: undefined,
				executionId: undefined,
			});
			expect(result).toEqual(syntheticCred);
			// Should NOT attempt to look up a DB credential
			expect(credentialsRepository.findOneByOrFail).not.toHaveBeenCalled();
		});

		it('should forward executionId from additionalData to getSyntheticCredential', async () => {
			const aiGatewayService = mock<AiGatewayService>();
			const helperWithGateway = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				mock(),
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				aiGatewayService,
				policyEnforcementService,
			);

			const syntheticCred = {
				apiKey: 'mock-jwt',
				host: 'http://gateway/v1/gateway/exec/29021/R9JFXwkUCL1jZBuw/google',
			};
			aiGatewayService.getSyntheticCredential.mockResolvedValue(syntheticCred);

			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-123',
				workflowId: 'R9JFXwkUCL1jZBuw',
				projectId: undefined,
				executionId: '29021',
			});
			const nodeCredentials: INodeCredentialsDetails = {
				id: null,
				name: '',
				__aiGatewayManaged: true,
			};

			const result = await helperWithGateway.getDecrypted(
				additionalData,
				nodeCredentials,
				'googlePalmApi',
				'manual',
			);

			expect(aiGatewayService.getSyntheticCredential).toHaveBeenCalledWith({
				credentialType: 'googlePalmApi',
				userId: 'user-123',
				workflowId: 'R9JFXwkUCL1jZBuw',
				projectId: undefined,
				executionId: '29021',
			});
			expect(result).toEqual(syntheticCred);
		});

		it('should forward the executing node to getSyntheticCredential', async () => {
			const aiGatewayService = mock<AiGatewayService>();
			const helperWithGateway = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				mock(),
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				aiGatewayService,
				policyEnforcementService,
			);

			aiGatewayService.getSyntheticCredential.mockResolvedValue({ apiKey: 'mock-jwt' });

			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-123',
				workflowId: undefined,
				projectId: undefined,
				executionId: undefined,
			});
			const nodeCredentials: INodeCredentialsDetails = {
				id: null,
				name: '',
				__aiGatewayManaged: true,
			};
			const executeData = mock<IExecuteData>({
				node: {
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 4.5,
					parameters: {},
					position: [0, 0],
				},
			});

			await helperWithGateway.getDecrypted(
				additionalData,
				nodeCredentials,
				'openAiApi',
				'manual',
				executeData,
			);

			expect(aiGatewayService.getSyntheticCredential).toHaveBeenCalledWith(
				expect.objectContaining({ node: executeData.node }),
			);
		});

		it('prefers expressionResolveValues.node over a stale executeData.node from a parent orchestrator node', async () => {
			const aiGatewayService = mock<AiGatewayService>();
			const helperWithGateway = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				mock(),
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				aiGatewayService,
				policyEnforcementService,
			);

			aiGatewayService.getSyntheticCredential.mockResolvedValue({ apiKey: 'mock-jwt' });

			const additionalData = mock<IWorkflowExecuteAdditionalData>({
				userId: 'user-123',
				workflowId: undefined,
				projectId: undefined,
				executionId: undefined,
			});
			const nodeCredentials: INodeCredentialsDetails = {
				id: null,
				name: '',
				__aiGatewayManaged: true,
			};
			const parentNode: INode = {
				id: 'node-chain',
				name: 'Basic LLM Chain',
				type: '@n8n/n8n-nodes-langchain.chainLlm',
				typeVersion: 1.5,
				parameters: {},
				position: [0, 0],
			};
			const subNode: INode = {
				id: 'node-anthropic',
				name: 'Anthropic Chat Model',
				type: '@n8n/n8n-nodes-langchain.lmChatAnthropic',
				typeVersion: 1.3,
				parameters: {},
				position: [0, 0],
			};
			const executeData = mock<IExecuteData>({ node: parentNode });
			const expressionResolveValues = mock<ICredentialsExpressionResolveValues>({
				node: subNode,
			});

			await helperWithGateway.getDecrypted(
				additionalData,
				nodeCredentials,
				'anthropicApi',
				'manual',
				executeData,
				false,
				expressionResolveValues,
			);

			expect(aiGatewayService.getSyntheticCredential).toHaveBeenCalledWith(
				expect.objectContaining({ node: subNode }),
			);
		});
	});

	describe('getDecrypted - externalSecrets license check', () => {
		const mockAdditionalDataForLicense = mock<IWorkflowExecuteAdditionalData>();

		const nodeCredentials: INodeCredentialsDetails = {
			id: 'cred-license-test',
			name: 'License Test Credential',
		};

		const mockCredentialEntityForLicense = {
			id: 'cred-license-test',
			name: 'License Test Credential',
			type: 'testApi',
			data: cipher.encryptWithInstanceKey({ apiKey: 'test' }),
			isResolvable: false,
			usageScope: 'project',
		} as CredentialsEntity;

		beforeEach(() => {
			vi.clearAllMocks();
			credentialsRepository.findOneByOrFail.mockResolvedValue(mockCredentialEntityForLicense);
			secretsProviderRepository.findAllAccessibleProviderKeysByCredentialId.mockResolvedValue([]);
			mockAdditionalDataForLicense.externalSecretProviderKeysAccessibleByCredential = undefined;
			externalSecretsConfig.externalSecretsForProjects = false;
		});

		test('should set externalSecretProviderKeysAccessibleByCredential on additionalData when externalSecrets is licensed', async () => {
			licenseState.isExternalSecretsLicensed.mockReturnValue(true);
			externalSecretsConfig.externalSecretsForProjects = true;
			secretsProviderRepository.findAllAccessibleProviderKeysByCredentialId.mockResolvedValue([
				'secret_key_1',
				'secret_key_2',
			]);

			await credentialsHelper.getDecrypted(
				mockAdditionalDataForLicense,
				nodeCredentials,
				'testApi',
				'manual',
			);

			expect(
				secretsProviderRepository.findAllAccessibleProviderKeysByCredentialId,
			).toHaveBeenCalledWith('cred-license-test');
			expect(mockAdditionalDataForLicense.externalSecretProviderKeysAccessibleByCredential).toEqual(
				new Set(['secret_key_1', 'secret_key_2']),
			);
		});

		test('should not query secretsProviderRepository or set externalSecretProviderKeysAccessibleByCredential when externalSecrets is not licensed', async () => {
			licenseState.isExternalSecretsLicensed.mockReturnValue(false);
			externalSecretsConfig.externalSecretsForProjects = false;

			await credentialsHelper.getDecrypted(
				mockAdditionalDataForLicense,
				nodeCredentials,
				'testApi',
				'manual',
			);

			expect(
				secretsProviderRepository.findAllAccessibleProviderKeysByCredentialId,
			).not.toHaveBeenCalled();
			expect(
				mockAdditionalDataForLicense.externalSecretProviderKeysAccessibleByCredential,
			).toBeUndefined();
		});
	});

	describe('getDecrypted - credential resolution integration', () => {
		const mockCredentialResolutionProvider = {
			resolveIfNeeded: vi.fn(),
			getSystemResolverId: vi.fn(),
		};

		const mockAdditionalData = {
			executionContext: {
				version: 1,
				establishedAt: Date.now(),
				source: 'manual' as const,
				credentials: 'encrypted-credential-context',
			},
			workflowSettings: {
				executionTimeout: 300,
				credentialResolverId: 'workflow-resolver-123',
			},
		} as any;

		const nodeCredentials: INodeCredentialsDetails = {
			id: 'cred-456',
			name: 'Test Credentials',
		};

		const credentialType = 'testApi';
		const triggerExecuteData = {
			data: {},
			node: {
				id: 'gmail-trigger',
				name: 'Gmail Trigger',
				type: 'n8n-nodes-base.gmailTrigger',
				typeVersion: 1,
				parameters: {},
				position: [0, 0],
			},
			source: null,
		} satisfies IExecuteData;
		const actionExecuteData = {
			data: {},
			node: {
				id: 'gmail-node',
				name: 'Gmail',
				type: 'n8n-nodes-base.gmail',
				typeVersion: 1,
				parameters: {},
				position: [0, 0],
			},
			source: null,
		} satisfies IExecuteData;

		const mockCredentialEntity = {
			id: 'cred-456',
			name: 'Test Credentials',
			type: credentialType,
			data: cipher.encryptWithInstanceKey({ apiKey: 'static-key' }),
			isResolvable: false,
			usageScope: 'project',
		} as CredentialsEntity;

		beforeEach(() => {
			vi.clearAllMocks();
			credentialsRepository.findOneByOrFail.mockResolvedValue(mockCredentialEntity);
			// Clear the provider between tests to ensure clean state
			dynamicCredentialProxy.setResolverProvider(undefined as any);
		});

		test('should call resolveIfNeeded when credentialResolutionProvider is set', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);

			const resolvedData = { apiKey: 'dynamic-key' };
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: resolvedData,
				isDynamic: true,
			});
			credentialsRepository.findOneByOrFail.mockResolvedValue(mockCredentialEntity);

			const result = await credentialsHelper.getDecrypted(
				mockAdditionalData,
				nodeCredentials,
				credentialType,
				'trigger',
				undefined, // executeData
				true, // raw = true to get the resolved data directly
			);

			expect(mockCredentialResolutionProvider.resolveIfNeeded).toHaveBeenCalledWith(
				{
					id: mockCredentialEntity.id,
					name: mockCredentialEntity.name,
					isResolvable: false,
					type: 'testApi',
					resolverId: undefined,
				},
				{ apiKey: 'static-key' },
				mockAdditionalData.executionContext,
				mockAdditionalData.workflowSettings,
				undefined, // executeData
			);
			expect(result).toEqual(resolvedData);
		});

		test('should pass executionContext from additionalData to resolver', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: { apiKey: 'resolved' },
				isDynamic: false,
			});

			await credentialsHelper.getDecrypted(
				mockAdditionalData,
				nodeCredentials,
				credentialType,
				'trigger',
				undefined,
				true,
			);

			const call = mockCredentialResolutionProvider.resolveIfNeeded.mock.calls[0];
			expect(call[2]).toBe(mockAdditionalData.executionContext);
		});

		test('should pass workflowSettings from additionalData to resolver', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: { apiKey: 'resolved' },
				isDynamic: false,
			});

			await credentialsHelper.getDecrypted(
				mockAdditionalData,
				nodeCredentials,
				credentialType,
				'trigger',
				undefined,
				true,
			);

			const call = mockCredentialResolutionProvider.resolveIfNeeded.mock.calls[0];
			expect(call[3]).toBe(mockAdditionalData.workflowSettings);
		});

		test('should skip resolution when credentialResolutionProvider is not set', async () => {
			// Create a new proxy instance without provider
			const proxyWithoutProvider = new DynamicCredentialsProxy(mockLogger);
			const helperWithoutProvider = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				mock(),
				credentialsRepository,
				proxyWithoutProvider,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);

			const result = await helperWithoutProvider.getDecrypted(
				mockAdditionalData,
				nodeCredentials,
				credentialType,
				'manual',
				undefined,
				true,
			);

			// Should return static decrypted data
			expect(result).toEqual({ apiKey: 'static-key' });
		});

		test('should use resolved data instead of static data when resolution succeeds', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);

			const dynamicData = { apiKey: 'dynamic-key', extraField: 'extra-value' };
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: dynamicData,
				isDynamic: true,
			});

			const result = await credentialsHelper.getDecrypted(
				mockAdditionalData,
				nodeCredentials,
				credentialType,
				'trigger',
				undefined,
				true,
			);

			expect(result).toEqual(dynamicData);
			expect(result).not.toEqual({ apiKey: 'static-key' });
		});

		test.each([
			{
				name: 'system resolver',
				credentialResolverId: undefined,
				expectedMessage:
					"End-user credentials aren't supported by this workflow's trigger. Supported triggers: Manual, Sub-workflow, Chat available in n8n Chat Hub or using n8n user authentication in hosted chat mode, and MCP, Form, or Webhook with n8n user authentication. To use another trigger, switch this credential to Fixed.",
			},
			{
				name: 'custom resolver',
				credentialResolverId: 'custom-resolver',
				expectedMessage:
					'End-user credentials with this resolver need a trigger that extracts an identity. Configure an identity extractor on the trigger, or switch this credential to Fixed.',
			},
		])(
			'should explain unsupported manual triggers using the $name',
			async ({ credentialResolverId, expectedMessage }) => {
				dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
				mockCredentialResolutionProvider.getSystemResolverId.mockReturnValue('system-n8n');

				credentialsRepository.findOneByOrFail.mockResolvedValue({
					...mockCredentialEntity,
					isResolvable: true,
				} as CredentialsEntity);

				await expect(
					credentialsHelper.getDecrypted(
						{
							...mockAdditionalData,
							executionContext: undefined,
							workflowSettings: {
								...mockAdditionalData.workflowSettings,
								credentialResolverId,
							},
						},
						nodeCredentials,
						credentialType,
						'manual',
						triggerExecuteData,
						true,
						undefined,
						{ credentialUsage: 'trigger' },
					),
				).rejects.toThrow(expectedMessage);

				expect(mockCredentialResolutionProvider.resolveIfNeeded).not.toHaveBeenCalled();
			},
		);

		test('should surface resolver configuration errors instead of an unsupported-trigger error', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			mockCredentialResolutionProvider.getSystemResolverId.mockReturnValue(null);
			mockCredentialResolutionProvider.resolveIfNeeded.mockRejectedValue(
				new Error('Credential resolver is not configured'),
			);
			credentialsRepository.findOneByOrFail.mockResolvedValue({
				...mockCredentialEntity,
				isResolvable: true,
			} as CredentialsEntity);

			await expect(
				credentialsHelper.getDecrypted(
					{
						...mockAdditionalData,
						executionContext: undefined,
						workflowSettings: {
							...mockAdditionalData.workflowSettings,
							credentialResolverId: undefined,
						},
					},
					nodeCredentials,
					credentialType,
					'manual',
					triggerExecuteData,
					true,
					undefined,
					{ credentialUsage: 'trigger' },
				),
			).rejects.toThrow('Credential resolver is not configured');

			expect(mockCredentialResolutionProvider.resolveIfNeeded).toHaveBeenCalledOnce();
		});

		test('should defer to the resolver when trigger execution data is unavailable', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			mockCredentialResolutionProvider.resolveIfNeeded.mockRejectedValue(
				new MissingExecutionContextError(),
			);
			credentialsRepository.findOneByOrFail.mockResolvedValue({
				...mockCredentialEntity,
				isResolvable: true,
			} as CredentialsEntity);

			await expect(
				credentialsHelper.getDecrypted(
					{
						...mockAdditionalData,
						executionContext: undefined,
					},
					nodeCredentials,
					credentialType,
					'manual',
					undefined,
					true,
					undefined,
					{ credentialUsage: 'trigger' },
				),
			).rejects.toThrow(MissingExecutionContextError);

			expect(mockCredentialResolutionProvider.resolveIfNeeded).toHaveBeenCalledOnce();
		});

		test('should preserve static credentials for manual action-node tests without context', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			credentialsRepository.findOneByOrFail.mockResolvedValue({
				...mockCredentialEntity,
				isResolvable: true,
			} as CredentialsEntity);
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: { apiKey: 'resolved' },
				isDynamic: false,
			});

			const additionalDataWithoutContext = {
				...mockAdditionalData,
				executionContext: undefined,
			};

			const result = await credentialsHelper.getDecrypted(
				additionalDataWithoutContext,
				nodeCredentials,
				credentialType,
				'manual',
				actionExecuteData,
				true,
			);

			expect(mockCredentialResolutionProvider.resolveIfNeeded).not.toHaveBeenCalled();
			expect(result).toEqual({ apiKey: 'static-key' });
		});

		test('should resolve manual trigger credentials when execution context is present', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			credentialsRepository.findOneByOrFail.mockResolvedValue({
				...mockCredentialEntity,
				isResolvable: true,
			} as CredentialsEntity);
			const dynamicData = { apiKey: 'dynamic-key' };
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: dynamicData,
				isDynamic: true,
			});

			const result = await credentialsHelper.getDecrypted(
				mockAdditionalData,
				nodeCredentials,
				credentialType,
				'manual',
				triggerExecuteData,
				true,
				undefined,
				{ credentialUsage: 'trigger' },
			);

			expect(mockCredentialResolutionProvider.resolveIfNeeded).toHaveBeenCalled();
			expect(result).toEqual(dynamicData);
		});

		test('should resolve against the identity carried on a test-webhook registration', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			const dynamicData = { apiKey: 'builders-own-key' };
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: dynamicData,
				isDynamic: true,
			});

			// A chat trigger test run: the builder's identity was minted at registration and
			// travelled on the registration, so the manual-mode static fallback is bypassed and
			// that carrier is what the resolver resolves against.
			const registrationContext = {
				version: 1,
				establishedAt: Date.now(),
				source: 'manual' as const,
				credentials: 'registration-minted-context',
			};

			const result = await credentialsHelper.getDecrypted(
				{ ...mockAdditionalData, executionContext: registrationContext },
				nodeCredentials,
				credentialType,
				'manual',
				undefined,
				true,
			);

			expect(mockCredentialResolutionProvider.resolveIfNeeded).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				registrationContext,
				expect.anything(),
				undefined,
			);
			expect(result).toEqual(dynamicData);
		});

		test('should skip resolution when credentials context is missing (manual mode)', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: { apiKey: 'resolved' },
				isDynamic: false,
			});

			const additionalDataWithoutCredentials = {
				...mockAdditionalData,
				executionContext: {
					version: 1,
					establishedAt: Date.now(),
					source: 'manual' as const,
					// credentials is undefined
				},
			};

			const result = await credentialsHelper.getDecrypted(
				additionalDataWithoutCredentials,
				nodeCredentials,
				credentialType,
				'manual',
				undefined,
				true,
			);

			// Resolution should not happen when credentials context is missing in manual mode
			expect(mockCredentialResolutionProvider.resolveIfNeeded).not.toHaveBeenCalled();
			// Should return static decrypted data
			expect(result).toEqual({ apiKey: 'static-key' });
		});

		test('should skip resolution in a subworkflow when rootExecutionMode is manual', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: { apiKey: 'dynamic-key' },
				isDynamic: true,
			});

			// Simulates a subworkflow: local mode is 'integrated' but root was 'manual'
			const subworkflowAdditionalData = {
				...mockAdditionalData,
				executionContext: undefined,
				rootExecutionMode: 'manual' as const,
			};

			const result = await credentialsHelper.getDecrypted(
				subworkflowAdditionalData,
				nodeCredentials,
				credentialType,
				'integrated',
				undefined,
				true,
			);

			expect(mockCredentialResolutionProvider.resolveIfNeeded).not.toHaveBeenCalled();
			expect(result).toEqual({ apiKey: 'static-key' });
		});

		test('should throw when dynamic credential cannot be resolved in non-manual mode (no execution context)', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);

			const { CredentialResolutionError } = await import(
				'@/modules/dynamic-credentials.ee/errors/credential-resolution.error.js'
			);

			const resolvableCredentialEntity = {
				...mockCredentialEntity,
				isResolvable: true,
				resolverId: 'resolver-123',
			} as CredentialsEntity;

			credentialsRepository.findOneByOrFail.mockResolvedValue(resolvableCredentialEntity);
			mockCredentialResolutionProvider.resolveIfNeeded.mockRejectedValue(
				new CredentialResolutionError(
					"This node uses an end-user credential, but no user could be identified for this run, so the credential for it couldn't be resolved",
				),
			);

			await expect(
				credentialsHelper.getDecrypted(
					{ ...mockAdditionalData, executionContext: undefined },
					nodeCredentials,
					credentialType,
					'webhook',
					undefined,
					true,
				),
			).rejects.toThrow(CredentialResolutionError);

			expect(mockCredentialResolutionProvider.resolveIfNeeded).toHaveBeenCalledTimes(1);
		});

		test('should throw when dynamic credential cannot be resolved in non-manual mode (no credentials in context)', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);

			const { CredentialResolutionError } = await import(
				'@/modules/dynamic-credentials.ee/errors/credential-resolution.error.js'
			);

			const resolvableCredentialEntity = {
				...mockCredentialEntity,
				isResolvable: true,
				resolverId: 'resolver-123',
			} as CredentialsEntity;

			credentialsRepository.findOneByOrFail.mockResolvedValue(resolvableCredentialEntity);
			mockCredentialResolutionProvider.resolveIfNeeded.mockRejectedValue(
				new CredentialResolutionError(
					"This node uses an end-user credential, but no user could be identified for this run, so the credential for it couldn't be resolved",
				),
			);

			const additionalDataWithEmptyContext = {
				...mockAdditionalData,
				executionContext: {
					version: 1 as const,
					establishedAt: Date.now(),
					source: 'webhook' as const,
					// credentials is undefined
				},
			};

			await expect(
				credentialsHelper.getDecrypted(
					additionalDataWithEmptyContext,
					nodeCredentials,
					credentialType,
					'webhook',
					undefined,
					true,
				),
			).rejects.toThrow(CredentialResolutionError);

			// Verify static credentials were NOT used as a fallback
			expect(mockCredentialResolutionProvider.resolveIfNeeded).toHaveBeenCalledTimes(1);
		});

		test('should handle missing workflowSettings gracefully', async () => {
			dynamicCredentialProxy.setResolverProvider(mockCredentialResolutionProvider);
			mockCredentialResolutionProvider.resolveIfNeeded.mockResolvedValue({
				data: { apiKey: 'resolved' },
				isDynamic: false,
			});

			const additionalDataWithoutSettings = {
				...mockAdditionalData,
				workflowSettings: undefined,
			};

			await credentialsHelper.getDecrypted(
				additionalDataWithoutSettings,
				nodeCredentials,
				credentialType,
				'trigger',
				undefined,
				true,
			);

			const call = mockCredentialResolutionProvider.resolveIfNeeded.mock.calls[0];
			expect(call[2]).toBe(additionalDataWithoutSettings.executionContext);
			expect(call[3]).toBeUndefined(); // workflowSettings
		});
	});

	describe('isCredentialUsableByNode', () => {
		const buildHelper = (credentialTypes: CredentialTypes) =>
			new CredentialsHelper(
				credentialTypes,
				mock<CredentialsOverwrites>(),
				mock<CredentialsRepository>(),
				mock<DynamicCredentialsProxy>(),
				mock<SecretsProviderConnectionRepository>(),
				mock<LicenseState>(),
				mock<ExternalSecretsConfig>(),
				mock<AiGatewayService>(),
				policyEnforcementService,
			);

		// The loader sets the class's `supportedNodes` to short names (e.g. "restrictedConsumer");
		// the FQ list (matching `nodeType`) comes from `credentialTypes.getSupportedNodes`.
		// Mocks split the two so the FQ-vs-short bug stays caught.
		const mockType = (overrides: Partial<ICredentialType>): ICredentialType =>
			({ name: 'restrictedApi', ...overrides }) as ICredentialType;

		const buildCredentialTypes = (typeDef: ICredentialType, supportedNodes: string[] = []) => {
			const credentialTypes = mock<CredentialTypes>();
			credentialTypes.getByName.mockReturnValue(typeDef);
			credentialTypes.getSupportedNodes.mockReturnValue(supportedNodes);
			return credentialTypes;
		};

		it('returns true when the credential type does not opt into restriction', () => {
			// no restrictToSupportedNodes — FQ list shouldn't even be consulted
			const credentialTypes = buildCredentialTypes(
				mockType({ supportedNodes: ['restrictedConsumer'] }),
				['n8n-nodes-base.restrictedConsumer'],
			);

			expect(
				buildHelper(credentialTypes).isCredentialUsableByNode(
					'restrictedApi',
					'n8n-nodes-base.httpRequest',
				),
			).toBe(true);
		});

		it('returns true when restricted and the node is in supportedNodes', () => {
			const credentialTypes = buildCredentialTypes(
				mockType({
					restrictToSupportedNodes: true,
					supportedNodes: ['restrictedConsumer'],
				}),
				['n8n-nodes-base.restrictedConsumer'],
			);

			expect(
				buildHelper(credentialTypes).isCredentialUsableByNode(
					'restrictedApi',
					'n8n-nodes-base.restrictedConsumer',
				),
			).toBe(true);
		});

		it('returns false when restricted and the node is NOT in supportedNodes', () => {
			const credentialTypes = buildCredentialTypes(
				mockType({
					restrictToSupportedNodes: true,
					supportedNodes: ['restrictedConsumer'],
				}),
				['n8n-nodes-base.restrictedConsumer'],
			);

			expect(
				buildHelper(credentialTypes).isCredentialUsableByNode(
					'restrictedApi',
					'n8n-nodes-base.httpRequest',
				),
			).toBe(false);
		});

		it('returns false when restricted and the FQ supportedNodes list is empty (fail-safe)', () => {
			const credentialTypes = buildCredentialTypes(
				mockType({ restrictToSupportedNodes: true }), // no supportedNodes
				[],
			);

			expect(
				buildHelper(credentialTypes).isCredentialUsableByNode(
					'restrictedApi',
					'n8n-nodes-base.restrictedConsumer',
				),
			).toBe(false);
		});

		it('returns true when the credential type is unknown (caller surfaces the real error)', () => {
			const credentialTypes = mock<CredentialTypes>();
			credentialTypes.getByName.mockImplementation(() => {
				throw new Error('Unknown credential type');
			});

			expect(
				buildHelper(credentialTypes).isCredentialUsableByNode('missing', 'n8n-nodes-base.anything'),
			).toBe(true);
		});
	});

	describe('credential isolation per workflow (GHC-7550)', () => {
		const credentialType = 'communityApi';

		const credentialDataA = { apiKey: 'key_account_A', accountId: 'pn_A' };
		const credentialDataB = { apiKey: 'key_account_B', accountId: 'pn_B' };

		const credEntityA = {
			id: 'cred-aaa',
			name: 'Account A Credential',
			type: credentialType,
			data: cipher.encryptWithInstanceKey(credentialDataA),
			isResolvable: false,
			resolverId: null,
			usageScope: 'project',
		} as CredentialsEntity;

		const credEntityB = {
			id: 'cred-bbb',
			name: 'Account B Credential',
			type: credentialType,
			data: cipher.encryptWithInstanceKey(credentialDataB),
			isResolvable: false,
			resolverId: null,
			usageScope: 'project',
		} as CredentialsEntity;

		const additionalData = {
			executionContext: undefined,
			workflowSettings: undefined,
			rootExecutionMode: 'manual',
		} as any;

		beforeEach(() => {
			vi.clearAllMocks();
			dynamicCredentialProxy.setResolverProvider(undefined as any);

			credentialsRepository.findOneByOrFail.mockImplementation(async (query: any) => {
				if (query.id === 'cred-aaa' && query.type === credentialType) return credEntityA;
				if (query.id === 'cred-bbb' && query.type === credentialType) return credEntityB;
				throw new EntityNotFoundError(CredentialsEntity, query);
			});
		});

		test('should return correct data for credential A when queried with ID A', async () => {
			const result = await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-aaa', name: 'Account A Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);

			expect(result).toEqual(credentialDataA);
			expect(result.apiKey).toBe('key_account_A');
			expect(result.accountId).toBe('pn_A');
		});

		test('should return correct data for credential B when queried with ID B', async () => {
			const result = await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-bbb', name: 'Account B Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);

			expect(result).toEqual(credentialDataB);
			expect(result.apiKey).toBe('key_account_B');
			expect(result.accountId).toBe('pn_B');
		});

		test('should isolate credentials when resolved sequentially (A then B then A)', async () => {
			const resultA1 = await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-aaa', name: 'Account A Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);

			const resultB = await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-bbb', name: 'Account B Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);

			const resultA2 = await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-aaa', name: 'Account A Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);

			expect(resultA1.apiKey).toBe('key_account_A');
			expect(resultB.apiKey).toBe('key_account_B');
			expect(resultA2.apiKey).toBe('key_account_A');
			expect(resultA1).toEqual(resultA2);
			expect(resultA1).not.toEqual(resultB);
		});

		test('should isolate credentials in production mode (non-manual)', async () => {
			const prodAdditionalData = {
				executionContext: undefined,
				workflowSettings: undefined,
				rootExecutionMode: undefined,
			} as any;

			const resultA = await credentialsHelper.getDecrypted(
				prodAdditionalData,
				{ id: 'cred-aaa', name: 'Account A Credential' },
				credentialType,
				'trigger',
				undefined,
				true,
			);

			const resultB = await credentialsHelper.getDecrypted(
				prodAdditionalData,
				{ id: 'cred-bbb', name: 'Account B Credential' },
				credentialType,
				'trigger',
				undefined,
				true,
			);

			expect(resultA.apiKey).toBe('key_account_A');
			expect(resultB.apiKey).toBe('key_account_B');
		});

		test('should isolate credentials when resolved concurrently', async () => {
			const [resultA, resultB] = await Promise.all([
				credentialsHelper.getDecrypted(
					additionalData,
					{ id: 'cred-aaa', name: 'Account A Credential' },
					credentialType,
					'manual',
					undefined,
					true,
				),
				credentialsHelper.getDecrypted(
					additionalData,
					{ id: 'cred-bbb', name: 'Account B Credential' },
					credentialType,
					'manual',
					undefined,
					true,
				),
			]);

			expect(resultA.apiKey).toBe('key_account_A');
			expect(resultB.apiKey).toBe('key_account_B');
		});

		test('should use credential ID for lookup, not credential name', async () => {
			await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-aaa', name: 'Account A Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);

			expect(credentialsRepository.findOneByOrFail).toHaveBeenCalledWith({
				id: 'cred-aaa',
				type: credentialType,
			});
		});

		test('credential B save should not affect subsequent resolution of credential A', async () => {
			const resultA_before = await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-aaa', name: 'Account A Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);

			// Simulate saving credential B with updated data (re-encrypt with new values)
			const updatedDataB = { apiKey: 'key_account_B_UPDATED', accountId: 'pn_B_UPDATED' };
			credEntityB.data = cipher.encryptWithInstanceKey(updatedDataB);

			const resultA_after = await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-aaa', name: 'Account A Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);

			expect(resultA_before.apiKey).toBe('key_account_A');
			expect(resultA_after.apiKey).toBe('key_account_A');
			expect(resultA_before).toEqual(resultA_after);

			// Verify B returns updated data
			const resultB = await credentialsHelper.getDecrypted(
				additionalData,
				{ id: 'cred-bbb', name: 'Account B Credential' },
				credentialType,
				'manual',
				undefined,
				true,
			);
			expect(resultB.apiKey).toBe('key_account_B_UPDATED');
		});
	});

	describe('preAuthentication token caching', () => {
		// Proves the framework performs the JWT login only when the cached token is
		// missing or expired, so chained Salesforce actions reuse one session instead
		// of authenticating on every request. The login is the credential's
		// `preAuthentication` hook, which we observe through a counting token request.
		const { privateKey } = generateKeyPairSync('rsa', {
			modulusLength: 2048,
			publicKeyEncoding: { type: 'spki', format: 'pem' },
			privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
		});

		const salesforceJwt = new SalesforceJwtApi();

		const node: INode = {
			id: 'uuid-sf',
			name: 'Salesforce',
			type: 'n8n-nodes-base.salesforce',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			credentials: { salesforceJwtApi: { id: 'sf-cred', name: 'Salesforce JWT' } },
		};

		const helpers = mock<IHttpRequestHelper>();
		let updateSpy: MockInstance;
		let getSpy: MockInstance;
		let credentials: ICredentialDataDecryptedObject;

		beforeEach(() => {
			vi.clearAllMocks();
			mockNodesAndCredentials.getCredential
				.calledWith('salesforceJwtApi')
				.mockReturnValue({ type: salesforceJwt, sourcePath: '' });

			let logins = 0;
			// eslint-disable-next-line @typescript-eslint/require-await
			mockTokenRequest.mockImplementation(async () => ({
				access_token: `TOKEN_${++logins}`,
				instance_url: 'https://acme.my.salesforce.com',
			}));

			// Stub persistence so the test does not touch the DB. The returned token is
			// what the request helper merges back into the in-memory credentials for the
			// next request (see httpRequestWithAuthentication).
			updateSpy = vi.spyOn(credentialsHelper, 'updateCredentials').mockResolvedValue();
			// preAuthentication reads the raw stored credential before caching the token.
			getSpy = vi.spyOn(credentialsHelper, 'getCredentials').mockResolvedValue(
				mock<Credentials>({
					getData: vi.fn().mockResolvedValue({
						accessToken: '',
						instanceUrl: '',
						clientId: 'connected-app-client-id',
						username: 'user@example.com',
						privateKey,
						environment: 'production',
					}),
				}),
			);

			credentials = {
				accessToken: '',
				instanceUrl: '',
				clientId: 'connected-app-client-id',
				username: 'user@example.com',
				privateKey,
				environment: 'production',
			};
		});

		afterEach(() => {
			updateSpy.mockRestore();
			getSpy.mockRestore();
		});

		test('logs in once and reuses the cached token across requests', async () => {
			// Request 1: no cached token → exactly one login.
			const first = await credentialsHelper.preAuthentication(
				helpers,
				credentials,
				'salesforceJwtApi',
				node,
				false,
			);

			expect(mockTokenRequest).toHaveBeenCalledTimes(1);
			expect(mockTokenRequest).toHaveBeenCalledWith(
				expect.objectContaining({
					method: 'POST',
					url: 'https://login.salesforce.com/services/oauth2/token',
				}),
			);
			expect(first).toMatchObject({
				accessToken: 'TOKEN_1',
				instanceUrl: 'https://acme.my.salesforce.com',
			});
			// The token would be persisted so the next request reads it back.
			expect(updateSpy).toHaveBeenCalledTimes(1);

			// preAuthentication merges the token into the in-memory credentials, exactly
			// as the request helper does before the next request.
			Object.assign(credentials, first);

			// Requests 2 and 3 already have a token → no further logins.
			const second = await credentialsHelper.preAuthentication(
				helpers,
				credentials,
				'salesforceJwtApi',
				node,
				false,
			);
			const third = await credentialsHelper.preAuthentication(
				helpers,
				credentials,
				'salesforceJwtApi',
				node,
				false,
			);

			expect(second).toBeUndefined();
			expect(third).toBeUndefined();
			// Still only the single login from request 1 across all three requests.
			expect(mockTokenRequest).toHaveBeenCalledTimes(1);
		});

		test('re-authenticates when the cached token is reported expired (e.g. after a 401)', async () => {
			await credentialsHelper.preAuthentication(
				helpers,
				credentials,
				'salesforceJwtApi',
				node,
				false,
			);
			expect(mockTokenRequest).toHaveBeenCalledTimes(1);
			expect(credentials.accessToken).toBe('TOKEN_1');

			// credentialsExpired = true mirrors the request helper's retry after a 401.
			const refreshed = await credentialsHelper.preAuthentication(
				helpers,
				credentials,
				'salesforceJwtApi',
				node,
				true,
			);

			expect(mockTokenRequest).toHaveBeenCalledTimes(2);
			expect(refreshed).toMatchObject({ accessToken: 'TOKEN_2' });
		});

		test('mints a token for the request only when the node carries no credentials', async () => {
			// A credential test passes the node without credentials: the posted values may
			// differ from the stored credential, so nothing is written back.
			credentials.accessToken = 'CACHED';
			const refreshed = await credentialsHelper.preAuthentication(
				helpers,
				credentials,
				'salesforceJwtApi',
				{ ...node, credentials: undefined },
				true,
			);

			expect(mockTokenRequest).toHaveBeenCalledTimes(1);
			expect(refreshed).toMatchObject({
				accessToken: 'TOKEN_1',
				instanceUrl: 'https://acme.my.salesforce.com',
			});
			expect(credentials.accessToken).toBe('TOKEN_1');
			expect(getSpy).not.toHaveBeenCalled();
			expect(updateSpy).not.toHaveBeenCalled();
		});
	});
	describe('preAuthentication domain restrictions', () => {
		// This layer attaches the policy; the outbound client enforces it.
		const wekan = new WekanApi();
		const httpRequest = vi.fn();
		const helpers = mock<IHttpRequestHelper>({ helpers: { httpRequest } });

		const storedCredentials = mock<Credentials>({ getData: vi.fn().mockResolvedValue({}) });

		const selfPolicingApi: ICredentialType = {
			name: 'selfPolicingApi',
			displayName: 'Self Policing API',
			properties: [],
			async preAuthentication(this: IHttpRequestHelper) {
				await this.helpers.httpRequest({
					method: 'POST',
					url: 'https://other.example/login',
					allowedDomains: 'other.example',
				});
				return { token: 'SESSION_TOKEN' };
			},
		};

		let updateSpy: MockInstance;

		const wekanNode: INode = {
			id: 'uuid-1',
			name: 'Node',
			type: 'n8n-nodes-base.noOp',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			credentials: { wekanApi: { id: 'cred-1', name: 'Credential' } },
		};

		const wekanCredentials = (overrides: ICredentialDataDecryptedObject = {}) => ({
			url: 'https://wekan.example.com',
			username: 'admin',
			password: 'secret',
			token: '',
			...overrides,
		});

		const exchange = async (overrides: ICredentialDataDecryptedObject = {}) =>
			await credentialsHelper.preAuthentication(
				helpers,
				wekanCredentials(overrides),
				'wekanApi',
				wekanNode,
				false,
			);

		// The spies below need no teardown: `restoreMocks` is enabled repo-wide.
		beforeEach(() => {
			vi.clearAllMocks();
			mockNodesAndCredentials.getCredential
				.calledWith('wekanApi')
				.mockReturnValue({ type: wekan, sourcePath: '' });
			mockNodesAndCredentials.getCredential
				.calledWith('selfPolicingApi')
				.mockReturnValue({ type: selfPolicingApi, sourcePath: '' });
			httpRequest.mockResolvedValue({ token: 'SESSION_TOKEN' });
			updateSpy = vi.spyOn(credentialsHelper, 'updateCredentials').mockResolvedValue();
			vi.spyOn(credentialsHelper, 'getCredentials').mockResolvedValue(storedCredentials);
		});

		test('binds the exchange to the allowlist the credential declares', async () => {
			const result = await exchange({
				allowedHttpRequestDomains: 'domains',
				allowedDomains: 'wekan.example.com',
			});

			expect(result).toMatchObject({ token: 'SESSION_TOKEN' });
			expect(httpRequest).toHaveBeenCalledWith(
				expect.objectContaining({
					url: requestUrl`https://wekan.example.com/users/login`,
					allowedDomains: 'wekan.example.com',
				}),
			);
		});

		test('binds the exchange for any host the credential names', async () => {
			await exchange({
				url: 'https://other.example',
				allowedHttpRequestDomains: 'domains',
				allowedDomains: 'wekan.example.com',
			});

			expect(httpRequest).toHaveBeenCalledWith(
				expect.objectContaining({
					url: requestUrl`https://other.example/users/login`,
					allowedDomains: 'wekan.example.com',
				}),
			);
		});

		test('leaves the request unrestricted when the credential declares no allowlist', async () => {
			await exchange();

			expect(httpRequest).toHaveBeenCalledWith({
				method: 'POST',
				url: requestUrl`https://wekan.example.com/users/login`,
				body: { username: 'admin', password: 'secret' },
			});
		});

		test('still authenticates when the credential is scoped out of HTTP Request nodes', async () => {
			const result = await exchange({ allowedHttpRequestDomains: 'none' });

			expect(result).toMatchObject({ token: 'SESSION_TOKEN' });
			expect(httpRequest).toHaveBeenCalledWith(
				expect.not.objectContaining({ allowedDomains: expect.anything() }),
			);
		});

		test('refuses the exchange when the allowlist was left empty', async () => {
			await expect(
				exchange({ allowedHttpRequestDomains: 'domains', allowedDomains: '   ' }),
			).rejects.toThrow('No allowed domains specified');

			expect(httpRequest).not.toHaveBeenCalled();
			expect(updateSpy).not.toHaveBeenCalled();
		});

		test('does not refuse a hook that issues no request of its own', async () => {
			const inMemoryApi: ICredentialType = {
				name: 'inMemoryApi',
				displayName: 'In Memory API',
				properties: [],
				// eslint-disable-next-line @typescript-eslint/require-await
				async preAuthentication(this: IHttpRequestHelper) {
					return { oauthTokenData: { access_token: 'transformed' } };
				},
			};

			mockNodesAndCredentials.getCredential
				.calledWith('inMemoryApi')
				.mockReturnValue({ type: inMemoryApi, sourcePath: '' });

			const result = await credentialsHelper.runPreAuthentication(
				helpers,
				{ allowedHttpRequestDomains: 'domains', allowedDomains: '' },
				'inMemoryApi',
			);

			expect(result).toMatchObject({ oauthTokenData: { access_token: 'transformed' } });
			expect(httpRequest).not.toHaveBeenCalled();
		});

		test('refuses to combine the credential allowlist with one the hook set itself', async () => {
			await expect(
				credentialsHelper.runPreAuthentication(
					helpers,
					{ allowedHttpRequestDomains: 'domains', allowedDomains: 'wekan.example.com' },
					'selfPolicingApi',
				),
			).rejects.toThrow('cannot be combined');
		});

		test('leaves that allowlist alone when the credential declares none', async () => {
			await credentialsHelper.runPreAuthentication(helpers, {}, 'selfPolicingApi');

			expect(httpRequest).toHaveBeenCalledWith(
				expect.objectContaining({ allowedDomains: 'other.example' }),
			);
		});

		test('hides request methods it does not wrap', async () => {
			const unwrapped = vi.fn();
			let reachable: unknown;

			const probingApi: ICredentialType = {
				name: 'probingApi',
				displayName: 'Probing API',
				properties: [],
				// eslint-disable-next-line @typescript-eslint/require-await
				async preAuthentication(this: IHttpRequestHelper) {
					reachable = (this.helpers as unknown as Record<string, unknown>).request;
					return { token: 'SESSION_TOKEN' };
				},
			};

			mockNodesAndCredentials.getCredential
				.calledWith('probingApi')
				.mockReturnValue({ type: probingApi, sourcePath: '' });

			await credentialsHelper.runPreAuthentication(
				{ helpers: { httpRequest, request: unwrapped } } as unknown as IHttpRequestHelper,
				{ allowedHttpRequestDomains: 'domains', allowedDomains: 'wekan.example.com' },
				'probingApi',
			);

			expect(reachable).toBeUndefined();
			expect(unwrapped).not.toHaveBeenCalled();
		});

		test('binds the non-persisting entry point the same way', async () => {
			await credentialsHelper.runPreAuthentication(
				helpers,
				wekanCredentials({
					allowedHttpRequestDomains: 'domains',
					allowedDomains: 'wekan.example.com',
				}),
				'wekanApi',
			);

			expect(httpRequest).toHaveBeenCalledWith(
				expect.objectContaining({ allowedDomains: 'wekan.example.com' }),
			);
		});
	});

	describe('preAuthentication expression preservation', () => {
		// A credential field holding an expression must survive a manual/test run.
		// preAuthentication resolves the expression to a static value for the run and
		// caches the fetched token; it must persist only the token, leaving the raw
		// expression in the stored credential so later runs stay dynamic.
		const expressionText = "={{ $('Webhook').item.json.body.installation.id }}";

		// Mimics a credential whose preAuthentication spreads the resolved credentials
		// back into its output (the GitHub App shape) — the strictest case, since the
		// resolved value is present in `output` itself.
		class SpreadingExpirableApi implements ICredentialType {
			name = 'spreadingExpirableApi';

			displayName = 'Spreading Expirable API';

			properties: INodeProperties[] = [
				{ displayName: 'Installation ID', name: 'installationId', type: 'string', default: '' },
				{
					displayName: 'Access Token',
					name: 'accessToken',
					type: 'hidden',
					typeOptions: { expirable: true },
					default: '',
				},
			];

			// eslint-disable-next-line @typescript-eslint/require-await
			async preAuthentication(
				this: IHttpRequestHelper,
				credentials: ICredentialDataDecryptedObject,
			): Promise<ICredentialDataDecryptedObject> {
				return { ...credentials, accessToken: 'NEW_TOKEN' };
			}

			authenticate: IAuthenticateGeneric = { type: 'generic', properties: {} };
		}

		const spreadingCred = new SpreadingExpirableApi();

		const node: INode = {
			id: 'uuid-spread',
			name: 'Node',
			type: 'n8n-nodes-base.noOp',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			credentials: { spreadingExpirableApi: { id: 'cred-1', name: 'Cred' } },
		};

		const helpers = mock<IHttpRequestHelper>();
		let updateSpy: MockInstance;
		let getSpy: MockInstance;

		beforeEach(() => {
			vi.clearAllMocks();
			mockNodesAndCredentials.getCredential
				.calledWith('spreadingExpirableApi')
				.mockReturnValue({ type: spreadingCred, sourcePath: '' });

			updateSpy = vi.spyOn(credentialsHelper, 'updateCredentials').mockResolvedValue();
			// The raw stored credential keeps the expression; getData() returns it verbatim.
			getSpy = vi.spyOn(credentialsHelper, 'getCredentials').mockResolvedValue(
				mock<Credentials>({
					getData: vi.fn().mockResolvedValue({ installationId: expressionText, accessToken: '' }),
				}),
			);
		});

		afterEach(() => {
			updateSpy.mockRestore();
			getSpy.mockRestore();
		});

		test('persists only the fetched token and keeps the stored expression intact', async () => {
			// The credentials the helper receives are already expression-resolved for
			// this run: installationId is the static value the expression evaluated to.
			const resolved: ICredentialDataDecryptedObject = {
				installationId: '12345',
				accessToken: '',
			};

			const result = await credentialsHelper.preAuthentication(
				helpers,
				resolved,
				'spreadingExpirableApi',
				node,
				false,
			);

			expect(updateSpy).toHaveBeenCalledTimes(1);
			expect(updateSpy).toHaveBeenCalledWith(
				node.credentials!.spreadingExpirableApi,
				'spreadingExpirableApi',
				{ installationId: expressionText, accessToken: 'NEW_TOKEN' },
			);
			expect(result).toMatchObject({ accessToken: 'NEW_TOKEN' });
		});
	});

	describe('getDecrypted', () => {
		const nodeCredentials: INodeCredentialsDetails = {
			id: 'cred-policy',
			name: 'Policy Test Credential',
		};

		const credentialEntity = {
			id: 'cred-policy',
			name: 'Policy Test Credential',
			type: 'testApi',
			data: cipher.encryptWithInstanceKey({ apiKey: 'test' }),
			isResolvable: false,
			usageScope: 'project',
		} as CredentialsEntity;

		const executeDataFor = (nodeType: string): IExecuteData => ({
			node: {
				id: nodeType,
				name: nodeType,
				type: nodeType,
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			data: {},
			source: null,
		});

		let helper: CredentialsHelper;

		beforeEach(() => {
			vi.clearAllMocks();
			credentialsRepository.findOneByOrFail.mockResolvedValue(credentialEntity);
			policyEnforcementService.enforceCredentialDecrypt.mockResolvedValue(mock());
			helper = new CredentialsHelper(
				new CredentialTypes(mockNodesAndCredentials),
				mock(),
				credentialsRepository,
				dynamicCredentialProxy,
				secretsProviderRepository,
				licenseState,
				externalSecretsConfig,
				mock<AiGatewayService>(),
				policyEnforcementService,
			);
		});

		describe('managed credential access', () => {
			const useManagedCredential = (type: string) => {
				credentialsRepository.findOneByOrFail.mockResolvedValue(
					mock<CredentialsEntity>({
						...credentialEntity,
						type,
						isManaged: true,
					}),
				);
			};

			test.each([
				['openAiApi', 'n8n-nodes-base.httpRequest'],
				['slackApi', 'n8n-nodes-base.httpRequest'],
			])(
				'does not resolve managed %s credentials for full-access nodes',
				async (credentialType, nodeType) => {
					useManagedCredential(credentialType);

					await expect(
						helper.getDecrypted(
							mock<IWorkflowExecuteAdditionalData>(),
							nodeCredentials,
							credentialType,
							'manual',
							executeDataFor(nodeType),
							true,
						),
					).rejects.toThrow('Managed credentials are not supported by this node');
					expect(policyEnforcementService.enforceCredentialDecrypt).not.toHaveBeenCalled();
				},
			);

			test.each([
				['managed credentials in regular nodes', 'slackApi', 'n8n-nodes-base.slack'],
				['managed OpenAI credentials in regular nodes', 'openAiApi', 'n8n-nodes-base.openAi'],
			])('resolves %s', async (_scenario, credentialType, nodeType) => {
				useManagedCredential(credentialType);

				const result = await helper.getDecrypted(
					mock<IWorkflowExecuteAdditionalData>({
						projectId: 'proj-1',
						executionId: undefined,
						userId: undefined,
					}),
					nodeCredentials,
					credentialType,
					'manual',
					executeDataFor(nodeType),
					true,
				);

				expect(result).toEqual({ apiKey: 'test' });
				expect(policyEnforcementService.enforceCredentialDecrypt).toHaveBeenCalledExactlyOnceWith(
					{
						credentialType,
						credentialId: 'cred-policy',
						consumer: { nodeType },
						projectId: 'proj-1',
					},
					{ kind: 'system', reason: 'execution' },
				);
			});
		});

		describe('credentialDecrypt policy enforcement', () => {
			test('calls enforceCredentialDecrypt with the credential, consumer and project context', async () => {
				const executeData = {
					node: {
						name: 'Slack1',
						type: 'n8n-nodes-base.slack',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
					data: {},
					source: null,
				} as IExecuteData;

				const additionalData = mock<IWorkflowExecuteAdditionalData>({
					projectId: 'proj-1',
					executionId: 'exec-1',
					userId: 'user-1',
				});

				await helper.getDecrypted(
					additionalData,
					nodeCredentials,
					'testApi',
					'manual',
					executeData,
					true,
				);

				expect(policyEnforcementService.enforceCredentialDecrypt).toHaveBeenCalledExactlyOnceWith(
					{
						credentialType: 'testApi',
						credentialId: 'cred-policy',
						consumer: { nodeType: 'n8n-nodes-base.slack' },
						projectId: 'proj-1',
					},
					{ kind: 'system', reason: 'execution', executionId: 'exec-1' },
				);
			});

			test('names the user when the decrypt is outside a run, e.g. an OAuth flow', async () => {
				const additionalData = mock<IWorkflowExecuteAdditionalData>({
					projectId: undefined,
					executionId: undefined,
					userId: 'user-1',
				});

				await helper.getDecrypted(
					additionalData,
					nodeCredentials,
					'testApi',
					'internal',
					undefined,
					true,
				);

				expect(policyEnforcementService.enforceCredentialDecrypt).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					{ kind: 'user', user: { id: 'user-1' } },
				);
			});

			test('uses the actor the caller names over the derived one', async () => {
				const additionalData = mock<IWorkflowExecuteAdditionalData>({
					projectId: undefined,
					executionId: undefined,
					userId: undefined,
				});

				await helper.getDecrypted(
					additionalData,
					nodeCredentials,
					'testApi',
					'internal',
					undefined,
					true,
					undefined,
					{ actor: { kind: 'system', reason: 'log-streaming' } },
				);

				expect(policyEnforcementService.enforceCredentialDecrypt).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					{ kind: 'system', reason: 'log-streaming' },
				);
			});

			test('passes a null consumer when no node is asking, e.g. a credential test', async () => {
				const additionalData = mock<IWorkflowExecuteAdditionalData>({
					projectId: undefined,
					executionId: undefined,
					userId: undefined,
				});

				await helper.getDecrypted(
					additionalData,
					nodeCredentials,
					'testApi',
					'manual',
					undefined,
					true,
				);

				expect(policyEnforcementService.enforceCredentialDecrypt).toHaveBeenCalledExactlyOnceWith(
					expect.objectContaining({ consumer: null, projectId: null }),
					{ kind: 'system', reason: 'execution' },
				);
			});

			test('resolves the credential before enforcing the policy check', async () => {
				const callOrder: string[] = [];
				credentialsRepository.findOneByOrFail.mockImplementation(async () => {
					callOrder.push('findOneByOrFail');
					return credentialEntity;
				});
				policyEnforcementService.enforceCredentialDecrypt.mockImplementation(async () => {
					callOrder.push('enforceCredentialDecrypt');
					return await mock();
				});

				await helper.getDecrypted(
					mock<IWorkflowExecuteAdditionalData>(),
					nodeCredentials,
					'testApi',
					'manual',
					undefined,
					true,
				);

				expect(callOrder).toEqual(['findOneByOrFail', 'enforceCredentialDecrypt']);
			});

			test('blocks decryption when the policy check throws', async () => {
				const violation = new Error('blocked by policy');
				policyEnforcementService.enforceCredentialDecrypt.mockRejectedValueOnce(violation);

				await expect(
					helper.getDecrypted(
						mock<IWorkflowExecuteAdditionalData>(),
						nodeCredentials,
						'testApi',
						'manual',
					),
				).rejects.toThrow(violation);
			});

			test('decryption behavior is unchanged when the policy check clears', async () => {
				const result = await helper.getDecrypted(
					mock<IWorkflowExecuteAdditionalData>(),
					nodeCredentials,
					'testApi',
					'manual',
					undefined,
					true,
				);

				expect(result).toEqual({ apiKey: 'test' });
			});
		});
	});
});
