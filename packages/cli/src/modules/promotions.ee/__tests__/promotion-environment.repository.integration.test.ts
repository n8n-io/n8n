import { testDb, testModules } from '@n8n/backend-test-utils';
import { BaseRepository, TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { v7 as uuidv7 } from 'uuid';

import { PromotionEnvironment } from '../database/entities/promotion-environment.entity';
import { PromotionProvider } from '../database/entities/promotion-provider.entity';
import { PromotionConflictError } from '../database/promotion-conflict.error';
import { PromotionEnvironmentRepository } from '../database/repositories/promotion-environment.repository';
import { PromotionProviderRepository } from '../database/repositories/promotion-provider.repository';

let providerRepository: PromotionProviderRepository;
let environmentRepository: PromotionEnvironmentRepository;

beforeAll(async () => {
	await testModules.loadModules(['promotions']);
	await testDb.init();

	providerRepository = Container.get(PromotionProviderRepository);
	environmentRepository = Container.get(PromotionEnvironmentRepository);
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await Container.get(DataSource).getRepository(PromotionEnvironment).delete({});
	await Container.get(DataSource).getRepository(PromotionProvider).delete({});
});

async function insertProvider(type: 'git' | 'gitlab') {
	return await providerRepository.insertProvider(
		{
			name: type,
			type,
			authType: 'token',
			config:
				type === 'gitlab'
					? { schemaVersion: 1, baseUrl: 'https://gitlab.example.com' }
					: { schemaVersion: 1 },
			auth: `encrypted-${type}`,
		},
		{},
	);
}

async function insertEnvironment(
	providerId: string,
	remote: { schemaVersion: 1; remoteUrl: string } | { schemaVersion: 1; repositoryPath: string },
) {
	return await environmentRepository.insertEnvironment(
		{
			name: 'environment',
			scope: 'projects',
			providerId,
			remote,
			direction: 'promote',
			settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
		},
		{},
	);
}

describe('findExistingIds', () => {
	it('returns only the IDs that still have a row', async () => {
		const provider = await insertProvider('git');
		const environment = await insertEnvironment(provider.id, {
			schemaVersion: 1,
			remoteUrl: 'https://example.com/org/repo.git',
		});
		const deletedId = uuidv7();

		const existing = await environmentRepository.findExistingIds([environment.id, deletedId], {});

		expect(existing).toEqual(new Set([environment.id]));
	});

	it('returns an empty set for an empty list', async () => {
		await expect(environmentRepository.findExistingIds([], {})).resolves.toEqual(new Set());
	});
});

describe('findIdsWithRepositoryPathByProvider', () => {
	it('returns the environments of the provider that store a repository path', async () => {
		const gitlab = await insertProvider('gitlab');
		const otherGitlab = await insertProvider('gitlab');
		const byPath = await insertEnvironment(gitlab.id, {
			schemaVersion: 1,
			repositoryPath: 'platform/workflows',
		});
		await insertEnvironment(gitlab.id, {
			schemaVersion: 1,
			remoteUrl: 'https://gitlab.example.com/platform/legacy.git',
		});
		await insertEnvironment(otherGitlab.id, {
			schemaVersion: 1,
			repositoryPath: 'platform/other',
		});

		const ids = await environmentRepository.findIdsWithRepositoryPathByProvider(gitlab.id, {});

		expect(ids).toEqual([byPath.id]);
	});
});

it('composes BaseRepository instead of extending it', () => {
	expect(environmentRepository).not.toBeInstanceOf(BaseRepository);
});

it('throws PromotionConflictError for a duplicate instance environment direction', async () => {
	const provider = await insertProvider('git');
	const input = {
		name: 'Instance promote',
		scope: 'instance' as const,
		providerId: provider.id,
		remote: { schemaVersion: 1 as const, remoteUrl: 'https://example.com/org/repo.git' },
		direction: 'promote' as const,
		settings: { schemaVersion: 1 as const, baseBranchName: 'main', createBranchOnPromotion: false },
	};
	await environmentRepository.insertEnvironment(input, {});

	await expect(environmentRepository.insertEnvironment(input, {})).rejects.toThrow(
		PromotionConflictError,
	);
});

it('routes reads and writes through the supplied transaction and rolls back on failure', async () => {
	const gitlab = await insertProvider('gitlab');
	const existing = await insertEnvironment(gitlab.id, {
		schemaVersion: 1,
		remoteUrl: 'https://gitlab.example.com/platform/existing.git',
	});
	const failure = new Error('Roll back environment changes');

	await expect(
		Container.get(TransactionRunner).run({}, async (ctx) => {
			const added = await environmentRepository.insertEnvironment(
				{
					name: 'Instance promote',
					scope: 'instance',
					providerId: gitlab.id,
					remote: { schemaVersion: 1, repositoryPath: 'platform/instance' },
					direction: 'promote',
					settings: { schemaVersion: 1, baseBranchName: 'main', createBranchOnPromotion: false },
				},
				ctx,
			);
			expect(added.id).toBeTruthy();
			expect((await environmentRepository.findByIdWithProvider(added.id, ctx))?.provider.id).toBe(
				gitlab.id,
			);
			expect((await environmentRepository.findInstanceEnvironment('promote', ctx))?.id).toBe(
				added.id,
			);
			expect(await environmentRepository.hasProjectEnvironments(ctx)).toBe(true);
			expect(await environmentRepository.countByProviderId(gitlab.id, ctx)).toBe(2);
			expect(await environmentRepository.findExistingIds([added.id, existing.id], ctx)).toEqual(
				new Set([added.id, existing.id]),
			);
			expect(
				await environmentRepository.findIdsWithRepositoryPathByProvider(gitlab.id, ctx),
			).toEqual([added.id]);
			expect(
				(
					await environmentRepository.listEnvironments(
						{ offset: 0, limit: 10, filter: { providerId: gitlab.id } },
						ctx,
					)
				).count,
			).toBe(2);
			expect(
				await environmentRepository.listEnvironments(
					{ offset: 0, limit: 0, filter: { scope: 'instance' } },
					ctx,
				),
			).toEqual({ count: 1, data: [] });
			expect(
				await environmentRepository.updateEnvironment(
					added.id,
					gitlab.id,
					{ name: 'Updated in tx' },
					ctx,
				),
			).toBe(true);
			expect(await environmentRepository.deleteEnvironment(existing.id, ctx)).toBe(true);
			expect(await environmentRepository.findByIdWithProvider(existing.id, ctx)).toBeNull();
			throw failure;
		}),
	).rejects.toBe(failure);

	const stored = await Container.get(DataSource).getRepository(PromotionEnvironment).find();
	expect(stored).toEqual([existing]);
});
