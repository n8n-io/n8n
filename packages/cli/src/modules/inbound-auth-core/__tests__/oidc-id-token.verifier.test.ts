import {
	JwkSchema,
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type Jwk,
	type TrustedSource,
	type TrustedSourceMetadata,
} from '@n8n/inbound-auth';
import { sign, type Algorithm, type JwtHeader } from 'jsonwebtoken';
import { createSecretKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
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

const jwkOf = (publicKey: KeyObject, fields: Record<string, unknown>): Jwk =>
	JwkSchema.parse({ ...publicKey.export({ format: 'jwk' }), use: 'sig', ...fields });

const RSA_JWK = jwkOf(rsa.publicKey, { kid: 'rsa-1', alg: 'RS256' });
const OTHER_RSA_JWK = jwkOf(otherRsa.publicKey, { kid: 'rsa-2', alg: 'RS256' });
const EC_JWK = jwkOf(ec.publicKey, { kid: 'ec-1', alg: 'ES256' });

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

const jwksMetadata = (keys: Jwk[]): TrustedSourceMetadata => ({
	version: 1,
	documents: [{ kind: 'jwks', fetchedAt: '2026-12-16T11:00:00.000Z', url: `${ISSUER}/keys`, keys }],
});

type SourceOverrides = Partial<Omit<TrustedSource, 'config'>> & {
	authentication?: Record<string, unknown>;
	keys?: Jwk[];
};

/** The source that the OIDC settings save writes, with a JWKS of `RSA_JWK` and `EC_JWK`. */
function source({
	authentication = {},
	keys = [RSA_JWK, EC_JWK],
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
						discoveryEndpoint: `${ISSUER}/.well-known/openid-configuration`,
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

		it('accepts an HS256 ID token signed with the client secret', async () => {
			const token = idToken({ algorithm: 'HS256', key: CLIENT_SECRET, header: { kid: undefined } });

			expect(await verify(token)).toMatchObject({ ok: true, claims: { sub: 'alice' } });
		});

		it('refuses an HS256 ID token signed with another secret', async () => {
			const token = idToken({
				algorithm: 'HS256',
				key: 'another-secret',
				header: { kid: undefined },
			});

			expect(await verify(token)).toEqual(invalid('invalid signature'));
		});

		it('refuses HS256 when the client secret is empty, also for a token signed with an empty key', async () => {
			const token = idToken({
				algorithm: 'HS256',
				key: createSecretKey(Buffer.alloc(0)),
				header: { kid: undefined },
			});

			expect(await verify(token, { clientSecret: '' })).toEqual(
				invalid('HS256 needs a client secret'),
			);
		});

		it('refuses an HS256 token that uses the public key of the JWKS as the secret', async () => {
			const publicPem = rsa.publicKey.export({ type: 'spki', format: 'pem' });
			const token = idToken({ algorithm: 'HS256', key: createSecretKey(Buffer.from(publicPem)) });

			expect(await verify(token)).toEqual(invalid('invalid signature'));
		});

		it('refuses an unsigned token (alg none)', async () => {
			const encode = (part: unknown) => Buffer.from(JSON.stringify(part)).toString('base64url');
			const token = `${encode({ alg: 'none', typ: 'JWT', kid: 'rsa-1' })}.${encode(BASE_CLAIMS)}.`;

			expect(await verify(token)).toEqual(invalid('algorithm is not allowed'));
		});

		it.each([
			['ES256 when the source allows only RS256', 'ES256', ec.privateKey, 'ec-1', ['RS256']],
			['HS384', 'HS384', CLIENT_SECRET, undefined, undefined],
			['HS512', 'HS512', CLIENT_SECRET, undefined, undefined],
		] as const)('refuses %s', async (_name, alg, key, kid, algorithms) => {
			const token = idToken({ algorithm: alg, key, header: { kid } });
			const src = source({ authentication: algorithms ? { algorithms: [...algorithms] } : {} });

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

		it('returns not-healthy when the source is not healthy after the refresh', async () => {
			store.getById.mockResolvedValue(source({ keys: [RSA_JWK, OTHER_RSA_JWK], status: 'error' }));

			expect(await verify(rotated)).toEqual({
				ok: false,
				reason: 'not-healthy',
				detail: 'source status is error',
			});
		});

		it('returns not-healthy when the source is gone after the refresh', async () => {
			store.getById.mockResolvedValue(undefined);

			expect(await verify(rotated)).toEqual({
				ok: false,
				reason: 'not-healthy',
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
			['typ is not JWT', { header: { kid: 'rsa-2', typ: 'at+jwt' } }, 'typ is not allowed'],
			[
				'the algorithm is not allowed',
				{ algorithm: 'HS384', key: CLIENT_SECRET, header: { kid: 'rsa-2' } },
				'algorithm is not allowed',
			],
		] as const)(
			'does not refresh for an unknown kid when %s',
			async (_name, options: TokenOptions, detail) => {
				expect(await verify(idToken(options))).toEqual(invalid(detail));
				expect(discovery.refresh).not.toHaveBeenCalled();
			},
		);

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
			'returns not-healthy for a source with status %s',
			async (status) => {
				expect(await verify(idToken(), { source: source({ status }) })).toEqual({
					ok: false,
					reason: 'not-healthy',
					detail: `source status is ${status}`,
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

		it('refuses a token that lives longer than the source maximum', async () => {
			const src = source({ authentication: { maxTokenLifetimeSeconds: 3600 } });
			const token = idToken({ claims: { exp: NOW_S + 3601 } });

			expect(await verify(token, { source: src })).toEqual(
				invalid('lifetime 3601s exceeds the source maximum of 3600s'),
			);
		});

		it('accepts a token that lives exactly the source maximum', async () => {
			const src = source({ authentication: { maxTokenLifetimeSeconds: 3600 } });

			expect(await verify(idToken(), { source: src })).toMatchObject({ ok: true });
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
