import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { TransactionRunner } from '@n8n/db';
import { Service } from '@n8n/di';
import type { DataTableInfo } from 'n8n-workflow';

import { DataTableRowsRepository } from './data-table-rows.repository';
import { DataTableRepository } from './data-table.repository';
import type { DataTablesStorageData, DataTableStorageMeasurement } from './data-table.types';
import {
	getPostgresErrorCode,
	POSTGRES_LOCK_NOT_AVAILABLE,
	POSTGRES_QUERY_CANCELED,
} from './utils/sql-utils';
import { getStorageWarningThreshold } from './utils/storage-quota';

const USED_STORAGE_SCAN_TIMEOUT_MS = 2 * Time.seconds.toMilliseconds;
// A scan that waits behind a schema change or a clear must not count as a slow scan.
const USED_STORAGE_SCAN_LOCK_TIMEOUT_MS = 200;
const USED_STORAGE_SCAN_PAUSE_AFTER_TIMEOUT_MS = 10 * Time.minutes.toMilliseconds;
const USED_STORAGE_SCAN_RETRY_AFTER_DELETE_ROWS_MS = 1 * Time.minutes.toMilliseconds;

@Service()
export class DataTableStorageService {
	private usedStorageScanPausedAt = 0;

	private usedStorageScanPausedUntil = 0;

	constructor(
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
		private readonly dataTableRepository: DataTableRepository,
		private readonly dataTableRowsRepository: DataTableRowsRepository,
		private readonly transactionRunner: TransactionRunner,
	) {
		this.logger = this.logger.scoped('data-table');
	}

	async findDataTablesSize(): Promise<DataTablesStorageData> {
		const { sizeMap, measurement, scanDurationMs } = await this.measureStorage();
		const dataTables: Record<string, DataTableInfo> = {};

		for (const dataTable of await this.dataTableRepository.findWithProjectNames()) {
			dataTables[dataTable.id] = { ...dataTable, sizeBytes: sizeMap.get(dataTable.id) ?? 0 };
		}

		return { totalBytes: sumSizes(sizeMap), dataTables, measurement, scanDurationMs };
	}

	/**
	 * Clear and delete table make the table files smaller, so the next scan is fast. After
	 * deleting rows the scan reads the same pages, so it retries at most once per minute.
	 */
	endUsedStorageScanPause(cause: 'delete-rows' | 'clear-or-delete-table') {
		if (
			cause === 'clear-or-delete-table' ||
			Date.now() - this.usedStorageScanPausedAt >= USED_STORAGE_SCAN_RETRY_AFTER_DELETE_ROWS_MS
		) {
			this.usedStorageScanPausedUntil = 0;
		}
	}

	/**
	 * The allocated storage is never smaller than the used storage. Under the warning
	 * threshold it proves that the quota is not reached, so the full scan runs only above it.
	 */
	private async measureStorage(): Promise<{
		sizeMap: Map<string, number>;
		measurement: DataTableStorageMeasurement;
		scanDurationMs?: number;
	}> {
		const allocated = await this.dataTableRepository.findAllocatedStorage();

		if (
			this.globalConfig.database.type !== 'postgresdb' ||
			sumSizes(allocated) < getStorageWarningThreshold(this.globalConfig.dataTable) ||
			Date.now() < this.usedStorageScanPausedUntil
		) {
			return { sizeMap: allocated, measurement: 'allocated' };
		}

		const scanStartedAt = Date.now();
		const used = await this.scanUsedStorage([...allocated.keys()]);
		return used
			? { sizeMap: used, measurement: 'used', scanDurationMs: Date.now() - scanStartedAt }
			: { sizeMap: allocated, measurement: 'allocated' };
	}

	private async scanUsedStorage(dataTableIds: string[]): Promise<Map<string, number> | null> {
		try {
			return await this.transactionRunner.run(
				{},
				async (ctx) =>
					await this.dataTableRowsRepository.measureUsedStorage(
						dataTableIds,
						{
							statementMs: USED_STORAGE_SCAN_TIMEOUT_MS,
							lockMs: USED_STORAGE_SCAN_LOCK_TIMEOUT_MS,
						},
						ctx,
					),
			);
		} catch (error) {
			const code = getPostgresErrorCode(error);
			if (code === POSTGRES_LOCK_NOT_AVAILABLE) {
				this.logger.debug(
					'Data table used storage scan waited for a lock, using allocated storage',
				);
			} else if (code === POSTGRES_QUERY_CANCELED) {
				// A scan that timed out will most likely time out again on the next writes.
				this.usedStorageScanPausedAt = Date.now();
				this.usedStorageScanPausedUntil =
					this.usedStorageScanPausedAt + USED_STORAGE_SCAN_PAUSE_AFTER_TIMEOUT_MS;
				this.logger.warn('Data table used storage scan timed out, using allocated storage', {
					pausedForMs: USED_STORAGE_SCAN_PAUSE_AFTER_TIMEOUT_MS,
				});
			} else {
				this.logger.warn('Data table used storage scan failed, using allocated storage', {
					error,
				});
			}
			return null;
		}
	}
}

function sumSizes(sizeMap: Map<string, number>): number {
	return Array.from(sizeMap.values()).reduce((sum, size) => sum + size, 0);
}
