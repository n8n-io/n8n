import type {
	CreateTeamsManagerCredentialResponse,
	TeamsManagedSetupState,
	TeamsManagerCredentialSummary,
} from '@n8n/api-types';
import type { ClientOAuth2Options } from '@n8n/client-oauth2';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

import { CredentialsFinderService } from '@n8n/backend-services';
import { CredentialsService } from '@/credentials/credentials.service';
import { CredentialsOverwrites } from '@/credentials-overwrites';
import { ExternalHooks } from '@/external-hooks';
import { OauthService, OauthVersion } from '@/oauth/oauth.service';
import { NamingService } from '@/services/naming.service';
import { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';
import { BadRequestError } from '@n8n/errors';

import { stringProperty } from '../../integration-helpers';

export const TEAMS_MANAGER_CREDENTIAL_TYPE = 'microsoftTeamsManagerOAuth2Api';

/**
 * `organizations` rather than `common`, because a personal account cannot grant
 * organisation consent and `common` would offer it one.
 */
const ADMIN_CONSENT_URL = 'https://login.microsoftonline.com/organizations/v2.0/adminconsent';
const ADMIN_CONSENT_SCOPE = 'https://graph.microsoft.com/.default';
const DEFAULT_MANAGER_CREDENTIAL_NAME = 'Microsoft organization';

/**
 * Scopes this flow cannot work without. A credential connected before the list
 * changed still holds a valid token, so it is reported as needing a reconnect
 * rather than being hidden -- the user keeps the credential and re-consents.
 *
 * Every entry must be on the app registration, which the sign-in asks for
 * through `.default`, and among the scopes the refresh asks for. A scope that
 * is never granted keeps the reconnect from clearing, and the setup stays
 * locked for everyone.
 */
export const REQUIRED_MANAGER_SCOPES = [
	'https://graph.microsoft.com/Application.ReadWrite.All',
	'https://graph.microsoft.com/AppCatalog.ReadWrite.All',
	'https://graph.microsoft.com/AppCatalog.Submit',
] as const;

export interface TeamsManagedSetupScope {
	projectId: string;
	agentId: string;
	user: User;
}

function childRecord(
	record: Record<string, unknown>,
	key: string,
): Record<string, unknown> | undefined {
	const child = record[key];
	return isRecord(child) ? child : undefined;
}

/** Entra returns granted scopes space-separated, and drops the resource prefix for some. */
function grantedScopes(scope: string | undefined): Set<string> {
	if (!scope) return new Set();
	const granted = new Set<string>();
	for (const entry of scope.split(' ')) {
		if (!entry) continue;
		granted.add(entry);
		const short = entry.split('/').pop();
		if (short) granted.add(short);
	}
	return granted;
}

function isMissingScope(granted: Set<string>, required: string): boolean {
	const short = required.split('/').pop();
	return !granted.has(required) && !(short !== undefined && granted.has(short));
}

/**
 * The recommended ("managed") Teams setup: an n8n-owned multi-tenant Entra app,
 * consented once by the customer's tenant admin, acting in their tenant.
 *
 * This service owns only the sign-in half — whether the flow is available at
 * all, and which sign-ins the project already has. Provisioning rides on top of
 * the credentials it hands back.
 */
@Service()
export class TeamsManagedSetupService {
	constructor(
		private readonly credentialsService: CredentialsService,
		private readonly credentialsFinderService: CredentialsFinderService,
		private readonly credentialsOverwrites: CredentialsOverwrites,
		private readonly oauthService: OauthService,
		private readonly namingService: NamingService,
		private readonly externalHooks: ExternalHooks,
		private readonly sharedPersonalCredentialsFlagGate: SharedPersonalCredentialsFlagGate,
	) {}

	/**
	 * Cloud supplies the manager app through credential overwrites. A
	 * self-hosted operator who supplies their own client ID and secret the same
	 * way gets the flow too; everyone else sees only the manual stepper.
	 */
	isSetupAvailable(): boolean {
		const overwrite = this.credentialsOverwrites.getOverwrites(TEAMS_MANAGER_CREDENTIAL_TYPE);
		return (
			typeof overwrite?.clientId === 'string' &&
			overwrite.clientId.trim().length > 0 &&
			typeof overwrite.clientSecret === 'string' &&
			overwrite.clientSecret.trim().length > 0
		);
	}

	assertSetupAvailable(): void {
		if (!this.isSetupAvailable()) {
			throw new BadRequestError('The recommended Microsoft Teams setup is not available here.');
		}
	}

	/**
	 * One prompt that approves everything n8n needs, across both Microsoft Graph
	 * and Azure management.
	 *
	 * The sign-in asks for `/.default` too, but Entra prompts for it only on the
	 * first consent. This prompt always asks, so it also approves what an earlier
	 * Graph-only consent left out. An administrator does this once per
	 * organization.
	 *
	 * It names the default app, not the one a connected sign-in may be bound to.
	 */
	async adminConsentUrl(): Promise<string | null> {
		const overwrite = this.credentialsOverwrites.getOverwrites(TEAMS_MANAGER_CREDENTIAL_TYPE);
		const clientId = typeof overwrite?.clientId === 'string' ? overwrite.clientId.trim() : '';
		if (!clientId) return null;

		// Cloud's `oauth2.authenticate` hook points the redirect at its OAuth proxy
		// and adds the host to the base64 JSON state, so the state uses the sign-in
		// format. The token in the state is never checked: the grant lands on the
		// tenant, not on n8n.
		const [, state] = await this.oauthService.createCsrfState();
		const options: ClientOAuth2Options = {
			clientId,
			accessTokenUri: '',
			authorizationUri: ADMIN_CONSENT_URL,
			redirectUri: `${this.oauthService.getBaseUrl(OauthVersion.V2)}/callback`,
			scopes: [ADMIN_CONSENT_SCOPE],
			state,
		};
		try {
			await this.externalHooks.run('oauth2.authenticate', [options]);
		} catch {
			// `ExternalHooks.run` already logs and reports the failure.
			return null;
		}

		const query = new URLSearchParams({
			client_id: clientId,
			scope: ADMIN_CONSENT_SCOPE,
			redirect_uri: options.redirectUri ?? '',
			state: options.state ?? '',
		});
		return `${ADMIN_CONSENT_URL}?${query.toString()}`;
	}

	async getSetupState(options: TeamsManagedSetupScope): Promise<TeamsManagedSetupState> {
		if (!this.isSetupAvailable()) {
			return { managedSetupAvailable: false, managerCredentials: [], adminConsentUrl: null };
		}

		const usable = await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(
			options.user,
			{
				projectId: options.projectId,
				excludeResolvable: true,
				// The personal route stays closed while the feature flag is off.
				...((await this.sharedPersonalCredentialsFlagGate.isEnabled())
					? {}
					: { excludePersonalRoute: true }),
			},
		);

		const managerCredentials: TeamsManagerCredentialSummary[] = [];
		for (const candidate of usable) {
			if (candidate.type !== TEAMS_MANAGER_CREDENTIAL_TYPE) continue;
			const credential = await this.credentialsFinderService.findCredentialForUser(
				candidate.id,
				options.user,
				['credential:read'],
			);
			if (!credential) continue;

			const rawData = await this.credentialsService.decrypt(credential, true);
			managerCredentials.push({
				id: credential.id,
				name: credential.name,
				...this.summarizeGrant(rawData),
			});
		}

		return {
			managedSetupAvailable: true,
			managerCredentials,
			adminConsentUrl: await this.adminConsentUrl(),
		};
	}

	/**
	 * Creates the empty credential the OAuth round trip fills in. The frontend
	 * then drives the sign-in, exactly as the Slack manager credential does.
	 */
	async createManagerCredential(
		options: TeamsManagedSetupScope,
	): Promise<CreateTeamsManagerCredentialResponse> {
		this.assertSetupAvailable();
		const credential = await this.credentialsService.createUnmanagedCredential(
			{
				name: await this.namingService.getUniqueCredentialName(DEFAULT_MANAGER_CREDENTIAL_NAME),
				type: TEAMS_MANAGER_CREDENTIAL_TYPE,
				data: {},
				projectId: options.projectId,
			},
			options.user,
		);
		return {
			id: credential.id,
			name: credential.name,
			type: TEAMS_MANAGER_CREDENTIAL_TYPE,
			isResolvable: false,
		};
	}

	private summarizeGrant(
		rawData: ICredentialDataDecryptedObject,
	): Pick<
		TeamsManagerCredentialSummary,
		'connected' | 'reconnectRequired' | 'organizationName' | 'tenantId'
	> {
		const data = rawData as Record<string, unknown>;
		const tokenData = childRecord(data, 'oauthTokenData');
		const connected = typeof stringProperty(tokenData, 'access_token') === 'string';
		const granted = grantedScopes(stringProperty(tokenData, 'scope'));
		// Every step redeems the refresh token rather than the access token it was
		// issued beside. Without one the sign-in looks usable and fails on the
		// first call, so it is a sign-in to redo.
		const canRefresh = typeof stringProperty(tokenData, 'refresh_token') === 'string';

		return {
			connected,
			reconnectRequired:
				connected &&
				(!canRefresh ||
					REQUIRED_MANAGER_SCOPES.some((scope) => isMissingScope(granted, scope)) ||
					// The app that issued the sign-in is not in the overwrites any more.
					this.credentialsOverwrites.getManagedAuthState(TEAMS_MANAGER_CREDENTIAL_TYPE, data) ===
						'missing-app'),
			// Written by the provisioning step once it has read the tenant; absent
			// until then, which is why both are nullable rather than empty strings.
			organizationName: stringProperty(data, 'organizationName') ?? null,
			tenantId: stringProperty(data, 'tenantId') ?? null,
		};
	}
}
