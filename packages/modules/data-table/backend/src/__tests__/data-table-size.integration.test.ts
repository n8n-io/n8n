import { createTeamProject, linkUserToProject, testDb, testModules } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { GLOBAL_MEMBER_ROLE, GLOBAL_OWNER_ROLE, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createUser } from './fixtures/users';

import { DataTableRowsRepository } from '../data-table-rows.repository';
import { DataTableSizeValidator } from '../data-table-size-validator.service';
import { DataTableStorageService } from '../data-table-storage.service';
import { DataTableRepository } from '../data-table.repository';
import { DataTableService } from '../data-table.service';
import { DataTableValidationError } from '../errors/data-table-validation.error';
import { toTableName } from '../utils/sql-utils';

beforeAll(async () => {
	await testModules.loadModules(['data-table'], {
		'data-table': async () => await import('../data-table.module.js'),
	});
	await testDb.init();
});

beforeEach(async () => {
	const dataTableService = Container.get(DataTableService);
	await dataTableService.deleteDataTableAll();
	await testDb.truncate(['DataTable', 'DataTableColumn']);

	const dataTableSizeValidator = Container.get(DataTableSizeValidator);
	dataTableSizeValidator.reset();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('Data Table Size Tests', () => {
	let dataTableService: DataTableService;
	let dataTableRepository: DataTableRepository;
	let dataTableStorageService: DataTableStorageService;

	beforeAll(() => {
		dataTableService = Container.get(DataTableService);
		dataTableRepository = Container.get(DataTableRepository);
		dataTableStorageService = Container.get(DataTableStorageService);
	});

	let project1: Project;

	beforeEach(async () => {
		project1 = await createTeamProject();
	});

	describe('size validation', () => {
		it('should prevent insertRows when size limit exceeded', async () => {
			// ARRANGE
			const dataTableSizeValidator = Container.get(DataTableSizeValidator);
			dataTableSizeValidator.reset();

			const maxSize = Container.get(GlobalConfig).dataTable.maxSize;

			const { id: dataTableId } = await dataTableService.createDataTable(project1.id, {
				name: 'dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			const mockFindDataTablesSize = vi
				.spyOn(dataTableStorageService, 'findDataTablesSize')
				.mockResolvedValue({ totalBytes: maxSize + 1, dataTables: {} });

			// ACT & ASSERT
			await expect(
				dataTableService.insertRows(dataTableId, project1.id, [{ data: 'test' }]),
			).rejects.toThrow(DataTableValidationError);

			expect(mockFindDataTablesSize).toHaveBeenCalled();
			mockFindDataTablesSize.mockRestore();
		});

		it('should prevent updateRows when size limit exceeded', async () => {
			// ARRANGE
			const dataTableSizeValidator = Container.get(DataTableSizeValidator);
			dataTableSizeValidator.reset();

			const maxSize = Container.get(GlobalConfig).dataTable.maxSize;

			const { id: dataTableId } = await dataTableService.createDataTable(project1.id, {
				name: 'dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			// Now mock the size check to be over limit
			const mockFindDataTablesSize = vi
				.spyOn(dataTableStorageService, 'findDataTablesSize')
				.mockResolvedValue({ totalBytes: maxSize + 1, dataTables: {} });

			// ACT & ASSERT
			await expect(
				dataTableService.updateRows(dataTableId, project1.id, {
					filter: {
						type: 'and',
						filters: [{ columnName: 'id', condition: 'eq', value: 1 }],
					},
					data: { data: 'updated' },
				}),
			).rejects.toThrow(DataTableValidationError);

			expect(mockFindDataTablesSize).toHaveBeenCalled();
			mockFindDataTablesSize.mockRestore();
		});

		it('should prevent upsertRow when size limit exceeded (insert case)', async () => {
			// ARRANGE

			const maxSize = Container.get(GlobalConfig).dataTable.maxSize;

			const { id: dataTableId } = await dataTableService.createDataTable(project1.id, {
				name: 'dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			const mockFindDataTablesSize = vi
				.spyOn(dataTableStorageService, 'findDataTablesSize')
				.mockResolvedValue({ totalBytes: maxSize + 1, dataTables: {} });

			// ACT & ASSERT
			await expect(
				dataTableService.upsertRow(dataTableId, project1.id, {
					filter: {
						type: 'and',
						filters: [{ columnName: 'data', condition: 'eq', value: 'nonexistent' }],
					},
					data: { data: 'new' },
				}),
			).rejects.toThrow(DataTableValidationError);

			expect(mockFindDataTablesSize).toHaveBeenCalled();
			mockFindDataTablesSize.mockRestore();
		});
	});

	describe('getDataTablesSize', () => {
		let owner: User;
		let regularUser: User;
		let project2: Project;

		beforeEach(async () => {
			project2 = await createTeamProject();

			owner = await createUser({ role: GLOBAL_OWNER_ROLE });
			await linkUserToProject(owner, project1, 'project:admin');
			await linkUserToProject(owner, project2, 'project:admin');

			regularUser = await createUser({
				role: GLOBAL_MEMBER_ROLE,
			});
		});

		it('should return all data tables for admin user', async () => {
			// ARRANGE
			const dataTable1 = await dataTableService.createDataTable(project1.id, {
				name: 'project1-dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			const dataTable2 = await dataTableService.createDataTable(project2.id, {
				name: 'project2-dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			const data = new Array(1000).fill(0).map((_, i) => ({ data: `test_data_${i}` }));

			await dataTableService.insertRows(dataTable1.id, project1.id, data);

			await dataTableService.insertRows(dataTable2.id, project2.id, [{ data: 'test' }]);

			// ACT
			const result = await dataTableService.getDataTablesSize(owner);

			// ASSERT
			expect(result).toBeDefined();
			expect(result.totalBytes).toBeGreaterThan(0);
			expect(result.quotaStatus).toBe('ok');
			expect(result.dataTables).toBeDefined();

			expect(Object.keys(result.dataTables)).toHaveLength(2);
			expect(result.dataTables[dataTable1.id]).toBeDefined();
			expect(result.dataTables[dataTable2.id]).toBeDefined();

			// Check info
			expect(result.dataTables[dataTable1.id].name).toBe('project1-dataTable');
			expect(result.dataTables[dataTable1.id].projectId).toBe(project1.id);
			expect(result.dataTables[dataTable2.id].name).toBe('project2-dataTable');
			expect(result.dataTables[dataTable2.id].projectId).toBe(project2.id);

			expect(result.dataTables[dataTable1.id].sizeBytes).toBeGreaterThan(0);
			expect(result.dataTables[dataTable2.id].sizeBytes).toBeGreaterThan(0);
			expect(result.dataTables[dataTable1.id].sizeBytes).toBeGreaterThan(
				result.dataTables[dataTable2.id].sizeBytes,
			);

			// Total should be sum of individual tables
			const expectedTotal =
				result.dataTables[dataTable1.id].sizeBytes + result.dataTables[dataTable2.id].sizeBytes;
			expect(result.totalBytes).toBe(expectedTotal);
		});

		it('should return only accessible project data tables for regular user', async () => {
			// ARRANGE
			await linkUserToProject(regularUser, project1, 'project:viewer');

			const dataTable1 = await dataTableService.createDataTable(project1.id, {
				name: 'accessible-dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			const dataTable2 = await dataTableService.createDataTable(project2.id, {
				name: 'inaccessible-dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			await dataTableService.insertRows(dataTable1.id, project1.id, [{ data: 'accessible' }]);
			await dataTableService.insertRows(dataTable2.id, project2.id, [{ data: 'inaccessible' }]);

			// ACT
			const result = await dataTableService.getDataTablesSize(regularUser);

			// ASSERT
			expect(result).toBeDefined();
			expect(result.totalBytes).toBeGreaterThan(0);
			expect(result.quotaStatus).toBe('ok');
			expect(result.dataTables).toBeDefined();

			expect(Object.keys(result.dataTables)).toHaveLength(1);
			expect(result.dataTables[dataTable1.id]).toBeDefined();
			expect(result.dataTables[dataTable2.id]).toBeUndefined(); // No access

			expect(result.dataTables[dataTable1.id].name).toBe('accessible-dataTable');
			expect(result.dataTables[dataTable1.id].projectId).toBe(project1.id);
		});

		it('should not return data tables for a project:chatUser member of that project', async () => {
			// ARRANGE
			// project:chatUser grants no dataTable:listProject scope, so membership
			// alone must not surface the project's data tables here.
			await linkUserToProject(regularUser, project1, 'project:chatUser');

			const dataTable1 = await dataTableService.createDataTable(project1.id, {
				name: 'chat-project-dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			await dataTableService.insertRows(dataTable1.id, project1.id, [{ data: 'test' }]);

			// ACT
			const result = await dataTableService.getDataTablesSize(regularUser);

			// ASSERT
			// totalBytes/quotaStatus stay instance-wide regardless of project access
			// (see the test below); what must stay scoped is the dataTables map.
			expect(Object.keys(result.dataTables)).toHaveLength(0);
		});

		it('should return empty dataTables but full totalBytes when user has no project access', async () => {
			// ARRANGE
			const dataTable1 = await dataTableService.createDataTable(project1.id, {
				name: 'inaccessible-dataTable1',
				columns: [{ name: 'data', type: 'string' }],
			});

			const dataTable2 = await dataTableService.createDataTable(project2.id, {
				name: 'inaccessible-dataTable2',
				columns: [{ name: 'data', type: 'string' }],
			});

			// Add data to both
			await dataTableService.insertRows(dataTable1.id, project1.id, [{ data: 'test1' }]);
			await dataTableService.insertRows(dataTable2.id, project2.id, [{ data: 'test2' }]);

			// ACT
			const result = await dataTableService.getDataTablesSize(regularUser);

			// ASSERT
			expect(result).toBeDefined();
			expect(result.totalBytes).toBeGreaterThan(0); // Instance-wide size
			expect(result.quotaStatus).toBe('ok');
			expect(result.dataTables).toBeDefined();
			expect(Object.keys(result.dataTables)).toHaveLength(0); // No accessible tables
		});

		it('should return empty result when no data tables exist', async () => {
			// ACT
			const result = await dataTableService.getDataTablesSize(owner);

			// ASSERT
			expect(result).toBeDefined();
			expect(result.totalBytes).toBe(0);
			expect(result.dataTables).toBeDefined();
			expect(Object.keys(result.dataTables)).toHaveLength(0);
		});

		it('should handle data tables with no rows', async () => {
			// ARRANGE
			const dataTable = await dataTableService.createDataTable(project1.id, {
				name: 'emptyDataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			// ACT
			const result = await dataTableService.getDataTablesSize(owner);

			// ASSERT
			expect(result).toBeDefined();
			expect(result.totalBytes).toBeGreaterThanOrEqual(0);
			expect(result.dataTables).toBeDefined();
			expect(result.dataTables[dataTable.id]).toBeDefined();
			expect(result.dataTables[dataTable.id].sizeBytes).toBeGreaterThanOrEqual(0);
			expect(result.dataTables[dataTable.id].name).toBe('emptyDataTable');
		});
	});

	describe('caching behavior', () => {
		let owner: User;
		let regularUser: User;

		beforeEach(async () => {
			owner = await createUser({ role: GLOBAL_OWNER_ROLE });
			await linkUserToProject(owner, project1, 'project:admin');

			// user with no access to project1
			regularUser = await createUser({ role: GLOBAL_MEMBER_ROLE });
		});

		it('should cache data globally and filter based on user permissions', async () => {
			// ARRANGE
			const dataTable = await dataTableService.createDataTable(project1.id, {
				name: 'test-dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			await dataTableService.insertRows(dataTable.id, project1.id, [{ data: 'test' }]);

			const mockFindDataTablesSize = vi.spyOn(dataTableStorageService, 'findDataTablesSize');

			// ACT & ASSERT
			// First call - regular user sees no data tables (filtered from global cache)
			const userResult = await dataTableService.getDataTablesSize(regularUser);
			expect(Object.keys(userResult.dataTables)).toHaveLength(0);
			expect(userResult.totalBytes).toBeGreaterThan(0);

			// Second call - owner sees the data table (same global cache, different filtering)
			const ownerResult = await dataTableService.getDataTablesSize(owner);
			expect(Object.keys(ownerResult.dataTables)).toHaveLength(1);
			expect(ownerResult.dataTables[dataTable.id]).toBeDefined();

			// Should have called the repository only once (global cache shared)
			expect(mockFindDataTablesSize).toHaveBeenCalledTimes(1);

			// Cleanup
			mockFindDataTablesSize.mockRestore();
		});

		it('should use global cache for both data fetching and size validation', async () => {
			// ARRANGE
			const dataTableSizeValidator = Container.get(DataTableSizeValidator);
			const dataTable = await dataTableService.createDataTable(project1.id, {
				name: 'test-dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			await dataTableService.insertRows(dataTable.id, project1.id, [{ data: 'test' }]);

			const mockGetCachedSizeData = vi.spyOn(dataTableSizeValidator, 'getCachedSizeData');
			const mockFindDataTablesSize = vi.spyOn(dataTableStorageService, 'findDataTablesSize');

			// ACT
			// Fetch data (uses global cache)
			await dataTableService.getDataTablesSize(owner);

			// Insert more data (triggers size validation which should use same cache)
			await dataTableService.insertRows(dataTable.id, project1.id, [{ data: 'test2' }]);

			// ASSERT
			// Should have called getCachedSizeData twice:
			// 1. Once for getDataTablesSize
			// 2. Once for size validation during insertRows
			expect(mockGetCachedSizeData).toHaveBeenCalledTimes(2);

			// Repository should be called only once - both operations use the same global cache
			expect(mockFindDataTablesSize).toHaveBeenCalledTimes(1);

			// Cleanup
			mockGetCachedSizeData.mockRestore();
			mockFindDataTablesSize.mockRestore();
		});

		it('should invalidate cache on data modifications', async () => {
			// ARRANGE
			const dataTableSizeValidator = Container.get(DataTableSizeValidator);
			const dataTable = await dataTableService.createDataTable(project1.id, {
				name: 'test-dataTable',
				columns: [{ name: 'data', type: 'string' }],
			});

			const mockReset = vi.spyOn(dataTableSizeValidator, 'reset');
			const mockFindDataTablesSize = vi.spyOn(dataTableStorageService, 'findDataTablesSize');

			// ACT & ASSERT
			const result1 = await dataTableService.getDataTablesSize(owner);
			expect(result1.totalBytes).toBeGreaterThanOrEqual(0);
			expect(mockFindDataTablesSize).toHaveBeenCalledTimes(1);

			// Inserting new data should reset cache
			await dataTableService.insertRows(dataTable.id, project1.id, [{ data: 'test' }]);
			expect(mockReset).toHaveBeenCalledTimes(1);

			// Fetch data again (should call repository again due to cache reset)
			await dataTableService.getDataTablesSize(owner);
			expect(mockFindDataTablesSize).toHaveBeenCalledTimes(2);

			// Update data (should reset cache again)
			await dataTableService.updateRows(dataTable.id, project1.id, {
				filter: {
					type: 'and',
					filters: [{ columnName: 'data', condition: 'eq', value: 'test' }],
				},
				data: { data: 'updated' },
			});
			expect(mockReset).toHaveBeenCalledTimes(2);

			// Upsert data (should reset cache again)
			await dataTableService.upsertRow(dataTable.id, project1.id, {
				filter: {
					type: 'and',
					filters: [{ columnName: 'data', condition: 'eq', value: 'nonexistent' }],
				},
				data: { data: 'inserted' },
			});
			expect(mockReset).toHaveBeenCalledTimes(3);

			// Delete data (should reset cache again)
			await dataTableService.deleteRows(dataTable.id, project1.id, {
				filter: {
					type: 'and',
					filters: [{ columnName: 'data', condition: 'eq', value: 'updated' }],
				},
			});
			expect(mockReset).toHaveBeenCalledTimes(4);

			// Cleanup
			mockReset.mockRestore();
			mockFindDataTablesSize.mockRestore();
		});
	});

	describe('storage after deleting rows', () => {
		const dbType = Container.get(GlobalConfig).database.type;
		const config = Container.get(GlobalConfig).dataTable;
		const originalConfig = { ...config };
		const ALWAYS_SCAN = 0;
		const NEVER_SCAN = Number.MAX_SAFE_INTEGER;

		const ROW_COUNT = 2000;
		const deleteOldestHalf = { columnName: 'n', condition: 'lte', value: ROW_COUNT / 2 } as const;

		afterEach(() => {
			Object.assign(config, originalConfig);
			vi.restoreAllMocks();
			vi.useRealTimers();
		});

		async function createTableWithRows(name: string) {
			const { id } = await dataTableService.createDataTable(project1.id, {
				name,
				columns: [
					{ name: 'n', type: 'number' },
					{ name: 'text', type: 'string' },
				],
			});
			const rows = Array.from({ length: ROW_COUNT }, (_, i) => ({
				n: i + 1,
				text: randomBytes(500).toString('hex'),
			}));
			await dataTableService.insertRows(id, project1.id, rows);
			return id;
		}

		async function measure(scanThreshold: number) {
			config.warningThreshold = scanThreshold;
			return await dataTableStorageService.findDataTablesSize();
		}

		describe.runIf(dbType === 'postgresdb')('on Postgres', () => {
			it('reports less used storage after deleting rows, while the allocated storage stays', async () => {
				const id = await createTableWithRows('delete-rows');
				const allocatedBefore = await measure(NEVER_SCAN);
				const usedBefore = await measure(ALWAYS_SCAN);

				await dataTableService.deleteRows(id, project1.id, {
					filter: { type: 'and', filters: [deleteOldestHalf] },
				});

				const allocatedAfter = await measure(NEVER_SCAN);
				const usedAfter = await measure(ALWAYS_SCAN);
				expect(allocatedBefore.measurement).toBe('allocated');
				expect(usedAfter.measurement).toBe('used');
				expect(allocatedAfter.totalBytes).toBe(allocatedBefore.totalBytes);
				expect(usedAfter.totalBytes).toBeLessThan(usedBefore.totalBytes * 0.6);
				expect(usedAfter.dataTables[id].sizeBytes).toBe(usedAfter.totalBytes);
			});

			it('accepts inserts again at the next scan after rows are deleted at the limit', async () => {
				const id = await createTableWithRows('at-limit');
				config.maxSize = (await measure(ALWAYS_SCAN)).totalBytes;
				config.warningThreshold = ALWAYS_SCAN;
				Container.get(DataTableSizeValidator).reset();
				vi.useFakeTimers({ toFake: ['Date'] });
				vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
				const insertRow = async () =>
					await dataTableService.insertRows(id, project1.id, [{ n: 0, text: 'new' }]);

				await expect(insertRow()).rejects.toThrow(DataTableValidationError);
				await dataTableService.deleteRows(id, project1.id, {
					filter: { type: 'and', filters: [deleteOldestHalf] },
				});
				await expect(insertRow()).rejects.toThrow(DataTableValidationError);

				vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
				await expect(insertRow()).resolves.toEqual({ success: true, insertedRows: 1 });
			});

			it('counts values stored outside the row and the index of an empty table', async () => {
				const { id: emptyId } = await dataTableService.createDataTable(project1.id, {
					name: 'empty',
					columns: [{ name: 'text', type: 'string' }],
				});
				const { id: largeValueId } = await dataTableService.createDataTable(project1.id, {
					name: 'large-value',
					columns: [{ name: 'text', type: 'string' }],
				});
				await dataTableService.insertRows(largeValueId, project1.id, [
					{ text: randomBytes(100_000).toString('base64') },
				]);

				const used = await measure(ALWAYS_SCAN);

				expect(used.measurement).toBe('used');
				expect(used.dataTables[emptyId].sizeBytes).toBeGreaterThanOrEqual(8192);
				expect(used.dataTables[largeValueId].sizeBytes).toBeGreaterThan(100_000);
			});

			it('uses allocated storage under the warning threshold', async () => {
				await createTableWithRows('under-threshold');
				const scan = vi.spyOn(Container.get(DataTableRowsRepository), 'measureUsedStorage');

				const result = await measure(NEVER_SCAN);

				expect(result.measurement).toBe('allocated');
				expect(scan).not.toHaveBeenCalled();
			});

			it('uses allocated storage for 10 minutes after the scan times out', async () => {
				await createTableWithRows('scan-timeout');
				// Starts at the epoch, so the pause has ended for the tests that follow.
				const now = vi.spyOn(Date, 'now').mockReturnValue(0);
				const scan = vi
					.spyOn(Container.get(DataTableRowsRepository), 'measureUsedStorage')
					.mockRejectedValueOnce(
						Object.assign(new Error('canceling statement due to statement timeout'), {
							driverError: { code: '57014' },
						}),
					);

				expect((await measure(ALWAYS_SCAN)).measurement).toBe('allocated');
				now.mockReturnValue(10 * 60 * 1000 - 1);
				expect((await measure(ALWAYS_SCAN)).measurement).toBe('allocated');
				now.mockReturnValue(10 * 60 * 1000);
				expect((await measure(ALWAYS_SCAN)).measurement).toBe('used');
				expect(scan).toHaveBeenCalledTimes(2);
			});

			describe('estimate added to a cached scan', () => {
				// One row with this value is estimated at 64 bytes of overhead plus 100 bytes.
				const data = { text: 'x'.repeat(100) };
				const filter = (condition: 'lte' | 'eq', value: number) => ({
					type: 'and' as const,
					filters: [{ columnName: 'n', condition, value }],
				});

				it.each([
					[
						'update without returned rows',
						async (id: string) =>
							await dataTableService.updateRows(id, project1.id, {
								filter: filter('lte', 3),
								data,
							}),
						3 * 164,
					],
					[
						'update with returned rows',
						async (id: string) =>
							await dataTableService.updateRows(
								id,
								project1.id,
								{ filter: filter('lte', 3), data },
								true,
							),
						3 * 164,
					],
					[
						'upsert that updates',
						async (id: string) =>
							await dataTableService.upsertRow(id, project1.id, { filter: filter('lte', 2), data }),
						2 * 164,
					],
					[
						'upsert that inserts',
						async (id: string) =>
							await dataTableService.upsertRow(id, project1.id, { filter: filter('eq', 99), data }),
						164,
					],
					[
						'CSV import',
						async (id: string) => {
							const { uploadDir } = Container.get(GlobalConfig).dataTable;
							const fileId = randomBytes(8).toString('hex');
							await mkdir(uploadDir, { recursive: true });
							await writeFile(join(uploadDir, fileId), `text\n${data.text}\n${data.text}\n`);
							await dataTableService.importCsvToExistingTable(id, project1.id, fileId);
						},
						2 * 164,
					],
				])('%s', async (_, write, expectedBytes) => {
					const { id } = await dataTableService.createDataTable(project1.id, {
						name: 'estimate',
						columns: [
							{ name: 'n', type: 'number' },
							{ name: 'text', type: 'string' },
						],
					});
					await dataTableService.insertRows(id, project1.id, [{ n: 1 }, { n: 2 }, { n: 3 }]);
					config.warningThreshold = ALWAYS_SCAN;
					const validator = Container.get(DataTableSizeValidator);
					validator.reset();
					const fetch = async () => await dataTableStorageService.findDataTablesSize();
					const before = await validator.getCachedSizeData(fetch);
					expect(before).toMatchObject({ measurement: 'used' });

					await write(id);

					const after = await validator.getCachedSizeData(fetch);
					expect(after.totalBytes - before.totalBytes).toBe(expectedBytes);
				});
			});

			it.each([
				['waits too long for a lock', '55P03'],
				['fails for another reason', '42P01'],
			])('scans again on the next measurement when the scan %s', async (_, code) => {
				await createTableWithRows('scan-failure');
				vi.spyOn(
					Container.get(DataTableRowsRepository),
					'measureUsedStorage',
				).mockRejectedValueOnce(Object.assign(new Error('scan failed'), { driverError: { code } }));

				expect((await measure(ALWAYS_SCAN)).measurement).toBe('allocated');
				expect((await measure(ALWAYS_SCAN)).measurement).toBe('used');
			});

			it('keeps the lock timeout of the transaction that clears a table', async () => {
				const id = await createTableWithRows('clear-lock-timeout');

				const lockTimeout = await dataTableRepository.manager.transaction(async (em) => {
					await em.query("SET LOCAL lock_timeout = '3s'");
					await Container.get(DataTableRowsRepository).clearRows(id, em);
					const [row]: Array<{ lock_timeout: string }> = await em.query(
						"SELECT current_setting('lock_timeout') AS lock_timeout",
					);
					return row.lock_timeout;
				});

				expect(lockTimeout).toBe('3s');
			});

			describe('after a scan timed out', () => {
				const timeout = Object.assign(new Error('canceling statement due to statement timeout'), {
					driverError: { code: '57014' },
				});

				it('scans again right after a clear', async () => {
					const id = await createTableWithRows('timeout-then-clear');
					vi.spyOn(Date, 'now').mockReturnValue(0);
					vi.spyOn(
						Container.get(DataTableRowsRepository),
						'measureUsedStorage',
					).mockRejectedValueOnce(timeout);
					expect((await measure(ALWAYS_SCAN)).measurement).toBe('allocated');

					await dataTableService.clearRows(id, project1.id);

					expect((await measure(ALWAYS_SCAN)).measurement).toBe('used');
				});

				it('scans again after deleting rows only when the pause is one minute old', async () => {
					const id = await createTableWithRows('timeout-then-delete');
					const now = vi.spyOn(Date, 'now').mockReturnValue(0);
					vi.spyOn(
						Container.get(DataTableRowsRepository),
						'measureUsedStorage',
					).mockRejectedValueOnce(timeout);
					expect((await measure(ALWAYS_SCAN)).measurement).toBe('allocated');
					const deleteRow = async (n: number) =>
						await dataTableService.deleteRows(id, project1.id, {
							filter: { type: 'and', filters: [{ columnName: 'n', condition: 'eq', value: n }] },
						});

					now.mockReturnValue(60 * 1000 - 1);
					await deleteRow(1);
					expect((await measure(ALWAYS_SCAN)).measurement).toBe('allocated');

					now.mockReturnValue(60 * 1000);
					await deleteRow(2);
					expect((await measure(ALWAYS_SCAN)).measurement).toBe('used');
				});
			});

			it('clears a table by giving its storage back and keeps the row ids going', async () => {
				const id = await createTableWithRows('clear');
				const allocatedBefore = await measure(NEVER_SCAN);

				await expect(dataTableService.clearRows(id, project1.id)).resolves.toEqual({
					deletedCount: ROW_COUNT,
				});

				const allocatedAfter = await measure(NEVER_SCAN);
				expect(allocatedAfter.totalBytes).toBeLessThan(allocatedBefore.totalBytes / 10);
				await expect(
					dataTableService.insertRows(id, project1.id, [{ n: 1, text: 'new' }], 'id'),
				).resolves.toEqual([{ id: ROW_COUNT + 1 }]);
			});

			it('clears a table with DELETE when another transaction holds it', async () => {
				const id = await createTableWithRows('clear-locked');
				const otherTransaction = dataTableRepository.manager.connection.createQueryRunner();
				await otherTransaction.connect();
				await otherTransaction.startTransaction();
				const schema = Container.get(GlobalConfig).database.postgresdb.schema;
				await otherTransaction.query(`SELECT 1 FROM "${schema}"."${toTableName(id)}" LIMIT 1`);

				try {
					await expect(dataTableService.clearRows(id, project1.id)).resolves.toEqual({
						deletedCount: ROW_COUNT,
					});
				} finally {
					await otherTransaction.commitTransaction();
					await otherTransaction.release();
				}

				const { count } = await dataTableService.getManyRowsAndCount(id, project1.id, {});
				expect(count).toBe(0);
			});
		});

		describe.runIf(dbType === 'sqlite')('on SQLite', () => {
			it('reports less storage after deleting rows', async () => {
				const id = await createTableWithRows('delete-rows');
				const before = await measure(ALWAYS_SCAN);

				await dataTableService.deleteRows(id, project1.id, {
					filter: { type: 'and', filters: [deleteOldestHalf] },
				});

				const after = await measure(ALWAYS_SCAN);
				expect(after.totalBytes).toBeLessThan(before.totalBytes * 0.6);
			});
		});
	});
});
