import type { DatabaseConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { In, type DataSource, type EntityManager, type QueryRunner } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { ScheduledTask, ScheduledTaskStatus } from '../../entities';
import { mockEntityManager } from '../../utils/test-utils/mock-entity-manager';
import { ScheduledTaskRepository } from '../scheduled-task.repository';

const CLOCK = new Date('2026-01-05T09:00:00.000Z');

describe('ScheduledTaskRepository', () => {
	const entityManager = mockEntityManager(ScheduledTask);
	// The constructor escapes identifiers through the driver; the mock has none, so stub it.
	(entityManager.connection as unknown as { driver: { escape: (id: string) => string } }).driver = {
		escape: (identifier) => `"${identifier}"`,
	};
	const repository = Container.get(ScheduledTaskRepository);
	const postgresRepository = new ScheduledTaskRepository(
		entityManager.connection as unknown as DataSource,
		mock<DatabaseConfig>({ type: 'postgresdb', tablePrefix: '' }),
	);

	beforeEach(() => {
		vi.resetAllMocks();
	});

	describe('deletePendingByJobIds', () => {
		it('deletes only the pending tasks of the given jobs', async () => {
			await repository.deletePendingByJobIds(entityManager, [1, 2]);

			expect(entityManager.delete).toHaveBeenCalledWith(ScheduledTask, {
				jobId: In([1, 2]),
				status: ScheduledTaskStatus.Pending,
			});
		});

		it('is a no-op when there are no job ids', async () => {
			await repository.deletePendingByJobIds(entityManager, []);

			expect(entityManager.delete).not.toHaveBeenCalled();
		});
	});

	describe('hasDuePendingOneOffForJob', () => {
		const existsQb = () => ({
			where: vi.fn().mockReturnThis(),
			andWhere: vi.fn().mockReturnThis(),
			getExists: vi.fn(),
		});

		it('throws when not run inside a transaction', async () => {
			const noTx = mock<EntityManager>({ queryRunner: undefined });

			await expect(repository.hasDuePendingOneOffForJob(noTx, 1)).rejects.toThrow(UnexpectedError);
		});

		it('matches only pending no-deadline rows due at Postgres clock time', async () => {
			const qb = existsQb();
			qb.getExists.mockResolvedValueOnce(true);
			entityManager.createQueryBuilder.mockReturnValue(qb as never);

			await expect(postgresRepository.hasDuePendingOneOffForJob(entityManager, 42)).resolves.toBe(
				true,
			);

			expect(qb.where).toHaveBeenCalledWith('t.jobId = :jobId', { jobId: 42 });
			expect(qb.andWhere).toHaveBeenCalledWith('t.status = :status', {
				status: ScheduledTaskStatus.Pending,
			});
			expect(qb.andWhere).toHaveBeenCalledWith('t.missedAfter IS NULL');
			expect(qb.andWhere).toHaveBeenCalledWith('t.runAt <= clock_timestamp()::timestamptz(3)');
		});

		it('matches only pending no-deadline rows due at SQLite time', async () => {
			const qb = existsQb();
			qb.getExists.mockResolvedValueOnce(false);
			entityManager.createQueryBuilder.mockReturnValue(qb as never);

			await expect(repository.hasDuePendingOneOffForJob(entityManager, 42)).resolves.toBe(false);

			expect(qb.andWhere).toHaveBeenCalledWith('t.missedAfter IS NULL');
			expect(qb.andWhere).toHaveBeenCalledWith("t.runAt <= STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW')");
		});
	});

	describe('insertOneOff', () => {
		const occurrence = {
			jobId: 42,
			taskType: 'system:mcp-registry-refresh',
			payload: { n8nVersion: '1.0.0' },
			maxAttempts: 3,
			timeoutSeconds: 300,
		};

		const insertQb = () => ({
			insert: vi.fn().mockReturnThis(),
			into: vi.fn().mockReturnThis(),
			values: vi.fn().mockReturnThis(),
			orIgnore: vi.fn().mockReturnThis(),
			returning: vi.fn().mockReturnThis(),
			getQueryAndParameters: vi.fn().mockReturnValue(['INSERT ...', []]),
		});

		const maxQb = () => ({
			select: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			getRawOne: vi.fn(),
		});

		it('throws when not run inside a transaction', async () => {
			const noTx = mock<EntityManager>({ queryRunner: undefined });

			await expect(repository.insertOneOff(noTx, occurrence)).rejects.toThrow(UnexpectedError);
		});

		it('inserts at Postgres clock time with no deadline when the slot is free', async () => {
			const qb = insertQb();
			const txManager = mock<EntityManager>({
				queryRunner: mock<QueryRunner>({
					query: vi.fn().mockResolvedValue({ affected: 1, records: [] }),
				}),
				query: vi.fn().mockResolvedValue([{ dbNow: CLOCK }]),
				createQueryBuilder: vi.fn().mockReturnValue(qb),
			});

			await postgresRepository.insertOneOff(txManager, occurrence);

			expect(txManager.query).toHaveBeenCalledWith(
				'SELECT clock_timestamp()::timestamptz(3) AS "dbNow"',
			);
			expect(qb.values).toHaveBeenCalledWith([
				{ ...occurrence, scheduledFor: CLOCK, runAt: CLOCK, missedAfter: null },
			]);
			expect(txManager.insert).not.toHaveBeenCalled();
		});

		it('places scheduledFor 1ms past the latest stored row when now already exists', async () => {
			const iQb = insertQb();
			const mQb = maxQb();
			const latest = new Date(CLOCK.getTime() + 5000);
			mQb.getRawOne.mockResolvedValueOnce({ maxScheduledFor: latest });
			const txManager = mock<EntityManager>({
				queryRunner: mock<QueryRunner>({
					query: vi.fn().mockResolvedValue({ affected: 0, records: [] }),
				}),
				query: vi.fn().mockResolvedValue([{ dbNow: CLOCK }]),
				createQueryBuilder: vi.fn().mockReturnValueOnce(iQb).mockReturnValueOnce(mQb),
			});

			await repository.insertOneOff(txManager, occurrence);

			expect(txManager.insert).toHaveBeenCalledExactlyOnceWith(ScheduledTask, {
				...occurrence,
				scheduledFor: new Date(latest.getTime() + 1),
				runAt: CLOCK,
				missedAfter: null,
			});
		});
	});
});
