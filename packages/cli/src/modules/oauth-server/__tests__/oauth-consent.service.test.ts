import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { Mocked } from 'vitest';
import { mockInstance } from '@n8n/backend-test-utils';
import { Logger } from '@n8n/backend-common';
import type { OAuthClient } from '../database/entities/oauth-client.entity';
import { mock } from 'vitest-mock-extended';

import type { OAuthGrantRepository } from '../database/repositories/oauth-grant.repository';
import { OAuthGrantService } from '../oauth-grant.service';
import { OAuthAuthorizationCodeService } from '../oauth-authorization-code.service';
import { OAuthConsentService } from '../oauth-consent.service';
import { OAuthClientRepository } from '../database/repositories/oauth-client.repository';
import { OAuthSessionService } from '../oauth-session.service';
import type { UserConsent } from '../database/entities/oauth-user-consent.entity';
import { UserConsentRepository } from '../database/repositories/oauth-user-consent.repository';
import { UrlService } from '@n8n/backend-services';
import type { TransactionRunner, User, OperationContext } from '@n8n/db';
import { ProtectedResourceRegistry, type ProtectedResource } from '@n8n/backend-services/auth';
import { ForbiddenError } from '@n8n/errors';

const issuer = 'https://n8n.example.com';

const INSTANCE_SCOPES = ['workflow:read', 'workflow:write', 'execution:read'];

// plain object: vitest-mock-extended wraps array overrides in proxies,
// which breaks equality assertions on `scopes`
const instanceResource = {
	scopes: INSTANCE_SCOPES,
	authorize: async () => true,
} as unknown as ProtectedResource;

let logger: Mocked<Logger>;
let oauthSessionService: Mocked<OAuthSessionService>;
let oauthClientRepository: Mocked<OAuthClientRepository>;
let userConsentRepository: Mocked<UserConsentRepository>;
let authorizationCodeService: Mocked<OAuthAuthorizationCodeService>;
let protectedResourceRegistry: Mocked<ProtectedResourceRegistry>;
let urlService: Mocked<UrlService>;
let service: OAuthConsentService;

const activeGrantUser = mock<User>({ disabled: false });
const grantRepository = mock<OAuthGrantRepository>();
const grantTransactionRunner = mock<TransactionRunner>();
const grantService = new OAuthGrantService(grantTransactionRunner, grantRepository);

beforeEach(() => {
	grantRepository.lockUserForGrant.mockReset().mockResolvedValue(activeGrantUser);
	grantTransactionRunner.run.mockImplementation(
		async <T>(ctx: OperationContext, work: (ctx: OperationContext) => Promise<T>) =>
			await work(ctx),
	);
});

describe('OAuthConsentService', () => {
	beforeAll(() => {
		logger = mockInstance(Logger);
		oauthSessionService = mockInstance(OAuthSessionService) as Mocked<OAuthSessionService>;
		oauthClientRepository = mockInstance(OAuthClientRepository) as Mocked<OAuthClientRepository>;
		userConsentRepository = mockInstance(UserConsentRepository) as Mocked<UserConsentRepository>;
		authorizationCodeService = mockInstance(OAuthAuthorizationCodeService);
		protectedResourceRegistry = mockInstance(
			ProtectedResourceRegistry,
		) as Mocked<ProtectedResourceRegistry>;
		urlService = mockInstance(UrlService) as Mocked<UrlService>;

		service = new OAuthConsentService(
			logger,
			oauthSessionService,
			oauthClientRepository,
			userConsentRepository,
			authorizationCodeService,
			protectedResourceRegistry,
			urlService,
			grantService,
		);
	});

	beforeEach(() => {
		vi.clearAllMocks();
		urlService.getInstanceBaseUrl.mockReturnValue(issuer);
		protectedResourceRegistry.getDefaultResource.mockReturnValue(instanceResource);
	});

	describe('getConsentDetails', () => {
		it('should return client details from valid session token', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: 'state',
			};
			const client = mock<OAuthClient>({
				id: 'client-123',
				name: 'Test Client',
				isFirstParty: false,
			});

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toEqual({
				ok: true,
				autoApproved: false,
				clientName: 'Test Client',
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				scopes: INSTANCE_SCOPES,
				previousScopes: undefined,
				isFirstParty: false,
			});
			expect(oauthSessionService.verifySession).toHaveBeenCalledWith(sessionToken);
			expect(oauthClientRepository.findById).toHaveBeenCalledWith('client-123', {});
			expect(protectedResourceRegistry.getByResourceUrl).not.toHaveBeenCalled();
		});

		it('should refuse a resource-less request when the default resource is unavailable', async () => {
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: 'state',
			};

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(mock<OAuthClient>({ id: 'client-123' }));
			protectedResourceRegistry.getDefaultResource.mockReturnValue({
				scopes: INSTANCE_SCOPES,
				authorize: async () => false,
			} as unknown as ProtectedResource);

			const result = await service.getConsentDetails('token', mock<User>({ id: 'user-1' }));

			expect(result).toEqual({ ok: false, reason: 'forbidden' });
		});

		it('returns the reason, the resource name, and the hints when the resource describes its refusal', async () => {
			oauthSessionService.verifySession.mockReturnValue({
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: 'state',
				resource: 'https://n8n.example.com/mcp-servers/sales-tools',
			});
			oauthClientRepository.findById.mockResolvedValue(mock<OAuthClient>({ id: 'client-123' }));
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				displayName: 'Sales tools',
				uiHints: { icon: 'mcp', consentType: 'mcp-server' },
				scopes: [],
				authorize: async () => false,
				describeRefusal: async () => ({ reason: 'not_member', projectName: 'Sales' }),
			} as unknown as ProtectedResource);

			const result = await service.getConsentDetails('token', mock<User>({ id: 'user-1' }));

			expect(result).toEqual({
				ok: false,
				reason: 'forbidden',
				refusal: {
					reason: 'not_member',
					projectName: 'Sales',
					resourceName: 'Sales tools',
					uiHints: { icon: 'mcp', consentType: 'mcp-server' },
				},
			});
		});

		it('still answers forbidden when the resource cannot describe its refusal', async () => {
			oauthSessionService.verifySession.mockReturnValue({
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: 'state',
				resource: 'https://n8n.example.com/mcp-servers/sales-tools',
			});
			oauthClientRepository.findById.mockResolvedValue(mock<OAuthClient>({ id: 'client-123' }));
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				displayName: 'Sales tools',
				scopes: [],
				authorize: async () => false,
				describeRefusal: async () => {
					throw new Error('Database unavailable');
				},
			} as unknown as ProtectedResource);

			const result = await service.getConsentDetails('token', mock<User>({ id: 'user-1' }));

			expect(result).toEqual({ ok: false, reason: 'forbidden' });
		});

		it('should return null when client not found', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'nonexistent-client',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
			};

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(null);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toBeNull();
		});

		it('should return null and log error when session verification fails', async () => {
			const sessionToken = 'invalid-session-token';

			oauthSessionService.verifySession.mockImplementation(() => {
				throw new Error('Invalid session');
			});

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toBeNull();
			expect(logger.error).toHaveBeenCalledWith('Error getting consent details', {
				error: expect.any(Error),
			});
		});

		it('should return client details', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
			};
			const client = mock<OAuthClient>({
				id: 'client-123',
				name: 'Test Client',
				isFirstParty: false,
			});

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toEqual({
				ok: true,
				autoApproved: false,
				clientName: 'Test Client',
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				scopes: INSTANCE_SCOPES,
				previousScopes: undefined,
				isFirstParty: false,
			});
		});

		it.each([false, true])(
			'awaits scope tools for a resource-aware session: %s',
			async (hasResource) => {
				const sessionToken = 'valid-session-token';
				const sessionPayload = {
					clientId: 'client-123',
					redirectUri: 'https://example.com/callback',
					codeChallenge: 'challenge',
					state: null,
					resource: hasResource ? 'https://example.com/mcp' : undefined,
				};
				const client = mock<OAuthClient>({ id: 'client-123', name: 'Test Client' });
				const scopeTools = { 'workflow:read': ['search_workflows', 'get_workflow_details'] };

				oauthSessionService.verifySession.mockReturnValue(sessionPayload);
				oauthClientRepository.findById.mockResolvedValue(client);
				const resource = mock<ProtectedResource>({
					scopes: INSTANCE_SCOPES,
					authorize: async () => true,
					// Explicit: consent narrows per user through this when present, and
					// the deep mock would otherwise auto-create one returning undefined.
					getGrantableScopes: async () => [...INSTANCE_SCOPES],
					requestOnlyScopes: [],
					narrowScopesForClient: (scopes: string[]) => scopes,
					getScopeTools: async () => scopeTools,
				});
				protectedResourceRegistry.getDefaultResource.mockReturnValue(resource);
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(resource);

				const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

				expect(result).toMatchObject({ ok: true, scopeTools });
			},
		);

		it('should cap the grantable scopes at what the client requested', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
				requestedScopes: ['workflow:read', 'execution:read'],
			};
			const client = mock<OAuthClient>({ id: 'client-123', name: 'Test Client' });

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toMatchObject({
				ok: true,
				scopes: ['workflow:read', 'execution:read'],
			});
		});

		it('should preselect the scopes from a previous grant', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
			};
			const client = mock<OAuthClient>({ id: 'client-123', name: 'Test Client' });

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);
			userConsentRepository.findOneBy.mockResolvedValueOnce({
				scope: ['workflow:read', 'no-longer-supported:scope'],
			} as unknown as UserConsent);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(userConsentRepository.findOneBy).toHaveBeenCalledWith({
				userId: 'user-1',
				clientId: 'client-123',
			});
			// stale scopes from the previous grant are dropped
			expect(result).toMatchObject({ ok: true, previousScopes: ['workflow:read'] });
		});

		it('should include the resource displayName as resourceName for a workflow resource', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
				resource: 'https://n8n.example.com/mcp/wf-123',
			};
			const client = mock<OAuthClient>({
				id: 'client-123',
				name: 'Test Client',
				isFirstParty: false,
			});

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				displayName: 'My Workflow',
				scopes: [],
				authorize: async () => true,
			} as unknown as ProtectedResource);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toEqual({
				ok: true,
				autoApproved: false,
				clientName: 'Test Client',
				clientId: 'client-123',
				resourceName: 'My Workflow',
				redirectUri: 'https://example.com/callback',
				scopes: [],
				previousScopes: undefined,
				isFirstParty: false,
			});
			expect(protectedResourceRegistry.getByResourceUrl).toHaveBeenCalledWith(
				'https://n8n.example.com/mcp/wf-123',
			);
		});

		it('should omit resourceName for the instance MCP resource (no displayName)', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
				resource: 'https://n8n.example.com/mcp-server/http',
			};
			const client = mock<OAuthClient>({
				id: 'client-123',
				name: 'Test Client',
				isFirstParty: false,
			});

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				id: 'instance-mcp',
				displayName: undefined,
				scopes: INSTANCE_SCOPES,
				authorize: async () => true,
			} as unknown as ProtectedResource);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toEqual({
				ok: true,
				autoApproved: false,
				clientName: 'Test Client',
				clientId: 'client-123',
				resourceName: undefined,
				redirectUri: 'https://example.com/callback',
				scopes: INSTANCE_SCOPES,
				previousScopes: undefined,
				isFirstParty: false,
			});
		});

		it('should forward the resource uiHints and a first-party client flag', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
				resource: 'https://n8n.example.com/form/wf-123',
			};
			const client = mock<OAuthClient>({
				id: 'client-123',
				name: 'Test Client',
				isFirstParty: true,
			});

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				displayName: 'My Form',
				scopes: [],
				uiHints: { icon: 'square-pen', consentType: 'form' },
				authorize: async () => true,
			} as unknown as ProtectedResource);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toMatchObject({
				ok: true,
				isFirstParty: true,
				uiHints: { icon: 'square-pen', consentType: 'form' },
			});
		});

		it('should report a non-first-party client and omit uiHints when the resource has none', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
				resource: 'https://n8n.example.com/mcp/wf-123',
			};
			const client = mock<OAuthClient>({
				id: 'client-123',
				name: 'Test Client',
				isFirstParty: false,
			});

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				displayName: 'My Workflow',
				scopes: [],
				authorize: async () => true,
			} as unknown as ProtectedResource);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toMatchObject({ ok: true, isFirstParty: false });
			expect((result as { uiHints?: unknown }).uiHints).toBeUndefined();
		});

		it('should report resource_unavailable when the resource cannot be resolved', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
				resource: 'https://n8n.example.com/mcp/gone',
			};
			const client = mock<OAuthClient>({ id: 'client-123', name: 'Test Client' });

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(client);
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue(undefined);

			const result = await service.getConsentDetails(sessionToken, mock<User>({ id: 'user-1' }));

			expect(result).toEqual({ ok: false, reason: 'resource_unavailable' });
		});
	});

	describe('handleConsentDecision', () => {
		it.each([null, mock<User>({ disabled: true })])(
			'requires an active user when consent is saved (%#)',
			async (user) => {
				oauthSessionService.verifySession.mockReturnValue({
					clientId: 'client-123',
					redirectUri: 'https://example.com/callback',
					codeChallenge: 'challenge',
					state: null,
				});
				grantRepository.lockUserForGrant.mockResolvedValueOnce(user);
				await expect(
					service.handleConsentDecision('session', mock<User>({ id: 'user-123' }), true, [
						'workflow:read',
					]),
				).rejects.toMatchObject({ name: 'InvalidGrantError' });
				expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
				expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
			},
		);

		it('should handle user denial', async () => {
			const sessionToken = 'valid-session-token';
			const userId = 'user-123';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: 'state-xyz',
			};

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);

			const result = await service.handleConsentDecision(
				sessionToken,
				mock<User>({ id: userId }),
				false,
			);

			expect(result.redirectUrl).toContain('error=access_denied');
			expect(result.redirectUrl).toContain(
				'error_description=User+denied+the+authorization+request',
			);
			expect(result.redirectUrl).toContain('state=state-xyz');
			expect(new URL(result.redirectUrl).searchParams.get('iss')).toBe(issuer);
			expect(logger.info).toHaveBeenCalledWith('Consent denied', {
				clientId: 'client-123',
				userId: 'user-123',
			});
			expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
		});

		it('should not mint a code for a resource-less request when the default resource is unavailable', async () => {
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: 'state-xyz',
			};

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			protectedResourceRegistry.getDefaultResource.mockReturnValue({
				scopes: INSTANCE_SCOPES,
				authorize: async () => false,
				getResourceUrl: () => 'https://n8n.example.com/mcp-server/http',
			} as unknown as ProtectedResource);

			await expect(
				service.handleConsentDecision('token', mock<User>({ id: 'user-123' }), true),
			).rejects.toThrow(ForbiddenError);

			expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
			expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
		});

		it('should mint a code for a resource-less request when the default resource is available', async () => {
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: 'state-xyz',
			};

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			userConsentRepository.saveGrant.mockResolvedValue(undefined);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue('generated-auth-code');

			const result = await service.handleConsentDecision(
				'token',
				mock<User>({ id: 'user-123' }),
				true,
				INSTANCE_SCOPES,
			);

			expect(result.redirectUrl).toContain('code=generated-auth-code');
		});

		it('should handle user approval and generate authorization code', async () => {
			const sessionToken = 'valid-session-token';
			const userId = 'user-123';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge-abc',
				state: 'state-xyz',
				resource: 'https://n8n.example.com/mcp-server/http',
			};
			const authCode = 'generated-auth-code';

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue(instanceResource);
			userConsentRepository.saveGrant.mockResolvedValue(undefined);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue(authCode);

			const result = await service.handleConsentDecision(
				sessionToken,
				mock<User>({ id: userId }),
				true,
				['workflow:read'],
			);

			expect(result.redirectUrl).toContain('code=generated-auth-code');
			expect(result.redirectUrl).toContain('state=state-xyz');
			expect(new URL(result.redirectUrl).searchParams.get('iss')).toBe(issuer);
			expect(userConsentRepository.saveGrant).toHaveBeenCalledWith(
				'user-123',
				'client-123',
				['workflow:read'],
				{},
			);
			expect(authorizationCodeService.createAuthorizationCode).toHaveBeenCalledWith(
				'client-123',
				'user-123',
				'https://example.com/callback',
				'challenge-abc',
				'state-xyz',
				'https://n8n.example.com/mcp-server/http',
				['workflow:read'],
				{},
			);
			expect(logger.info).toHaveBeenCalledWith('Consent approved', {
				clientId: 'client-123',
				userId: 'user-123',
			});
		});

		it('should reject approval without any granted scopes', async () => {
			oauthSessionService.verifySession.mockReturnValue({
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge-abc',
				state: null,
			});

			await expect(
				service.handleConsentDecision('token', mock<User>({ id: 'user-123' }), true),
			).rejects.toThrow('At least one scope must be granted');
			await expect(
				service.handleConsentDecision('token', mock<User>({ id: 'user-123' }), true, []),
			).rejects.toThrow('At least one scope must be granted');
			expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
		});

		it('should reject scopes the resource does not support', async () => {
			oauthSessionService.verifySession.mockReturnValue({
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge-abc',
				state: null,
			});

			await expect(
				service.handleConsentDecision('token', mock<User>({ id: 'user-123' }), true, [
					'workflow:read',
					'admin:all',
				]),
			).rejects.toThrow('Scopes cannot be granted: admin:all');
			expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
		});

		it('should reject scopes beyond what the client requested', async () => {
			oauthSessionService.verifySession.mockReturnValue({
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge-abc',
				state: null,
				requestedScopes: ['workflow:read'],
			});

			await expect(
				service.handleConsentDecision('token', mock<User>({ id: 'user-123' }), true, [
					'workflow:read',
					'workflow:write',
				]),
			).rejects.toThrow('Scopes cannot be granted: workflow:write');
			expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
		});

		it('should force an empty grant for resources without grantable scopes', async () => {
			oauthSessionService.verifySession.mockReturnValue({
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge-abc',
				state: null,
				resource: 'https://n8n.example.com/mcp/wf-123',
			});
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				displayName: 'My Workflow',
				scopes: [],
				authorize: async () => true,
			} as unknown as ProtectedResource);
			userConsentRepository.saveGrant.mockResolvedValue(undefined);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue('code');

			await service.handleConsentDecision('token', mock<User>({ id: 'user-123' }), true, [
				'workflow:read',
			]);

			expect(userConsentRepository.saveGrant).toHaveBeenCalledWith(
				'user-123',
				'client-123',
				[],
				{},
			);
			expect(authorizationCodeService.createAuthorizationCode).toHaveBeenCalledWith(
				'client-123',
				'user-123',
				'https://example.com/callback',
				'challenge-abc',
				null,
				'https://n8n.example.com/mcp/wf-123',
				[],
				{},
			);
		});

		it('should throw ForbiddenError when the user is not authorized for the resource', async () => {
			const sessionToken = 'valid-session-token';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge-abc',
				state: 'state-xyz',
				resource: 'https://n8n.example.com/mcp-server/http',
			};

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue(
				mock<ProtectedResource>({ authorize: async () => false }),
			);

			await expect(
				service.handleConsentDecision(sessionToken, mock<User>({ id: 'user-123' }), true),
			).rejects.toThrow(ForbiddenError);

			expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
			expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
		});

		it('should handle approval without state parameter', async () => {
			const sessionToken = 'valid-session-token';
			const userId = 'user-123';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge-abc',
				state: null,
			};
			const authCode = 'generated-auth-code';

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			userConsentRepository.saveGrant.mockResolvedValue(undefined);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue(authCode);

			const result = await service.handleConsentDecision(
				sessionToken,
				mock<User>({ id: userId }),
				true,
				['workflow:read'],
			);

			expect(result.redirectUrl).toContain('code=generated-auth-code');
			expect(result.redirectUrl).not.toContain('state=');
			expect(authorizationCodeService.createAuthorizationCode).toHaveBeenCalledWith(
				'client-123',
				'user-123',
				'https://example.com/callback',
				'challenge-abc',
				null,
				undefined,
				['workflow:read'],
				{},
			);
		});

		it('should handle re-authorization for existing consent by upserting', async () => {
			const sessionToken = 'valid-session-token';
			const userId = 'user-123';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge-abc',
				state: 'state-xyz',
			};
			const authCode = 'generated-auth-code';

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			userConsentRepository.saveGrant.mockResolvedValue(undefined);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue(authCode);

			// First authorization
			await service.handleConsentDecision(sessionToken, mock<User>({ id: userId }), true, [
				'workflow:read',
			]);
			// Re-authorization with same userId + clientId should not throw
			await service.handleConsentDecision(sessionToken, mock<User>({ id: userId }), true, [
				'workflow:write',
			]);

			expect(userConsentRepository.saveGrant).toHaveBeenCalledTimes(2);
			expect(userConsentRepository.saveGrant).toHaveBeenLastCalledWith(
				'user-123',
				'client-123',
				['workflow:write'],
				{},
			);
		});

		it('should throw error when session verification fails', async () => {
			const sessionToken = 'invalid-session-token';
			const userId = 'user-123';

			oauthSessionService.verifySession.mockImplementation(() => {
				throw new Error('Invalid session');
			});

			await expect(
				service.handleConsentDecision(sessionToken, mock<User>({ id: userId }), true),
			).rejects.toThrow('Invalid or expired session');
		});

		it('should handle denial without state parameter', async () => {
			const sessionToken = 'valid-session-token';
			const userId = 'user-123';
			const sessionPayload = {
				clientId: 'client-123',
				redirectUri: 'https://example.com/callback',
				codeChallenge: 'challenge',
				state: null,
			};

			oauthSessionService.verifySession.mockReturnValue(sessionPayload);

			const result = await service.handleConsentDecision(
				sessionToken,
				mock<User>({ id: userId }),
				false,
			);

			expect(result.redirectUrl).toContain('error=access_denied');
			expect(result.redirectUrl).not.toContain('state=');
		});
	});

	describe('tryReuseConsent', () => {
		const sessionPayload = {
			clientId: 'https://n8n.example.com/form/abc',
			redirectUri: 'https://n8n.example.com/form/abc',
			codeChallenge: 'challenge-abc',
			state: 'state-xyz',
			resource: 'https://n8n.example.com/form/abc',
		};

		// Form triggers grant `[]` (full delegation), so an existing row is the whole answer.
		const formResource = {
			isFirstParty: true,
			scopes: [],
			authorize: async () => true,
		} as unknown as ProtectedResource;

		it('mints a code and redirects when a prior grant covers the request', async () => {
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue(formResource);
			userConsentRepository.findGrant.mockResolvedValue({ scope: [] } as unknown as UserConsent);
			userConsentRepository.saveGrant.mockResolvedValue(undefined);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue('reused-code');

			const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

			expect(result?.redirectUrl).toContain('code=reused-code');
			expect(result?.redirectUrl).toContain('state=state-xyz');
			expect(authorizationCodeService.createAuthorizationCode).toHaveBeenCalledWith(
				sessionPayload.clientId,
				'user-1',
				sessionPayload.redirectUri,
				sessionPayload.codeChallenge,
				sessionPayload.state,
				sessionPayload.resource,
				[],
				{},
			);
		});

		it.each([null, mock<User>({ disabled: true })])(
			'requires an active user when consent is reused (%#)',
			async (user) => {
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(formResource);
				userConsentRepository.findGrant.mockResolvedValue(
					mock<UserConsent>({ id: 1, grantedAt: 100, scope: [] }),
				);
				grantRepository.lockUserForGrant.mockResolvedValueOnce(user);

				await expect(
					service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload),
				).rejects.toBeInstanceOf(InvalidGrantError);
				expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
				expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
			},
		);

		it.each([
			null,
			mock<UserConsent>({ id: 2, grantedAt: 100, scope: [] }),
			mock<UserConsent>({ id: 1, grantedAt: 200, scope: [] }),
		])(
			'requires fresh consent when the stored grant changes during resource checks (%#)',
			async (currentConsent) => {
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(formResource);
				userConsentRepository.findGrant
					.mockResolvedValueOnce(mock<UserConsent>({ id: 1, grantedAt: 100, scope: [] }))
					.mockResolvedValueOnce(currentConsent);

				await expect(
					service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload),
				).resolves.toBeNull();
				expect(userConsentRepository.saveGrant).not.toHaveBeenCalled();
				expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
			},
		);

		it('returns null when the user has no prior consent', async () => {
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue(formResource);
			userConsentRepository.findGrant.mockResolvedValue(null);

			const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

			expect(result).toBeNull();
			expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
		});

		it('returns null when the user is no longer authorized for the resource', async () => {
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				isFirstParty: true,
				scopes: [],
				authorize: async () => false,
			} as unknown as ProtectedResource);
			userConsentRepository.findGrant.mockResolvedValue({ scope: [] } as unknown as UserConsent);

			const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

			expect(result).toBeNull();
			expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
		});

		it('returns null for a non-first-party resource without looking up consent', async () => {
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				isFirstParty: false,
				scopes: [],
				authorize: async () => true,
			} as unknown as ProtectedResource);

			const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

			expect(result).toBeNull();
			expect(userConsentRepository.findGrant).not.toHaveBeenCalled();
		});

		it('returns null when the request needs a scope the prior grant does not cover', async () => {
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				isFirstParty: true,
				scopes: ['workflow:read', 'workflow:write'],
				authorize: async () => true,
			} as unknown as ProtectedResource);
			userConsentRepository.findGrant.mockResolvedValue({
				scope: ['workflow:read'],
			} as unknown as UserConsent);

			const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), {
				...sessionPayload,
				requestedScopes: ['workflow:write'],
			});

			expect(result).toBeNull();
			expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
		});

		it('reuses a consent that predates a newly supported scope, without granting it', async () => {
			// An upgrade can widen the supported set (communityPackage:install). A
			// stored consent must neither be invalidated by that — the picker
			// preselects only the previously granted scopes, so re-approving would
			// never converge and every authorization would re-prompt — nor have the
			// new scope silently added to the grant.
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				isFirstParty: true,
				scopes: ['workflow:read', 'workflow:write', 'communityPackage:install'],
				authorize: async () => true,
			} as unknown as ProtectedResource);
			userConsentRepository.findGrant.mockResolvedValue({
				scope: ['workflow:read', 'workflow:write'],
			} as unknown as UserConsent);
			userConsentRepository.saveGrant.mockResolvedValue(undefined);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue('reused-code');

			const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

			expect(result?.redirectUrl).toContain('code=reused-code');
			expect(authorizationCodeService.createAuthorizationCode).toHaveBeenCalledWith(
				sessionPayload.clientId,
				'user-1',
				sessionPayload.redirectUri,
				sessionPayload.codeChallenge,
				sessionPayload.state,
				sessionPayload.resource,
				['workflow:read', 'workflow:write'],
				{},
			);
		});

		describe('with request-only scopes and redirect URI rules', () => {
			const REQUEST_ONLY = 'aiGateway:token';
			const scopedResource = (extra: Partial<ProtectedResource> = {}) =>
				({
					isFirstParty: true,
					scopes: ['workflow:read', REQUEST_ONLY],
					requestOnlyScopes: [REQUEST_ONLY],
					authorize: async () => true,
					...extra,
				}) as unknown as ProtectedResource;

			beforeEach(() => {
				userConsentRepository.findGrant.mockResolvedValue({
					scope: ['workflow:read', REQUEST_ONLY],
				} as unknown as UserConsent);
				userConsentRepository.saveGrant.mockResolvedValue(undefined);
				authorizationCodeService.createAuthorizationCode.mockResolvedValue('reused-code');
			});

			const reissuedScopes = () =>
				authorizationCodeService.createAuthorizationCode.mock.calls[0]?.[6];

			it('does not reissue a stored request-only scope to a client that did not ask for it', async () => {
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(scopedResource());

				const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

				expect(result?.redirectUrl).toContain('code=reused-code');
				expect(reissuedScopes()).toEqual(['workflow:read']);
			});

			it('does not reissue a stored scope that the redirect URI rule now removes', async () => {
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(
					scopedResource({
						narrowScopesForClient: (scopes: string[]) =>
							scopes.filter((scope) => scope !== REQUEST_ONLY),
					}),
				);
				oauthClientRepository.findById.mockResolvedValue(
					mock<OAuthClient>({ redirectUris: ['https://client.example.org/cb'] }),
				);

				const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), {
					...sessionPayload,
					requestedScopes: ['workflow:read', REQUEST_ONLY],
				});

				expect(result?.redirectUrl).toContain('code=reused-code');
				expect(reissuedScopes()).toEqual(['workflow:read']);
			});

			it('applies both rules when the resource approves its own client without a prompt', async () => {
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(
					scopedResource({
						skipConsent: true,
						getResourceUrl: () => sessionPayload.resource,
						narrowScopesForClient: (scopes: string[]) => scopes,
					}),
				);
				oauthClientRepository.findById.mockResolvedValue(mock<OAuthClient>({ redirectUris: [] }));

				await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

				expect(userConsentRepository.findGrant).not.toHaveBeenCalled();
				expect(reissuedScopes()).toEqual(['workflow:read']);
			});
		});

		it('returns null when nothing the user consented to is grantable anymore', async () => {
			// A grant of zero scopes on a scoped resource would be useless; the
			// normal consent flow takes over instead.
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue({
				isFirstParty: true,
				scopes: ['workflow:read'],
				authorize: async () => true,
			} as unknown as ProtectedResource);
			userConsentRepository.findGrant.mockResolvedValue({
				scope: ['execution:read'],
			} as unknown as UserConsent);

			const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

			expect(result).toBeNull();
			expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
		});

		describe('resource that skips consent', () => {
			const skipConsentResource = (authorized = true) =>
				({
					isFirstParty: true,
					skipConsent: true,
					scopes: [],
					getResourceUrl: () => sessionPayload.resource,
					authorize: async () => authorized,
				}) as unknown as ProtectedResource;

			it("approves the resource's own client without a prior consent", async () => {
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(skipConsentResource());
				authorizationCodeService.createAuthorizationCode.mockResolvedValue('implicit-code');

				const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

				expect(result?.redirectUrl).toContain('code=implicit-code');
				expect(userConsentRepository.findGrant).not.toHaveBeenCalled();
				expect(authorizationCodeService.createAuthorizationCode).toHaveBeenCalledWith(
					sessionPayload.clientId,
					'user-1',
					sessionPayload.redirectUri,
					sessionPayload.codeChallenge,
					sessionPayload.state,
					sessionPayload.resource,
					[],
					{},
				);
			});

			it('returns null when the user is not authorized for the resource', async () => {
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(skipConsentResource(false));

				const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), sessionPayload);

				expect(result).toBeNull();
				expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
			});

			it.each([
				{ clientId: 'client-123', redirectUri: 'client-123' },
				{ clientId: sessionPayload.clientId, redirectUri: 'https://other.example.com/callback' },
			])('falls back to stored consent for another client (%o)', async (client) => {
				protectedResourceRegistry.getByResourceUrl.mockResolvedValue(skipConsentResource());
				userConsentRepository.findGrant.mockResolvedValue(null);

				const result = await service.tryReuseConsent(mock<User>({ id: 'user-1' }), {
					...sessionPayload,
					...client,
				});

				expect(result).toBeNull();
				expect(userConsentRepository.findGrant).toHaveBeenCalled();
				expect(authorizationCodeService.createAuthorizationCode).not.toHaveBeenCalled();
			});
		});
	});

	describe('per-user grantable scopes', () => {
		// A resource may narrow its scopes to what the caller's role can exercise.
		// Every consent path must respect that, not just the one that renders the
		// screen.
		const ADMIN_ONLY = 'communityPackage:install';
		const narrowingResource = {
			scopes: [...INSTANCE_SCOPES, ADMIN_ONLY],
			authorize: async () => true,
			isFirstParty: true,
			getGrantableScopes: async (user: User) =>
				user.id === 'admin' ? [...INSTANCE_SCOPES, ADMIN_ONLY] : [...INSTANCE_SCOPES],
		} as unknown as ProtectedResource;

		const sessionPayload = {
			clientId: 'client-123',
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'challenge',
			state: 'state',
		};

		beforeEach(() => {
			protectedResourceRegistry.getDefaultResource.mockReturnValue(narrowingResource);
			oauthSessionService.verifySession.mockReturnValue(sessionPayload);
			oauthClientRepository.findById.mockResolvedValue(
				mock<OAuthClient>({ id: 'client-123', name: 'Test Client', isFirstParty: false }),
			);
		});

		it('offers the narrowed scope to a user who may grant it', async () => {
			const result = await service.getConsentDetails('t', mock<User>({ id: 'admin' }));

			expect(result).toMatchObject({ ok: true, scopes: [...INSTANCE_SCOPES, ADMIN_ONLY] });
		});

		it('hides the narrowed scope from a user who may not grant it', async () => {
			const result = await service.getConsentDetails('t', mock<User>({ id: 'member' }));

			expect(result).toMatchObject({ ok: true, scopes: INSTANCE_SCOPES });
		});

		it('rejects a hand-crafted approval for a scope the user may not grant', async () => {
			// The display filter alone would leave this open: the approve request
			// carries its own scope list.
			await expect(
				service.handleConsentDecision('t', mock<User>({ id: 'member' }), true, [
					'workflow:read',
					ADMIN_ONLY,
				]),
			).rejects.toThrow(`Scopes cannot be granted: ${ADMIN_ONLY}`);
		});

		it('accepts the same approval from a user who may grant it', async () => {
			userConsentRepository.saveGrant.mockResolvedValue(undefined);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue('code-1');

			const result = await service.handleConsentDecision('t', mock<User>({ id: 'admin' }), true, [
				'workflow:read',
				ADMIN_ONLY,
			]);

			expect(result.redirectUrl).toContain('code=code-1');
		});

		it('does not reuse a stale consent to re-grant a scope the user may no longer grant', async () => {
			protectedResourceRegistry.getByResourceUrl.mockResolvedValue(narrowingResource);
			userConsentRepository.findGrant.mockResolvedValue(
				mock<UserConsent>({ scope: [...INSTANCE_SCOPES, ADMIN_ONLY] }),
			);
			authorizationCodeService.createAuthorizationCode.mockResolvedValue('code-2');

			await service.tryReuseConsent(mock<User>({ id: 'member' }), {
				...sessionPayload,
				resource: 'https://n8n.example.com/mcp-server/http',
			});

			// `scopes` is the 7th argument of
			// createAuthorizationCode(clientId, userId, redirectUri, codeChallenge, state, resource, scopes)
			const grantedScopes =
				authorizationCodeService.createAuthorizationCode.mock.calls[0]?.[6] ?? [];
			expect(grantedScopes).toEqual(INSTANCE_SCOPES);
			expect(grantedScopes).not.toContain(ADMIN_ONLY);
		});
	});

	describe('request-only scopes', () => {
		// A scope such as `aiGateway:token` lets a client spend the user's credits from
		// outside n8n, so it must never ride along on a grant the client did not ask for.
		const REQUEST_ONLY = 'aiGateway:token';
		const resource = {
			scopes: [...INSTANCE_SCOPES, REQUEST_ONLY],
			requestOnlyScopes: [REQUEST_ONLY],
			authorize: async () => true,
		} as unknown as ProtectedResource;

		const sessionPayload = {
			clientId: 'client-123',
			redirectUri: 'https://example.com/callback',
			codeChallenge: 'challenge',
			state: 'state',
		};

		beforeEach(() => {
			protectedResourceRegistry.getDefaultResource.mockReturnValue(resource);
			oauthClientRepository.findById.mockResolvedValue(
				mock<OAuthClient>({ id: 'client-123', name: 'Test Client', isFirstParty: false }),
			);
		});

		it('does not offer a request-only scope to a client that requested no scopes', async () => {
			oauthSessionService.verifySession.mockReturnValue(sessionPayload);

			const result = await service.getConsentDetails('t', mock<User>({ id: 'user-1' }));

			expect(result).toMatchObject({ ok: true, scopes: INSTANCE_SCOPES });
		});

		it('rejects an approval for a request-only scope the client did not request', async () => {
			oauthSessionService.verifySession.mockReturnValue(sessionPayload);

			await expect(
				service.handleConsentDecision('t', mock<User>({ id: 'user-1' }), true, [
					'workflow:read',
					REQUEST_ONLY,
				]),
			).rejects.toThrow(`Scopes cannot be granted: ${REQUEST_ONLY}`);
		});

		it('applies the resource rule to every registered redirect URI of the client', async () => {
			protectedResourceRegistry.getDefaultResource.mockReturnValue({
				...resource,
				narrowScopesForClient: (scopes: string[], redirectUris: readonly string[]) =>
					redirectUris.every((uri) => uri.startsWith('http://127.0.0.1'))
						? scopes
						: scopes.filter((scope) => scope !== REQUEST_ONLY),
			} as unknown as ProtectedResource);
			// This request returns to the user's computer, but the client also registered a
			// remote URI, so the token endpoint would refuse the grant. Consent must not offer it.
			oauthClientRepository.findById.mockResolvedValue(
				mock<OAuthClient>({
					id: 'client-123',
					name: 'Test Client',
					isFirstParty: false,
					redirectUris: ['http://127.0.0.1:4000/cb', 'https://client.example.org/cb'],
				}),
			);
			oauthSessionService.verifySession.mockReturnValue({
				...sessionPayload,
				redirectUri: 'http://127.0.0.1:4000/cb',
				requestedScopes: ['workflow:read', REQUEST_ONLY],
			});

			const result = await service.getConsentDetails('t', mock<User>({ id: 'user-1' }));
			expect(result).toMatchObject({ ok: true, scopes: ['workflow:read'] });

			await expect(
				service.handleConsentDecision('t', mock<User>({ id: 'user-1' }), true, [
					'workflow:read',
					REQUEST_ONLY,
				]),
			).rejects.toThrow(`Scopes cannot be granted: ${REQUEST_ONLY}`);
		});

		it('offers a request-only scope to a client that requested it', async () => {
			oauthSessionService.verifySession.mockReturnValue({
				...sessionPayload,
				requestedScopes: ['workflow:read', REQUEST_ONLY],
			});

			const result = await service.getConsentDetails('t', mock<User>({ id: 'user-1' }));

			expect(result).toMatchObject({ ok: true, scopes: ['workflow:read', REQUEST_ONLY] });
		});
	});
});
