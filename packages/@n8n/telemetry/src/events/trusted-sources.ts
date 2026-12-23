import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

/** How a source is configured, as enums only: no issuer, endpoints or client credentials. */
const configFacets = {
	discovery_mode: z
		.enum(['auto', 'manual', 'none'])
		.describe(
			"'auto' resolves the issuer's well-known documents; 'manual' uses admin-entered URLs; 'none' is a source with nothing to discover, such as a SAML source",
		),
	client_kind: z
		.enum(['registered', 'virtual'])
		.nullable()
		.describe('Null when the source has no OAuth2 client configured'),
	// Keep in sync with `SurfaceIdSchema` in @n8n/inbound-auth; the typed `track` call fails otherwise.
	surfaces: z
		.array(z.enum(['public-api', 'instance-mcp', 'trigger', 'apps', 'mcp-servers', 'sso-login']))
		.describe('The surfaces the source may authenticate on'),
	identity_subject: z
		.enum(['n8n-user-id', 'binding'])
		.describe(
			"'binding' maps the token subject to a user through a stored binding; 'n8n-user-id' takes the subject as the user id",
		),
	link_by_email: z
		.enum(['off', 'verified-only', 'any'])
		.describe('Whether an unbound subject may be linked to an existing user by email claim'),
	provision_human: z
		.enum(['off', 'jit'])
		.meta({ deprecated: true })
		.describe('Deprecated: renamed to provision_person, which carries the same value.'),
	provision_person: z
		.enum(['off', 'jit'])
		.describe("'jit' creates a user on first authentication when no binding or email match exists"),
	role_mapping_mode: z
		.enum(['off', 'on-provision', 'continuous'])
		.describe(
			"'on-provision' assigns roles from claims once at user creation; 'continuous' re-evaluates them on every authentication",
		),
};

export const TRUSTED_SOURCES_TELEMETRY = defineTelemetryEvents({
	USER_CREATED_TRUSTED_SOURCE: {
		name: 'User created trusted source',
		description:
			'An admin created a trusted source through the REST API. Only admin-managed sources report; the seeded system source does not.',
		properties: z.object({
			user_id: z.string(),
			source_id: z.string(),
			...configFacets,
		}),
	},
	USER_UPDATED_TRUSTED_SOURCE: {
		name: 'User updated trusted source',
		description:
			'An admin changed the name, issuer, config or bindings of a trusted source through the REST API. The facets describe the config after the change. An empty patch does not report.',
		properties: z.object({
			user_id: z.string(),
			source_id: z.string(),
			...configFacets,
		}),
	},
	USER_DELETED_TRUSTED_SOURCE: {
		name: 'User deleted trusted source',
		description: 'An admin deleted a trusted source through the REST API.',
		properties: z.object({
			user_id: z.string(),
			source_id: z.string(),
		}),
	},
	TRUSTED_SOURCE_AUTHENTICATED_FIRST_REQUEST: {
		name: 'Trusted source authenticated first request',
		description:
			'An admin-managed trusted source verified a token and resolved a user for the first time since it was created. Fires once per source, from the instance that handled the request. The seeded system source does not report.',
		properties: z.object({
			source_id: z.string(),
			surface: z
				.enum(['public-api', 'instance-mcp', 'trigger', 'apps', 'mcp-servers', 'sso-login'])
				.describe('The surface the first authenticated request arrived on'),
		}),
	},
	OIDC_TRUSTED_SOURCE_SYNC_FAILED: {
		name: 'OIDC trusted source sync failed',
		description:
			'At startup, the instance could not bring the trusted source of the OIDC login in line with the saved OIDC settings. The check runs on each start of a main instance with OIDC configured, so a failure that persists reports again on each start. The login still reads the saved OIDC settings, so users can still sign in.',
		properties: z.object({
			reason: z
				.enum([
					'not_json_object',
					'invalid_settings',
					'secret_not_decryptable',
					'not_valid_trusted_source',
					'discovery_failed',
					'write_failed',
					'unexpected_error',
				])
				.describe(
					'`not_json_object`, `invalid_settings`, `secret_not_decryptable`: the saved OIDC settings are corrupt. `not_valid_trusted_source`: the saved settings cannot be expressed as a trusted source. `discovery_failed`: the identity provider could not be reached to read its issuer. `write_failed`: the trusted source could not be written, for example because the issuer belongs to another source. `unexpected_error`: any other failure',
				),
			had_source: z
				.boolean()
				.nullable()
				.describe(
					'Whether a trusted source held the OIDC login before the check. When true and the settings are corrupt, that source is set to the error status. Null when the check failed before it looked for the source',
				),
			login_enabled: z
				.boolean()
				.nullable()
				.describe('Whether OIDC login is on in the saved settings. Null when they cannot be read'),
		}),
	},
	OIDC_LOGIN_USED_FALLBACK: {
		name: 'OIDC login used fallback',
		description:
			'With the SSO trusted source feature flag on, one step of the OIDC login could not use the trusted source, or failed with its settings. That step used the saved OIDC settings, so the user could still sign in. After the code was used, the login starts again with the saved OIDC settings. No fallback for a login that is off, a cancel by the user, a callback with another state, or a failure while n8n finds, creates or refuses the user. Fires from the instance that handled the step. The property values are bounded, and the event sends no user, source, issuer or other identifiers.',
		userIdOptional: true,
		properties: z.object({
			// Keep in sync with `OidcLoginFallbackReason` in packages/cli; the typed `track` call fails otherwise.
			reason: z
				.enum([
					'source-unreadable',
					'no-holder',
					'discovery-failed',
					'idp-error',
					'code-exchange-failed',
					'token-invalid',
					'userinfo-failed',
					'unexpected-error',
				])
				.describe(
					'`source-unreadable`: the trusted source could not be read. `no-holder`: no source, or more than one source, holds the OIDC login. `discovery-failed`: discovery with the settings of the source failed. `idp-error`: the provider sent an error, and no code, to the callback. `code-exchange-failed`: the code exchange failed, or the ID token was refused. `token-invalid`: the ID token had no readable claims. `userinfo-failed`: the UserInfo request failed. `unexpected-error`: another step of the login start failed',
				),
			// Keep in sync with `OidcLoginFallbackStage` in packages/cli; the typed `track` call fails otherwise.
			stage: z
				.enum(['login-start', 'callback', 'logout', 'test'])
				.describe(
					'The step of the OIDC flow that fell back. `test` is the connection test that an admin starts from the SSO settings',
				),
		}),
	},
	TRUSTED_SOURCE_BECAME_HEALTHY: {
		name: 'Trusted source became healthy',
		description:
			'Discovery fetched every document an admin-managed trusted source needs, and the source was not healthy before. Fires on the first successful discovery, on every recovery from an error, and after an admin changes the issuer or config, which resets the source. The seeded system source does not report.',
		properties: z.object({
			source_id: z.string(),
		}),
	},
	TRUSTED_SOURCE_BECAME_UNHEALTHY: {
		name: 'Trusted source became unhealthy',
		description:
			'Discovery could not fetch a document that an admin-managed trusted source needs, and the source was healthy or not checked before. Fires once for each change to the error status, from the instance that ran discovery. A source that stays in the error status does not report again. A source of the SAML type has nothing to discover and does not report. The seeded system source does not report.',
		properties: z.object({
			source_id: z.string(),
			reason: z
				.enum(['request_failed', 'invalid_metadata'])
				.describe(
					'`request_failed`: a request to the identity provider failed, for example a timeout or an HTTP error. `invalid_metadata`: a document is missing, is not valid, or names another issuer',
				),
		}),
	},
	SSO_SETTINGS_CHANGED_TRUSTED_SOURCE: {
		name: 'SSO settings changed trusted source',
		description:
			'A save of the SAML or OIDC settings, or the startup step that brings the trusted sources in line with them, created a trusted source for the SSO login, merged the login into a source, or removed the login from a source. One event for each source that changed. A save that leaves the source as it is does not report. The audit events `n8n.audit.trusted-source.created`, `.updated` and `.deleted` record the same change of a save with the issuer. The startup step can run before the audit log starts, so the audit log can miss a change at startup.',
		properties: z.object({
			source_id: z.string(),
			protocol: z.enum(['saml', 'oidc']),
			origin: z
				.enum(['sso-settings', 'startup'])
				.describe(
					'`sso-settings`: an admin saved the SSO settings on the settings page or through the public API. `startup`: the startup step stored settings that an older version or environment variables wrote, or removed the login of deleted settings',
				),
			change: z
				.enum(['created', 'updated', 'login-removed', 'deleted'])
				.describe(
					'`created`: a new source holds the login. `updated`: an existing source took the login, or its login settings changed. `login-removed`: the source lost the login and keeps its other surfaces. `deleted`: the source lost the login and had no surface left',
				),
		}),
	},
	INSTANCE_CHECKED_SSO_TRUSTED_SOURCE_AT_STARTUP: {
		name: 'Instance checked SSO trusted source at startup',
		description:
			'At the start of a main instance, the step that keeps the trusted source of the SSO login in line with the saved SAML or OIDC settings finished. Reports on each start of each main instance that has settings for the protocol, so it shows whether the upgrade gave the saved settings their trusted source. An instance with no settings for the protocol reports when a source still holds the login of the protocol, for example after environment variables turn OIDC off, and when the step fails or a save changes the settings during the start. For OIDC, a failure also reports `OIDC trusted source sync failed`.',
		properties: z.object({
			protocol: z.enum(['saml', 'oidc']),
			outcome: z
				.enum(['created', 'updated', 'unchanged', 'removed', 'skipped', 'superseded', 'failed'])
				.describe(
					'`created`: no source held the login before, and now one does. `updated`: the source of the login changed. `unchanged`: the source already matched the settings. `removed`: the settings name no identity provider, so the login left the trusted sources. `skipped`: the trusted source module is not active. `superseded`: a save changed the settings during the start, and that save writes the source. `failed`: see `reason`',
				),
			reason: z
				.enum([
					'invalid_metadata',
					'not_json_object',
					'invalid_settings',
					'secret_not_decryptable',
					'not_valid_trusted_source',
					'discovery_failed',
					'write_failed',
					'unexpected_error',
				])
				.nullable()
				.describe(
					'Null unless the outcome is `failed`. `invalid_metadata`: the SAML identity provider metadata names no entity ID. `not_json_object`, `invalid_settings`, `secret_not_decryptable`: the saved OIDC settings are corrupt. `not_valid_trusted_source`: the settings cannot be expressed as a trusted source. `discovery_failed`: the OIDC provider could not be reached to read its issuer. `write_failed`: the trusted source could not be written. `unexpected_error`: any other failure',
				),
			login_enabled: z
				.boolean()
				.nullable()
				.describe(
					'Whether the SSO login is on in the saved settings. Null when they cannot be read',
				),
		}),
	},
});
