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
	.url()
	.refine((url) => url.startsWith('https://'), { message: 'must be an https URL' });

/**
 * What n8n does with a token that has no `typ` header. `accept-unless-id-token` refuses a token
 * that carries an ID token claim, or that has a client ID of the source as its audience.
 */
export const MissingTokenTypeSchema = z.enum(['reject', 'accept-unless-id-token']);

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
		.prefault({ mode: 'auto' }),
	keys: z
		.discriminatedUnion('kind', [
			z.object({ kind: z.literal('jwks-uri') }),
			z.object({ kind: z.literal('local-keystore') }),
		])
		.prefault({ kind: 'jwks-uri' }),
	// A union with one member, so introspection can be added later without a version bump.
	verification: z
		.discriminatedUnion('mode', [z.object({ mode: z.literal('jwt') })])
		.prefault({ mode: 'jwt' }),
	allowedTokenTypes: z.array(z.string().min(1)).min(1).default(['at+jwt', 'application/at+jwt']),
	/**
	 * What n8n does with a token that has no `typ` header. A `typ` that is present must be in
	 * `allowedTokenTypes`. `accept-unless-id-token` refuses a token that carries an ID token claim.
	 * An ID token can carry none of these claims, so also set an audience that only n8n accepts.
	 */
	missingTokenType: MissingTokenTypeSchema.default('reject'),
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
 * The authentication of a source that the SAML settings save creates, when no source has the
 * issuer of the identity provider. It verifies no token, so it holds no data: the SAML settings
 * are in the `sso-login` block. An OIDC save for the same issuer replaces it with `oauth2`.
 */
export const SamlAuthenticationSchema = z.object({ type: z.literal('saml') });
export type SamlAuthentication = z.infer<typeof SamlAuthenticationSchema>;

/** Discriminated on `type`. A new authentication method is a new member here, not a new config version. */
export const AuthenticationSchema = z.discriminatedUnion('type', [
	Oauth2AuthenticationSchema,
	SamlAuthenticationSchema,
]);
export type TrustedSourceAuthentication = z.infer<typeof AuthenticationSchema>;

/**
 * A claim name, or an n8n expression over `$claims` when prefixed with `=`, the same convention
 * node parameters use. `={{ $claims.email ?? $claims.upn }}` covers IdPs whose claims differ.
 */
const claimSource = z.string().min(1);
/**
 * A plain claim name. The binding key uses one, so re-keying a source is a one-token, auditable
 * change. The sub-identity uses one, so audit shows a value that the token holds.
 */
const claimName = claimSource.refine((value) => !value.startsWith('='), {
	message: 'must be a claim name, not an expression',
});

/**
 * `audiences` absent means the surface's canonical audience is required. It never means the `aud`
 * check is skipped, and an empty list is refused so it cannot be read that way either.
 *
 * `subjectClaim` and `missingTokenType` change the values of the source only for requests on this
 * surface, so one provider can identify users differently on each surface.
 */
export const SurfaceSettingsSchema = z.object({
	audiences: z.array(z.string().min(1)).min(1).optional(),
	/** The claim that identifies the user. Absent means `identity.claimMapping.subject`. */
	subjectClaim: claimName.optional(),
	/** Absent means `authentication.missingTokenType`. */
	missingTokenType: MissingTokenTypeSchema.optional(),
});
export type TrustedSourceSurfaceSettings = z.infer<typeof SurfaceSettingsSchema>;
/** A key present means the source is accepted on that surface. Unregistered keys are rejected by zod. */
export const SurfacesSchema = z.partialRecord(SurfaceIdSchema, SurfaceSettingsSchema);
export type TrustedSourceSurfaces = z.infer<typeof SurfacesSchema>;

export const ClaimMappingSchema = z.object({
	subject: claimName.default('sub'),
	email: claimSource.default('email'),
	emailVerified: claimSource.default('email_verified'),
	displayName: claimSource.default('name'),
	clientId: claimSource.default('client_id'),
	scopes: claimSource.default('scope'),
	/** Tells the logins of one service account apart. The default is the token id. */
	subIdentity: claimName.default('jti'),
	/**
	 * `person` or `service`. When absent, n8n detects a machine token from its claims. No default:
	 * a stored document must not freeze the detection rules.
	 */
	kind: claimSource.optional(),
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
	claimMapping: ClaimMappingSchema.prefault({}),
	linkByEmail: z.enum(['off', 'verified-only', 'any']).default('verified-only'),
	provision: z.object({ human: z.enum(['off', 'jit']).default('off') }).prefault({}),
	roleMapping: RoleMappingSchema.prefault({}),
	/** What to do with a service account token that has no usable sub-identity. */
	missingSubIdentity: z.enum(['accept', 'refuse']).default('accept'),
});
export const IdentitySchema = IdentityV1Schema.extend({
	provision: z
		.object({
			person: z.enum(['off', 'jit']).default('off'),
			service: z.enum(['off', 'jit']).default('off'),
		})
		.prefault({}),
});
export type TrustedSourceIdentity = z.infer<typeof IdentitySchema>;

export const OidcPromptSchema = z.enum(['none', 'login', 'consent', 'select_account', 'create']);

/** A trigger setting that the OIDC login can write: the trigger surface or the client. */
export const OidcTriggerSettingSchema = z.enum(['surface', 'client']);
export type OidcTriggerSetting = z.infer<typeof OidcTriggerSettingSchema>;

/** The OIDC sign-in of the n8n SSO login: its switch, its client and its settings. */
export const OidcSsoLoginSchema = z.object({
	enabled: z.boolean().default(false),
	emailVerifiedRequired: z.boolean().optional(),
	// As the admin entered it. Not `HttpsUrl`: the SSO page accepts an internal http IdP.
	discoveryEndpoint: z.url(),
	clientId: z.string().min(1),
	// Plain text: the whole config document is encrypted at rest.
	clientSecret: z.string().min(1),
	prompt: OidcPromptSchema.default('select_account'),
	acrValues: z.array(z.string()).default([]),
	additionalScopes: z.string().default(''),
	rpInitiatedLogoutEnabled: z.boolean().default(false),
	/** The audience that triggers accept in an access token. Absent means the client ID. */
	accessTokenAudience: z.string().min(1).optional(),
	/** The access-token claim that identifies the user on triggers. Absent means `sub`. */
	userClaim: claimName.optional(),
	/**
	 * The trigger settings that this login wrote to the source. A later OIDC save changes or removes
	 * only these, so settings that an admin set stay. Absent on a source that an earlier n8n version
	 * wrote: then a setting with the value of this login counts as written by it.
	 */
	givenTriggerSettings: z.array(OidcTriggerSettingSchema).optional(),
});
export type OidcSsoLogin = z.infer<typeof OidcSsoLoginSchema>;

/** The SAML attributes that the login reads into the user, with the names of the SSO page. */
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

export const SamlBindingSchema = z.enum(['redirect', 'post']);

/**
 * The SAML sign-in of the n8n SSO login: its switch, the identity provider metadata and its
 * settings. They are all here and not in `authentication`, because the source of an issuer can
 * also verify tokens, and then its `authentication` is `oauth2`. The SAML library reads the XML.
 */
export const SamlSsoLoginSchema = z.object({
	enabled: z.boolean().default(false),
	loginLabel: z.string().default('SAML'),
	emailVerifiedRequired: z.boolean().optional(),
	relayState: z.string().default(''),
	mapping: SamlAttributeMappingSchema.optional(),
	// The metadata as n8n validated it. With a metadata URL, the document that n8n fetched from it.
	metadata: z.string().min(1),
	// As the admin entered it. Not `HttpsUrl`: the SSO page accepts an internal http IdP.
	metadataUrl: z.url().optional(),
	ignoreSSL: z.boolean().default(false),
	loginBinding: SamlBindingSchema.default('redirect'),
	acsBinding: SamlBindingSchema.default('post'),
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
		.prefault({
			prefix: 'ds',
			location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
		}),
	signingCertificate: z.string().min(1).optional(),
	// As the SAML settings hold it: encrypted. The plain key is never in the document.
	signingPrivateKey: z.string().min(1).optional(),
});
export type SamlSsoLogin = z.infer<typeof SamlSsoLoginSchema>;

/**
 * What only the n8n SSO login reads, under the key of its surface. Each protocol has its own part,
 * because one issuer can serve both an OIDC and a SAML login. The OIDC save can also copy the SSO
 * client to `authentication.client` for triggers, but a client that an admin set there stays,
 * because a provider often registers a different client for triggers. Only the SSO settings save
 * writes this block.
 */
export const SsoLoginSettingsSchema = z.object({
	oidc: OidcSsoLoginSchema.optional(),
	saml: SamlSsoLoginSchema.optional(),
});
export type SsoLoginSettings = z.infer<typeof SsoLoginSettingsSchema>;

export const TrustedSourceConfigV1Schema = z.object({
	version: z.literal(1),
	// No default: the authentication method is an explicit choice.
	authentication: AuthenticationSchema,
	surfaces: SurfacesSchema,
	identity: IdentityV1Schema.prefault({}),
});
export type TrustedSourceConfigV1 = z.infer<typeof TrustedSourceConfigV1Schema>;
export type TrustedSourceConfigV1Input = z.input<typeof TrustedSourceConfigV1Schema>;
export const TrustedSourceConfigV2Schema = TrustedSourceConfigV1Schema.extend({
	version: z.literal(2),
	identity: IdentitySchema.prefault({}),
});
export type TrustedSourceConfigV2 = z.infer<typeof TrustedSourceConfigV2Schema>;
export type TrustedSourceConfigV2Input = z.input<typeof TrustedSourceConfigV2Schema>;
/**
 * Same document as v2. The version marks system rows that have the `mcp-servers` surface. The
 * optional `sso-login` block needs no version: an older process strips it.
 */
export const TrustedSourceConfigV3Schema = TrustedSourceConfigV2Schema.extend({
	version: z.literal(3),
	'sso-login': SsoLoginSettingsSchema.optional(),
});
export type TrustedSourceConfigV3 = z.infer<typeof TrustedSourceConfigV3Schema>;
export type TrustedSourceConfigV3Input = z.input<typeof TrustedSourceConfigV3Schema>;
export type TrustedSourceConfigInput = z.input<typeof TrustedSourceConfigSchema>;

const ownerRoleIssue = (path: Array<string | number>) => ({
	code: 'custom' as const,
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
		// Stryker disable next-line ConditionalExpression,StringLiteral: a v1 document has no service setting, so the branch only narrows the type
		const provisionService = config.version === 1 ? 'off' : config.identity.provision.service;
		if (
			authentication.type === 'oauth2' &&
			authentication.discovery.mode === 'manual' &&
			authentication.keys.kind === 'jwks-uri' &&
			!authentication.discovery.jwksUri &&
			!authentication.discovery.metadataUrl
		) {
			ctx.addIssue({
				code: 'custom',
				message: 'manual discovery with jwks-uri keys requires jwksUri or metadataUrl',
				path: ['authentication', 'discovery'],
			});
		}
		// The `saml` authentication verifies no token, so no token surface can offer the source.
		if (authentication.type === 'saml') {
			for (const surface of Object.keys(config.surfaces)) {
				if (surface === 'sso-login') continue;
				ctx.addIssue({
					code: 'custom',
					message: 'a SAML source serves only the SSO login',
					path: ['surfaces', surface],
				});
			}
		}
		// Without a lookup, provisioning would create a second user for an email that exists.
		if (provisionPerson === 'jit' && identity.linkByEmail === 'off') {
			ctx.addIssue({
				code: 'custom',
				message: 'jit provisioning requires email linking',
				path: ['identity', 'linkByEmail'],
			});
		}
		if (
			(provisionPerson === 'jit' || provisionService === 'jit') &&
			identity.roleMapping.mode === 'off'
		) {
			ctx.addIssue({
				code: 'custom',
				message: 'jit provisioning requires a role-mapping mode',
				path: ['identity', 'roleMapping', 'mode'],
			});
		}
		if (identity.roleMapping.mode !== 'off' && !identity.roleMapping.fallbackInstanceRole) {
			ctx.addIssue({
				code: 'custom',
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
					code: 'custom',
					message: 'an instance role rule must not set projectId',
					path: [...path, 'projectId'],
				});
			}
		});
		identity.roleMapping.projectRoleRules.forEach((rule, index) => {
			if (rule.projectId === undefined) {
				ctx.addIssue({
					code: 'custom',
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
		if (managedBy === 'system') return;
		if (config.identity.subject === 'n8n-user-id') {
			ctx.addIssue({
				code: 'custom',
				message: "identity.subject 'n8n-user-id' is only allowed on system-managed sources",
				path: ['identity', 'subject'],
			});
		}
		// Narrow on the method first: these two rules are oauth2-specific.
		if (config.authentication.type === 'oauth2') {
			if (config.authentication.keys.kind === 'local-keystore') {
				ctx.addIssue({
					code: 'custom',
					message:
						"authentication.keys.kind 'local-keystore' is only allowed on system-managed sources",
					path: ['authentication', 'keys', 'kind'],
				});
			}
			if (config.authentication.client?.kind === 'virtual') {
				ctx.addIssue({
					code: 'custom',
					message: "authentication.client.kind 'virtual' is only allowed on system-managed sources",
					path: ['authentication', 'client', 'kind'],
				});
			}
		}
	});

/**
 * The config an admin may send through the trusted-sources API. The SSO login surface and
 * settings are written only by the SSO settings save, so the API refuses them. Only the SAML
 * settings save creates a SAML source.
 */
export const apiTrustedSourceConfigSchema = trustedSourceConfigSchemaFor('admin').superRefine(
	(config, ctx) => {
		if (config.authentication.type === 'saml') {
			ctx.addIssue({
				code: 'custom',
				message: 'a SAML source is set from the SAML settings, not the trusted-sources API',
				path: ['authentication', 'type'],
			});
		}
		if (config.surfaces['sso-login'] !== undefined) {
			ctx.addIssue({
				code: 'custom',
				message: "surface 'sso-login' is set from the SSO settings, not the trusted-sources API",
				path: ['surfaces', 'sso-login'],
			});
		}
		if (config.version === 3 && config['sso-login'] !== undefined) {
			ctx.addIssue({
				code: 'custom',
				message: "'sso-login' is set from the SSO settings, not the trusted-sources API",
				path: ['sso-login'],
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
				provision: { person: config.identity.provision.human, service: 'off' },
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
