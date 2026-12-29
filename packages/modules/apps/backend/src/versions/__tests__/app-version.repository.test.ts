import type { Logger } from '@n8n/backend-common';
import type { TransactionRunner } from '@n8n/db';
import {
	In,
	IsNull,
	LessThan,
	type DataSource,
	type EntityManager,
	type UpdateResult,
} from '@n8n/typeorm';
import { createRequire } from 'node:module';
import { mock } from 'vitest-mock-extended';

import { AppVersion } from '../app-version.entity';
import { AppVersionRepository } from '../app-version.repository';

// Share the transaction adapter loaded by the built BaseRepository.
const { TypeOrmTransactionRunner } = createRequire(__filename)(
	'@n8n/db/dist/services/typeorm-transaction',
) as typeof import('@n8n/db/dist/services/typeorm-transaction');

const now = new Date('2026-01-01T12:00:00.000Z');

function setup(overrides: Partial<AppVersion> = {}) {
	const manager = mock<EntityManager>();
	const txRunner = mock<TransactionRunner>();
	txRunner.run.mockImplementation(async (ctx, fn) => await fn(ctx));
	const repository = new AppVersionRepository(mock<DataSource>({ manager }), txRunner);
	const version = mock<AppVersion>({
		id: 'version',
		appId: 'app',
		buildStatus: 'queued',
		buildAttempts: 2,
		bundleArtifactId: null,
		...overrides,
	});
	manager.findOneBy.mockResolvedValue(version);
	manager.update.mockResolvedValue(mock<UpdateResult>({ affected: 1 }));
	return { repository, manager, txRunner, version };
}

describe('AppVersionRepository build state', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
	});

	afterEach(() => vi.useRealTimers());

	it.each([
		{ expected: 'queued', status: 'queued', attempts: 0 },
		{ expected: 'failed', status: 'failed', attempts: 2 },
		{ expected: 2, status: 'running', attempts: 2 },
	] as const)(
		'claims $status builds and increments the attempt count',
		async ({ expected, status, attempts }) => {
			const { repository, manager } = setup({ buildStatus: status, buildAttempts: attempts });

			expect(await repository.claimBuild('app', 'version', expected, {})).toEqual({
				attemptNumber: attempts + 1,
				startedAt: now,
			});
			expect(manager.findOneBy).toHaveBeenCalledExactlyOnceWith(AppVersion, {
				id: 'version',
				appId: 'app',
				buildStatus: status,
			});
			expect(manager.update).toHaveBeenCalledExactlyOnceWith(
				AppVersion,
				{ id: 'version', appId: 'app', buildStatus: status, buildAttempts: attempts },
				{ buildStatus: 'running', buildAttempts: attempts + 1, buildStatusUpdatedAt: now },
			);
		},
	);

	it('does not update a version that does not match the app and build status', async () => {
		const { repository, manager } = setup();
		manager.findOneBy.mockResolvedValue(null);

		expect(await repository.claimBuild('app', 'version', 'queued', {})).toBeNull();
		expect(manager.update).not.toHaveBeenCalled();
	});

	it('does not claim a version that already has a bundle', async () => {
		const { repository, manager } = setup({ bundleArtifactId: 7 });

		expect(await repository.claimBuild('app', 'version', 'queued', {})).toBeNull();
		expect(manager.update).not.toHaveBeenCalled();
	});

	it('does not claim an automatic retry for a stale attempt', async () => {
		const { repository, manager } = setup({ buildStatus: 'running' });

		expect(await repository.claimBuild('app', 'version', 1, {})).toBeNull();
		expect(manager.update).not.toHaveBeenCalled();
	});

	it('returns no claim when the version changes before the update', async () => {
		const { repository, manager } = setup();
		manager.update.mockResolvedValue(mock<UpdateResult>({ affected: 0 }));

		expect(await repository.claimBuild('app', 'version', 'queued', {})).toBeNull();
		expect(manager.update).toHaveBeenCalledOnce();
	});

	it.each([1, 0])('handles build failure when %i rows match', async (affected) => {
		const { repository, manager, version } = setup({ buildStatus: 'failed' });
		manager.update.mockResolvedValue(mock<UpdateResult>({ affected }));

		expect(await repository.failBuild('version', 2, {})).toBe(affected ? version : null);
		expect(manager.update).toHaveBeenCalledExactlyOnceWith(
			AppVersion,
			{ id: 'version', buildStatus: 'running', buildAttempts: 2 },
			{ buildStatus: 'failed', buildStatusUpdatedAt: now },
		);
		if (affected) {
			expect(manager.findOneBy).toHaveBeenCalledExactlyOnceWith(AppVersion, { id: 'version' });
		} else {
			expect(manager.findOneBy).not.toHaveBeenCalled();
		}
	});

	it.each([1, 0])('handles bundle attachment when %i rows match', async (affected) => {
		const { repository, manager } = setup();
		manager.update.mockResolvedValue(mock<UpdateResult>({ affected }));

		expect(await repository.attachBundle('version', 7, 2, {})).toBe(affected === 1);
		expect(manager.update).toHaveBeenCalledExactlyOnceWith(
			AppVersion,
			{ id: 'version', bundleArtifactId: IsNull(), buildStatus: 'running', buildAttempts: 2 },
			{ bundleArtifactId: 7, buildStatus: 'succeeded', buildStatusUpdatedAt: now },
		);
	});

	it('inserts a copy that references the artifacts and the build of the source version', async () => {
		const { repository, manager } = setup();
		const statusAt = new Date('2026-01-01T11:00:00.000Z');
		const source = {
			id: 'version',
			appId: 'app',
			label: 'Old',
			sourceArtifactId: 3,
			bundleArtifactId: 4,
			buildAttempts: 1,
			buildStatus: 'succeeded',
			buildStatusUpdatedAt: statusAt,
			bindings: [],
			isScaffold: true,
		} as unknown as AppVersion;
		const bindings = [{ key: 'submit', kind: 'workflow' as const, workflowId: 'w1' }];

		await repository.insertCopy(source, { id: 'copy', label: 'Old', bindings }, {});

		expect(manager.insert).toHaveBeenCalledExactlyOnceWith(AppVersion, {
			id: 'copy',
			label: 'Old',
			bindings,
			appId: 'app',
			sourceArtifactId: 3,
			bundleArtifactId: 4,
			buildAttempts: 1,
			buildStatus: 'succeeded',
			buildStatusUpdatedAt: statusAt,
			isScaffold: true,
		});
	});

	it('uses separate cutoff conditions for queued and running builds', async () => {
		const { repository, manager } = setup();
		const queuedBefore = new Date('2026-01-01T11:59:00.000Z');
		const runningBefore = new Date('2026-01-01T11:50:00.000Z');

		await repository.failInterruptedBuilds(queuedBefore, runningBefore, {});

		expect(manager.update).toHaveBeenCalledTimes(2);
		expect(manager.update).toHaveBeenNthCalledWith(
			1,
			AppVersion,
			{ buildStatus: 'queued', createdAt: LessThan(queuedBefore) },
			{ buildStatus: 'failed', buildStatusUpdatedAt: now },
		);
		expect(manager.update).toHaveBeenNthCalledWith(
			2,
			AppVersion,
			{ buildStatus: 'running', buildStatusUpdatedAt: LessThan(runningBefore) },
			{ buildStatus: 'failed', buildStatusUpdatedAt: now },
		);
	});

	it('routes failInterruptedBuilds through the active transaction manager', async () => {
		const defaultManager = mock<EntityManager>();
		const txManager = mock<EntityManager>();
		const transaction = vi.fn(
			async (fn: (manager: EntityManager) => Promise<unknown>) => await fn(txManager),
		);
		const dataSource = mock<DataSource>();
		Object.assign(dataSource, { manager: defaultManager, transaction });
		const runner = new TypeOrmTransactionRunner(dataSource, mock<Logger>());
		const repository = new AppVersionRepository(dataSource, runner);
		const queuedBefore = new Date('2026-01-01T11:59:00.000Z');
		const runningBefore = new Date('2026-01-01T11:50:00.000Z');

		await runner.run({}, async (ctx) => {
			await repository.failInterruptedBuilds(queuedBefore, runningBefore, ctx);
		});

		expect(txManager.update).toHaveBeenCalledTimes(2);
		expect(defaultManager.update).not.toHaveBeenCalled();
	});

	it.each([1, 0])('updates the label inside a transaction when %i rows match', async (affected) => {
		const { repository, manager, txRunner, version } = setup({ label: 'Release 1' });
		manager.update.mockResolvedValue(mock<UpdateResult>({ affected }));
		const ctx = {};

		expect(await repository.setLabel('version', 'Release 1', ctx)).toBe(affected ? version : null);
		expect(txRunner.run).toHaveBeenCalledExactlyOnceWith(ctx, expect.any(Function));
		expect(manager.update).toHaveBeenCalledExactlyOnceWith(
			AppVersion,
			{ id: 'version' },
			{ label: 'Release 1' },
		);
		if (affected) {
			expect(manager.findOneBy).toHaveBeenCalledExactlyOnceWith(AppVersion, { id: 'version' });
		} else {
			expect(manager.findOneBy).not.toHaveBeenCalled();
		}
	});

	it.each([true, false])('checks whether an app has a running build (%s)', async (hasRunning) => {
		const { repository, manager } = setup();
		manager.existsBy.mockResolvedValue(hasRunning);

		expect(await repository.hasRunningBuild('app', {})).toBe(hasRunning);
		expect(manager.existsBy).toHaveBeenCalledExactlyOnceWith(AppVersion, {
			appId: 'app',
			buildStatus: 'running',
		});
	});

	it('updates label and description for a single version', async () => {
		const { repository, manager } = setup();
		const details = { label: 'Release 1', description: 'Initial release' };

		await repository.setDetails('version', details, {});

		expect(manager.update).toHaveBeenCalledExactlyOnceWith(AppVersion, { id: 'version' }, details);
	});

	it('clears bundle artifact references for the given versions', async () => {
		const { repository, manager } = setup();

		await repository.clearBundles(['v1', 'v2'], {});

		expect(manager.update).toHaveBeenCalledExactlyOnceWith(
			AppVersion,
			{ id: In(['v1', 'v2']) },
			{ bundleArtifactId: null },
		);
	});

	it('deletes only the given versions', async () => {
		const { repository, manager } = setup();

		await repository.removeVersions(['v1', 'v2'], {});

		expect(manager.delete).toHaveBeenCalledExactlyOnceWith(AppVersion, { id: In(['v1', 'v2']) });
	});

	it.each([true, false])('looks up a version by id (found: %s)', async (found) => {
		const { repository, manager, version } = setup();
		manager.findOneBy.mockResolvedValue(found ? version : null);

		expect(await repository.findVersionById('version', {})).toBe(found ? version : null);
		expect(manager.findOneBy).toHaveBeenCalledExactlyOnceWith(AppVersion, { id: 'version' });
	});
});
