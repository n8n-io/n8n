import {
	JwkSchema,
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type Jwk,
	type TrustedSource,
	type TrustedSourceMetadata,
} from '@n8n/inbound-auth';
import { sign, type Algorithm, type JwtHeader } from 'jsonwebtoken';
import {
	createSecretKey,
	generateKeyPairSync,
	sign as signBytes,
	type KeyObject,
} from 'node:crypto';
import { mock, type MockProxy } from 'vitest-mock-extended';

import {
	JWKS_REFRESH_COOLDOWN_MS,
	OidcIdTokenVerifier,
	type OidcIdTokenInput,
} from '../oidc-id-token.verifier';
import type { TrustedSourceDiscoveryService } from '../trusted-source-discovery.service';
import type { TrustedSourceDbStore } from '../trusted-source.store';

const ISSUER = 'https://idp.example';
const SOURCE_ID = 'source-1';
const CLIENT_ID = 'n8n-client';
const CLIENT_SECRET = 'client-secret-value';
const NONCE = 'n8n_nonce:5b0c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3';
const NOW = new Date('2026-12-16T12:00:00.000Z');
const NOW_S = NOW.getTime() / 1000;

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherRsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ecP384 = generateKeyPairSync('ec', { namedCurve: 'P-384' });
const ed25519 = generateKeyPairSync('ed25519');
const otherEd25519 = generateKeyPairSync('ed25519');
const ed448 = generateKeyPairSync('ed448');

const jwkOf = (publicKey: KeyObject, fields: Record<string, unknown>): Jwk =>
	JwkSchema.parse({ ...publicKey.export({ format: 'jwk' }), use: 'sig', ...fields });

const RSA_JWK = jwkOf(rsa.publicKey, { kid: 'rsa-1', alg: 'RS256' });
const OTHER_RSA_JWK = jwkOf(otherRsa.publicKey, { kid: 'rsa-2', alg: 'RS256' });
const EC_JWK = jwkOf(ec.publicKey, { kid: 'ec-1', alg: 'ES256' });
const ED25519_JWK = jwkOf(ed25519.publicKey, { kid: 'ed-1', alg: 'EdDSA' });

const BASE_CLAIMS = {
	iss: ISSUER,
	sub: 'alice',
	aud: CLIENT_ID,
	nonce: NONCE,
	iat: NOW_S,
	exp: NOW_S + 3600,
};

/** `BASE_CLAIMS` with `overrides`; `undefined` removes a claim. */
const claimsWith = (overrides: Record<string, unknown>) =>
	Object.fromEntries(
		Object.entries({ ...BASE_CLAIMS, ...overrides }).filter(([, value]) => value !== undefined),
	);

type TokenOptions = {
	claims?: Record<string, unknown>;
	algorithm?: Algorithm;
	key?: KeyObject | string;
	/** Merged into the header; `undefined` removes a field. */
	header?: Partial<JwtHeader>;
};

/** An RS256 ID token from `rsa` with kid `rsa-1` and typ `JWT`, unless the options change it. */
function idToken({
	claims = {},
	algorithm = 'RS256',
	key = rsa.privateKey,
	header = {},
}: TokenOptions = {}) {
	const payload = claimsWith(claims);
	return sign(payload, key, {
		algorithm,
		header: { alg: algorithm, kid: 'rsa-1', typ: 'JWT', ...header },
		// Without this, the library adds the `iat` that a test removed.
		noTimestamp: payload.iat === undefined,
	});
}

const encode = (part: unknown) => Buffer.from(JSON.stringify(part)).toString('base64url');

type EdDsaTokenOptions = Pick<TokenOptions, 'claims' | 'header'> & { key?: KeyObject };

/** An EdDSA ID token from `ed25519` with kid `ed-1` and typ `JWT`. `jsonwebtoken` cannot sign EdDSA. */
function edDsaToken({
	claims = {},
	key = ed25519.privateKey,
	header = {},
}: EdDsaTokenOptions = {}) {
	const header64 = encode({ alg: 'EdDSA', kid: 'ed-1', typ: 'JWT', ...header });
	const signingInput = `${header64}.${encode(claimsWith(claims))}`;
	return `${signingInput}.${signBytes(null, Buffer.from(signingInput), key).toString('base64url')}`;
}

/** A token with alg `none` and no signature. */
const unsignedToken = (kid: string) =>
	`${encode({ alg: 'none', typ: 'JWT', kid })}.${encode(BASE_CLAIMS)}.`;

const jwksMetadata = (keys: Jwk[]): TrustedSourceMetadata => ({
	version: 1,
	documents: [{ kind: 'jwks', fetchedAt: '2026-12-16T11:00:00.000Z', url: `${ISSUER}/keys`, keys }],
});

type SourceOverrides = Partial<Omit<TrustedSource, 'config'>> & {
	authentication?: Record<string, unknown>;
	keys?: Jwk[];
	/** The discovery endpoint of the SSO settings. */
	discoveryEndpoint?: string;
};

/** The source that the OIDC settings save writes, with a JWKS of `RSA_JWK`, `EC_JWK` and `ED25519_JWK`. */
function source({
	authentication = {},
	keys = [RSA_JWK, EC_JWK, ED25519_JWK],
	discoveryEndpoint = `${ISSUER}/.well-known/openid-configuration`,
	...rest
}: SourceOverrides = {}): TrustedSource {
	return {
		id: SOURCE_ID,
		name: 'Identity provider',
		type: 'oauth2',
		issuer: ISSUER,
		managedBy: 'admin',
		status: 'healthy',
		lastError: null,
		lastCheckedAt: '2026-12-16T11:00:00.000Z',
		firstAuthenticatedAt: null,
		createdAt: '2026-12-01T10:00:00.000Z',
		updatedAt: '2026-12-16T11:00:00.000Z',
		config: migrateToLatest(
			trustedSourceConfigSchemaFor('admin').parse({
				version: 3,
				authentication: { type: 'oauth2', ...authentication },
				surfaces: { 'sso-login': { audiences: [CLIENT_ID] } },
				'sso-login': {
					oidc: {
						enabled: true,
						discoveryEndpoint,
						clientId: CLIENT_ID,
						clientSecret: CLIENT_SECRET,
					},
				},
			}),
			{ managedBy: 'admin' },
		),
		metadata: jwksMetadata(keys),
		...rest,
	};
}

let store: MockProxy<TrustedSourceDbStore>;
let discovery: MockProxy<TrustedSourceDiscoveryService>;
let verifier: OidcIdTokenVerifier;

const verify = async (token: string, input: Partial<OidcIdTokenInput> = {}) =>
	await verifier.verify({
		source: source(),
		idToken: token,
		clientId: CLIENT_ID,
		clientSecret: CLIENT_SECRET,
		nonce: NONCE,
		...input,
	});

const invalid = (detail: string) => ({ ok: false, reason: 'id-token-invalid', detail });

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	store = mock<TrustedSourceDbStore>();
	discovery = mock<TrustedSourceDiscoveryService>();
	verifier = new OidcIdTokenVerifier(store, discovery);
});

afterEach(() => {
	vi.useRealTimers();
});

describe('OidcIdTokenVerifier', () => {
	describe('signature', () => {
		it.each([
			['RS256', rsa.privateKey, 'rsa-1'],
			['ES256', ec.privateKey, 'ec-1'],
		] as const)(
			'accepts an ID token signed with %s and returns its claims',
			async (alg, key, kid) => {
				const token = idToken({ algorithm: alg, key, header: { kid } });

				expect(await verify(token)).toEqual({
					ok: true,
					claims: {
						iss: ISSUER,
						sub: 'alice',
						aud: CLIENT_ID,
						nonce: NONCE,
						iat: NOW_S,
						exp: NOW_S + 3600,
					},
				});
				expect(discovery.refresh).not.toHaveBeenCalled();
			},
		);

		const HMAC_ALGORITHMS = ['HS256', 'HS384', 'HS512'] as const;

		it.each(HMAC_ALGORITHMS)(
			'accepts an %s ID token signed with the client secret',
			async (algorithm) => {
				const token = idToken({ algorithm, key: CLIENT_SECRET, header: { kid: undefined } });

				expect(await verify(token)).toMatchObject({ ok: true, claims: { sub: 'alice' } });
			},
		);

		it.each(HMAC_ALGORITHMS)(
			'refuses an %s ID token signed with another secret',
			async (algorithm) => {
				const token = idToken({ algorithm, key: 'another-secret', header: { kid: undefined } });

				expect(await verify(token)).toEqual(invalid('invalid signature'));
			},
		);

		it.each(HMAC_ALGORITHMS)(
			'refuses %s when the client secret is empty, also for a token signed with an empty key',
			async (algorithm) => {
				const token = idToken({
					algorithm,
					key: createSecretKey(Buffer.alloc(0)),
					header: { kid: undefined },
				});

				expect(await verify(token, { clientSecret: '' })).toEqual(
					invalid(`${algorithm} needs a client secret`),
				);
			},
		);

		it.each(HMAC_ALGORITHMS)(
			'refuses an %s token that uses the public key of the JWKS as the secret',
			async (algorithm) => {
				const publicPem = rsa.publicKey.export({ type: 'spki', format: 'pem' });
				const token = idToken({ algorithm, key: createSecretKey(Buffer.from(publicPem)) });

				expect(await verify(token)).toEqual(invalid('invalid signature'));
			},
		);

		it.each(HMAC_ALGORITHMS)(
			'does not verify an %s token with an oct key of the JWKS',
			async (algorithm) => {
				const jwksSecret = 'jwks-secret-value';
				const octJwk = JwkSchema.parse({
					kty: 'oct',
					kid: 'oct-1',
					k: Buffer.from(jwksSecret).toString('base64url'),
				});
				const token = idToken({ algorithm, key: jwksSecret, header: { kid: 'oct-1' } });

				expect(await verify(token, { source: source({ keys: [octJwk] }) })).toEqual(
					invalid('invalid signature'),
				);
				expect(discovery.refresh).not.toHaveBeenCalled();
			},
		);

		it('accepts an EdDSA ID token signed with an Ed25519 key, also when the source list does not hold EdDSA', async () => {
			const src = source({ authentication: { algorithms: ['RS256'] } });

			expect(await verify(edDsaToken(), { source: src })).toEqual({
				ok: true,
				claims: {
					iss: ISSUER,
					sub: 'alice',
					aud: CLIENT_ID,
					nonce: NONCE,
					iat: NOW_S,
					exp: NOW_S + 3600,
				},
			});
			expect(discovery.refresh).not.toHaveBeenCalled();
		});

		it('refuses an EdDSA ID token signed with another Ed25519 key', async () => {
			const token = edDsaToken({ key: otherEd25519.privateKey });

			expect(await verify(token)).toEqual(invalid('invalid signature'));
		});

		it('refuses an unsigned token (alg none)', async () => {
			expect(await verify(unsignedToken('rsa-1'))).toEqual(invalid('algorithm is not allowed'));
		});

		it('refuses ES256 when the source allows only RS256', async () => {
			const token = idToken({ algorithm: 'ES256', key: ec.privateKey, header: { kid: 'ec-1' } });
			const src = source({ authentication: { algorithms: ['RS256'] } });

			expect(await verify(token, { source: src })).toEqual(invalid('algorithm is not allowed'));
			expect(discovery.refresh).not.toHaveBeenCalled();
		});

		it('refuses a token signed with another key under a known kid', async () => {
			const token = idToken({ key: otherRsa.privateKey });

			expect(await verify(token)).toEqual(invalid('invalid signature'));
		});

		it('refuses a token that is not a JWT', async () => {
			expect(await verify('not-a-jwt')).toEqual(invalid('token is not a JWT'));
		});
	});

	describe('key selection', () => {
		it('accepts a token without kid when one key of the JWKS fits its algorithm', async () => {
			const token = idToken({ header: { kid: undefined } });

			expect(await verify(token)).toMatchObject({ ok: true });
		});

		it('refuses a token without kid when more than one key fits, without a refresh', async () => {
			const src = source({ keys: [RSA_JWK, OTHER_RSA_JWK] });
			const token = idToken({ header: { kid: undefined } });

			expect(await verify(token, { source: src })).toEqual(
				invalid('token has no kid and more than one key fits'),
			);
			expect(discovery.refresh).not.toHaveBeenCalled();
		});

		it.each([
			['is for encryption', 'RS256', rsa.privateKey, { ...RSA_JWK, use: 'enc' }],
			['is for another algorithm', 'RS256', rsa.privateKey, { ...RSA_JWK, alg: 'RS512' }],
			[
				'is on another curve',
				'ES256',
				ec.privateKey,
				jwkOf(ecP384.publicKey, { kid: 'rsa-1', alg: undefined }),
			],
		] as const)('does not use a key that %s', async (_name, alg, key, jwk) => {
			const src = source({ keys: [jwk] });
			store.getById.mockResolvedValue(src);
			const token = idToken({ algorithm: alg, key });

			expect(await verify(token, { source: src })).toEqual({
				ok: false,
				reason: 'unknown-key',
				detail: 'no JWKS key fits the token',
			});
		});

		it('accepts an EdDSA token with an Ed25519 key without alg and use', async () => {
			const src = source({ keys: [jwkOf(ed25519.publicKey, { kid: 'ed-1', use: undefined })] });

			expect(await verify(edDsaToken(), { source: src })).toMatchObject({ ok: true });
		});

		it.each([
			['is of another kty', jwkOf(ec.publicKey, { kid: 'ed-1' })],
			['is on another curve', jwkOf(ed448.publicKey, { kid: 'ed-1' })],
			['is for another algorithm', { ...ED25519_JWK, alg: 'ES256' }],
			['is for encryption', { ...ED25519_JWK, use: 'enc' }],
		])('does not use a key that %s for an EdDSA token', async (_name, jwk) => {
			const src = source({ keys: [jwk] });
			store.getById.mockResolvedValue(src);

			expect(await verify(edDsaToken(), { source: src })).toEqual({
				ok: false,
				reason: 'unknown-key',
				detail: 'no JWKS key fits the token',
			});
		});
	});

	describe('key rotation', () => {
		const rotated = idToken({ key: otherRsa.privateKey, header: { kid: 'rsa-2' } });

		it('refreshes the JWKS once for an unknown kid and accepts the token with the new key', async () => {
			store.getById.mockResolvedValue(source({ keys: [RSA_JWK, OTHER_RSA_JWK] }));

			expect(await verify(rotated)).toMatchObject({ ok: true, claims: { sub: 'alice' } });
			expect(discovery.refresh).toHaveBeenCalledTimes(1);
			expect(discovery.refresh).toHaveBeenCalledWith(SOURCE_ID);
		});

		it('returns unknown-key after one refresh that finds no new key', async () => {
			store.getById.mockResolvedValue(source());

			expect(await verify(rotated)).toEqual({
				ok: false,
				reason: 'unknown-key',
				detail: 'no JWKS key fits the token',
			});
			expect(discovery.refresh).toHaveBeenCalledTimes(1);
		});

		it('refreshes for a token without kid when no key fits its algorithm', async () => {
			store.getById.mockResolvedValue(source({ keys: [EC_JWK, RSA_JWK] }));
			const token = idToken({ header: { kid: undefined } });

			expect(await verify(token, { source: source({ keys: [EC_JWK] }) })).toMatchObject({
				ok: true,
			});
			expect(discovery.refresh).toHaveBeenCalledTimes(1);
		});

		it('returns unknown-key when the refresh fails and the source keeps its old keys', async () => {
			store.getById.mockResolvedValue(source({ status: 'error' }));

			expect(await verify(rotated)).toEqual({
				ok: false,
				reason: 'unknown-key',
				detail: 'no JWKS key fits the token',
			});
		});

		it('returns source-not-found when the source is gone after the refresh', async () => {
			store.getById.mockResolvedValue(undefined);

			expect(await verify(rotated)).toEqual({
				ok: false,
				reason: 'source-not-found',
				detail: 'source not found after the JWKS refresh',
			});
		});

		it('returns unknown-key when the refresh fails', async () => {
			discovery.refresh.mockRejectedValue(new Error('cache unavailable'));

			expect(await verify(rotated)).toEqual({
				ok: false,
				reason: 'unknown-key',
				detail: 'JWKS refresh failed: cache unavailable',
			});
			expect(store.getById).not.toHaveBeenCalled();
		});

		it.each([
			[
				'typ is not JWT',
				idToken({ header: { kid: 'rsa-2', typ: 'at+jwt' } }),
				'typ is not allowed',
			],
			['the algorithm is not allowed', unsignedToken('rsa-2'), 'algorithm is not allowed'],
			[
				'the token is HS384',
				idToken({ algorithm: 'HS384', key: 'another-secret', header: { kid: 'rsa-2' } }),
				'invalid signature',
			],
		])('does not refresh for an unknown kid when %s', async (_name, token, detail) => {
			expect(await verify(token)).toEqual(invalid(detail));
			expect(discovery.refresh).not.toHaveBeenCalled();
		});

		describe('cooldown', () => {
			beforeEach(() => {
				store.getById.mockResolvedValue(source());
			});

			it('does not refresh again for the same source within the cooldown', async () => {
				await verify(rotated);
				vi.setSystemTime(NOW.getTime() + JWKS_REFRESH_COOLDOWN_MS - 1000);

				expect(await verify(rotated)).toEqual({
					ok: false,
					reason: 'unknown-key',
					detail: 'JWKS refresh is on cooldown',
				});
				expect(discovery.refresh).toHaveBeenCalledTimes(1);
			});

			it('refreshes again after the cooldown', async () => {
				await verify(rotated);
				vi.setSystemTime(NOW.getTime() + JWKS_REFRESH_COOLDOWN_MS);
				store.getById.mockResolvedValue(source({ keys: [RSA_JWK, OTHER_RSA_JWK] }));

				expect(await verify(rotated)).toMatchObject({ ok: true });
				expect(discovery.refresh).toHaveBeenCalledTimes(2);
			});

			it('starts the cooldown when the refresh fails', async () => {
				discovery.refresh.mockRejectedValueOnce(new Error('provider unavailable'));
				await verify(rotated);

				expect(await verify(rotated)).toMatchObject({
					ok: false,
					reason: 'unknown-key',
					detail: 'JWKS refresh is on cooldown',
				});
				expect(discovery.refresh).toHaveBeenCalledTimes(1);
			});

			it('holds the cooldown per source', async () => {
				await verify(rotated);
				const other = source({ id: 'source-2' });

				await verify(rotated, { source: other });

				expect(discovery.refresh).toHaveBeenCalledTimes(2);
				expect(discovery.refresh).toHaveBeenLastCalledWith('source-2');
			});

			it('still accepts a token with a known kid within the cooldown', async () => {
				await verify(rotated);

				expect(await verify(idToken())).toMatchObject({ ok: true });
			});
		});
	});

	describe('source', () => {
		it.each(['unchecked', 'error'] as const)(
			'accepts a token with the stored keys of a source with status %s',
			async (status) => {
				expect(await verify(idToken(), { source: source({ status }) })).toMatchObject({
					ok: true,
				});
			},
		);

		const withoutJwks: TrustedSourceMetadata = {
			version: 1,
			documents: [
				{
					kind: 'openid-configuration',
					fetchedAt: '2026-12-16T11:00:00.000Z',
					document: { issuer: ISSUER },
				},
			],
		};

		it.each([
			['no metadata', null],
			['metadata without a JWKS', withoutJwks],
		])('returns metadata-unusable for a source with %s', async (_name, metadata) => {
			const src = source({ metadata });

			expect(await verify(idToken(), { source: src })).toEqual({
				ok: false,
				reason: 'metadata-unusable',
				detail: 'JWKS document not found',
			});
		});

		it('returns metadata-unusable for a source of the SAML type', async () => {
			const src = source({ type: 'saml', authentication: { type: 'saml' } });

			expect(await verify(idToken(), { source: src })).toEqual({
				ok: false,
				reason: 'metadata-unusable',
				detail: 'not an OAuth2 trusted source',
			});
		});
	});

	describe('claims', () => {
		it.each([
			['iss of another issuer', { iss: 'https://other.example' }, 'iss is not the source issuer'],
			['aud without the client', { aud: 'other-client' }, 'aud does not contain the client ID'],
			[
				'more than one aud and no azp',
				{ aud: [CLIENT_ID, 'other-client'] },
				'azp is required when aud has more than one entry',
			],
			['azp of another client', { azp: 'other-client' }, 'azp is not the client ID'],
			['another nonce', { nonce: 'n8n_nonce:other' }, 'nonce does not match'],
			['no nonce', { nonce: undefined }, 'nonce does not match'],
			['no exp', { exp: undefined }, 'exp and iat are required'],
			['no iat', { iat: undefined }, 'exp and iat are required'],
			['exp 61 s in the past', { iat: NOW_S - 3600, exp: NOW_S - 61 }, 'jwt expired'],
			['iat 61 s in the future', { iat: NOW_S + 61, exp: NOW_S + 3661 }, 'iat is in the future'],
		])('refuses a token with %s', async (_name, claims, detail) => {
			expect(await verify(idToken({ claims }))).toEqual(invalid(detail));
		});

		it.each([
			['more than one aud and azp of the client', { aud: [CLIENT_ID, 'other'], azp: CLIENT_ID }],
			['an aud array that also holds a non-string', { aud: [CLIENT_ID, 42] }],
			['exp 59 s in the past, within the clock skew', { iat: NOW_S - 3600, exp: NOW_S - 59 }],
			['iat 60 s in the future, within the clock skew', { iat: NOW_S + 60, exp: NOW_S + 3660 }],
		])('accepts a token with %s', async (_name, claims) => {
			expect(await verify(idToken({ claims }))).toMatchObject({ ok: true });
		});

		it('accepts a token that lives longer than 86400 s', async () => {
			const token = idToken({ claims: { exp: NOW_S + 86400 + 3600 } });

			expect(await verify(token)).toMatchObject({ ok: true });
		});

		it('accepts a token that lives longer than the source maximum', async () => {
			const src = source({ authentication: { maxTokenLifetimeSeconds: 3600 } });
			const token = idToken({ claims: { exp: NOW_S + 3601 } });

			expect(await verify(token, { source: src })).toMatchObject({ ok: true });
		});

		it.each([
			['exp 61 s in the past', { iat: NOW_S - 3600, exp: NOW_S - 61 }, 'jwt expired'],
			['nbf 61 s in the future', { nbf: NOW_S + 61 }, 'jwt not active'],
		])('refuses an EdDSA token with %s', async (_name, claims, detail) => {
			expect(await verify(edDsaToken({ claims }))).toEqual(invalid(detail));
		});

		it.each([
			['exp 59 s in the past, within the clock skew', { iat: NOW_S - 3600, exp: NOW_S - 59 }],
			['nbf 60 s in the future, within the clock skew', { nbf: NOW_S + 60 }],
		])('accepts an EdDSA token with %s', async (_name, claims) => {
			expect(await verify(edDsaToken({ claims }))).toMatchObject({ ok: true });
		});
	});

	describe('multi-tenant Entra ID issuer', () => {
		const ENTRA_ENDPOINT = 'https://login.microsoftonline.com/common/v2.0';
		const ENTRA_ISSUER = 'https://login.microsoftonline.com/{tenantid}/v2.0';
		const TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';
		const tenantIssuer = (tid: string) => `https://login.microsoftonline.com/${tid}/v2.0`;
		const entraSource = () => source({ issuer: ENTRA_ISSUER, discoveryEndpoint: ENTRA_ENDPOINT });
		const entraToken = (claims: Record<string, unknown> = {}) =>
			idToken({ claims: { iss: tenantIssuer(TENANT_ID), tid: TENANT_ID, ...claims } });

		it.each([
			[
				'v2.0',
				ENTRA_ENDPOINT,
				ENTRA_ISSUER,
				'https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0',
			],
			[
				'v1',
				'https://login.microsoftonline.com/common',
				'https://sts.windows.net/{tenantid}/',
				'https://sts.windows.net/9188040d-6c67-4c5b-b112-36a304b66dad/',
			],
		])(
			'accepts a token of the %s endpoint when iss is the source issuer with the tid of the token',
			async (_name, discoveryEndpoint, issuer, iss) => {
				const token = idToken({ claims: { iss, tid: TENANT_ID } });

				expect(
					await verify(token, { source: source({ issuer, discoveryEndpoint }) }),
				).toMatchObject({ ok: true, claims: { iss, tid: TENANT_ID } });
			},
		);

		const noTid = invalid('tid must be a non-empty string for a multi-tenant Entra ID issuer');

		it.each([
			['no tid', { tid: undefined }, noTid],
			['a tid that is not a string', { tid: 42 }, noTid],
			['an empty tid', { tid: '' }, noTid],
			['a tid of another tenant', { tid: 'other-tenant' }, invalid('iss is not the source issuer')],
			[
				'iss with the text {tenantid}',
				{ iss: ENTRA_ISSUER },
				invalid('iss is not the source issuer'),
			],
			[
				'a tid with a $ character and iss with the text {tenantid}',
				{ tid: '$&', iss: ENTRA_ISSUER },
				invalid('iss is not the source issuer'),
			],
		])('refuses a token with %s', async (_name, claims, expected) => {
			expect(await verify(entraToken(claims), { source: entraSource() })).toEqual(expected);
		});

		// openid-client applies the Entra ID rule by the discovery endpoint, not by the issuer.
		it.each([
			['on another host', 'https://idp.example/common/v2.0'],
			[
				'on a host that starts with the Entra ID host',
				'https://login.microsoftonline.com.idp.example/common/v2.0',
			],
			[
				'a well-known URL, which openid-client reads with no Entra ID rule',
				'https://login.microsoftonline.com/common/v2.0/.well-known/openid-configuration',
			],
		])(
			'needs an exact iss for an issuer with {tenantid} when the discovery endpoint is %s',
			async (_name, discoveryEndpoint) => {
				const src = source({ issuer: ENTRA_ISSUER, discoveryEndpoint });

				expect(await verify(entraToken(), { source: src })).toEqual(
					invalid('iss is not the source issuer'),
				);
				expect(
					await verify(idToken({ claims: { iss: ENTRA_ISSUER, tid: TENANT_ID } }), {
						source: src,
					}),
				).toMatchObject({ ok: true });
			},
		);

		it('needs an exact iss for a single-tenant Entra ID issuer', async () => {
			const src = source({ issuer: tenantIssuer(TENANT_ID) });
			const token = idToken({ claims: { iss: tenantIssuer('other-tenant'), tid: 'other-tenant' } });

			expect(await verify(token, { source: src })).toEqual(invalid('iss is not the source issuer'));
		});
	});

	describe('typ header', () => {
		it.each([
			['no typ', undefined],
			['JWT', 'JWT'],
			['jwt', 'jwt'],
			['application/jwt', 'application/jwt'],
		])('accepts a token with %s', async (_name, typ) => {
			expect(await verify(idToken({ header: { typ } }))).toMatchObject({ ok: true });
		});

		it.each(['at+jwt', 'application/at+jwt'])('refuses a token with typ %s', async (typ) => {
			expect(await verify(idToken({ header: { typ } }))).toEqual(invalid('typ is not allowed'));
		});
	});
});
