import { Logger } from '@n8n/backend-common';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { type OperationContext, SettingsRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import {
	oidcTriggerFor,
	trustedSourceConfigSchemaFor,
	type SurfaceId,
	type TrustedSource,
	type TrustedSourceConfigInput,
	type TrustedSourceMetadata,
} from '@n8n/inbound-auth';
import { DataSource, type Repository } from '@n8n/typeorm';
import { Cipher } from 'n8n-core';

import { TrustedSourceIdentityEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source-identity.entity';
import { TrustedSourceEntity } from '@/modules/inbound-auth-core/database/entities/trusted-source.entity';
import { TrustedSourceRepository } from '@/modules/inbound-auth-core/database/repositories/trusted-source.repository';
import {
	SYSTEM_TRUSTED_SOURCE_CONFIG,
	SYSTEM_TRUSTED_SOURCE_ID,
	SYSTEM_TRUSTED_SOURCE_NAME,
} from '@/modules/inbound-auth-core/constants';
import {
	SamlTrustedSourceModificationError,
	type SsoLoginSourceChange,
	SsoTrustedSourceConflictError,
	SsoTrustedSourceModificationError,
	SystemTrustedSourceModificationError,
	TrustedSourceDbStore,
} from '@/modules/inbound-auth-core/trusted-source.store';
import { CacheService } from '@n8n/backend-services';

import { createOwner } from '../shared/db/users';

let store: TrustedSourceDbStore;
let cacheService: CacheService;
let cipher: Cipher;
/** Direct table access, so the tests do not depend on the repository under construction. */
let rows: Repository<TrustedSourceEntity>;
let bindings: Repository<TrustedSourceIdentityEntity>;

const minimalConfig = (
	surfaces: Partial<Record<SurfaceId, { audiences?: string[] }>> = { 'public-api': {} },
): TrustedSourceConfigInput => ({
	version: 1,
	authentication: { type: 'oauth2' },
	surfaces,
});

const ids = (sources: TrustedSource[]) => sources.map((source) => source.id).sort();

let seeded = 0;

async function seedRow(overrides: Partial<TrustedSourceEntity> = {}) {
	seeded += 1;
	const config = trustedSourceConfigSchemaFor(overrides.managedBy ?? 'admin').parse(
		minimalConfig(),
	);
	return await rows.save(
		rows.create({
			name: `source-${seeded}`,
			type: 'oauth2',
			issuer: `https://issuer-${seeded}.example.com`,
			managedBy: 'admin',
			status: 'unchecked',
			lastError: null,
			lastCheckedAt: null,
			configVersion: 1,
			config: await cipher.encryptV2(config),
			metadata: null,
			discoveryClaimToken: null,
			discoveryClaimedAt: null,
			...overrides,
		}),
	);
}

async function loadSource(id: string): Promise<TrustedSource> {
	const source = await store.getById(id);
	if (!source) throw new Error(`source ${id} did not load`);
	return source;
}

async function claim(source: TrustedSource): Promise<string> {
	const token = await store.claimDiscovery(source);
	if (token === null) throw new Error(`lease on ${source.id} was not granted`);
	return token;
}

const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1000);

async function encryptedAdminConfig(
	surfaces: Partial<Record<SurfaceId, { audiences?: string[] }>>,
) {
	return await cipher.encryptV2(
		trustedSourceConfigSchemaFor('admin').parse(minimalConfig(surfaces)),
	);
}

beforeAll(async () => {
	await testModules.loadModules(['inbound-auth-core']);
	// The overlapping-write tests need two transactions open at once.
	Container.get(GlobalConfig).database.postgresdb.poolSize = 2;
	await testDb.init();

	store = Container.get(TrustedSourceDbStore);
	cacheService = Container.get(CacheService);
	cipher = Container.get(Cipher);
	rows = Container.get(DataSource).getRepository(TrustedSourceEntity);
	bindings = Container.get(DataSource).getRepository(TrustedSourceIdentityEntity);
	// `reset()` assumes an initialised backend.
	await cacheService.init();
});

beforeEach(async () => {
	await testDb.truncate(['TrustedSourceIdentityEntity', 'TrustedSourceEntity', 'User']);
	await cacheService.reset();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('TrustedSourceStore (integration)', () => {
	describe('create', () => {
		it('persists an encrypted, defaulted admin source and returns the runtime shape', async () => {
			// Prime the list, so the test fails if `create` stops invalidating it.
			expect(await store.listBySurface('public-api')).toEqual([]);

			const source = await store.create({
				name: 'Acme',
				issuer: 'https://acme.example.com',
				config: minimalConfig(),
			});

			const row = await rows.findOneByOrFail({ id: source.id });
			expect(row).toMatchObject({
				name: 'Acme',
				issuer: 'https://acme.example.com',
				type: 'oauth2',
				managedBy: 'admin',
				status: 'unchecked',
				configVersion: 3,
			});
			expect(row.config).not.toContain('oauth2');
			expect(JSON.parse(await cipher.decryptV2(row.config))).toMatchObject({
				version: 3,
				authentication: { type: 'oauth2', clockSkewSeconds: 60 },
				identity: { subject: 'binding' },
			});

			expect(source).toMatchObject({
				id: row.id,
				name: 'Acme',
				managedBy: 'admin',
				status: 'unchecked',
				lastError: null,
				lastCheckedAt: null,
				createdAt: row.createdAt.toISOString(),
				updatedAt: row.updatedAt.toISOString(),
			});
			expect(source.config.authentication).toMatchObject({ clockSkewSeconds: 60 });
			expect(ids(await store.listBySurface('public-api'))).toEqual([source.id]);
		});

		it('refuses a system-only field on an admin source and inserts nothing', async () => {
			await expect(
				store.create({
					name: 'Acme',
					issuer: 'https://acme.example.com',
					config: { ...minimalConfig(), identity: { subject: 'n8n-user-id' } },
				}),
			).rejects.toThrow(/only allowed on system-managed sources/);

			expect(await rows.count()).toBe(0);
		});

		it('keeps the client secret encrypted in the row and in the shared cache', async () => {
			const set = vi.spyOn(cacheService, 'set');
			const source = await store.create({
				name: 'Acme',
				issuer: 'https://acme.example.com',
				config: {
					...minimalConfig(),
					authentication: {
						type: 'oauth2',
						client: { kind: 'registered', clientId: 'n8n', clientSecret: 's3cret' },
					},
				},
			});

			const row = await rows.findOneByOrFail({ id: source.id });
			expect(row.config).not.toContain('s3cret');

			// The first read caches the source, the second reads it from the cache.
			const client = { kind: 'registered', clientId: 'n8n', clientSecret: 's3cret' };
			expect((await store.getById(source.id))?.config.authentication).toMatchObject({ client });
			expect((await store.getById(source.id))?.config.authentication).toMatchObject({ client });
			expect(
				(await store.getByIssuer('https://acme.example.com'))?.config.authentication,
			).toMatchObject({ client });
			expect((await store.listAll())[0]?.config.authentication).toMatchObject({ client });

			// The cache can be Redis, which holds plain JSON.
			expect(set).toHaveBeenCalledTimes(3);
			expect(JSON.stringify(set.mock.calls)).not.toContain('s3cret');
		});
	});

	describe('reads', () => {
		it('getById and getByIssuer read through the cache and return undefined on a miss', async () => {
			const row = await seedRow({ name: 'Acme', issuer: 'https://acme.example.com' });

			expect(await store.getById(row.id)).toMatchObject({
				id: row.id,
				name: 'Acme',
				config: { version: 3 },
			});
			expect(await store.getByIssuer('https://acme.example.com')).toMatchObject({ id: row.id });
			expect(await store.getById('missing')).toBeUndefined();
			expect(await store.getByIssuer('https://nobody.example.com')).toBeUndefined();

			// A change behind the store's back is invisible until the entry expires or is invalidated.
			await rows.update({ id: row.id }, { name: 'Renamed' });
			expect((await store.getById(row.id))?.name).toBe('Acme');
			await cacheService.reset();
			expect((await store.getById(row.id))?.name).toBe('Renamed');
		});

		it('reads a row that was stored before the sub-identity settings existed with their defaults', async () => {
			// A setting that differs from its default, so that a reset of the block would show.
			const { identity, ...document } = trustedSourceConfigSchemaFor('admin').parse({
				...minimalConfig(),
				version: 3,
				identity: { linkByEmail: 'any' },
			});
			const {
				missingSubIdentity: _missingSubIdentity,
				claimMapping: { subIdentity: _subIdentity, ...claimMapping },
				...settings
			} = identity;
			const row = await seedRow({
				configVersion: 3,
				config: await cipher.encryptV2({ ...document, identity: { ...settings, claimMapping } }),
			});

			const source = await loadSource(row.id);

			expect(source.config.identity).toMatchObject({
				linkByEmail: 'any',
				missingSubIdentity: 'accept',
				claimMapping: { subIdentity: 'jti' },
			});
		});

		it('does not cache an issuer miss', async () => {
			expect(await store.getByIssuer('https://late.example.com')).toBeUndefined();

			const row = await seedRow({ issuer: 'https://late.example.com' });

			expect(await store.getByIssuer('https://late.example.com')).toMatchObject({ id: row.id });
		});

		it('listBySurface returns the sources that register the surface', async () => {
			const publicApi = await seedRow({ config: await encryptedAdminConfig({ 'public-api': {} }) });
			const mcp = await seedRow({ config: await encryptedAdminConfig({ 'instance-mcp': {} }) });
			const both = await seedRow({
				config: await encryptedAdminConfig({ 'public-api': {}, 'instance-mcp': {} }),
			});

			expect(ids(await store.listBySurface('public-api'))).toEqual([publicApi.id, both.id].sort());
			expect(ids(await store.listBySurface('instance-mcp'))).toEqual([mcp.id, both.id].sort());
			expect(await store.listBySurface('trigger')).toEqual([]);
		});

		it.each<[string, () => Promise<string>]>([
			['ciphertext that does not decrypt', async () => 'garbage'],
			['a document that is not JSON', async () => await cipher.encryptV2('not-json')],
			['a document that fails the schema', async () => await cipher.encryptV2({ version: 1 })],
			[
				'an admin row that holds a system-only field',
				async () =>
					await cipher.encryptV2(
						trustedSourceConfigSchemaFor('system').parse({
							...minimalConfig(),
							authentication: { type: 'oauth2', keys: { kind: 'local-keystore' } },
						}),
					),
			],
		])('skips and logs a row with %s without writing to it', async (_, ciphertext) => {
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			const bad = await seedRow({ config: await ciphertext() });
			const good = await seedRow();

			expect(await store.getById(bad.id)).toBeUndefined();
			expect(await store.getByIssuer(bad.issuer)).toBeUndefined();
			expect(ids(await store.listBySurface('public-api'))).toEqual([good.id]);

			// One warning per read path; the good row never warns.
			expect(warn).toHaveBeenCalledTimes(3);
			expect(warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ id: bad.id }),
			);
			expect(await rows.findOneByOrFail({ id: bad.id })).toMatchObject({
				config: bad.config,
				status: 'unchecked',
				lastError: null,
			});
		});
	});

	describe('update', () => {
		it('hands the cache keys of one source under a single hash tag', async () => {
			const row = await seedRow({ issuer: 'https://old.example.com' });
			const deleteMany = vi.spyOn(cacheService, 'deleteMany');

			await store.update(row.id, { issuer: 'https://new.example.com' });

			// A multi-key DEL is valid on cluster-mode Redis only when every key hashes to one slot.
			const keys = deleteMany.mock.calls.flat(2);
			expect(keys.length).toBeGreaterThan(1);
			for (const key of keys) expect(key).toMatch(/^\{trusted-source\}:/);
		});

		it('rewrites the row and invalidates id, old issuer, new issuer and the list', async () => {
			const row = await seedRow({ name: 'Old', issuer: 'https://old.example.com' });
			// Prime every entry the write must invalidate.
			await store.getById(row.id);
			await store.getByIssuer('https://old.example.com');
			expect(await store.listBySurface('instance-mcp')).toEqual([]);

			await store.update(row.id, {
				name: 'New',
				issuer: 'https://new.example.com',
				config: minimalConfig({ 'instance-mcp': {} }),
			});

			const updated = await rows.findOneByOrFail({ id: row.id });
			expect(updated).toMatchObject({
				name: 'New',
				issuer: 'https://new.example.com',
				configVersion: 3,
			});
			expect(updated.config).not.toBe(row.config);

			expect(await store.getByIssuer('https://old.example.com')).toBeUndefined();
			expect(await store.getByIssuer('https://new.example.com')).toMatchObject({ name: 'New' });
			expect((await store.getById(row.id))?.name).toBe('New');
			expect(ids(await store.listBySurface('instance-mcp'))).toEqual([row.id]);
		});

		it('clears the bindings of the updated source only when asked', async () => {
			const user = await createOwner();
			const a = await seedRow();
			const b = await seedRow();
			const binding = (sourceId: string, subject: string) =>
				bindings.create({
					sourceId,
					subject,
					userId: user.id,
					provenance: 'admin',
					status: 'active',
					lastSeenAt: null,
				});
			await bindings.save([binding(a.id, 'alice'), binding(a.id, 'bob'), binding(b.id, 'carol')]);

			await store.update(a.id, { name: 'Still bound' });
			expect(await bindings.countBy({ sourceId: a.id })).toBe(2);

			await store.update(a.id, { name: 'Re-keyed' }, { clearBindings: true });
			expect(await bindings.countBy({ sourceId: a.id })).toBe(0);
			expect(await bindings.countBy({ sourceId: b.id })).toBe(1);
			expect((await rows.findOneByOrFail({ id: a.id })).name).toBe('Re-keyed');
		});

		const staleMetadata = JSON.stringify({
			version: 1,
			documents: [
				{
					kind: 'jwks',
					fetchedAt: '2026-10-01T12:00:00.000Z',
					url: 'https://old.example.com/keys',
					keys: [{ kid: 'old', kty: 'RSA', n: 'AQAB', e: 'AQAB' }],
				},
			],
		});

		it('drops the old metadata of a changed issuer or config and voids a running lease', async () => {
			const row = await seedRow({ status: 'error', lastError: 'old', metadata: staleMetadata });
			const source = await loadSource(row.id);
			const token = await claim(source);

			await store.update(row.id, { issuer: 'https://moved.example.com' });

			expect(
				await store.recordDiscovery(source, token, { status: 'healthy', lastError: null }),
			).toBe(false);
			expect(await rows.findOneByOrFail({ id: row.id })).toMatchObject({
				metadata: null,
				status: 'unchecked',
				lastError: null,
				discoveryClaimToken: null,
				discoveryClaimedAt: null,
			});
			expect(await loadSource(row.id)).toMatchObject({ metadata: null, status: 'unchecked' });
		});

		it('leaves the discovery state alone when only the name changes', async () => {
			const row = await seedRow({ status: 'healthy', metadata: staleMetadata });
			const source = await loadSource(row.id);
			const token = await claim(source);

			await store.update(row.id, { name: 'Renamed' });

			expect(await rows.findOneByOrFail({ id: row.id })).toMatchObject({
				status: 'healthy',
				metadata: staleMetadata,
			});
			expect(
				await store.recordDiscovery(source, token, { status: 'healthy', lastError: null }),
			).toBe(true);
		});

		it('revalidates the config against the row schema', async () => {
			const row = await seedRow();

			await expect(
				store.update(row.id, {
					config: { ...minimalConfig(), identity: { subject: 'n8n-user-id' } },
				}),
			).rejects.toThrow(/only allowed on system-managed sources/);

			expect((await rows.findOneByOrFail({ id: row.id })).config).toBe(row.config);
		});
	});

	describe('delete', () => {
		it('removes the row and every cached view of it', async () => {
			const row = await seedRow();
			await store.getById(row.id);
			await store.listBySurface('public-api');

			expect(await store.delete(row.id)).toEqual({ id: row.id, issuer: row.issuer });

			expect(await rows.findOneBy({ id: row.id })).toBeNull();
			expect(await store.getById(row.id)).toBeUndefined();
			expect(await store.listBySurface('public-api')).toEqual([]);
		});
	});

	describe('first authentication', () => {
		it('stamps the row once from the database clock and reports the win to the first caller only', async () => {
			const row = await seedRow();
			const source = await loadSource(row.id);
			expect(source.firstAuthenticatedAt).toBeNull();

			expect(await store.recordFirstAuthentication(source)).toBe(true);
			expect(await store.recordFirstAuthentication(source)).toBe(false);

			const updated = await rows.findOneByOrFail({ id: row.id });
			expect(updated.firstAuthenticatedAt).toBeInstanceOf(Date);
			expect(Math.abs(Date.now() - (updated.firstAuthenticatedAt?.getTime() ?? 0))).toBeLessThan(
				5000,
			);
			// The win invalidates the cache, so the next read carries the stamp.
			expect((await loadSource(row.id)).firstAuthenticatedAt).toBe(
				updated.firstAuthenticatedAt?.toISOString(),
			);
		});

		it('lets exactly one of two concurrent callers win', async () => {
			const row = await seedRow();
			const source = await loadSource(row.id);

			const results = await Promise.all([
				store.recordFirstAuthentication(source),
				store.recordFirstAuthentication(source),
			]);

			expect(results.filter(Boolean)).toHaveLength(1);
		});

		it('returns false without touching the row when the snapshot already carries the stamp', async () => {
			const row = await seedRow();
			const stamped = {
				...(await loadSource(row.id)),
				firstAuthenticatedAt: '2026-10-01T12:00:00.000Z',
			};

			expect(await store.recordFirstAuthentication(stamped)).toBe(false);

			expect((await rows.findOneByOrFail({ id: row.id })).firstAuthenticatedAt).toBeNull();
		});

		// A snapshot cached before another instance won stays null for up to the TTL; the loss must
		// drop it, or every request on this instance keeps paying the conditional write.
		it('refreshes the cache after a loss so a stale snapshot stops writing', async () => {
			const row = await seedRow();
			const stale = await loadSource(row.id);
			await rows.update({ id: row.id }, { firstAuthenticatedAt: new Date() });

			expect(await store.recordFirstAuthentication(stale)).toBe(false);

			expect((await loadSource(row.id)).firstAuthenticatedAt).toEqual(expect.any(String));
		});

		it('treats a snapshot cached before the column existed as unstamped', async () => {
			const row = await seedRow();
			const { firstAuthenticatedAt: _, ...legacy } = await loadSource(row.id);

			expect(await store.recordFirstAuthentication(legacy as TrustedSource)).toBe(true);

			expect((await rows.findOneByOrFail({ id: row.id })).firstAuthenticatedAt).toBeInstanceOf(
				Date,
			);
		});

		it('reports the win when the cache invalidation fails after the stamp', async () => {
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			const row = await seedRow();
			const source = await loadSource(row.id);
			vi.spyOn(cacheService, 'deleteMany').mockRejectedValueOnce(new Error('redis down'));

			expect(await store.recordFirstAuthentication(source)).toBe(true);

			expect((await rows.findOneByOrFail({ id: row.id })).firstAuthenticatedAt).toBeInstanceOf(
				Date,
			);
			expect(warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ id: row.id }),
			);
		});
	});

	describe('discovery lease', () => {
		const metadata: TrustedSourceMetadata = {
			version: 1,
			documents: [
				{
					kind: 'jwks',
					fetchedAt: '2026-10-01T12:00:00.000Z',
					url: 'https://issuer.example.com/keys',
					keys: [{ kid: 'k1', kty: 'RSA', n: 'AQAB', e: 'AQAB' }],
				},
			],
		};

		it('grants the lease once and again after it expires', async () => {
			const row = await seedRow();
			const source = await loadSource(row.id);

			const first = await claim(source);
			expect(await store.claimDiscovery(source)).toBeNull();
			expect(await rows.findOneByOrFail({ id: row.id })).toMatchObject({
				discoveryClaimToken: first,
				discoveryClaimedAt: expect.any(Date),
			});

			await rows.update({ id: row.id }, { discoveryClaimedAt: secondsAgo(61) });
			const second = await claim(source);
			expect(second).not.toBe(first);
			expect((await rows.findOneByOrFail({ id: row.id })).discoveryClaimToken).toBe(second);
		});

		it('keeps the lease when the cache invalidation fails after the claim', async () => {
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			const row = await seedRow();
			const source = await loadSource(row.id);
			vi.spyOn(cacheService, 'deleteMany').mockRejectedValueOnce(new Error('redis down'));

			const token = await store.claimDiscovery(source);

			expect(token).not.toBeNull();
			expect((await rows.findOneByOrFail({ id: row.id })).discoveryClaimToken).toBe(token);
			expect(warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ id: row.id }),
			);
		});

		it('rejects a record whose token does not hold the lease and leaves the row alone', async () => {
			const row = await seedRow();
			const source = await loadSource(row.id);
			const token = await claim(source);

			const recorded = await store.recordDiscovery(source, `${token}-other`, {
				metadata,
				status: 'healthy',
				lastError: null,
			});

			expect(recorded).toBe(false);
			expect(await rows.findOneByOrFail({ id: row.id })).toMatchObject({
				metadata: null,
				status: 'unchecked',
				lastCheckedAt: null,
				discoveryClaimToken: token,
			});
			expect(await loadSource(row.id)).toMatchObject({ metadata: null, status: 'unchecked' });
		});

		it('getStatus reads the database and bypasses the cache', async () => {
			const row = await seedRow();
			expect((await loadSource(row.id)).status).toBe('unchecked');

			await rows.update({ id: row.id }, { status: 'healthy' });

			expect(await store.getStatus(row.id)).toBe('healthy');
			expect((await loadSource(row.id)).status).toBe('unchecked');
			expect(await store.getStatus('missing')).toBeUndefined();
		});

		it('reports the committed write when the cache invalidation fails afterwards', async () => {
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			const row = await seedRow();
			const source = await loadSource(row.id);
			const token = await claim(source);
			vi.spyOn(cacheService, 'deleteMany').mockRejectedValueOnce(new Error('redis down'));

			const recorded = await store.recordDiscovery(source, token, {
				metadata,
				status: 'healthy',
				lastError: null,
			});

			expect(recorded).toBe(true);
			expect(await rows.findOneByOrFail({ id: row.id })).toMatchObject({
				status: 'healthy',
				discoveryClaimToken: null,
			});
			expect(warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ id: row.id }),
			);
		});

		it('records a healthy result, releases the lease and stamps lastCheckedAt from the database', async () => {
			const row = await seedRow();
			const source = await loadSource(row.id);
			const token = await claim(source);

			const recorded = await store.recordDiscovery(source, token, {
				metadata,
				status: 'healthy',
				lastError: null,
			});

			expect(recorded).toBe(true);
			expect(await loadSource(row.id)).toMatchObject({
				metadata,
				status: 'healthy',
				lastError: null,
			});
			const updated = await rows.findOneByOrFail({ id: row.id });
			expect(updated.discoveryClaimToken).toBeNull();
			expect(updated.discoveryClaimedAt).toBeNull();
			expect(updated.lastCheckedAt).toBeInstanceOf(Date);
			expect(Math.abs(Date.now() - (updated.lastCheckedAt?.getTime() ?? 0))).toBeLessThan(5000);
		});

		it('keeps the previous metadata when a later run records an error', async () => {
			const row = await seedRow();
			const source = await loadSource(row.id);
			const token = await claim(source);
			expect(
				await store.recordDiscovery(source, token, {
					metadata,
					status: 'healthy',
					lastError: null,
				}),
			).toBe(true);
			const healthy = await loadSource(row.id);
			const retry = await claim(healthy);

			expect(await store.recordDiscovery(healthy, retry, { status: 'error', lastError: 'x' })).toBe(
				true,
			);

			expect(await loadSource(row.id)).toMatchObject({
				metadata,
				status: 'error',
				lastError: 'x',
			});
		});

		it('markError keeps the error over a run that was in flight and waits for the error retry', async () => {
			const row = await seedRow({ status: 'healthy', lastCheckedAt: secondsAgo(2 * 3600) });
			const source = await loadSource(row.id);
			const token = await claim(source);

			await store.markError(source, 'The stored settings are not valid');

			expect(
				await store.recordDiscovery(source, token, {
					metadata,
					status: 'healthy',
					lastError: null,
				}),
			).toBe(false);
			expect(await loadSource(row.id)).toMatchObject({
				status: 'error',
				lastError: 'The stored settings are not valid',
			});
			expect(await store.listDue(10)).toEqual([]);
		});

		it('reads unparseable metadata as null and still returns the source', async () => {
			const row = await seedRow({ metadata: 'not json' });

			expect(await store.getById(row.id)).toMatchObject({ id: row.id, metadata: null });
		});
	});

	describe('seedSystemSource', () => {
		const seedInput = (issuer: string) => ({
			id: SYSTEM_TRUSTED_SOURCE_ID,
			name: SYSTEM_TRUSTED_SOURCE_NAME,
			issuer,
			config: SYSTEM_TRUSTED_SOURCE_CONFIG,
		});

		it('reports the insert when the cache invalidation fails afterwards', async () => {
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			vi.spyOn(cacheService, 'deleteMany').mockRejectedValueOnce(new Error('redis down'));

			expect(await store.seedSystemSource(seedInput('https://n8n.example.com'))).toBe('inserted');

			expect(await rows.findOneByOrFail({ id: SYSTEM_TRUSTED_SOURCE_ID })).toMatchObject({
				managedBy: 'system',
				issuer: 'https://n8n.example.com',
			});
			expect(warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ id: SYSTEM_TRUSTED_SOURCE_ID }),
			);
		});

		it('reports the issuer move when the cache invalidation fails afterwards', async () => {
			await store.seedSystemSource(seedInput('https://old.example.com'));
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			vi.spyOn(cacheService, 'deleteMany').mockRejectedValueOnce(new Error('redis down'));

			expect(await store.seedSystemSource(seedInput('https://new.example.com'))).toBe(
				'issuer-updated',
			);

			expect((await rows.findOneByOrFail({ id: SYSTEM_TRUSTED_SOURCE_ID })).issuer).toBe(
				'https://new.example.com',
			);
			expect(warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ id: SYSTEM_TRUSTED_SOURCE_ID }),
			);
		});
	});

	describe('saveSsoLogin', () => {
		const SSO_ISSUER = 'https://sso.example.com';
		const ssoLogin = (enabled = true) => ({
			oidc: {
				enabled,
				discoveryEndpoint: `${SSO_ISSUER}/.well-known/openid-configuration`,
				clientId: 'sso-client',
				clientSecret: 'sso-secret',
				// As the OIDC settings save writes it.
				givenTriggerSettings: [],
			},
		});
		const ssoConfig = (enabled = true): TrustedSourceConfigInput => ({
			version: 3,
			authentication: { type: 'oauth2' },
			surfaces: { 'sso-login': { audiences: ['sso-client'] } },
			'sso-login': ssoLogin(enabled),
		});
		const save = async (overrides: { issuer?: string; enabled?: boolean } = {}) =>
			await store.saveSsoLogin({
				name: 'SSO (OIDC)',
				issuer: overrides.issuer ?? SSO_ISSUER,
				protocol: 'oidc',
				config: ssoConfig(overrides.enabled),
			});
		const byIssuer = async (issuer = SSO_ISSUER) => await rows.findOneByOrFail({ issuer });

		it('creates an encrypted admin source when no source has the issuer', async () => {
			expect(await store.listBySurface('sso-login')).toEqual([]);

			const holder = await save();

			const row = await byIssuer();
			expect(holder).toEqual({
				id: row.id,
				issuer: SSO_ISSUER,
				changes: [{ id: row.id, issuer: SSO_ISSUER, change: 'created' }],
			});
			expect(row).toMatchObject({ name: 'SSO (OIDC)', managedBy: 'admin', status: 'unchecked' });
			expect(row.config).not.toContain('sso-secret');
			const source = await loadSource(row.id);
			expect(source.config['sso-login']?.oidc?.clientSecret).toBe('sso-secret');
			expect(ids(await store.listBySurface('sso-login'))).toEqual([row.id]);
		});

		it('merges into the admin source that has the issuer and keeps everything else', async () => {
			const admin = await store.create({
				name: 'Okta triggers',
				issuer: SSO_ISSUER,
				config: {
					version: 3,
					authentication: {
						type: 'oauth2',
						client: { kind: 'registered', clientId: 'trigger-client', clientSecret: 'trig' },
					},
					surfaces: { trigger: { audiences: ['n8n-triggers'] } },
				},
			});
			await rows.update({ id: admin.id }, { status: 'healthy', metadata: '{"documents":[]}' });

			const { changes } = await save();

			expect(changes).toEqual([{ id: admin.id, issuer: SSO_ISSUER, change: 'updated' }]);
			expect(await rows.count()).toBe(1);
			const row = await rows.findOneByOrFail({ id: admin.id });
			expect(row).toMatchObject({
				name: 'Okta triggers',
				status: 'healthy',
				metadata: '{"documents":[]}',
			});
			const source = await loadSource(admin.id);
			expect(source.config.authentication).toMatchObject({
				client: { clientId: 'trigger-client' },
			});
			expect(source.config.surfaces).toEqual({
				trigger: { audiences: ['n8n-triggers'] },
				'sso-login': { audiences: ['sso-client'] },
			});
			expect(source.config['sso-login']?.oidc?.clientId).toBe('sso-client');
		});

		it('updates the login of the same source on the next save', async () => {
			await save();

			const { id, changes } = await save({ enabled: false });

			expect(changes).toEqual([{ id, issuer: SSO_ISSUER, change: 'updated' }]);
			expect(await rows.count()).toBe(1);
			expect((await loadSource((await byIssuer()).id)).config['sso-login']?.oidc?.enabled).toBe(
				false,
			);
		});

		it('writes nothing when the save holds the same settings', async () => {
			await save();
			const before = await byIssuer();

			const { id, changes } = await save();

			expect(id).toBe(before.id);
			expect(changes).toEqual([]);
			expect((await byIssuer()).updatedAt).toEqual(before.updatedAt);
		});

		describe('discovery of the OIDC login', () => {
			// The scheme and host are in upper case, so the store must compare normalized URLs.
			const OLD_ENDPOINT = 'HTTPS://SSO.example.com/.well-known/openid-configuration';
			const NEW_ENDPOINT = `${SSO_ISSUER}/v2/.well-known/openid-configuration`;
			const API_METADATA_URL = `${SSO_ISSUER}/api-metadata`;

			/** As the OIDC save writes it: an https endpoint is also the metadata URL. */
			const saveEndpoint = async (discoveryEndpoint: string) => {
				const url = new URL(discoveryEndpoint);
				return await store.saveSsoLogin({
					name: 'SSO (OIDC)',
					issuer: SSO_ISSUER,
					protocol: 'oidc',
					config: {
						version: 3,
						authentication: {
							type: 'oauth2',
							discovery:
								url.protocol === 'https:'
									? { mode: 'manual', metadataUrl: url.href }
									: { mode: 'auto' },
						},
						surfaces: { 'sso-login': { audiences: ['sso-client'] } },
						'sso-login': { oidc: { ...ssoLogin().oidc, discoveryEndpoint } },
					},
				});
			};
			const storedDiscovery = async () => {
				const { authentication } = (await loadSource((await byIssuer()).id)).config;
				return authentication.type === 'oauth2' ? authentication.discovery : undefined;
			};

			it('replaces the metadata URL that the earlier save wrote with the new endpoint', async () => {
				await saveEndpoint(OLD_ENDPOINT);

				const { id, changes } = await saveEndpoint(NEW_ENDPOINT);

				expect(changes).toEqual([{ id, issuer: SSO_ISSUER, change: 'updated' }]);
				expect(await storedDiscovery()).toEqual({ mode: 'manual', metadataUrl: NEW_ENDPOINT });
			});

			it('changes to auto mode when the new endpoint is http', async () => {
				await saveEndpoint(OLD_ENDPOINT);

				await saveEndpoint('http://sso.internal:8080/.well-known/openid-configuration');

				expect(await storedDiscovery()).toEqual({ mode: 'auto' });
			});

			it('keeps a metadata URL that is not the endpoint of the earlier save', async () => {
				await store.create({
					name: 'Okta triggers',
					issuer: SSO_ISSUER,
					config: {
						version: 3,
						authentication: {
							type: 'oauth2',
							discovery: { mode: 'manual', metadataUrl: API_METADATA_URL },
						},
						surfaces: { trigger: {} },
					},
				});
				await saveEndpoint(OLD_ENDPOINT);

				await saveEndpoint(NEW_ENDPOINT);

				expect(await storedDiscovery()).toEqual({ mode: 'manual', metadataUrl: API_METADATA_URL });
				expect((await loadSource((await byIssuer()).id)).config['sso-login']?.oidc).toMatchObject({
					discoveryEndpoint: NEW_ENDPOINT,
				});
			});

			it('writes nothing when the save holds the same endpoint', async () => {
				await saveEndpoint(OLD_ENDPOINT);
				const before = await byIssuer();

				const { changes } = await saveEndpoint(OLD_ENDPOINT);

				expect(changes).toEqual([]);
				expect((await byIssuer()).updatedAt).toEqual(before.updatedAt);
			});
		});

		it('moves the login to the new provider and deletes a source left without surfaces', async () => {
			await save();
			const old = await byIssuer();

			const { changes } = await save({ issuer: 'https://other-sso.example.com' });

			expect(await rows.findOneBy({ id: old.id })).toBeNull();
			const moved = await byIssuer('https://other-sso.example.com');
			expect(changes).toEqual([
				{ id: old.id, issuer: SSO_ISSUER, change: 'deleted' },
				{ id: moved.id, issuer: 'https://other-sso.example.com', change: 'created' },
			]);
			expect((await loadSource(moved.id)).config['sso-login']?.oidc?.clientId).toBe('sso-client');
			expect(await store.getByIssuer(SSO_ISSUER)).toBeUndefined();
		});

		it('moves the login away from a source that keeps other surfaces', async () => {
			const admin = await store.create({
				name: 'Okta triggers',
				issuer: SSO_ISSUER,
				config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
			});
			await save();

			const { id, changes } = await save({ issuer: 'https://other-sso.example.com' });

			expect(changes).toEqual([
				{ id: admin.id, issuer: SSO_ISSUER, change: 'login-removed' },
				{ id, issuer: 'https://other-sso.example.com', change: 'created' },
			]);
			const kept = await loadSource(admin.id);
			expect(kept.config.surfaces).toEqual({ trigger: {} });
			expect(kept.config['sso-login']).toBeUndefined();
			expect(ids(await store.listBySurface('sso-login'))).toEqual([
				(await byIssuer('https://other-sso.example.com')).id,
			]);
		});

		it('refuses an issuer that a system source holds', async () => {
			await seedRow({ managedBy: 'system', issuer: SSO_ISSUER });

			await expect(save()).rejects.toThrow(SsoTrustedSourceConflictError);
		});

		describe('in the transaction of the caller', () => {
			const saveInTransaction = async (ctx: OperationContext) =>
				await store.saveSsoLoginInTransaction(
					{ name: 'SSO (OIDC)', issuer: SSO_ISSUER, protocol: 'oidc', config: ssoConfig() },
					ctx,
				);

			it('leaves the sources as they were when the transaction rolls back', async () => {
				await save({ issuer: 'https://old-sso.example.com' });
				const old = await byIssuer('https://old-sso.example.com');

				await expect(
					Container.get(TransactionRunner).run({}, async (ctx) => {
						await saveInTransaction(ctx);
						throw new Error('a later write of the caller failed');
					}),
				).rejects.toThrow('a later write of the caller failed');

				// The move deleted the old holder in the transaction; the rollback brings it back.
				expect(await rows.findOneBy({ issuer: SSO_ISSUER })).toBeNull();
				expect(await rows.findOneByOrFail({ id: old.id })).toMatchObject({ config: old.config });
			});

			it('returns the holder, and the cache serves the old sources until the caller clears it', async () => {
				// Prime the list, so a read from the cache shows the old state.
				expect(await store.listBySurface('sso-login')).toEqual([]);

				const written = await Container.get(TransactionRunner).run(
					{},
					async (ctx) => await saveInTransaction(ctx),
				);

				const row = await byIssuer();
				expect(written).toMatchObject({ id: row.id, issuer: SSO_ISSUER });
				expect(await store.listBySurface('sso-login')).toEqual([]);

				await written.invalidateCache();

				expect(ids(await store.listBySurface('sso-login'))).toEqual([row.id]);
			});

			it('logs and resolves when the cache cannot be cleared after the commit', async () => {
				const warn = vi.spyOn(Container.get(Logger), 'warn');
				const written = await Container.get(TransactionRunner).run(
					{},
					async (ctx) => await saveInTransaction(ctx),
				);
				vi.spyOn(cacheService, 'deleteMany').mockRejectedValueOnce(new Error('redis down'));

				await expect(written.invalidateCache()).resolves.toBeUndefined();

				expect(warn).toHaveBeenCalledWith(
					'SSO trusted source written but the cache could not be invalidated',
					expect.objectContaining({ id: written.id }),
				);
			});
		});

		it('keeps the committed source when the cache invalidation fails afterwards', async () => {
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			vi.spyOn(cacheService, 'deleteMany').mockRejectedValueOnce(new Error('redis down'));

			await save();

			const row = await byIssuer();
			expect(row).toMatchObject({ name: 'SSO (OIDC)', managedBy: 'admin' });
			expect(warn).toHaveBeenCalledWith(
				'SSO trusted source written but the cache could not be invalidated',
				expect.objectContaining({ id: row.id }),
			);
		});

		describe('admin writes to the source that holds the login', () => {
			it('lets an update change the rest of the config and keeps the login', async () => {
				await save();
				const { id } = await byIssuer();

				await store.update(id, {
					name: 'Renamed',
					config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
				});

				const source = await loadSource(id);
				expect(source.name).toBe('Renamed');
				expect(source.config.surfaces).toEqual({
					trigger: {},
					'sso-login': { audiences: ['sso-client'] },
				});
				expect(source.config['sso-login']?.oidc?.clientSecret).toBe('sso-secret');
			});

			it('refuses an update that moves the issuer', async () => {
				await save();
				const { id } = await byIssuer();

				await expect(store.update(id, { issuer: 'https://elsewhere.example.com' })).rejects.toThrow(
					SsoTrustedSourceModificationError,
				);
			});

			it('refuses a delete while the SSO login is on', async () => {
				await save();
				const { id } = await byIssuer();

				await expect(store.delete(id)).rejects.toThrow(SsoTrustedSourceModificationError);
				expect(await rows.findOneBy({ id })).not.toBeNull();
			});

			it('allows a delete while the SSO login is off', async () => {
				await save({ enabled: false });
				const { id } = await byIssuer();

				await store.delete(id);

				expect(await rows.findOneBy({ id })).toBeNull();
			});

			it('allows a delete of a source whose login moved to another provider while the login is on', async () => {
				// Another surface keeps the old source after the move.
				const old = await store.create({
					name: 'Okta triggers',
					issuer: SSO_ISSUER,
					config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
				});
				await save();
				await save({ issuer: 'https://other-sso.example.com' });

				await store.delete(old.id);

				expect(await rows.findOneBy({ id: old.id })).toBeNull();
				const holder = await store.findSsoLoginHolder('oidc');
				expect(holder?.issuer).toBe('https://other-sso.example.com');
				expect(holder?.config['sso-login']?.oidc?.enabled).toBe(true);
			});
		});

		describe('overlapping writes', () => {
			type Pause = () => Promise<void>;

			// A write decrypts the config of a row after it has read the row.
			const holdAtDecrypt = (pause: Pause) => {
				const decrypt = cipher.decryptV2.bind(cipher);
				vi.spyOn(cipher, 'decryptV2').mockImplementationOnce(async (data, key) => {
					await pause();
					return await decrypt(data, key);
				});
			};
			// A create encrypts the config just before it inserts the row.
			const holdAtEncrypt = (pause: Pause) => {
				const encrypt = cipher.encryptV2.bind(cipher);
				vi.spyOn(cipher, 'encryptV2').mockImplementationOnce(async (data, key) => {
					await pause();
					return await encrypt(data, key);
				});
			};

			/**
			 * Holds `first` at its next cipher call and runs `second` in that gap, then lets `first`
			 * go on. Without the write lock, `second` commits in the gap and `first` then writes from
			 * rows that are out of date. With the lock, `second` waits until `first` commits.
			 */
			async function writeInGap(
				hold: (pause: Pause) => void,
				first: () => Promise<unknown>,
				second: () => Promise<unknown>,
			) {
				let markHeld = () => {};
				const held = new Promise<void>((resolve) => {
					markHeld = resolve;
				});
				let release = () => {};
				const released = new Promise<void>((resolve) => {
					release = resolve;
				});
				hold(async () => {
					markHeld();
					await released;
				});

				const firstDone = first();
				await Promise.race([held, firstDone]);
				const secondDone = second();
				// Without the lock `second` ends here; with it, `second` waits and the timer ends the gap.
				await Promise.race([
					secondDone.catch(() => {}),
					new Promise((resolve) => setTimeout(resolve, 250)),
				]);
				release();
				await Promise.all([firstDone, secondDone]);
			}

			it('keeps the SSO settings that a save writes while an API update is running', async () => {
				await save();
				const { id } = await byIssuer();

				await writeInGap(
					holdAtDecrypt,
					async () =>
						await store.update(id, {
							config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
						}),
					async () => await save({ enabled: false }),
				);

				const source = await loadSource(id);
				expect(source.config.surfaces).toEqual({
					trigger: {},
					'sso-login': { audiences: ['sso-client'] },
				});
				expect(source.config['sso-login']?.oidc?.enabled).toBe(false);
			});

			it('keeps the SSO settings that a save in the transaction of the caller writes while an API update is running', async () => {
				await save();
				const { id } = await byIssuer();

				await writeInGap(
					holdAtDecrypt,
					async () =>
						await store.update(id, {
							config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
						}),
					async () =>
						await Container.get(TransactionRunner).run(
							{},
							async (ctx) =>
								await store.saveSsoLoginInTransaction(
									{
										name: 'SSO (OIDC)',
										issuer: SSO_ISSUER,
										protocol: 'oidc',
										config: ssoConfig(false),
									},
									ctx,
								),
						),
				);

				const source = await loadSource(id);
				expect(source.config.surfaces).toEqual({
					trigger: {},
					'sso-login': { audiences: ['sso-client'] },
				});
				expect(source.config['sso-login']?.oidc?.enabled).toBe(false);
			});

			it('keeps a source for the login when an SSO save turns it on during a delete', async () => {
				await save({ enabled: false });
				const { id } = await byIssuer();

				await writeInGap(
					holdAtDecrypt,
					async () => await store.delete(id),
					async () => await save({ enabled: true }),
				);

				const holder = await byIssuer();
				expect((await loadSource(holder.id)).config['sso-login']?.oidc?.enabled).toBe(true);
			});

			it('merges an SSO save into the source that an API create inserts meanwhile', async () => {
				await writeInGap(
					holdAtEncrypt,
					async () =>
						await store.create({
							name: 'Okta triggers',
							issuer: SSO_ISSUER,
							config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
						}),
					async () => await save(),
				);

				expect(await rows.count()).toBe(1);
				const source = await loadSource((await byIssuer()).id);
				expect(source.name).toBe('Okta triggers');
				expect(source.config.surfaces).toEqual({
					trigger: {},
					'sso-login': { audiences: ['sso-client'] },
				});
			});

			// SQLite runs one write transaction at a time, so only Postgres can show this one.
			it('leaves one holder when SSO saves for two issuers overlap', async () => {
				await save();

				await writeInGap(
					holdAtDecrypt,
					async () => await save({ issuer: 'https://first-sso.example.com' }),
					async () => await save({ issuer: 'https://second-sso.example.com' }),
				);

				expect((await store.listBySurface('sso-login')).map((source) => source.issuer)).toEqual([
					'https://second-sso.example.com',
				]);
			});

			it('removes the login that an SSO save writes while the removal waits for it', async () => {
				await writeInGap(
					holdAtEncrypt,
					async () => await save(),
					async () => await store.removeSsoLogin('oidc'),
				);

				expect(await rows.count()).toBe(0);
				expect(await store.listBySurface('sso-login')).toEqual([]);
			});

			it('keeps the login of a save that commits its settings while a conditional removal waits', async () => {
				const settings = Container.get(SettingsRepository);
				const key = 'trusted-source-store-test.settings';
				let removal: SsoLoginSourceChange[] | undefined = [];

				await writeInGap(
					holdAtEncrypt,
					// As an SSO save: the source and the settings row in one transaction.
					async () => {
						const written = await Container.get(TransactionRunner).run({}, async (ctx) => {
							const result = await store.saveSsoLoginInTransaction(
								{ name: 'SSO (OIDC)', issuer: SSO_ISSUER, protocol: 'oidc', config: ssoConfig() },
								ctx,
							);
							await settings.upsertByKey(key, '{}', false, ctx);
							return result;
						});
						await written.invalidateCache();
					},
					// As the start: remove the login only while no settings row exists.
					async () => {
						removal = await store.removeSsoLoginIf(
							'oidc',
							async (ctx) => (await settings.findByKeyInContext(key, ctx)) === null,
						);
					},
				);

				expect(removal).toBeUndefined();
				expect(ids(await store.listBySurface('sso-login'))).toEqual([(await byIssuer()).id]);
			});
		});
	});

	describe('saveSsoLogin for SAML', () => {
		const SAML_ISSUER = 'https://idp.example.com/saml';
		const OTHER_ISSUER = 'https://other-idp.example.com/saml';
		const samlConfig = (metadata = '<md:EntityDescriptor/>'): TrustedSourceConfigInput => ({
			version: 3,
			authentication: { type: 'saml' },
			surfaces: { 'sso-login': {} },
			'sso-login': { saml: { enabled: true, metadata } },
		});
		const saveSaml = async (issuer = SAML_ISSUER, metadata?: string) =>
			await store.saveSsoLogin({
				name: 'SSO (SAML)',
				issuer,
				protocol: 'saml',
				config: samlConfig(metadata),
			});
		const saveOidc = async (issuer: string) =>
			await store.saveSsoLogin({
				name: 'SSO (OIDC)',
				issuer,
				protocol: 'oidc',
				config: {
					version: 3,
					authentication: { type: 'oauth2' },
					surfaces: { 'sso-login': { audiences: ['sso-client'] } },
					'sso-login': {
						oidc: {
							discoveryEndpoint: `${issuer}/.well-known/openid-configuration`,
							clientId: 'sso-client',
							clientSecret: 'sso-secret',
						},
					},
				},
			});
		const samlRow = async (issuer = SAML_ISSUER) => await rows.findOneByOrFail({ issuer });

		it('creates a source of the SAML type and replaces its metadata on the next save', async () => {
			await saveSaml();
			const { id } = await samlRow();

			await saveSaml(SAML_ISSUER, '<md:EntityDescriptor>new</md:EntityDescriptor>');

			expect(await rows.count()).toBe(1);
			expect(await samlRow()).toMatchObject({
				id,
				name: 'SSO (SAML)',
				type: 'saml',
				managedBy: 'admin',
			});
			const { config } = await loadSource(id);
			expect(config.authentication).toEqual({ type: 'saml' });
			expect(config.surfaces).toEqual({ 'sso-login': {} });
			expect(config['sso-login']?.saml).toMatchObject({
				enabled: true,
				metadata: '<md:EntityDescriptor>new</md:EntityDescriptor>',
			});
		});

		it('adds the SAML login to an OAuth2 source with the same issuer and keeps everything else', async () => {
			const oauth2 = await store.create({
				name: 'Okta triggers',
				issuer: SAML_ISSUER,
				config: {
					version: 3,
					authentication: {
						type: 'oauth2',
						client: { kind: 'registered', clientId: 'trigger-client', clientSecret: 'trig' },
					},
					surfaces: { trigger: { audiences: ['n8n-triggers'] } },
				},
			});
			await rows.update({ id: oauth2.id }, { status: 'healthy', metadata: '{"documents":[]}' });

			await saveSaml();

			expect(await rows.count()).toBe(1);
			expect(await rows.findOneByOrFail({ id: oauth2.id })).toMatchObject({
				name: 'Okta triggers',
				type: 'oauth2',
				status: 'healthy',
				metadata: '{"documents":[]}',
			});
			const { config } = await loadSource(oauth2.id);
			expect(config.authentication).toMatchObject({
				type: 'oauth2',
				client: { clientId: 'trigger-client' },
			});
			expect(config.surfaces).toEqual({
				trigger: { audiences: ['n8n-triggers'] },
				'sso-login': {},
			});
			expect(config['sso-login']).toEqual({
				saml: expect.objectContaining({ enabled: true, metadata: '<md:EntityDescriptor/>' }),
			});
		});

		it('refuses a delete of an OAuth2 source while the SAML login it holds is on', async () => {
			const oauth2 = await store.create({
				name: 'Okta triggers',
				issuer: SAML_ISSUER,
				config: { version: 3, authentication: { type: 'oauth2' }, surfaces: { trigger: {} } },
			});
			await saveSaml();

			await expect(store.delete(oauth2.id)).rejects.toThrow(SsoTrustedSourceModificationError);
			expect(await rows.findOneBy({ id: oauth2.id })).not.toBeNull();
		});

		it('keeps the OIDC login and its audience when the SAML login joins the same source', async () => {
			await saveOidc(SAML_ISSUER);

			await saveSaml();

			expect(await rows.count()).toBe(1);
			const source = await loadSource((await samlRow()).id);
			expect(source).toMatchObject({ name: 'SSO (OIDC)', type: 'oauth2' });
			expect(source.config.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] } });
			expect(source.config['sso-login']).toEqual({
				oidc: expect.objectContaining({ clientId: 'sso-client', clientSecret: 'sso-secret' }),
				saml: expect.objectContaining({ metadata: '<md:EntityDescriptor/>' }),
			});
		});

		it('gives a source of the SAML type the OAuth2 authentication when the OIDC login joins it', async () => {
			await saveSaml();
			const { id } = await samlRow();
			// As a discovery run leaves a source that has nothing to discover.
			await rows.update(
				{ id },
				{
					status: 'healthy',
					metadata: '{"version":1,"documents":[]}',
					discoveryClaimToken: 'run-on-the-old-config',
					discoveryClaimedAt: new Date(),
				},
			);

			await saveOidc(SAML_ISSUER);

			expect(await rows.count()).toBe(1);
			expect(await rows.findOneByOrFail({ id })).toMatchObject({
				name: 'SSO (SAML)',
				type: 'oauth2',
				status: 'unchecked',
				metadata: null,
				discoveryClaimToken: null,
				discoveryClaimedAt: null,
			});
			const source = await loadSource(id);
			expect(source.type).toBe('oauth2');
			expect(source.config.authentication).toMatchObject({
				type: 'oauth2',
				discovery: { mode: 'auto' },
				keys: { kind: 'jwks-uri' },
			});
			expect(source.config.surfaces).toEqual({ 'sso-login': { audiences: ['sso-client'] } });
			expect(source.config['sso-login']).toEqual({
				oidc: expect.objectContaining({ clientId: 'sso-client' }),
				saml: expect.objectContaining({ metadata: '<md:EntityDescriptor/>' }),
			});
		});

		it('replaces the trigger client of a source of the SAML type on the next OIDC save', async () => {
			const saveOidcOnTriggers = async (clientSecret: string) => {
				const trigger = oidcTriggerFor({ clientId: 'sso-client', clientSecret });
				return await store.saveSsoLogin({
					name: 'SSO (OIDC)',
					issuer: SAML_ISSUER,
					protocol: 'oidc',
					config: {
						version: 3,
						authentication: { type: 'oauth2', client: trigger.client },
						surfaces: { 'sso-login': { audiences: ['sso-client'] }, trigger: trigger.surface },
						'sso-login': {
							oidc: {
								discoveryEndpoint: `${SAML_ISSUER}/.well-known/openid-configuration`,
								clientId: 'sso-client',
								clientSecret,
								givenTriggerSettings: ['surface', 'client'],
							},
						},
					},
				});
			};
			await saveSaml();
			const { id } = await samlRow();

			await saveOidcOnTriggers('old-secret');
			await saveOidcOnTriggers('new-secret');

			const source = await loadSource(id);
			expect(source.config.authentication).toMatchObject({
				type: 'oauth2',
				client: { kind: 'registered', clientId: 'sso-client', clientSecret: 'new-secret' },
			});
			expect(source.config['sso-login']?.oidc?.givenTriggerSettings).toEqual(['surface', 'client']);
		});

		it('deletes the old source of the SAML type when the identity provider changes', async () => {
			await saveSaml();
			const old = await samlRow();

			await saveSaml(OTHER_ISSUER);

			expect(await rows.findOneBy({ id: old.id })).toBeNull();
			expect(await samlRow(OTHER_ISSUER)).toMatchObject({ name: 'SSO (SAML)', type: 'saml' });
			expect(ids(await store.listBySurface('sso-login'))).toEqual([
				(await samlRow(OTHER_ISSUER)).id,
			]);
		});

		it.each([
			{ taken: [], expected: 'SSO (SAML) 2' },
			{ taken: ['SSO (SAML) 2'], expected: 'SSO (SAML) 3' },
			{
				// The numbers 2 to 20 are taken.
				taken: Array.from({ length: 19 }, (_, index) => `SSO (SAML) ${index + 2}`),
				expected: 'SSO (SAML) 21',
			},
		])(
			'names the new source "$expected" when the old source keeps the name',
			async ({ taken, expected }) => {
				for (const name of taken) await seedRow({ name });
				await saveSaml();
				// The OIDC login keeps the old source, and its name, after the SAML login leaves it.
				await saveOidc(SAML_ISSUER);
				const old = await samlRow();

				await saveSaml(OTHER_ISSUER);

				const kept = await loadSource(old.id);
				expect(kept.name).toBe('SSO (SAML)');
				expect(kept.config['sso-login']).toEqual({
					oidc: expect.objectContaining({ clientId: 'sso-client' }),
				});
				expect(await samlRow(OTHER_ISSUER)).toMatchObject({ name: expected, type: 'saml' });
			},
		);

		it('removeSsoLogin deletes the source of the SAML type and keeps the OIDC login', async () => {
			const saml = await saveSaml();
			const oidc = await saveOidc('https://oidc.example.com');
			// Prime the list, so the test fails if the removal stops invalidating it.
			expect(ids(await store.listBySurface('sso-login'))).toEqual([saml.id, oidc.id].sort());

			expect(await store.removeSsoLogin('saml')).toEqual([
				{ id: saml.id, issuer: SAML_ISSUER, change: 'deleted' },
			]);

			expect(await rows.findOneBy({ issuer: SAML_ISSUER })).toBeNull();
			expect(ids(await store.listBySurface('sso-login'))).toEqual([oidc.id]);
			// No source holds the SAML login now, so the next removal writes nothing.
			expect(await store.removeSsoLogin('saml')).toEqual([]);
		});

		describe('findSsoLoginSource', () => {
			it('gives the source that holds the login of the protocol', async () => {
				await saveSaml();
				const { id } = await samlRow();

				expect(await store.findSsoLoginSource('saml')).toMatchObject({
					id,
					issuer: SAML_ISSUER,
					type: 'saml',
				});
				expect(await store.findSsoLoginSource('oidc')).toBeUndefined();
			});

			it('gives no source when more than one holds the login', async () => {
				await saveSaml();
				// Only a write that is not an SSO save can leave a second holder.
				await seedRow({
					type: 'saml',
					configVersion: 3,
					config: await cipher.encryptV2(trustedSourceConfigSchemaFor('admin').parse(samlConfig())),
				});

				expect(await store.findSsoLoginSource('saml')).toBeUndefined();
			});
		});

		it.each(['update', 'delete'] as const)(
			'refuses an API %s of a source of the SAML type',
			async (action) => {
				await saveSaml();
				const { id } = await samlRow();

				await expect(
					action === 'update' ? store.update(id, { name: 'Renamed' }) : store.delete(id),
				).rejects.toThrow(SamlTrustedSourceModificationError);
				expect(await rows.findOneByOrFail({ id })).toMatchObject({ name: 'SSO (SAML)' });
			},
		);
	});

	describe('listDue', () => {
		it('returns only the due sources, unchecked first, then never checked, then oldest', async () => {
			const healthyStale = await seedRow({
				status: 'healthy',
				lastCheckedAt: secondsAgo(2 * 3600),
			});
			await seedRow({ status: 'error', lastCheckedAt: secondsAgo(60) });
			const errorStale = await seedRow({ status: 'error', lastCheckedAt: secondsAgo(6 * 60) });
			await seedRow({ status: 'healthy', lastCheckedAt: secondsAgo(30 * 60) });
			const neverChecked = await seedRow({ status: 'healthy', lastCheckedAt: null });
			const unchecked = await seedRow({ status: 'unchecked', lastCheckedAt: secondsAgo(10) });

			const due = await store.listDue(10);

			expect(due.map((source) => source.id)).toEqual([
				unchecked.id,
				neverChecked.id,
				healthyStale.id,
				errorStale.id,
			]);
		});

		it('stops at the limit and skips rows that do not load', async () => {
			const unchecked = await seedRow();
			const neverChecked = await seedRow({ status: 'healthy', lastCheckedAt: null });
			await seedRow({ status: 'healthy', lastCheckedAt: secondsAgo(2 * 3600) });
			await seedRow({ status: 'unchecked', config: 'garbage' });

			expect((await store.listDue(3)).map((source) => source.id)).toEqual([
				unchecked.id,
				neverChecked.id,
			]);
		});
	});

	describe('upgradeStoredConfigs', () => {
		const storedDocument = async (id: string) =>
			JSON.parse(await cipher.decryptV2((await rows.findOneByOrFail({ id })).config));
		// A system row as 2.44 seeded it, before the apps surface existed.
		const v1SystemWithoutApps = async (surfaces?: Parameters<typeof minimalConfig>[0]) =>
			await cipher.encryptV2(trustedSourceConfigSchemaFor('system').parse(minimalConfig(surfaces)));

		it('rewrites admin and system rows to the latest version and keeps their other state', async () => {
			const user = await createOwner();
			const v1Jit = trustedSourceConfigSchemaFor('admin').parse({
				...minimalConfig(),
				identity: {
					provision: { human: 'jit' },
					roleMapping: { mode: 'on-provision', fallbackInstanceRole: 'global:member' },
				},
			});
			const admin = await seedRow({
				config: await cipher.encryptV2(v1Jit),
				status: 'healthy',
				lastCheckedAt: secondsAgo(60),
				metadata: JSON.stringify({ version: 1, documents: [] }),
			});
			const system = await seedRow({
				managedBy: 'system',
				config: await v1SystemWithoutApps({
					'public-api': {},
					trigger: { audiences: ['custom-audience'] },
				}),
			});
			await bindings.save(
				bindings.create({
					sourceId: admin.id,
					subject: 'alice',
					userId: user.id,
					provenance: 'jit',
					status: 'active',
					lastSeenAt: null,
				}),
			);

			expect(await store.upgradeStoredConfigs()).toBe(2);

			for (const row of [admin, system]) {
				const after = await rows.findOneByOrFail({ id: row.id });
				expect(after).toMatchObject({
					configVersion: 3,
					status: row.status,
					lastCheckedAt: row.lastCheckedAt,
					metadata: row.metadata,
				});
				expect(await storedDocument(row.id)).toMatchObject({ version: 3 });
			}
			const adminDocument = await storedDocument(admin.id);
			expect(adminDocument.identity.provision).toEqual({ person: 'jit', service: 'off' });
			expect(adminDocument.surfaces).toEqual({ 'public-api': {} });
			expect((await storedDocument(system.id)).surfaces).toEqual({
				'public-api': {},
				trigger: { audiences: ['custom-audience'] },
				apps: {},
				'mcp-servers': {},
			});
			expect(await bindings.countBy({ sourceId: admin.id })).toBe(1);
		});

		it('reads a system row without the apps and mcp-servers surfaces as one that serves them', async () => {
			const system = await seedRow({ managedBy: 'system', config: await v1SystemWithoutApps() });

			expect((await loadSource(system.id)).config.surfaces).toEqual({
				'public-api': {},
				apps: {},
				'mcp-servers': {},
			});
		});

		it('drops a cached copy of an upgraded row', async () => {
			const row = await seedRow();
			await store.getById(row.id);
			const deleteMany = vi.spyOn(cacheService, 'deleteMany');

			await store.upgradeStoredConfigs();

			expect(deleteMany).toHaveBeenCalledWith(
				expect.arrayContaining([
					`{trusted-source}:enc:id:${row.id}`,
					`{trusted-source}:enc:issuer:${row.issuer}`,
					'{trusted-source}:enc:all',
				]),
			);
		});

		it('keeps upgrading when the cache cannot be invalidated', async () => {
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			vi.spyOn(cacheService, 'deleteMany').mockRejectedValueOnce(new Error('cache down'));
			const first = await seedRow();
			const second = await seedRow();

			expect(await store.upgradeStoredConfigs()).toBe(2);

			for (const row of [first, second]) {
				expect((await rows.findOneByOrFail({ id: row.id })).configVersion).toBe(3);
			}
			expect(warn).toHaveBeenCalledWith(
				'Config upgraded but the cache could not be invalidated',
				expect.objectContaining({ error: expect.objectContaining({ message: 'cache down' }) }),
			);
		});

		it('neither counts nor invalidates a row whose conditional write lost', async () => {
			await seedRow();
			vi.spyOn(Container.get(TrustedSourceRepository), 'upgradeConfig').mockResolvedValueOnce(
				false,
			);
			const deleteMany = vi.spyOn(cacheService, 'deleteMany');

			expect(await store.upgradeStoredConfigs()).toBe(0);

			expect(deleteMany).not.toHaveBeenCalled();
		});

		it('changes nothing when every row is at the latest version', async () => {
			await seedRow();
			await store.upgradeStoredConfigs();
			const before = await rows.find();

			expect(await store.upgradeStoredConfigs()).toBe(0);

			expect(await rows.find()).toEqual(before);
		});

		it('logs and skips a row it cannot read, and upgrades the others', async () => {
			const warn = vi.spyOn(Container.get(Logger), 'warn');
			const bad = await seedRow({ config: 'garbage' });
			const good = await seedRow();

			expect(await store.upgradeStoredConfigs()).toBe(1);

			expect(await rows.findOneByOrFail({ id: bad.id })).toMatchObject({
				configVersion: 1,
				config: 'garbage',
			});
			expect((await rows.findOneByOrFail({ id: good.id })).configVersion).toBe(3);
			expect(warn).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ id: bad.id }),
			);
		});

		it('does not overwrite a row that moved on since it was read', async () => {
			const row = await seedRow();
			// An admin save lands between the read and the write.
			await store.update(row.id, { config: minimalConfig({ 'instance-mcp': {} }) });
			const saved = await rows.findOneByOrFail({ id: row.id });

			const written = await Container.get(TrustedSourceRepository).upgradeConfig(
				row.id,
				1,
				{ config: row.config, configVersion: 2 },
				{},
			);

			expect(written).toBe(false);
			expect((await rows.findOneByOrFail({ id: row.id })).config).toBe(saved.config);
		});
	});

	describe('guards', () => {
		it.each(['update', 'delete'] as const)('%s refuses a system-managed row', async (action) => {
			const row = await seedRow({ managedBy: 'system' });

			const call =
				action === 'update' ? store.update(row.id, { name: 'Renamed' }) : store.delete(row.id);
			await expect(call).rejects.toThrow(SystemTrustedSourceModificationError);

			expect(await rows.findOneByOrFail({ id: row.id })).toMatchObject({ name: row.name });
		});

		it.each(['update', 'delete'] as const)(
			'%s throws NotFoundError for an unknown id',
			async (action) => {
				const call =
					action === 'update'
						? store.update('missing', { name: 'Renamed' })
						: store.delete('missing');

				await expect(call).rejects.toThrow(NotFoundError);
			},
		);
	});
});
