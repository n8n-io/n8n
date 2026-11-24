import type { EventService } from '@n8n/backend-services';
import type { Mock, MockInstance } from 'vitest';
import type { SourceControlledFile } from '@n8n/api-types';
import { isContainedWithin } from '@n8n/backend-common';
import { GLOBAL_ADMIN_ROLE, GLOBAL_MEMBER_ROLE, Person, User, type WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';
import { InstanceSettings } from 'n8n-core';
import type { CommitResult, PullResult, PushResult } from 'simple-git';

import { SourceControlPreferencesService } from '@/modules/source-control.ee/source-control-preferences.service.ee';
import { SourceControlService } from '@/modules/source-control.ee/source-control.service.ee';
import { ForbiddenError } from '@n8n/errors';
import { SourceControlRemoteAheadError } from '../source-control-remote-ahead.error';
import type { SourceControlExportService } from '../source-control-export.service.ee';
import type { SourceControlGitService } from '../source-control-git.service.ee';
import type { SourceControlImportService } from '../source-control-import.service.ee';
import type { SourceControlContextFactory } from '../source-control-context.factory';
import type { SourceControlScopedService } from '../source-control-scoped.service';
import {
	SOURCE_CONTROL_DEFAULT_BRANCH_COLOR,
	SOURCE_CONTROL_DEFAULT_EMAIL,
	SOURCE_CONTROL_DEFAULT_NAME,
} from '../constants';
import { sourceControlFoldersExistCheck } from '../source-control-helper.ee';
import type { ExportResult } from '../types/export-result';
import { SourceControlGetStatus } from '../types/source-control-get-status';
import { mockServiceAccount } from '@test/mock-objects';

// Mock the status service to avoid complex dependency issues
const mockStatusService = {
	getStatus: vi.fn(),
};

vi.mock('@n8n/backend-common', async () => ({
	...(await vi.importActual<typeof import('@n8n/backend-common')>('@n8n/backend-common')),
	isContainedWithin: vi.fn(() => true),
}));

vi.mock('../source-control-helper.ee', async () => ({
	...(await vi.importActual<typeof import('../source-control-helper.ee')>(
		'../source-control-helper.ee',
	)),
	sourceControlFoldersExistCheck: vi.fn(() => true),
}));

// Reuse typed user mocks at module scope to avoid performance issues related to recreating nested proxy mocks per test
const globalAdminUser = mock<User>({ role: GLOBAL_ADMIN_ROLE });
const globalAdminUserWithId = mock<User>({ id: 'user-id', role: GLOBAL_ADMIN_ROLE });
const globalMemberUser = mock<User>({ role: GLOBAL_MEMBER_ROLE });
const globalMemberUserWithId = mock<User>({ id: 'user-id', role: GLOBAL_MEMBER_ROLE });

describe('SourceControlService', () => {
	const preferencesService = new SourceControlPreferencesService(
		Container.get(InstanceSettings),
		mock(),
		mock(),
		mock(),
		mock(),
		mock(),
	);
	const sourceControlImportService = mock<SourceControlImportService>();
	const sourceControlExportService = mock<SourceControlExportService>();
	const sourceControlContextFactory = mock<SourceControlContextFactory>();
	const sourceControlScopedService = mock<SourceControlScopedService>();
	const gitService = mock<SourceControlGitService>();
	const eventService = mock<EventService>();
	const sourceControlService = new SourceControlService(
		mock(), // logger
		gitService,
		preferencesService,
		sourceControlExportService,
		sourceControlImportService,
		sourceControlContextFactory,
		sourceControlScopedService,
		eventService, // event service
		mockStatusService as any, // status service
	);

	beforeEach(() => {
		vi.resetAllMocks();
		// A push or pull stores the synced commit. Keep the unit tests away from the settings table.
		vi.spyOn(preferencesService, 'setLastSyncedCommit').mockResolvedValue(undefined);
		vi.spyOn(sourceControlService, 'sanityCheck').mockResolvedValue(undefined);
		// Reset mock implementations
		mockStatusService.getStatus.mockReset();
		// The pull iterates this result, so an unmocked `undefined` would throw.
		sourceControlImportService.importCredentialsFromWorkFolder.mockResolvedValue([]);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('pushWorkfolder', () => {
		it('should push the workfolder', async () => {
			// Arrange
			const user = Object.assign(new User(), {
				role: GLOBAL_ADMIN_ROLE,
			});

			const mockPushResult = mock<PushResult>();
			const now = new Date().toISOString();

			// Prepare a set of files of all types, some deleted, some not
			const files: SourceControlledFile[] = [
				{
					file: 'workflow-1.json',
					id: 'wf-1',
					name: 'Workflow 1',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				{
					file: 'credential-1.json',
					id: 'cred-1',
					name: 'Credential 1',
					type: 'credential',
					status: 'created',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				{
					file: 'project-1.json',
					id: 'proj-1',
					name: 'Project 1',
					type: 'project',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				{
					file: 'folders.json',
					id: 'folders',
					name: 'Folders',
					type: 'folders',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				{
					file: 'variables.json',
					id: 'variables',
					name: 'Variables',
					type: 'variables',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				{
					file: 'data_tables.json',
					id: 'data-tables',
					name: 'Data Tables',
					type: 'datatable',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				{
					file: 'tags.json',
					id: 'tags',
					name: 'Tags',
					type: 'tags',
					status: 'modified',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				// Deleted resources
				{
					file: 'workflow-2.json',
					id: 'wf-2',
					name: 'Workflow 2',
					type: 'workflow',
					status: 'deleted',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				{
					file: 'credential-2.json',
					id: 'cred-2',
					name: 'Credential 2',
					type: 'credential',
					status: 'deleted',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
				{
					file: 'project-2.json',
					id: 'proj-2',
					name: 'Project 2',
					type: 'project',
					status: 'deleted',
					location: 'local',
					conflict: false,
					updatedAt: now,
				},
			];

			// The status service should return all these files as allowed
			mockStatusService.getStatus.mockResolvedValueOnce(files);

			// Mock all export and delete methods
			sourceControlExportService.exportWorkflowsToWorkFolder.mockResolvedValueOnce(undefined);
			sourceControlExportService.exportCredentialsToWorkFolder.mockResolvedValueOnce({
				missingIds: [],
			});
			sourceControlExportService.exportTeamProjectsToWorkFolder.mockResolvedValueOnce(undefined);
			sourceControlExportService.exportTagsToWorkFolder.mockResolvedValueOnce(undefined);
			sourceControlExportService.exportFoldersToWorkFolder.mockResolvedValueOnce(undefined);
			sourceControlExportService.exportGlobalVariablesToWorkFolder.mockResolvedValueOnce(undefined);
			sourceControlExportService.exportDataTablesToWorkFolder.mockResolvedValueOnce(undefined);
			sourceControlExportService.exportFoldersToWorkFolder.mockResolvedValueOnce(undefined);
			sourceControlExportService.exportGlobalVariablesToWorkFolder.mockResolvedValueOnce(undefined);
			sourceControlExportService.rmFilesFromExportFolder.mockResolvedValueOnce(new Set());

			(isContainedWithin as Mock).mockReturnValue(true);

			gitService.push.mockResolvedValueOnce(mockPushResult);

			const commitMessage = 'Test commit message';

			// Act
			const result = await sourceControlService.pushWorkfolder(user, {
				fileNames: files.map((f) => ({
					file: f.file,
					id: f.id,
					name: f.name,
					type: f.type,
					status: f.status,
					location: f.location,
					conflict: f.conflict,
					updatedAt: f.updatedAt,
				})),
				commitMessage,
			});

			// Assert
			// All export methods for non-deleted resources should be called
			expect(sourceControlExportService.exportWorkflowsToWorkFolder).toHaveBeenCalledWith(
				expect.arrayContaining([expect.objectContaining({ id: 'wf-1' })]),
			);
			expect(sourceControlExportService.exportCredentialsToWorkFolder).toHaveBeenCalledWith(
				expect.arrayContaining([expect.objectContaining({ id: 'cred-1' })]),
			);
			expect(sourceControlExportService.exportTeamProjectsToWorkFolder).toHaveBeenCalledWith(
				expect.arrayContaining([expect.objectContaining({ id: 'proj-1' })]),
			);
			expect(sourceControlExportService.exportTagsToWorkFolder).toHaveBeenCalled();
			expect(sourceControlExportService.exportFoldersToWorkFolder).toHaveBeenCalled();
			expect(sourceControlExportService.exportGlobalVariablesToWorkFolder).toHaveBeenCalled();
			expect(sourceControlExportService.exportDataTablesToWorkFolder).toHaveBeenCalled();

			// Deleted resources should be passed to rmFilesFromExportFolder
			expect(sourceControlExportService.rmFilesFromExportFolder).toHaveBeenCalledWith(
				new Set([
					`${preferencesService.gitFolder}/workflow-2.json`,
					`${preferencesService.gitFolder}/credential-2.json`,
					`${preferencesService.gitFolder}/project-2.json`,
				]),
			);

			// Git operations should be called
			expect(gitService.stage).toHaveBeenCalledWith(
				new Set([
					`${preferencesService.gitFolder}/workflow-1.json`,
					`${preferencesService.gitFolder}/credential-1.json`,
					`${preferencesService.gitFolder}/project-1.json`,
					`${preferencesService.gitFolder}/folders.json`,
					`${preferencesService.gitFolder}/variables.json`,
					`${preferencesService.gitFolder}/data_tables.json`,
					`${preferencesService.gitFolder}/tags.json`,
				]),
				new Set([
					`${preferencesService.gitFolder}/workflow-2.json`,
					`${preferencesService.gitFolder}/credential-2.json`,
					`${preferencesService.gitFolder}/project-2.json`,
				]),
			);
			expect(gitService.commit).toHaveBeenCalledWith(commitMessage);
			expect(gitService.push).toHaveBeenCalledWith({
				branch: 'main', // default branch
				force: false,
			});

			// The result should include the status and push result
			expect(result).toMatchObject({
				statusCode: 200,
			});
		});

		it('acts on the authorized resource, ignoring the client-supplied file path and status', async () => {
			// ARRANGE
			// The status service authorizes only the caller's own resource, with the
			// server-derived path and status.
			const person = new Person();
			const now = new Date().toISOString();
			const authorizedResource: SourceControlledFile = {
				id: 'authorized-wf',
				name: 'Authorized Workflow',
				type: 'workflow',
				status: 'modified',
				location: 'local',
				conflict: false,
				file: 'workflows/authorized-wf.json',
				updatedAt: now,
			};

			mockStatusService.getStatus.mockResolvedValueOnce([authorizedResource]);
			sourceControlExportService.exportCredentialsToWorkFolder.mockResolvedValueOnce({
				missingIds: [],
			});
			(isContainedWithin as Mock).mockReturnValue(true);
			gitService.push.mockResolvedValueOnce(mock<PushResult>());

			const authorizedPath = `${preferencesService.gitFolder}/workflows/authorized-wf.json`;
			const otherProjectPath = `${preferencesService.gitFolder}/workflows/other-project-wf.json`;

			// ACT
			// The caller pairs an authorized (id, type) with another resource's file path
			// and flips the status to 'deleted'. Both must be ignored.
			await sourceControlService.pushWorkfolder(person, {
				fileNames: [
					{
						id: 'authorized-wf',
						type: 'workflow',
					},
				],
				commitMessage: 'chore: tidy up',
			});

			// ASSERT
			// Nothing is deleted (server status is 'modified'), and the other project's file
			// is never touched.
			expect(sourceControlExportService.rmFilesFromExportFolder).toHaveBeenCalledWith(new Set());
			const [staged, deleted] = gitService.stage.mock.calls[0];
			expect(deleted).toEqual(new Set());
			expect(staged).not.toContain(otherProjectPath);
			// The authorized resource, at its server-derived path, is acted upon instead.
			expect(staged).toContain(authorizedPath);
		});

		it('throws ForbiddenError when pushing a resource that is not allowed', async () => {
			// ARRANGE
			const user = mock<User>();
			mockStatusService.getStatus.mockResolvedValueOnce([
				{
					id: 'authorized-wf',
					name: 'Authorized Workflow',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: 'workflows/authorized-wf.json',
					updatedAt: new Date().toISOString(),
				},
			]);
			(isContainedWithin as Mock).mockReturnValue(true);

			// ACT & ASSERT
			await expect(
				sourceControlService.pushWorkfolder(user, {
					fileNames: [{ id: 'out-of-scope-wf', type: 'workflow' }],
				}),
			).rejects.toThrow('You are not allowed to push these changes');

			expect(gitService.stage).not.toHaveBeenCalled();
			expect(gitService.commit).not.toHaveBeenCalled();
			expect(gitService.push).not.toHaveBeenCalled();
		});

		it('rejects the push when an authorized resource resolves outside the git folder', async () => {
			// ARRANGE
			// Even though the resource is authorized, its server-derived path escapes the git
			// work folder. The defense-in-depth path validation must still reject the push.
			const user = mock<User>();
			mockStatusService.getStatus.mockResolvedValueOnce([
				{
					id: 'authorized-wf',
					name: 'Authorized Workflow',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/outside-git/authorized-wf.json',
					updatedAt: new Date().toISOString(),
				},
			]);
			(isContainedWithin as Mock).mockReturnValueOnce(false);

			// ACT & ASSERT
			await expect(
				sourceControlService.pushWorkfolder(user, {
					fileNames: [{ id: 'authorized-wf', type: 'workflow' }],
				}),
			).rejects.toThrow('File path /outside-git/authorized-wf.json is invalid');

			expect(gitService.stage).not.toHaveBeenCalled();
			expect(gitService.commit).not.toHaveBeenCalled();
			expect(gitService.push).not.toHaveBeenCalled();
		});

		it('preserves a server-reported conflict when several status records share a (type, id)', async () => {
			// ARRANGE
			// Status returns two records for the same (type, id): the conflicting one first, so a
			// de-duplication that kept only the last record would discard the conflict.
			const user = mock<User>();
			const now = new Date().toISOString();
			mockStatusService.getStatus.mockResolvedValueOnce([
				{
					id: 'wf-1',
					name: 'Workflow 1',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: true,
					file: 'workflows/wf-1.json',
					updatedAt: now,
				},
				{
					id: 'wf-1',
					name: 'Workflow 1',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: 'workflows/wf-1.json',
					updatedAt: now,
				},
			]);
			(isContainedWithin as Mock).mockReturnValue(true);

			// ACT
			const result = await sourceControlService.pushWorkfolder(user, {
				fileNames: [{ id: 'wf-1', type: 'workflow' }],
			});

			// ASSERT
			// The conflict must surface as a 409 and block the push.
			expect(result.statusCode).toBe(409);
			expect(gitService.stage).not.toHaveBeenCalled();
			expect(gitService.commit).not.toHaveBeenCalled();
			expect(gitService.push).not.toHaveBeenCalled();
		});

		it('should include the tags file even if not explicitly specified', async () => {
			// ARRANGE
			const person = new Person();
			const mockFile: SourceControlledFile = {
				file: 'some-workflow.json',
				id: 'test',
				name: 'some-workflow',
				type: 'workflow',
				status: 'modified',
				location: 'local',
				conflict: false,
				updatedAt: new Date().toISOString(),
			};

			mockStatusService.getStatus.mockResolvedValueOnce([mockFile]);
			sourceControlExportService.exportCredentialsToWorkFolder.mockResolvedValueOnce({
				missingIds: [],
			});
			eventService.emit.mockReturnValueOnce(true);

			const mockPushResult = mock<PushResult>();
			gitService.push.mockResolvedValueOnce(mockPushResult);

			(isContainedWithin as Mock).mockReturnValueOnce(true);

			const expectedTagsPath = `${preferencesService.gitFolder}/tags.json`;
			const expectedFilePath = `${preferencesService.gitFolder}/some-workflow.json`;

			// ACT
			const result = await sourceControlService.pushWorkfolder(person, {
				fileNames: [mockFile],
				commitMessage: 'A commit message',
			});

			// ASSERT
			expect(gitService.stage).toHaveBeenCalledWith(
				new Set([expectedFilePath, expectedTagsPath]),
				new Set(),
			);
			expect(gitService.commit).toHaveBeenCalledWith('A commit message');
			expect(gitService.push).toHaveBeenCalledWith({
				branch: 'main', // default branch
				force: false,
			});
			expect(result).toHaveProperty('statusCode', 200);
		});

		it('should reset branch to HEAD when export fails', async () => {
			// ARRANGE
			const user = mock<User>();

			const mockFile: SourceControlledFile = {
				file: 'workflow-1.json',
				id: 'wf-1',
				name: 'Workflow 1',
				type: 'workflow',
				status: 'modified',
				location: 'local',
				conflict: false,
				updatedAt: new Date().toISOString(),
			};

			mockStatusService.getStatus.mockResolvedValueOnce([mockFile]);

			(isContainedWithin as Mock).mockReturnValue(true);

			// Mock workflow export to fail
			const exportError = new Error('Failed to export workflows');
			sourceControlExportService.exportWorkflowsToWorkFolder.mockRejectedValueOnce(exportError);

			// ACT & ASSERT
			await expect(
				sourceControlService.pushWorkfolder(user, {
					fileNames: [mockFile],
					commitMessage: 'Test commit',
				}),
			).rejects.toThrow(exportError);

			// Verify no git operations were performed
			expect(gitService.stage).not.toHaveBeenCalled();
			expect(gitService.commit).not.toHaveBeenCalled();
			expect(gitService.push).not.toHaveBeenCalled();

			// Verify resetBranch was called with HEAD to clean up any potential state
			expect(gitService.resetBranch).toHaveBeenCalledWith({ hard: true, target: 'HEAD' });
		});

		it('should reset branch to origin/branch when push fails after commit', async () => {
			// ARRANGE
			const person = new Person();
			const mockFile: SourceControlledFile = {
				file: 'workflow-1.json',
				id: 'wf-1',
				name: 'Workflow 1',
				type: 'workflow',
				status: 'modified',
				location: 'local',
				conflict: false,
				updatedAt: new Date().toISOString(),
			};

			mockStatusService.getStatus.mockResolvedValueOnce([mockFile]);
			sourceControlExportService.exportCredentialsToWorkFolder.mockResolvedValueOnce({
				missingIds: [],
			});

			(isContainedWithin as Mock).mockReturnValue(true);

			const pushError = new Error(
				'To github.com:test/n8n.git ! refs/heads/test:refs/heads/test [remote rejected] (push declined due to repository rule violations)',
			);
			gitService.push.mockRejectedValueOnce(pushError);

			// ACT & ASSERT
			await expect(
				sourceControlService.pushWorkfolder(person, {
					fileNames: [mockFile],
					commitMessage: 'Test commit',
				}),
			).rejects.toThrow(pushError);

			// Verify git operations were attempted
			expect(gitService.stage).toHaveBeenCalled();
			expect(gitService.commit).toHaveBeenCalled();
			expect(gitService.push).toHaveBeenCalled();

			// Verify resetBranch was called with origin/branch to sync with remote
			expect(gitService.resetBranch).toHaveBeenCalledWith({
				hard: true,
				target: 'origin/main',
			});
		});

		it('should reset branch to HEAD when commit fails', async () => {
			// ARRANGE
			const person = new Person();
			const mockFile: SourceControlledFile = {
				file: 'workflow-1.json',
				id: 'wf-1',
				name: 'Workflow 1',
				type: 'workflow',
				status: 'modified',
				location: 'local',
				conflict: false,
				updatedAt: new Date().toISOString(),
			};

			mockStatusService.getStatus.mockResolvedValueOnce([mockFile]);
			sourceControlExportService.exportCredentialsToWorkFolder.mockResolvedValueOnce({
				missingIds: [],
			});

			(isContainedWithin as Mock).mockReturnValue(true);

			// Mock commit to fail
			const commitError = new Error('Git commit failed');
			gitService.commit.mockRejectedValueOnce(commitError);

			// ACT & ASSERT
			await expect(
				sourceControlService.pushWorkfolder(person, {
					fileNames: [mockFile],
					commitMessage: 'Test commit',
				}),
			).rejects.toThrow(commitError);

			// Verify stage was called but not push
			expect(gitService.stage).toHaveBeenCalled();
			expect(gitService.commit).toHaveBeenCalled();
			expect(gitService.push).not.toHaveBeenCalled();

			// Verify resetBranch was called with HEAD (no commit to undo)
			expect(gitService.resetBranch).toHaveBeenCalledWith({ hard: true, target: 'HEAD' });
		});

		describe('remote ahead check', () => {
			const user = mock<User>();
			const conflictingWorkflow: SourceControlledFile = {
				id: 'wf-1',
				name: 'Workflow 1',
				type: 'workflow',
				status: 'modified',
				location: 'local',
				conflict: true,
				file: 'workflows/wf-1.json',
				updatedAt: new Date().toISOString(),
			};

			// The check runs after the status, so a rejected push still needs one.
			const arrangeStatusOnly = () => {
				mockStatusService.getStatus.mockResolvedValueOnce([conflictingWorkflow]);
				(isContainedWithin as Mock).mockReturnValue(true);
			};

			const arrangePushableStatus = () => {
				mockStatusService.getStatus.mockResolvedValueOnce([conflictingWorkflow]);
				(isContainedWithin as Mock).mockReturnValue(true);
				sourceControlExportService.rmFilesFromExportFolder.mockResolvedValueOnce(new Set());
				sourceControlExportService.exportWorkflowsToWorkFolder.mockResolvedValueOnce(undefined);
				sourceControlExportService.exportCredentialsToWorkFolder.mockResolvedValueOnce({
					missingIds: [],
				});
				sourceControlExportService.exportTeamProjectsToWorkFolder.mockResolvedValueOnce(undefined);
				sourceControlExportService.exportTagsToWorkFolder.mockResolvedValueOnce(undefined);
				gitService.push.mockResolvedValueOnce(mock<PushResult>());
			};

			it('rejects the push before any export or commit when the remote is ahead', async () => {
				arrangeStatusOnly();
				gitService.isRemoteAhead.mockResolvedValueOnce(true);

				await expect(
					sourceControlService.pushWorkfolder(user, {
						fileNames: [{ id: 'wf-1', type: 'workflow' }],
						acceptConflicts: true,
					}),
				).rejects.toBeInstanceOf(SourceControlRemoteAheadError);

				expect(gitService.fetch).toHaveBeenCalled();
				expect(sourceControlExportService.exportWorkflowsToWorkFolder).not.toHaveBeenCalled();
				expect(gitService.commit).not.toHaveBeenCalled();
				expect(gitService.push).not.toHaveBeenCalled();
			});

			it('checks the remote after the status, which fast-forwards the work folder', async () => {
				const callOrder: string[] = [];
				mockStatusService.getStatus.mockImplementationOnce(async () => {
					callOrder.push('status');
					return [conflictingWorkflow];
				});
				(isContainedWithin as Mock).mockReturnValue(true);
				gitService.isRemoteAhead.mockImplementationOnce(async () => {
					callOrder.push('check');
					return true;
				});

				await expect(
					sourceControlService.pushWorkfolder(user, {
						fileNames: [{ id: 'wf-1', type: 'workflow' }],
						acceptConflicts: true,
					}),
				).rejects.toBeInstanceOf(SourceControlRemoteAheadError);

				expect(callOrder).toEqual(['status', 'check']);
			});

			it('skips the check and pushes with force when `force` is set', async () => {
				arrangePushableStatus();

				await sourceControlService.pushWorkfolder(user, {
					fileNames: [{ id: 'wf-1', type: 'workflow' }],
					force: true,
				});

				expect(gitService.isRemoteAhead).not.toHaveBeenCalled();
				expect(gitService.push).toHaveBeenCalledWith(expect.objectContaining({ force: true }));
			});

			it('pushes conflicting files without a forced push when `acceptConflicts` is set', async () => {
				gitService.isRemoteAhead.mockResolvedValueOnce(false);
				arrangePushableStatus();

				const result = await sourceControlService.pushWorkfolder(user, {
					fileNames: [{ id: 'wf-1', type: 'workflow' }],
					acceptConflicts: true,
				});

				expect(result.statusCode).toBe(200);
				expect(gitService.push).toHaveBeenCalledWith(expect.objectContaining({ force: false }));
			});

			describe('last synced commit', () => {
				const syncedSha = 'a'.repeat(40);

				it('compares the remote with the stored commit', async () => {
					arrangeStatusOnly();
					vi.spyOn(preferencesService, 'getLastSyncedCommit').mockResolvedValue(syncedSha);
					gitService.isRemoteAhead.mockResolvedValueOnce(true);

					await expect(
						sourceControlService.pushWorkfolder(user, {
							fileNames: [{ id: 'wf-1', type: 'workflow' }],
							acceptConflicts: true,
						}),
					).rejects.toBeInstanceOf(SourceControlRemoteAheadError);

					expect(gitService.isRemoteAhead).toHaveBeenCalledWith(expect.any(String), syncedSha);
				});

				it('falls back to the local HEAD when no commit is stored', async () => {
					arrangeStatusOnly();
					gitService.isRemoteAhead.mockResolvedValueOnce(true);

					await expect(
						sourceControlService.pushWorkfolder(user, {
							fileNames: [{ id: 'wf-1', type: 'workflow' }],
							acceptConflicts: true,
						}),
					).rejects.toBeInstanceOf(SourceControlRemoteAheadError);

					expect(gitService.isRemoteAhead).toHaveBeenCalledWith(expect.any(String), undefined);
				});

				it('refuses the push when the stored commit cannot be read', async () => {
					arrangePushableStatus();
					vi.spyOn(preferencesService, 'getLastSyncedCommit').mockRejectedValue(
						new Error('db down'),
					);

					await expect(
						sourceControlService.pushWorkfolder(user, {
							fileNames: [{ id: 'wf-1', type: 'workflow' }],
							acceptConflicts: true,
						}),
					).rejects.toThrow('db down');

					expect(gitService.isRemoteAhead).not.toHaveBeenCalled();
					expect(sourceControlExportService.exportWorkflowsToWorkFolder).not.toHaveBeenCalled();
					expect(gitService.push).not.toHaveBeenCalled();
				});

				it('stores the pushed commit after a successful push', async () => {
					gitService.isRemoteAhead.mockResolvedValueOnce(false);
					gitService.getHeadCommit.mockResolvedValueOnce('pushed-sha');
					arrangePushableStatus();

					await sourceControlService.pushWorkfolder(user, {
						fileNames: [{ id: 'wf-1', type: 'workflow' }],
						acceptConflicts: true,
					});

					expect(preferencesService.setLastSyncedCommit).toHaveBeenCalledWith('pushed-sha');
				});

				it('does not fail a successful push when storing the commit fails', async () => {
					gitService.isRemoteAhead.mockResolvedValueOnce(false);
					gitService.getHeadCommit.mockResolvedValueOnce('pushed-sha');
					vi.spyOn(preferencesService, 'setLastSyncedCommit').mockRejectedValue(
						new Error('db down'),
					);
					arrangePushableStatus();

					const result = await sourceControlService.pushWorkfolder(user, {
						fileNames: [{ id: 'wf-1', type: 'workflow' }],
						acceptConflicts: true,
					});

					expect(result.statusCode).toBe(200);
					expect(gitService.resetBranch).not.toHaveBeenCalledWith(
						expect.objectContaining({ target: expect.stringContaining('origin/') }),
					);
				});

				it('does not store a commit when the push is rejected', async () => {
					gitService.isRemoteAhead.mockResolvedValueOnce(false);
					gitService.getHeadCommit.mockResolvedValue('head-sha');
					arrangePushableStatus();
					gitService.push.mockReset();
					gitService.push.mockRejectedValueOnce(new Error('rejected'));

					await expect(
						sourceControlService.pushWorkfolder(user, {
							fileNames: [{ id: 'wf-1', type: 'workflow' }],
							acceptConflicts: true,
						}),
					).rejects.toThrow('rejected');

					expect(preferencesService.setLastSyncedCommit).not.toHaveBeenCalled();
				});

				it('reports the remote-ahead error when a commit arrives after the check', async () => {
					gitService.isRemoteAhead.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
					arrangePushableStatus();
					gitService.push.mockReset();
					gitService.push.mockRejectedValueOnce(new Error('non-fast-forward'));

					await expect(
						sourceControlService.pushWorkfolder(user, {
							fileNames: [{ id: 'wf-1', type: 'workflow' }],
							acceptConflicts: true,
						}),
					).rejects.toBeInstanceOf(SourceControlRemoteAheadError);
				});

				it('keeps the push error when the remote is not ahead after the failure', async () => {
					gitService.isRemoteAhead.mockResolvedValue(false);
					arrangePushableStatus();
					gitService.push.mockReset();
					gitService.push.mockRejectedValueOnce(new Error('auth failed'));

					await expect(
						sourceControlService.pushWorkfolder(user, {
							fileNames: [{ id: 'wf-1', type: 'workflow' }],
							acceptConflicts: true,
						}),
					).rejects.toThrow('auth failed');
				});

				it('keeps the push error when the re-check itself fails', async () => {
					gitService.isRemoteAhead.mockResolvedValueOnce(false);
					arrangePushableStatus();
					gitService.push.mockReset();
					gitService.push.mockRejectedValueOnce(new Error('network down'));
					gitService.fetch.mockResolvedValueOnce(undefined as never);
					gitService.fetch.mockRejectedValueOnce(new Error('fetch failed'));

					await expect(
						sourceControlService.pushWorkfolder(user, {
							fileNames: [{ id: 'wf-1', type: 'workflow' }],
							acceptConflicts: true,
						}),
					).rejects.toThrow('network down');
				});

				it('does not re-check after a failed forced push', async () => {
					arrangePushableStatus();
					gitService.push.mockReset();
					gitService.push.mockRejectedValueOnce(new Error('forced push failed'));

					await expect(
						sourceControlService.pushWorkfolder(user, {
							fileNames: [{ id: 'wf-1', type: 'workflow' }],
							force: true,
						}),
					).rejects.toThrow('forced push failed');

					expect(gitService.isRemoteAhead).not.toHaveBeenCalled();
				});
			});

			it('returns the file conflict response when neither flag is set', async () => {
				gitService.isRemoteAhead.mockResolvedValueOnce(false);
				mockStatusService.getStatus.mockResolvedValueOnce([conflictingWorkflow]);
				(isContainedWithin as Mock).mockReturnValue(true);

				const result = await sourceControlService.pushWorkfolder(user, {
					fileNames: [{ id: 'wf-1', type: 'workflow' }],
				});

				expect(result.statusCode).toBe(409);
				expect(gitService.push).not.toHaveBeenCalled();
			});
		});
	});

	describe('pullWorkfolder', () => {
		it('adds workflow review details to the pull result when auto-publish is blocked', async () => {
			const user = mock<User>({ id: 'user-1' });
			const workflowStatus = mock<SourceControlledFile>({
				id: 'workflow-1',
				type: 'workflow',
				status: 'modified',
				location: 'remote',
				conflict: false,
			});
			mockStatusService.getStatus.mockResolvedValueOnce([workflowStatus]);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([
				{
					id: 'workflow-1',
					name: 'workflow-1.json',
					publishingError: 'Workflow review is open',
					publishingErrorDetails: {
						reason: 'review_pending',
						workflowReviewRequestId: 'review-1',
					},
				},
			]);

			const result = await sourceControlService.pullWorkfolder(user, {
				force: true,
				autoPublish: 'all',
			});

			expect(result.statusResult[0]).toMatchObject({
				publishingError: 'Workflow review is open',
				publishingErrorDetails: {
					reason: 'review_pending',
					workflowReviewRequestId: 'review-1',
				},
			});
		});

		it('stores the pulled commit after a successful pull', async () => {
			mockStatusService.getStatus.mockResolvedValueOnce([]);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([]);
			gitService.getHeadCommit.mockResolvedValueOnce('pulled-sha');

			await sourceControlService.pullWorkfolder(mock<User>({ id: 'user-1' }), {
				force: true,
				autoPublish: 'none',
			});

			expect(preferencesService.setLastSyncedCommit).toHaveBeenCalledWith('pulled-sha');
		});

		it('does not store a commit when the pull stops on conflicts', async () => {
			mockStatusService.getStatus.mockResolvedValueOnce([
				{
					id: 'wf-1',
					name: 'Workflow 1',
					type: 'workflow',
					status: 'modified',
					location: 'remote',
					conflict: true,
					file: 'workflows/wf-1.json',
					updatedAt: new Date().toISOString(),
				},
			]);

			const result = await sourceControlService.pullWorkfolder(mock<User>({ id: 'user-1' }), {
				force: false,
				autoPublish: 'none',
			});

			expect(result.statusCode).toBe(409);
			expect(preferencesService.setLastSyncedCommit).not.toHaveBeenCalled();
		});

		it('passes the public API client to the pull status check', async () => {
			const user = mock<User>({ id: 'user-1' });
			mockStatusService.getStatus.mockResolvedValueOnce([]);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([]);

			await sourceControlService.pullWorkfolder(
				user,
				{ force: true, autoPublish: 'none' },
				'other',
			);

			expect(mockStatusService.getStatus).toHaveBeenCalledWith(
				user,
				expect.objectContaining({ direction: 'pull', publicApi: 'other' }),
			);
		});

		it('does not run the policy preview, because the import enforces on its own', async () => {
			mockStatusService.getStatus.mockResolvedValueOnce([]);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([]);

			await sourceControlService.pullWorkfolder(mock<User>({ id: 'user-1' }), {
				force: true,
				autoPublish: 'none',
			});

			expect(sourceControlImportService.previewContentImportPolicy).not.toHaveBeenCalled();
		});

		it('announces each pulled workflow, but not one skipped by the content policy', async () => {
			const user = mock<User>({ id: 'user-1' });
			mockStatusService.getStatus.mockResolvedValueOnce([
				mock<SourceControlledFile>({ id: 'workflow-1', type: 'workflow', conflict: false }),
				mock<SourceControlledFile>({ id: 'workflow-2', type: 'workflow', conflict: false }),
			]);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([
				{ id: 'workflow-1', name: 'workflow-1.json', publishingError: undefined },
				{
					id: 'workflow-2',
					name: 'workflow-2.json',
					publishingError: undefined,
					contentImportPolicy: {
						violations: [
							{ kind: 'node-type-unavailable', checkId: 'test.check', message: 'not allowed' },
						],
						checkErrors: [],
					},
				},
			]);

			await sourceControlService.pullWorkfolder(user, { force: true, autoPublish: 'none' });

			expect(eventService.emit).toHaveBeenCalledWith('workflow-imported', {
				workflowId: 'workflow-1',
			});
			expect(eventService.emit).not.toHaveBeenCalledWith('workflow-imported', {
				workflowId: 'workflow-2',
			});
		});

		it('adds the reason a skipped workflow was blocked to the pull result', async () => {
			const user = mock<User>({ id: 'user-1' });
			const workflowStatus = mock<SourceControlledFile>({
				id: 'workflow-1',
				type: 'workflow',
				status: 'modified',
				location: 'remote',
				conflict: false,
			});
			mockStatusService.getStatus.mockResolvedValueOnce([workflowStatus]);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([
				{
					id: 'workflow-1',
					name: 'workflow-1.json',
					publishingError: undefined,
					contentImportPolicy: {
						violations: [
							{ kind: 'node-type-unavailable', checkId: 'test.check', message: 'not allowed' },
						],
						checkErrors: [],
					},
				},
			]);

			const result = await sourceControlService.pullWorkfolder(user, {
				force: true,
				autoPublish: 'none',
			});

			expect(result.statusResult[0]).toMatchObject({
				contentImportPolicy: {
					violations: [
						{ kind: 'node-type-unavailable', checkId: 'test.check', message: 'not allowed' },
					],
					checkErrors: [],
				},
			});
		});

		it('adds the reason a skipped credential was blocked to the pull result, while the rest of the pull lands', async () => {
			const user = mock<User>({ id: 'user-1' });
			const credentialStatus = mock<SourceControlledFile>({
				id: 'cred-1',
				type: 'credential',
				status: 'modified',
				location: 'remote',
				conflict: false,
			});
			mockStatusService.getStatus.mockResolvedValueOnce([credentialStatus]);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([]);
			sourceControlImportService.importCredentialsFromWorkFolder.mockResolvedValue([
				{
					id: 'cred-1',
					name: 'cred-1.json',
					type: 'slackApi',
					contentImportPolicy: {
						violations: [
							{
								kind: 'credential-type-unavailable',
								checkId: 'test.check',
								message: 'not allowed',
							},
						],
						checkErrors: [],
					},
				},
			]);

			const result = await sourceControlService.pullWorkfolder(user, {
				force: true,
				autoPublish: 'none',
			});

			expect(result.statusResult[0]).toMatchObject({
				contentImportPolicy: {
					violations: [
						{ kind: 'credential-type-unavailable', checkId: 'test.check', message: 'not allowed' },
					],
					checkErrors: [],
				},
			});
		});

		it('logs violations and publishing errors for a workflow with no matching status entry, without throwing', async () => {
			const user = mock<User>({ id: 'user-1' });
			// No matching SourceControlledFile for 'workflow-missing' in the status result.
			mockStatusService.getStatus.mockResolvedValueOnce([]);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([
				{
					id: 'workflow-missing',
					name: 'workflow-missing.json',
					publishingError: 'Workflow review is open',
					publishingErrorDetails: {
						reason: 'review_pending',
						workflowReviewRequestId: 'review-1',
					},
					contentImportPolicy: {
						violations: [
							{ kind: 'node-type-unavailable', checkId: 'test.check', message: 'not allowed' },
						],
						checkErrors: [],
					},
				},
			]);

			await expect(
				sourceControlService.pullWorkfolder(user, { force: true, autoPublish: 'none' }),
			).resolves.not.toThrow();
		});

		it('does not filter locally created credentials', async () => {
			// ARRANGE
			const user = mock<User>();
			const statuses = [
				mock<SourceControlledFile>({
					status: 'created',
					location: 'local',
					type: 'credential',
				}),
				mock<SourceControlledFile>({
					status: 'created',
					location: 'local',
					type: 'workflow',
				}),
			];
			mockStatusService.getStatus.mockResolvedValueOnce(statuses);

			// ACT
			const result = await sourceControlService.pullWorkfolder(user, { autoPublish: 'none' });

			// ASSERT
			expect(result).toMatchObject({ statusCode: 409, statusResult: statuses });
		});

		it('does not filter remotely deleted credentials', async () => {
			// ARRANGE
			const user = mock<User>();
			const statuses = [
				mock<SourceControlledFile>({
					status: 'deleted',
					location: 'remote',
					type: 'credential',
				}),
				mock<SourceControlledFile>({
					status: 'created',
					location: 'local',
					type: 'workflow',
				}),
			];
			mockStatusService.getStatus.mockResolvedValueOnce(statuses);

			// ACT
			const result = await sourceControlService.pullWorkfolder(user, { autoPublish: 'none' });

			// ASSERT
			expect(result).toMatchObject({ statusCode: 409, statusResult: statuses });
		});

		it('imports data tables before deleting them', async () => {
			// ARRANGE — a reconciled collision emits a single "modified" entry (no
			// "deleted" for the old id), so ordering is defense in depth: should a
			// "deleted" entry ever coincide with an adoption again, import must run
			// first so the delete no-ops instead of dropping local rows.
			const user = mock<User>();
			const statuses = [
				mock<SourceControlledFile>({
					status: 'modified',
					location: 'remote',
					type: 'datatable',
					conflict: false,
					id: 'dtNew',
				}),
				mock<SourceControlledFile>({
					status: 'deleted',
					location: 'remote',
					type: 'datatable',
					conflict: false,
					id: 'dtOld',
				}),
			];
			mockStatusService.getStatus.mockResolvedValueOnce(statuses);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([]);

			const callOrder: string[] = [];
			sourceControlImportService.importDataTablesFromWorkFolder.mockImplementation(async () => {
				callOrder.push('import');
				return { imported: [], reconciliationFailures: [] };
			});
			sourceControlImportService.deleteDataTablesNotInWorkFolder.mockImplementation(async () => {
				callOrder.push('delete');
			});

			// ACT
			await sourceControlService.pullWorkfolder(user, { force: true, autoPublish: 'none' });

			// ASSERT
			expect(sourceControlImportService.importDataTablesFromWorkFolder).toHaveBeenCalledWith(
				[statuses[0]],
				user.id,
			);
			expect(sourceControlImportService.deleteDataTablesNotInWorkFolder).toHaveBeenCalledWith([
				statuses[1],
			]);
			expect(callOrder).toEqual(['import', 'delete']);
		});

		it('surfaces data table conflicts discovered at import time on the pull result', async () => {
			// ARRANGE
			const user = mock<User>();
			const statuses = [
				mock<SourceControlledFile>({
					status: 'modified',
					location: 'remote',
					type: 'datatable',
					conflict: false,
					id: 'dtNew',
				}),
			];
			mockStatusService.getStatus.mockResolvedValueOnce(statuses);
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([]);
			sourceControlImportService.importDataTablesFromWorkFolder.mockResolvedValue({
				imported: [],
				reconciliationFailures: [{ id: 'dtNew', name: 'Test Table' }],
			});

			// ACT
			const result = await sourceControlService.pullWorkfolder(user, {
				force: true,
				autoPublish: 'none',
			});

			// ASSERT
			expect(result.statusCode).toBe(200);
			const dataTableEntry = result.statusResult.find((f) => f.id === 'dtNew');
			expect(dataTableEntry?.conflict).toBe(true);
		});
	});

	describe('getStatus', () => {
		it('ensure updatedAt field for last deleted tag', async () => {
			// ARRANGE
			const user = globalAdminUser;

			const mockResult = [
				{
					type: 'tags',
					updatedAt: new Date().toISOString(),
					status: 'deleted',
					location: 'remote',
					conflict: false,
					pushed: false,
					file: 'tags.json',
					id: 'test-tag',
					name: 'test tag name',
				},
			];

			mockStatusService.getStatus.mockResolvedValue(mockResult);

			// ACT
			const pushResult = await sourceControlService.getStatus(user, {
				direction: 'push',
				verbose: false,
				preferLocalVersion: false,
			});

			// ASSERT
			expect(mockStatusService.getStatus).toHaveBeenCalledWith(user, {
				direction: 'push',
				verbose: false,
				preferLocalVersion: false,
			});

			if (!Array.isArray(pushResult)) {
				expect.fail('Expected pushResult to be an array.');
			}

			expect(pushResult).toHaveLength(1);
			expect(pushResult.find((i) => i.type === 'tags')?.updatedAt).toBeDefined();
		});

		it('ensure updatedAt field for last deleted folder', async () => {
			// ARRANGE
			const user = globalAdminUser;

			const mockResult = [
				{
					type: 'folders',
					updatedAt: new Date().toISOString(),
					status: 'deleted',
					location: 'remote',
					conflict: false,
					pushed: false,
					file: 'folders.json',
					id: 'test-folder',
					name: 'test folder name',
				},
			];

			mockStatusService.getStatus.mockResolvedValue(mockResult);

			// ACT
			const pushResult = await sourceControlService.getStatus(user, {
				direction: 'push',
				verbose: false,
				preferLocalVersion: false,
			});

			// ASSERT
			expect(mockStatusService.getStatus).toHaveBeenCalledWith(user, {
				direction: 'push',
				verbose: false,
				preferLocalVersion: false,
			});

			if (!Array.isArray(pushResult)) {
				expect.fail('Expected pushResult to be an array.');
			}

			expect(pushResult).toHaveLength(1);
			expect(pushResult.find((i) => i.type === 'folders')?.updatedAt).toBeDefined();
		});

		it('conflict depends on the value of `direction`', async () => {
			// ARRANGE
			const user = globalAdminUser;

			const mockPullResult = [
				{ type: 'workflow', conflict: true },
				{ type: 'credential', conflict: true },
				{ type: 'variables', conflict: true },
				{ type: 'tags', conflict: true },
				{ type: 'folders', conflict: true },
			];

			const mockPushResult = [
				{ type: 'workflow', conflict: false },
				{ type: 'credential', conflict: false },
				{ type: 'variables', conflict: false },
				{ type: 'tags', conflict: false },
				{ type: 'folders', conflict: false },
			];

			mockStatusService.getStatus
				.mockResolvedValueOnce(mockPullResult)
				.mockResolvedValueOnce(mockPushResult);

			// ACT
			const pullResult = await sourceControlService.getStatus(user, {
				direction: 'pull',
				verbose: false,
				preferLocalVersion: false,
			});

			const pushResult = await sourceControlService.getStatus(user, {
				direction: 'push',
				verbose: false,
				preferLocalVersion: false,
			});

			// ASSERT
			expect(mockStatusService.getStatus).toHaveBeenCalledTimes(2);
			expect(mockStatusService.getStatus).toHaveBeenCalledWith(user, {
				direction: 'pull',
				verbose: false,
				preferLocalVersion: false,
			});
			expect(mockStatusService.getStatus).toHaveBeenCalledWith(user, {
				direction: 'push',
				verbose: false,
				preferLocalVersion: false,
			});

			if (!Array.isArray(pullResult)) {
				expect.fail('Expected pullResult to be an array.');
			}
			if (!Array.isArray(pushResult)) {
				expect.fail('Expected pushResult to be an array.');
			}

			expect(pullResult).toHaveLength(5);
			expect(pushResult).toHaveLength(5);

			expect(pullResult.find((i) => i.type === 'workflow')).toHaveProperty('conflict', true);
			expect(pushResult.find((i) => i.type === 'workflow')).toHaveProperty('conflict', false);

			expect(pullResult.find((i) => i.type === 'credential')).toHaveProperty('conflict', true);
			expect(pushResult.find((i) => i.type === 'credential')).toHaveProperty('conflict', false);

			expect(pullResult.find((i) => i.type === 'variables')).toHaveProperty('conflict', true);
			expect(pushResult.find((i) => i.type === 'variables')).toHaveProperty('conflict', false);

			expect(pullResult.find((i) => i.type === 'tags')).toHaveProperty('conflict', true);
			expect(pushResult.find((i) => i.type === 'tags')).toHaveProperty('conflict', false);

			expect(pullResult.find((i) => i.type === 'folders')).toHaveProperty('conflict', true);
			expect(pushResult.find((i) => i.type === 'folders')).toHaveProperty('conflict', false);
		});

		it('previews the content-import policy on a pull status', async () => {
			const files = [mock<SourceControlledFile>({ id: 'workflow-1', type: 'workflow' })];
			mockStatusService.getStatus.mockResolvedValue(files);

			await sourceControlService.getStatus(globalAdminUserWithId, {
				direction: 'pull',
				verbose: false,
				preferLocalVersion: false,
			});

			expect(sourceControlImportService.previewContentImportPolicy).toHaveBeenCalledWith(
				files,
				globalAdminUserWithId.id,
			);
		});

		it('does not preview the content-import policy on a push status', async () => {
			mockStatusService.getStatus.mockResolvedValue([]);

			await sourceControlService.getStatus(globalAdminUser, {
				direction: 'push',
				verbose: false,
				preferLocalVersion: false,
			});

			expect(sourceControlImportService.previewContentImportPolicy).not.toHaveBeenCalled();
		});

		it('should throw `ForbiddenError` if direction is pull and user is not allowed to globally pull', async () => {
			// ARRANGE
			const user = globalMemberUser;

			mockStatusService.getStatus.mockRejectedValue(
				new ForbiddenError('You do not have permission to pull from source control'),
			);

			// ACT
			await expect(
				sourceControlService.getStatus(user, {
					direction: 'pull',
					verbose: false,
					preferLocalVersion: false,
				}),
			).rejects.toThrowError(ForbiddenError);

			// ASSERT
			expect(mockStatusService.getStatus).toHaveBeenCalledWith(user, {
				direction: 'pull',
				verbose: false,
				preferLocalVersion: false,
			});
		});
	});

	describe('getFileContent', () => {
		it.each([{ type: 'workflow' as SourceControlledFile['type'], id: '1234', content: '{}' }])(
			'should return file content for $type',
			async ({ type, id, content }) => {
				vi.mocked(gitService.getFileContent).mockResolvedValue(content);
				const user = globalAdminUserWithId;

				const result = await sourceControlService.getRemoteFileEntity({ user, type, id });

				expect(result).toEqual(JSON.parse(content));
			},
		);

		it.each<SourceControlledFile['type']>(['folders', 'credential', 'tags', 'variables'])(
			'should throw an error if the file type is not handled',
			async (type) => {
				const user = globalAdminUserWithId;
				await expect(
					sourceControlService.getRemoteFileEntity({ user, type, id: 'unknown' }),
				).rejects.toThrow(`Unsupported file type: ${type}`);
			},
		);

		it('should fail if the git service fails to get the file content', async () => {
			vi.mocked(gitService.getFileContent).mockRejectedValue(new Error('Git service error'));
			const user = globalAdminUserWithId;

			await expect(
				sourceControlService.getRemoteFileEntity({ user, type: 'workflow', id: '1234' }),
			).rejects.toThrow('Git service error');
		});

		it('should throw an error if the user does not have access to the project', async () => {
			const user = globalMemberUserWithId;
			vi.mocked(
				sourceControlScopedService.getWorkflowsInAdminProjectsFromContext,
			).mockResolvedValue([]);

			await expect(
				sourceControlService.getRemoteFileEntity({ user, type: 'workflow', id: '1234' }),
			).rejects.toThrow('You are not allowed to access workflow with id 1234');
		});

		it('should return content for an authorized workflow', async () => {
			const user = globalMemberUserWithId;
			vi.mocked(
				sourceControlScopedService.getWorkflowsInAdminProjectsFromContext,
			).mockResolvedValue([{ id: '1234' } as WorkflowEntity]);
			vi.mocked(gitService.getFileContent).mockResolvedValue('{}');
			const result = await sourceControlService.getRemoteFileEntity({
				user,
				type: 'workflow',
				id: '1234',
			});
			expect(result).toEqual({});
		});
	});

	describe('disconnect', () => {
		beforeEach(() => {
			// Common mock setup
			preferencesService.setPreferences = vi.fn().mockResolvedValue(undefined);
			preferencesService.clearLastSyncedCommit = vi.fn().mockResolvedValue(undefined);
			sourceControlExportService.deleteRepositoryFolder.mockResolvedValue(undefined);
			preferencesService.deleteHttpsCredentials = vi.fn().mockResolvedValue(undefined);
			preferencesService.deleteKeyPair = vi.fn().mockResolvedValue(undefined);
			preferencesService.resetKnownHosts = vi.fn().mockResolvedValue(undefined);
			gitService.resetService.mockReturnValue(undefined);
		});

		it('should reset the preferences', async () => {
			const mockPreferences = {
				connected: true,
				branchName: 'feature-branch',
				repositoryUrl: 'https://github.com/test/repo.git',
				branchReadOnly: true,
				branchColor: '#ff0000',
				connectionType: 'https' as const,
			};
			preferencesService.getPreferences = vi.fn().mockReturnValue(mockPreferences);

			const result = await sourceControlService.disconnect();

			expect(preferencesService.setPreferences).toHaveBeenCalledWith({
				connected: false,
				branchName: '',
				repositoryUrl: '',
				branchReadOnly: false,
				branchColor: SOURCE_CONTROL_DEFAULT_BRANCH_COLOR,
				connectionType: 'https',
			});
			expect(preferencesService.clearLastSyncedCommit).toHaveBeenCalled();
			expect(result).toEqual(preferencesService.sourceControlPreferences);
		});

		it('should delete the repository folder', async () => {
			const mockPreferences = {
				connected: true,
				branchName: 'main',
				repositoryUrl: 'https://github.com/test/repo.git',
				connectionType: 'https' as const,
			};
			preferencesService.getPreferences = vi.fn().mockReturnValue(mockPreferences);

			await sourceControlService.disconnect();

			expect(sourceControlExportService.deleteRepositoryFolder).toHaveBeenCalledTimes(1);
		});

		it('should delete the HTTPS credentials when connection type is HTTPS', async () => {
			const mockPreferences = {
				connected: true,
				branchName: 'main',
				repositoryUrl: 'https://github.com/test/repo.git',
				connectionType: 'https' as const,
			};
			preferencesService.getPreferences = vi.fn().mockReturnValue(mockPreferences);

			await sourceControlService.disconnect();

			expect(preferencesService.deleteHttpsCredentials).toHaveBeenCalledTimes(1);
		});

		it('should delete the SSH key pair when connection type is SSH and keepKeyPair is false', async () => {
			const mockPreferences = {
				connected: true,
				branchName: 'main',
				repositoryUrl: 'git@github.com:test/repo.git',
				connectionType: 'ssh' as const,
			};
			preferencesService.getPreferences = vi.fn().mockReturnValue(mockPreferences);

			await sourceControlService.disconnect({ keepKeyPair: false });

			expect(preferencesService.deleteKeyPair).toHaveBeenCalledTimes(1);
		});

		it('should not delete the SSH key pair when connection type is SSH and keepKeyPair is true', async () => {
			const mockPreferences = {
				connected: true,
				branchName: 'main',
				repositoryUrl: 'git@github.com:test/repo.git',
				connectionType: 'ssh' as const,
			};
			preferencesService.getPreferences = vi.fn().mockReturnValue(mockPreferences);

			await sourceControlService.disconnect({ keepKeyPair: true });

			expect(preferencesService.deleteKeyPair).not.toHaveBeenCalled();
		});

		it('should reset known_hosts file during disconnect', async () => {
			const mockPreferences = {
				connected: true,
				branchName: 'main',
				repositoryUrl: 'git@github.com:test/repo.git',
				connectionType: 'ssh' as const,
			};
			preferencesService.getPreferences = vi.fn().mockReturnValue(mockPreferences);

			await sourceControlService.disconnect();

			expect(preferencesService.resetKnownHosts).toHaveBeenCalledTimes(1);
		});

		it('should set git client to null', async () => {
			const mockPreferences = {
				connected: true,
				branchName: 'main',
				repositoryUrl: 'https://github.com/test/repo.git',
				connectionType: 'https' as const,
			};
			preferencesService.getPreferences = vi.fn().mockReturnValue(mockPreferences);

			// ACT
			await sourceControlService.disconnect();

			// ASSERT
			expect(gitService.resetService).toHaveBeenCalledTimes(1);
		});

		// Note: Broadcast tests have been moved to source-control-preferences.service.ee.test.ts
		// since the broadcast now happens inside setPreferences() in the preferences service
	});

	describe('reloadConfiguration', () => {
		beforeEach(() => {
			gitService.resetService.mockReturnValue(undefined);
		});

		it('should reload configuration from database when triggered by pubsub', async () => {
			// ARRANGE
			preferencesService.loadFromDbAndApplySourceControlPreferences = vi
				.fn()
				.mockResolvedValue(undefined);
			preferencesService.isSourceControlConnected = vi.fn().mockReturnValue(false);
			preferencesService.isSourceControlLicensedAndEnabled = vi.fn().mockReturnValue(false);

			// ACT
			await sourceControlService.reloadConfiguration();

			// ASSERT
			expect(preferencesService.loadFromDbAndApplySourceControlPreferences).toHaveBeenCalled();
		});

		it('should delete git folder when source control was connected but is now disconnected', async () => {
			// ARRANGE
			preferencesService.loadFromDbAndApplySourceControlPreferences = vi
				.fn()
				.mockResolvedValue(undefined);
			// Simulate: was connected, now disconnected
			preferencesService.isSourceControlConnected = vi
				.fn()
				.mockReturnValueOnce(true) // wasConnected check
				.mockReturnValueOnce(false); // isNowConnected check
			preferencesService.isSourceControlLicensedAndEnabled = vi.fn().mockReturnValue(false);

			// ACT
			await sourceControlService.reloadConfiguration();

			// ASSERT
			expect(sourceControlExportService.deleteRepositoryFolder).toHaveBeenCalled();
		});

		it('should not delete git folder when source control remains connected', async () => {
			// ARRANGE
			preferencesService.loadFromDbAndApplySourceControlPreferences = vi
				.fn()
				.mockResolvedValue(undefined);
			// Simulate: was connected, still connected
			preferencesService.isSourceControlConnected = vi.fn().mockReturnValue(true);
			preferencesService.isSourceControlLicensedAndEnabled = vi.fn().mockReturnValue(true);

			// ACT
			await sourceControlService.reloadConfiguration();

			// ASSERT
			expect(sourceControlExportService.deleteRepositoryFolder).not.toHaveBeenCalled();
		});

		it('should not delete git folder when source control was not connected before', async () => {
			// ARRANGE
			preferencesService.loadFromDbAndApplySourceControlPreferences = vi
				.fn()
				.mockResolvedValue(undefined);
			// Simulate: was not connected, still not connected
			preferencesService.isSourceControlConnected = vi.fn().mockReturnValue(false);
			preferencesService.isSourceControlLicensedAndEnabled = vi.fn().mockReturnValue(false);

			// ACT
			await sourceControlService.reloadConfiguration();

			// ASSERT
			expect(sourceControlExportService.deleteRepositoryFolder).not.toHaveBeenCalled();
		});

		it('should skip reload if another reload is already in progress', async () => {
			// ARRANGE
			let resolveFirstReload: () => void;
			const firstReloadPromise = new Promise<void>((resolve) => {
				resolveFirstReload = resolve;
			});

			preferencesService.loadFromDbAndApplySourceControlPreferences = vi
				.fn()
				.mockImplementationOnce(async () => {
					await firstReloadPromise;
				})
				.mockResolvedValue(undefined);
			preferencesService.isSourceControlConnected = vi.fn().mockReturnValue(false);
			preferencesService.isSourceControlLicensedAndEnabled = vi.fn().mockReturnValue(false);

			// ACT - Start first reload (will block)
			const firstReload = sourceControlService.reloadConfiguration();

			// Start second reload while first is in progress
			await sourceControlService.reloadConfiguration();

			// ASSERT - Second reload should have been skipped (only one call to loadFromDb)
			expect(preferencesService.loadFromDbAndApplySourceControlPreferences).toHaveBeenCalledTimes(
				1,
			);

			// Clean up - resolve first reload
			resolveFirstReload!();
			await firstReload;
		});

		it('should allow reload after previous reload completes', async () => {
			// ARRANGE
			preferencesService.loadFromDbAndApplySourceControlPreferences = vi
				.fn()
				.mockResolvedValue(undefined);
			preferencesService.isSourceControlConnected = vi.fn().mockReturnValue(false);
			preferencesService.isSourceControlLicensedAndEnabled = vi.fn().mockReturnValue(false);

			// ACT - Run two reloads sequentially
			await sourceControlService.reloadConfiguration();
			await sourceControlService.reloadConfiguration();

			// ASSERT - Both reloads should have completed
			expect(preferencesService.loadFromDbAndApplySourceControlPreferences).toHaveBeenCalledTimes(
				2,
			);
		});
	});

	describe('initializeRepository', () => {
		beforeEach(() => {
			gitService.initRepository.mockResolvedValue(undefined);
			gitService.setBranch.mockResolvedValue({ branches: ['main'], currentBranch: 'main' });
			preferencesService.setPreferences = vi.fn().mockResolvedValue(undefined);
		});

		it('should throw UserError for host key verification failure', async () => {
			const user = mock<User>();
			const preferences = {
				branchName: 'main',
				repositoryUrl: 'git@github.com:test/repo.git',
				connectionType: 'ssh' as const,
			} as any;

			gitService.fetch.mockRejectedValue(new Error('Host key verification failed.'));

			await expect(sourceControlService.initializeRepository(preferences, user)).rejects.toThrow(
				"SSH host key verification failed. The remote server's key may have changed.",
			);
		});

		it('should throw UserError when remote host identification has changed', async () => {
			const user = mock<User>();
			const preferences = {
				branchName: 'main',
				repositoryUrl: 'git@github.com:test/repo.git',
				connectionType: 'ssh' as const,
			} as any;

			gitService.fetch.mockRejectedValue(
				new Error('WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!'),
			);

			await expect(sourceControlService.initializeRepository(preferences, user)).rejects.toThrow(
				"SSH host key verification failed. The remote server's key may have changed.",
			);
		});

		it('should retry on "Permanently added" warning and succeed', async () => {
			const user = mock<User>();
			const preferences = {
				branchName: 'main',
				repositoryUrl: 'git@github.com:test/repo.git',
				connectionType: 'ssh' as const,
			} as any;

			// SSH outputs this warning to stderr when adding a new host key.
			// simple-git captures stderr and may include it in errors.
			gitService.fetch
				.mockRejectedValueOnce(
					new Error("Warning: Permanently added 'github.com' to the list of known hosts."),
				)
				.mockResolvedValueOnce({ raw: '' } as any);
			gitService.getBranches.mockResolvedValue({ branches: ['main'], currentBranch: 'main' });

			const result = await sourceControlService.initializeRepository(preferences, user);

			expect(gitService.fetch).toHaveBeenCalledTimes(2);
			expect(result).toEqual({ branches: ['main'], currentBranch: 'main' });
		});

		it('marks the instance as v1 on the first connect, also without a matching branch', async () => {
			preferencesService.isSourceControlConnected = vi.fn().mockReturnValue(false);
			gitService.getBranches.mockResolvedValue({ branches: ['develop'], currentBranch: '' });

			await sourceControlService.initializeRepository(
				{ branchName: 'main', repositoryUrl: 'git@github.com:test/repo.git' } as any,
				mock<User>(),
			);

			expect(preferencesService.setPreferences).toHaveBeenCalledWith({
				branchName: '',
				connected: true,
				environmentsVersion: 'v1',
			});
		});

		it('keeps the version when a connected repository initializes again', async () => {
			preferencesService.isSourceControlConnected = vi.fn().mockReturnValue(true);
			gitService.getBranches.mockResolvedValue({ branches: ['main'], currentBranch: 'main' });

			await sourceControlService.initializeRepository(
				{ branchName: 'main', repositoryUrl: 'git@github.com:test/repo.git' } as any,
				mock<User>(),
			);

			expect(preferencesService.setPreferences).toHaveBeenCalledWith({
				branchName: 'main',
				connected: true,
			});
		});
	});

	describe('setBranch', () => {
		let setPreferencesSpy: MockInstance<typeof preferencesService.setPreferences>;

		beforeEach(() => {
			gitService.setBranch.mockResolvedValue({ branches: ['main'], currentBranch: 'main' });
			setPreferencesSpy = vi
				.spyOn(preferencesService, 'setPreferences')
				.mockResolvedValue(preferencesService.getPreferences());
			vi.spyOn(preferencesService, 'clearLastSyncedCommit').mockResolvedValue(undefined);
		});

		afterEach(() => {
			setPreferencesSpy.mockRestore();
		});

		it('persists the branch preference only after the checkout succeeded', async () => {
			await sourceControlService.setBranch('feature-branch');

			expect(gitService.setBranch).toHaveBeenCalledWith('feature-branch');
			expect(setPreferencesSpy).toHaveBeenCalledWith({
				branchName: 'feature-branch',
				connected: true,
			});
			// The stored commit belongs to the previous branch.
			expect(preferencesService.clearLastSyncedCommit).toHaveBeenCalled();
			// The checkout must happen before the preference write is persisted.
			expect(gitService.setBranch.mock.invocationCallOrder[0]).toBeLessThan(
				setPreferencesSpy.mock.invocationCallOrder[0],
			);
		});

		it('does not persist the branch preference when the checkout fails', async () => {
			gitService.setBranch.mockRejectedValue(
				new Error("fatal: Couldn't find remote ref refs/remotes/origin/feature-branch"),
			);

			await expect(sourceControlService.setBranch('feature-branch')).rejects.toThrow(
				/feature-branch/,
			);

			expect(setPreferencesSpy).not.toHaveBeenCalled();
		});
	});

	describe('SourceControlGetStatus parsing', () => {
		const build = (
			preferLocalVersion: string | boolean | undefined,
			verbose: string | boolean | undefined = undefined,
		) => new SourceControlGetStatus({ direction: 'pull', preferLocalVersion, verbose });

		it('defaults preferLocalVersion to true when the query parameter is missing', () => {
			expect(build(undefined).preferLocalVersion).toBe(true);
		});

		it('keeps the default for an empty query parameter', () => {
			expect(build('').preferLocalVersion).toBe(true);
		});

		it('keeps the default for unrecognized values', () => {
			expect(build('1').preferLocalVersion).toBe(true);
		});

		it('honors an explicit false', () => {
			expect(build(false).preferLocalVersion).toBe(false);
			expect(build('false').preferLocalVersion).toBe(false);
		});

		it('honors an explicit true', () => {
			expect(build(true).preferLocalVersion).toBe(true);
			expect(build('true').preferLocalVersion).toBe(true);
		});

		it('keeps verbose defaults unchanged for missing, empty, and unrecognized values', () => {
			expect(build(undefined).verbose).toBe(false);
			expect(build(undefined, '').verbose).toBe(false);
			expect(build(undefined, '1').verbose).toBe(false);
			expect(build(undefined, 'true').verbose).toBe(true);
		});
	});

	describe('sanityCheck', () => {
		beforeEach(() => {
			// Restore the actual sanityCheck implementation for these tests
			vi.spyOn(sourceControlService, 'sanityCheck').mockRestore();
		});

		it('should throw error when folders do not exist', async () => {
			// ARRANGE
			(sourceControlFoldersExistCheck as Mock).mockReturnValue(false);

			// ACT & ASSERT
			await expect(sourceControlService.sanityCheck()).rejects.toThrow(
				'Source control is not properly set up, please disconnect and reconnect.',
			);
			expect(gitService.initService).not.toHaveBeenCalled();
		});

		it('should initialize git service when folders exist but git service is not initialized', async () => {
			// ARRANGE
			(sourceControlFoldersExistCheck as Mock).mockReturnValue(true);
			gitService.git = null as any;
			gitService.initService.mockResolvedValue(undefined);
			gitService.getCurrentBranch.mockResolvedValue({ current: 'main', remote: 'origin/main' });
			preferencesService.sourceControlPreferences = { branchName: 'main' } as any;

			// ACT
			await sourceControlService.sanityCheck();

			// ASSERT
			expect(gitService.initService).toHaveBeenCalled();
		});

		it('should pass when folders exist and branch matches', async () => {
			// ARRANGE
			(sourceControlFoldersExistCheck as Mock).mockReturnValue(true);
			gitService.getCurrentBranch.mockResolvedValue({ current: 'main', remote: 'origin/main' });
			preferencesService.sourceControlPreferences = { branchName: 'main' } as any;

			// ACT & ASSERT
			await expect(sourceControlService.sanityCheck()).resolves.toBeUndefined();
		});
	});

	describe('work folder serialization', () => {
		const user = Object.assign(new User(), { role: GLOBAL_ADMIN_ROLE });
		const now = new Date().toISOString();

		const workflowFile: SourceControlledFile = {
			file: 'workflow-1.json',
			id: 'wf-1',
			name: 'Workflow 1',
			type: 'workflow',
			status: 'modified',
			location: 'local',
			conflict: false,
			updatedAt: now,
		};

		const pushOptions = {
			fileNames: [
				{
					file: workflowFile.file,
					id: workflowFile.id,
					name: workflowFile.name,
					type: workflowFile.type,
					status: workflowFile.status,
					location: workflowFile.location,
					conflict: workflowFile.conflict,
					updatedAt: workflowFile.updatedAt,
				},
			],
			commitMessage: 'Test commit',
		};

		// Parks an in-flight push inside its export step. `exportStarted` resolves once the push
		// has reached the export call; `releaseExport` lets it continue from there. This keeps the
		// race tests deterministic instead of relying on a fixed number of microtask ticks.
		const installExportGate = () => {
			let releaseExport!: () => void;
			let signalExportStarted!: () => void;
			const exportGate = new Promise<void>((resolve) => {
				releaseExport = resolve;
			});
			const exportStarted = new Promise<void>((resolve) => {
				signalExportStarted = resolve;
			});
			sourceControlExportService.exportWorkflowsToWorkFolder.mockImplementation(async () => {
				signalExportStarted();
				await exportGate;
			});
			return { exportStarted, releaseExport };
		};

		const arrangeSuccessfulPushMocks = () => {
			(isContainedWithin as Mock).mockReturnValue(true);
			gitService.git = {} as any;
			gitService.push.mockResolvedValue(mock<PushResult>());
			sourceControlExportService.rmFilesFromExportFolder.mockResolvedValue(new Set());
			sourceControlExportService.exportCredentialsToWorkFolder.mockResolvedValue({
				missingIds: [],
			});
			sourceControlExportService.exportTeamProjectsToWorkFolder.mockResolvedValue(undefined);
			sourceControlExportService.exportTagsToWorkFolder.mockResolvedValue(undefined);
		};

		it('queues a reset behind an in-flight push and never resets the work tree mid-push', async () => {
			// ARRANGE
			arrangeSuccessfulPushMocks();
			mockStatusService.getStatus.mockResolvedValue([workflowFile]);

			const callOrder: string[] = [];
			gitService.commit.mockImplementation(async () => {
				callOrder.push('commit');
				return await Promise.resolve(mock<CommitResult>());
			});
			gitService.resetBranch.mockImplementation(async () => {
				callOrder.push('reset');
				return await Promise.resolve('');
			});
			gitService.pull.mockResolvedValue(mock<PullResult>());

			const { exportStarted, releaseExport } = installExportGate();

			// ACT: start the push and wait until it is parked inside the export step.
			const pushPromise = sourceControlService.pushWorkfolder(user, pushOptions);
			await exportStarted;

			// A concurrent reset arrives while the push holds the lock.
			const resetPromise = sourceControlService.resetWorkfolder();

			// ASSERT: the reset is queued behind the mutex, so no `git reset --hard` runs yet.
			expect(gitService.resetBranch).not.toHaveBeenCalled();

			releaseExport();
			await pushPromise;
			await resetPromise;

			// Once the push releases the lock, the queued reset runs - but only after the commit.
			expect(gitService.resetBranch).toHaveBeenCalled();
			expect(gitService.pull).toHaveBeenCalled();
			expect(callOrder).toEqual(['commit', 'reset']);
		});

		it('queues getStatus behind an in-flight push', async () => {
			// ARRANGE
			arrangeSuccessfulPushMocks();
			mockStatusService.getStatus.mockResolvedValue([workflowFile]);
			gitService.commit.mockResolvedValue(mock<CommitResult>());

			const { exportStarted, releaseExport } = installExportGate();

			// ACT
			const pushPromise = sourceControlService.pushWorkfolder(user, pushOptions);
			await exportStarted;

			// The push has already read status once before parking at the export gate.
			expect(mockStatusService.getStatus).toHaveBeenCalledTimes(1);

			const statusPromise = sourceControlService.getStatus(user, {} as any);

			// ASSERT: the queued getStatus has not run its own status read yet.
			expect(mockStatusService.getStatus).toHaveBeenCalledTimes(1);

			releaseExport();
			await pushPromise;
			await statusPromise;

			// Once the push releases the lock, the queued getStatus runs.
			expect(mockStatusService.getStatus).toHaveBeenCalledTimes(2);
		});

		it('queues a pull behind an in-flight push', async () => {
			// ARRANGE
			arrangeSuccessfulPushMocks();
			mockStatusService.getStatus.mockResolvedValue([workflowFile]);
			gitService.commit.mockResolvedValue(mock<CommitResult>());
			sourceControlImportService.importWorkflowFromWorkFolder.mockResolvedValue([]);

			const { exportStarted, releaseExport } = installExportGate();

			// ACT
			const pushPromise = sourceControlService.pushWorkfolder(user, pushOptions);
			await exportStarted;

			// The push has already read status once before parking at the export gate.
			expect(mockStatusService.getStatus).toHaveBeenCalledTimes(1);

			const pullPromise = sourceControlService.pullWorkfolder(user, { force: true } as any);

			// ASSERT: the queued pull has not run its own status read yet.
			expect(mockStatusService.getStatus).toHaveBeenCalledTimes(1);

			releaseExport();
			await pushPromise;
			await pullPromise;

			// Once the push releases the lock, the queued pull runs its status read.
			expect(mockStatusService.getStatus).toHaveBeenCalledTimes(2);
		});

		it('sets the git author inside the locked push, before the commit it applies to', async () => {
			// ARRANGE
			arrangeSuccessfulPushMocks();
			mockStatusService.getStatus.mockResolvedValue([workflowFile]);
			sourceControlExportService.exportWorkflowsToWorkFolder.mockResolvedValue(undefined);

			const callOrder: string[] = [];
			gitService.setGitUserDetails.mockImplementation(async () => {
				callOrder.push('setAuthor');
				await Promise.resolve();
			});
			gitService.commit.mockImplementation(async () => {
				callOrder.push('commit');
				return await Promise.resolve(mock<CommitResult>());
			});

			const author = Object.assign(new Person(), {
				role: GLOBAL_ADMIN_ROLE,
				firstName: 'Ada',
				lastName: 'Lovelace',
				email: 'ada@example.com',
			});

			// ACT
			await sourceControlService.pushWorkfolder(author, pushOptions);

			// ASSERT: the author is set from the pushing user, immediately before the commit,
			// both inside the serialized section.
			expect(gitService.setGitUserDetails).toHaveBeenCalledWith('Ada Lovelace', 'ada@example.com');
			expect(callOrder).toEqual(['setAuthor', 'commit']);
		});

		it('falls back to default author details when the pushing user has no full profile', async () => {
			// ARRANGE
			arrangeSuccessfulPushMocks();
			mockStatusService.getStatus.mockResolvedValue([workflowFile]);
			gitService.commit.mockResolvedValue(mock<CommitResult>());
			sourceControlExportService.exportWorkflowsToWorkFolder.mockResolvedValue(undefined);

			const userWithoutProfile = Object.assign(new User(), {
				role: GLOBAL_ADMIN_ROLE,
				firstName: '',
				lastName: '',
				email: '',
			});

			// ACT
			await sourceControlService.pushWorkfolder(userWithoutProfile, pushOptions);

			// ASSERT: an empty profile must not produce an invalid git identity for the commit.
			expect(gitService.setGitUserDetails).toHaveBeenCalledWith(
				SOURCE_CONTROL_DEFAULT_NAME,
				SOURCE_CONTROL_DEFAULT_EMAIL,
			);
		});

		it('uses default author details when a service account pushes', async () => {
			// ARRANGE
			arrangeSuccessfulPushMocks();
			mockStatusService.getStatus.mockResolvedValue([workflowFile]);
			gitService.commit.mockResolvedValue(mock<CommitResult>());
			sourceControlExportService.exportWorkflowsToWorkFolder.mockResolvedValue(undefined);

			const serviceAccount = mockServiceAccount({ role: GLOBAL_ADMIN_ROLE });

			// ACT
			await sourceControlService.pushWorkfolder(serviceAccount, pushOptions);

			// ASSERT
			expect(gitService.setGitUserDetails).toHaveBeenCalledWith(
				SOURCE_CONTROL_DEFAULT_NAME,
				SOURCE_CONTROL_DEFAULT_EMAIL,
			);
		});

		it('releases the lock when an operation fails so the next operation can proceed', async () => {
			// ARRANGE
			gitService.git = {} as any;
			gitService.resetBranch.mockRejectedValueOnce(new Error('reset failed'));

			// ACT & ASSERT: a failing reset rejects but must not hold the lock.
			await expect(sourceControlService.resetWorkfolder()).rejects.toThrow();

			mockStatusService.getStatus.mockResolvedValueOnce([]);
			await expect(sourceControlService.getStatus(user, {} as any)).resolves.toEqual([]);
		});
	});
});
