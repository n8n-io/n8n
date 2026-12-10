import { testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';

import { InstanceVersionHistory } from '../../entities/instance-version-history.entity';
import { InstanceVersionHistoryRepository } from '../instance-version-history.repository';

describe('InstanceVersionHistoryRepository', () => {
	let repository: InstanceVersionHistoryRepository;
	let rows: Repository<InstanceVersionHistory>;

	beforeAll(async () => {
		await testModules.loadModules(['instance-version-history']);
		await testDb.init();
		repository = Container.get(InstanceVersionHistoryRepository);
		rows = Container.get(DataSource).getRepository(InstanceVersionHistory);
	});

	afterEach(async () => {
		await rows.clear();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('returns an empty list when no version entries exist', async () => {
		expect(await repository.listOldestFirst({})).toEqual([]);
	});

	it('lists version entries ordered by createdAt ascending', async () => {
		const newest = await rows.save(
			rows.create({
				major: 2,
				minor: 5,
				patch: 0,
				createdAt: new Date('2025-01-03T00:00:00.000Z'),
			}),
		);
		const oldest = await rows.save(
			rows.create({
				major: 2,
				minor: 3,
				patch: 4,
				createdAt: new Date('2025-01-01T00:00:00.000Z'),
			}),
		);
		const middle = await rows.save(
			rows.create({
				major: 2,
				minor: 2,
				patch: 0,
				createdAt: new Date('2025-01-02T00:00:00.000Z'),
			}),
		);

		const result = await repository.listOldestFirst({});

		expect(result.map((entry) => entry.id)).toEqual([oldest.id, middle.id, newest.id]);
		expect(result).toEqual([oldest, middle, newest]);
	});

	it('records a version entry and returns the saved entity with generated id and createdAt', async () => {
		const saved = await repository.recordVersion({ major: 2, minor: 5, patch: 1 }, {});

		expect(saved).toBeInstanceOf(InstanceVersionHistory);
		expect(typeof saved.id).toBe('number');
		expect(saved.major).toBe(2);
		expect(saved.minor).toBe(5);
		expect(saved.patch).toBe(1);
		expect(saved.createdAt).toBeInstanceOf(Date);
		expect(await rows.findOneByOrFail({ id: saved.id })).toEqual(saved);
	});

	it('routes reads and writes through the supplied transaction and rolls back on failure', async () => {
		const existing = await rows.save(
			rows.create({
				major: 2,
				minor: 4,
				patch: 0,
				createdAt: new Date('2025-01-01T00:00:00.000Z'),
			}),
		);
		const failure = new Error('Roll back version history');

		await expect(
			Container.get(TransactionRunner).run({}, async (ctx) => {
				const recorded = await repository.recordVersion({ major: 2, minor: 5, patch: 0 }, ctx);
				const entries = await repository.listOldestFirst(ctx);
				expect(entries).toHaveLength(2);
				expect(entries.map((entry) => entry.id)).toEqual([existing.id, recorded.id]);
				throw failure;
			}),
		).rejects.toBe(failure);

		expect(await rows.find()).toEqual([existing]);
	});
});
