import {
	DATA_TABLE_COLUMN_ERROR_MESSAGE,
	type DataTableCreateColumnSchema,
	type ListDataTableQueryDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { parseListQuerySortBy, Project, TransactionRunner, withTransaction } from '@n8n/db';
import { Service } from '@n8n/di';
import { DataSource, EntityManager, In, Repository, SelectQueryBuilder } from '@n8n/typeorm';
import { DATA_TABLE_SYSTEM_COLUMNS, DATA_TABLE_SYSTEM_TESTING_COLUMN } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import type { DataTableInfo } from 'n8n-workflow';

import { DataTableColumn } from './data-table-column.entity';
import { DataTableRowsRepository } from './data-table-rows.repository';
import { DataTableDDLService } from './persistence/data-table-ddl';
import { DataTable } from './data-table.entity';
import type {
	DataTablesStorageData,
	DataTableStorageMeasurement,
	DataTableUserTableName,
} from './data-table.types';
import { DataTableNameConflictError } from './errors/data-table-name-conflict.error';
import { DataTableSystemColumnNameConflictError } from './errors/data-table-system-column-name-conflict.error';
import { DataTableValidationError } from './errors/data-table-validation.error';
import {
	getPostgresErrorCode,
	isValidColumnName,
	POSTGRES_QUERY_CANCELED,
	toTableId,
	toTableName,
} from './utils/sql-utils';
import { getStorageWarningThreshold } from './utils/storage-quota';

const USED_STORAGE_SCAN_TIMEOUT_MS = 2 * Time.seconds.toMilliseconds;
const USED_STORAGE_SCAN_PAUSE_AFTER_TIMEOUT_MS = 10 * Time.minutes.toMilliseconds;
const USED_STORAGE_SCAN_RETRY_AFTER_DELETE_ROWS_MS = 1 * Time.minutes.toMilliseconds;

@Service()
export class DataTableRepository extends Repository<DataTable> {
	private usedStorageScanPausedAt = 0;

	private usedStorageScanPausedUntil = 0;

	constructor(
		dataSource: DataSource,
		private ddlService: DataTableDDLService,
		private readonly globalConfig: GlobalConfig,
		private readonly logger: Logger,
		private readonly dataTableRowsRepository: DataTableRowsRepository,
		private readonly transactionRunner: TransactionRunner,
	) {
		super(DataTable, dataSource.manager);
	}

	async findWithColumnsByIds(ids: string[]): Promise<DataTable[]> {
		if (ids.length === 0) return [];
		return await this.find({ where: { id: In(ids) }, relations: { columns: true } });
	}

	async findNamesInProject(
		projectId: string,
		names: string[],
	): Promise<Array<Pick<DataTable, 'id' | 'name'>>> {
		if (names.length === 0) return [];
		return await this.find({ select: ['id', 'name'], where: { projectId, name: In(names) } });
	}

	async findWithProjectsByIds(ids: string[], projectIds?: string[]): Promise<DataTable[]> {
		if (ids.length === 0 || projectIds?.length === 0) return [];
		return await this.find({
			where: { id: In(ids), ...(projectIds ? { projectId: In(projectIds) } : {}) },
			relations: { columns: true, project: true },
		});
	}

	async findProjectIdForScope(dataTableId: string): Promise<string | null> {
		const table = await this.findOne({ where: { id: dataTableId }, select: ['projectId'] });
		return table?.projectId ?? null;
	}

	/**
	 * Updates the updatedAt timestamp for a data table without modifying any other fields.
	 * This is used to track when the table's content (rows/columns) has changed.
	 *
	 * Note: This method logs but does not throw errors to ensure that timestamp
	 * update failures don't affect the primary data operations.
	 */
	async touchUpdatedAt(dataTableId: string, trx?: EntityManager) {
		// oxlint-disable-next-line typescript/no-deprecated
		await withTransaction(this.manager, trx, async (em) => {
			await em.update(DataTable, { id: dataTableId }, { updatedAt: new Date() });
		}).catch((error) => {
			this.logger.warn('Failed to update DataTable timestamp', { dataTableId, error });
		});
	}

	async createDataTable(
		projectId: string,
		name: string,
		columns: DataTableCreateColumnSchema[],
		trx?: EntityManager,
		explicitId?: string,
		explicitColumnIds?: Array<string | undefined>,
	) {
		// oxlint-disable-next-line typescript/no-deprecated
		return await withTransaction(this.manager, trx, async (em) => {
			if (columns.some((c) => !isValidColumnName(c.name))) {
				throw new DataTableValidationError(DATA_TABLE_COLUMN_ERROR_MESSAGE);
			}

			for (const col of columns) {
				const lowerName = col.name.toLowerCase();
				if (DATA_TABLE_SYSTEM_COLUMNS.some((sc) => sc.toLowerCase() === lowerName)) {
					throw new DataTableSystemColumnNameConflictError(col.name);
				}
				if (lowerName === DATA_TABLE_SYSTEM_TESTING_COLUMN.toLowerCase()) {
					throw new DataTableSystemColumnNameConflictError(col.name, 'testing');
				}
			}

			const dataTable = em.create(DataTable, {
				...(explicitId === undefined ? {} : { id: explicitId }),
				name,
				columns,
				projectId,
			});

			await em.insert(DataTable, dataTable);
			const dataTableId = dataTable.id;

			// insert columns
			const columnEntities = columns.map((col, index) =>
				em.create(DataTableColumn, {
					id: explicitColumnIds?.[index],
					dataTableId,
					name: col.name,
					type: col.type,
					index: col.index ?? index,
				}),
			);

			if (columnEntities.length > 0) {
				await em.insert(DataTableColumn, columnEntities);
			}

			// create user table (will create empty table with just id column if no columns)
			await this.ddlService.createTableWithColumns(dataTableId, columnEntities, em);

			if (!dataTableId) {
				throw new UnexpectedError('Data table creation failed');
			}

			const createdDataTable = await em.findOneOrFail(DataTable, {
				where: { id: dataTableId },
				relations: ['project', 'columns'],
			});

			return createdDataTable;
		});
	}

	async deleteDataTable(dataTableId: string, trx?: EntityManager) {
		// oxlint-disable-next-line typescript/no-deprecated
		return await withTransaction(this.manager, trx, async (em) => {
			await em.delete(DataTable, { id: dataTableId });
			await this.ddlService.dropTable(dataTableId, em);
			return true;
		});
	}

	async transferDataTableByProjectId(
		fromProjectId: string,
		toProjectId: string,
		trx?: EntityManager,
	) {
		if (fromProjectId === toProjectId) return false;

		// oxlint-disable-next-line typescript/no-deprecated
		return await withTransaction(this.manager, trx, async (em) => {
			const existingTables = await em.findBy(DataTable, { projectId: fromProjectId });

			let transferred = false;
			for (const existing of existingTables) {
				let name = existing.name;
				const hasNameClash = await em.existsBy(DataTable, {
					name,
					projectId: toProjectId,
				});

				if (hasNameClash) {
					const project = await em.findOneByOrFail(Project, { id: fromProjectId });
					name = `${existing.name} (${project.name})`;

					const stillHasNameClash = await em.existsBy(DataTable, {
						name,
						projectId: toProjectId,
					});

					if (stillHasNameClash) {
						throw new DataTableNameConflictError(
							`Failed to transfer data table "${existing.name}" to the target project "${toProjectId}". A data table with the same name already exists in the target project.`,
						);
					}
				}

				await em.update(DataTable, { id: existing.id }, { name, projectId: toProjectId });
				transferred = true;
			}

			return transferred;
		});
	}

	async deleteDataTableByProjectId(projectId: string, trx?: EntityManager) {
		// oxlint-disable-next-line typescript/no-deprecated
		return await withTransaction(this.manager, trx, async (em) => {
			const existingTables = await em.findBy(DataTable, { projectId });

			let changed = false;
			for (const match of existingTables) {
				const result = await this.deleteDataTable(match.id, em);
				changed = changed || result;
			}

			return changed;
		});
	}

	async deleteDataTableAll(trx?: EntityManager) {
		// oxlint-disable-next-line typescript/no-deprecated
		return await withTransaction(this.manager, trx, async (em) => {
			const existingTables = await em.findBy(DataTable, {});

			let changed = false;
			for (const match of existingTables) {
				const result = await em.delete(DataTable, { id: match.id });
				await this.ddlService.dropTable(match.id, em);
				changed = changed || (result.affected ?? 0) > 0;
			}

			return changed;
		});
	}

	async findSummariesByIds(
		ids: string[],
	): Promise<Array<Pick<DataTable, 'id' | 'name' | 'projectId'>>> {
		if (ids.length === 0) return [];

		return await this.find({
			select: ['id', 'name', 'projectId'],
			where: { id: In(ids) },
		});
	}

	async getManyAndCount(options: Partial<ListDataTableQueryDto>) {
		const query = this.getManyQuery(options);
		const [data, count] = await query.getManyAndCount();
		return { count, data };
	}

	async getMany(options: Partial<ListDataTableQueryDto>) {
		const query = this.getManyQuery(options);
		return await query.getMany();
	}

	private getManyQuery(options: Partial<ListDataTableQueryDto>): SelectQueryBuilder<DataTable> {
		const query = this.createQueryBuilder('dataTable');

		this.applySelections(query);
		this.applyFilters(query, options.filter);
		this.applySorting(query, options.sortBy);
		this.applyPagination(query, options);

		return query;
	}

	private applySelections(query: SelectQueryBuilder<DataTable>): void {
		this.applyDefaultSelect(query);
	}

	private applyFilters(
		query: SelectQueryBuilder<DataTable>,
		filter: Partial<ListDataTableQueryDto>['filter'],
	): void {
		for (const x of ['id', 'projectId'] as const) {
			const content = [filter?.[x]].flat().filter((x) => x !== undefined);
			if (content.length === 0) continue;

			query.andWhere(`dataTable.${x} IN (:...${x}s)`, {
				/*
				 * If list is empty, add a dummy value to prevent an error
				 * when using the IN operator with an empty array.
				 */
				[x + 's']: content.length > 0 ? content : [''],
			});
		}

		if (filter?.name) {
			const nameFilters = Array.isArray(filter.name) ? filter.name : [filter.name];

			nameFilters.forEach((name, i) => {
				query.andWhere(`LOWER(dataTable.name) LIKE LOWER(:name${i})`, {
					['name' + i]: `%${name}%`,
				});
			});
		}
	}

	private applySorting(query: SelectQueryBuilder<DataTable>, sortBy?: string): void {
		if (!sortBy) {
			query.orderBy('dataTable.updatedAt', 'DESC');
			return;
		}

		const { column, direction } = parseListQuerySortBy(sortBy);
		this.applySortingByField(query, column, direction);
	}

	private applySortingByField(
		query: SelectQueryBuilder<DataTable>,
		field: string,
		direction: 'DESC' | 'ASC',
	): void {
		if (field === 'name') {
			query
				.addSelect('LOWER(dataTable.name)', 'datatable_name_lower')
				.orderBy('datatable_name_lower', direction);
		} else if (['createdAt', 'updatedAt'].includes(field)) {
			query.orderBy(`dataTable.${field}`, direction);
		} else if (field === 'size') {
			// Sorts by allocated storage: the used storage needs a full scan, too slow for each list request.
			query
				.leftJoin(
					`(${this.getAllocatedStorageQuery()})`,
					'size_data',
					`size_data.table_name = '${toTableName('')}' || dataTable.id`,
				)
				.addSelect('size_data.table_bytes', 'size')
				.orderBy('size', direction);
		}
	}

	private applyPagination(
		query: SelectQueryBuilder<DataTable>,
		options: Partial<ListDataTableQueryDto>,
	): void {
		query.skip(options.skip ?? 0);
		if (options.take !== undefined) query.take(options.take);
	}

	private applyDefaultSelect(query: SelectQueryBuilder<DataTable>): void {
		query
			.leftJoinAndSelect('dataTable.project', 'project')
			.leftJoinAndSelect('dataTable.columns', 'data_table_column')
			.select([
				'dataTable',
				...this.getDataTableColumnFields('data_table_column'),
				...this.getProjectFields('project'),
			]);
	}

	private getDataTableColumnFields(alias: string): string[] {
		return [
			`${alias}.id`,
			`${alias}.name`,
			`${alias}.type`,
			`${alias}.createdAt`,
			`${alias}.updatedAt`,
			`${alias}.index`,
		];
	}

	private getProjectFields(alias: string): string[] {
		return [`${alias}.id`, `${alias}.name`, `${alias}.type`, `${alias}.icon`];
	}

	private parseSize = (bytes: number | string | null): number =>
		bytes === null ? 0 : typeof bytes === 'string' ? parseInt(bytes, 10) : bytes;

	async findDataTablesSize(): Promise<DataTablesStorageData> {
		const { sizeMap, measurement, scanDurationMs } = await this.measureStorage();
		const totalBytes = sumSizes(sizeMap);

		const query = this.createQueryBuilder('dt')
			.leftJoinAndSelect('dt.project', 'p')
			.select(['dt.id', 'dt.name', 'p.id', 'p.name']);

		const dataTablesWithProjects = await query.getMany();

		// Combine size data with metadata
		const dataTables: Record<string, DataTableInfo> = {};

		for (const dt of dataTablesWithProjects) {
			const sizeBytes = sizeMap.get(dt.id) ?? 0;
			dataTables[dt.id] = {
				id: dt.id,
				name: dt.name,
				projectId: dt.project.id,
				projectName: dt.project.name,
				sizeBytes,
			};
		}

		return {
			totalBytes,
			dataTables,
			measurement,
			scanDurationMs,
		};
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
		const allocated = await this.getAllocatedStorageMap();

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

	private async scanUsedStorage(dataTableIds: string[]): Promise<Map<string, number> | null> {
		try {
			return await this.transactionRunner.run(
				{},
				async (ctx) =>
					await this.dataTableRowsRepository.measureUsedStorage(
						dataTableIds,
						USED_STORAGE_SCAN_TIMEOUT_MS,
						ctx,
					),
			);
		} catch (error) {
			if (getPostgresErrorCode(error) === POSTGRES_QUERY_CANCELED) {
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

	private getAllocatedStorageQuery() {
		const dbType = this.globalConfig.database.type;
		const tablePattern = toTableName('%');

		let sql = '';
		switch (dbType) {
			case 'sqlite':
				sql = `
        WITH data_table_names(name) AS (
          SELECT name
          FROM sqlite_schema
          WHERE type = 'table' AND name GLOB '${toTableName('*')}'
        )
        SELECT t.name AS table_name, (SELECT SUM(pgsize) FROM dbstat WHERE name = t.name) AS table_bytes
        FROM data_table_names AS t
      `;
				break;

			case 'postgresdb': {
				const schemaName = this.globalConfig.database.postgresdb?.schema;
				// pg_total_relation_size includes the heap, indexes, and TOAST.
				// pg_relation_size returns only the heap, so oversized column values
				// stored in TOAST (where most user data ends up) would be missed.
				sql = `
        SELECT c.relname AS table_name, pg_total_relation_size(c.oid) AS table_bytes
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = '${schemaName}'
           AND c.relname LIKE '${tablePattern}'
           AND c.relkind IN ('r', 'm', 'p')
      `;
				break;
			}
		}

		return sql;
	}

	private async getAllocatedStorageMap(): Promise<Map<string, number>> {
		const sql = this.getAllocatedStorageQuery();
		const sizeMap = new Map<string, number>();
		if (sql === '') return sizeMap;

		const result = (await this.query(sql)) as Array<{
			table_name: string;
			table_bytes: number | string | null;
		}>;

		for (const row of result) {
			if (row.table_bytes !== null && row.table_name) {
				const dataTableId = toTableId(row.table_name as DataTableUserTableName);
				const sizeBytes = this.parseSize(row.table_bytes);
				sizeMap.set(dataTableId, (sizeMap.get(dataTableId) ?? 0) + sizeBytes);
			}
		}

		return sizeMap;
	}
}

function sumSizes(sizeMap: Map<string, number>): number {
	return Array.from(sizeMap.values()).reduce((sum, size) => sum + size, 0);
}
