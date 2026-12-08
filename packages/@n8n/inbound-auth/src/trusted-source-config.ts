import { GLOBAL_OWNER_ROLE_SLUG } from '@n8n/permissions';
import { UnexpectedError } from '@n8n/errors';
import { z } from 'zod';

/**
 * Asymmetric-only JWT algorithms accepted for trusted sources.
 * Symmetric (HMAC) and 'none' are excluded by design.
 */
export const JwtAlgorithmSchema = z.enum([
	'RS256',
	'RS384',
	'RS512',
	'ES256',
	'ES384',
	'ES512',
	'PS256',
	'PS384',
	'PS512',
]);
export type JwtAlgorithm = z.infer<typeof JwtAlgorithmSchema>;

/** A single rule mapping claims to an instance or project role. Bounds match the public API DTO. */
export const RoleMappingRuleSchema = z.object({
	id: z.string().min(1),
	expression: z.string().min(1),
	role: z.string().min(1).max(128),
	/** undefined = instance role rule; set = project role rule */
	projectId: z.string().min(1).optional(),
	enabled: z.boolean(),
	description: z.string().optional(),
});
export type RoleMappingRule = z.infer<typeof RoleMappingRuleSchema>;

// `sso-login` is the n8n sign-in itself: only the SSO settings save writes it.
export const SurfaceIdSchema = z.enum([
	'public-api',
	'instance-mcp',
	'trigger',
	'apps',
	'mcp-servers',
	'sso-login',
]);
export type SurfaceId = z.infer<typeof SurfaceIdSchema>;

export const ManagedBySchema = z.enum(['system', 'admin']);
export type ManagedBy = z.infer<typeof ManagedBySchema>;

// An admin-supplied endpoint is fetched server-side, so it must be https.
export const HttpsUrl = z
	.string()
	.url()
	.refine((url) => url.startsWith('https://'), { message: 'must be an https URL' });

export const Oauth2AuthenticationSchema = z.object({
	type: z.literal('oauth2'),
	discovery: z
		.discriminatedUnion('mode', [
			z.object({ mode: z.literal('auto') }),
			z.object({
				mode: z.literal('manual'),
				metadataUrl: HttpsUrl.optional(),
				jwksUri: HttpsUrl.optional(),
				authorizationEndpoint: HttpsUrl.optional(),
				tokenEndpoint: HttpsUrl.optional(),
			}),
		])
		.default({ mode: 'auto' }),
	keys: z
		.discriminatedUnion('kind', [
			z.object({ kind: z.literal('jwks-uri') }),
			z.object({ kind: z.literal('local-keystore') }),
		])
		.default({ kind: 'jwks-uri' }),
	// A union with one member, so introspection can be added later without a version bump.
	verification: z
		.discriminatedUnion('mode', [z.object({ mode: z.literal('jwt') })])
		.default({ mode: 'jwt' }),
	allowedTokenTypes: z.array(z.string().min(1)).min(1).default(['at+jwt', 'application/at+jwt']),
	algorithms: z
		.array(JwtAlgorithmSchema)
		.min(1)
		.default([...JwtAlgorithmSchema.options]),
	// Upper bounds keep both windows from disabling `exp`/`nbf` checks. Relaxing later is additive.
	maxTokenLifetimeSeconds: z.number().int().positive().max(86400).default(86400),
	clockSkewSeconds: z.number().int().nonnegative().max(300).default(60),
	client: z
		.discriminatedUnion('kind', [
			z.object({
				kind: z.literal('registered'),
				clientId: z.string().min(1),
				clientSecret: z.string().min(1).optional(),
				scopes: z.array(z.string()).optional(),
			}),
			z.object({ kind: z.literal('virtual') }),
		])
		.optional(),
});
export type Oauth2Authentication = z.infer<typeof Oauth2AuthenticationSchema>;

/**
 * SAML is not OAuth2: no client, no token endpoint, no key URL. The source holds the identity
 * provider metadata and the binding and signing settings the login needs. Only the SAML settings
 * save writes it, and only the SSO login reads it.
 */
export const SamlAuthenticationSchema = z.object({
	type: z.literal('saml'),
	// Empty until the admin supplies it: the SSO page can save other settings before the metadata.
	metadata: z.string().default(''),
	metadataUrl: z.string().min(1).optional(),
	loginBinding: z.enum(['redirect', 'post']).default('redirect'),
	acsBinding: z.enum(['redirect', 'post']).default('post'),
	authnRequestsSigned: z.boolean().default(false),
	wantAssertionsSigned: z.boolean().default(true),
	wantMessageSigned: z.boolean().default(true),
	signatureConfig: z
		.object({
			prefix: z.string(),
			location: z.object({
				reference: z.string(),
				action: z.enum(['before', 'after', 'prepend', 'append']),
			}),
		})
		.optional(),
});
export type SamlAuthentication = z.infer<typeof SamlAuthenticationSchema>;

/** Discriminated on `type`. A new authentication method is a new member here, not a new config version. */
export const AuthenticationSchema = z.discriminatedUnion('type', [
	Oauth2AuthenticationSchema,
	SamlAuthenticationSchema,
]);
export type TrustedSourceAuthentication = z.infer<typeof AuthenticationSchema>;

/**
 * `audiences` absent means the surface's canonical audience is required. It never means the `aud`
 * check is skipped, and an empty list is refused so it cannot be read that way either.
 */
export const SurfaceSettingsSchema = z.object({
	audiences: z.array(z.string().min(1)).min(1).optional(),
});
/** A key present means the source is accepted on that surface. Unregistered keys are rejected by zod. */
export const SurfacesSchema = z.record(SurfaceIdSchema, SurfaceSettingsSchema);
export type TrustedSourceSurfaces = z.infer<typeof SurfacesSchema>;

/**
 * A claim name, or an n8n expression over `$claims` when prefixed with `=`, the same convention
 * node parameters use. `={{ $claims.email ?? $claims.upn }}` covers IdPs whose claims differ.
 */
const claimSource = z.string().min(1);
/** The binding key stays a plain claim name, so re-keying a source is a one-token, auditable change. */
const claimName = claimSource.refine((value) => !value.startsWith('='), {
	message: 'subject must be a claim name, not an expression',
});

export const ClaimMappingSchema = z.object({
	subject: claimName.default('sub'),
	email: claimSource.default('email'),
	emailVerified: claimSource.default('email_verified'),
	displayName: claimSource.default('name'),
	clientId: claimSource.default('client_id'),
	scopes: claimSource.default('scope'),
});
export type ClaimMapping = z.infer<typeof ClaimMappingSchema>;

export const RoleMappingSchema = z.object({
	mode: z.enum(['off', 'on-provision', 'continuous']).default('off'),
	instanceRoleRules: z.array(RoleMappingRuleSchema).default([]),
	projectRoleRules: z.array(RoleMappingRuleSchema).default([]),
	fallbackInstanceRole: z.string().min(1).optional(),
});
export type RoleMapping = z.infer<typeof RoleMappingSchema>;

const IdentityV1Schema = z.object({
	subject: z.enum(['n8n-user-id', 'binding']).default('binding'),
	claimMapping: ClaimMappingSchema.default({}),
	linkByEmail: z.enum(['off', 'verified-only', 'any']).default('verified-only'),
	provision: z.object({ human: z.enum(['off', 'jit']).default('off') }).default({}),
	roleMapping: RoleMappingSchema.default({}),
});
export const IdentitySchema = IdentityV1Schema.extend({
	provision: z.object({ person: z.enum(['off', 'jit']).default('off') }).default({}),
});
export type TrustedSourceIdentity = z.infer<typeof IdentitySchema>;

/** SAML attributes read into the user, as the SSO page names them. */
export const SamlAttributeMappingSchema = z.object({
	email: z.string(),
	firstName: z.string(),
	lastName: z.string(),
	userPrincipalName: z.string(),
	emailVerified: z.string().optional(),
	n8nInstanceRole: z.string().optional(),
	n8nProjectRoles: z.array(z.string()).optional(),
});
export type SamlAttributeMapping = z.infer<typeof SamlAttributeMappingSchema>;

export const OidcPromptSchema = z.enum(['none', 'login', 'consent', 'select_account', 'create']);

/**
 * What only the n8n SSO login reads: the switch, and the OIDC settings the login uses. The source
 * owns the provider's client (`authentication.client`); `oidc.clientId` overrides it for the SSO
 * login only and is empty to use the source client (`ssoClientOf`). Only the SSO settings save
 * writes this block.
 */
export const SsoLoginSettingsSchema = z.object({
	enabled: z.boolean().default(false),
	emailVerifiedRequired: z.boolean().optional(),
	oidc: z
		.object({
			// As the admin entered it. Not `HttpsUrl`: the SSO page accepts an internal http IdP.
			discoveryEndpoint: z.string().url(),
			// Empty or absent: the login uses the source's client.
			clientId: z.string().default(''),
			// Plain text: the whole config document is encrypted at rest.
			clientSecret: z.string().default(''),
			prompt: OidcPromptSchema.default('select_account'),
			acrValues: z.array(z.string()).default([]),
			additionalScopes: z.string().default(''),
			rpInitiatedLogoutEnabled: z.boolean().default(false),
		})
		.optional(),
	// SAML keeps its own switch: the top-level `enabled` and `emailVerifiedRequired` are the OIDC
	// login's, and one source can hold both when the SAML entity ID equals the OIDC issuer.
	saml: z
		.object({
			enabled: z.boolean().default(false),
			emailVerifiedRequired: z.boolean().optional(),
			// The identity provider, when the source's `authentication` is not SAML (it is the
			// OIDC provider with the same issuer). Otherwise `authentication` holds it.
			provider: SamlAuthenticationSchema.optional(),
			loginLabel: z.string().default('SAML'),
			ignoreSSL: z.boolean().default(false),
			relayState: z.string().default(''),
			mapping: SamlAttributeMappingSchema.optional(),
			// Plain PEM: the whole config document is encrypted at rest.
			signingPrivateKey: z.string().optional(),
			signingCertificate: z.string().optional(),
		})
		.optional(),
});
export type SsoLoginSettings = z.infer<typeof SsoLoginSettingsSchema>;

/** The SAML identity provider a source holds for the SSO login, wherever it is stored. */
export function samlProviderOf(config: {
	authentication: TrustedSourceAuthentication;
	login?: SsoLoginSettings;
}): SamlAuthentication | undefined {
	if (!config.login?.saml) return undefined;
	if (config.authentication.type === 'saml') return config.authentication;
	return config.login.saml.provider;
}

export const TrustedSourceConfigV1Schema = z.object({
	version: z.literal(1),
	// No default: the authentication method is an explicit choice.
	authentication: AuthenticationSchema,
	surfaces: SurfacesSchema,
	identity: IdentityV1Schema.default({}),
});
export type TrustedSourceConfigV1 = z.infer<typeof TrustedSourceConfigV1Schema>;
export type TrustedSourceConfigV1Input = z.input<typeof TrustedSourceConfigV1Schema>;
export const TrustedSourceConfigV2Schema = TrustedSourceConfigV1Schema.extend({
	version: z.literal(2),
	identity: IdentitySchema.default({}),
});
export type TrustedSourceConfigV2 = z.infer<typeof TrustedSourceConfigV2Schema>;
export type TrustedSourceConfigV2Input = z.input<typeof TrustedSourceConfigV2Schema>;
/**
 * Same document as v2. The version marks system rows that have the `mcp-servers` surface. The
 * optional `login` block needs no version: an older process strips it.
 */
export const TrustedSourceConfigV3Schema = TrustedSourceConfigV2Schema.extend({
	version: z.literal(3),
	login: SsoLoginSettingsSchema.optional(),
});
export type TrustedSourceConfigV3 = z.infer<typeof TrustedSourceConfigV3Schema>;
export type TrustedSourceConfigV3Input = z.input<typeof TrustedSourceConfigV3Schema>;
export type TrustedSourceConfigInput = z.input<typeof TrustedSourceConfigSchema>;

const ownerRoleIssue = (path: Array<string | number>): z.IssueData => ({
	code: z.ZodIssueCode.custom,
	message: 'provisioning never assigns the instance owner role',
	path,
});

/**
 * The config document of one trusted source. Unknown keys are stripped, not rejected: an added
 * optional field keeps the version, so an older process in a rolling deploy must tolerate it. The
 * write path (admin DTO) must therefore reject unknown keys itself, and the store must persist the
 * parsed output, not the raw input, so a later default change does not alter stored rows.
 *
 * Cross-field rules live here on the union, not on the block schemas: a discriminated-union member
 * has to stay a plain object, and the rules hold for every version anyway.
 */
export const TrustedSourceConfigSchema = z
	.discriminatedUnion('version', [
		TrustedSourceConfigV1Schema,
		TrustedSourceConfigV2Schema,
		TrustedSourceConfigV3Schema,
	])
	.superRefine((config, ctx) => {
		const { authentication, identity } = config;
		const provisionPerson =
			config.version === 1 ? config.identity.provision.human : config.identity.provision.person;
		if (
			authentication.type === 'oauth2' &&
			authentication.discovery.mode === 'manual' &&
			authentication.keys.kind === 'jwks-uri' &&
			!authentication.discovery.jwksUri &&
			!authentication.discovery.metadataUrl
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'manual discovery with jwks-uri keys requires jwksUri or metadataUrl',
				path: ['authentication', 'discovery'],
			});
		}
		// Without a lookup, provisioning would create a second user for an email that exists.
		if (provisionPerson === 'jit' && identity.linkByEmail === 'off') {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'jit provisioning requires email linking',
				path: ['identity', 'linkByEmail'],
			});
		}
		if (provisionPerson === 'jit' && identity.roleMapping.mode === 'off') {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'jit provisioning requires a role-mapping mode',
				path: ['identity', 'roleMapping', 'mode'],
			});
		}
		if (identity.roleMapping.mode !== 'off' && !identity.roleMapping.fallbackInstanceRole) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'a role-mapping mode requires a fallback role',
				path: ['identity', 'roleMapping', 'fallbackInstanceRole'],
			});
		}
		if (identity.roleMapping.fallbackInstanceRole === GLOBAL_OWNER_ROLE_SLUG) {
			ctx.addIssue(ownerRoleIssue(['identity', 'roleMapping', 'fallbackInstanceRole']));
		}
		identity.roleMapping.instanceRoleRules.forEach((rule, index) => {
			const path = ['identity', 'roleMapping', 'instanceRoleRules', index];
			if (rule.role === GLOBAL_OWNER_ROLE_SLUG) ctx.addIssue(ownerRoleIssue([...path, 'role']));
			if (rule.projectId !== undefined) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: 'an instance role rule must not set projectId',
					path: [...path, 'projectId'],
				});
			}
		});
		identity.roleMapping.projectRoleRules.forEach((rule, index) => {
			if (rule.projectId === undefined) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: 'a project role rule requires projectId',
					path: ['identity', 'roleMapping', 'projectRoleRules', index, 'projectId'],
				});
			}
		});
	});
export type TrustedSourceConfig = z.infer<typeof TrustedSourceConfigSchema>;

/**
 * The config schema for one row. `managedBy` is a column, not part of the document, so the rules
 * that depend on it are added per row on top of the shared schema.
 */
export const trustedSourceConfigSchemaFor = (managedBy: ManagedBy) =>
	TrustedSourceConfigSchema.superRefine((config, ctx) => {
		// A SAML source carries no tokens, so the n8n sign-in is the only surface it can serve.
		if (config.authentication.type === 'saml') {
			for (const surface of Object.keys(config.surfaces)) {
				if (surface === 'sso-login') continue;
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: `a saml source only serves the 'sso-login' surface`,
					path: ['surfaces', surface],
				});
			}
		}
		if (managedBy === 'system') return;
		if (config.identity.subject === 'n8n-user-id') {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "identity.subject 'n8n-user-id' is only allowed on system-managed sources",
				path: ['identity', 'subject'],
			});
		}
		// Narrow on the method first: these two rules are oauth2-specific.
		if (config.authentication.type === 'oauth2') {
			if (config.authentication.keys.kind === 'local-keystore') {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message:
						"authentication.keys.kind 'local-keystore' is only allowed on system-managed sources",
					path: ['authentication', 'keys', 'kind'],
				});
			}
			if (config.authentication.client?.kind === 'virtual') {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: "authentication.client.kind 'virtual' is only allowed on system-managed sources",
					path: ['authentication', 'client', 'kind'],
				});
			}
		}
	});

/**
 * The config an admin may send through the trusted-sources API. The SSO login surface and
 * settings are written only by the SSO settings save, so the API refuses them.
 */
export const apiTrustedSourceConfigSchema = trustedSourceConfigSchemaFor('admin').superRefine(
	(config, ctx) => {
		if (config.authentication.type === 'saml') {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message:
					"authentication type 'saml' is set from the SAML settings, not the trusted-sources API",
				path: ['authentication', 'type'],
			});
		}
		if (config.surfaces['sso-login'] !== undefined) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "surface 'sso-login' is set from the SSO settings, not the trusted-sources API",
				path: ['surfaces', 'sso-login'],
			});
		}
		if (config.version === 3 && config.login !== undefined) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: "'login' is set from the SSO settings, not the trusted-sources API",
				path: ['login'],
			});
		}
	},
);

/** What a step knows about the row besides its document. */
export type ConfigMigrationContext = { managedBy: ManagedBy };

type ConfigMigration = (
	config: TrustedSourceConfig,
	context: ConfigMigrationContext,
) => TrustedSourceConfig;

/** One step per version, keyed by the version it migrates from. */
export const configMigrations: Record<number, ConfigMigration> = {
	// Renames `provision.human` to `provision.person`. It also adds the apps surface, which v1 system
	// rows were seeded without. Admin sources keep their surfaces: an upgrade must not widen them.
	1: (config, { managedBy }) => {
		if (config.version !== 1) return config;
		return {
			...config,
			version: 2,
			surfaces:
				managedBy === 'system'
					? { ...config.surfaces, apps: config.surfaces.apps ?? {} }
					: config.surfaces,
			identity: {
				...config.identity,
				provision: { person: config.identity.provision.human },
			},
		};
	},
	// Adds the surface of custom MCP servers to system rows, as step 1 did for apps.
	2: (config, { managedBy }) => {
		if (config.version !== 2) return config;
		return {
			...config,
			version: 3,
			surfaces:
				managedBy === 'system'
					? { ...config.surfaces, 'mcp-servers': config.surfaces['mcp-servers'] ?? {} }
					: config.surfaces,
		};
	},
};

export const LATEST_TRUSTED_SOURCE_CONFIG_VERSION = 3;

export type TrustedSourceConfigLatest = Extract<
	TrustedSourceConfig,
	{ version: typeof LATEST_TRUSTED_SOURCE_CONFIG_VERSION }
>;

const isLatest = (config: TrustedSourceConfig): config is TrustedSourceConfigLatest =>
	config.version === LATEST_TRUSTED_SOURCE_CONFIG_VERSION;

/**
 * Every throw here is a programming error, not bad input: the union parse already rejected
 * unknown versions, so a missing or non-advancing step means the chain itself is wrong.
 * `migrations` is injectable so tests seed a local map instead of mutating the module one.
 */
export function migrateToLatest(
	config: TrustedSourceConfig,
	context: ConfigMigrationContext,
	migrations: Readonly<Record<number, ConfigMigration>> = configMigrations,
): TrustedSourceConfigLatest {
	let current: TrustedSourceConfig = config;
	while (!isLatest(current)) {
		const from: number = current.version;
		const migrate: ConfigMigration | undefined = migrations[from];
		if (!migrate) {
			throw new UnexpectedError(`No migration from trusted source config version ${from}`);
		}
		current = migrate(current, context);
		// A step must advance the version, or the chain would never end.
		if (current.version <= from) {
			throw new UnexpectedError(
				`Migration from trusted source config version ${from} did not advance the version`,
			);
		}
	}
	return current;
}
