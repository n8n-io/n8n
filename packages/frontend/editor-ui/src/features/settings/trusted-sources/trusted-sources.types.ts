export type TrustedSourceStatus = 'unchecked' | 'healthy' | 'error';

export type TrustedSourceSurfaceId =
	| 'sso-login'
	| 'trigger'
	| 'public-api'
	| 'instance-mcp'
	| 'apps'
	| 'mcp-servers';

/** What `GET /trusted-sources` returns for every caller. */
export type TrustedSourceSummary = {
	id: string;
	name: string;
	capabilities: string[];
	surfaces: string[];
};

export type TrustedSourceJwk = { kid?: string; kty: string; use?: string; alg?: string };

export type TrustedSourceMetadataDocument =
	| {
			kind: 'openid-configuration' | 'oauth2-authorization-server';
			fetchedAt: string;
			document: {
				issuer: string;
				jwks_uri?: string;
				authorization_endpoint?: string;
				token_endpoint?: string;
			};
	  }
	| { kind: 'jwks'; fetchedAt: string; url: string; keys: TrustedSourceJwk[] };

export type TrustedSourceOauth2Authentication = {
	type: 'oauth2';
	discovery: {
		mode: 'auto' | 'manual';
		metadataUrl?: string;
		jwksUri?: string;
		authorizationEndpoint?: string;
		tokenEndpoint?: string;
	};
	keys: { kind: 'jwks-uri' | 'local-keystore' };
	allowedTokenTypes: string[];
	algorithms: string[];
	client?:
		| { kind: 'registered'; clientId: string; clientSecret?: string; scopes?: string[] }
		| { kind: 'virtual' };
	[key: string]: unknown;
};

export type TrustedSourceSamlAuthentication = {
	type: 'saml';
	metadata: string;
	metadataUrl?: string;
	loginBinding: 'redirect' | 'post';
	acsBinding: 'redirect' | 'post';
};

export type TrustedSourceLogin = {
	enabled: boolean;
	oidc?: { discoveryEndpoint: string; clientId: string; prompt: string };
	saml?: { enabled: boolean; loginLabel: string };
};

export type TrustedSourceIdentity = {
	subject: 'n8n-user-id' | 'binding';
	linkByEmail: 'off' | 'verified-only' | 'any';
	provision: { person?: 'off' | 'jit'; human?: 'off' | 'jit' };
	roleMapping: { mode: 'off' | 'on-provision' | 'continuous'; fallbackInstanceRole?: string };
	[key: string]: unknown;
};

/**
 * The config that `POST` and `PATCH` take. The API refuses `login` and the `sso-login` surface:
 * the SSO settings own them, and the server keeps them on a `PATCH`.
 */
export type TrustedSourceConfigPayload = {
	version: 3;
	authentication: TrustedSourceOauth2Authentication;
	surfaces: Partial<Record<Exclude<TrustedSourceSurfaceId, 'sso-login'>, { audiences?: string[] }>>;
	identity?: Partial<TrustedSourceIdentity>;
};

/** `GET /trusted-sources/:id`. The API already blanks every secret. */
export type TrustedSource = {
	id: string;
	name: string;
	type: 'oauth2' | 'saml';
	issuer: string;
	managedBy: 'system' | 'admin';
	status: TrustedSourceStatus;
	lastError: string | null;
	lastCheckedAt: string | null;
	firstAuthenticatedAt: string | null;
	createdAt: string;
	updatedAt: string;
	config: {
		authentication: TrustedSourceOauth2Authentication | TrustedSourceSamlAuthentication;
		surfaces: Partial<Record<TrustedSourceSurfaceId, { audiences?: string[] }>>;
		version?: number;
		identity: TrustedSourceIdentity;
		login?: TrustedSourceLogin;
	};
	metadata: { documents: TrustedSourceMetadataDocument[] } | null;
};
