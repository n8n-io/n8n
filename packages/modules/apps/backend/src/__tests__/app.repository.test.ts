import type { Logger } from '@n8n/backend-common';
import { Project, type TransactionRunner } from '@n8n/db';
import { ConflictError } from '@n8n/errors';
import {
	In,
	IsNull,
	QueryFailedError,
	type DataSource,
	type DeleteResult,
	type EntityManager,
	type UpdateResult,
} from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

import { App } from '../app.entity';
import { AppRepository } from '../app.repository';

// Share the transaction adapter loaded by the built BaseRepository.
const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const appId = '11111111-1111-4111-8111-111111111111';

function setup(overrides: Partial<App> = {}) {
	const manager = mock<EntityManager>();
	const txRunner = mock<TransactionRunner>();
	txRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
	const repository = new AppRepository(mock<DataSource>({ manager }), txRunner);
	const app = mock<App>({
		id: appId,
		projectId: 'project-1',
		name: 'Sales',
		namespace: 'sales',
		draftVersionId: null,
		publishedVersionId: null,
		...overrides,
	});
	manager.findOneBy.mockResolvedValue(app);
	manager.update.mockResolvedValue(mock<UpdateResult>({ affected: 1 }));
	manager.delete.mockResolvedValue(mock<DeleteResult>({ affected: 1 }));
	return { repository, manager, txRunner, app };
}

function uniqueConstraintError() {
	return new QueryFailedError(
		'INSERT INTO app ...',
		[],
		Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }),
	);
}

describe('AppRepository', () => {
	it('routes queries through the active transaction manager', async () => {
		const defaultManager = mock<EntityManager>();
		const txManager = mock<EntityManager>();
		const app = mock<App>({ id: appId, projectId: 'project-1', namespace: 'sales' });
		txManager.findOneBy.mockResolvedValue(app);
		txManager.existsBy.mockResolvedValue(true);
		txManager.update.mockResolvedValue(mock<UpdateResult>({ affected: 1 }));
		txManager.delete.mockResolvedValue(mock<DeleteResult>({ affected: 1 }));
		const transaction = vi.fn(
			async (fn: (manager: EntityManager) => Promise<unknown>) => await fn(txManager),
		);
		const dataSource = mock<DataSource>();
		Object.assign(dataSource, { manager: defaultManager, transaction });
		const runner = new TypeOrmTransactionRunner(dataSource, mock<Logger>());
		const repository = new AppRepository(dataSource, runner);

		await runner.run({}, async (ctx) => {
			expect(await repository.findById(appId, ctx)).toBe(app);
			expect(await repository.findInProject('project-1', appId, ctx)).toBe(app);
			expect(await repository.findByNamespace('sales', ctx)).toBe(app);
			expect(await repository.projectExists('project-1', ctx)).toBe(true);
			expect(await repository.setPublishedVersion('project-1', appId, 'v1', ctx)).toBe(app);
			expect(await repository.deleteInProject('project-1', appId, ctx)).toBe(true);
		});

		expect(txManager.findOneBy).toHaveBeenCalledTimes(4);
		expect(txManager.findOneBy).toHaveBeenNthCalledWith(1, App, { id: appId });
		expect(txManager.findOneBy).toHaveBeenNthCalledWith(2, App, {
			id: appId,
			projectId: 'project-1',
		});
		expect(txManager.findOneBy).toHaveBeenNthCalledWith(3, App, { namespace: 'sales' });
		expect(txManager.findOneBy).toHaveBeenNthCalledWith(4, App, {
			id: appId,
			projectId: 'project-1',
		});
		expect(txManager.existsBy).toHaveBeenCalledExactlyOnceWith(Project, { id: 'project-1' });
		expect(txManager.update).toHaveBeenCalledExactlyOnceWith(
			App,
			{ id: appId, projectId: 'project-1' },
			{ publishedVersionId: 'v1' },
		);
		expect(txManager.delete).toHaveBeenCalledExactlyOnceWith(App, {
			id: appId,
			projectId: 'project-1',
		});
		expect(defaultManager.findOneBy).not.toHaveBeenCalled();
		expect(defaultManager.existsBy).not.toHaveBeenCalled();
		expect(defaultManager.update).not.toHaveBeenCalled();
		expect(defaultManager.delete).not.toHaveBeenCalled();
	});

	it('inserts a new app with the caller-provided id or a generated UUID', async () => {
		const { repository, manager, app } = setup();
		manager.create.mockReturnValue(app as never);

		expect(
			await repository.createApp('project-1', { id: appId, name: 'Sales', namespace: 'sales' }, {}),
		).toBe(app);
		expect(manager.create).toHaveBeenCalledExactlyOnceWith(App, {
			id: appId,
			name: 'Sales',
			namespace: 'sales',
			projectId: 'project-1',
			draftVersionId: null,
			publishedVersionId: null,
		});
		expect(manager.insert).toHaveBeenCalledExactlyOnceWith(App, app);

		manager.create.mockClear();
		manager.insert.mockClear();
		await repository.createApp('project-1', { name: 'Sales', namespace: 'sales' }, {});
		expect(manager.create).toHaveBeenCalledExactlyOnceWith(App, {
			id: expect.stringMatching(/^[0-9a-f-]{36}$/),
			name: 'Sales',
			namespace: 'sales',
			projectId: 'project-1',
			draftVersionId: null,
			publishedVersionId: null,
		});
		expect(manager.insert).toHaveBeenCalledExactlyOnceWith(App, app);
	});

	it('maps duplicate namespace errors in createApp to ConflictError and rethrows other errors', async () => {
		const { repository, manager, app } = setup();
		manager.create.mockReturnValue(app as never);
		manager.insert.mockRejectedValueOnce(uniqueConstraintError());

		await expect(
			repository.createApp('project-1', { name: 'Sales', namespace: 'sales' }, {}),
		).rejects.toThrow(ConflictError);

		const failure = new Error('connection lost');
		manager.insert.mockRejectedValueOnce(failure);
		await expect(
			repository.createApp('project-1', { name: 'Sales', namespace: 'sales' }, {}),
		).rejects.toBe(failure);
	});

	it.each([1, 0])('updates an app inside a transaction when %i rows match', async (affected) => {
		const { repository, manager, txRunner, app } = setup();
		manager.update.mockResolvedValue(mock<UpdateResult>({ affected }));
		const ctx = {};

		expect(await repository.updateApp('project-1', appId, { name: 'Renamed' }, ctx)).toBe(
			affected ? app : null,
		);
		expect(txRunner.run).toHaveBeenCalledExactlyOnceWith(ctx, expect.any(Function));
		expect(manager.update).toHaveBeenCalledExactlyOnceWith(
			App,
			{ id: appId, projectId: 'project-1' },
			{ name: 'Renamed' },
		);
		if (affected) {
			expect(manager.findOneBy).toHaveBeenCalledExactlyOnceWith(App, {
				id: appId,
				projectId: 'project-1',
			});
		} else {
			expect(manager.findOneBy).not.toHaveBeenCalled();
		}
	});

	it('maps duplicate namespace errors in updateApp to ConflictError and rethrows other errors', async () => {
		const { repository, manager } = setup();
		manager.update.mockRejectedValueOnce(uniqueConstraintError());

		await expect(
			repository.updateApp('project-1', appId, { namespace: 'taken' }, {}),
		).rejects.toThrow(ConflictError);

		const failure = new Error('timeout');
		manager.update.mockRejectedValueOnce(failure);
		await expect(repository.updateApp('project-1', appId, { namespace: 'taken' }, {})).rejects.toBe(
			failure,
		);
	});

	it.each([
		{ expected: null, expectedWhere: IsNull(), affected: 1, result: true },
		{ expected: 'v1', expectedWhere: 'v1', affected: 0, result: false },
	])(
		'advances the draft from $expected when $affected rows match',
		async ({ expected, expectedWhere, affected, result }) => {
			const { repository, manager } = setup();
			manager.update.mockResolvedValue(mock<UpdateResult>({ affected }));

			expect(await repository.advanceDraft(appId, expected, 'v2', {})).toBe(result);
			expect(manager.update).toHaveBeenCalledExactlyOnceWith(
				App,
				{ id: appId, draftVersionId: expectedWhere },
				{ draftVersionId: 'v2' },
			);
		},
	);

	it('skips querying findHostsInProjects for an empty project list and selects id and namespace otherwise', async () => {
		const { repository, manager } = setup();
		const hosts = [{ id: appId, namespace: 'sales' }];
		manager.find.mockResolvedValue(hosts as App[]);

		expect(await repository.findHostsInProjects([], {})).toEqual([]);
		expect(manager.find).not.toHaveBeenCalled();

		expect(await repository.findHostsInProjects(['p1', 'p2'], {})).toBe(hosts);
		expect(manager.find).toHaveBeenCalledExactlyOnceWith(App, {
			select: { id: true, namespace: true },
			where: { projectId: In(['p1', 'p2']) },
		});
	});

	it('lists apps with empty short-circuit, count-only take=0, and paginated findAndCount', async () => {
		const { repository, manager, app } = setup();
		const baseQuery = { skip: 0, take: 10, sortBy: 'updatedAt:desc' as const };

		expect(await repository.list([], baseQuery, {})).toEqual({ data: [], count: 0 });
		expect(manager.countBy).not.toHaveBeenCalled();
		expect(manager.findAndCount).not.toHaveBeenCalled();

		manager.countBy.mockResolvedValue(3);
		expect(await repository.list(['p1'], { ...baseQuery, take: 0 }, {})).toEqual({
			data: [],
			count: 3,
		});
		expect(manager.countBy).toHaveBeenCalledExactlyOnceWith(App, { projectId: In(['p1']) });
		expect(manager.findAndCount).not.toHaveBeenCalled();

		manager.findAndCount.mockResolvedValue([[app], 1]);
		expect(await repository.list(['p1'], baseQuery, {})).toEqual({ data: [app], count: 1 });
		expect(manager.findAndCount).toHaveBeenCalledExactlyOnceWith(App, {
			where: { projectId: In(['p1']) },
			order: { updatedAt: 'DESC', id: 'ASC' },
			skip: 0,
			take: 10,
		});
	});
});
