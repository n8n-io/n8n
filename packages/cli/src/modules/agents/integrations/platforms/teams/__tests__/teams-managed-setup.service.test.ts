import { mock } from 'vitest-mock-extended';
import type { ClientOAuth2Options } from '@n8n/client-oauth2';
import type { User } from '@n8n/db';

import type { CredentialsFinderService } from '@n8n/backend-services';
import type { CredentialsService } from '@/credentials/credentials.service';
import type { CredentialsOverwrites } from '@/credentials-overwrites';
import type { ExternalHooks } from '@/external-hooks';
import type { OauthService } from '@/oauth/oauth.service';
import type { NamingService } from '@/services/naming.service';
import type { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';
import { BadRequestError } from '@n8n/errors';

import {
	REQUIRED_MANAGER_SCOPES,
	TEAMS_MANAGER_CREDENTIAL_TYPE,
	TeamsManagedSetupService,
} from '../teams-managed-setup.service';

const PROJECT_ID = 'project-1';
const AGENT_ID = 'agent-1';
const user = mock<User>({ id: 'user-1' });
const scope = { projectId: PROJECT_ID, agentId: AGENT_ID, user };

/**
 * What Entra records when the user consents to the credential as it stands,
 * rather than a list written out here. A hand-written grant can satisfy a
 * requirement the sign-in never asks for, which is the one case these tests
 * exist to catch.
 */
const ALL_SCOPES = ['openid', 'offline_access', ...REQUIRED_MANAGER_SCOPES].join(' ');

describe('TeamsManagedSetupService', () => {
	let credentialsService: ReturnType<typeof mock<CredentialsService>>;
	let credentialsFinderService: ReturnType<typeof mock<CredentialsFinderService>>;
	let credentialsOverwrites: ReturnType<typeof mock<CredentialsOverwrites>>;
	let oauthService: ReturnType<typeof mock<OauthService>>;
	let namingService: ReturnType<typeof mock<NamingService>>;
	let externalHooks: ReturnType<typeof mock<ExternalHooks>>;
	let sharedPersonalCredentialsFlagGate: ReturnType<typeof mock<SharedPersonalCredentialsFlagGate>>;
	let service: TeamsManagedSetupService;

	const withOverwrites = (overwrites: Record<string, unknown> | undefined) => {
		credentialsOverwrites.getOverwrites.mockReturnValue(overwrites as never);
	};

	/** One usable manager credential whose stored grant is `data`. */
	const withManagerCredential = (
		data: Record<string, unknown>,
		{ id = 'cred-1', name = 'Microsoft organization', type = TEAMS_MANAGER_CREDENTIAL_TYPE } = {},
	) => {
		credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([
			mock({ id, type }),
		] as never);
		credentialsFinderService.findCredentialForUser.mockResolvedValue(mock({ id, name }) as never);
		credentialsService.decrypt.mockResolvedValue(data as never);
	};

	beforeEach(() => {
		credentialsService = mock<CredentialsService>();
		credentialsFinderService = mock<CredentialsFinderService>();
		credentialsOverwrites = mock<CredentialsOverwrites>();
		oauthService = mock<OauthService>();
		oauthService.getBaseUrl.mockReturnValue('https://n8n.example.com/rest/oauth2-credential');
		oauthService.createCsrfState.mockResolvedValue(['secret', 'csrf-state', 'token']);
		namingService = mock<NamingService>();
		externalHooks = mock<ExternalHooks>();
		sharedPersonalCredentialsFlagGate = mock<SharedPersonalCredentialsFlagGate>();
		sharedPersonalCredentialsFlagGate.isEnabled.mockResolvedValue(true);
		service = new TeamsManagedSetupService(
			credentialsService,
			credentialsFinderService,
			credentialsOverwrites,
			oauthService,
			namingService,
			externalHooks,
			sharedPersonalCredentialsFlagGate,
		);
		withOverwrites({ clientId: 'client-id', clientSecret: 'client-secret' });
	});

	describe('isSetupAvailable', () => {
		it('is available when the overwrite supplies a client ID and secret', () => {
			expect(service.isSetupAvailable()).toBe(true);
		});

		it.each([
			['no overwrite at all', undefined],
			['only a client ID', { clientId: 'client-id' }],
			['only a secret', { clientSecret: 'client-secret' }],
			['blank values', { clientId: '  ', clientSecret: '  ' }],
		])('is unavailable with %s', (_label, overwrites) => {
			withOverwrites(overwrites);
			expect(service.isSetupAvailable()).toBe(false);
		});

		it('reads the overwrite for the manager credential type', () => {
			service.isSetupAvailable();
			expect(credentialsOverwrites.getOverwrites).toHaveBeenCalledWith(
				'microsoftTeamsManagerOAuth2Api',
			);
		});
	});

	describe('getSetupState', () => {
		it('reports the flow unavailable, and lists nothing, without an overwrite', async () => {
			withOverwrites(undefined);

			await expect(service.getSetupState(scope)).resolves.toEqual({
				managedSetupAvailable: false,
				managerCredentials: [],
				adminConsentUrl: null,
			});
			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).not.toHaveBeenCalled();
		});

		it('lists only sign-ins the project itself holds, never a personal one', async () => {
			withManagerCredential({
				oauthTokenData: { access_token: 'token', refresh_token: 'refresh-1', scope: ALL_SCOPES },
			});

			await service.getSetupState(scope);

			expect(credentialsService.getCredentialsAUserCanUseInAWorkflow).toHaveBeenCalledWith(
				scope.user,
				expect.objectContaining({ excludeResolvable: true }),
			);
		});

		it('lists a connected sign-in with its organisation', async () => {
			withManagerCredential({
				organizationName: 'Acme Corp',
				tenantId: 'tenant-1',
				oauthTokenData: { access_token: 'token', refresh_token: 'refresh-1', scope: ALL_SCOPES },
			});

			await expect(service.getSetupState(scope)).resolves.toMatchObject({
				managedSetupAvailable: true,
				managerCredentials: [
					{
						id: 'cred-1',
						name: 'Microsoft organization',
						connected: true,
						reconnectRequired: false,
						organizationName: 'Acme Corp',
						tenantId: 'tenant-1',
					},
				],
			});
		});

		/**
		 * Every provisioning step redeems the refresh token rather than the access
		 * token beside it, so a grant without one looks usable and fails on the
		 * first call.
		 */
		it('asks for a reconnect when the grant carries no refresh token', async () => {
			withManagerCredential({
				oauthTokenData: { access_token: 'token', scope: ALL_SCOPES },
			});

			const [summary] = (await service.getSetupState(scope)).managerCredentials;
			expect(summary).toMatchObject({ connected: true, reconnectRequired: true });
		});

		it('asks for a reconnect when the app that issued the sign-in is not in the overwrites', async () => {
			credentialsOverwrites.getManagedAuthState.mockReturnValue('missing-app');
			withManagerCredential({
				oauthTokenData: {
					access_token: 'token',
					refresh_token: 'refresh-1',
					scope: ALL_SCOPES,
					n8n_managed_version: 1,
				},
			});

			const [summary] = (await service.getSetupState(scope)).managerCredentials;
			expect(summary).toMatchObject({ connected: true, reconnectRequired: true });
		});

		it('reports a credential whose OAuth round trip never finished as not connected', async () => {
			withManagerCredential({});

			const [summary] = (await service.getSetupState(scope)).managerCredentials;
			expect(summary).toMatchObject({
				connected: false,
				reconnectRequired: false,
				organizationName: null,
				tenantId: null,
			});
		});

		/**
		 * A sign-in made before publishing existed carries no catalogue consent,
		 * and both scopes are admin-consent-only -- so it has to be redone rather
		 * than fail on the publish call.
		 */
		it('asks for a reconnect when the grant predates the catalogue scopes', async () => {
			withManagerCredential({
				oauthTokenData: {
					access_token: 'token',
					refresh_token: 'refresh-1',
					scope: 'openid https://graph.microsoft.com/Application.ReadWrite.All',
				},
			});

			const [summary] = (await service.getSetupState(scope)).managerCredentials;
			expect(summary).toMatchObject({ connected: true, reconnectRequired: true });
		});

		it('asks for a reconnect when a required scope is missing from the grant', async () => {
			withManagerCredential({
				oauthTokenData: {
					access_token: 'token',
					refresh_token: 'refresh-1',
					// Everything but the one scope that registers the app.
					scope: 'openid offline_access https://graph.microsoft.com/User.Read',
				},
			});

			const [summary] = (await service.getSetupState(scope)).managerCredentials;
			expect(summary.reconnectRequired).toBe(true);
		});

		/** Entra answers a `.default` sign-in with the granted permissions plus `.default` itself. */
		it.each([
			['accepts', REQUIRED_MANAGER_SCOPES.join(' '), false],
			['still checks', 'https://graph.microsoft.com/User.Read', true],
		])('%s the permissions a `.default` grant lists', async (_, listed, reconnectRequired) => {
			withManagerCredential({
				oauthTokenData: {
					access_token: 'token',
					refresh_token: 'refresh-1',
					scope: `profile openid email ${listed} https://graph.microsoft.com/.default`,
				},
			});

			const [summary] = (await service.getSetupState(scope)).managerCredentials;
			expect(summary.reconnectRequired).toBe(reconnectRequired);
		});

		it('accepts a granted scope that Entra returned without its resource prefix', async () => {
			withManagerCredential({
				oauthTokenData: {
					access_token: 'token',
					refresh_token: 'refresh-1',
					// Entra sometimes answers with the bare permission name.
					scope: REQUIRED_MANAGER_SCOPES.map((granted) =>
						granted.replace('https://graph.microsoft.com/', ''),
					).join(' '),
				},
			});

			const [summary] = (await service.getSetupState(scope)).managerCredentials;
			expect(summary.reconnectRequired).toBe(false);
		});

		it('ignores credentials of any other type', async () => {
			withManagerCredential({}, { type: 'microsoftEntraServicePrincipalApi' });

			await expect(service.getSetupState(scope)).resolves.toMatchObject({
				managedSetupAvailable: true,
				managerCredentials: [],
			});
		});

		it('skips a credential the user may not read', async () => {
			withManagerCredential({});
			credentialsFinderService.findCredentialForUser.mockResolvedValue(null as never);

			const state = await service.getSetupState(scope);
			expect(state.managerCredentials).toEqual([]);
		});
	});

	describe('the administrator consent prompt', () => {
		/**
		 * A sign-in cannot ask for Graph and Azure together, because a code is
		 * redeemed for one resource. `/.default` asks for every permission on the
		 * app registration instead, which is what makes one prompt cover both.
		 */
		it('asks for every permission on the registration, so one prompt covers both APIs', async () => {
			const url = new URL(String(await service.adminConsentUrl()));

			expect(url.searchParams.get('scope')).toBe('https://graph.microsoft.com/.default');
			expect(url.searchParams.get('client_id')).toBe('client-id');
		});

		it('never offers organisation consent to a personal account', async () => {
			// `common` would; `organizations` cannot.
			expect(String(await service.adminConsentUrl())).toContain('/organizations/');
			expect(String(await service.adminConsentUrl())).not.toContain('/common/');
		});

		it('comes back with the setup state, so the step can offer it', async () => {
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([] as never);

			const state = await service.getSetupState(scope);

			expect(state.adminConsentUrl).toBe(await service.adminConsentUrl());
		});

		it('offers nothing when the instance has no manager client credentials', async () => {
			withOverwrites(undefined);

			expect(await service.adminConsentUrl()).toBeNull();
		});

		it('sends the administrator back to the instance when no hook changes the options', async () => {
			const url = new URL(String(await service.adminConsentUrl()));

			expect(url.searchParams.get('redirect_uri')).toBe(
				'https://n8n.example.com/rest/oauth2-credential/callback',
			);
			expect(url.searchParams.get('state')).toBe('csrf-state');
		});

		/**
		 * On Cloud the manager app registers only the OAuth proxy, and the proxy
		 * routes the answer by the state. The hook sets both.
		 */
		it('uses the redirect URI and state that the oauth2.authenticate hook returns', async () => {
			externalHooks.run.mockImplementation(async (name, args) => {
				if (name !== 'oauth2.authenticate') return;
				const [options] = args as [ClientOAuth2Options];
				options.redirectUri = 'https://oauth.n8n.cloud/oauth2/callback';
				options.state = 'proxy-state';
			});

			const url = new URL(String(await service.adminConsentUrl()));

			expect(externalHooks.run).toHaveBeenCalledWith('oauth2.authenticate', [
				expect.objectContaining({ clientId: 'client-id' }),
			]);
			expect(url.searchParams.get('redirect_uri')).toBe('https://oauth.n8n.cloud/oauth2/callback');
			expect(url.searchParams.get('state')).toBe('proxy-state');
		});

		it('offers no link, but keeps the setup state, when the hook fails', async () => {
			externalHooks.run.mockRejectedValue(new Error('hook failed'));
			credentialsService.getCredentialsAUserCanUseInAWorkflow.mockResolvedValue([] as never);

			await expect(service.getSetupState(scope)).resolves.toMatchObject({
				managedSetupAvailable: true,
				adminConsentUrl: null,
			});
		});
	});

	describe('createManagerCredential', () => {
		it('creates an empty, uniquely named credential of the manager type in the agent project', async () => {
			namingService.getUniqueCredentialName.mockResolvedValue('Microsoft organization 2');
			credentialsService.createUnmanagedCredential.mockResolvedValue(
				mock({ id: 'cred-new', name: 'Microsoft organization 2' }) as never,
			);

			await expect(service.createManagerCredential(scope)).resolves.toEqual({
				id: 'cred-new',
				name: 'Microsoft organization 2',
				type: 'microsoftTeamsManagerOAuth2Api',
				isResolvable: false,
			});
			expect(namingService.getUniqueCredentialName).toHaveBeenCalledWith('Microsoft organization');
			expect(credentialsService.createUnmanagedCredential).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'Microsoft organization 2',
					type: 'microsoftTeamsManagerOAuth2Api',
					data: {},
					projectId: PROJECT_ID,
				}),
				user,
			);
		});

		it('refuses when the flow is unavailable', async () => {
			withOverwrites(undefined);

			await expect(service.createManagerCredential(scope)).rejects.toThrow(BadRequestError);
			expect(credentialsService.createUnmanagedCredential).not.toHaveBeenCalled();
		});
	});
});
