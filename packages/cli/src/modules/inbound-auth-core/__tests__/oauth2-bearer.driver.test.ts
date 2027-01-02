import type { Logger } from '@n8n/backend-common';
import {
	JwkSchema,
	migrateToLatest,
	trustedSourceConfigSchemaFor,
	type Extracted,
	type Jwk,
	type LocalAuthorizationServer,
	type Result,
	type SurfaceId,
	type TrustedSource,
	type TrustedSourceStore,
} from '@n8n/inbound-auth';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { CryptoKey, JWTHeaderParameters, JWTPayload } from 'jose';
import { mock, type MockProxy } from 'vitest-mock-extended';

import { Oauth2BearerDriver } from '../oauth2-bearer.driver';

const ISSUER = 'https://idp.example';
const RESOURCE = 'https://n8n.example/mcp';
const SURFACE: SurfaceId = 'instance-mcp';
const HEADER: JWTHeaderParameters = { alg: 'ES256', kid: 'k1', typ: 'at+jwt' };

let privateKey: CryptoKey;
let otherPrivateKey: CryptoKey;
let jwk: Jwk;

const now = () => Math.floor(Date.now() / 1000);

/** Signs `iss`, `sub`, `aud`, `iat` and `exp` defaults merged with `claims`; `undefined` removes a claim. */
async function sign(claims: JWTPayload = {}, header = HEADER, key = privateKey) {
	const iat = now();
	const merged: JWTPayload = {
		iss: ISSUER,
		sub: 'alice',
		aud: RESOURCE,
		iat,
		exp: iat + 3600,
		...claims,
	};
	const payload = Object.fromEntries(
		Object.entries(merged).filter(([, value]) => value !== undefined),
	);
	return await new SignJWT(payload).setProtectedHeader(header).sign(key);
}

type SourceOverrides = Partial<Omit<TrustedSource, 'config'>> & {
	authentication?: Record<string, unknown>;
	surfaces?: Partial<
		Record<
			SurfaceId,
			{ audiences?: string[]; missingTokenType?: 'reject' | 'accept-unless-id-token' }
		>
	>;
};

let counter = 0;

function source(overrides: SourceOverrides = {}): TrustedSource {
	const { authentication = {}, surfaces = { [SURFACE]: {} }, ...rest } = overrides;
	counter += 1;
	return {
		id: `source-${counter}`,
		name: `Source ${counter}`,
		type: 'oauth2',
		issuer: ISSUER,
		managedBy: 'admin',
		status: 'healthy',
		lastError: null,
		lastCheckedAt: '2026-10-01T12:00:00.000Z',
		firstAuthenticatedAt: null,
		createdAt: '2026-09-30T10:00:00.000Z',
		updatedAt: '2026-10-01T12:00:00.000Z',
		config: migrateToLatest(
			trustedSourceConfigSchemaFor(rest.managedBy ?? 'admin').parse({
				version: 1,
				authentication: { type: 'oauth2', ...authentication },
				surfaces,
			}),
			{ managedBy: rest.managedBy ?? 'admin' },
		),
		metadata: {
			version: 1,
			documents: [
				{
					kind: 'jwks',
					fetchedAt: '2026-10-01T12:00:00.000Z',
					url: `${ISSUER}/keys`,
					keys: [jwk],
				},
			],
		},
		...rest,
	};
}

const extracted = (token: string): Extracted => ({
	surface: SURFACE,
	resource: { url: RESOURCE, acceptedAudiences: [RESOURCE] },
	request: {
		method: 'POST',
		url: '/mcp',
		headers: { authorization: 'Bearer x' },
		ip: '203.0.113.7',
	},
	receivedAt: new Date(),
	credential: { kind: 'bearer', token },
});

function ok<T>(result: Result<T>): T {
	if (!result.ok) throw new Error(`expected ok, got ${result.reason}: ${result.detail ?? ''}`);
	return result.value;
}

let store: MockProxy<TrustedSourceStore>;
let localServer: MockProxy<LocalAuthorizationServer>;
let driver: Oauth2BearerDriver;

beforeAll(async () => {
	const pair = await generateKeyPair('ES256');
	privateKey = pair.privateKey;
	jwk = JwkSchema.parse({
		...(await exportJWK(pair.publicKey)),
		kid: 'k1',
		alg: 'ES256',
		use: 'sig',
	});
	otherPrivateKey = (await generateKeyPair('ES256')).privateKey;
});

beforeEach(() => {
	store = mock<TrustedSourceStore>();
	localServer = mock<LocalAuthorizationServer>();
	localServer.isAccessTokenActive.mockResolvedValue(true);
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	driver = new Oauth2BearerDriver(store, localServer, logger);
});

describe('Oauth2BearerDriver', () => {
	it('declares the bearer kind and the oauth2 source type', () => {
		expect(driver.credentialKind).toBe('bearer');
		expect(driver.sourceTypes).toEqual(['oauth2']);
	});

	describe('selectSource', () => {
		it('looks the source up by the token issuer', async () => {
			const src = source();
			store.getByIssuer.mockResolvedValue(src);

			const selected = await driver.selectSource(extracted(await sign()));

			expect(selected).toBe(src);
			expect(store.getByIssuer).toHaveBeenCalledWith(ISSUER);
		});

		it('returns undefined for a bearer that is not a JWT without reading the store', async () => {
			expect(await driver.selectSource(extracted('not-a-jwt'))).toBeUndefined();
			expect(store.getByIssuer).not.toHaveBeenCalled();
		});

		it('returns undefined for a JWT without iss without reading the store', async () => {
			const token = await sign({ iss: undefined });

			expect(await driver.selectSource(extracted(token))).toBeUndefined();
			expect(store.getByIssuer).not.toHaveBeenCalled();
		});

		it.each([
			['a number', 42],
			['an object', { url: ISSUER }],
		])('returns undefined for an iss that is %s without reading the store', async (_name, iss) => {
			const token = await sign({ iss: iss as never });

			expect(await driver.selectSource(extracted(token))).toBeUndefined();
			expect(store.getByIssuer).not.toHaveBeenCalled();
		});
	});

	describe('verify', () => {
		const verify = async (token: string, src = source()) =>
			await driver.verify(extracted(token), src);

		it('accepts a valid access token and strips the credential and the headers', async () => {
			const src = source();
			const iat = now();
			const exp = iat + 3600;

			const value = ok(await verify(await sign({ iat, exp }), src));

			expect(value.source).toBe(src);
			expect(value.credentialKind).toBe('bearer');
			expect(value.claims.sub).toBe('alice');
			expect(value.expiresAt).toEqual(new Date(exp * 1000));
			expect(value).not.toHaveProperty('credential');
			expect(value.request).not.toHaveProperty('headers');
			expect(value.request).toMatchObject({ method: 'POST', url: '/mcp', ip: '203.0.113.7' });
		});

		describe('typ header', () => {
			it('accepts the application/ prefixed access token type', async () => {
				const token = await sign({}, { ...HEADER, typ: 'application/at+jwt' });

				expect(await verify(token)).toMatchObject({ ok: true });
			});

			it.each([
				['typ JWT', { ...HEADER, typ: 'JWT' }, 'typ is not allowed'],
				['no typ', { alg: 'ES256', kid: 'k1' }, 'token has no typ header'],
			])('rejects a token with %s as not an access token', async (_name, header, detail) => {
				const token = await sign({}, header);

				expect(await verify(token)).toEqual({ ok: false, reason: 'not-an-access-token', detail });
			});

			it('accepts an allowed typ other than at+jwt when the token carries nonce', async () => {
				const src = source({ authentication: { allowedTokenTypes: ['JWT'] } });
				const token = await sign({ nonce: 'n-1' }, { ...HEADER, typ: 'JWT' });

				expect(await verify(token, src)).toMatchObject({ ok: true });
			});

			it('rejects a token with no typ when the source snapshot has no missingTokenType', async () => {
				const src = source();
				if (src.config.authentication.type !== 'oauth2') throw new Error('Not an OAuth2 source');
				const { missingTokenType: _missingTokenType, ...authentication } =
					src.config.authentication;
				const snapshot = { ...src, config: { ...src.config, authentication } } as TrustedSource;
				const token = await sign({}, { alg: 'ES256', kid: 'k1' });

				expect(await verify(token, snapshot)).toEqual({
					ok: false,
					reason: 'not-an-access-token',
					detail: 'token has no typ header',
				});
			});

			describe('when the source accepts a missing typ', () => {
				const NO_TYP: JWTHeaderParameters = { alg: 'ES256', kid: 'k1' };
				const optedIn = (authentication: Record<string, unknown> = {}) =>
					source({
						authentication: { missingTokenType: 'accept-unless-id-token', ...authentication },
					});

				it('accepts a token with no typ', async () => {
					const token = await sign({}, NO_TYP);

					expect(await verify(token, optedIn())).toMatchObject({ ok: true });
				});

				it.each([
					['typ JWT', { ...HEADER, typ: 'JWT' }],
					['an empty typ', { ...HEADER, typ: '' }],
					['a null typ', { ...HEADER, typ: null as never }],
				])('rejects a token with %s as not an access token', async (_name, header) => {
					const token = await sign({}, header);

					expect(await verify(token, optedIn())).toEqual({
						ok: false,
						reason: 'not-an-access-token',
						detail: 'typ is not allowed',
					});
				});

				it.each([
					['nonce', 'token carries the nonce claim'],
					['at_hash', 'token carries the at_hash claim'],
					['c_hash', 'token carries the c_hash claim'],
					['s_hash', 'token carries the s_hash claim'],
					['events', 'token carries the events claim'],
				])('rejects a token with no typ that carries the %s claim', async (claim, detail) => {
					const token = await sign({ [claim]: 'value' }, NO_TYP);

					expect(await verify(token, optedIn())).toEqual({
						ok: false,
						reason: 'not-an-access-token',
						detail,
					});
				});

				it('rejects a token with no typ that carries a claim with a null value', async () => {
					const token = await sign({ nonce: null }, NO_TYP);

					expect(await verify(token, optedIn())).toEqual({
						ok: false,
						reason: 'not-an-access-token',
						detail: 'token carries the nonce claim',
					});
				});

				it.each([
					['at+jwt', {}],
					['application/at+jwt', {}],
					['JWT', { allowedTokenTypes: ['JWT'] }],
				])('accepts a token typed %s that carries nonce', async (typ, authentication) => {
					const token = await sign({ nonce: 'n-1' }, { ...HEADER, typ });

					expect(await verify(token, optedIn(authentication))).toMatchObject({ ok: true });
				});

				it('rejects a token with no typ that has the client ID among its audiences', async () => {
					const src = optedIn({ client: { kind: 'registered', clientId: 'login-client' } });
					const token = await sign({ aud: [RESOURCE, 'login-client'] }, NO_TYP);

					expect(await verify(token, src)).toEqual({
						ok: false,
						reason: 'not-an-access-token',
						detail: 'token has a client ID of the source as its audience',
					});
				});
			});

			describe('when the surface has its own rule for a missing typ', () => {
				const NO_TYP: JWTHeaderParameters = { alg: 'ES256', kid: 'k1' };

				it('accepts a token with no typ on a surface that accepts it', async () => {
					const src = source({
						surfaces: { [SURFACE]: { missingTokenType: 'accept-unless-id-token' } },
					});

					expect(await verify(await sign({}, NO_TYP), src)).toMatchObject({ ok: true });
				});

				it('rejects a token with no typ on a surface that rejects it', async () => {
					const src = source({
						authentication: { missingTokenType: 'accept-unless-id-token' },
						surfaces: { [SURFACE]: { missingTokenType: 'reject' } },
					});

					expect(await verify(await sign({}, NO_TYP), src)).toEqual({
						ok: false,
						reason: 'not-an-access-token',
						detail: 'token has no typ header',
					});
				});
			});
		});

		describe('signature and key selection', () => {
			it('rejects a token signed with another key', async () => {
				const token = await sign({}, HEADER, otherPrivateKey);

				expect(await verify(token)).toMatchObject({ ok: false, reason: 'signature-invalid' });
			});

			it('rejects an unknown kid', async () => {
				const token = await sign({}, { ...HEADER, kid: 'k2' });

				expect(await verify(token)).toMatchObject({ ok: false, reason: 'signature-invalid' });
			});

			it('rejects an unsigned token (alg none)', async () => {
				const encode = (part: unknown) => Buffer.from(JSON.stringify(part)).toString('base64url');
				const iat = now();
				const token = `${encode({ alg: 'none', typ: 'at+jwt' })}.${encode({
					iss: ISSUER,
					sub: 'alice',
					aud: RESOURCE,
					iat,
					exp: iat + 3600,
				})}.`;

				expect(await verify(token)).toMatchObject({ ok: false, reason: 'signature-invalid' });
			});

			it('rejects a token with a symmetric algorithm', async () => {
				const iat = now();
				const token = await new SignJWT({
					iss: ISSUER,
					sub: 'alice',
					aud: RESOURCE,
					iat,
					exp: iat + 3600,
				})
					.setProtectedHeader({ alg: 'HS256', kid: 'k1', typ: 'at+jwt' })
					.sign(new Uint8Array(32));

				expect(await verify(token)).toMatchObject({ ok: false, reason: 'signature-invalid' });
			});

			it('rejects an algorithm the source does not allow', async () => {
				const src = source({ authentication: { algorithms: ['RS256'] } });

				expect(await verify(await sign(), src)).toMatchObject({
					ok: false,
					reason: 'signature-invalid',
				});
			});
		});

		describe('time claims', () => {
			it.each([
				['exp in the past', { iat: now() - 7200, exp: now() - 3600 }],
				['missing exp', { exp: undefined }],
				['missing iat', { iat: undefined }],
				['nbf 10 minutes ahead', { nbf: now() + 600 }],
				['iat 10 minutes ahead', { iat: now() + 600, exp: now() + 4200 }],
			])('rejects a token with %s as expired', async (_name, claims) => {
				expect(await verify(await sign(claims))).toMatchObject({ ok: false, reason: 'expired' });
			});

			it('tolerates an iat within the default clock skew', async () => {
				const iat = now() + 30;

				expect(await verify(await sign({ iat, exp: iat + 3600 }))).toMatchObject({ ok: true });
			});

			it('rejects a lifetime above the source maximum with a detail', async () => {
				const src = source({ authentication: { maxTokenLifetimeSeconds: 3600 } });
				const iat = now();

				expect(await verify(await sign({ iat, exp: iat + 7200 }), src)).toMatchObject({
					ok: false,
					reason: 'expired',
					detail: expect.any(String),
				});
			});
		});

		describe('audience', () => {
			it.each<{
				name: string;
				aud?: unknown;
				surfaceAudiences?: string[];
				expected: 'ok' | 'audience-mismatch';
			}>([
				{ name: 'a string equal to the resource URL', aud: RESOURCE, expected: 'ok' },
				{ name: 'an array containing the resource URL', aud: ['other', RESOURCE], expected: 'ok' },
				{
					name: 'the surface audience of the source',
					aud: 'api://n8n',
					surfaceAudiences: ['api://n8n'],
					expected: 'ok',
				},
				{
					name: 'the resource URL when the source lists other audiences',
					aud: RESOURCE,
					surfaceAudiences: ['api://n8n'],
					expected: 'audience-mismatch',
				},
				{ name: 'an unrelated audience', aud: 'other', expected: 'audience-mismatch' },
				{ name: 'no aud', aud: undefined, expected: 'audience-mismatch' },
				{ name: 'a number', aud: 42, expected: 'audience-mismatch' },
				{ name: 'an object', aud: { url: RESOURCE }, expected: 'audience-mismatch' },
				{
					name: 'an array with a non-string element and the resource URL',
					aud: [42, RESOURCE],
					expected: 'ok',
				},
			])('$name -> $expected', async ({ aud, surfaceAudiences, expected }) => {
				const src = source({ surfaces: { [SURFACE]: { audiences: surfaceAudiences } } });

				const result = await verify(await sign({ aud: aud as never }), src);

				if (expected === 'ok') expect(result).toMatchObject({ ok: true });
				else expect(result).toMatchObject({ ok: false, reason: expected });
			});
		});

		it('rejects a source without a JWKS document as unusable', async () => {
			const src = source({ metadata: null });

			expect(await verify(await sign(), src)).toMatchObject({
				ok: false,
				reason: 'source-unusable',
			});
		});

		it('rejects a source of the SAML type with the same issuer as unusable', async () => {
			const oauth2 = source();
			const saml: TrustedSource = {
				...oauth2,
				type: 'saml',
				config: { ...oauth2.config, authentication: { type: 'saml' } },
			};

			expect(await verify(await sign(), saml)).toEqual({
				ok: false,
				reason: 'source-unusable',
				detail: 'Not an OAuth2 trusted source',
			});
		});
	});

	describe('revocation at the local server', () => {
		const localSource = () =>
			source({ managedBy: 'system', authentication: { keys: { kind: 'local-keystore' } } });

		it('refuses a token the local server no longer honours', async () => {
			localServer.isAccessTokenActive.mockResolvedValue(false);
			const token = await sign();

			expect(await driver.verify(extracted(token), localSource())).toEqual({
				ok: false,
				reason: 'revoked',
			});
			expect(localServer.isAccessTokenActive).toHaveBeenCalledWith(token);
		});

		it('accepts a token the local server still honours', async () => {
			expect(await driver.verify(extracted(await sign()), localSource())).toMatchObject({
				ok: true,
			});
		});

		it('never consults the local server for a remote source', async () => {
			expect(await driver.verify(extracted(await sign()), source())).toMatchObject({ ok: true });

			expect(localServer.isAccessTokenActive).not.toHaveBeenCalled();
		});
	});

	describe('advertise', () => {
		it('lists only oauth2 issuers and challenges with the protected resource metadata URL', () => {
			const oauth2Source = source();
			const samlSource: TrustedSource = {
				...oauth2Source,
				id: 's2',
				type: 'saml' as never,
				issuer: 'https://saml.example',
			};

			const advertised = driver.advertise(
				{ surface: SURFACE, resource: { url: RESOURCE, acceptedAudiences: [RESOURCE] } },
				[oauth2Source, samlSource],
			);

			expect(advertised.authorizationServers).toEqual([ISSUER]);
			expect(advertised.challenge).toBe(
				'Bearer resource_metadata="https://n8n.example/.well-known/oauth-protected-resource/mcp"',
			);
		});

		it('keeps the query that selects among resources sharing a path', () => {
			const url = 'https://n8n.example/webhook/orders?method=POST';
			const advertised = driver.advertise(
				{ surface: SURFACE, resource: { url, acceptedAudiences: [url] } },
				[source()],
			);

			expect(advertised.challenge).toBe(
				'Bearer resource_metadata="https://n8n.example/.well-known/oauth-protected-resource/webhook/orders?method=POST"',
			);
		});
	});
});
