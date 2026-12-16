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
	TRUSTED_SOURCE_BECAME_HEALTHY: {
		name: 'Trusted source became healthy',
		description:
			'Discovery fetched every document an admin-managed trusted source needs, and the source was not healthy before. Fires on the first successful discovery, on every recovery from an error, and after an admin changes the issuer or config, which resets the source. The seeded system source does not report.',
		properties: z.object({
			source_id: z.string(),
		}),
	},
});
