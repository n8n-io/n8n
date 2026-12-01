import type { SourceControlledFile } from '@n8n/api-types';
import { createTeamProject, mockInstance } from '@n8n/backend-test-utils';
import { GLOBAL_ADMIN_ROLE, GLOBAL_MEMBER_ROLE, GLOBAL_OWNER_ROLE, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { PullResult, SimpleGit } from 'simple-git';
import { mock } from 'vitest-mock-extended';

import { SourceControlGitService } from '@/modules/source-control.ee/source-control-git.service.ee';
import { SourceControlImportService } from '@/modules/source-control.ee/source-control-import.service.ee';
import { SourceControlPreferencesService } from '@/modules/source-control.ee/source-control-preferences.service.ee';
import { SourceControlStatusService } from '@/modules/source-control.ee/source-control-status.service.ee';
import { SourceControlService } from '@/modules/source-control.ee/source-control.service.ee';
import type { StatusExportableCredential } from '@/modules/source-control.ee/types/exportable-credential';
import type { ExportableFolder } from '@/modules/source-control.ee/types/exportable-folders';
import type { SourceControlWorkflowVersionId } from '@/modules/source-control.ee/types/source-control-workflow-version-id';
import { Telemetry } from '@/telemetry';

import { createUser } from '../shared/db/users';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils';

let authOwnerAgent: SuperAgentTest;
let authAdminAgent: SuperAgentTest;
let authMemberAgent: SuperAgentTest;
let authProjectAdminAgent: SuperAgentTest;
let owner: User;
let admin: User;
let member: User;
let projectAdmin: User;

mockInstance(Telemetry);

const testServer = utils.setupTestServer({
	endpointGroups: ['sourceControl', 'license', 'auth'],
	enabledFeatures: ['feat:sourceControl', 'feat:sharing'],
});

let sourceControlPreferencesService: SourceControlPreferencesService;

describe('Source Control API', () => {
	beforeAll(async () => {
		[owner, admin, member, projectAdmin] = await Promise.all([
			createUser({ role: GLOBAL_OWNER_ROLE }),
			createUser({ role: GLOBAL_ADMIN_ROLE }),
			createUser({ role: GLOBAL_MEMBER_ROLE }),
			createUser({ role: GLOBAL_MEMBER_ROLE }),
		]);

		await createTeamProject('Source Control API Test Project', projectAdmin);

		authOwnerAgent = testServer.authAgentFor(owner);
		authAdminAgent = testServer.authAgentFor(admin);
		authMemberAgent = testServer.authAgentFor(member);
		authProjectAdminAgent = testServer.authAgentFor(projectAdmin);

		sourceControlPreferencesService = Container.get(SourceControlPreferencesService);
		await sourceControlPreferencesService.setPreferences({
			connected: true,
			repositoryUrl: 'git@github.com:n8n-io/source-control-test.git',
			branchName: 'main',
			branchColor: '#ff6d5a',
			branchReadOnly: false,
			keyGeneratorType: 'rsa',
			environmentsVersion: 'v1',
		});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	describe('GET /source-control/preferences', () => {
		test.each([
			['owner', () => authOwnerAgent],
			['admin', () => authAdminAgent],
		])('should return full Source Control preferences to global %s', async (_role, getAgent) => {
			const res = await getAgent().get('/source-control/preferences').expect(200);
			const data = res.body.data ?? res.body;

			expect(data).toMatchObject({
				repositoryUrl: 'git@github.com:n8n-io/source-control-test.git',
				branchName: 'main',
				branchColor: '#ff6d5a',
				branchReadOnly: false,
				connected: true,
			});
			expect(data.publicKey).toEqual(expect.stringMatching(/^ssh-/));
		});

		test('should return only the branch read-only state and the environments version to members without source-control access', async () => {
			const res = await authMemberAgent.get('/source-control/preferences').expect(200);
			const data = res.body.data ?? res.body;

			expect(data).toEqual({ branchReadOnly: false, environmentsVersion: 'v1' });
		});

		test('should return safe branch metadata to project admins', async () => {
			const res = await authProjectAdminAgent.get('/source-control/preferences').expect(200);
			const data = res.body.data ?? res.body;

			expect(data).toEqual({
				connected: true,
				branchName: 'main',
				branchColor: '#ff6d5a',
				branchReadOnly: false,
				environmentsVersion: 'v1',
			});
			expect(data.repositoryUrl).toBeUndefined();
			expect(data.publicKey).toBeUndefined();
		});
	});

	describe('POST /source-control/preferences', () => {
		test('should reject members', async () => {
			await authMemberAgent
				.post('/source-control/preferences')
				.send({ repositoryUrl: 'git@github.com:n8n-io/test.git' })
				.expect(403);
		});
	});

	describe('PATCH /source-control/preferences', () => {
		test('should reject members', async () => {
			await authMemberAgent
				.patch('/source-control/preferences')
				.send({ branchReadOnly: true })
				.expect(403);
		});

		describe('when source control is disconnected', () => {
			beforeAll(async () => {
				await sourceControlPreferencesService.setPreferences({ connected: false });
			});

			afterAll(async () => {
				await sourceControlPreferencesService.setPreferences({
					connected: true,
					repositoryUrl: 'git@github.com:n8n-io/source-control-test.git',
					branchName: 'main',
					branchColor: '#ff6d5a',
					branchReadOnly: false,
					environmentsVersion: 'v1',
				});
			});

			test('should protect the instance when only branchReadOnly is sent', async () => {
				const res = await authOwnerAgent
					.patch('/source-control/preferences')
					.send({ branchReadOnly: true })
					.expect(200);
				expect((res.body.data ?? res.body).branchReadOnly).toBe(true);

				const memberRes = await authMemberAgent.get('/source-control/preferences').expect(200);
				expect((memberRes.body.data ?? memberRes.body).branchReadOnly).toBe(true);
			});

			test('owner sets the environments version and members read it', async () => {
				const res = await authOwnerAgent
					.patch('/source-control/preferences')
					.send({ environmentsVersion: 'v2' })
					.expect(200);
				expect((res.body.data ?? res.body).environmentsVersion).toBe('v2');

				const memberRes = await authMemberAgent.get('/source-control/preferences').expect(200);
				expect((memberRes.body.data ?? memberRes.body).environmentsVersion).toBe('v2');
			});

			test('a disconnect keeps the environments version', async () => {
				await authOwnerAgent
					.patch('/source-control/preferences')
					.send({ environmentsVersion: 'v2' })
					.expect(200);
				await authOwnerAgent
					.post('/source-control/disconnect')
					.send({ keepKeyPair: true })
					.expect(200);

				const res = await authOwnerAgent.get('/source-control/preferences').expect(200);
				expect((res.body.data ?? res.body).environmentsVersion).toBe('v2');
			});
		});
	});

	describe('POST /source-control/disconnect', () => {
		test('should reject members', async () => {
			await authMemberAgent
				.post('/source-control/disconnect')
				.send({ keepKeyPair: true })
				.expect(403);
		});
	});

	describe('GET /source-control/get-branches', () => {
		test('should reject members', async () => {
			await authMemberAgent.get('/source-control/get-branches').expect(403);
		});
	});

	describe('GET /source-control/reset-workfolder', () => {
		test('should reject members', async () => {
			await authMemberAgent.get('/source-control/reset-workfolder').expect(403);
		});
	});

	describe('POST /source-control/generate-key-pair', () => {
		test('should return new rsa key', async () => {
			const res = await authOwnerAgent.post('/source-control/generate-key-pair').send().expect(200);

			expect(res.body.data).toHaveProperty('publicKey');
			expect(res.body.data).toHaveProperty('keyGeneratorType');
			expect(res.body.data.keyGeneratorType).toBe('rsa');
			expect(res.body.data.publicKey).toContain('ssh-rsa');
		});

		test('should reject members', async () => {
			await authMemberAgent
				.post('/source-control/generate-key-pair')
				.send({ keyGeneratorType: 'rsa' })
				.expect(403);
		});
	});

	describe('POST /source-control/pull-workfolder', () => {
		test.each([
			['member', () => authMemberAgent],
			['project admin', () => authProjectAdminAgent],
		])('should reject %s', async (_role, getAgent) => {
			await getAgent().post('/source-control/pull-workfolder').send({ force: true }).expect(403);
		});

		test.each([
			['owner', () => authOwnerAgent],
			['admin', () => authAdminAgent],
		])('should allow global %s', async (_role, getAgent) => {
			const statusResult: SourceControlledFile[] = [
				{
					id: 'workflow-1',
					name: 'Workflow 1',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/Users/michael/.n8n/git/workflows/workflow-1.json',
					updatedAt: '2023-07-14T11:24:41.000Z',
				},
			];
			const pullWorkfolderSpy = vi
				.spyOn(Container.get(SourceControlService), 'pullWorkfolder')
				.mockResolvedValue({ statusCode: 200, statusResult });

			const res = await getAgent()
				.post('/source-control/pull-workfolder')
				.send({ force: true })
				.expect(200);
			const data = res.body.data ?? res.body;

			expect(data).toEqual(statusResult);
			expect(pullWorkfolderSpy).toHaveBeenCalled();
		});
	});

	describe('GET /source-control/get-status', () => {
		test('should return repo sync status', async () => {
			vi.spyOn(Container.get(SourceControlService), 'getStatus').mockResolvedValue([
				{
					id: 'haQetoXq9GxHSkft',
					name: 'My workflow 6 edit',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: true,
					file: '/Users/michael/.n8n/git/workflows/haQetoXq9GxHSkft.json',
					updatedAt: '2023-07-14T11:24:41.000Z',
				},
			] as SourceControlledFile[]);

			await authOwnerAgent
				.get('/source-control/get-status')
				.query({ direction: 'push', preferLocalVersion: 'true', verbose: 'false' })
				.expect(200)
				.expect((res) => {
					const data: SourceControlledFile[] = res.body.data;
					expect(data.length).toBe(1);
					expect(data[0].id).toBe('haQetoXq9GxHSkft');
				});
		});

		describe('access control', () => {
			beforeEach(() => {
				vi.spyOn(Container.get(SourceControlService), 'sanityCheck').mockResolvedValue();
			});

			test.each([
				['member', () => authMemberAgent],
				['project admin', () => authProjectAdminAgent],
			])('should reject pull status for %s', async (_role, getAgent) => {
				await getAgent()
					.get('/source-control/get-status')
					.query({ direction: 'pull', preferLocalVersion: 'false', verbose: 'false' })
					.expect(403);
			});

			test('should reject push status for members without source-control access', async () => {
				await authMemberAgent
					.get('/source-control/get-status')
					.query({ direction: 'push', preferLocalVersion: 'true', verbose: 'false' })
					.expect(403);
			});

			test('should allow push status for project admins', async () => {
				const statusResult: SourceControlledFile[] = [
					{
						id: 'workflow-1',
						name: 'Workflow 1',
						type: 'workflow',
						status: 'modified',
						location: 'local',
						conflict: false,
						file: '/Users/michael/.n8n/git/workflows/workflow-1.json',
						updatedAt: '2023-07-14T11:24:41.000Z',
					},
				];
				const getStatusSpy = vi
					.spyOn(Container.get(SourceControlStatusService), 'getStatus')
					.mockResolvedValue(statusResult);

				await authProjectAdminAgent
					.get('/source-control/get-status')
					.query({ direction: 'push', preferLocalVersion: 'true', verbose: 'false' })
					.expect(200)
					.expect((res) => {
						expect(res.body.data).toEqual(statusResult);
					});
				expect(getStatusSpy).toHaveBeenCalledWith(
					expect.objectContaining({ id: projectAdmin.id }),
					expect.objectContaining({
						direction: 'push',
						preferLocalVersion: true,
						verbose: false,
					}),
				);
			});
		});
	});

	// LIGO-1463: pull preview must honor preferLocalVersion=false so it matches the pull it previews
	describe('GET /source-control/get-status and GET /source-control/status preferLocalVersion (LIGO-1463)', () => {
		const localFolder: ExportableFolder = {
			id: 'local-folder',
			name: 'Local Folder',
			parentFolderId: null,
			homeProjectId: 'project-1',
			createdAt: '2026-11-01T12:00:00.000Z',
			updatedAt: '2026-11-01T12:00:00.000Z',
		};
		const remoteFolder: ExportableFolder = {
			id: 'remote-folder',
			name: 'Remote Folder',
			parentFolderId: null,
			homeProjectId: 'project-1',
			createdAt: '2026-11-01T12:00:00.000Z',
			updatedAt: '2026-11-01T12:00:00.000Z',
		};
		const localWorkflow: SourceControlWorkflowVersionId = {
			id: 'wf-renamed-moved',
			name: 'Local Draft Pipeline',
			versionId: 'local-v1',
			updatedAt: '2026-11-01T12:00:00.000Z',
			filename: '/mock/workflows/wf-renamed-moved.json',
			parentFolderId: localFolder.id,
		};
		const remoteWorkflow: SourceControlWorkflowVersionId = {
			id: 'wf-renamed-moved',
			name: 'Remote Invoice Pipeline',
			versionId: 'remote-v2',
			updatedAt: '2026-11-02T12:00:00.000Z',
			filename: '/mock/workflows/wf-renamed-moved.json',
			parentFolderId: remoteFolder.id,
		};
		const localCredential = mock<StatusExportableCredential>({
			id: 'cred-renamed',
			name: 'Local Credential Name',
			type: 'httpBasicAuth',
			data: {},
			ownedBy: undefined,
			filename: '/mock/credentials/cred-renamed.json',
		});
		const remoteCredential = mock<StatusExportableCredential>({
			id: 'cred-renamed',
			name: 'Remote Credential Name',
			type: 'httpBasicAuth',
			data: {},
			ownedBy: undefined,
			filename: '/mock/credentials/cred-renamed.json',
		});

		let gitService: SourceControlGitService;
		let previousGit: SimpleGit | null;

		beforeEach(() => {
			gitService = Container.get(SourceControlGitService);
			previousGit = gitService.git;
			gitService.git = mock<SimpleGit>();
			vi.spyOn(gitService, 'resetBranch').mockResolvedValue('');
			vi.spyOn(gitService, 'pull').mockResolvedValue(mock<PullResult>());
			vi.spyOn(Container.get(SourceControlService), 'sanityCheck').mockResolvedValue();

			const importService = Container.get(SourceControlImportService);
			vi.spyOn(importService, 'getRemoteVersionIdsFromFiles').mockResolvedValue([remoteWorkflow]);
			vi.spyOn(importService, 'getLocalVersionIdsFromDb').mockResolvedValue([localWorkflow]);
			vi.spyOn(importService, 'getRemoteFoldersAndMappingsFromFile').mockResolvedValue({
				folders: [remoteFolder],
			});
			vi.spyOn(importService, 'getLocalFoldersAndMappingsFromDb').mockResolvedValue({
				folders: [localFolder],
			});
			vi.spyOn(importService, 'getRemoteCredentialsFromFiles').mockResolvedValue([
				remoteCredential,
			]);
			vi.spyOn(importService, 'getLocalCredentialsFromDb').mockResolvedValue([localCredential]);
			vi.spyOn(importService, 'getRemoteVariablesFromFile').mockResolvedValue([]);
			vi.spyOn(importService, 'getLocalGlobalVariablesFromDb').mockResolvedValue([]);
			vi.spyOn(importService, 'getRemoteDataTablesFromFiles').mockResolvedValue([]);
			vi.spyOn(importService, 'getLocalDataTablesFromDb').mockResolvedValue([]);
			vi.spyOn(importService, 'getRemoteTagsAndMappingsFromFile').mockResolvedValue({
				tags: [],
				mappings: [],
			});
			vi.spyOn(importService, 'getLocalTagsAndMappingsFromDb').mockResolvedValue({
				tags: [],
				mappings: [],
			});
			vi.spyOn(importService, 'getRemoteProjectsFromFiles').mockResolvedValue([]);
			vi.spyOn(importService, 'getLocalTeamProjectsFromDb').mockResolvedValue([]);
			vi.spyOn(importService, 'previewContentImportPolicy').mockResolvedValue();
		});

		afterEach(() => {
			gitService.git = previousGit;
		});

		test.each(['/source-control/get-status', '/source-control/status'])(
			'should select incoming remote workflow and credential metadata on %s when preferLocalVersion=false',
			async (endpoint) => {
				const res = await authOwnerAgent
					.get(endpoint)
					.query({ direction: 'pull', preferLocalVersion: 'false', verbose: 'false' })
					.expect(200);

				const files = res.body.data as SourceControlledFile[];
				const workflow = files.find(
					(file) => file.type === 'workflow' && file.id === localWorkflow.id,
				);
				const credential = files.find(
					(file) => file.type === 'credential' && file.id === localCredential.id,
				);

				expect(workflow).toMatchObject({
					id: localWorkflow.id,
					name: 'Remote Invoice Pipeline (Local: Local Draft Pipeline)',
					status: 'modified',
					location: 'remote',
					parentFolderId: remoteFolder.id,
					folderPath: [remoteFolder.name],
				});
				expect(credential).toMatchObject({
					id: localCredential.id,
					name: remoteCredential.name,
					status: 'modified',
					location: 'remote',
				});
			},
		);

		test.each([
			['explicit preferLocalVersion=true', { direction: 'push', preferLocalVersion: 'true' }],
			['omitted preferLocalVersion', { direction: 'pull' }],
			['empty preferLocalVersion', { direction: 'pull', preferLocalVersion: '' }],
			['unrecognized preferLocalVersion', { direction: 'pull', preferLocalVersion: 'invalid' }],
		])('should select local workflow and credential metadata when %s', async (_label, query) => {
			const res = await authOwnerAgent
				.get('/source-control/get-status')
				.query({ ...query, verbose: 'false' })
				.expect(200);

			const files = res.body.data as SourceControlledFile[];
			const workflow = files.find(
				(file) => file.type === 'workflow' && file.id === localWorkflow.id,
			);
			const credential = files.find(
				(file) => file.type === 'credential' && file.id === localCredential.id,
			);

			expect(workflow).toMatchObject({
				id: localWorkflow.id,
				name: 'Local Draft Pipeline (Remote: Remote Invoice Pipeline)',
				status: 'modified',
				parentFolderId: localFolder.id,
				folderPath: [localFolder.name],
			});
			expect(credential).toMatchObject({
				id: localCredential.id,
				name: localCredential.name,
				status: 'modified',
			});
		});
	});
});
