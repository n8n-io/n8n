import type { RenameDataTableColumnDto } from '@n8n/api-types';
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	EventService,
	ProjectNotFoundError,
	ProjectScopeService,
	RoleService,
} from '@n8n/backend-services';
import { mockInstance, testModules } from '@n8n/backend-test-utils';
import {
	ProjectRelationRepository,
	ProjectRepository,
	type OperationContext,
	type Transaction,
	type TransactionRunner,
	type User,
} from '@n8n/db';
import { ForbiddenError, NotFoundError, OperationalError } from '@n8n/errors';
import type { DataTableInfoById, DataTableRowReturn, DataTablesSizeData } from 'n8n-workflow';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { DataTableColumn } from '../data-table-column.entity';
import { DataTableColumnRepository } from '../data-table-column.repository';
import { DataTableCsvImportService } from '../data-table-csv-import.service';
import { DataTableRowsRepository } from '../data-table-rows.repository';
import { DataTableSizeValidator } from '../data-table-size-validator.service';
import type { DataTable } from '../data-table.entity';
import { DataTableStorageService } from '../data-table-storage.service';
import { DataTableRepository } from '../data-table.repository';
import { DataTableService } from '../data-table.service';
import { DataTableAccessDeniedError } from '../errors/data-table-access-denied.error';
import { DataTableColumnNotFoundError } from '../errors/data-table-column-not-found.error';
import { DataTableNotFoundError } from '../errors/data-table-not-found.error';
import { FileUploadError } from '../errors/data-table-file-upload.error';
import { DataTableValidationError } from '../errors/data-table-validation.error';

describe('DataTableService', () => {
	let dataTableService: DataTableService;
	let mockDataTableRepository: Mocked<DataTableRepository>;
	let mockDataTableColumnRepository: Mocked<DataTableColumnRepository>;
	let mockDataTableRowsRepository: Mocked<DataTableRowsRepository>;
	let mockTransactionRunner: ReturnType<typeof mock<TransactionRunner>>;
	let mockLogger: Mocked<Logger>;
	let mockDataTableSizeValidator: Mocked<DataTableSizeValidator>;
	let mockProjectRelationRepository: Mocked<ProjectRelationRepository>;
	let mockRoleService: Mocked<RoleService>;
	let mockCsvImportService: Mocked<DataTableCsvImportService>;
	let mockEventService: Mocked<EventService>;
	let mockProjectRepository: Mocked<ProjectRepository>;
	let mockProjectScopeService: Mocked<ProjectScopeService>;
	let mockModuleRegistry: Mocked<ModuleRegistry>;

	beforeAll(async () => {
		await testModules.loadModules(['data-table'], {
			'data-table': async () => await import('../data-table.module.js'),
		});
	});

	beforeEach(() => {
		mockDataTableRepository = mockInstance(DataTableRepository);
		mockDataTableColumnRepository = mockInstance(DataTableColumnRepository);
		mockDataTableRowsRepository = mockInstance(DataTableRowsRepository);
		mockLogger = mockInstance(Logger);
		mockDataTableSizeValidator = mockInstance(DataTableSizeValidator);
		mockProjectRelationRepository = mockInstance(ProjectRelationRepository);
		mockRoleService = mockInstance(RoleService);
		mockCsvImportService = mockInstance(DataTableCsvImportService);
		mockEventService = mockInstance(EventService);
		mockProjectRepository = mockInstance(ProjectRepository);
		mockProjectScopeService = mockInstance(ProjectScopeService);
		mockModuleRegistry = mockInstance(ModuleRegistry);
		mockTransactionRunner = mock<TransactionRunner>();

		// Mock the logger.scoped method to return the logger itself
		mockLogger.scoped = vi.fn().mockReturnValue(mockLogger);

		dataTableService = new DataTableService(
			mockDataTableRepository,
			mockDataTableColumnRepository,
			mockDataTableRowsRepository,
			mockLogger,
			mockDataTableSizeValidator,
			mockProjectRelationRepository,
			mockRoleService,
			mockCsvImportService,
			mockEventService,
			mockProjectRepository,
			mockProjectScopeService,
			mockModuleRegistry,
			mockTransactionRunner,
			mockInstance(DataTableStorageService),
		);

		vi.clearAllMocks();
	});

	describe('renameColumn', () => {
		const projectId = 'test-project-id';
		const dataTableId = 'test-data-table-id';
		const columnId = 'test-column-id';

		const mockDataTable: DataTable = {
			id: dataTableId,
			name: 'Test Table',
			projectId,
		} as DataTable;

		const mockColumn: DataTableColumn = {
			id: columnId,
			name: 'old_column_name',
			type: 'string',
			index: 0,
			dataTableId,
		} as DataTableColumn;

		const renameDto: RenameDataTableColumnDto = {
			name: 'new_column_name',
		};

		describe('successful rename', () => {
			it('should rename column when data table and column exist', async () => {
				// Arrange
				const renamedColumn = { ...mockColumn, name: renameDto.name };

				mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(mockColumn);
				mockDataTableColumnRepository.renameColumn.mockResolvedValue(renamedColumn);

				// Act
				const result = await dataTableService.renameColumn(
					dataTableId,
					projectId,
					columnId,
					renameDto,
				);

				// Assert
				expect(result).toEqual(renamedColumn);
				expect(mockDataTableRepository.findOneBy).toHaveBeenCalledWith({
					id: dataTableId,
					project: {
						id: projectId,
					},
				});
				expect(mockDataTableColumnRepository.findOneBy).toHaveBeenCalledWith({
					id: columnId,
					dataTableId,
				});
				expect(mockDataTableColumnRepository.renameColumn).toHaveBeenCalledWith(
					dataTableId,
					mockColumn,
					renameDto.name,
				);
			});

			it('should call repository methods in correct order', async () => {
				// Arrange
				const renamedColumn = { ...mockColumn, name: renameDto.name };
				const callOrder: string[] = [];

				mockDataTableRepository.findOneBy.mockImplementation(async () => {
					callOrder.push('validateDataTableExists');
					return mockDataTable;
				});

				mockDataTableColumnRepository.findOneBy.mockImplementation(async () => {
					callOrder.push('validateColumnExists');
					return mockColumn;
				});

				mockDataTableColumnRepository.renameColumn.mockImplementation(async () => {
					callOrder.push('renameColumn');
					return renamedColumn;
				});

				// Act
				await dataTableService.renameColumn(dataTableId, projectId, columnId, renameDto);

				// Assert
				expect(callOrder).toEqual([
					'validateDataTableExists',
					'validateColumnExists',
					'renameColumn',
				]);
			});
		});

		describe('validation errors', () => {
			it('should throw DataTableNotFoundError when data table does not exist', async () => {
				// Arrange
				mockDataTableRepository.findOneBy.mockResolvedValue(null);

				// Act & Assert
				await expect(
					dataTableService.renameColumn(dataTableId, projectId, columnId, renameDto),
				).rejects.toThrow(DataTableNotFoundError);

				await expect(
					dataTableService.renameColumn(dataTableId, projectId, columnId, renameDto),
				).rejects.toThrow(`Could not find the data table: '${dataTableId}'`);

				// Verify that column validation and rename were not called
				expect(mockDataTableColumnRepository.findOneBy).not.toHaveBeenCalled();
				expect(mockDataTableColumnRepository.renameColumn).not.toHaveBeenCalled();
			});

			it('should throw DataTableNotFoundError when data table exists but belongs to different project', async () => {
				// Arrange
				const differentProjectId = 'different-project-id';
				mockDataTableRepository.findOneBy.mockResolvedValue(null);

				// Act & Assert
				await expect(
					dataTableService.renameColumn(dataTableId, differentProjectId, columnId, renameDto),
				).rejects.toThrow(DataTableNotFoundError);

				// Verify that the repository was called with the correct project filter
				expect(mockDataTableRepository.findOneBy).toHaveBeenCalledWith({
					id: dataTableId,
					project: {
						id: differentProjectId,
					},
				});
			});

			it('should throw DataTableColumnNotFoundError when column does not exist', async () => {
				// Arrange
				mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(null);

				// Act & Assert
				await expect(
					dataTableService.renameColumn(dataTableId, projectId, columnId, renameDto),
				).rejects.toThrow(DataTableColumnNotFoundError);

				await expect(
					dataTableService.renameColumn(dataTableId, projectId, columnId, renameDto),
				).rejects.toThrow(
					`Could not find the column '${columnId}' in the data table: ${dataTableId}`,
				);

				// Verify that data table validation was called but rename was not
				expect(mockDataTableRepository.findOneBy).toHaveBeenCalled();
				expect(mockDataTableColumnRepository.renameColumn).not.toHaveBeenCalled();
			});

			it('should throw DataTableColumnNotFoundError when column exists but belongs to different data table', async () => {
				// Arrange
				const differentDataTableId = 'different-table-id';
				mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(null);

				// Act & Assert
				await expect(
					dataTableService.renameColumn(differentDataTableId, projectId, columnId, renameDto),
				).rejects.toThrow(DataTableColumnNotFoundError);

				// Verify that the repository was called with the correct table filter
				expect(mockDataTableColumnRepository.findOneBy).toHaveBeenCalledWith({
					id: columnId,
					dataTableId: differentDataTableId,
				});
			});
		});

		describe('validation order', () => {
			it('should validate data table existence before validating column existence', async () => {
				// Arrange
				mockDataTableRepository.findOneBy.mockResolvedValue(null);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(mockColumn);

				// Act & Assert
				await expect(
					dataTableService.renameColumn(dataTableId, projectId, columnId, renameDto),
				).rejects.toThrow(DataTableNotFoundError);

				// Column validation should not be called if table validation fails
				expect(mockDataTableRepository.findOneBy).toHaveBeenCalled();
				expect(mockDataTableColumnRepository.findOneBy).not.toHaveBeenCalled();
			});

			it('should validate column existence before calling rename', async () => {
				// Arrange
				mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(null);

				// Act & Assert
				await expect(
					dataTableService.renameColumn(dataTableId, projectId, columnId, renameDto),
				).rejects.toThrow(DataTableColumnNotFoundError);

				// Rename should not be called if column validation fails
				expect(mockDataTableColumnRepository.renameColumn).not.toHaveBeenCalled();
			});
		});

		describe('error propagation from repository', () => {
			it('should propagate errors from dataTableColumnRepository.renameColumn', async () => {
				// Arrange
				const repositoryError = new Error('Database constraint violation');

				mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(mockColumn);
				mockDataTableColumnRepository.renameColumn.mockRejectedValue(repositoryError);

				// Act & Assert
				await expect(
					dataTableService.renameColumn(dataTableId, projectId, columnId, renameDto),
				).rejects.toThrow(repositoryError);

				// Verify that all validations were performed before the error
				expect(mockDataTableRepository.findOneBy).toHaveBeenCalled();
				expect(mockDataTableColumnRepository.findOneBy).toHaveBeenCalled();
				expect(mockDataTableColumnRepository.renameColumn).toHaveBeenCalled();
			});
		});

		describe('edge cases', () => {
			it('should handle empty column name in DTO', async () => {
				// Arrange
				const emptyNameDto: RenameDataTableColumnDto = { name: '' };
				const renamedColumn = { ...mockColumn, name: '' };

				mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(mockColumn);
				mockDataTableColumnRepository.renameColumn.mockResolvedValue(renamedColumn);

				// Act
				const result = await dataTableService.renameColumn(
					dataTableId,
					projectId,
					columnId,
					emptyNameDto,
				);

				// Assert
				expect(mockDataTableColumnRepository.renameColumn).toHaveBeenCalledWith(
					dataTableId,
					mockColumn,
					'',
				);
				expect(result.name).toBe('');
			});

			it('should handle renaming to same name', async () => {
				// Arrange
				const sameNameDto: RenameDataTableColumnDto = { name: mockColumn.name };
				const renamedColumn = { ...mockColumn, name: mockColumn.name };

				mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(mockColumn);
				mockDataTableColumnRepository.renameColumn.mockResolvedValue(renamedColumn);

				// Act
				const result = await dataTableService.renameColumn(
					dataTableId,
					projectId,
					columnId,
					sameNameDto,
				);

				// Assert
				expect(mockDataTableColumnRepository.renameColumn).toHaveBeenCalledWith(
					dataTableId,
					mockColumn,
					mockColumn.name,
				);
				expect(result.name).toBe(mockColumn.name);
			});

			it('should handle special characters in new column name', async () => {
				// Arrange
				const specialCharDto: RenameDataTableColumnDto = { name: 'column_with_special@chars!' };
				const renamedColumn = { ...mockColumn, name: specialCharDto.name };

				mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
				mockDataTableColumnRepository.findOneBy.mockResolvedValue(mockColumn);
				mockDataTableColumnRepository.renameColumn.mockResolvedValue(renamedColumn);

				// Act
				const result = await dataTableService.renameColumn(
					dataTableId,
					projectId,
					columnId,
					specialCharDto,
				);

				// Assert
				expect(mockDataTableColumnRepository.renameColumn).toHaveBeenCalledWith(
					dataTableId,
					mockColumn,
					specialCharDto.name,
				);
				expect(result.name).toBe(specialCharDto.name);
			});
		});
	});

	describe('getDataTablesSize', () => {
		const projectId1 = 'project-1';
		const projectId2 = 'project-2';

		const allDataTables: DataTableInfoById = {
			'dt-1': {
				id: 'dt-1',
				name: 'Table 1',
				projectId: projectId1,
				projectName: 'Project 1',
				sizeBytes: 1024,
			},
			'dt-2': {
				id: 'dt-2',
				name: 'Table 2',
				projectId: projectId2,
				projectName: 'Project 2',
				sizeBytes: 2048,
			},
		};

		const cachedSizeData = {
			totalBytes: 3072,
			dataTables: allDataTables,
		};

		beforeEach(() => {
			mockDataTableSizeValidator.getCachedSizeData.mockImplementation(async (fn) => {
				await fn();
				return cachedSizeData;
			});
			mockDataTableSizeValidator.sizeToState.mockReturnValue('ok');
			mockRoleService.rolesWithScope.mockResolvedValue([]);
		});

		it('should return all data tables for a global admin', async () => {
			// Arrange
			const adminUser = {
				id: 'user-admin',
				role: { slug: 'global:owner', scopes: [{ slug: 'dataTable:listProject' }] },
			} as unknown as User;
			mockProjectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue([projectId1]);

			// Act
			const result = await dataTableService.getDataTablesSize(adminUser);

			// Assert - admin receives the full unfiltered map
			expect(result.dataTables).toEqual(allDataTables);
			expect(result.totalBytes).toBe(3072);
			expect(result.quotaStatus).toBe('ok');
		});

		it('should return only accessible data tables for a regular user', async () => {
			// Arrange
			const regularUser = {
				id: 'user-regular',
				role: { slug: 'global:member', scopes: [] },
			} as unknown as User;
			// User has access only to project-1
			mockProjectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue([projectId1]);

			// Act
			const result = await dataTableService.getDataTablesSize(regularUser);

			// Assert - only the data table belonging to project-1 is returned
			expect(result.dataTables).toEqual({ 'dt-1': allDataTables['dt-1'] });
			expect(result.totalBytes).toBe(3072);
			expect(result.quotaStatus).toBe('ok');
		});

		it('should return no data tables when user has no accessible projects', async () => {
			// Arrange
			const regularUser = {
				id: 'user-no-access',
				role: { slug: 'global:member', scopes: [] },
			} as unknown as User;
			mockProjectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue([]);

			// Act
			const result = await dataTableService.getDataTablesSize(regularUser);

			// Assert
			expect(result.dataTables).toEqual({});
		});

		it('should query accessible projects using the correct role scope', async () => {
			// Arrange
			const mockRoles = ['project:member'];
			mockRoleService.rolesWithScope.mockResolvedValue(mockRoles);
			const regularUser = {
				id: 'user-regular',
				role: { slug: 'global:member', scopes: [] },
			} as unknown as User;
			mockProjectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue([]);

			// Act
			await dataTableService.getDataTablesSize(regularUser);

			// Assert
			expect(mockRoleService.rolesWithScope).toHaveBeenCalledWith('project', [
				'dataTable:listProject',
			]);
			expect(mockProjectRelationRepository.getAccessibleProjectsByRoles).toHaveBeenCalledWith(
				regularUser.id,
				mockRoles,
			);
		});
	});

	describe('getCachedSizeBytesByIds', () => {
		const cachedSizeData: DataTablesSizeData = {
			totalBytes: 3072,
			dataTables: {
				'dt-1': {
					id: 'dt-1',
					name: 'Table 1',
					projectId: 'project-1',
					projectName: 'Project 1',
					sizeBytes: 1024,
				},
				'dt-2': {
					id: 'dt-2',
					name: 'Table 2',
					projectId: 'project-2',
					projectName: 'Project 2',
					sizeBytes: 2048,
				},
			},
		};

		beforeEach(() => {
			mockDataTableSizeValidator.getCachedSizeData.mockImplementation(async (fn) => {
				await fn();
				return cachedSizeData;
			});
		});

		it('should return the cached size for a known data table', async () => {
			// Act
			const result = await dataTableService.getCachedSizeBytesByIds(['dt-1', 'dt-2']);

			// Assert
			expect(result.get('dt-1')).toBe(1024);
			expect(result.get('dt-2')).toBe(2048);
		});

		it('should return 0 for a table created within the cache window', async () => {
			// Act
			const result = await dataTableService.getCachedSizeBytesByIds(['dt-brand-new']);

			// Assert
			expect(result.get('dt-brand-new')).toBe(0);
		});

		it('should return an empty map without reading the cache for no ids', async () => {
			// Act
			const result = await dataTableService.getCachedSizeBytesByIds([]);

			// Assert
			expect(result.size).toBe(0);
			expect(mockDataTableSizeValidator.getCachedSizeData).not.toHaveBeenCalled();
		});

		it('should return only the requested ids, never other tables on the instance', async () => {
			// The cache holds every table on the instance, so the filter is the leak guard.
			// Act
			const result = await dataTableService.getCachedSizeBytesByIds(['dt-1']);

			// Assert
			expect([...result.keys()]).toEqual(['dt-1']);
		});
	});

	describe('findDataTablesByIdsForUser', () => {
		const adminUser = {
			id: 'user-admin',
			role: { slug: 'global:owner', scopes: [{ slug: 'dataTable:read' }] },
		} as unknown as User;

		const regularUser = {
			id: 'user-regular',
			role: { slug: 'global:member', scopes: [] },
		} as unknown as User;

		it('returns an empty array without querying when given no ids', async () => {
			const result = await dataTableService.findDataTablesByIdsForUser([], regularUser, [
				'dataTable:read',
			]);

			expect(result).toEqual([]);
			expect(mockDataTableRepository.findWithProjectsByIds).not.toHaveBeenCalled();
			expect(mockRoleService.rolesWithScope).not.toHaveBeenCalled();
		});

		it('queries by id only for a user with the matching global scope', async () => {
			mockDataTableRepository.findWithProjectsByIds.mockResolvedValue([]);

			await dataTableService.findDataTablesByIdsForUser(['dt-1', 'dt-2'], adminUser, [
				'dataTable:read',
			]);

			expect(mockDataTableRepository.findWithProjectsByIds).toHaveBeenCalledWith(['dt-1', 'dt-2']);
			expect(mockRoleService.rolesWithScope).not.toHaveBeenCalled();
		});

		it('filters by accessible projects for a user without the global scope', async () => {
			mockRoleService.rolesWithScope.mockResolvedValue(['project:admin', 'project:editor']);
			mockProjectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue(['proj-1']);
			mockDataTableRepository.findWithProjectsByIds.mockResolvedValue([]);

			await dataTableService.findDataTablesByIdsForUser(['dt-1'], regularUser, ['dataTable:read']);

			expect(mockRoleService.rolesWithScope).toHaveBeenCalledWith('project', ['dataTable:read']);
			expect(mockProjectRelationRepository.getAccessibleProjectsByRoles).toHaveBeenCalledWith(
				regularUser.id,
				['project:admin', 'project:editor'],
			);
			expect(mockDataTableRepository.findWithProjectsByIds).toHaveBeenCalledWith(
				['dt-1'],
				['proj-1'],
			);
		});

		it('returns an empty array without querying the repository when the user has no accessible projects', async () => {
			mockRoleService.rolesWithScope.mockResolvedValue([]);
			mockProjectRelationRepository.getAccessibleProjectsByRoles.mockResolvedValue([]);

			const result = await dataTableService.findDataTablesByIdsForUser(['dt-1'], regularUser, [
				'dataTable:read',
			]);

			expect(result).toEqual([]);
			expect(mockDataTableRepository.findWithProjectsByIds).not.toHaveBeenCalled();
		});
	});

	describe('CSV import', () => {
		const projectId = 'test-project-id';
		const dataTableId = 'test-data-table-id';
		const fileId = 'test-file-id';
		const claimedFileId = 'test-file-id.importing';

		const mockDataTable: DataTable = {
			id: dataTableId,
			name: 'Test Table',
			projectId,
		} as DataTable;

		const tableColumns: DataTableColumn[] = [
			{ id: 'col-1', name: 'name', type: 'string', index: 0, dataTableId } as DataTableColumn,
			{ id: 'col-2', name: 'age', type: 'number', index: 1, dataTableId } as DataTableColumn,
			{ id: 'col-3', name: 'email', type: 'string', index: 2, dataTableId } as DataTableColumn,
		];

		async function* toBatches(...batches: Array<Array<Record<string, string | null>>>) {
			for (const batch of batches) {
				yield batch;
			}
		}

		let transactionContext: OperationContext;

		beforeEach(() => {
			mockDataTableSizeValidator.validateSize.mockResolvedValue(undefined);
			mockDataTableSizeValidator.getRemainingStorageBytes.mockResolvedValue(10 * 1024 * 1024);
			mockDataTableRepository.findOneBy.mockResolvedValue(mockDataTable);
			mockDataTableColumnRepository.getColumns.mockResolvedValue(tableColumns);
			mockDataTableColumnRepository.getColumnsInContext.mockResolvedValue(tableColumns);
			mockCsvImportService.claimFile.mockResolvedValue(claimedFileId);
			mockCsvImportService.cleanupFile.mockResolvedValue(undefined);
			transactionContext = { trx: mock<Transaction>() };
			mockTransactionRunner.run.mockImplementation(
				async (_ctx, fn) => await fn(transactionContext),
			);
			mockDataTableRowsRepository.insertRowsInContext.mockImplementation(async (_id, rows) => ({
				success: true,
				insertedRows: rows.length,
			}));
			mockDataTableSizeValidator.reset = vi.fn();
			mockDataTableRepository.touchUpdatedAt.mockResolvedValue(undefined);
		});

		describe('importCsvToExistingTable', () => {
			it('should import rows returned by csv import service', async () => {
				mockCsvImportService.validateAndBuildRowBatchesForExistingTable.mockResolvedValue({
					rowBatches: toBatches([
						{ name: 'Alice', age: '30', email: 'alice@test.com' },
						{ name: 'Bob', age: '25', email: 'bob@test.com' },
					]),
					systemColumnsIgnored: [],
				});

				const result = await dataTableService.importCsvToExistingTable(
					dataTableId,
					projectId,
					fileId,
				);

				expect(result.importedRowCount).toBe(2);
				expect(result.systemColumnsIgnored).toEqual([]);
				expect(mockCsvImportService.claimFile).toHaveBeenCalledWith(fileId);
				expect(
					mockCsvImportService.validateAndBuildRowBatchesForExistingTable,
				).toHaveBeenCalledWith(claimedFileId, tableColumns);
			});

			it('should insert every batch in one transaction', async () => {
				mockCsvImportService.validateAndBuildRowBatchesForExistingTable.mockResolvedValue({
					rowBatches: toBatches([{ name: 'Alice' }, { name: 'Bob' }], [{ name: 'Carol' }]),
					systemColumnsIgnored: [],
				});

				const result = await dataTableService.importCsvToExistingTable(
					dataTableId,
					projectId,
					fileId,
				);

				expect(result.importedRowCount).toBe(3);
				expect(mockTransactionRunner.run).toHaveBeenCalledWith({}, expect.any(Function));
				expect(mockDataTableColumnRepository.getColumnsInContext).toHaveBeenCalledWith(
					dataTableId,
					transactionContext,
				);
				expect(mockDataTableRowsRepository.insertRowsInContext).toHaveBeenCalledTimes(2);
				expect(mockDataTableRowsRepository.insertRowsInContext).toHaveBeenNthCalledWith(
					2,
					dataTableId,
					[{ name: 'Carol' }],
					tableColumns,
					'count',
					transactionContext,
				);
			});

			it('should pass through systemColumnsIgnored from csv import service', async () => {
				mockCsvImportService.validateAndBuildRowBatchesForExistingTable.mockResolvedValue({
					rowBatches: toBatches([{ name: 'Alice' }]),
					systemColumnsIgnored: ['id', 'createdAt', 'updatedAt'],
				});

				const result = await dataTableService.importCsvToExistingTable(
					dataTableId,
					projectId,
					fileId,
				);

				expect(result.importedRowCount).toBe(1);
				expect(result.systemColumnsIgnored).toEqual(['id', 'createdAt', 'updatedAt']);
			});

			it('should propagate validation errors from csv import service', async () => {
				mockCsvImportService.validateAndBuildRowBatchesForExistingTable.mockRejectedValue(
					new DataTableValidationError('CSV contains columns not found in the data table'),
				);

				await expect(
					dataTableService.importCsvToExistingTable(dataTableId, projectId, fileId),
				).rejects.toThrow(DataTableValidationError);

				expect(mockCsvImportService.cleanupFile).toHaveBeenCalledWith(claimedFileId);
			});

			it('should skip insertRows when csv import service returns 0 rows', async () => {
				mockCsvImportService.validateAndBuildRowBatchesForExistingTable.mockResolvedValue({
					rowBatches: toBatches(),
					systemColumnsIgnored: [],
				});

				const result = await dataTableService.importCsvToExistingTable(
					dataTableId,
					projectId,
					fileId,
				);

				expect(result.importedRowCount).toBe(0);
				expect(mockDataTableRowsRepository.insertRowsInContext).not.toHaveBeenCalled();
				expect(mockDataTableRepository.touchUpdatedAt).not.toHaveBeenCalled();
			});

			it('should stop before the rows exceed the remaining storage', async () => {
				mockDataTableSizeValidator.getRemainingStorageBytes.mockResolvedValue(100);
				const longValue = 'x'.repeat(60);
				mockCsvImportService.validateAndBuildRowBatchesForExistingTable.mockResolvedValue({
					rowBatches: toBatches([{ name: 'Alice' }], [{ name: longValue }], [{ name: 'Bob' }]),
					systemColumnsIgnored: [],
				});

				await expect(
					dataTableService.importCsvToExistingTable(dataTableId, projectId, fileId),
				).rejects.toThrow('Data table size limit exceeded');

				expect(mockDataTableRowsRepository.insertRowsInContext).toHaveBeenCalledTimes(1);
				expect(mockDataTableRepository.touchUpdatedAt).not.toHaveBeenCalled();
				expect(mockCsvImportService.cleanupFile).toHaveBeenCalledWith(claimedFileId);
			});

			it('should not read the file when it cannot be claimed', async () => {
				mockCsvImportService.claimFile.mockRejectedValue(
					new FileUploadError('The file was not found or was already imported.'),
				);

				await expect(
					dataTableService.importCsvToExistingTable(dataTableId, projectId, fileId),
				).rejects.toThrow(FileUploadError);

				expect(
					mockCsvImportService.validateAndBuildRowBatchesForExistingTable,
				).not.toHaveBeenCalled();
				expect(mockCsvImportService.cleanupFile).not.toHaveBeenCalled();
			});

			it('should clean up the claimed file after successful import', async () => {
				mockCsvImportService.validateAndBuildRowBatchesForExistingTable.mockResolvedValue({
					rowBatches: toBatches([{ name: 'Alice' }]),
					systemColumnsIgnored: [],
				});

				await dataTableService.importCsvToExistingTable(dataTableId, projectId, fileId);

				expect(mockCsvImportService.cleanupFile).toHaveBeenCalledWith(claimedFileId);
			});

			it('should clean up the claimed file even when import fails', async () => {
				mockCsvImportService.validateAndBuildRowBatchesForExistingTable.mockRejectedValue(
					new Error('parse error'),
				);

				await expect(
					dataTableService.importCsvToExistingTable(dataTableId, projectId, fileId),
				).rejects.toThrow();

				expect(mockCsvImportService.cleanupFile).toHaveBeenCalledWith(claimedFileId);
			});
		});

		describe('createDataTable with a file', () => {
			const dto = {
				name: 'Test Table',
				columns: [{ name: 'name', type: 'string' as const }],
				fileId,
			};

			beforeEach(() => {
				mockDataTableRepository.existsBy.mockResolvedValue(false);
				mockDataTableRepository.createDataTable.mockResolvedValue(mockDataTable);
				mockDataTableRepository.deleteDataTable.mockResolvedValue(true);
			});

			it('should import the rows from the claimed file', async () => {
				mockCsvImportService.buildRowBatchesForNewTable.mockResolvedValue(
					toBatches([{ name: 'Alice' }]),
				);

				await dataTableService.createDataTable(projectId, dto);

				expect(mockCsvImportService.claimFile).toHaveBeenCalledWith(fileId);
				expect(mockCsvImportService.buildRowBatchesForNewTable).toHaveBeenCalledWith(
					claimedFileId,
					true,
					tableColumns,
					dto.columns,
				);
				expect(mockDataTableRowsRepository.insertRowsInContext).toHaveBeenCalledTimes(1);
				expect(mockCsvImportService.cleanupFile).toHaveBeenCalledWith(claimedFileId);
			});

			it('should delete the new table when the rows exceed the remaining storage', async () => {
				mockDataTableSizeValidator.getRemainingStorageBytes.mockResolvedValue(10);
				mockCsvImportService.buildRowBatchesForNewTable.mockResolvedValue(
					toBatches([{ name: 'Alice' }]),
				);

				await expect(dataTableService.createDataTable(projectId, dto)).rejects.toThrow(
					'Data table size limit exceeded',
				);

				expect(mockDataTableRepository.deleteDataTable).toHaveBeenCalledWith(dataTableId);
				expect(mockCsvImportService.cleanupFile).toHaveBeenCalledWith(claimedFileId);
			});

			it('should delete the new table when the file cannot be claimed', async () => {
				mockCsvImportService.claimFile.mockRejectedValue(
					new FileUploadError('The file was not found or was already imported.'),
				);

				await expect(dataTableService.createDataTable(projectId, dto)).rejects.toThrow(
					FileUploadError,
				);

				expect(mockCsvImportService.buildRowBatchesForNewTable).not.toHaveBeenCalled();
				expect(mockDataTableRepository.deleteDataTable).toHaveBeenCalledWith(dataTableId);
				expect(mockCsvImportService.cleanupFile).not.toHaveBeenCalled();
			});
		});
	});

	describe('getManyRowsAndCount', () => {
		const projectId = 'test-project-id';
		const dataTableId = 'test-data-table-id';

		it('reads columns and rows inside one read-only transaction', async () => {
			// The runner hands the callback an enriched context. Both reads must receive
			// that exact object, not the root context the service passed in.
			const enrichedCtx: OperationContext = { trx: mock<Transaction>() };
			mockDataTableRepository.findOneBy.mockResolvedValue({ id: dataTableId } as DataTable);
			mockTransactionRunner.run.mockImplementation(async (_ctx, fn) => await fn(enrichedCtx));
			mockDataTableColumnRepository.getColumnsInContext.mockResolvedValue([]);
			mockDataTableRowsRepository.getManyAndCount.mockResolvedValue({ count: 0, data: [] });

			const result = await dataTableService.getManyRowsAndCount(dataTableId, projectId, {});

			expect(result).toEqual({ count: 0, data: [] });
			expect(mockTransactionRunner.run).toHaveBeenCalledTimes(1);
			expect(mockTransactionRunner.run).toHaveBeenCalledWith({}, expect.any(Function), {
				readOnly: true,
			});
			expect(mockDataTableColumnRepository.getColumnsInContext).toHaveBeenCalledTimes(1);
			expect(mockDataTableColumnRepository.getColumnsInContext).toHaveBeenCalledWith(
				dataTableId,
				enrichedCtx,
			);
			expect(mockDataTableColumnRepository.getColumnsInContext.mock.calls[0][1]).toBe(enrichedCtx);
			expect(mockDataTableRowsRepository.getManyAndCount).toHaveBeenCalledTimes(1);
			expect(mockDataTableRowsRepository.getManyAndCount).toHaveBeenCalledWith(
				dataTableId,
				{},
				[],
				enrichedCtx,
			);
			expect(mockDataTableRowsRepository.getManyAndCount.mock.calls[0][3]).toBe(enrichedCtx);
		});
	});

	describe('generateDataTableCsv', () => {
		const projectId = 'test-project-id';
		const dataTableId = 'test-data-table-id';
		const column = {
			id: 'column-id',
			dataTableId,
			name: 'value',
			type: 'string',
			index: 0,
		} as DataTableColumn;
		const row: DataTableRowReturn = {
			id: 1,
			createdAt: new Date('2025-01-01T00:00:00.000Z'),
			updatedAt: new Date('2025-01-01T00:00:00.000Z'),
			value: 'one',
		};

		const makeRows = (from: number, to: number, value: string): DataTableRowReturn[] =>
			Array.from({ length: to - from + 1 }, (_, index) => ({ ...row, id: from + index, value }));

		const consume = async (stream: AsyncIterable<unknown>) => {
			for await (const chunk of stream) Buffer.from(chunk as Uint8Array);
		};

		beforeEach(() => {
			mockDataTableRepository.findOneBy.mockResolvedValue({
				id: dataTableId,
				projectId,
				name: 'CSV table',
			} as DataTable);
			mockDataTableColumnRepository.getColumnsInContext.mockResolvedValue([column]);
			mockDataTableRowsRepository.getDatabaseTime.mockResolvedValue('2026-01-01 00:00:00.000');
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(1);
			mockDataTableRowsRepository.getRowsAfterId.mockResolvedValue([row]);
			mockTransactionRunner.run.mockImplementation(async (_ctx, fn) => await fn({}));
		});

		it('reads every page within the snapshot taken when the export starts', async () => {
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(2);
			mockDataTableRowsRepository.getRowsAfterId
				.mockResolvedValueOnce([row])
				.mockResolvedValueOnce([{ ...row, id: 2, value: 'two' }]);
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);

			await consume(csvStream);

			const snapshot = { maxId: 2, startedAt: '2026-01-01 00:00:00.000' };
			expect(mockDataTableRowsRepository.getRowsAfterId.mock.calls.map((call) => call[3])).toEqual([
				snapshot,
				snapshot,
			]);
		});

		it('emits one BOM and reads the next page when requested', async () => {
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(2);
			mockDataTableRowsRepository.getRowsAfterId
				.mockResolvedValueOnce([row])
				.mockResolvedValueOnce([{ ...row, id: 2, value: 'two' }]);
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);
			const iterator = csvStream[Symbol.asyncIterator]();

			const header = await iterator.next();
			expect(Buffer.from(header.value).toString('utf8')).toBe('\uFEFFid,value,createdAt,updatedAt');
			// The stream may read one page ahead of the consumer.
			expect(mockDataTableRowsRepository.getRowsAfterId.mock.calls.length).toBeLessThanOrEqual(1);

			const firstChunk = await iterator.next();
			expect(Buffer.from(firstChunk.value).toString('utf8')).toContain('\n1,one');

			const secondChunk = await iterator.next();
			expect(Buffer.from(secondChunk.value).toString('utf8')).toContain('\n2,two');

			await expect(iterator.next()).resolves.toMatchObject({ done: true });
			expect(mockDataTableRowsRepository.getRowsAfterId).toHaveBeenCalledTimes(2);
		});

		it('writes one chunk per page', async () => {
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(3);
			mockDataTableRowsRepository.getRowsAfterId.mockResolvedValueOnce(makeRows(1, 3, 'v'));
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);

			const chunks: string[] = [];
			for await (const chunk of csvStream) chunks.push(Buffer.from(chunk).toString('utf8'));

			expect(chunks).toHaveLength(2);
			expect(chunks[1].split('\n').filter(Boolean)).toHaveLength(3);
		});

		it('does not fetch more than one wide page while the consumer is stalled', async () => {
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(1000);
			mockDataTableRowsRepository.getRowsAfterId.mockResolvedValue(
				makeRows(1, 100, 'x'.repeat(100_000)),
			);
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);
			const iterator = csvStream[Symbol.asyncIterator]();
			await iterator.next();
			await iterator.next();

			await new Promise((resolve) => setTimeout(resolve, 25));
			// One page is held by the consumer, at most one more is read ahead.
			expect(mockDataTableRowsRepository.getRowsAfterId.mock.calls.length).toBeLessThanOrEqual(2);
			csvStream.destroy();
		});

		it('does not fetch another page after disconnect at the header', async () => {
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(2);
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);
			await csvStream[Symbol.asyncIterator]().next();

			csvStream.destroy();
			await new Promise((resolve) => setImmediate(resolve));
			expect(mockDataTableRowsRepository.getRowsAfterId.mock.calls.length).toBeLessThanOrEqual(1);
		});

		it('emits only the header and reads no page for an empty table', async () => {
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(0);
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);

			const chunks: string[] = [];
			for await (const chunk of csvStream) chunks.push(Buffer.from(chunk).toString('utf8'));

			expect(chunks).toEqual(['\uFEFFid,value,createdAt,updatedAt']);
			expect(mockDataTableRowsRepository.getRowsAfterId).not.toHaveBeenCalled();
		});

		it('fails the stream when a page cannot be read', async () => {
			const failure = new Error('page failed');
			mockDataTableRowsRepository.getRowsAfterId.mockRejectedValue(failure);
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);

			await expect(consume(csvStream)).rejects.toMatchObject({ cause: failure });
			expect(mockDataTableRowsRepository.getRowsAfterId).toHaveBeenCalledTimes(1);
		});

		it('fails the stream when a later page cannot be read', async () => {
			const failure = new Error('later page failed');
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(2);
			mockDataTableRowsRepository.getRowsAfterId
				.mockResolvedValueOnce([row])
				.mockRejectedValueOnce(failure);
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);

			const error: unknown = await consume(csvStream).catch((e: unknown) => e);
			expect(error).toBeInstanceOf(OperationalError);
			expect(error).toMatchObject({
				message: 'Data table CSV export failed',
				level: 'error',
				cause: failure,
				extra: { dataTableId, lastId: 1 },
			});
			expect(mockDataTableRowsRepository.getRowsAfterId).toHaveBeenCalledTimes(2);
		});

		it('does not request another page after the stream is destroyed during a pending page read', async () => {
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(3);
			let resolvePage!: (rows: DataTableRowReturn[]) => void;
			mockDataTableRowsRepository.getRowsAfterId
				.mockResolvedValueOnce([row])
				.mockImplementationOnce(
					async () => await new Promise((resolve) => (resolvePage = resolve)),
				);
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);
			const iterator = csvStream[Symbol.asyncIterator]();
			await iterator.next();
			await iterator.next();
			const pendingChunk = iterator.next();
			await vi.waitFor(() =>
				expect(mockDataTableRowsRepository.getRowsAfterId).toHaveBeenCalledTimes(2),
			);

			csvStream.destroy();
			resolvePage([{ ...row, id: 2, value: 'two' }]);
			await pendingChunk.catch(() => undefined);
			await new Promise((resolve) => setImmediate(resolve));
			expect(mockDataTableRowsRepository.getRowsAfterId).toHaveBeenCalledTimes(2);
		});

		it('reads pages of 100 rows', async () => {
			mockDataTableRowsRepository.getMaxId.mockResolvedValue(250);
			mockDataTableRowsRepository.getRowsAfterId
				.mockResolvedValueOnce(makeRows(1, 100, 'v'))
				.mockResolvedValueOnce(makeRows(101, 200, 'v'))
				.mockResolvedValueOnce(makeRows(201, 250, 'v'));
			const { csvStream } = await dataTableService.generateDataTableCsv(dataTableId, projectId);

			await consume(csvStream);

			const limits = mockDataTableRowsRepository.getRowsAfterId.mock.calls.map((call) => call[2]);
			expect(limits).toEqual([100, 100, 100]);
		});
	});

	describe('getOne', () => {
		const projectId = 'test-project-id';
		const dataTableId = 'test-data-table-id';

		it('should return the data table with columns when it exists', async () => {
			const mockDataTable = {
				id: dataTableId,
				name: 'Test Table',
				projectId,
				columns: [],
				project: { id: projectId },
			} as unknown as DataTable;
			mockDataTableRepository.findOne.mockResolvedValue(mockDataTable);

			const result = await dataTableService.getOne(dataTableId, projectId);

			expect(result).toEqual(mockDataTable);
			expect(mockDataTableRepository.findOne).toHaveBeenCalledWith({
				where: { id: dataTableId, project: { id: projectId } },
				relations: ['project', 'columns'],
			});
		});

		it('should throw DataTableNotFoundError when the table is missing', async () => {
			mockDataTableRepository.findOne.mockResolvedValue(null);

			await expect(dataTableService.getOne(dataTableId, projectId)).rejects.toThrow(
				DataTableNotFoundError,
			);
		});
	});

	describe('resolveOwningProjectId', () => {
		const projectId = 'test-project-id';
		const user = { id: 'user-1' } as User;

		it('should return the personal project when no projectId is given', async () => {
			mockProjectRepository.getPersonalProjectForUserOrFail.mockResolvedValue({
				id: projectId,
			} as never);

			const result = await dataTableService.resolveOwningProjectId(user);

			expect(result).toBe(projectId);
			expect(mockProjectRepository.getPersonalProjectForUserOrFail).toHaveBeenCalledWith(user.id);
		});

		it('should return the given project when the user has create scope', async () => {
			mockProjectRepository.findExistingIds.mockResolvedValue([projectId]);
			mockProjectScopeService.getProjectRoleSlugs.mockResolvedValue(['project:admin']);
			mockProjectRepository.findOneWithUserRoles.mockResolvedValue({ id: projectId } as never);

			const result = await dataTableService.resolveOwningProjectId(user, projectId);

			expect(result).toBe(projectId);
			expect(mockProjectScopeService.getProjectRoleSlugs).toHaveBeenCalledWith(user, [
				'dataTable:create',
			]);
		});

		it('should allow a global scope without a project role', async () => {
			mockProjectRepository.findExistingIds.mockResolvedValue([projectId]);
			mockProjectScopeService.getProjectRoleSlugs.mockResolvedValue(null);
			mockProjectRepository.findOneWithUserRoles.mockResolvedValue({ id: projectId } as never);

			await expect(dataTableService.resolveOwningProjectId(user, projectId)).resolves.toBe(
				projectId,
			);
			expect(mockProjectRepository.findOneWithUserRoles).toHaveBeenCalledWith(
				projectId,
				user.id,
				undefined,
			);
		});

		it('should throw ProjectNotFoundError when the project does not exist', async () => {
			mockProjectRepository.findExistingIds.mockResolvedValue([]);

			await expect(dataTableService.resolveOwningProjectId(user, projectId)).rejects.toThrow(
				ProjectNotFoundError,
			);
		});

		it('should throw DataTableAccessDeniedError when the user cannot create in the project', async () => {
			mockProjectRepository.findExistingIds.mockResolvedValue([projectId]);
			mockProjectScopeService.getProjectRoleSlugs.mockResolvedValue([]);
			mockProjectRepository.findOneWithUserRoles.mockResolvedValue(null);

			await expect(dataTableService.resolveOwningProjectId(user, projectId)).rejects.toThrow(
				DataTableAccessDeniedError,
			);
		});
	});

	describe('assertRowReadAccessIfReturningRows', () => {
		const user = mock<User>();

		beforeEach(() => {
			mockProjectScopeService.getProjectIds.mockResolvedValue(['project-1']);
			mockDataTableRepository.findProjectIdForScope.mockResolvedValue('project-1');
			mockModuleRegistry.isActive.mockReturnValue(true);
		});

		it('skips the read check when the operation returns no rows', async () => {
			await dataTableService.assertRowReadAccessIfReturningRows(user, 'table-1', {});

			expect(mockProjectScopeService.getProjectIds).not.toHaveBeenCalled();
			expect(mockDataTableRepository.findProjectIdForScope).not.toHaveBeenCalled();
		});

		it.each([{ returnData: true }, { dryRun: true, returnData: false }])(
			'checks the table project when the operation returns rows: %j',
			async (options) => {
				await dataTableService.assertRowReadAccessIfReturningRows(user, 'table-1', options);

				expect(mockProjectScopeService.getProjectIds).toHaveBeenCalledWith(user, [
					'dataTable:readRow',
				]);
				expect(mockDataTableRepository.findProjectIdForScope).toHaveBeenCalledWith('table-1');
			},
		);

		it('allows a global scope before resolving the table', async () => {
			mockProjectScopeService.getProjectIds.mockResolvedValue(null);
			mockModuleRegistry.isActive.mockReturnValue(false);

			await dataTableService.assertRowReadAccessIfReturningRows(user, 'table-1', {
				returnData: true,
			});

			expect(mockDataTableRepository.findProjectIdForScope).not.toHaveBeenCalled();
		});

		it('rejects a table in a project without row-read access', async () => {
			mockDataTableRepository.findProjectIdForScope.mockResolvedValue('project-2');

			await expect(
				dataTableService.assertRowReadAccessIfReturningRows(user, 'table-1', { returnData: true }),
			).rejects.toThrow(ForbiddenError);
		});

		it('rejects a dry run when the user has no readable projects', async () => {
			mockProjectScopeService.getProjectIds.mockResolvedValue([]);

			await expect(
				dataTableService.assertRowReadAccessIfReturningRows(user, 'table-1', {
					dryRun: true,
					returnData: false,
				}),
			).rejects.toThrow(ForbiddenError);
		});

		it('reports a missing table', async () => {
			mockDataTableRepository.findProjectIdForScope.mockResolvedValue(null);

			await expect(
				dataTableService.assertRowReadAccessIfReturningRows(user, 'table-1', { returnData: true }),
			).rejects.toThrow(NotFoundError);
		});

		it('reports a missing table when the module is disabled', async () => {
			mockModuleRegistry.isActive.mockReturnValue(false);

			await expect(
				dataTableService.assertRowReadAccessIfReturningRows(user, 'table-1', { returnData: true }),
			).rejects.toThrow('Data table with ID "table-1" not found.');
			expect(mockDataTableRepository.findProjectIdForScope).not.toHaveBeenCalled();
		});
	});
});
