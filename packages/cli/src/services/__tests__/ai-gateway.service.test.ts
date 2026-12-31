import type { LicenseState } from '@n8n/backend-common';
import type { HttpRequestClient, OutboundHttp } from '@n8n/backend-network';
import type { GlobalConfig } from '@n8n/config';
import type { Person, PersonRepository, Project, User } from '@n8n/db';
import type { InstanceSettings } from 'n8n-core';
import type { Mock, Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { N8N_VERSION, AI_ASSISTANT_SDK_VERSION } from '@/constants';
import type { CredentialTypes } from '@/credential-types';
import { FeatureNotLicensedError } from '@/errors/feature-not-licensed.error';
import { BadRequestError, UserError } from '@n8n/errors';
import type { License } from '@/license';
import { parseMcpRegistryServer } from '@/modules/mcp-registry/registry/mcp-registry.types';
import { AiGatewayService } from '@/services/ai-gateway.service';
import type { OwnershipService } from '@/services/ownership.service';
import type { PostHogClient, UrlService } from '@n8n/backend-services';

const INSTANCE_BASE_URL = 'https://my-n8n.example.com';

const BASE_URL = 'http://gateway.test';
const INSTANCE_ID = 'test-instance-id';
const USER_ID = 'user-abc';
const LICENSE_CERT = 'cert-xyz';
const CONSUMER_ID = 'consumer-test-uuid';

const MOCK_GATEWAY_CONFIG = {
	nodes: [
		'@n8n/n8n-nodes-langchain.lmChatGoogleGemini',
		'@n8n/n8n-nodes-langchain.embeddingsGoogleGemini',
		'@n8n/n8n-nodes-langchain.googleGemini',
	],
	credentialTypes: ['googlePalmApi'],
	providerConfig: {
		googlePalmApi: { gatewayPath: '/v1/gateway/google', urlField: 'host', apiKeyField: 'apiKey' },
	},
};

/** A successful gateway response carrying the parsed body. */
function ok(body: unknown) {
	return { statusCode: 200, body };
}

/** A failed gateway response with the given status code. */
function fail(statusCode: number) {
	return { statusCode, body: {} };
}

let outboundHttp: Mocked<OutboundHttp>;
let requestMock: Mock;

function makeService({
	baseUrl = BASE_URL as string | null,
	aiGatewayEnabled = true,
	isAiGatewayLicensed = true,
	ownershipService = mock<OwnershipService>(),
	personRepository = mock<PersonRepository>({ findById: vi.fn().mockResolvedValue(null) }),
	urlService = mock<UrlService>({
		getInstanceBaseUrl: vi.fn().mockReturnValue(INSTANCE_BASE_URL),
	}),
	credentialTypes = mock<CredentialTypes>({
		recognizes: vi.fn().mockReturnValue(true),
		getParentTypes: vi.fn().mockReturnValue([]),
	}),
	postHogClient = mock<PostHogClient>(),
} = {}) {
	const globalConfig = {
		aiAssistant: { baseUrl: baseUrl ?? undefined },
		aiGateway: { enabled: aiGatewayEnabled },
	} as unknown as GlobalConfig;
	const license = mock<License>({
		loadCertStr: vi.fn().mockResolvedValue(LICENSE_CERT),
		getConsumerId: vi.fn().mockReturnValue(CONSUMER_ID),
	});
	const licenseState = mock<LicenseState>({
		isAiGatewayLicensed: vi.fn().mockReturnValue(isAiGatewayLicensed),
	});
	const instanceSettings = mock<InstanceSettings>({ instanceId: INSTANCE_ID });
	return new AiGatewayService(
		globalConfig,
		license,
		licenseState,
		instanceSettings,
		ownershipService,
		personRepository,
		urlService,
		outboundHttp,
		credentialTypes,
		postHogClient,
	);
}

/** Mock: config fetch succeeds, then credentials fetch returns a token. */
function mockConfigThenToken(token = 'mock-jwt-token') {
	requestMock
		.mockResolvedValueOnce(ok(MOCK_GATEWAY_CONFIG))
		.mockResolvedValueOnce(ok({ token, expiresIn: 3600 }));
}

describe('AiGatewayService', () => {
	beforeEach(() => {
		const httpClient = mock<HttpRequestClient>();
		requestMock = httpClient.request as Mock;
		outboundHttp = mock<OutboundHttp>();
		outboundHttp.requests.mockReturnValue(httpClient);
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('assertEnabled()', () => {
		it('allows licensed instances when the opt-out is not set', () => {
			expect(() => makeService().assertEnabled()).not.toThrow();
		});

		it('rejects instances that opt out', () => {
			expect(() => makeService({ aiGatewayEnabled: false }).assertEnabled()).toThrow(
				BadRequestError,
			);
		});
	});

	describe('getGatewayConfig()', () => {
		it('fetches and returns config from the gateway', async () => {
			requestMock.mockResolvedValueOnce(ok(MOCK_GATEWAY_CONFIG));
			const service = makeService();

			const result = await service.getGatewayConfig();

			expect(result).toEqual(MOCK_GATEWAY_CONFIG);
			expect(outboundHttp.requests).toHaveBeenCalledWith({ useDefaultSsrfPolicy: 'unsafe' });
			expect(requestMock).toHaveBeenCalledWith(
				expect.objectContaining({ method: 'GET', url: `${BASE_URL}/v1/gateway/config` }),
			);
		});

		it('caches config and does not re-fetch within TTL', async () => {
			requestMock.mockResolvedValue(ok(MOCK_GATEWAY_CONFIG));
			const service = makeService();

			await service.getGatewayConfig();
			await service.getGatewayConfig();

			expect(requestMock).toHaveBeenCalledTimes(1);
		});

		it('throws UserError when baseUrl is not configured', async () => {
			const service = makeService({ baseUrl: null });
			await expect(service.getGatewayConfig()).rejects.toThrow(UserError);
		});

		it('throws UserError when gateway returns non-ok status', async () => {
			requestMock.mockResolvedValueOnce(fail(503));
			const service = makeService();
			await expect(service.getGatewayConfig()).rejects.toThrow(UserError);
		});

		it('throws UserError when gateway returns invalid config shape', async () => {
			requestMock.mockResolvedValueOnce(ok({ nodes: 'not-an-array' }));
			const service = makeService();
			await expect(service.getGatewayConfig()).rejects.toThrow(UserError);
		});

		it('throws UserError when providerConfig is null', async () => {
			requestMock.mockResolvedValueOnce(
				ok({ nodes: [], credentialTypes: [], providerConfig: null }),
			);
			const service = makeService();
			await expect(service.getGatewayConfig()).rejects.toThrow(UserError);
		});
	});

	// Experiment cleanup (171_gateway_credits_adoption_nudges)
	describe('isOwnCredentialBackupEnabled()', () => {
		const withVariant = (read: () => Promise<unknown>) =>
			makeService({
				postHogClient: mock<PostHogClient>({
					getFeatureFlagForInstance: vi.fn().mockImplementation(read),
				}),
			});

		it('returns true only in the variant of the experiment', async () => {
			await expect(withVariant(async () => 'variant').isOwnCredentialBackupEnabled()).resolves.toBe(
				true,
			);
			for (const value of ['control', undefined, false, true]) {
				await expect(withVariant(async () => value).isOwnCredentialBackupEnabled()).resolves.toBe(
					false,
				);
			}
		});

		it('returns false when PostHog fails', async () => {
			const service = withVariant(async () => {
				throw new Error('PostHog is down');
			});
			await expect(service.isOwnCredentialBackupEnabled()).resolves.toBe(false);
		});
	});
	// EOF Experiment cleanup

	describe('isAvailable()', () => {
		it('returns available:false when n8n Connect is not enabled', async () => {
			const service = makeService({ aiGatewayEnabled: false });

			const result = await service.isAvailable();

			expect(result).toEqual({ available: false });
			expect(requestMock).not.toHaveBeenCalled();
		});

		it('returns available:false when the AI Gateway is not licensed', async () => {
			const service = makeService({ isAiGatewayLicensed: false });

			const result = await service.isAvailable();

			expect(result).toEqual({ available: false });
			expect(requestMock).not.toHaveBeenCalled();
		});

		it('returns available:false when baseUrl is not configured', async () => {
			const service = makeService({ baseUrl: null });

			const result = await service.isAvailable();

			expect(result).toEqual({ available: false });
		});

		it('returns available:false when the gateway request fails (fail open)', async () => {
			requestMock.mockResolvedValueOnce(fail(503));
			const service = makeService();

			const result = await service.isAvailable();

			expect(result).toEqual({ available: false });
		});

		it('returns available:true with config when enabled and gateway responds', async () => {
			requestMock.mockResolvedValueOnce(ok(MOCK_GATEWAY_CONFIG));
			const service = makeService();

			const result = await service.isAvailable();

			expect(result).toEqual({ available: true, config: MOCK_GATEWAY_CONFIG });
		});
	});

	describe('getSyntheticCredential()', () => {
		it('throws FeatureNotLicensedError when the AI Gateway is not licensed', async () => {
			const service = makeService({ isAiGatewayLicensed: false });
			await expect(
				service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID }),
			).rejects.toThrow(FeatureNotLicensedError);
		});

		it('throws when n8n Connect is not enabled', async () => {
			const service = makeService({ aiGatewayEnabled: false });
			await expect(
				service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID }),
			).rejects.toThrow('Gateway credits are not enabled on this instance.');
		});

		it('throws UserError when baseUrl is not configured', async () => {
			const service = makeService({ baseUrl: null });
			await expect(
				service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID }),
			).rejects.toThrow(UserError);
		});

		it('throws UserError for unsupported credential type', async () => {
			requestMock.mockResolvedValueOnce(ok(MOCK_GATEWAY_CONFIG));
			const service = makeService();
			await expect(
				service.getSyntheticCredential({ credentialType: 'openAiApi', userId: USER_ID }),
			).rejects.toThrow(UserError);
		});

		it('throws UserError when the node type is not covered by the gateway, even for a served credential type', async () => {
			requestMock.mockResolvedValueOnce(
				ok({
					...MOCK_GATEWAY_CONFIG,
					credentialTypes: [...MOCK_GATEWAY_CONFIG.credentialTypes, 'openAiApi'],
					providerConfig: {
						...MOCK_GATEWAY_CONFIG.providerConfig,
						openAiApi: {
							gatewayPath: '/v1/gateway/openai',
							urlField: 'url',
							apiKeyField: 'apiKey',
						},
					},
				}),
			);
			const service = makeService();
			await expect(
				service.getSyntheticCredential({
					credentialType: 'openAiApi',
					userId: USER_ID,
					node: {
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 4.5,
						parameters: {},
					},
				}),
			).rejects.toThrow(UserError);
		});

		it('returns synthetic credential with apiKey (JWT) and host (gateway URL)', async () => {
			mockConfigThenToken('mock-jwt-token');
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/google`,
			});
		});

		it('fetches token from gateway with HeadersMetadataDto headers and licenseCert body', async () => {
			mockConfigThenToken();
			const service = makeService();

			await service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID });

			expect(requestMock).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					method: 'POST',
					url: `${BASE_URL}/v1/gateway/credentials`,
					headers: {
						'Content-Type': 'application/json',
						'x-user-id': USER_ID,
						'x-consumer-id': CONSUMER_ID,
						'x-sdk-version': AI_ASSISTANT_SDK_VERSION,
						'x-n8n-version': N8N_VERSION,
						'x-instance-id': INSTANCE_ID,
					},
					body: { licenseCert: LICENSE_CERT, instanceUrl: INSTANCE_BASE_URL },
				}),
			);
		});

		it('includes instanceUrl in token body', async () => {
			mockConfigThenToken();
			const service = makeService();

			await service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID });

			const body = requestMock.mock.calls[1][0].body as { instanceUrl: string };
			expect(body.instanceUrl).toBe(INSTANCE_BASE_URL);
		});

		it('includes userEmail and userName in token body when the user is a person', async () => {
			const personRepository = mock<PersonRepository>({
				findById: vi
					.fn()
					.mockResolvedValue(
						mock<Person>({ email: 'alice@example.com', firstName: 'Alice', lastName: 'Smith' }),
					),
			});
			mockConfigThenToken();
			const service = makeService({ personRepository });

			await service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID });

			expect(requestMock).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					url: `${BASE_URL}/v1/gateway/credentials`,
					body: {
						licenseCert: LICENSE_CERT,
						userEmail: 'alice@example.com',
						userName: 'Alice Smith',
						instanceUrl: INSTANCE_BASE_URL,
					},
				}),
			);
		});

		it('omits userName from token body when user has no first or last name', async () => {
			const personRepository = mock<PersonRepository>({
				findById: vi
					.fn()
					.mockResolvedValue(
						mock<Person>({ email: 'alice@example.com', firstName: '', lastName: '' }),
					),
			});
			mockConfigThenToken();
			const service = makeService({ personRepository });

			await service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID });

			const body = requestMock.mock.calls[1][0].body as { userEmail: string; userName?: string };
			expect(body.userEmail).toBe('alice@example.com');
			expect(body.userName).toBeUndefined();
		});

		it('omits userEmail and userName from token body when the user is not found or is a service account', async () => {
			mockConfigThenToken();
			const service = makeService(); // personRepository returns null by default

			await service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID });

			const body = requestMock.mock.calls[1][0].body as Record<string, unknown>;
			expect(body).toEqual({ licenseCert: LICENSE_CERT, instanceUrl: INSTANCE_BASE_URL });
		});

		it('caches config and token — second call makes no additional fetches', async () => {
			mockConfigThenToken();
			const service = makeService();

			await service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID });
			await service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID });

			// Config + credentials fetched once each; both cached on second call
			expect(requestMock).toHaveBeenCalledTimes(2);
		});

		it('throws UserError when config gateway returns non-ok status', async () => {
			requestMock.mockResolvedValueOnce(fail(503));
			const service = makeService();
			await expect(
				service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID }),
			).rejects.toThrow(UserError);
		});

		it('resolves userId from projectId when userId is absent', async () => {
			const ownershipService = mock<OwnershipService>();
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValue(
				mock<User>({ id: 'owner-from-project' }),
			);
			mockConfigThenToken();
			const service = makeService({ ownershipService });

			await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: undefined,
				projectId: 'project-123',
			});

			expect(ownershipService.getPersonalProjectOwnerCached).toHaveBeenCalledWith('project-123');
			expect(requestMock).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `${BASE_URL}/v1/gateway/credentials`,
					headers: expect.objectContaining({ 'x-user-id': 'owner-from-project' }),
				}),
			);
		});

		it('resolves userId from workflowId when userId and projectId are absent', async () => {
			const ownershipService = mock<OwnershipService>();
			ownershipService.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-from-wf' }),
			);
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValue(
				mock<User>({ id: 'owner-from-workflow' }),
			);
			mockConfigThenToken();
			const service = makeService({ ownershipService });

			await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: undefined,
				workflowId: 'workflow-abc',
			});

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('workflow-abc');
			expect(ownershipService.getPersonalProjectOwnerCached).toHaveBeenCalledWith(
				'project-from-wf',
			);
			expect(requestMock).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `${BASE_URL}/v1/gateway/credentials`,
					headers: expect.objectContaining({ 'x-user-id': 'owner-from-workflow' }),
				}),
			);
		});

		it('falls back to instance owner when project has no personal owner (team project)', async () => {
			const ownershipService = mock<OwnershipService>();
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValue(null);
			ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'instance-owner-id' }));
			mockConfigThenToken();
			const service = makeService({ ownershipService });

			await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: undefined,
				projectId: 'project-123',
			});

			expect(ownershipService.getInstanceOwner).toHaveBeenCalled();
			expect(requestMock).toHaveBeenCalledWith(
				expect.objectContaining({
					url: `${BASE_URL}/v1/gateway/credentials`,
					headers: expect.objectContaining({ 'x-user-id': 'instance-owner-id' }),
				}),
			);
		});

		it('throws UserError when getInstanceOwner throws (no instance owner found)', async () => {
			const ownershipService = mock<OwnershipService>();
			ownershipService.getPersonalProjectOwnerCached.mockResolvedValue(null);
			ownershipService.getInstanceOwner.mockRejectedValue(new Error('No owner found'));
			mockConfigThenToken();
			const service = makeService({ ownershipService });

			await expect(
				service.getSyntheticCredential({
					credentialType: 'googlePalmApi',
					userId: undefined,
					projectId: 'project-123',
				}),
			).rejects.toThrow('Failed to resolve user for Gateway credits attribution.');
		});

		it('embeds executionId and workflowId in gateway URL when both are provided', async () => {
			mockConfigThenToken();
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: '29021',
				workflowId: 'R9JFXwkUCL1jZBuw',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/exec/29021/R9JFXwkUCL1jZBuw/google`,
			});
		});

		it('appends an explicit projectId to the workflow segment (| encoded as %7C)', async () => {
			mockConfigThenToken();
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: '29021',
				workflowId: 'R9JFXwkUCL1jZBuw',
				projectId: 'nr6r2FfB0mVeqZP1',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/exec/29021/R9JFXwkUCL1jZBuw%7Cnr6r2FfB0mVeqZP1/google`,
			});
		});

		it('derives projectId from workflow ownership when not explicitly provided', async () => {
			const ownershipService = mock<OwnershipService>();
			ownershipService.getWorkflowProjectCached.mockResolvedValue(
				mock<Project>({ id: 'project-from-wf' }),
			);
			mockConfigThenToken();
			const service = makeService({ ownershipService });

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: '29021',
				workflowId: 'R9JFXwkUCL1jZBuw',
			});

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('R9JFXwkUCL1jZBuw');
			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/exec/29021/R9JFXwkUCL1jZBuw%7Cproject-from-wf/google`,
			});
		});

		it('keeps workflow-only gateway URL when workflow ownership lookup fails', async () => {
			const ownershipService = mock<OwnershipService>();
			ownershipService.getWorkflowProjectCached.mockRejectedValue(new Error('Workflow not found'));
			mockConfigThenToken();
			const service = makeService({ ownershipService });

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: '29021',
				workflowId: 'R9JFXwkUCL1jZBuw',
			});

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('R9JFXwkUCL1jZBuw');
			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/exec/29021/R9JFXwkUCL1jZBuw/google`,
			});
		});

		it('uses standard gateway URL when executionId is absent', async () => {
			mockConfigThenToken();
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				workflowId: 'R9JFXwkUCL1jZBuw',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/google`,
			});
		});

		it('uses standard gateway URL when workflowId is absent', async () => {
			mockConfigThenToken();
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: '29021',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/google`,
			});
		});

		it('URL-encodes executionId and workflowId in the gateway URL', async () => {
			mockConfigThenToken();
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: 'exec/with/slashes',
				workflowId: 'wf with spaces',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/exec/exec%2Fwith%2Fslashes/wf%20with%20spaces/google`,
			});
		});

		it('embeds agentId under the literal "agent" execution segment when no workflowId', async () => {
			mockConfigThenToken();
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				agentId: 'AG123',
				projectId: 'nr6r2FfB0mVeqZP1',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/exec/agent/AG123%7Cnr6r2FfB0mVeqZP1/google`,
			});
		});

		it('embeds agentId without projectId when project is absent', async () => {
			mockConfigThenToken();
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				agentId: 'AG123',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/exec/agent/AG123/google`,
			});
		});

		it('prefers workflowId over agentId when both are provided', async () => {
			mockConfigThenToken();
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: '29021',
				workflowId: 'R9JFXwkUCL1jZBuw',
				agentId: 'AG123',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/v1/gateway/exec/29021/R9JFXwkUCL1jZBuw/google`,
			});
		});

		it('writes the token as OAuth2 token data for a credential that extends oAuth2Api', async () => {
			const oauth2Config = {
				...MOCK_GATEWAY_CONFIG,
				credentialTypes: ['zoomInfoPkceOAuth2Api'],
				providerConfig: {
					zoomInfoPkceOAuth2Api: {
						gatewayPath: '/v1/gateway/zoominfo',
						urlField: 'baseUrl',
						apiKeyField: 'apiKey',
					},
				},
			};
			requestMock
				.mockResolvedValueOnce(ok(oauth2Config))
				.mockResolvedValueOnce(ok({ token: 'mock-jwt-token', expiresIn: 3600 }));
			const credentialTypes = mock<CredentialTypes>({
				recognizes: vi.fn().mockReturnValue(true),
				getParentTypes: vi.fn().mockReturnValue(['oAuth2Api']),
			});
			const service = makeService({ credentialTypes });

			const result = await service.getSyntheticCredential({
				credentialType: 'zoomInfoPkceOAuth2Api',
				userId: USER_ID,
			});

			// `apiKeyField` is ignored: OAuth2 credentials only read `oauthTokenData`.
			expect(result).toEqual({
				oauthTokenData: { access_token: 'mock-jwt-token', token_type: 'Bearer' },
				baseUrl: `${BASE_URL}/v1/gateway/zoominfo`,
			});
			expect(credentialTypes.getParentTypes).toHaveBeenCalledWith('zoomInfoPkceOAuth2Api');
		});

		it('writes the token as OAuth2 token data for the base oAuth2Api type', async () => {
			const oauth2Config = {
				...MOCK_GATEWAY_CONFIG,
				credentialTypes: ['oAuth2Api'],
				providerConfig: {
					oAuth2Api: {
						gatewayPath: '/v1/gateway/generic',
						urlField: 'baseUrl',
						apiKeyField: 'apiKey',
					},
				},
			};
			requestMock
				.mockResolvedValueOnce(ok(oauth2Config))
				.mockResolvedValueOnce(ok({ token: 'mock-jwt-token', expiresIn: 3600 }));
			// The base type has no parent types.
			const credentialTypes = mock<CredentialTypes>({
				recognizes: vi.fn().mockReturnValue(true),
				getParentTypes: vi.fn().mockReturnValue([]),
			});
			const service = makeService({ credentialTypes });

			const result = await service.getSyntheticCredential({
				credentialType: 'oAuth2Api',
				userId: USER_ID,
			});

			expect(result).toEqual({
				oauthTokenData: { access_token: 'mock-jwt-token', token_type: 'Bearer' },
				baseUrl: `${BASE_URL}/v1/gateway/generic`,
			});
		});

		it('writes the token to apiKeyField for a credential that does not extend oAuth2Api', async () => {
			const apiKeyConfig = {
				...MOCK_GATEWAY_CONFIG,
				credentialTypes: ['someApi'],
				providerConfig: {
					someApi: {
						gatewayPath: '/v1/gateway/some',
						urlField: 'url',
						apiKeyField: 'apiKey',
					},
				},
			};
			requestMock
				.mockResolvedValueOnce(ok(apiKeyConfig))
				.mockResolvedValueOnce(ok({ token: 'mock-jwt-token', expiresIn: 3600 }));
			const credentialTypes = mock<CredentialTypes>({
				recognizes: vi.fn().mockReturnValue(true),
				getParentTypes: vi.fn().mockReturnValue(['someBaseApi']),
			});
			const service = makeService({ credentialTypes });

			const result = await service.getSyntheticCredential({
				credentialType: 'someApi',
				userId: USER_ID,
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				url: `${BASE_URL}/v1/gateway/some`,
			});
		});

		it('fans a single credential out to multiple gateway URLs when routing is present', async () => {
			const routingConfig = {
				...MOCK_GATEWAY_CONFIG,
				credentialTypes: ['browserbaseApi'],
				providerConfig: {
					browserbaseApi: {
						gatewayPath: '/v1/gateway/browserbase',
						urlField: 'baseUrl',
						apiKeyField: 'browserbaseApiKey',
						routing: {
							baseUrl: '/v1/gateway/browserbase',
							stagehandBaseUrl: '/v1/gateway/browserbaseStagehand',
						},
					},
				},
			};
			requestMock
				.mockResolvedValueOnce(ok(routingConfig))
				.mockResolvedValueOnce(ok({ token: 'mock-jwt-token', expiresIn: 3600 }));
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'browserbaseApi',
				userId: USER_ID,
			});

			expect(result).toEqual({
				browserbaseApiKey: 'mock-jwt-token',
				baseUrl: `${BASE_URL}/v1/gateway/browserbase`,
				stagehandBaseUrl: `${BASE_URL}/v1/gateway/browserbaseStagehand`,
			});
		});

		it('embeds exec context in every routed gateway URL', async () => {
			const routingConfig = {
				...MOCK_GATEWAY_CONFIG,
				credentialTypes: ['browserbaseApi'],
				providerConfig: {
					browserbaseApi: {
						gatewayPath: '/v1/gateway/browserbase',
						urlField: 'baseUrl',
						apiKeyField: 'browserbaseApiKey',
						routing: {
							baseUrl: '/v1/gateway/browserbase',
							stagehandBaseUrl: '/v1/gateway/browserbaseStagehand',
						},
					},
				},
			};
			requestMock
				.mockResolvedValueOnce(ok(routingConfig))
				.mockResolvedValueOnce(ok({ token: 'mock-jwt-token', expiresIn: 3600 }));
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'browserbaseApi',
				userId: USER_ID,
				executionId: '29021',
				workflowId: 'R9JFXwkUCL1jZBuw',
			});

			expect(result).toEqual({
				browserbaseApiKey: 'mock-jwt-token',
				baseUrl: `${BASE_URL}/v1/gateway/exec/29021/R9JFXwkUCL1jZBuw/browserbase`,
				stagehandBaseUrl: `${BASE_URL}/v1/gateway/exec/29021/R9JFXwkUCL1jZBuw/browserbaseStagehand`,
			});
		});

		it('embeds agent context in every routed gateway URL', async () => {
			const routingConfig = {
				...MOCK_GATEWAY_CONFIG,
				credentialTypes: ['browserbaseApi'],
				providerConfig: {
					browserbaseApi: {
						gatewayPath: '/v1/gateway/browserbase',
						urlField: 'baseUrl',
						apiKeyField: 'browserbaseApiKey',
						routing: {
							baseUrl: '/v1/gateway/browserbase',
							stagehandBaseUrl: '/v1/gateway/browserbaseStagehand',
						},
					},
				},
			};
			requestMock
				.mockResolvedValueOnce(ok(routingConfig))
				.mockResolvedValueOnce(ok({ token: 'mock-jwt-token', expiresIn: 3600 }));
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'browserbaseApi',
				userId: USER_ID,
				agentId: 'AG123',
				projectId: 'nr6r2FfB0mVeqZP1',
			});

			expect(result).toEqual({
				browserbaseApiKey: 'mock-jwt-token',
				baseUrl: `${BASE_URL}/v1/gateway/exec/agent/AG123%7Cnr6r2FfB0mVeqZP1/browserbase`,
				stagehandBaseUrl: `${BASE_URL}/v1/gateway/exec/agent/AG123%7Cnr6r2FfB0mVeqZP1/browserbaseStagehand`,
			});
		});

		it('uses standard gateway URL when gatewayPath does not start with the gateway prefix', async () => {
			const customConfig = {
				...MOCK_GATEWAY_CONFIG,
				providerConfig: {
					googlePalmApi: {
						...MOCK_GATEWAY_CONFIG.providerConfig.googlePalmApi,
						gatewayPath: '/other/v1/gateway/google',
					},
				},
			};
			requestMock
				.mockResolvedValueOnce(ok(customConfig))
				.mockResolvedValueOnce(ok({ token: 'mock-jwt-token', expiresIn: 3600 }));
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: '29021',
				workflowId: 'R9JFXwkUCL1jZBuw',
			});

			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/other/v1/gateway/google`,
			});
		});

		it('does not strip gateway prefix appearing mid-path when building exec URL', async () => {
			// gatewayPath contains the prefix string but NOT at the start —
			// the old .replace() would have corrupted the URL by stripping it from the middle.
			const customConfig = {
				...MOCK_GATEWAY_CONFIG,
				providerConfig: {
					googlePalmApi: {
						...MOCK_GATEWAY_CONFIG.providerConfig.googlePalmApi,
						gatewayPath: '/proxy/v1/gateway/google',
					},
				},
			};
			requestMock
				.mockResolvedValueOnce(ok(customConfig))
				.mockResolvedValueOnce(ok({ token: 'mock-jwt-token', expiresIn: 3600 }));
			const service = makeService();

			const result = await service.getSyntheticCredential({
				credentialType: 'googlePalmApi',
				userId: USER_ID,
				executionId: '29021',
				workflowId: 'R9JFXwkUCL1jZBuw',
			});

			// Path does not start with prefix → falls back to standard URL, prefix untouched
			expect(result).toEqual({
				apiKey: 'mock-jwt-token',
				host: `${BASE_URL}/proxy/v1/gateway/google`,
			});
		});

		it('throws UserError when gateway token response is missing token field', async () => {
			requestMock
				.mockResolvedValueOnce(ok(MOCK_GATEWAY_CONFIG))
				.mockResolvedValueOnce(ok({ expiresIn: 3600 })); // token missing
			const service = makeService();
			await expect(
				service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID }),
			).rejects.toThrow(UserError);
		});
	});

	describe('sendProviderRequest()', () => {
		const providerRequest = {
			provider: 'browserbaseBrowserUse',
			authHeaderKey: 'X-BB-API-Key',
			method: 'POST' as const,
			path: '/v1/sessions',
			body: { keepAlive: false },
			userId: USER_ID,
			attribution: { instanceAiThreadId: 'thread-1', instanceAiTaskId: 'task/1' },
		};
		const PROVIDER_URL = `${BASE_URL}/v1/gateway/exec/instance-ai/thread-1%7Ctask%2F1/browserbaseBrowserUse/v1/sessions`;

		/** The token request succeeds, then the provider request gets `response`. */
		function mockTokenThen(response: { statusCode: number; body: unknown }) {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'user-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(response);
		}

		it("sends the user's token to the provider through the instance-ai exec context URL", async () => {
			mockTokenThen(ok({ id: 'sess-1' }));

			const body = await makeService().sendProviderRequest(providerRequest);

			expect(body).toEqual({ id: 'sess-1' });
			expect(requestMock).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({
					url: `${BASE_URL}/v1/gateway/credentials`,
					headers: expect.objectContaining({ 'x-user-id': USER_ID }),
				}),
			);
			expect(requestMock).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					method: 'POST',
					url: PROVIDER_URL,
					headers: { 'X-BB-API-Key': 'user-jwt' },
					body: { keepAlive: false },
					json: true,
					disableFollowRedirect: true,
				}),
			);
		});

		it('sends the timeout with the token request and the provider request', async () => {
			mockTokenThen(ok({ id: 'sess-1' }));

			await makeService().sendProviderRequest({ ...providerRequest, timeoutMs: 30_000 });

			expect(requestMock).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({ url: `${BASE_URL}/v1/gateway/credentials`, timeout: 30_000 }),
			);
			expect(requestMock).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({ url: PROVIDER_URL, timeout: 30_000 }),
			);
		});

		it('sends no timeout with either request when none is given', async () => {
			mockTokenThen(ok({ id: 'sess-1' }));

			await makeService().sendProviderRequest(providerRequest);

			for (const [options] of requestMock.mock.calls) {
				expect(options).not.toHaveProperty('timeout');
			}
			expect(requestMock).toHaveBeenCalledTimes(2);
		});

		it('throws a UserError with the status code for a failed response', async () => {
			mockTokenThen(fail(503));

			const result = makeService().sendProviderRequest(providerRequest);

			await expect(result).rejects.toThrow(UserError);
			await expect(result).rejects.toThrow('Gateway credits request failed: HTTP 503');
		});

		it('throws the error that mapErrorResponse gives for a failed response', async () => {
			mockTokenThen({ statusCode: 402, body: { reason: 'no credits' } });
			const mapErrorResponse = vi.fn(() => new Error('mapped'));

			await expect(
				makeService().sendProviderRequest({ ...providerRequest, mapErrorResponse }),
			).rejects.toThrow('mapped');
			expect(mapErrorResponse).toHaveBeenCalledWith({
				statusCode: 402,
				body: { reason: 'no credits' },
			});
		});

		it.each(['', 'browserbase/../credentials', 'browserbase?x=1'])(
			'refuses the provider name "%s" without sending a request',
			async (provider) => {
				await expect(
					makeService().sendProviderRequest({ ...providerRequest, provider }),
				).rejects.toThrow('Invalid gateway provider name');
				expect(requestMock).not.toHaveBeenCalled();
			},
		);

		it('throws when gateway credits are not enabled', async () => {
			const service = makeService({ isAiGatewayLicensed: false });

			await expect(service.sendProviderRequest(providerRequest)).rejects.toThrow(
				'Gateway credits are not enabled on this instance',
			);
			expect(requestMock).not.toHaveBeenCalled();
		});
	});

	describe('fetchAiGatewayMcpServers()', () => {
		it('maps each AI Gateway MCP server to a valid registry row', async () => {
			requestMock.mockResolvedValueOnce(
				ok({
					servers: [
						{
							slug: 'firecrawl',
							name: 'com.n8n/n8n-connect-firecrawl-mcp',
							title: 'Firecrawl',
							description: 'Read the web',
							tagline: 'Read the web with Gateway credits',
							version: '1.0.0',
							updatedAt: '2026-09-17T10:00:00.000Z',
							websiteUrl: 'https://firecrawl.dev',
							icons: [
								{ src: 'https://firecrawl.dev/icon.svg', mimeType: 'image/x-unknown' },
								{ src: 'https://firecrawl.dev/dark.png', mimeType: 'image/png', theme: 'dark' },
							],
							tags: ['web'],
							tools: [
								{ name: 'firecrawl_scrape', title: 'Scrape', readOnlyHint: true },
								{ name: 'firecrawl_crawl', readOnlyHint: false },
								{ name: 'firecrawl_map' },
							],
						},
					],
				}),
			);

			const [row] = await makeService().fetchAiGatewayMcpServers();

			expect(parseMcpRegistryServer(row)).toEqual(row);
			expect(row).toMatchObject({
				slug: 'n8n-connect-firecrawl',
				authType: '__aiGatewayManaged',
				remotes: [{ type: 'streamable-http', url: `${BASE_URL}/v1/gateway/mcp/firecrawl` }],
				requiredCapabilities: ['n8n-connect'],
				isOfficial: false,
				websiteUrl: 'https://firecrawl.dev',
				tags: ['web'],
			});
			// An icon keeps a MIME type the registry accepts, and drops one it does not.
			expect(row.icons).toEqual([
				{ src: 'https://firecrawl.dev/icon.svg' },
				{ src: 'https://firecrawl.dev/dark.png', mimeType: 'image/png', theme: 'dark' },
			]);
			expect(row.tools).toEqual([
				{ name: 'firecrawl_scrape', title: 'Scrape', annotations: { readOnlyHint: true } },
				{ name: 'firecrawl_crawl', annotations: { readOnlyHint: false } },
				{ name: 'firecrawl_map' },
			]);
		});

		it('asks the AI Gateway to include actions', async () => {
			requestMock.mockResolvedValueOnce(ok({ servers: [] }));

			await makeService().fetchAiGatewayMcpServers();

			expect(requestMock).toHaveBeenCalledWith(
				expect.objectContaining({ url: `${BASE_URL}/v1/gateway/mcp-servers?actions=true` }),
			);
		});

		it.each([
			{ case: 'an action', kind: 'action', expected: 'action' },
			{ case: 'a vendor server', kind: undefined, expected: undefined },
			{ case: 'a kind this version does not know', kind: 'bundle', expected: undefined },
		])('marks the row of $case', async ({ kind, expected }) => {
			requestMock.mockResolvedValueOnce(
				ok({
					servers: [
						{
							slug: 'read-web-page',
							...(kind ? { kind } : {}),
							name: 'com.n8n/gateway-action-read-web-page',
							title: 'Read web page',
							description: 'Read one web page as clean markdown',
							tagline: 'Read a web page',
							version: '1.0.0',
							updatedAt: '2026-11-30T10:00:00.000Z',
							icons: [],
							tools: [{ name: 'read_web_page' }],
						},
					],
				}),
			);

			const [row] = await makeService().fetchAiGatewayMcpServers();

			expect(parseMcpRegistryServer(row)).toEqual(row);
			expect(row.aiGatewayKind).toBe(expected);
		});

		it.each([
			{
				case: 'with a website',
				provider: { name: 'Firecrawl', websiteUrl: 'https://firecrawl.dev' },
				expected: { name: 'Firecrawl', websiteUrl: 'https://firecrawl.dev' },
			},
			{
				case: 'without a website',
				provider: { name: 'Firecrawl' },
				expected: { name: 'Firecrawl' },
			},
			{ case: 'that the gateway does not name', provider: undefined, expected: undefined },
			{ case: 'with a null provider', provider: null, expected: undefined },
		])('keeps the provider of an action $case', async ({ provider, expected }) => {
			requestMock.mockResolvedValueOnce(
				ok({
					servers: [
						{
							slug: 'read-web-page',
							kind: 'action',
							name: 'com.n8n/gateway-action-read-web-page',
							title: 'Read web page',
							description: 'Read one web page as clean markdown',
							tagline: 'Read a web page',
							version: '1.0.0',
							updatedAt: '2026-11-30T10:00:00.000Z',
							icons: [],
							tools: [{ name: 'read_web_page' }],
							...(provider !== undefined ? { provider } : {}),
						},
					],
				}),
			);

			const [row] = await makeService().fetchAiGatewayMcpServers();

			expect(parseMcpRegistryServer(row)).toEqual(row);
			expect(row.provider).toEqual(expected);
		});

		it.each([
			{ case: 'does not match the contract', response: ok({ servers: [{ slug: 'firecrawl' }] }) },
			{ case: 'has a non-2xx status', response: fail(502) },
		])('rejects a response that $case', async ({ response }) => {
			requestMock.mockResolvedValueOnce(response);

			await expect(makeService().fetchAiGatewayMcpServers()).rejects.toThrow(UserError);
		});
	});

	describe('getSyntheticCredential() for an MCP server', () => {
		const credentialType = 'n8nConnectFirecrawlMcpAiGatewayApi';
		const mcpNode = {
			type: '@n8n/mcp-registry.n8nConnectFirecrawl',
			typeVersion: 1,
			parameters: {},
		};

		it.each([
			{ case: 'a registry MCP node', node: mcpNode },
			{ case: 'a call without a node (agent or discovery)', node: undefined },
		])('mints a token pinned to the AI Gateway host for $case', async ({ node }) => {
			requestMock.mockResolvedValueOnce(ok({ token: 'mcp-jwt', expiresIn: 3600 }));

			const result = await makeService().getSyntheticCredential({
				credentialType,
				userId: USER_ID,
				node,
			});

			expect(result).toEqual({
				token: 'mcp-jwt',
				allowedHttpRequestDomains: 'domains',
				allowedDomains: 'gateway.test',
			});
			// The MCP path never reads the node-credits config.
			expect(requestMock).toHaveBeenCalledTimes(1);
			expect(requestMock).toHaveBeenCalledWith(
				expect.objectContaining({ url: `${BASE_URL}/v1/gateway/credentials` }),
			);
		});

		it.each([
			{
				case: 'a credential type that no listed server has',
				credentialTypes: mock<CredentialTypes>({ recognizes: vi.fn().mockReturnValue(false) }),
				node: mcpNode,
			},
			{
				case: 'a node that can request any credential type',
				credentialTypes: undefined,
				node: { type: 'n8n-nodes-base.httpRequest', typeVersion: 4.5, parameters: {} },
			},
		])('refuses $case', async ({ credentialTypes, node }) => {
			const service = makeService(credentialTypes ? { credentialTypes } : {});

			await expect(
				service.getSyntheticCredential({ credentialType, userId: USER_ID, node }),
			).rejects.toThrow(UserError);
			expect(requestMock).not.toHaveBeenCalled();
		});
	});

	describe('getWallet()', () => {
		it('throws UserError when baseUrl is not configured', async () => {
			const service = makeService({ baseUrl: null });
			await expect(service.getWallet(USER_ID)).rejects.toThrow(UserError);
		});

		it('returns the balance, state and auto top-up flag from gateway wallet', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(
					ok({
						budget: 10,
						balance: 7,
						hasEverToppedUp: true,
						state: 'running_low',
						autoTopUpEnabled: true,
					}),
				);
			const service = makeService();

			const result = await service.getWallet(USER_ID);

			expect(result).toEqual({
				budget: 10,
				balance: 7,
				hasEverToppedUp: true,
				state: 'running_low',
				autoTopUpEnabled: true,
			});
		});

		it('keeps the balance and drops a malformed state or auto top-up flag', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(
					ok({ budget: 10, balance: 7, state: 'overdrawn', autoTopUpEnabled: 'yes' }),
				);
			const service = makeService();

			const result = await service.getWallet(USER_ID);

			expect(result).toEqual({ budget: 10, balance: 7, hasEverToppedUp: false });
		});

		it.each([null, 'not json', { balance: 7 }])(
			'throws UserError when the wallet response is %j',
			async (body) => {
				requestMock
					.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
					.mockResolvedValueOnce(ok(body));
				const service = makeService();

				await expect(service.getWallet(USER_ID)).rejects.toThrow(UserError);
			},
		);

		it('defaults hasEverToppedUp to false when the gateway omits it', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(ok({ budget: 10, balance: 7 }));
			const service = makeService();

			const result = await service.getWallet(USER_ID);

			expect(result).toEqual({ budget: 10, balance: 7, hasEverToppedUp: false });
		});

		it('sends JWT Bearer token in Authorization header to credits endpoint', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(ok({ budget: 10, balance: 7 }));
			const service = makeService();

			await service.getWallet(USER_ID);

			expect(requestMock).toHaveBeenNthCalledWith(
				1,
				expect.objectContaining({
					method: 'POST',
					url: `${BASE_URL}/v1/gateway/credentials`,
					body: { licenseCert: LICENSE_CERT, instanceUrl: INSTANCE_BASE_URL },
				}),
			);
			expect(requestMock).toHaveBeenNthCalledWith(
				2,
				expect.objectContaining({
					method: 'GET',
					url: `${BASE_URL}/v1/gateway/wallet`,
					headers: { Authorization: 'Bearer mock-jwt' },
				}),
			);
		});

		it('throws UserError when wallet gateway returns non-ok status', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(fail(429));
			const service = makeService();
			await expect(service.getWallet(USER_ID)).rejects.toThrow(UserError);
		});

		it('throws UserError when gateway returns invalid response shape', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(ok({ budget: 'not-a-number' }));
			const service = makeService();
			await expect(service.getWallet(USER_ID)).rejects.toThrow(UserError);
		});
	});

	describe('getUsage()', () => {
		const MOCK_USAGE_RESPONSE = {
			entries: [{ provider: 'google', model: 'gemini-pro', timestamp: 1700000000, cost: 2 }],
			total: 1,
		};

		it('throws UserError when baseUrl is not configured', async () => {
			const service = makeService({ baseUrl: null });
			await expect(service.getUsage(USER_ID, 0, 10)).rejects.toThrow(UserError);
		});

		it('returns usage entries and total from gateway', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(ok(MOCK_USAGE_RESPONSE));
			const service = makeService();

			const result = await service.getUsage(USER_ID, 0, 10);

			expect(result).toEqual(MOCK_USAGE_RESPONSE);
		});

		it('sends offset and limit as query params with Bearer token', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(ok(MOCK_USAGE_RESPONSE));
			const service = makeService();

			await service.getUsage(USER_ID, 5, 25);

			const usageRequest = requestMock.mock.calls[1][0] as {
				url: string;
				method: string;
				headers: Record<string, string>;
			};
			expect(usageRequest.url).toContain('offset=5');
			expect(usageRequest.url).toContain('limit=25');
			expect(usageRequest.method).toBe('GET');
			expect(usageRequest.headers).toEqual({ Authorization: 'Bearer mock-jwt' });
		});

		it('throws UserError when gateway returns non-ok status', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(fail(500));
			const service = makeService();
			await expect(service.getUsage(USER_ID, 0, 10)).rejects.toThrow(UserError);
		});

		it('throws UserError when response has invalid shape', async () => {
			requestMock
				.mockResolvedValueOnce(ok({ token: 'mock-jwt', expiresIn: 3600 }))
				.mockResolvedValueOnce(ok({ entries: 'not-an-array', total: 0 }));
			const service = makeService();
			await expect(service.getUsage(USER_ID, 0, 10)).rejects.toThrow(UserError);
		});
	});

	describe('config cache TTL', () => {
		it('re-fetches config after TTL expires', async () => {
			requestMock.mockResolvedValue(ok(MOCK_GATEWAY_CONFIG));
			const service = makeService();
			const dateSpy = vi.spyOn(Date, 'now');

			dateSpy.mockReturnValue(0);
			await service.getGatewayConfig();
			expect(requestMock).toHaveBeenCalledTimes(1);

			// Still within TTL — no re-fetch
			dateSpy.mockReturnValue(30 * 60 * 1000);
			await service.getGatewayConfig();
			expect(requestMock).toHaveBeenCalledTimes(1);

			// Past TTL (1 hour + 1 ms)
			dateSpy.mockReturnValue(60 * 60 * 1000 + 1);
			await service.getGatewayConfig();
			expect(requestMock).toHaveBeenCalledTimes(2);

			dateSpy.mockRestore();
		});

		it('caches a failed fetch and does not re-fetch within the failure TTL', async () => {
			requestMock.mockResolvedValue(fail(503));
			const service = makeService();
			const dateSpy = vi.spyOn(Date, 'now');
			const now = 1_700_000_000_000;

			dateSpy.mockReturnValue(now);
			await expect(service.getGatewayConfig()).rejects.toThrow();
			expect(requestMock).toHaveBeenCalledTimes(1);

			// Within the 60s failure window — throttled, no new request
			dateSpy.mockReturnValue(now + 30 * 1000);
			await expect(service.getGatewayConfig()).rejects.toThrow();
			expect(requestMock).toHaveBeenCalledTimes(1);

			// Past the failure window — retries
			dateSpy.mockReturnValue(now + 60 * 1000 + 1);
			await expect(service.getGatewayConfig()).rejects.toThrow();
			expect(requestMock).toHaveBeenCalledTimes(2);

			dateSpy.mockRestore();
		});

		it('clears the failure throttle after a successful fetch', async () => {
			const service = makeService();
			const dateSpy = vi.spyOn(Date, 'now');
			const now = 1_700_000_000_000;

			dateSpy.mockReturnValue(now);
			requestMock.mockResolvedValueOnce(fail(503));
			await expect(service.getGatewayConfig()).rejects.toThrow();
			expect(requestMock).toHaveBeenCalledTimes(1);

			// Past the failure window — a retry succeeds and clears the marker
			dateSpy.mockReturnValue(now + 60 * 1000 + 1);
			requestMock.mockResolvedValueOnce(ok(MOCK_GATEWAY_CONFIG));
			const result = await service.getGatewayConfig();
			expect(result).toEqual(MOCK_GATEWAY_CONFIG);
			expect(requestMock).toHaveBeenCalledTimes(2);

			dateSpy.mockRestore();
		});
	});

	describe('token cache size limit', () => {
		it('evicts the oldest entry when cache is full', async () => {
			const service = makeService();
			// @ts-expect-error — accessing private for test setup
			const cache = service.tokenCache as Map<
				string,
				{ token: string; expiresAt: number; refreshAt: number }
			>;

			// Fill cache to the 500-entry limit with synthetic entries
			for (let i = 0; i < 500; i++) {
				cache.set(`${INSTANCE_ID}:user-${i}`, {
					token: `token-${i}`,
					expiresAt: Date.now() + 1_000_000,
					refreshAt: Date.now() + 900_000,
				});
			}
			expect(cache.size).toBe(500);

			// Fetch for a new user — cache is at max, user-0 should be evicted
			requestMock
				.mockResolvedValueOnce(ok({ token: 'new-token', expiresIn: 3600 }))
				.mockResolvedValueOnce(ok({ entries: [], total: 0 }));

			await service.getUsage('new-user', 0, 1);

			expect(cache.size).toBe(500);
			expect(cache.has(`${INSTANCE_ID}:new-user`)).toBe(true);
			expect(cache.has(`${INSTANCE_ID}:user-0`)).toBe(false);
		});
	});

	describe('concurrent token requests', () => {
		it('deduplicates in-flight token fetches for the same user', async () => {
			const service = makeService();

			// Pre-warm config cache
			requestMock.mockResolvedValueOnce(ok(MOCK_GATEWAY_CONFIG));
			await service.getGatewayConfig();

			// Only one token response queued — concurrent calls must share it
			requestMock.mockResolvedValueOnce(ok({ token: 'shared-token', expiresIn: 3600 }));

			const [r1, r2, r3] = await Promise.all([
				service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID }),
				service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID }),
				service.getSyntheticCredential({ credentialType: 'googlePalmApi', userId: USER_ID }),
			]);

			expect(r1.apiKey).toBe('shared-token');
			expect(r2.apiKey).toBe('shared-token');
			expect(r3.apiKey).toBe('shared-token');

			const credentialsCalls = requestMock.mock.calls.filter((c) =>
				(c[0].url as string).includes('/v1/gateway/credentials'),
			);
			expect(credentialsCalls).toHaveLength(1);
		});
	});

	describe('getCredentialTypeForProvider()', () => {
		const MULTI_PROVIDER_CONFIG = {
			nodes: [],
			credentialTypes: ['openAiApi', 'anthropicApi', 'googlePalmApi'],
			providerConfig: {
				openAiApi: { gatewayPath: '/v1/gateway/openai/v1', urlField: 'url', apiKeyField: 'apiKey' },
				anthropicApi: {
					gatewayPath: '/v1/gateway/anthropic',
					urlField: 'url',
					apiKeyField: 'apiKey',
				},
				googlePalmApi: {
					gatewayPath: '/v1/gateway/google',
					urlField: 'host',
					apiKeyField: 'apiKey',
				},
			},
		};

		it.each([
			['openai', 'openAiApi'],
			['anthropic', 'anthropicApi'],
			['google', 'googlePalmApi'],
		])(
			'maps model provider prefix "%s" to gateway credential type "%s"',
			async (provider, credType) => {
				requestMock.mockResolvedValueOnce(ok(MULTI_PROVIDER_CONFIG));
				const service = makeService();

				await expect(service.getCredentialTypeForProvider(provider)).resolves.toBe(credType);
			},
		);

		it('returns undefined for a provider the gateway does not serve', async () => {
			requestMock.mockResolvedValueOnce(ok(MULTI_PROVIDER_CONFIG));
			const service = makeService();

			await expect(service.getCredentialTypeForProvider('xai')).resolves.toBeUndefined();
		});

		it('maps a provider whose gateway path slug differs from the provider id', async () => {
			// The gateway's URL slugs are its own naming scheme and need not match n8n's
			// provider ids (Moonshot serves Kimi under `/moonshot`). Mapping must key on
			// the providerConfig credential type, not on the path.
			requestMock.mockResolvedValueOnce(
				ok({
					nodes: [],
					credentialTypes: ['openAiApi'],
					providerConfig: {
						openAiApi: {
							gatewayPath: '/v1/gateway/a-different-slug/v1',
							urlField: 'url',
							apiKeyField: 'apiKey',
						},
					},
				}),
			);
			const service = makeService();

			await expect(service.getCredentialTypeForProvider('openai')).resolves.toBe('openAiApi');
		});

		it('returns undefined (without fetching config) when n8n Connect is unlicensed', async () => {
			const service = makeService({ isAiGatewayLicensed: false });

			await expect(service.getCredentialTypeForProvider('openai')).resolves.toBeUndefined();
			expect(requestMock).not.toHaveBeenCalled();
		});
	});

	describe('getCredentialTypeForProviderCached()', () => {
		const MULTI_PROVIDER_CONFIG = {
			nodes: [],
			credentialTypes: ['openAiApi', 'anthropicApi'],
			providerConfig: {
				openAiApi: { gatewayPath: '/v1/gateway/openai/v1', urlField: 'url', apiKeyField: 'apiKey' },
				anthropicApi: {
					gatewayPath: '/v1/gateway/anthropic',
					urlField: 'url',
					apiKeyField: 'apiKey',
				},
			},
		};

		it('returns undefined (unknown) without fetching when no config is cached', async () => {
			const service = makeService();

			expect(service.getCredentialTypeForProviderCached('openai')).toBeUndefined();
			expect(requestMock).not.toHaveBeenCalled();
		});

		it('returns the credential type from the cached config without fetching', async () => {
			requestMock.mockResolvedValueOnce(ok(MULTI_PROVIDER_CONFIG));
			const service = makeService();
			// Warm the cache once.
			await service.getGatewayConfig();
			requestMock.mockClear();

			expect(service.getCredentialTypeForProviderCached('openai')).toBe('openAiApi');
			expect(requestMock).not.toHaveBeenCalled();
		});

		it('returns null (definitive no) when the cached config does not serve the provider', async () => {
			requestMock.mockResolvedValueOnce(ok(MULTI_PROVIDER_CONFIG));
			const service = makeService();
			await service.getGatewayConfig();

			expect(service.getCredentialTypeForProviderCached('xai')).toBeNull();
		});

		it('returns null (definitive no) when n8n Connect is unlicensed', async () => {
			const service = makeService({ isAiGatewayLicensed: false });

			expect(service.getCredentialTypeForProviderCached('openai')).toBeNull();
			expect(requestMock).not.toHaveBeenCalled();
		});
	});
});
