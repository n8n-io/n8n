import { EventService } from '@n8n/backend-services';
import { mockLogger, mockInstance } from '@n8n/backend-test-utils';
import type { OperationContext, Transaction, WorkflowHistory } from '@n8n/db';
import {
	Person,
	WorkflowHistoryRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import type { UpdateResult } from '@n8n/typeorm';
import { mock, mockClear } from 'vitest-mock-extended';

import { SharedWorkflowNotFoundError } from '@/errors/shared-workflow-not-found.error';
import { WorkflowHistoryVersionNotFoundError } from '@/errors/workflow-history-version-not-found.error';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';
import { WorkflowHistoryService } from '@/workflows/workflow-history/workflow-history.service';
import { getWorkflow, getWorkflowHistory } from '@test-integration/workflow';
import { mockServiceAccount } from '@test/mock-objects';

const workflowHistoryRepository = mockInstance(WorkflowHistoryRepository);
const workflowPublishHistoryRepository = mockInstance(WorkflowPublishHistoryRepository);
const workflowRepository = mockInstance(WorkflowRepository);
const logger = mockLogger();
const workflowFinderService = mockInstance(WorkflowFinderService);
const eventService = mockInstance(EventService);
const workflowHistoryService = new WorkflowHistoryService(
	logger,
	workflowHistoryRepository,
	workflowPublishHistoryRepository,
	workflowRepository,
	workflowFinderService,
	eventService,
);
const testPerson = Object.assign(new Person(), {
	id: '1234',
	password: 'passwordHash',
	mfaEnabled: false,
	firstName: 'John',
	lastName: 'Doe',
});

const mockUpdateResult: UpdateResult = {
	affected: 1,
	generatedMaps: [],
	raw: [],
};

describe('WorkflowHistoryService', () => {
	beforeEach(() => {
		mockClear(logger.error);
		mockClear(workflowHistoryRepository.insert);
		mockClear(workflowHistoryRepository.insertVersion);
		mockClear(workflowHistoryRepository.update);
		mockClear(workflowHistoryRepository.find);
		mockClear(workflowHistoryRepository.findOne);
		mockClear(workflowPublishHistoryRepository.find);
		mockClear(workflowPublishHistoryRepository.findByVersion);
		mockClear(workflowFinderService.findWorkflowForUser);
	});

	describe('saveVersion', () => {
		it.each([false, true])(
			'uses the supplied transaction and preserves authors when propagateErrors is %s',
			async (propagateErrors) => {
				const workflow = getWorkflow({ addNodeWithoutCreds: true });
				workflow.connections = {};
				const ctx: OperationContext = { trx: mock<Transaction>() };
				await workflowHistoryService.saveVersion(
					testPerson,
					workflow,
					'workflow-1',
					false,
					'n8n-ai',
					undefined,
					undefined,
					{ ctx, propagateErrors },
				);
				expect(workflowHistoryRepository.insertVersion).toHaveBeenCalledWith(
					expect.objectContaining({ authors: 'John Doe (with n8n Assistant)' }),
					ctx,
				);
				expect(workflowHistoryRepository.insert).not.toHaveBeenCalled();
			},
		);

		it.each([false, true])(
			'propagates the original history error when requested with transaction %s',
			async (inTransaction) => {
				const workflow = getWorkflow({ addNodeWithoutCreds: true });
				workflow.connections = {};
				const ctx: OperationContext | undefined = inTransaction
					? { trx: mock<Transaction>() }
					: undefined;
				const insert = inTransaction
					? workflowHistoryRepository.insertVersion
					: workflowHistoryRepository.insert;
				const error = new Error('History unavailable');
				insert.mockRejectedValueOnce(error);
				await expect(
					workflowHistoryService.saveVersion(
						testPerson,
						workflow,
						'workflow-1',
						false,
						'n8n-ai',
						undefined,
						undefined,
						{ ctx, propagateErrors: true },
					),
				).rejects.toBe(error);
				expect(logger.error).not.toHaveBeenCalled();
			},
		);

		it('logs history errors by default with a supplied transaction', async () => {
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.connections = {};
			const ctx: OperationContext = { trx: mock<Transaction>() };
			const error = new Error('History unavailable');
			workflowHistoryRepository.insertVersion.mockRejectedValueOnce(error);

			await expect(
				workflowHistoryService.saveVersion(
					testPerson,
					workflow,
					'workflow-1',
					false,
					'n8n-ai',
					undefined,
					undefined,
					{ ctx },
				),
			).resolves.toBeUndefined();
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to save workflow history version for workflow workflow-1',
				{ error },
			);
			expect(workflowHistoryRepository.insert).not.toHaveBeenCalled();
		});

		it('should save a new version when nodes and connections are present', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';

			// Act
			await workflowHistoryService.saveVersion(testPerson, workflow, workflowId);

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith({
				authors: 'John Doe',
				connections: {},
				nodes: workflow.nodes,
				nodeGroups: workflow.nodeGroups,
				versionId: workflow.versionId,
				workflowId,
				autosaved: false,
				settings: { engineType: 'v1' },
				isDisposable: false,
			});
		});

		it('should save a new version with nodeGroups when provided', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';
			const nodeGroups = [{ id: 'group1', name: 'Data Fetching', nodeIds: ['node1', 'node2'] }];

			// Act
			await workflowHistoryService.saveVersion(testPerson, { ...workflow, nodeGroups }, workflowId);

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith({
				authors: 'John Doe',
				connections: {},
				nodes: workflow.nodes,
				nodeGroups,
				versionId: workflow.versionId,
				workflowId,
				autosaved: false,
				settings: { engineType: 'v1' },
				isDisposable: false,
			});
		});

		it('should save a new version with autosaved: true when autosaved parameter is true', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';

			// Act
			await workflowHistoryService.saveVersion(testPerson, workflow, workflowId, true);

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith({
				authors: 'John Doe',
				connections: {},
				nodes: workflow.nodes,
				nodeGroups: workflow.nodeGroups,
				versionId: workflow.versionId,
				workflowId,
				autosaved: true,
				settings: { engineType: 'v1' },
				isDisposable: false,
			});
		});

		it('should save a new version with autosaved: false when autosaved parameter is false', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';

			// Act
			await workflowHistoryService.saveVersion(testPerson, workflow, workflowId, false);

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith({
				authors: 'John Doe',
				connections: {},
				nodes: workflow.nodes,
				nodeGroups: workflow.nodeGroups,
				versionId: workflow.versionId,
				workflowId,
				autosaved: false,
				settings: { engineType: 'v1' },
				isDisposable: false,
			});
		});

		it('should store only the version-scoped settings', async () => {
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.connections = {};
			workflow.versionId = '456';
			workflow.settings = { engineType: 'v2', availableInMCP: true };

			await workflowHistoryService.saveVersion(testPerson, workflow, '123');

			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith(
				expect.objectContaining({ settings: { engineType: 'v2' } }),
			);
		});

		it('should annotate authors with "(via MCP)" when source is n8n-mcp', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';

			// Act
			await workflowHistoryService.saveVersion(testPerson, workflow, workflowId, false, 'n8n-mcp');

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith(
				expect.objectContaining({ authors: 'John Doe (via MCP)' }),
			);
		});

		it('should name a service account author by its name', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';
			const serviceAccount = mockServiceAccount();

			// Act
			await workflowHistoryService.saveVersion(
				serviceAccount,
				workflow,
				workflowId,
				false,
				'n8n-mcp',
			);

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith(
				expect.objectContaining({ authors: 'Deploy bot (via MCP)' }),
			);
		});

		it('should keep the plain author name for non-MCP sources', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';

			// Act
			await workflowHistoryService.saveVersion(testPerson, workflow, workflowId, false, 'ui');

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith(
				expect.objectContaining({ authors: 'John Doe' }),
			);
		});

		it.each([
			['n8n-mcp', true],
			['ui', false],
			['n8n-ai', false],
		] as const)('should store isDisposable for source %s as %s', async (source, isDisposable) => {
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.connections = {};
			workflow.versionId = '456';

			await workflowHistoryService.saveVersion(testPerson, workflow, '123', false, source);

			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith(
				expect.objectContaining({ isDisposable }),
			);
		});

		it('should persist version name and description when metadata is provided', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';

			// Act
			await workflowHistoryService.saveVersion(
				testPerson,
				workflow,
				workflowId,
				false,
				'n8n-mcp',
				undefined,
				{ name: 'Added Slack alert', description: 'Notifies #ops on failure' },
			);

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith(
				expect.objectContaining({
					name: 'Added Slack alert',
					description: 'Notifies #ops on failure',
				}),
			);
		});

		it('should not set name or description when metadata is partial', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';

			// Act
			await workflowHistoryService.saveVersion(
				testPerson,
				workflow,
				workflowId,
				false,
				'n8n-mcp',
				undefined,
				{ name: 'Added Slack alert' },
			);

			// Assert
			const inserted = workflowHistoryRepository.insert.mock.calls[0][0];
			expect(inserted).toEqual(expect.objectContaining({ name: 'Added Slack alert' }));
			expect(inserted).not.toHaveProperty('description');
		});

		it('should throw an error when nodes or connections are missing', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.id = workflowId;
			workflow.versionId = '456';
			// Nodes are set but connections is empty

			// Act & Assert
			await expect(
				workflowHistoryService.saveVersion(testPerson, workflow, workflowId),
			).rejects.toThrow(
				'Cannot save workflow history: nodes and connections are required for workflow 123',
			);
			expect(workflowHistoryRepository.insert).not.toHaveBeenCalled();
		});

		it('should log an error when failed to save workflow history version', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			const workflowId = '123';
			workflow.connections = {};
			workflow.id = workflowId;
			workflow.versionId = '456';
			workflowHistoryRepository.insert.mockRejectedValueOnce(new Error('Test error'));

			// Act
			await workflowHistoryService.saveVersion(testPerson, workflow, workflowId);

			// Assert
			expect(workflowHistoryRepository.insert).toHaveBeenCalled();
		});
	});

	describe('getVersion', () => {
		it('should not load publish history when the scope is none', async () => {
			// Arrange
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = '123';
			const version = getWorkflowHistory(workflow, { versionId: 'version1' });
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);
			workflowHistoryRepository.findOne.mockResolvedValueOnce(version);

			// Act
			const result = await workflowHistoryService.getVersion(testPerson, workflow.id, 'version1', {
				publishHistory: 'none',
			});

			// Assert
			expect(result).toBe(version);
			expect(workflowPublishHistoryRepository.findByVersion).not.toHaveBeenCalled();
		});
	});

	describe('getVersionsByIds', () => {
		it('should return empty array when versionIds is empty', async () => {
			// Arrange
			const workflowId = '123';
			const versionIds: string[] = [];

			// Act
			const result = await workflowHistoryService.getVersionsByIds(
				testPerson,
				workflowId,
				versionIds,
			);

			// Assert
			expect(result).toEqual([]);
			expect(workflowFinderService.findWorkflowForUser).not.toHaveBeenCalled();
			expect(workflowHistoryRepository.find).not.toHaveBeenCalled();
		});

		it('should throw SharedWorkflowNotFoundError when workflow not found for user', async () => {
			// Arrange
			const workflowId = '123';
			const versionIds = ['version1', 'version2'];
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(null);

			// Act & Assert
			await expect(
				workflowHistoryService.getVersionsByIds(testPerson, workflowId, versionIds),
			).rejects.toThrow(SharedWorkflowNotFoundError);
			expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith(
				workflowId,
				testPerson,
				['workflow:read'],
			);
		});

		it('should return only existing versions from the provided list', async () => {
			// Arrange
			const workflowId = '123';
			const versionIds = ['version1', 'version2', 'version3'];
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = workflowId;
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);

			const mockVersions = [
				getWorkflowHistory(workflow, { versionId: 'version1', createdAt: new Date('2024-01-01') }),
				getWorkflowHistory(workflow, { versionId: 'version3', createdAt: new Date('2024-01-03') }),
			];
			workflowHistoryRepository.find.mockResolvedValueOnce(mockVersions);

			// Act
			const result = await workflowHistoryService.getVersionsByIds(
				testPerson,
				workflowId,
				versionIds,
			);

			// Assert
			expect(result).toEqual([
				{ versionId: 'version1', createdAt: new Date('2024-01-01') },
				{ versionId: 'version3', createdAt: new Date('2024-01-03') },
			]);
		});

		it('should return versionId and createdAt for each found version', async () => {
			// Arrange
			const workflowId = '123';
			const versionIds = ['version1'];
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = workflowId;
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);

			const createdAt = new Date('2024-01-01');
			const mockVersions = [getWorkflowHistory(workflow, { versionId: 'version1', createdAt })];
			workflowHistoryRepository.find.mockResolvedValueOnce(mockVersions);

			// Act
			const result = await workflowHistoryService.getVersionsByIds(
				testPerson,
				workflowId,
				versionIds,
			);

			// Assert
			expect(result).toEqual([{ versionId: 'version1', createdAt }]);
			expect(result[0]).toHaveProperty('versionId');
			expect(result[0]).toHaveProperty('createdAt');
			expect(Object.keys(result[0])).toHaveLength(2);
		});

		it('should call workflowFinderService.findWorkflowForUser with correct parameters', async () => {
			// Arrange
			const workflowId = '123';
			const versionIds = ['version1'];
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = workflowId;
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);
			workflowHistoryRepository.find.mockResolvedValueOnce([]);

			// Act
			await workflowHistoryService.getVersionsByIds(testPerson, workflowId, versionIds);

			// Assert
			expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith(
				workflowId,
				testPerson,
				['workflow:read'],
			);
		});
	});

	describe('updateVersionForUser', () => {
		it('should update version after checking permissions', async () => {
			// Arrange
			const workflowId = '123';
			const versionId = 'version1';
			const updateData = { name: 'Updated Name' };
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = workflowId;

			const mockVersion = getWorkflowHistory(workflow, {
				versionId,
				workflowId,
				name: 'Original Name',
				description: 'Original Description',
				autosaved: true,
			});

			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);
			workflowHistoryRepository.findOne.mockResolvedValueOnce(mockVersion);
			workflowHistoryRepository.update.mockResolvedValue(mockUpdateResult);

			// Act
			await workflowHistoryService.updateVersionForUser(
				testPerson,
				workflowId,
				versionId,
				updateData,
			);

			// Assert
			expect(workflowFinderService.findWorkflowForUser).toHaveBeenCalledWith(
				workflowId,
				testPerson,
				['workflow:update'],
			);
			expect(workflowHistoryRepository.findOne).toHaveBeenCalledWith({
				where: { workflowId, versionId },
			});
			expect(workflowHistoryRepository.update).toHaveBeenCalledWith(
				{ versionId, workflowId },
				expect.objectContaining(updateData),
			);
		});

		it.each([{ name: 'Release' }, { description: 'Ready' }])(
			'should clear the disposable flag when a person updates %o',
			async (updateData) => {
				const workflow = getWorkflow({ addNodeWithoutCreds: true });
				workflow.id = '123';
				workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);
				workflowHistoryRepository.findOne.mockResolvedValueOnce(
					getWorkflowHistory(workflow, { versionId: 'version1', workflowId: '123' }),
				);
				workflowHistoryRepository.update.mockResolvedValue(mockUpdateResult);

				await workflowHistoryService.updateVersionForUser(
					testPerson,
					'123',
					'version1',
					updateData,
				);

				expect(workflowHistoryRepository.update).toHaveBeenCalledWith(
					{ versionId: 'version1', workflowId: '123' },
					{ ...updateData, isDisposable: false },
				);
			},
		);

		it('should keep the disposable flag when n8n-mcp names the version', async () => {
			const updateData = { name: 'Release' };
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = '123';
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);
			workflowHistoryRepository.findOne.mockResolvedValueOnce(
				getWorkflowHistory(workflow, { versionId: 'version1', workflowId: '123' }),
			);
			workflowHistoryRepository.update.mockResolvedValue(mockUpdateResult);

			await workflowHistoryService.updateVersionForUser(
				testPerson,
				'123',
				'version1',
				updateData,
				'n8n-mcp',
			);

			expect(workflowHistoryRepository.update).toHaveBeenCalledWith(
				{ versionId: 'version1', workflowId: '123' },
				updateData,
			);
		});

		it('should pass the source to the workflow-version-updated event', async () => {
			const workflowId = '123';
			const versionId = 'version1';
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = workflowId;

			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);
			workflowHistoryRepository.findOne.mockResolvedValueOnce(
				getWorkflowHistory(workflow, { versionId, workflowId }),
			);
			workflowHistoryRepository.update.mockResolvedValue(mockUpdateResult);

			await workflowHistoryService.updateVersionForUser(
				testPerson,
				workflowId,
				versionId,
				{ name: 'Release' },
				'n8n-ai',
			);

			expect(eventService.emit).toHaveBeenCalledWith(
				'workflow-version-updated',
				expect.objectContaining({ workflowId, versionId, source: 'n8n-ai' }),
			);
		});

		it('should throw SharedWorkflowNotFoundError when workflow not found for user', async () => {
			// Arrange
			const workflowId = '123';
			const versionId = 'version1';
			const updateData = { name: 'Updated Name' };
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(null);

			// Act & Assert
			await expect(
				workflowHistoryService.updateVersionForUser(testPerson, workflowId, versionId, updateData),
			).rejects.toThrow(SharedWorkflowNotFoundError);
			expect(workflowHistoryRepository.update).not.toHaveBeenCalled();
		});

		it('should throw WorkflowHistoryVersionNotFoundError when version not found', async () => {
			// Arrange
			const workflowId = '123';
			const versionId = 'version1';
			const updateData = { name: 'Updated Name' };
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = workflowId;

			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);
			workflowHistoryRepository.findOne.mockResolvedValueOnce(null);

			// Act & Assert
			await expect(
				workflowHistoryService.updateVersionForUser(testPerson, workflowId, versionId, updateData),
			).rejects.toThrow(WorkflowHistoryVersionNotFoundError);
			expect(workflowHistoryRepository.update).not.toHaveBeenCalled();
		});
	});

	describe('getPublishTimeline', () => {
		it('should throw SharedWorkflowNotFoundError when workflow not found for user', async () => {
			const workflowId = '123';
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(null);

			await expect(
				workflowHistoryService.getPublishTimeline(testPerson, workflowId, { offset: 0, limit: 10 }),
			).rejects.toThrow(SharedWorkflowNotFoundError);
		});

		it('should return publish timeline events with version names', async () => {
			const workflowId = '123';
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = workflowId;
			workflowFinderService.findWorkflowForUser.mockResolvedValueOnce(workflow);

			const createdAt = new Date();
			const mockEvents = [
				{
					id: 1,
					workflowId,
					versionId: 'v1',
					event: 'activated' as const,
					createdAt,
					userId: null,
					user: null,
					workflowHistory: { name: 'Release 1', settings: { engineType: 'v2' } } as WorkflowHistory,
				},
				{
					id: 2,
					workflowId,
					versionId: 'v1',
					event: 'deactivated' as const,
					createdAt,
					userId: null,
					user: null,
					workflowHistory: null,
				},
			];

			workflowPublishHistoryRepository.findTimelinePage.mockResolvedValueOnce(mockEvents as never);

			const result = await workflowHistoryService.getPublishTimeline(testPerson, workflowId, {
				offset: 20,
				limit: 10,
			});

			expect(result).toEqual([
				{
					id: 1,
					workflowId,
					versionId: 'v1',
					event: 'activated',
					createdAt,
					user: null,
					versionName: 'Release 1',
					settings: { engineType: 'v2' },
				},
				{
					id: 2,
					workflowId,
					versionId: 'v1',
					event: 'deactivated',
					createdAt,
					user: null,
					versionName: null,
					settings: null,
				},
			]);
			expect(workflowPublishHistoryRepository.findTimelinePage).toHaveBeenCalledWith(workflowId, {
				offset: 20,
				limit: 10,
			});
		});
	});

	describe('updateVersion', () => {
		it('should update version without permission checks', async () => {
			// Arrange
			const workflowId = '123';
			const versionId = 'version1';
			const updateData = { name: 'Updated Name', description: 'Updated Description' };
			workflowHistoryRepository.update.mockResolvedValue(mockUpdateResult);

			// Act
			await workflowHistoryService.updateVersion(workflowId, versionId, updateData);

			// Assert
			expect(workflowHistoryRepository.update).toHaveBeenCalledWith(
				{ versionId, workflowId },
				updateData,
			);
			expect(workflowFinderService.findWorkflowForUser).not.toHaveBeenCalled();
			expect(workflowHistoryRepository.findOne).not.toHaveBeenCalled();
		});

		it('should allow updating name and description', async () => {
			// Arrange
			const workflowId = '123';
			const versionId = 'version1';
			const updateData = {
				name: 'Updated Name',
				description: 'Updated Description',
			};
			workflowHistoryRepository.update.mockResolvedValue(mockUpdateResult);

			// Act
			await workflowHistoryService.updateVersion(workflowId, versionId, updateData);

			// Assert
			expect(workflowHistoryRepository.update).toHaveBeenCalledWith(
				{ versionId, workflowId },
				updateData,
			);
		});
	});

	describe('snapshotCurrent', () => {
		it('returns the existing versionId without inserting when a row already exists for the workflow draft', async () => {
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = 'wf-1';
			workflow.versionId = 'wfv-current';
			workflowRepository.findOneBy.mockResolvedValueOnce(workflow);
			workflowHistoryRepository.findOne.mockResolvedValueOnce(
				getWorkflowHistory(workflow, { versionId: 'wfv-current' }),
			);

			const result = await workflowHistoryService.snapshotCurrent('wf-1');

			expect(result).toEqual({ versionId: 'wfv-current' });
			expect(workflowHistoryRepository.insert).not.toHaveBeenCalled();
		});

		it('inserts a snapshot when no history row exists for the workflow draft', async () => {
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = 'wf-1';
			workflow.versionId = 'wfv-fresh';
			workflow.connections = {};
			workflow.nodeGroups = [{ id: 'g1', name: 'Group 1', nodeIds: ['uuid-1234'] }];
			workflow.settings = { engineType: 'v2' };
			workflowRepository.findOneBy.mockResolvedValueOnce(workflow);
			// First findOne: no existing history row → insert path.
			// Second findOne: post-save verification that the row now exists.
			workflowHistoryRepository.findOne.mockResolvedValueOnce(null);
			workflowHistoryRepository.findOne.mockResolvedValueOnce(
				getWorkflowHistory(workflow, { versionId: 'wfv-fresh' }),
			);

			const result = await workflowHistoryService.snapshotCurrent('wf-1');

			expect(result).toEqual({ versionId: 'wfv-fresh' });
			expect(workflowHistoryRepository.insert).toHaveBeenCalledWith(
				expect.objectContaining({
					authors: 'eval-snapshot',
					versionId: 'wfv-fresh',
					workflowId: 'wf-1',
					nodes: workflow.nodes,
					connections: workflow.connections,
					nodeGroups: workflow.nodeGroups,
					settings: { engineType: 'v2' },
				}),
			);
		});

		it('throws when the workflow does not exist', async () => {
			workflowRepository.findOneBy.mockResolvedValueOnce(null);
			await expect(workflowHistoryService.snapshotCurrent('wf-missing')).rejects.toThrow(
				'Workflow wf-missing not found',
			);
		});

		it('throws when the snapshot insert silently fails (saveVersion swallowed the error)', async () => {
			// `saveVersion` logs+swallows insert errors so the regular save
			// flow can never be blocked by a history-row failure. For the
			// snapshot path that's a footgun: the caller would get back a
			// `versionId` with no matching row and hit a generic
			// `findVersion` assert deep inside the test runner. Verify that
			// `snapshotCurrent` re-fetches and fails loudly when the row did
			// not materialise.
			const workflow = getWorkflow({ addNodeWithoutCreds: true });
			workflow.id = 'wf-1';
			workflow.versionId = 'wfv-fresh';
			workflow.connections = {};
			workflowRepository.findOneBy.mockResolvedValueOnce(workflow);
			workflowHistoryRepository.findOne.mockResolvedValueOnce(null);
			// Simulate insert failure: saveVersion's try/catch logs the
			// underlying error and returns normally. The post-save verify
			// findOne still sees no row.
			workflowHistoryRepository.insert.mockRejectedValueOnce(new Error('insert blew up'));
			workflowHistoryRepository.findOne.mockResolvedValueOnce(null);

			await expect(workflowHistoryService.snapshotCurrent('wf-1')).rejects.toThrow(
				'Failed to persist workflow history snapshot for workflow wf-1',
			);
		});
	});
});
