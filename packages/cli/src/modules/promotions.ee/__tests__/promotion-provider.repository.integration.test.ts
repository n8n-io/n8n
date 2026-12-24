import { testDb, testModules } from '@n8n/backend-test-utils';
import { BaseRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionConflictError } from '../database/promotion-conflict.error';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionProviderRepository } from '../database/repositories/promotion-provider.repository';

describe('PromotionProviderRepository', () => {
	let repository: PromotionProviderRepository;
	let environmentRepository: PromotionEnvironmentRepository;
	let providerRows: Repository<PromotionProvider>;

	beforeAll(async () => {
		await testModules.loadModules(['promotions']);
		await testDb.init();

		repository = Container.get(PromotionProviderRepository);
		environmentRepository = Container.get(PromotionEnvironmentRepository);
		providerRows = Container.get(DataSource).getRepository(PromotionProvider);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	beforeEach(async () => {
		await Container.get(DataSource).getRepository(PromotionEnvironment).delete({});
		await providerRows.delete({});
	});

	const sampleProvider = (
		overrides: Partial<
			Pick<PromotionProvider, 'name' | 'type' | 'authType' | 'config' | 'auth'>
		> = {},
	) => ({
		name: 'GitLab',
		type: 'gitlab' as const,
		authType: 'token' as const,
		config: { schemaVersion: 1 as const, baseUrl: 'https://gitlab.example.com' },
		auth: 'encrypted-token',
		...overrides,
	});

	it('composes BaseRepository instead of extending it', () => {
		expect(repository).not.toBeInstanceOf(BaseRepository);
	});

	describe('insertProvider and findById', () => {
		it('generates an id via entity hooks and reads the saved provider back', async () => {
			const inserted = await repository.insertProvider(sampleProvider(), {});

			expect(inserted).toBeInstanceOf(PromotionProvider);
			expect(inserted.id).toBeTruthy();
			expect(inserted.name).toBe('GitLab');
			expect(inserted.type).toBe('gitlab');
			expect(inserted.authType).toBe('token');
			expect(inserted.config).toEqual({
				schemaVersion: 1,
				baseUrl: 'https://gitlab.example.com',
			});
			expect(inserted.auth).toBe('encrypted-token');
			expect(await repository.findById(inserted.id, {})).toEqual(inserted);
		});

		it('returns null when no provider exists for the given id', async () => {
			await repository.insertProvider(sampleProvider({ name: 'Other' }), {});

			await expect(repository.findById('missing-id', {})).resolves.toBeNull();
		});
	});

	describe('updateProvider', () => {
		it('updates the requested columns of the target provider only', async () => {
			const target = await repository.insertProvider(sampleProvider({ name: 'Target' }), {});
			const untouched = await repository.insertProvider(sampleProvider({ name: 'Untouched' }), {});

			await repository.updateProvider(
				target.id,
				{
					name: 'Renamed',
					config: { schemaVersion: 1, baseUrl: 'https://gitlab.other.example.com' },
					auth: 'new-encrypted-token',
				},
				{},
			);

			expect(await providerRows.findOneByOrFail({ id: target.id })).toMatchObject({
				name: 'Renamed',
				type: 'gitlab',
				authType: 'token',
				config: { schemaVersion: 1, baseUrl: 'https://gitlab.other.example.com' },
				auth: 'new-encrypted-token',
			});
			expect(await providerRows.findOneByOrFail({ id: untouched.id })).toEqual(untouched);
		});
	});

	describe('updateProviderIfUnchanged', () => {
		it('updates and returns true when config and auth still match', async () => {
			const inserted = await repository.insertProvider(sampleProvider(), {});

			const updated = await repository.updateProviderIfUnchanged(
				inserted.id,
				{ config: inserted.config, auth: inserted.auth },
				{
					name: 'Updated',
					config: { schemaVersion: 1, baseUrl: 'https://gitlab.next.example.com' },
					auth: 'rotated-token',
				},
				{},
			);

			expect(updated).toBe(true);
			expect(await providerRows.findOneByOrFail({ id: inserted.id })).toMatchObject({
				name: 'Updated',
				config: { schemaVersion: 1, baseUrl: 'https://gitlab.next.example.com' },
				auth: 'rotated-token',
			});
		});

		it('returns false and leaves the row unchanged when auth changed', async () => {
			const inserted = await repository.insertProvider(sampleProvider(), {});

			const updated = await repository.updateProviderIfUnchanged(
				inserted.id,
				{ config: inserted.config, auth: 'stale-token' },
				{ name: 'Stale write', auth: 'losing-token' },
				{},
			);

			expect(updated).toBe(false);
			expect(await providerRows.findOneByOrFail({ id: inserted.id })).toEqual(inserted);
		});

		it('returns false and leaves the row unchanged when config changed', async () => {
			const inserted = await repository.insertProvider(sampleProvider(), {});

			const updated = await repository.updateProviderIfUnchanged(
				inserted.id,
				{
					config: { schemaVersion: 1, baseUrl: 'https://stale.example.com' },
					auth: inserted.auth,
				},
				{ name: 'Stale write', auth: 'losing-token' },
				{},
			);

			expect(updated).toBe(false);
			expect(await providerRows.findOneByOrFail({ id: inserted.id })).toEqual(inserted);
		});
	});

	describe('deleteProvider', () => {
		it('deletes an unused provider and returns false when already missing', async () => {
			const inserted = await repository.insertProvider(sampleProvider({ name: 'Target' }), {});
			const untouched = await repository.insertProvider(sampleProvider({ name: 'Untouched' }), {});

			await expect(repository.deleteProvider(inserted.id, {})).resolves.toBe(true);
			expect(await providerRows.findOneBy({ id: inserted.id })).toBeNull();
			expect(await providerRows.findOneByOrFail({ id: untouched.id })).toEqual(untouched);
			await expect(repository.deleteProvider(inserted.id, {})).resolves.toBe(false);
		});

		it('refuses to delete a provider that an environment still references', async () => {
			const inserted = await repository.insertProvider(sampleProvider(), {});
			await environmentRepository.insertEnvironment(
				{
					name: 'Production',
					scope: 'projects',
					providerId: inserted.id,
					remote: { schemaVersion: 1, remoteUrl: 'https://gitlab.example.com/org/repo.git' },
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
				},
				{},
			);

			const deletion = repository.deleteProvider(inserted.id, {});
			if (Container.get(DataSource).options.type === 'postgres') {
				await expect(deletion).rejects.toThrow();
			} else {
				await expect(deletion).rejects.toThrow(PromotionConflictError);
			}
			expect(await providerRows.findOneBy({ id: inserted.id })).not.toBeNull();
		});
	});

	describe('listProviders', () => {
		it('paginates providers ordered by id ascending', async () => {
			const created = [
				await repository.insertProvider(sampleProvider({ name: 'First' }), {}),
				await repository.insertProvider(sampleProvider({ name: 'Second' }), {}),
				await repository.insertProvider(sampleProvider({ name: 'Third' }), {}),
			];
			const sortedIds = created.map((provider) => provider.id).sort();

			const page = await repository.listProviders({ offset: 1, limit: 1 }, {});

			expect(page.count).toBe(3);
			expect(page.data.map((provider) => provider.id)).toEqual([sortedIds[1]]);
		});

		it.each([0, -1])('returns the count with an empty page when limit is %i', async (limit) => {
			await repository.insertProvider(sampleProvider({ name: 'First' }), {});
			await repository.insertProvider(sampleProvider({ name: 'Second' }), {});

			const result = await repository.listProviders({ offset: 0, limit }, {});

			expect(result).toEqual({ count: 2, data: [] });
		});
	});

	it('routes reads and writes through the supplied transaction and rolls back on failure', async () => {
		const existing = await repository.insertProvider(sampleProvider({ name: 'Existing' }), {});
		const failure = new Error('Roll back provider changes');

		await expect(
			Container.get(TransactionRunner).run({}, async (ctx) => {
				const added = await repository.insertProvider(sampleProvider({ name: 'Added' }), ctx);
				expect(await repository.findById(added.id, ctx)).toEqual(added);
				expect((await repository.listProviders({ offset: 0, limit: 10 }, ctx)).count).toBe(2);
				expect(await repository.listProviders({ offset: 0, limit: 0 }, ctx)).toEqual({
					count: 2,
					data: [],
				});

				await repository.updateProvider(added.id, { name: 'Updated in tx' }, ctx);
				const casUpdated = await repository.updateProviderIfUnchanged(
					added.id,
					{ config: added.config, auth: added.auth },
					{ auth: 'tx-token' },
					ctx,
				);
				expect(casUpdated).toBe(true);
				expect(await repository.deleteProvider(existing.id, ctx)).toBe(true);
				expect(await repository.findById(existing.id, ctx)).toBeNull();
				throw failure;
			}),
		).rejects.toBe(failure);

		expect(await providerRows.find()).toEqual([existing]);
	});
});
