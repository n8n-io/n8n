import type { DatabaseConfig } from '@n8n/config';
import {
	BaseRepository,
	BinaryDataFile,
	DbLock,
	DbLockService,
	type OperationContext,
	type TransactionRunner,
} from '@n8n/db';
import { ConflictError } from '@n8n/errors';
import {
	MoreThanOrEqual,
	type DataSource,
	type EntityManager,
	type SelectQueryBuilder,
	type UpdateResult,
} from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { AppVersion } from '../../versions/app-version.entity';
import { AppArtifact, type AppArtifactRef } from '../app-artifact.entity';
import { AppArtifactRepository } from '../app-artifact.repository';

const appId = '11111111-1111-4111-8111-111111111111';
const ROOT: OperationContext = {};

function createUnusedQueryBuilder(result: AppArtifact[]) {
	const subQuery = mock<SelectQueryBuilder<AppVersion>>();
	subQuery.select.mockReturnValue(subQuery);
	subQuery.from.mockReturnValue(subQuery);
	subQuery.where.mockReturnValue(subQuery);
	subQuery.getQuery.mockReturnValue('(SELECT 1 FROM app_version version)');

	const query = mock<SelectQueryBuilder<AppArtifact>>();
	query.subQuery.mockReturnValue(subQuery as never);
	query.where.mockReturnValue(query);
	query.andWhere.mockReturnValue(query);
	query.orderBy.mockReturnValue(query);
	query.take.mockReturnValue(query);
	query.getMany.mockResolvedValue(result);

	return { query, subQuery };
}

function setup() {
	const manager = mock<EntityManager>();
	const dataSource = mock<DataSource>({ manager });
	const repository = new AppArtifactRepository(dataSource, mock<TransactionRunner>());
	const artifact = mock<AppArtifact>({
		id: 7,
		appId,
		storedAt: 'db',
		storageKey: 'artifact-key',
		sizeBytes: 12,
		uploadStatus: 'pending',
	});
	const ref: AppArtifactRef = {
		id: artifact.id,
		appId: artifact.appId,
		storageKey: artifact.storageKey,
	};
	return { repository, manager, dataSource, artifact, ref };
}

describe('AppArtifactRepository', () => {
	it('composes BaseRepository instead of extending it', () => {
		const { repository } = setup();

		expect(repository).not.toBeInstanceOf(BaseRepository);
	});

	it('reserves a pending artifact row', async () => {
		const { repository, manager, artifact } = setup();
		manager.save.mockResolvedValueOnce(artifact);

		const result = await repository.reserve(
			appId,
			{ storedAt: 'fs', storageKey: 'apps/artifacts/a.tgz' },
			42,
			ROOT,
		);

		expect(result).toBe(artifact);
		expect(manager.save).toHaveBeenCalledExactlyOnceWith(AppArtifact, {
			storedAt: 'fs',
			storageKey: 'apps/artifacts/a.tgz',
			appId,
			sizeBytes: 42,
			uploadStatus: 'pending',
		});
	});

	it.each([
		{ sum: 250, expected: 250 },
		{ sum: null, expected: 0 },
	])('returns $expected when total artifact size sum is $sum', async ({ sum, expected }) => {
		const { repository, manager } = setup();
		manager.sum.mockResolvedValueOnce(sum);

		expect(await repository.totalSize(ROOT)).toBe(expected);
		expect(manager.sum).toHaveBeenCalledExactlyOnceWith(AppArtifact, 'sizeBytes');
	});

	it('finds an artifact by id', async () => {
		const { repository, manager, artifact } = setup();
		manager.findOneBy.mockResolvedValueOnce(artifact);

		expect(await repository.findArtifact(7, ROOT)).toBe(artifact);
		expect(manager.findOneBy).toHaveBeenCalledExactlyOnceWith(AppArtifact, { id: 7 });
	});

	it.each([1, 0])('completes a pending upload when %i rows match', async (affected) => {
		const { repository, manager, ref } = setup();
		const oldestAllowed = new Date('2026-01-01T00:00:00.000Z');
		manager.update.mockResolvedValueOnce(mock<UpdateResult>({ affected }));

		expect(await repository.completeUpload(ref, oldestAllowed, ROOT)).toBe(affected === 1);
		expect(manager.update).toHaveBeenCalledExactlyOnceWith(
			AppArtifact,
			{
				id: ref.id,
				appId: ref.appId,
				storageKey: ref.storageKey,
				uploadStatus: 'pending',
				createdAt: MoreThanOrEqual(oldestAllowed),
			},
			{ uploadStatus: 'completed' },
		);
	});

	it.each([true, false])('returns %s when checking artifact references', async (exists) => {
		const { repository, manager } = setup();
		manager.exists.mockResolvedValueOnce(exists);

		expect(await repository.isReferenced(7, ROOT)).toBe(exists);
		expect(manager.exists).toHaveBeenCalledExactlyOnceWith(AppVersion, {
			where: [{ sourceArtifactId: 7 }, { bundleArtifactId: 7 }],
		});
	});

	it('inserts binary data content for a pending database artifact', async () => {
		const { repository, manager, artifact, ref } = setup();
		const body = Buffer.from('gzip-bytes');
		manager.findOneBy.mockResolvedValueOnce(artifact);

		await repository.storeDatabaseContent(ref, body, ROOT);

		expect(manager.findOneBy).toHaveBeenCalledExactlyOnceWith(AppArtifact, {
			id: ref.id,
			appId: ref.appId,
			storageKey: ref.storageKey,
			storedAt: 'db',
			uploadStatus: 'pending',
		});
		expect(manager.insert).toHaveBeenCalledExactlyOnceWith(BinaryDataFile, {
			fileId: artifact.storageKey,
			sourceType: 'app_artifact',
			sourceId: '7',
			data: body,
			fileSize: body.length,
			mimeType: 'application/gzip',
			fileName: 'artifact.tgz',
		});
	});

	it('throws ConflictError when storing content for an expired database artifact', async () => {
		const { repository, manager, ref } = setup();
		manager.findOneBy.mockResolvedValueOnce(null);

		const result = repository.storeDatabaseContent(ref, Buffer.from('x'), ROOT);

		await expect(result).rejects.toThrow(ConflictError);
		await expect(result).rejects.toThrow('App artifact upload expired. Save the artifact again.');
		expect(manager.insert).not.toHaveBeenCalled();
	});

	it('finds unused artifacts after the cursor id', async () => {
		const { repository, manager, artifact } = setup();
		const pendingBefore = new Date('2026-01-01T00:00:00.000Z');
		const { query, subQuery } = createUnusedQueryBuilder([artifact]);
		manager.createQueryBuilder.mockReturnValueOnce(query as never);

		expect(await repository.findUnused(pendingBefore, 3, ROOT)).toEqual([artifact]);

		expect(manager.createQueryBuilder).toHaveBeenCalledExactlyOnceWith(AppArtifact, 'artifact');
		expect(subQuery.select).toHaveBeenCalledExactlyOnceWith('1');
		expect(subQuery.from).toHaveBeenCalledExactlyOnceWith(AppVersion, 'version');
		expect(subQuery.where).toHaveBeenCalledExactlyOnceWith(
			'version.sourceArtifactId = artifact.id OR version.bundleArtifactId = artifact.id',
		);
		expect(query.where).toHaveBeenCalledExactlyOnceWith(
			'NOT EXISTS (SELECT 1 FROM app_version version)',
		);
		expect(query.andWhere).toHaveBeenNthCalledWith(1, 'artifact.id > :afterId', { afterId: 3 });
		expect(query.andWhere).toHaveBeenNthCalledWith(
			2,
			'(artifact.uploadStatus = :completed OR artifact.createdAt < :pendingBefore)',
			{ completed: 'completed', pendingBefore },
		);
		expect(query.orderBy).toHaveBeenCalledExactlyOnceWith('artifact.id', 'ASC');
		expect(query.take).toHaveBeenCalledExactlyOnceWith(100);
		expect(query.getMany).toHaveBeenCalledOnce();
	});

	it('deletes an unused artifact matching id, appId, and storageKey', async () => {
		const { repository, manager, ref } = setup();

		await repository.removeUnused(ref, ROOT);

		expect(manager.delete).toHaveBeenCalledExactlyOnceWith(AppArtifact, {
			id: ref.id,
			appId: ref.appId,
			storageKey: ref.storageKey,
		});
	});

	it('routes all queries through the active transaction manager', async () => {
		const { repository, manager: baseManager, dataSource, artifact, ref } = setup();
		const txManager = mock<EntityManager>();
		baseManager.transaction = vi.fn(
			async (fn: (tx: EntityManager) => Promise<unknown>) => await fn(txManager),
		) as never;
		const locks = new DbLockService(dataSource, mock<DatabaseConfig>({ type: 'sqlite' }));

		const pendingBefore = new Date('2026-01-01T00:00:00.000Z');
		const { query } = createUnusedQueryBuilder([artifact]);
		txManager.save.mockResolvedValueOnce(artifact);
		txManager.sum.mockResolvedValueOnce(12);
		txManager.findOneBy.mockResolvedValue(artifact);
		txManager.update.mockResolvedValueOnce(mock<UpdateResult>({ affected: 1 }));
		txManager.exists.mockResolvedValueOnce(true);
		txManager.createQueryBuilder.mockReturnValueOnce(query as never);

		await locks.withLockContext(DbLock.APPS_STORAGE, async (ctx) => {
			expect(
				await repository.reserve(appId, { storedAt: 'db', storageKey: 'artifact-key' }, 12, ctx),
			).toBe(artifact);
			expect(await repository.totalSize(ctx)).toBe(12);
			expect(await repository.findArtifact(ref.id, ctx)).toBe(artifact);
			expect(await repository.completeUpload(ref, pendingBefore, ctx)).toBe(true);
			expect(await repository.isReferenced(ref.id, ctx)).toBe(true);
			await repository.storeDatabaseContent(ref, Buffer.from('body'), ctx);
			expect(await repository.findUnused(pendingBefore, 0, ctx)).toEqual([artifact]);
			await repository.removeUnused(ref, ctx);
		});

		expect(txManager.save).toHaveBeenCalledOnce();
		expect(txManager.sum).toHaveBeenCalledOnce();
		expect(txManager.findOneBy).toHaveBeenCalledTimes(2);
		expect(txManager.update).toHaveBeenCalledOnce();
		expect(txManager.exists).toHaveBeenCalledOnce();
		expect(txManager.insert).toHaveBeenCalledOnce();
		expect(txManager.createQueryBuilder).toHaveBeenCalledOnce();
		expect(txManager.delete).toHaveBeenCalledOnce();

		expect(baseManager.save).not.toHaveBeenCalled();
		expect(baseManager.sum).not.toHaveBeenCalled();
		expect(baseManager.findOneBy).not.toHaveBeenCalled();
		expect(baseManager.update).not.toHaveBeenCalled();
		expect(baseManager.exists).not.toHaveBeenCalled();
		expect(baseManager.insert).not.toHaveBeenCalled();
		expect(baseManager.createQueryBuilder).not.toHaveBeenCalled();
		expect(baseManager.delete).not.toHaveBeenCalled();
	});
});
