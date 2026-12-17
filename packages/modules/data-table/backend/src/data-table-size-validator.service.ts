import { EventService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { toMb } from '@n8n/utils/number/bytes';
import { DataTableSizeStatus, DataTablesSizeData } from 'n8n-workflow';

import './data-table-events';

import type { DataTablesStorageData } from './data-table.types';
import { DataTableValidationError } from './errors/data-table-validation.error';
import { getStorageWarningThreshold } from './utils/storage-quota';

@Service()
export class DataTableSizeValidator {
	private lastCheck: Date | undefined;
	private cachedSizeData: DataTablesStorageData | undefined;
	private pendingCheck: Promise<DataTablesStorageData> | null = null;
	private generation = 0;

	constructor(
		private readonly globalConfig: GlobalConfig,
		private readonly eventService: EventService,
	) {}

	private shouldRefresh(now: Date): boolean {
		if (!this.lastCheck || !this.cachedSizeData) return true;

		// Keeps slow used storage scans to at most 5% of the time of each process.
		const cacheDuration = Math.max(
			this.globalConfig.dataTable.sizeCheckCacheDuration,
			20 * (this.cachedSizeData.scanDurationMs ?? 0),
		);
		return now.getTime() - this.lastCheck.getTime() >= cacheDuration;
	}

	async getCachedSizeData(
		fetchSizeDataFn: () => Promise<DataTablesStorageData>,
		now = new Date(),
	): Promise<DataTablesSizeData> {
		if (this.pendingCheck) return await this.pendingCheck;
		if (!this.shouldRefresh(now)) return this.cachedSizeData!;

		const generation = this.generation;
		const check = fetchSizeDataFn();
		this.pendingCheck = check;
		try {
			const result = await check;
			// After a reset, the result can still hold storage that a clear or a delete freed.
			if (generation === this.generation) {
				this.cachedSizeData = result;
				this.lastCheck = now;
			}
			return result;
		} finally {
			if (this.pendingCheck === check) this.pendingCheck = null;
		}
	}

	async validateSize(
		fetchSizeFn: () => Promise<DataTablesSizeData>,
		now = new Date(),
	): Promise<void> {
		const size = await this.getCachedSizeData(fetchSizeFn, now);
		if (size.totalBytes >= this.globalConfig.dataTable.maxSize) {
			this.eventService.emit('data-table-storage-limit-reached', {
				totalBytes: size.totalBytes,
				maxBytes: this.globalConfig.dataTable.maxSize,
			});

			throw new DataTableValidationError(
				`Data table size limit exceeded: ${toMb(size.totalBytes)}MB used, limit is ${toMb(this.globalConfig.dataTable.maxSize)}MB`,
			);
		}
	}

	async getRemainingStorageBytes(
		fetchSizeFn: () => Promise<DataTablesSizeData>,
		now = new Date(),
	): Promise<number> {
		const size = await this.getCachedSizeData(fetchSizeFn, now);
		return this.globalConfig.dataTable.maxSize - size.totalBytes;
	}

	sizeToState(sizeBytes: number): DataTableSizeStatus {
		const warningThreshold = getStorageWarningThreshold(this.globalConfig.dataTable);

		if (sizeBytes >= this.globalConfig.dataTable.maxSize) {
			return 'error';
		} else if (sizeBytes >= warningThreshold) {
			return 'warn';
		}
		return 'ok';
	}

	async getSizeStatus(fetchSizeFn: () => Promise<DataTablesSizeData>, now = new Date()) {
		const size = await this.getCachedSizeData(fetchSizeFn, now);
		return this.sizeToState(size.totalBytes);
	}

	/**
	 * Call after a write that can add data. A new measurement is cheap for allocated
	 * storage, but for used storage it is a full scan, so the estimate is added to the
	 * cached size instead. The next scan replaces the estimate with the real size.
	 */
	recordGrowth(dataTableId: string, estimatedBytes: number) {
		const cached = this.cachedSizeData;

		if (cached?.measurement !== 'used') {
			this.reset();
			return;
		}

		const table = cached.dataTables[dataTableId];
		this.cachedSizeData = {
			...cached,
			totalBytes: cached.totalBytes + estimatedBytes,
			dataTables: table
				? {
						...cached.dataTables,
						[dataTableId]: { ...table, sizeBytes: table.sizeBytes + estimatedBytes },
					}
				: cached.dataTables,
		};
	}

	/**
	 * Keeps a cached used storage scan: the value is then too high, which is safe, and the next
	 * scan picks up the freed space. A workflow that deletes and inserts for each item would
	 * otherwise start one full scan per item.
	 */
	recordRowsDeleted() {
		if (this.cachedSizeData?.measurement !== 'used') this.reset();
	}

	reset() {
		this.generation++;
		this.lastCheck = undefined;
		this.cachedSizeData = undefined;
		this.pendingCheck = null;
	}
}
