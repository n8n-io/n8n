import type { OperationContext, TransactionRunner } from '@n8n/db';
import { type DataSource, type EntityManager, IsNull, type UpdateResult } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import {
	InstanceMonitoringReport,
	type InstanceReportDataPoint,
} from '../../entities/instance-monitoring-report';
import { InstanceMonitoringReportRepository } from '../instance-monitoring-report.repository';

const ROOT: OperationContext = {};

const makeReport = (overrides: Partial<InstanceMonitoringReport> = {}): InstanceMonitoringReport =>
	Object.assign(new InstanceMonitoringReport(), {
		id: 'report-1',
		reportDate: '2026-03-25',
		dataPoints: [] as InstanceReportDataPoint[],
		status: 'pending',
		deliveredAt: null,
		attempts: 0,
		lastAttemptAt: null,
		lastError: null,
		createdAt: new Date('2026-03-25T07:42:00.000Z'),
		updatedAt: new Date('2026-03-25T07:42:00.000Z'),
		...overrides,
	});

const makeUpdateResult = (affected: number): UpdateResult => ({
	affected,
	raw: [],
	generatedMaps: [],
});

function createRepository(dbType: 'postgres' | 'sqlite' = 'sqlite') {
	const entityManager = mock<EntityManager>();
	const dataSource = mock<DataSource>({
		manager: entityManager,
		options: { type: dbType } as DataSource['options'],
	});
	Object.assign(entityManager, { connection: dataSource });
	const repository = new InstanceMonitoringReportRepository(dataSource, mock<TransactionRunner>());

	return { entityManager, repository };
}

describe('InstanceMonitoringReportRepository', () => {
	describe('readDbNow', () => {
		it('queries PostgreSQL CURRENT_TIMESTAMP(3) when connected to postgres', async () => {
			const { entityManager, repository } = createRepository('postgres');
			const dbNow = new Date('2026-03-26T07:42:00.000Z');
			entityManager.query.mockResolvedValueOnce([{ dbNow }]);

			const result = await repository.readDbNow(ROOT);

			expect(result).toEqual(dbNow);
			expect(entityManager.query).toHaveBeenCalledWith('SELECT CURRENT_TIMESTAMP(3) AS "dbNow"');
		});

		it('queries SQLite STRFTIME when connected to sqlite', async () => {
			const { entityManager, repository } = createRepository('sqlite');
			entityManager.query.mockResolvedValueOnce([{ dbNow: '2026-03-26 07:42:00.000' }]);

			const result = await repository.readDbNow(ROOT);

			expect(result).toEqual(new Date('2026-03-26T07:42:00.000Z'));
			expect(entityManager.query).toHaveBeenCalledWith(
				"SELECT STRFTIME('%Y-%m-%d %H:%M:%f', 'NOW') AS \"dbNow\"",
			);
		});
	});

	describe('findPending', () => {
		it('reads the single newest row ordered by createdAt and id descending', async () => {
			const { entityManager, repository } = createRepository();
			const report = makeReport({ status: 'pending' });
			entityManager.find.mockResolvedValueOnce([report]);

			const result = await repository.findPending(ROOT);

			expect(result).toBe(report);
			expect(entityManager.find).toHaveBeenCalledWith(InstanceMonitoringReport, {
				order: { createdAt: 'DESC', id: 'DESC' },
				take: 1,
			});
		});

		it('returns null when the newest row is already delivered', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.find.mockResolvedValueOnce([makeReport({ status: 'delivered' })]);

			await expect(repository.findPending(ROOT)).resolves.toBeNull();
		});
	});

	describe('claimForSend', () => {
		it('transitions only a pending row to sending and stamps the database clock time', async () => {
			const { entityManager, repository } = createRepository();
			const startedAt = new Date('2026-03-26T07:42:00.000Z');
			entityManager.query.mockResolvedValueOnce([{ dbNow: '2026-03-26 07:42:00.000' }]);
			entityManager.update.mockResolvedValueOnce(makeUpdateResult(1));

			const result = await repository.claimForSend('report-1', ROOT);

			expect(result).toEqual(startedAt);
			expect(entityManager.update).toHaveBeenCalledWith(
				InstanceMonitoringReport,
				{ id: 'report-1', status: 'pending' },
				{ status: 'sending', lastAttemptAt: startedAt },
			);
		});

		it('returns null when no pending row matched the claim update', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.query.mockResolvedValueOnce([{ dbNow: '2026-03-26 07:42:00.000' }]);
			entityManager.update.mockResolvedValueOnce(makeUpdateResult(0));

			await expect(repository.claimForSend('report-1', ROOT)).resolves.toBeNull();
		});
	});

	describe('releaseStaleSend', () => {
		it('resets a sending row back to pending when its claim timestamp matches', async () => {
			const { entityManager, repository } = createRepository();
			const startedAt = new Date('2026-03-26T07:42:00.000Z');
			entityManager.update.mockResolvedValueOnce(makeUpdateResult(1));

			await expect(repository.releaseStaleSend('report-1', startedAt, ROOT)).resolves.toBe(true);
			expect(entityManager.update).toHaveBeenCalledWith(
				InstanceMonitoringReport,
				{ id: 'report-1', status: 'sending', lastAttemptAt: startedAt },
				{ status: 'pending' },
			);
		});

		it('matches IS NULL on lastAttemptAt when releasing a sending row with no claim timestamp', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.update.mockResolvedValueOnce(makeUpdateResult(1));

			await expect(repository.releaseStaleSend('report-1', null, ROOT)).resolves.toBe(true);
			expect(entityManager.update).toHaveBeenCalledWith(
				InstanceMonitoringReport,
				{ id: 'report-1', status: 'sending', lastAttemptAt: IsNull() },
				{ status: 'pending' },
			);
		});
	});

	describe('findLastCoveredDay', () => {
		it('queries only delivered rows for their dataPoints and returns the latest daily date', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.find.mockResolvedValueOnce([
				makeReport({
					status: 'delivered',
					dataPoints: [
						{ kind: 'cumulative', name: 'billableExecutions', value: 815 },
						{ kind: 'daily', name: 'billableExecutions', value: 12, date: '2026-03-24' },
						{ kind: 'daily', name: 'billableExecutions', value: 42, date: '2026-03-25' },
					],
				}),
			]);

			const result = await repository.findLastCoveredDay(ROOT);

			expect(result).toBe('2026-03-25');
			expect(entityManager.find).toHaveBeenCalledWith(InstanceMonitoringReport, {
				where: { status: 'delivered' },
				select: ['dataPoints'],
			});
		});
	});

	describe('markSkipped', () => {
		it('transitions only a pending row to skipped_after_max_retries', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.update.mockResolvedValueOnce(makeUpdateResult(1));

			await expect(repository.markSkipped('report-1', ROOT)).resolves.toBe(true);
			expect(entityManager.update).toHaveBeenCalledWith(
				InstanceMonitoringReport,
				{ id: 'report-1', status: 'pending' },
				{ status: 'skipped_after_max_retries' },
			);
		});

		it('returns false when no pending row matched the skip update', async () => {
			const { entityManager, repository } = createRepository();
			entityManager.update.mockResolvedValueOnce(makeUpdateResult(0));

			await expect(repository.markSkipped('report-1', ROOT)).resolves.toBe(false);
		});
	});
});
