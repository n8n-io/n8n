import { UnexpectedError } from '@n8n/errors';

import {
	apiTrustedSourceConfigSchema,
	JwtAlgorithmSchema,
	migrateToLatest,
	TrustedSourceConfigSchema,
	trustedSourceConfigSchemaFor,
	type TrustedSourceConfig,
	type TrustedSourceConfigV1,
} from '../trusted-source-config';
import type { StoredBeforeSubIdentity } from './fixtures/stored-document';
import { trustedSourceConfigV1Fixture } from './fixtures/trusted-source-config.v1';
import { trustedSourceConfigV2Fixture } from './fixtures/trusted-source-config.v2';
import { trustedSourceConfigV3Fixture } from './fixtures/trusted-source-config.v3';

const minimalDocument = {
	version: 2,
	authentication: { type: 'oauth2' },
	surfaces: {},
};

const fullyDefaultedDocument = {
	version: 2,
	authentication: {
		type: 'oauth2',
		discovery: { mode: 'auto' },
		keys: { kind: 'jwks-uri' },
		verification: { mode: 'jwt' },
		algorithms: [...JwtAlgorithmSchema.options],
		allowedTokenTypes: ['at+jwt', 'application/at+jwt'],
		missingTokenType: 'reject',
		maxTokenLifetimeSeconds: 86400,
		clockSkewSeconds: 60,
	},
	surfaces: {},
	identity: {
		subject: 'binding',
		claimMapping: {
			subject: 'sub',
			email: 'email',
			emailVerified: 'email_verified',
			displayName: 'name',
			clientId: 'client_id',
			scopes: 'scope',
			subIdentity: 'jti',
		},
		linkByEmail: 'verified-only',
		provision: { person: 'off', service: 'off' },
		roleMapping: { mode: 'off', instanceRoleRules: [], projectRoleRules: [] },
		missingSubIdentity: 'accept',
	},
};

const rule = { id: 'r1', expression: '={{ true }}', role: 'global:member', enabled: true };

const withIdentity = (identity: Record<string, unknown>) => ({
	...fullyDefaultedDocument,
	identity: { ...fullyDefaultedDocument.identity, ...identity },
});
const withAuthentication = (authentication: Record<string, unknown>) => ({
	...fullyDefaultedDocument,
	authentication: { ...fullyDefaultedDocument.authentication, ...authentication },
});
const withRoleMapping = (roleMapping: Record<string, unknown>) =>
	withIdentity({ roleMapping: { ...fullyDefaultedDocument.identity.roleMapping, ...roleMapping } });

const issuesOf = (result: ReturnType<typeof TrustedSourceConfigSchema.safeParse>) =>
	result.success ? [] : result.error.issues;

describe('TrustedSourceConfigSchema defaults', () => {
	test('keeps the v1 defaults for stored documents', () => {
		expect(TrustedSourceConfigSchema.parse({ ...minimalDocument, version: 1 })).toEqual({
			...fullyDefaultedDocument,
			version: 1,
			identity: { ...fullyDefaultedDocument.identity, provision: { human: 'off' } },
		});
	});

	test('a minimal document with only version, authentication type and surfaces gets every default applied', () => {
		expect(TrustedSourceConfigSchema.parse(minimalDocument)).toEqual(fullyDefaultedDocument);
	});

	// A row that was stored before the fields existed has neither of them.
	test('a stored document without the sub-identity settings reads the token id and accepts a token without one', () => {
		const { identity } = TrustedSourceConfigSchema.parse(trustedSourceConfigV3Fixture);

		expect(identity.claimMapping).toMatchObject({ subIdentity: 'jti' });
		expect(identity).toMatchObject({ missingSubIdentity: 'accept' });
	});

	test('a stored document without the setting provisions no service account', () => {
		const { identity } = TrustedSourceConfigSchema.parse(trustedSourceConfigV3Fixture);

		expect(identity.provision).toEqual({ person: 'off', service: 'off' });
	});
});

describe.each([2, 3] as const)(
	'TrustedSourceConfigSchema v%s service account provisioning',
	(version) => {
		const serviceJit = (identity: Record<string, unknown> = {}) => ({
			...withIdentity({ provision: { person: 'off', service: 'jit' }, ...identity }),
			version,
		});

		test('requires a role-mapping mode, because the role comes from the role rules', () => {
			const result = TrustedSourceConfigSchema.safeParse(serviceJit());

			expect(result.success).toBe(false);
			expect(issuesOf(result)).toContainEqual(
				expect.objectContaining({ path: ['identity', 'roleMapping', 'mode'] }),
			);
		});

		test('needs no email linking, because a service account has no email', () => {
			const result = TrustedSourceConfigSchema.safeParse(
				serviceJit({
					linkByEmail: 'off',
					roleMapping: {
						mode: 'on-provision',
						fallbackInstanceRole: 'global:member',
						instanceRoleRules: [],
						projectRoleRules: [],
					},
				}),
			);

			expect(issuesOf(result)).toEqual([]);
			expect(result.data?.identity.provision).toEqual({ person: 'off', service: 'jit' });
		});
	},
);

describe('TrustedSourceConfigSchema shape', () => {
	test.each([
		{ name: 'an unknown version', document: { ...minimalDocument, version: 4 }, path: ['version'] },
		{
			name: 'a missing authentication block',
			document: { version: 2, surfaces: {} },
			path: ['authentication'],
		},
		{
			name: 'an unknown authentication type',
			document: { ...minimalDocument, authentication: { type: 'ldap' } },
			path: ['authentication', 'type'],
		},
		{
			name: 'a surface key that is not a registered surface id',
			document: { ...fullyDefaultedDocument, surfaces: { 'not-a-real-surface': {} } },
			// zod 4 reports an unknown record key on the record, with the key in `keys`.
			path: ['surfaces'],
		},
		{
			name: 'an empty audiences list',
			document: { ...fullyDefaultedDocument, surfaces: { 'public-api': { audiences: [] } } },
			path: ['surfaces', 'public-api', 'audiences'],
		},
		{
			name: 'a registered client without clientId',
			document: withAuthentication({ client: { kind: 'registered', clientId: '' } }),
			path: ['authentication', 'client', 'clientId'],
		},
		{
			name: 'an empty algorithms list',
			document: withAuthentication({ algorithms: [] }),
			path: ['authentication', 'algorithms'],
		},
		{
			name: 'a token lifetime above one day',
			document: withAuthentication({ maxTokenLifetimeSeconds: 86401 }),
			path: ['authentication', 'maxTokenLifetimeSeconds'],
		},
		{
			name: 'a clock skew above five minutes',
			document: withAuthentication({ clockSkewSeconds: 301 }),
			path: ['authentication', 'clockSkewSeconds'],
		},
		{
			name: 'an unknown missingTokenType',
			document: withAuthentication({ missingTokenType: 'accept' }),
			path: ['authentication', 'missingTokenType'],
		},
	])('rejects $name', ({ document, path }) => {
		const result = TrustedSourceConfigSchema.safeParse(document);

		expect(result.success).toBe(false);
		expect(issuesOf(result)).toContainEqual(expect.objectContaining({ path }));
	});

	test('a registered client keeps its client secret in the document', () => {
		const document = withAuthentication({
			client: { kind: 'registered', clientId: 'n8n', clientSecret: 's3cret' },
		});

		const parsed = TrustedSourceConfigSchema.parse(document);

		expect(parsed.authentication).toMatchObject({
			type: 'oauth2',
			client: { kind: 'registered', clientId: 'n8n', clientSecret: 's3cret' },
		});
	});

	test('keeps the missingTokenType that the document sets', () => {
		const parsed = TrustedSourceConfigSchema.parse(
			withAuthentication({ missingTokenType: 'accept-unless-id-token' }),
		);

		expect(parsed.authentication).toMatchObject({
			type: 'oauth2',
			missingTokenType: 'accept-unless-id-token',
		});
	});
});

describe.each([1, 2, 3] as const)('TrustedSourceConfigSchema v%s refinement rules', (version) => {
	const forVersion = (document: ReturnType<typeof withIdentity>) => ({
		...document,
		version,
		identity:
			version === 1
				? {
						...document.identity,
						provision: { human: document.identity.provision.person },
					}
				: document.identity,
	});

	test.each([
		{
			rule: 'jit provisioning requires a role-mapping mode',
			document: withIdentity({ provision: { person: 'jit' } }),
			path: ['identity', 'roleMapping', 'mode'],
		},
		{
			rule: 'a role-mapping mode requires a fallback role',
			document: withRoleMapping({ mode: 'on-provision' }),
			path: ['identity', 'roleMapping', 'fallbackInstanceRole'],
		},
		{
			rule: 'jit provisioning requires email linking',
			document: withIdentity({
				linkByEmail: 'off',
				provision: { person: 'jit' },
				roleMapping: { mode: 'on-provision', fallbackInstanceRole: 'global:member' },
			}),
			path: ['identity', 'linkByEmail'],
		},
		{
			rule: 'manual discovery with jwks-uri keys requires jwksUri or metadataUrl',
			document: withAuthentication({ discovery: { mode: 'manual' } }),
			path: ['authentication', 'discovery'],
		},
		{
			rule: 'provisioning never assigns the instance owner role',
			document: withRoleMapping({ mode: 'on-provision', fallbackInstanceRole: 'global:owner' }),
			path: ['identity', 'roleMapping', 'fallbackInstanceRole'],
		},
		{
			rule: 'provisioning never assigns the instance owner role',
			document: withRoleMapping({ instanceRoleRules: [{ ...rule, role: 'global:owner' }] }),
			path: ['identity', 'roleMapping', 'instanceRoleRules', 0, 'role'],
		},
		{
			rule: 'an instance role rule must not set projectId',
			document: withRoleMapping({ instanceRoleRules: [{ ...rule, projectId: 'p1' }] }),
			path: ['identity', 'roleMapping', 'instanceRoleRules', 0, 'projectId'],
		},
		{
			rule: 'a project role rule requires projectId',
			document: withRoleMapping({ projectRoleRules: [{ ...rule, role: 'project:editor' }] }),
			path: ['identity', 'roleMapping', 'projectRoleRules', 0, 'projectId'],
		},
	])('fails validation and names the rule: $rule', ({ rule: message, document, path }) => {
		const result = TrustedSourceConfigSchema.safeParse(forVersion(document));

		expect(result.success).toBe(false);
		expect(issuesOf(result)).toContainEqual(expect.objectContaining({ path, message }));
	});

	test.each([
		{
			name: 'a role-mapping mode with a fallback role',
			document: withRoleMapping({ mode: 'on-provision', fallbackInstanceRole: 'global:member' }),
		},
		{
			name: 'jit provisioning with a role-mapping mode and a fallback role',
			document: withIdentity({
				provision: { person: 'jit' },
				roleMapping: {
					mode: 'continuous',
					fallbackInstanceRole: 'global:member',
					instanceRoleRules: [rule],
					projectRoleRules: [{ ...rule, id: 'r2', role: 'project:editor', projectId: 'p1' }],
				},
			}),
		},
		{
			name: 'manual discovery with a metadata URL',
			document: withAuthentication({
				discovery: { mode: 'manual', metadataUrl: 'https://idp.example.com/.well-known' },
			}),
		},
		{
			name: 'manual discovery without endpoints when keys come from the local keystore',
			document: withAuthentication({
				discovery: { mode: 'manual' },
				keys: { kind: 'local-keystore' },
			}),
		},
	])('accepts $name', ({ document }) => {
		expect(TrustedSourceConfigSchema.safeParse(forVersion(document)).success).toBe(true);
	});
});

describe('managedBy-gated fields', () => {
	const systemOnlyDocuments = [
		{
			field: 'identity.subject: n8n-user-id',
			document: withIdentity({ subject: 'n8n-user-id' }),
			path: ['identity', 'subject'],
		},
		{
			field: 'authentication.keys.kind: local-keystore',
			document: withAuthentication({ keys: { kind: 'local-keystore' } }),
			path: ['authentication', 'keys', 'kind'],
		},
		{
			field: 'authentication.client.kind: virtual',
			document: withAuthentication({ client: { kind: 'virtual' } }),
			path: ['authentication', 'client', 'kind'],
		},
	];

	test.each(systemOnlyDocuments)('$field is accepted for a system row', ({ document }) => {
		expect(trustedSourceConfigSchemaFor('system').safeParse(document).success).toBe(true);
	});

	test.each(systemOnlyDocuments)('$field is refused for an admin row', ({ document, path }) => {
		const result = trustedSourceConfigSchemaFor('admin').safeParse(document);

		expect(result.success).toBe(false);
		expect(issuesOf(result)).toContainEqual(
			expect.objectContaining({
				path,
				message: expect.stringContaining('only allowed on system-managed sources'),
			}),
		);
	});

	test('an admin row accepts a document without system-only fields', () => {
		const document = withAuthentication({ client: { kind: 'registered', clientId: 'n8n' } });

		expect(trustedSourceConfigSchemaFor('admin').safeParse(document).success).toBe(true);
	});
});

describe('SSO login fields', () => {
	const loginBlock = {
		oidc: {
			enabled: true,
			discoveryEndpoint: 'https://idp.example.com/.well-known/openid-configuration',
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
		},
	};
	const ssoDocument = {
		...fullyDefaultedDocument,
		version: 3,
		surfaces: { 'sso-login': { audiences: ['sso-client'] } },
		'sso-login': loginBlock,
	};

	test('a stored admin row keeps the sso-login block with its defaults', () => {
		const parsed = trustedSourceConfigSchemaFor('admin').parse(ssoDocument);

		expect(parsed.version === 3 && parsed['sso-login']).toEqual({
			oidc: {
				...loginBlock.oidc,
				prompt: 'select_account',
				acrValues: [],
				additionalScopes: '',
				rpInitiatedLogoutEnabled: false,
			},
		});
	});

	test.each([
		{
			field: 'the sso-login surface',
			document: { ...fullyDefaultedDocument, surfaces: { 'sso-login': {} } },
			path: ['surfaces', 'sso-login'],
		},
		{
			field: 'the sso-login block',
			document: { ...fullyDefaultedDocument, version: 3, 'sso-login': loginBlock },
			path: ['sso-login'],
		},
	])('the API schema refuses $field', ({ document, path }) => {
		const result = apiTrustedSourceConfigSchema.safeParse(document);

		expect(result.success).toBe(false);
		expect(result.success ? [] : result.error.issues).toContainEqual(
			expect.objectContaining({
				path,
				message: expect.stringContaining('not the trusted-sources API'),
			}),
		);
	});
});

describe('SAML login', () => {
	const samlDocument = {
		version: 3,
		authentication: { type: 'saml' },
		surfaces: { 'sso-login': {} },
		'sso-login': { saml: { enabled: true, metadata: '<md:EntityDescriptor/>' } },
	};

	test('a stored admin row keeps the SAML login with its defaults', () => {
		const parsed = trustedSourceConfigSchemaFor('admin').parse(samlDocument);

		expect(parsed.authentication).toEqual({ type: 'saml' });
		expect(parsed.version === 3 && parsed['sso-login']).toEqual({
			saml: {
				enabled: true,
				loginLabel: 'SAML',
				relayState: '',
				metadata: '<md:EntityDescriptor/>',
				ignoreSSL: false,
				loginBinding: 'redirect',
				acsBinding: 'post',
				authnRequestsSigned: false,
				wantAssertionsSigned: true,
				wantMessageSigned: true,
				signatureConfig: {
					prefix: 'ds',
					location: { reference: '/samlp:Response/saml:Issuer', action: 'after' },
				},
			},
		});
	});

	test('the SAML login needs the identity provider metadata', () => {
		const result = TrustedSourceConfigSchema.safeParse({
			...samlDocument,
			'sso-login': { saml: { enabled: true } },
		});

		expect(issuesOf(result)).toEqual([
			expect.objectContaining({ path: ['sso-login', 'saml', 'metadata'] }),
		]);
	});

	test('an OAuth2 source holds the SAML login next to a token surface', () => {
		const parsed = trustedSourceConfigSchemaFor('admin').parse({
			...samlDocument,
			authentication: { type: 'oauth2' },
			surfaces: { 'sso-login': { audiences: ['sso-client'] }, trigger: {} },
		});

		expect(parsed.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] }, trigger: {} });
		expect(parsed.version === 3 && parsed['sso-login']?.saml?.metadata).toBe(
			'<md:EntityDescriptor/>',
		);
	});

	test('a source of the SAML type cannot serve a surface other than the SSO login', () => {
		const result = TrustedSourceConfigSchema.safeParse({
			...samlDocument,
			surfaces: { 'sso-login': {}, trigger: {} },
		});

		expect(result.success).toBe(false);
		expect(issuesOf(result)).toEqual([
			expect.objectContaining({
				path: ['surfaces', 'trigger'],
				message: 'a SAML source serves only the SSO login',
			}),
		]);
	});

	test('the API schema refuses the SAML type', () => {
		const result = apiTrustedSourceConfigSchema.safeParse({
			...samlDocument,
			surfaces: {},
			'sso-login': undefined,
		});

		expect(result.success).toBe(false);
		expect(result.success ? [] : result.error.issues).toEqual([
			expect.objectContaining({
				path: ['authentication', 'type'],
				message: 'a SAML source is set from the SAML settings, not the trusted-sources API',
			}),
		]);
	});
});

describe('claim mapping sources', () => {
	test('accepts an expression for a derived attribute', () => {
		const document = withIdentity({
			claimMapping: {
				...fullyDefaultedDocument.identity.claimMapping,
				displayName: '={{ $claims.given_name }} {{ $claims.family_name }}',
			},
		});

		expect(TrustedSourceConfigSchema.safeParse(document).success).toBe(true);
	});

	test('refuses an expression for the subject', () => {
		const document = withIdentity({
			claimMapping: {
				...fullyDefaultedDocument.identity.claimMapping,
				subject: '={{ $claims.oid }}',
			},
		});

		const result = TrustedSourceConfigSchema.safeParse(document);

		expect(result.success).toBe(false);
		expect(issuesOf(result)).toContainEqual(
			expect.objectContaining({ path: ['identity', 'claimMapping', 'subject'] }),
		);
	});

	test('refuses an expression for the sub-identity', () => {
		const document = withIdentity({
			claimMapping: {
				...fullyDefaultedDocument.identity.claimMapping,
				subIdentity: '={{ $claims.jti }}',
			},
		});

		const result = TrustedSourceConfigSchema.safeParse(document);

		expect(result.success).toBe(false);
		expect(issuesOf(result)).toContainEqual(
			expect.objectContaining({ path: ['identity', 'claimMapping', 'subIdentity'] }),
		);
	});
});

describe('claim mapping kind', () => {
	const withKind = (kind: unknown) =>
		withIdentity({ claimMapping: { ...fullyDefaultedDocument.identity.claimMapping, kind } });

	test.each([
		['a claim name', 'account_kind'],
		['an expression', "={{ $claims.machine === true ? 'service' : 'person' }}"],
	])('keeps a kind given as %s', (_label, kind) => {
		const parsed = TrustedSourceConfigSchema.parse(withKind(kind));

		expect(parsed.identity.claimMapping).toHaveProperty('kind', kind);
	});

	test('refuses an empty kind', () => {
		const result = TrustedSourceConfigSchema.safeParse(withKind(''));

		expect(result.success).toBe(false);
		expect(issuesOf(result)).toContainEqual(
			expect.objectContaining({ path: ['identity', 'claimMapping', 'kind'] }),
		);
	});

	test.each([
		['v1', trustedSourceConfigV1Fixture],
		['v2', trustedSourceConfigV2Fixture],
		['v3', trustedSourceConfigV3Fixture],
	])('adds no kind to a stored %s document', (_version, fixture) => {
		const migrated = migrateToLatest(TrustedSourceConfigSchema.parse(fixture), {
			managedBy: 'admin',
		});

		expect(migrated.identity.claimMapping).not.toHaveProperty('kind');
	});
});

describe('algorithm allow-list inside authentication.algorithms', () => {
	test.each([
		{ name: 'none', algorithms: ['none'] },
		{ name: 'a single HMAC algorithm', algorithms: ['HS256'] },
		{ name: 'one valid and one HMAC algorithm', algorithms: ['RS256', 'HS512'] },
	])('rejects $name', ({ algorithms }) => {
		expect(TrustedSourceConfigSchema.safeParse(withAuthentication({ algorithms })).success).toBe(
			false,
		);
	});
});

describe('manual discovery endpoints must be https', () => {
	test.each(['metadataUrl', 'jwksUri', 'authorizationEndpoint', 'tokenEndpoint'])(
		'rejects a plain http %s',
		(field) => {
			const document = withAuthentication({
				discovery: {
					mode: 'manual',
					jwksUri: 'https://idp.example.com/jwks.json',
					[field]: 'http://idp.example.com/x',
				},
			});

			const result = TrustedSourceConfigSchema.safeParse(document);

			expect(result.success).toBe(false);
			expect(issuesOf(result)).toContainEqual(
				expect.objectContaining({ path: ['authentication', 'discovery', field] }),
			);
		},
	);
});

describe('migrateToLatest', () => {
	const asConfig = (document: Record<string, unknown>) =>
		document as unknown as TrustedSourceConfig;
	const admin = { managedBy: 'admin' } as const;
	const system = { managedBy: 'system' } as const;

	test('returns a v3 document unchanged', () => {
		const parsed = TrustedSourceConfigSchema.parse(trustedSourceConfigV3Fixture);

		expect(migrateToLatest(parsed, admin)).toBe(parsed);
	});

	test('adds the mcp-servers surface to a v2 system document', () => {
		const parsed = TrustedSourceConfigSchema.parse({
			...trustedSourceConfigV2Fixture,
			surfaces: { 'public-api': {}, apps: {} },
		});

		const migrated = migrateToLatest(parsed, system);

		expect(migrated.version).toBe(3);
		expect(migrated.surfaces).toEqual({ 'public-api': {}, apps: {}, 'mcp-servers': {} });
	});

	test('keeps the mcp-servers settings of a v2 system document that has them', () => {
		const parsed = TrustedSourceConfigSchema.parse({
			...trustedSourceConfigV2Fixture,
			surfaces: { 'mcp-servers': { audiences: ['custom'] } },
		});

		expect(migrateToLatest(parsed, system).surfaces).toEqual({
			'mcp-servers': { audiences: ['custom'] },
		});
	});

	test('does not add the mcp-servers surface to a v2 admin document', () => {
		const parsed = TrustedSourceConfigSchema.parse(trustedSourceConfigV2Fixture);

		expect(migrateToLatest(parsed, admin).surfaces).toEqual(trustedSourceConfigV2Fixture.surfaces);
	});

	test('adds the apps and mcp-servers surfaces to a v1 system document', () => {
		const parsed = TrustedSourceConfigSchema.parse({
			...trustedSourceConfigV1Fixture,
			surfaces: { 'public-api': {}, trigger: { audiences: ['custom-audience'] } },
		});

		expect(migrateToLatest(parsed, system).surfaces).toEqual({
			'public-api': {},
			trigger: { audiences: ['custom-audience'] },
			apps: {},
			'mcp-servers': {},
		});
	});

	test('keeps the apps settings of a v1 system document that has them', () => {
		const parsed = TrustedSourceConfigSchema.parse({
			...trustedSourceConfigV1Fixture,
			surfaces: { apps: { audiences: ['apps'] } },
		});

		expect(migrateToLatest(parsed, system).surfaces).toEqual({
			apps: { audiences: ['apps'] },
			'mcp-servers': {},
		});
	});

	test('does not add the apps surface to a v1 admin document', () => {
		const parsed = TrustedSourceConfigSchema.parse({
			...trustedSourceConfigV1Fixture,
			surfaces: { 'public-api': {} },
		});

		expect(migrateToLatest(parsed, admin).surfaces).toEqual({ 'public-api': {} });
	});

	test.each(['off', 'jit'] as const)(
		'migrates v1 provisioning %s without changing other settings',
		(mode) => {
			const document: StoredBeforeSubIdentity<TrustedSourceConfigV1> = structuredClone(
				trustedSourceConfigV1Fixture,
			);
			document.identity.provision.human = mode;
			document.identity.roleMapping = {
				mode: 'on-provision',
				instanceRoleRules: [],
				projectRoleRules: [],
				fallbackInstanceRole: 'global:member',
			};
			const parsed = TrustedSourceConfigSchema.parse(document);
			const original = structuredClone(parsed);

			const migrated = migrateToLatest(parsed, admin);

			expect(migrated).toEqual({
				...document,
				version: 3,
				identity: {
					...document.identity,
					claimMapping: { ...document.identity.claimMapping, subIdentity: 'jti' },
					provision: { person: mode, service: 'off' },
					missingSubIdentity: 'accept',
				},
			});
			expect(migrated.identity.provision).not.toHaveProperty('human');
			expect(parsed).toEqual(original);
		},
	);

	test('throws on a version without a migration', () => {
		const v0 = asConfig({ ...trustedSourceConfigV1Fixture, version: 0 });

		expect(() => migrateToLatest(v0, admin, {})).toThrow(UnexpectedError);
		expect(() => migrateToLatest(v0, admin, {})).toThrow(
			'No migration from trusted source config version 0',
		);
	});

	test('throws when a migration step does not advance the version', () => {
		const v0 = asConfig({ ...trustedSourceConfigV1Fixture, version: 0 });
		const stuck = { 0: (config: TrustedSourceConfig) => config };

		expect(() => migrateToLatest(v0, admin, stuck)).toThrow(UnexpectedError);
		expect(() => migrateToLatest(v0, admin, stuck)).toThrow('did not advance the version');
	});

	test.each([
		{ name: 'v1', fixture: trustedSourceConfigV1Fixture },
		{ name: 'v2', fixture: trustedSourceConfigV2Fixture },
		{ name: 'v3', fixture: trustedSourceConfigV3Fixture },
	])('migrates the $name fixture to a document the latest schema accepts', ({ fixture }) => {
		const parsed = TrustedSourceConfigSchema.parse(fixture);
		const migrated = migrateToLatest(parsed, admin);

		expect(TrustedSourceConfigSchema.safeParse(migrated).success).toBe(true);
		expect(migrated.version).toBe(3);
	});
});
