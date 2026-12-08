import {
	deriveCapabilities,
	redirectLoginClientOf,
	resolveOAuth2Endpoints,
	TrustedSourceMetadataSchema,
	ssoClientOf,
	usesSsoLoginClient,
	type Capability,
	type DiscoveryDocument,
	type OAuth2Endpoints,
	type TrustedSourceMetadata,
} from '../trusted-source';
import {
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type ManagedBy,
	type TrustedSourceConfigLatest,
} from '../trusted-source-config';

const issuer = 'https://idp.example';
const fetchedAt = '2026-09-30T10:00:00.000Z';

const endpoints = {
	authorization_endpoint: `${issuer}/authorize`,
	token_endpoint: `${issuer}/token`,
};
const fullMetadata = { issuer, jwks_uri: `${issuer}/keys`, ...endpoints };

const oidcDocument = { kind: 'openid-configuration', fetchedAt, document: fullMetadata };
const oauth2Document = { kind: 'oauth2-authorization-server', fetchedAt, document: fullMetadata };
const jwksDocument = {
	kind: 'jwks',
	fetchedAt,
	url: `${issuer}/keys`,
	keys: [{ kid: 'k1', kty: 'RSA', use: 'sig', alg: 'RS256', n: 'AQAB', e: 'AQAB' }],
};

const config = (
	authentication: Record<string, unknown>,
	managedBy: ManagedBy = 'admin',
): TrustedSourceConfigLatest =>
	migrateToLatest(
		trustedSourceConfigSchemaFor(managedBy).parse({
			version: 1,
			authentication: { type: 'oauth2', ...authentication },
			surfaces: { 'public-api': {} },
		}),
		{ managedBy },
	);

describe('TrustedSourceMetadataSchema', () => {
	it('accepts a v1 list with an OIDC document, an RFC 8414 document and a JWKS', () => {
		const parsed = TrustedSourceMetadataSchema.parse({
			version: 1,
			documents: [oidcDocument, oauth2Document, jwksDocument],
		});

		expect(parsed.documents.map((document) => document.kind)).toEqual([
			'openid-configuration',
			'oauth2-authorization-server',
			'jwks',
		]);
	});

	it('keeps metadata and JWK fields it does not type, so a later reader finds them', () => {
		const parsed = TrustedSourceMetadataSchema.parse({
			version: 1,
			documents: [
				{
					...oidcDocument,
					document: { ...fullMetadata, userinfo_endpoint: `${issuer}/userinfo` },
				},
				jwksDocument,
			],
		});

		expect(parsed.documents[0]).toMatchObject({
			document: { userinfo_endpoint: `${issuer}/userinfo` },
		});
		expect(parsed.documents[1]).toMatchObject({ keys: [{ n: 'AQAB', e: 'AQAB' }] });
	});

	it('accepts an empty document list, the state before discovery has run', () => {
		expect(TrustedSourceMetadataSchema.parse({ version: 1, documents: [] })).toEqual({
			version: 1,
			documents: [],
		});
	});

	// The local server's documents carry http URLs in dev; https is the client's job at fetch time.
	it.each([
		[
			'an http issuer and jwks_uri in a metadata document',
			[
				{
					...oidcDocument,
					document: {
						issuer: 'http://localhost:5678',
						jwks_uri: 'http://localhost:5678/oauth2/jwks',
					},
				},
			],
		],
		['an http JWKS url', [{ ...jwksDocument, url: 'http://localhost:5678/oauth2/jwks' }]],
	])('accepts %s', (_label, documents) => {
		expect(TrustedSourceMetadataSchema.safeParse({ version: 1, documents }).success).toBe(true);
	});

	it.each([
		['an unknown document kind', [{ ...oidcDocument, kind: 'saml' }]],
		[
			'a jwks_uri that is not a URL',
			[{ ...oidcDocument, document: { ...fullMetadata, jwks_uri: 'not a url' } }],
		],
		['a key without kty', [{ ...jwksDocument, keys: [{ kid: 'k1' }] }]],
		['two documents of the same kind', [oidcDocument, oidcDocument]],
	])('rejects %s', (_label, documents) => {
		expect(TrustedSourceMetadataSchema.safeParse({ version: 1, documents }).success).toBe(false);
	});

	it('rejects an unknown version', () => {
		expect(TrustedSourceMetadataSchema.safeParse({ version: 2, documents: [] }).success).toBe(
			false,
		);
	});
});

describe('deriveCapabilities', () => {
	type Fields = Partial<Omit<typeof fullMetadata, 'issuer'>>;
	const metadata = (documents: {
		oidc?: Fields;
		oauth2?: Fields;
		jwks?: boolean;
	}): TrustedSourceMetadata =>
		TrustedSourceMetadataSchema.parse({
			version: 1,
			documents: [
				...(documents.oidc ? [{ ...oidcDocument, document: { issuer, ...documents.oidc } }] : []),
				...(documents.oauth2
					? [{ ...oauth2Document, document: { issuer, ...documents.oauth2 } }]
					: []),
				...(documents.jwks ? [jwksDocument] : []),
			],
		});

	const registeredClient = { kind: 'registered', clientId: 'n8n' };
	// Manual discovery with jwks-uri keys needs a jwksUri or metadataUrl to pass the config schema.
	const manualAuthorizationEndpoint = {
		mode: 'manual',
		authorizationEndpoint: `${issuer}/authorize`,
		metadataUrl: `${issuer}/.well-known/openid-configuration`,
	};

	const cases: Array<
		[string, TrustedSourceConfigLatest, () => TrustedSourceMetadata | null, Capability[]]
	> = [
		['jwks-uri keys and no metadata grant nothing', config({}), () => null, []],
		[
			'a jwks_uri in the OIDC document grants verify-jwt',
			config({}),
			() => metadata({ oidc: { jwks_uri: `${issuer}/keys` } }),
			['verify-jwt'],
		],
		[
			'a jwks_uri in the RFC 8414 document grants verify-jwt',
			config({}),
			() => metadata({ oauth2: { jwks_uri: `${issuer}/keys` } }),
			['verify-jwt'],
		],
		[
			'a manual jwksUri grants verify-jwt without metadata',
			config({ discovery: { mode: 'manual', jwksUri: `${issuer}/keys` } }),
			() => null,
			['verify-jwt'],
		],
		[
			'local-keystore grants nothing without metadata',
			config({ keys: { kind: 'local-keystore' } }, 'system'),
			() => null,
			[],
		],
		[
			'local-keystore with a discovered jwks_uri grants verify-jwt',
			config({ keys: { kind: 'local-keystore' } }, 'system'),
			() => metadata({ oauth2: { jwks_uri: `${issuer}/keys` } }),
			['verify-jwt'],
		],
		[
			'discovered endpoints without a client grant no redirect-login',
			config({}),
			() => metadata({ oidc: endpoints }),
			[],
		],
		[
			'discovered endpoints with a client grant redirect-login',
			config({ client: registeredClient }),
			() => metadata({ oidc: fullMetadata }),
			['verify-jwt', 'redirect-login'],
		],
		[
			'manual endpoints with a client grant redirect-login without metadata',
			config({
				client: registeredClient,
				discovery: {
					mode: 'manual',
					authorizationEndpoint: `${issuer}/authorize`,
					tokenEndpoint: `${issuer}/token`,
					jwksUri: `${issuer}/keys`,
				},
			}),
			() => null,
			['verify-jwt', 'redirect-login'],
		],
		[
			'only an authorization endpoint with a client grants no redirect-login',
			config({ client: registeredClient }),
			() => metadata({ oidc: { authorization_endpoint: `${issuer}/authorize` } }),
			[],
		],
		[
			'a JWKS document without any jwks_uri grants nothing on its own',
			config({}),
			() => metadata({ jwks: true }),
			[],
		],
		// Fields merge: manual config, then the OIDC document, then the RFC 8414 document.
		[
			'a manual authorization endpoint completes discovered token and jwks endpoints',
			config({ client: registeredClient, discovery: manualAuthorizationEndpoint }),
			() => metadata({ oidc: { token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys` } }),
			['verify-jwt', 'redirect-login'],
		],
		[
			'a manual authorization endpoint with only a discovered token endpoint grants redirect-login alone',
			config({ client: registeredClient, discovery: manualAuthorizationEndpoint }),
			() => metadata({ oidc: { token_endpoint: `${issuer}/token` } }),
			['redirect-login'],
		],
		[
			'an authorization endpoint from OIDC and a token endpoint from RFC 8414 combine',
			config({ client: registeredClient }),
			() =>
				metadata({
					oidc: { authorization_endpoint: `${issuer}/authorize` },
					oauth2: { token_endpoint: `${issuer}/token` },
				}),
			['redirect-login'],
		],
		[
			'a manual jwksUri wins over a discovered one while the endpoints come from discovery',
			config({
				client: registeredClient,
				discovery: { mode: 'manual', jwksUri: `${issuer}/manual-keys` },
			}),
			() => metadata({ oauth2: { ...endpoints, jwks_uri: 'https://elsewhere.example/keys' } }),
			['verify-jwt', 'redirect-login'],
		],
	];

	it.each(cases)('%s', (_label, cfg, meta, expected) => {
		expect([...deriveCapabilities(cfg, meta())].sort()).toEqual([...expected].sort());
	});
});

describe('resolveOAuth2Endpoints', () => {
	const oidc = (fields: Partial<typeof fullMetadata>): DiscoveryDocument => ({
		kind: 'openid-configuration',
		fetchedAt,
		document: { issuer, ...fields },
	});
	const oauth2 = (fields: Partial<typeof fullMetadata>): DiscoveryDocument => ({
		kind: 'oauth2-authorization-server',
		fetchedAt,
		document: { issuer, ...fields },
	});
	const manual = {
		mode: 'manual',
		jwksUri: `${issuer}/manual/keys`,
		authorizationEndpoint: `${issuer}/manual/authorize`,
		tokenEndpoint: `${issuer}/manual/token`,
	};
	const allOidc = oidc({
		jwks_uri: `${issuer}/oidc/keys`,
		authorization_endpoint: `${issuer}/oidc/authorize`,
		token_endpoint: `${issuer}/oidc/token`,
	});
	const allOauth2 = oauth2({
		jwks_uri: `${issuer}/rfc8414/keys`,
		authorization_endpoint: `${issuer}/rfc8414/authorize`,
		token_endpoint: `${issuer}/rfc8414/token`,
	});

	// Field by field: manual config wins, then the OIDC document, then the RFC 8414 document.
	const cases: Array<[string, TrustedSourceConfigLatest, DiscoveryDocument[], OAuth2Endpoints]> = [
		[
			'a manual jwksUri wins over both documents',
			config({ discovery: { mode: 'manual', jwksUri: manual.jwksUri } }),
			[allOidc, allOauth2],
			{
				jwksUri: manual.jwksUri,
				authorizationEndpoint: `${issuer}/oidc/authorize`,
				tokenEndpoint: `${issuer}/oidc/token`,
			},
		],
		[
			'a manual authorizationEndpoint wins over both documents',
			config({
				discovery: {
					mode: 'manual',
					authorizationEndpoint: manual.authorizationEndpoint,
					jwksUri: manual.jwksUri,
				},
			}),
			[allOidc, allOauth2],
			{
				jwksUri: manual.jwksUri,
				authorizationEndpoint: manual.authorizationEndpoint,
				tokenEndpoint: `${issuer}/oidc/token`,
			},
		],
		[
			'a manual tokenEndpoint wins over both documents',
			config({
				discovery: { mode: 'manual', tokenEndpoint: manual.tokenEndpoint, jwksUri: manual.jwksUri },
			}),
			[allOidc, allOauth2],
			{
				jwksUri: manual.jwksUri,
				authorizationEndpoint: `${issuer}/oidc/authorize`,
				tokenEndpoint: manual.tokenEndpoint,
			},
		],
		[
			'the OIDC document wins over the RFC 8414 document',
			config({}),
			[allOauth2, allOidc],
			{
				jwksUri: `${issuer}/oidc/keys`,
				authorizationEndpoint: `${issuer}/oidc/authorize`,
				tokenEndpoint: `${issuer}/oidc/token`,
			},
		],
		[
			'the RFC 8414 document fills what the OIDC document lacks',
			config({}),
			[oidc({ jwks_uri: `${issuer}/oidc/keys` }), allOauth2],
			{
				jwksUri: `${issuer}/oidc/keys`,
				authorizationEndpoint: `${issuer}/rfc8414/authorize`,
				tokenEndpoint: `${issuer}/rfc8414/token`,
			},
		],
		[
			'a field missing everywhere is undefined',
			config({}),
			[
				oidc({ jwks_uri: `${issuer}/oidc/keys` }),
				oauth2({ token_endpoint: `${issuer}/rfc8414/token` }),
			],
			{
				jwksUri: `${issuer}/oidc/keys`,
				authorizationEndpoint: undefined,
				tokenEndpoint: `${issuer}/rfc8414/token`,
			},
		],
		['no documents and no manual config resolve to nothing', config({}), [], {}],
		[
			'a JWKS document carries no endpoints',
			config({}),
			[{ kind: 'jwks', fetchedAt, url: `${issuer}/keys`, keys: [] }],
			{},
		],
	];

	it.each(cases)('%s', (_label, cfg, documents, expected) => {
		expect(resolveOAuth2Endpoints(cfg, documents)).toEqual(expected);
	});

	it('resolves nothing for a non-oauth2 authentication', () => {
		// Only `oauth2` exists today; a future member must not inherit OAuth2 endpoints.
		const cfg = {
			...config({}),
			authentication: { type: 'saml' },
		} as unknown as TrustedSourceConfigLatest;

		expect(resolveOAuth2Endpoints(cfg, [allOidc])).toEqual({});
	});
});

describe('redirectLoginClientOf', () => {
	const oidcLogin = {
		enabled: true,
		oidc: {
			discoveryEndpoint: `${issuer}/.well-known/openid-configuration`,
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			prompt: 'select_account' as const,
			acrValues: [],
			additionalScopes: 'groups email',
			rpInitiatedLogoutEnabled: false,
		},
	};
	const withLogin = (authentication: Record<string, unknown>): TrustedSourceConfigLatest => ({
		...config(authentication),
		login: oidcLogin,
	});

	it('uses the client of the OIDC SSO login when the source has none', () => {
		expect(redirectLoginClientOf(withLogin({}))).toEqual({
			kind: 'registered',
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			scopes: ['openid', 'email', 'profile', 'groups'],
		});
	});

	it('grants redirect-login through the SSO client', () => {
		expect([
			...deriveCapabilities(
				withLogin({}),
				TrustedSourceMetadataSchema.parse({ version: 1, documents: [oidcDocument] }),
			),
		]).toEqual(['verify-jwt', 'redirect-login']);
	});

	it('prefers the source client, with the SSO scopes by default', () => {
		const own = { kind: 'registered', clientId: 'trigger-client', clientSecret: 'own-secret' };
		expect(redirectLoginClientOf(withLogin({ client: own }))).toEqual({
			...own,
			scopes: ['openid', 'email', 'profile', 'groups'],
		});
	});

	it('does not take the SSO secret for a different client', () => {
		const own = { kind: 'registered', clientId: 'trigger-client' };
		expect(redirectLoginClientOf(withLogin({ client: own }))?.clientSecret).toBeUndefined();
	});

	it('defaults the scopes to openid without an OIDC login', () => {
		const own = { kind: 'registered', clientId: 'trigger-client' };
		expect(redirectLoginClientOf(config({ client: own }))).toEqual({ ...own, scopes: ['openid'] });
	});

	it('uses the source client when the SSO login has no client of its own', () => {
		const own = { kind: 'registered', clientId: 'source-client', clientSecret: 's' };
		const cfg = {
			...config({ client: own }),
			login: { ...oidcLogin, oidc: { ...oidcLogin.oidc, clientId: '', clientSecret: '' } },
		};
		expect(redirectLoginClientOf(cfg)).toMatchObject({
			clientId: 'source-client',
			clientSecret: 's',
		});
	});

	it('fills in the SSO secret and scopes when the source names the SSO client without them', () => {
		expect(
			redirectLoginClientOf(withLogin({ client: { kind: 'registered', clientId: 'sso-client' } })),
		).toEqual({
			kind: 'registered',
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			scopes: ['openid', 'email', 'profile', 'groups'],
		});
	});

	it('returns nothing without a client or an OIDC login', () => {
		expect(redirectLoginClientOf(config({}))).toBeUndefined();
	});
});

describe('ssoClientOf', () => {
	const oidc = {
		discoveryEndpoint: `${issuer}/.well-known/openid-configuration`,
		clientId: 'sso-client',
		clientSecret: 'sso-secret',
		prompt: 'select_account' as const,
		acrValues: [],
		additionalScopes: '',
		rpInitiatedLogoutEnabled: false,
	};
	const own = { kind: 'registered', clientId: 'source-client', clientSecret: 'source-secret' };

	it('uses the SSO login client when it is set', () => {
		expect(ssoClientOf({ ...config({ client: own }), login: { enabled: true, oidc } })).toEqual({
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
		});
	});

	it('falls back to the source client when the SSO client is empty', () => {
		const login = { enabled: true, oidc: { ...oidc, clientId: '', clientSecret: '' } };
		expect(ssoClientOf({ ...config({ client: own }), login })).toEqual({
			clientId: 'source-client',
			clientSecret: 'source-secret',
		});
	});

	it('returns nothing when neither has a client', () => {
		const login = { enabled: true, oidc: { ...oidc, clientId: '', clientSecret: '' } };
		expect(ssoClientOf({ ...config({}), login })).toBeUndefined();
	});
});

describe('usesSsoLoginClient', () => {
	const login = {
		enabled: true,
		oidc: {
			discoveryEndpoint: `${issuer}/.well-known/openid-configuration`,
			clientId: 'sso-client',
			clientSecret: 'sso-secret',
			prompt: 'select_account' as const,
			acrValues: [],
			additionalScopes: '',
			rpInitiatedLogoutEnabled: false,
		},
	};
	const withLogin = (authentication: Record<string, unknown>): TrustedSourceConfigLatest => ({
		...config(authentication),
		login,
	});

	it('is true when the source borrows the SSO client', () => {
		expect(usesSsoLoginClient(withLogin({}))).toBe(true);
	});

	it('is true when the source names the SSO client', () => {
		expect(
			usesSsoLoginClient(withLogin({ client: { kind: 'registered', clientId: 'sso-client' } })),
		).toBe(true);
	});

	it('is false for a client of its own', () => {
		expect(
			usesSsoLoginClient(withLogin({ client: { kind: 'registered', clientId: 'trigger-client' } })),
		).toBe(false);
	});

	it('is false without an OIDC login', () => {
		expect(
			usesSsoLoginClient(config({ client: { kind: 'registered', clientId: 'sso-client' } })),
		).toBe(false);
	});
});
