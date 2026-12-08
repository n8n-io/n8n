import type { BaseTextKey } from '@n8n/i18n';
import { CREDENTIAL_BLANKING_VALUE } from 'n8n-workflow';

import type {
	TrustedSource,
	TrustedSourceConfigPayload,
	TrustedSourceIdentity,
	TrustedSourceOauth2Authentication,
	TrustedSourceSurfaceId,
} from './trusted-sources.types';

/** The order of the surface matrix. `trigger` covers webhook, form, chat and MCP triggers. */
export const TRUSTED_SOURCE_SURFACES: Array<{
	id: TrustedSourceSurfaceId;
	labelKey: BaseTextKey;
	/** Short label for the tags of the list. */
	tagKey: BaseTextKey;
	descriptionKey: BaseTextKey;
}> = [
	{
		id: 'sso-login',
		labelKey: 'settings.trustedSources.surface.sso-login',
		tagKey: 'settings.trustedSources.surfaceTag.sso-login',
		descriptionKey: 'settings.trustedSources.surface.sso-login.description',
	},
	{
		id: 'trigger',
		labelKey: 'settings.trustedSources.surface.trigger',
		tagKey: 'settings.trustedSources.surfaceTag.trigger',
		descriptionKey: 'settings.trustedSources.surface.trigger.description',
	},
	{
		id: 'public-api',
		labelKey: 'settings.trustedSources.surface.public-api',
		tagKey: 'settings.trustedSources.surfaceTag.public-api',
		descriptionKey: 'settings.trustedSources.surface.public-api.description',
	},
	{
		id: 'instance-mcp',
		labelKey: 'settings.trustedSources.surface.instance-mcp',
		tagKey: 'settings.trustedSources.surfaceTag.instance-mcp',
		descriptionKey: 'settings.trustedSources.surface.instance-mcp.description',
	},
	{
		id: 'apps',
		labelKey: 'settings.trustedSources.surface.apps',
		tagKey: 'settings.trustedSources.surfaceTag.apps',
		descriptionKey: 'settings.trustedSources.surface.apps.description',
	},
	{
		id: 'mcp-servers',
		labelKey: 'settings.trustedSources.surface.mcp-servers',
		tagKey: 'settings.trustedSources.surfaceTag.mcp-servers',
		descriptionKey: 'settings.trustedSources.surface.mcp-servers.description',
	},
];

/** The surfaces that are on, in matrix order. */
export const enabledSurfaces = (source: TrustedSource): TrustedSourceSurfaceId[] =>
	TRUSTED_SOURCE_SURFACES.map(({ id }) => id).filter((id) => source.config.surfaces[id]);

export const holdsSsoLogin = (source: TrustedSource): boolean =>
	source.config.login !== undefined || source.config.surfaces['sso-login'] !== undefined;

/** The surfaces that the API writes. The SSO settings own `sso-login`. */
export type EditableSurfaceId = Exclude<TrustedSourceSurfaceId, 'sso-login'>;

export const EDITABLE_SURFACES = TRUSTED_SOURCE_SURFACES.map(({ id }) => id).filter(
	(id): id is EditableSurfaceId => id !== 'sso-login',
);

/** The token types an SSO save allows. Keycloak and others mint access tokens with `typ: JWT`. */
export const DEFAULT_TOKEN_TYPES = ['JWT', 'at+jwt', 'application/at+jwt'];

/** The editable fields of a source, as the form holds them. Lists are comma-separated text. */
export type TrustedSourceDraft = {
	name: string;
	issuer: string;
	surfaces: Record<EditableSurfaceId, { on: boolean; audiences: string }>;
	tokenTypes: string;
	clientId: string;
	/** The blanking value when a secret is stored. Sending it back keeps the stored secret. */
	clientSecret: string;
	linkByEmail: TrustedSourceIdentity['linkByEmail'];
	provision: 'off' | 'jit';
	roleMappingMode: TrustedSourceIdentity['roleMapping']['mode'];
	fallbackInstanceRole: string;
};

const splitList = (value: string) =>
	value
		.split(',')
		.map((item) => item.trim())
		.filter((item) => item.length > 0);

export const isEditable = (source: TrustedSource) => source.managedBy === 'admin';

/** A SAML source holds the SAML settings: the API can rename it but not change its config. */
export const isConfigEditable = (source: TrustedSource) =>
	isEditable(source) && source.config.authentication.type === 'oauth2';

export function toDraft(source: TrustedSource): TrustedSourceDraft {
	const { authentication, surfaces, identity } = source.config;
	const oauth2 = authentication.type === 'oauth2' ? authentication : undefined;
	return {
		name: source.name,
		issuer: source.issuer,
		surfaces: Object.fromEntries(
			EDITABLE_SURFACES.map((id) => [
				id,
				{ on: surfaces[id] !== undefined, audiences: surfaces[id]?.audiences?.join(', ') ?? '' },
			]),
		) as TrustedSourceDraft['surfaces'],
		tokenTypes: (oauth2?.allowedTokenTypes ?? DEFAULT_TOKEN_TYPES).join(', '),
		clientId: oauth2?.client?.kind === 'registered' ? oauth2.client.clientId : '',
		clientSecret:
			oauth2?.client?.kind === 'registered' && oauth2.client.clientSecret
				? CREDENTIAL_BLANKING_VALUE
				: '',
		linkByEmail: identity.linkByEmail,
		provision: identity.provision.person ?? identity.provision.human ?? 'off',
		roleMappingMode: identity.roleMapping.mode,
		fallbackInstanceRole: identity.roleMapping.fallbackInstanceRole ?? '',
	};
}

/**
 * The whole config for `PATCH` or `POST`, built on the stored one so fields the form does not
 * show keep their values. A blanked client secret goes back as is: the server keeps the stored one.
 */
export function toConfigPayload(
	draft: TrustedSourceDraft,
	base?: TrustedSource,
): TrustedSourceConfigPayload {
	const stored = base?.config.authentication;
	const authentication: TrustedSourceOauth2Authentication =
		stored?.type === 'oauth2'
			? { ...stored }
			: {
					type: 'oauth2',
					discovery: { mode: 'auto' },
					keys: { kind: 'jwks-uri' },
					allowedTokenTypes: DEFAULT_TOKEN_TYPES,
					algorithms: [
						'RS256',
						'RS384',
						'RS512',
						'ES256',
						'ES384',
						'ES512',
						'PS256',
						'PS384',
						'PS512',
					],
				};
	authentication.allowedTokenTypes = splitList(draft.tokenTypes);
	const clientId = draft.clientId.trim();
	if (clientId) {
		const storedClient = stored?.type === 'oauth2' ? stored.client : undefined;
		// An omitted secret clears the stored one, so the secret comes from the draft only.
		authentication.client = {
			kind: 'registered',
			clientId,
			...(storedClient?.kind === 'registered' &&
				storedClient.scopes && { scopes: storedClient.scopes }),
			...(draft.clientSecret && { clientSecret: draft.clientSecret }),
		};
	} else {
		delete authentication.client;
	}

	const surfaces: TrustedSourceConfigPayload['surfaces'] = {};
	for (const id of EDITABLE_SURFACES) {
		const surface = draft.surfaces[id];
		if (!surface.on) continue;
		const audiences = splitList(surface.audiences);
		surfaces[id] = audiences.length ? { audiences } : {};
	}

	const storedIdentity = base?.config.identity;
	const fallbackInstanceRole = draft.fallbackInstanceRole.trim();
	return {
		version: 3,
		authentication,
		surfaces,
		identity: {
			...storedIdentity,
			linkByEmail: draft.linkByEmail,
			provision: { person: draft.provision },
			roleMapping: {
				...storedIdentity?.roleMapping,
				mode: draft.roleMappingMode,
				fallbackInstanceRole: fallbackInstanceRole || undefined,
			},
		},
	};
}

/**
 * The source client is required when a surface uses it: the trigger sign-in always does, and the
 * SSO login does when the SSO settings do not set their own client.
 */
export const isClientRequired = (
	draft: TrustedSourceDraft,
	ssoLoginOn: boolean,
	ssoUsesOwnClient: boolean,
): boolean => draft.surfaces.trigger.on || (ssoLoginOn && !ssoUsesOwnClient);

export const isClientMissing = (
	draft: TrustedSourceDraft,
	ssoLoginOn: boolean,
	ssoUsesOwnClient: boolean,
): boolean => isClientRequired(draft, ssoLoginOn, ssoUsesOwnClient) && !draft.clientId.trim();
