import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import type { Jwk, JwtAlgorithm, Oauth2Authentication, TrustedSource } from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { errors as joseErrors, jwtVerify } from 'jose';
import {
	decode,
	JsonWebTokenError,
	verify as verifyJwt,
	type Jwt,
	type JwtHeader,
} from 'jsonwebtoken';
import { createPublicKey, createSecretKey, type KeyObject } from 'node:crypto';

import { TrustedSourceDiscoveryService } from './trusted-source-discovery.service';
import { TrustedSourceDbStore } from './trusted-source.store';

/** Why the check failed. The login writes it to the log, and test mode shows it to the admin. */
export type OidcIdTokenFailureReason =
	| 'source-not-found'
	| 'metadata-unusable'
	| 'unknown-key'
	| 'id-token-invalid';

export type OidcIdTokenInput = {
	/** The source that holds the OIDC login of the provider. */
	source: TrustedSource;
	idToken: string;
	clientId: string;
	clientSecret: string;
	/** The nonce that the login sent in the authorization request. */
	nonce: string;
};

/** `detail` is for logs. It never holds the token or the client secret. */
export type OidcIdTokenVerification =
	| { ok: true; claims: Record<string, unknown> }
	| { ok: false; reason: OidcIdTokenFailureReason; detail?: string };

type Failure = Extract<OidcIdTokenVerification, { ok: false }>;

const invalid = (detail: string): Failure => ({ ok: false, reason: 'id-token-invalid', detail });

/**
 * The minimum time between two JWKS refreshes of one source on this instance. Each refresh is a
 * fetch from the provider, so many logins with an unknown `kid` must not start one each.
 */
export const JWKS_REFRESH_COOLDOWN_MS = 60 * Time.seconds.toMilliseconds;

/**
 * OIDC Core 10.1: the provider signs with the client secret. Only the login accepts these
 * algorithms. The source list cannot hold them.
 */
const CLIENT_SECRET_ALGORITHMS = ['HS256', 'HS384', 'HS512'] as const;
type ClientSecretAlgorithm = (typeof CLIENT_SECRET_ALGORITHMS)[number];

const isClientSecretAlgorithm = (alg: string): alg is ClientSecretAlgorithm =>
	CLIENT_SECRET_ALGORITHMS.some((allowed) => allowed === alg);

/**
 * EdDSA with an Ed25519 key (RFC 8037). The source list cannot hold it, so the login accepts it
 * as it accepts the client-secret algorithms. `jsonwebtoken` does not support it: `jose` verifies it.
 */
const EDDSA = 'EdDSA';

type KeyAlgorithm = JwtAlgorithm | typeof EDDSA;

/**
 * The JWK that each algorithm needs (RFC 7518, 3.1; RFC 8037, 3.1), so a key never verifies
 * another family.
 */
const KEY_SHAPE: Record<KeyAlgorithm, { kty: 'RSA' | 'EC' | 'OKP'; crv?: string }> = {
	RS256: { kty: 'RSA' },
	RS384: { kty: 'RSA' },
	RS512: { kty: 'RSA' },
	PS256: { kty: 'RSA' },
	PS384: { kty: 'RSA' },
	PS512: { kty: 'RSA' },
	ES256: { kty: 'EC', crv: 'P-256' },
	ES384: { kty: 'EC', crv: 'P-384' },
	ES512: { kty: 'EC', crv: 'P-521' },
	EdDSA: { kty: 'OKP', crv: 'Ed25519' },
};

/** A signing key that can verify `algorithm`. A key without `use` or `alg` does not limit them. */
const fits = (key: Jwk, algorithm: KeyAlgorithm) => {
	const shape = KEY_SHAPE[algorithm];
	return (
		(!key.use || key.use === 'sig') &&
		key.kty === shape.kty &&
		(shape.crv === undefined || key.crv === shape.crv) &&
		(!key.alg || key.alg === algorithm)
	);
};

type KeyChoice = { algorithm: KeyAlgorithm | ClientSecretAlgorithm; key: KeyObject };

/**
 * An HMAC algorithm always takes the client secret and an asymmetric algorithm always takes a
 * JWKS key, so the token cannot make a public key the HMAC secret. Without `kid`, the JWKS must
 * hold one key that fits: OIDC Core 10.1 requires `kid` when there are more, and a guess can
 * take the wrong one.
 */
function keyFor(
	header: JwtHeader,
	authentication: Oauth2Authentication,
	keys: Jwk[],
	clientSecret: string,
): ({ ok: true } & KeyChoice) | Failure {
	if (isClientSecretAlgorithm(header.alg)) {
		// An empty secret is a key that anybody has.
		if (clientSecret === '') return invalid(`${header.alg} needs a client secret`);
		return {
			ok: true,
			algorithm: header.alg,
			key: createSecretKey(Buffer.from(clientSecret, 'utf8')),
		};
	}

	// The source list holds asymmetric algorithms only, so `none` stops here.
	const algorithm =
		header.alg === EDDSA
			? EDDSA
			: authentication.algorithms.find((allowed) => allowed === header.alg);
	if (!algorithm) return invalid('algorithm is not allowed');

	const candidates = keys.filter((key) => fits(key, algorithm));
	const { kid } = header;
	if (kid === undefined && candidates.length > 1) {
		return invalid('token has no kid and more than one key fits');
	}
	const jwk = kid === undefined ? candidates[0] : candidates.find((key) => key.kid === kid);
	// A refresh can find a key that the provider added after the last discovery run.
	if (!jwk) return { ok: false, reason: 'unknown-key', detail: 'no JWKS key fits the token' };

	try {
		return { ok: true, algorithm, key: createPublicKey({ key: jwk, format: 'jwk' }) };
	} catch {
		return invalid('the JWKS key is not usable');
	}
}

/** `aud` is attacker-controlled: keep a string or the string elements of an array, drop any other shape. */
const normalizeAudiences = (aud: unknown): string[] => {
	if (typeof aud === 'string') return [aud];
	if (Array.isArray(aud)) return aud.filter((entry): entry is string => typeof entry === 'string');
	return [];
};

/** jose messages can hold header values of the token, so only these fixed texts go in `detail`. */
function joseFailure(error: unknown): string {
	if (error instanceof joseErrors.JWSSignatureVerificationFailed) return 'invalid signature';
	if (error instanceof joseErrors.JWTExpired) return 'jwt expired';
	if (error instanceof joseErrors.JWTClaimValidationFailed && error.claim === 'nbf') {
		return 'jwt not active';
	}
	return 'signature check failed';
}

/**
 * Checks the signature, `exp` and `nbf`, and returns the claims. Only the algorithm of the chosen
 * key is allowed, so the token cannot change the key family.
 */
async function verifySignature(
	token: string,
	{ algorithm, key }: KeyChoice,
	clockTolerance: number,
): Promise<OidcIdTokenVerification> {
	if (algorithm === EDDSA) {
		try {
			const { payload } = await jwtVerify(token, key, { algorithms: [algorithm], clockTolerance });
			return { ok: true, claims: payload };
		} catch (error) {
			return invalid(joseFailure(error));
		}
	}

	let verified: Jwt;
	try {
		verified = verifyJwt(token, key, { algorithms: [algorithm], clockTolerance, complete: true });
	} catch (error) {
		// The library messages hold no part of the token or the key. Other errors can.
		return invalid(error instanceof JsonWebTokenError ? error.message : 'signature check failed');
	}
	if (typeof verified.payload === 'string') return invalid('payload is not a JSON object');
	return { ok: true, claims: verified.payload };
}

const ENTRA_ID_ORIGIN = 'https://login.microsoftonline.com';
const ENTRA_ID_TENANT = '{tenantid}';

/**
 * Whether openid-client discovery applies its Entra ID rule to the source: the SSO discovery
 * endpoint is an issuer on the Entra ID origin. The issuer can be on another host: the v1 endpoint
 * `https://login.microsoftonline.com/common` names the issuer `https://sts.windows.net/{tenantid}/`.
 * openid-client reads an endpoint with a well-known path as the document, with no Entra ID rule.
 */
function hasEntraIdDiscovery(source: TrustedSource): boolean {
	const endpoint = source.config['sso-login']?.oidc?.discoveryEndpoint;
	const url = endpoint === undefined ? null : URL.parse(endpoint);
	return url?.origin === ENTRA_ID_ORIGIN && !url.href.includes('/.well-known/');
}

/**
 * The issuer that `iss` must match. The discovery document of a multi-tenant Entra ID app names
 * the issuer with `{tenantid}`, and the token names its tenant in `tid`. openid-client discovery
 * does the same. `undefined` when such a token has no usable `tid`.
 */
function expectedIssuer(source: TrustedSource, tid: unknown): string | undefined {
	const { issuer } = source;
	if (!issuer.includes(ENTRA_ID_TENANT) || !hasEntraIdDiscovery(source)) return issuer;
	if (typeof tid !== 'string' || tid === '') return undefined;
	// A function, so a `$` pattern in `tid` is not a replacement pattern.
	return issuer.replace(ENTRA_ID_TENANT, () => tid);
}

/** The first rule that the claims break. The signature, `exp` and `nbf` are already checked. */
function claimsProblem(
	claims: Record<string, unknown>,
	source: TrustedSource,
	{ clockSkewSeconds }: Oauth2Authentication,
	{ clientId, nonce }: OidcIdTokenInput,
): string | undefined {
	const expected = expectedIssuer(source, claims.tid);
	if (expected === undefined) {
		return 'tid must be a non-empty string for a multi-tenant Entra ID issuer';
	}
	if (claims.iss !== expected) return 'iss is not the source issuer';

	const audiences = normalizeAudiences(claims.aud);
	if (!audiences.includes(clientId)) return 'aud does not contain the client ID';
	// OIDC Core 3.1.3.7: a token for more than one audience must name the party it is for.
	if (audiences.length > 1 && claims.azp === undefined) {
		return 'azp is required when aud has more than one entry';
	}
	if (claims.azp !== undefined && claims.azp !== clientId) return 'azp is not the client ID';

	if (claims.nonce !== nonce) return 'nonce does not match';

	const { exp, iat } = claims;
	if (typeof exp !== 'number' || typeof iat !== 'number') return 'exp and iat are required';
	// No lifetime limit: some providers issue ID tokens for more than 24 hours, and openid-client
	// accepts them.
	if (iat > Math.floor(Date.now() / 1000) + clockSkewSeconds) return 'iat is in the future';
	return undefined;
}

/**
 * `typ` is a media type, so the case does not count, and a value without `/` reads as if it
 * starts with `application/` (RFC 7515, 4.1.9). Some providers send no `typ` on an ID token.
 */
const isIdTokenType = (typ: unknown) => {
	if (typ === undefined) return true;
	if (typeof typ !== 'string') return false;
	const type = typ.toLowerCase();
	return type === 'jwt' || type === 'application/jwt';
};

/** A payload that is not JSON makes the decode throw: such a token is not a JWT either. */
const decodeJwt = (token: string): Jwt | null => {
	try {
		return decode(token, { complete: true });
	} catch {
		return null;
	}
};

/**
 * Verifies the ID token of an OIDC SSO login against the source of the provider. openid-client
 * checks the claims of an ID token from the token endpoint, but not its signature (OIDC Core
 * 3.1.3.7 allows this over TLS). This check adds the signature, with the keys that discovery
 * stored on the source.
 *
 * It is not the bearer driver: an ID token has other `typ` and `aud` rules, and the login also
 * accepts HS256, HS384 and HS512 with the client secret, and EdDSA. The token surfaces accept
 * only the algorithms of the source list.
 */
@Service()
export class OidcIdTokenVerifier {
	/** When this instance last started a JWKS refresh, by source id. */
	private readonly lastRefreshAt = new Map<string, number>();

	constructor(
		private readonly store: TrustedSourceDbStore,
		private readonly discovery: TrustedSourceDiscoveryService,
	) {}

	async verify(input: OidcIdTokenInput): Promise<OidcIdTokenVerification> {
		const first = await this.verifyWith(input.source, input);
		if (first.ok || first.reason !== 'unknown-key') return first;

		const { id } = input.source;
		const last = this.lastRefreshAt.get(id);
		if (last !== undefined && Date.now() - last < JWKS_REFRESH_COOLDOWN_MS) {
			return { ok: false, reason: 'unknown-key', detail: 'JWKS refresh is on cooldown' };
		}
		// Set before the fetch, so the logins during the fetch do not start one too. A failed fetch
		// also counts, so a provider that is down does not get a fetch for each login.
		this.lastRefreshAt.set(id, Date.now());

		// The provider can rotate its keys between two discovery runs. Refresh one time only, so one
		// login cannot start more than one fetch. When another run holds the discovery lease, the
		// refresh does nothing and the stored keys stay.
		let refreshed: TrustedSource | undefined;
		try {
			await this.discovery.refresh(id);
			refreshed = await this.store.getById(id);
		} catch (error) {
			return {
				ok: false,
				reason: 'unknown-key',
				detail: `JWKS refresh failed: ${ensureError(error).message}`,
			};
		}
		if (!refreshed) {
			return {
				ok: false,
				reason: 'source-not-found',
				detail: 'source not found after the JWKS refresh',
			};
		}
		return await this.verifyWith(refreshed, input);
	}

	/** The status does not count: a failed discovery run keeps the keys of the last good run. */
	private async verifyWith(
		source: TrustedSource,
		input: OidcIdTokenInput,
	): Promise<OidcIdTokenVerification> {
		const { authentication } = source.config;
		if (authentication.type !== 'oauth2') {
			return { ok: false, reason: 'metadata-unusable', detail: 'not an OAuth2 trusted source' };
		}
		const jwks = source.metadata?.documents.find((doc) => doc.kind === 'jwks');
		if (!jwks) {
			return { ok: false, reason: 'metadata-unusable', detail: 'JWKS document not found' };
		}

		const decoded = decodeJwt(input.idToken);
		if (!decoded) return invalid('token is not a JWT');
		// Before the key lookup, so a token of another type cannot start a JWKS refresh.
		if (!isIdTokenType(decoded.header.typ)) return invalid('typ is not allowed');

		const choice = keyFor(decoded.header, authentication, jwks.keys, input.clientSecret);
		if (!choice.ok) return choice;

		const verified = await verifySignature(input.idToken, choice, authentication.clockSkewSeconds);
		if (!verified.ok) return verified;

		const { claims } = verified;
		const problem = claimsProblem(claims, source, authentication, input);
		return problem ? invalid(problem) : { ok: true, claims };
	}
}
