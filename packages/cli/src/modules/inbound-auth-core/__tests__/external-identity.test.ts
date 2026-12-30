import type { Logger } from '@n8n/backend-common';
import {
	ClaimMappingSchema,
	type ClaimMapping,
	type ExternalIdentity,
	type Result,
} from '@n8n/inbound-auth';
import { Expression, ExpressionEngineError, IsolateError } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { translateClaims } from '../identity/external-identity';

const logger = mock<Logger>();

/** RFC 9068 claim names: sub, email, email_verified, name, client_id, scope. */
const DEFAULT_MAPPING = ClaimMappingSchema.parse({});

/** Microsoft Entra: stable id in `oid`, email in one of two claims, scopes as an array in `scp`. */
const ENTRA_MAPPING = ClaimMappingSchema.parse({
	subject: 'oid',
	email: '={{ $claims.email ?? $claims.preferred_username }}',
	emailVerified: 'xms_edov',
	clientId: 'azp',
	scopes: 'scp',
});

async function translate(
	claims: Record<string, unknown>,
	mapping: ClaimMapping = DEFAULT_MAPPING,
	readKind = false,
) {
	return await translateClaims(claims, mapping, logger, readKind);
}

const INVALID_KIND = {
	ok: false,
	reason: 'invalid-kind',
	detail: 'claimMapping.kind did not yield person or service',
};

function expectOk(result: Result<ExternalIdentity>): ExternalIdentity {
	expect(result.ok).toBe(true);
	if (!result.ok) throw new Error(`rejected: ${result.reason}`);
	return result.value;
}

describe('translateClaims', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('mapping', () => {
		it('reads the RFC 9068 claims with the default mapping', async () => {
			const claims = {
				sub: 'user-1',
				email: 'Ada@Example.com',
				email_verified: true,
				name: 'Ada Lovelace',
				client_id: 'client-a',
				scope: 'read write read',
			};

			const identity = expectOk(await translate(claims));

			expect(identity).toEqual({
				subject: 'user-1',
				email: 'ada@example.com',
				emailVerified: true,
				displayName: 'Ada Lovelace',
				clientId: 'client-a',
				scopes: ['read', 'write'],
				raw: claims,
			});
			expect(identity.assurance).toBeUndefined();
		});

		it('reads Entra claims with an array scope and the preferred_username fallback', async () => {
			const claims = {
				oid: 'oid-1',
				preferred_username: 'Ada@Contoso.com',
				xms_edov: 'true',
				azp: 'app-1',
				scp: ['Mail.Read', 'Mail.Read', 'User.Read'],
			};

			const identity = expectOk(await translate(claims, ENTRA_MAPPING));

			expect(identity).toEqual({
				subject: 'oid-1',
				email: 'ada@contoso.com',
				emailVerified: true,
				clientId: 'app-1',
				scopes: ['Mail.Read', 'User.Read'],
				raw: claims,
			});
		});

		it('prefers the first operand of the ?? fallback when that claim is present', async () => {
			const claims = { oid: 'oid-1', email: 'Ada@Example.com', preferred_username: 'other' };

			expect(expectOk(await translate(claims, ENTRA_MAPPING)).email).toBe('ada@example.com');
		});

		it('joins several claims in a displayName expression', async () => {
			const mapping = ClaimMappingSchema.parse({
				displayName: '={{ $claims.given_name }} {{ $claims.family_name }}',
			});
			const claims = { sub: 'user-1', given_name: 'Ada', family_name: 'Lovelace' };

			expect(expectOk(await translate(claims, mapping)).displayName).toBe('Ada Lovelace');
		});

		it.each([
			['undefined', '={{ $claims.missing }}', {}],
			['an empty string', '={{ $claims.empty }}', { empty: '' }],
			['a number', '={{ $claims.n }}', { n: 42 }],
			['a thrown error', '={{ $claims.x.y.z }}', {}],
		])(
			'leaves the attribute absent and logs at debug when an expression yields %s',
			async (_label, displayName, extraClaims) => {
				const mapping = ClaimMappingSchema.parse({ displayName });

				const result = await translate({ sub: 'user-1', ...extraClaims }, mapping);

				expect(result.ok).toBe(true);
				expect(expectOk(result).displayName).toBeUndefined();
				expect(logger.debug).toHaveBeenCalled();
			},
		);

		it('reads a plain claim name with own-property semantics, not the prototype chain', async () => {
			const mapping = ClaimMappingSchema.parse({ displayName: 'constructor' });

			expect(expectOk(await translate({ sub: 'user-1' }, mapping)).displayName).toBeUndefined();
		});

		it('leaves the attribute absent when the plain claim is not a string', async () => {
			expect(expectOk(await translate({ sub: 'user-1', name: 7 })).displayName).toBeUndefined();
			expect(expectOk(await translate({ sub: 'user-1', name: '' })).displayName).toBeUndefined();
		});
	});

	describe('subject', () => {
		it.each([
			['the claim is missing', { email: 'a@example.com' }],
			['the claim is not a string', { sub: 42 }],
			['the claim is an empty string', { sub: '' }],
		])('rejects with unknown-subject when %s', async (_label, claims) => {
			expect(await translate(claims)).toEqual({ ok: false, reason: 'unknown-subject' });
		});
	});

	describe('email', () => {
		it('lowercases the email', async () => {
			expect(expectOk(await translate({ sub: 'u', email: 'Ada.L@EXAMPLE.org' })).email).toBe(
				'ada.l@example.org',
			);
		});

		it.each([
			[true, true],
			['true', true],
			[false, false],
			['false', false],
			['yes', undefined],
			['TRUE', undefined],
			[1, undefined],
			[undefined, undefined],
		])('maps email_verified %j to %j', async (email_verified, expected) => {
			expect(expectOk(await translate({ sub: 'u', email_verified })).emailVerified).toBe(expected);
		});
	});

	describe('scopes', () => {
		it.each([
			['a space-separated string with a duplicate', 'a b  a', ['a', 'b']],
			['an array with a duplicate', ['a', 'a', 'b'], ['a', 'b']],
			['an array with a non-string entry', ['a', 3], []],
			['an array with an empty string', ['a', ''], []],
			['an absent claim', undefined, []],
			['an empty string', '', []],
		])('yields %s as %j', async (_label, scope, expected) => {
			expect(expectOk(await translate({ sub: 'u', scope })).scopes).toEqual(expected);
		});
	});

	describe('sub-identity', () => {
		it('keeps the mapped claim exactly as the token holds it', async () => {
			const identity = expectOk(await translate({ sub: 'user-1', jti: ' Token-1 ' }));

			expect(identity.subIdentity).toBe(' Token-1 ');
		});

		it('keeps a value of 255 characters', async () => {
			const jti = 'a'.repeat(255);

			expect(expectOk(await translate({ sub: 'user-1', jti })).subIdentity).toBe(jti);
		});

		it.each([
			['the claim is missing', {}],
			['the claim is a number', { jti: 42 }],
			['the claim is an array', { jti: ['token-1'] }],
			['the claim is empty', { jti: '' }],
			['the claim is only whitespace', { jti: '  ' }],
			['the claim is longer than 255 characters', { jti: 'a'.repeat(256) }],
			['the claim holds a NUL character', { jti: 'token\u0000id' }],
			['the claim holds a line break', { jti: 'token\nid' }],
			['the claim holds a DEL character', { jti: 'token\u007fid' }],
			['the claim holds a C1 control character', { jti: 'token\u0085id' }],
		])('is absent when %s', async (_label, extraClaims) => {
			const result = await translate({ sub: 'user-1', ...extraClaims });

			expect(result.ok).toBe(true);
			expect(expectOk(result).subIdentity).toBeUndefined();
		});

		it('reads the claim that the mapping names, not the default one', async () => {
			const mapping = ClaimMappingSchema.parse({ subIdentity: 'sid' });
			const claims = { sub: 'user-1', sid: 'from-sid', jti: 'from-jti' };

			expect(expectOk(await translate(claims, mapping)).subIdentity).toBe('from-sid');
		});

		it('reads the claim with own-property semantics, not the prototype chain', async () => {
			const claims: Record<string, unknown> = Object.assign(Object.create({ jti: 'inherited' }), {
				sub: 'user-1',
			});

			expect(expectOk(await translate(claims)).subIdentity).toBeUndefined();
		});

		// A source that was cached before the field existed has no claim name to read.
		it('is absent when the mapping has no sub-identity field', async () => {
			const { subIdentity: _subIdentity, ...legacy } = DEFAULT_MAPPING;
			const claims = { sub: 'user-1', jti: 'token-1', undefined: 'not-a-token-id' };

			const identity = expectOk(await translate(claims, legacy as ClaimMapping));

			expect(identity.subIdentity).toBeUndefined();
		});
	});

	describe('assurance', () => {
		it('is undefined when no assurance claim is present', async () => {
			expect(expectOk(await translate({ sub: 'u' })).assurance).toBeUndefined();
		});

		it('reads acr as a non-empty string', async () => {
			const identity = expectOk(await translate({ sub: 'u', acr: 'urn:mace:incommon:iap:silver' }));

			expect(identity.assurance).toEqual({ acr: 'urn:mace:incommon:iap:silver' });
		});

		it('keeps only the string entries of amr', async () => {
			const identity = expectOk(await translate({ sub: 'u', amr: ['pwd', 7, 'mfa'] }));

			expect(identity.assurance).toEqual({ amr: ['pwd', 'mfa'] });
		});

		it.each([
			['a number of seconds', 1700000000],
			['a numeric string of seconds', '1700000000'],
		])('reads auth_time given as %s into a Date', async (_label, auth_time) => {
			const identity = expectOk(await translate({ sub: 'u', auth_time }));

			expect(identity.assurance?.authTime).toEqual(new Date(1700000000 * 1000));
		});

		it.each([
			['negative', -5],
			['zero', 0],
			['not numeric', 'yesterday'],
			['an empty string', ''],
			['beyond the Date range', 1e300],
		])('leaves authTime absent when auth_time is %s', async (_label, auth_time) => {
			expect(
				expectOk(await translate({ sub: 'u', auth_time })).assurance?.authTime,
			).toBeUndefined();
		});
	});

	describe('kind', () => {
		/** The subject comes from `id`, so a row can leave `sub` absent or give it any type. */
		const BY_ID = ClaimMappingSchema.parse({ subject: 'id' });
		const kindOf = async (claims: Record<string, unknown>, mapping: ClaimMapping = BY_ID) =>
			expectOk(await translate({ id: 'subject-1', ...claims }, mapping, true)).kind;

		it.each([
			[
				'the client-credentials grant type',
				{ sub: 'abc@clients', azp: 'abc', gty: 'client-credentials' },
			],
			['the app identity type', { sub: 'oid-1', idtyp: 'app' }],
			[
				'the token of the OAuth server of n8n for a service account',
				{ sub: 'account-id', client_id: 'client-id', gty: 'client-credentials' },
			],
			['a subject equal to the client id', { sub: 'abc', client_id: 'abc' }],
			[
				'a subject equal to the client id with the clients suffix',
				{ sub: 'abc@clients', client_id: 'abc' },
			],
			['a subject equal to cid on a token without uid', { sub: '0oa1', cid: '0oa1' }],
		])('detects a service from %s', async (_label, claims) => {
			expect(await kindOf(claims)).toBe('service');
		});

		it.each([
			['a user token that names its client', { sub: 'auth0|u1', azp: 'abc', client_id: 'abc' }],
			['the user identity type', { sub: 'u1', idtyp: 'user' }],
			['a user token with cid and uid', { sub: 'ada@example.com', cid: '0oa1', uid: '00u1' }],
			['a subject equal to cid on a token with uid', { sub: '0oa1', cid: '0oa1', uid: '00u1' }],
			[
				'a subject equal to cid on a token with a null uid',
				{ sub: '0oa1', cid: '0oa1', uid: null },
			],
			['no sub and no client claim', {}],
			['a sub that only looks like a missing client id', { sub: 'undefined@clients' }],
			['a non-string sub equal to the client id', { sub: 7, client_id: 7 }],
			['a non-string sub equal to cid', { sub: 7, cid: 7 }],
			['an empty sub equal to an empty client id', { sub: '', client_id: '' }],
			['the grant type with an underscore', { sub: 'u1', gty: 'client_credentials' }],
			['the identity type in another case', { sub: 'u1', idtyp: 'App' }],
			[
				'a workload token with an email and none of the signals',
				{
					sub: '1075',
					azp: '1075',
					email: 'compute@developer.gserviceaccount.com',
					email_verified: true,
				},
			],
		])('detects a person from %s', async (_label, claims) => {
			expect(await kindOf(claims)).toBe('person');
		});

		it.each([
			['the grant type', { gty: 'client-credentials' }, { sub: 'u1' }],
			['the identity type', { idtyp: 'app' }, { sub: 'u1' }],
			['the subject', { sub: 'abc' }, { client_id: 'abc' }],
			['the client id', { client_id: 'abc' }, { sub: 'abc' }],
			['cid', { cid: '0oa1' }, { sub: '0oa1' }],
		])('ignores %s when the claims only inherit it', async (_label, inherited, own) => {
			// Passed as built: a spread would copy only the own claims and hide the inherited ones.
			const claims = Object.assign(Object.create(inherited) as Record<string, unknown>, {
				id: 'subject-1',
				...own,
			});

			expect(expectOk(await translate(claims, BY_ID, true)).kind).toBe('person');
		});

		it.each([
			[
				'person for a token with a machine signal',
				"={{ 'person' }}",
				{ sub: 'abc', client_id: 'abc', gty: 'client-credentials' },
				'person',
			],
			[
				'service for a token without a machine signal',
				"={{ $claims.machine === true ? 'service' : 'person' }}",
				{ sub: 'u1', machine: true },
				'service',
			],
			[
				'the value of a plain claim',
				'account_kind',
				{ sub: 'u1', account_kind: 'service' },
				'service',
			],
		])('lets the mapped kind decide: %s', async (_label, kind, claims, expected) => {
			const mapping = ClaimMappingSchema.parse({ subject: 'id', kind });

			expect(await kindOf(claims, mapping)).toBe(expected);
		});

		it.each([
			['another case', 'Service'],
			['surrounding spaces', ' service '],
			['another word', 'app'],
			['an empty string', ''],
			['a boolean', true],
			['a number', 1],
			['an array', ['service']],
			['an absent claim', undefined],
		])('rejects a mapped kind with %s', async (_label, value) => {
			const mapping = ClaimMappingSchema.parse({ kind: 'account_kind' });

			expect(await translate({ sub: 'u1', account_kind: value }, mapping, true)).toEqual(
				INVALID_KIND,
			);
		});

		it.each([
			['yields undefined', '={{ $claims.missing }}'],
			['throws', '={{ $claims.x.y.z }}'],
		])('rejects a kind expression that %s', async (_label, kind) => {
			const mapping = ClaimMappingSchema.parse({ kind });

			expect(await translate({ sub: 'u1', gty: 'client-credentials' }, mapping, true)).toEqual(
				INVALID_KIND,
			);
		});

		it('reports a missing subject before a mapped kind that is not a kind', async () => {
			const mapping = ClaimMappingSchema.parse({ kind: 'account_kind' });

			expect(await translate({ account_kind: 'robot' }, mapping, true)).toEqual({
				ok: false,
				reason: 'unknown-subject',
			});
		});

		it('does not read the kind unless the caller asks for it', async () => {
			const mapping = ClaimMappingSchema.parse({ kind: "={{ 'robot' }}" });

			const builtIn = expectOk(await translate({ sub: 'abc', client_id: 'abc' }));
			const mapped = expectOk(await translate({ sub: 'u1' }, mapping));

			expect(builtIn).not.toHaveProperty('kind');
			expect(mapped).not.toHaveProperty('kind');
		});
	});

	it('keeps the input claims object as raw', async () => {
		const claims = { sub: 'u', extra: { nested: true } };

		expect(expectOk(await translate(claims)).raw).toBe(claims);
	});

	describe('isolated expression engine', () => {
		beforeAll(async () => {
			await Expression.initExpressionEngine({
				engine: 'vm',
				poolSize: 1,
				maxCodeCacheSize: 16,
				bridgeTimeout: 5000,
				bridgeMemoryLimit: 128,
			});
		});

		afterAll(async () => {
			await Expression.disposeExpressionEngine();
			Expression.setExpressionEngine('legacy');
		});

		it('reads claims with mapping expressions', async () => {
			const claims = { oid: 'oid-1', preferred_username: 'Ada@Contoso.com', scp: ['Mail.Read'] };

			const mapping = ClaimMappingSchema.parse({
				subject: 'oid',
				email: '={{ $claims.email ?? $claims.preferred_username }}',
				scopes: '={{ $claims.scp }}',
			});

			const identity = expectOk(await translate(claims, mapping));

			expect(identity.email).toBe('ada@contoso.com');
			expect(identity.scopes).toEqual(['Mail.Read']);
		});

		it('rejects when the engine does not complete an evaluation', async () => {
			vi.spyOn(Expression['vmEvaluator']!, 'evaluate').mockImplementation(() => {
				throw new IsolateError('stopped');
			});
			const mapping = ClaimMappingSchema.parse({ scopes: '={{ $claims.scp }}' });

			await expect(translate({ sub: 'user-1', scp: ['a'] }, mapping)).rejects.toThrow(
				ExpressionEngineError,
			);
			vi.restoreAllMocks();
		});

		it('does not call a function that the claims hold', async () => {
			const name = vi.fn(() => 'Ada');
			const mapping = ClaimMappingSchema.parse({ displayName: '={{ $claims.name() }}' });

			const identity = expectOk(await translate({ sub: 'user-1', name }, mapping));

			expect(name).not.toHaveBeenCalled();
			expect(identity.displayName).toBeUndefined();
		});
	});
});
