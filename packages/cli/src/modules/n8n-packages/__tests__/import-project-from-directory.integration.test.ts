import { LicenseState } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { FolderRepository, ProjectRepository, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { createFolder } from '@test-integration/db/folders';
import { createOwner } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';

import { DirectoryPackageReader } from '../io/directory/directory-package-reader';
import { PackageDirectoryInventoryReader } from '../io/directory/package-directory-inventory-reader';
import { PackageImportConfig } from '../n8n-packages.config';
import { N8nPackagesService } from '../n8n-packages.service';
import type { ImportRequest } from '../n8n-packages.types';

const licenseMocker = new LicenseMocker();

mockInstance(ActiveWorkflowManager);

let service: N8nPackagesService;
let owner: User;
let sourceDir: string;

const importPolicy: Omit<ImportRequest, 'user'> = {
	publicApi: false,
	projectConflictPolicy: 'overwrite',
	conflictPolicy: 'new-version',
	idPolicy: 'source',
	publishingPolicy: 'match-source',
	missingNodeTypeMode: 'fail',
	credentialMatchingMode: 'id-only',
	credentialMissingMode: 'create-stub',
	folderConflictPolicy: 'overwrite',
	overwriteDeletionPolicy: 'hard-delete',
	dataTableMatchingMode: 'by-id',
	dataTableMissingMode: 'create',
	dataTableSchemaConflictPolicy: 'fail',
	variableMissingMode: 'create-with-value',
	variableConflictPolicy: 'overwrite',
	tagMissingMode: 'create',
	tagConflictPolicy: 'rename',
};

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	service = Container.get(N8nPackagesService);
	licenseMocker.mockLicenseState(Container.get(LicenseState));
	licenseMocker.setDefaults({
		features: ['feat:projectRole:admin', 'feat:folders'],
		quotas: { 'quota:maxTeamProjects': 100 },
	});
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'Folder',
		'WorkflowEntity',
		'SharedWorkflow',
		'ProjectRelation',
		'Project',
	]);
	licenseMocker.reset();
	owner = await createOwner();
	sourceDir = await mkdtemp(path.join(tmpdir(), 'n8n-import-dir-'));
});

afterEach(async () => {
	await rm(sourceDir, { recursive: true, force: true });
});

describe('importPackageFromDirectory', () => {
	it('imports the projects an exported directory contains', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		await createWorkflow({ name: 'WF One', nodes: [], connections: {} }, project);
		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir: sourceDir },
		);

		// Force the create path.
		await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'ProjectRelation', 'Project']);

		const result = await service.importPackageFromDirectory(
			{ user: owner, ...importPolicy },
			{ sourceDir },
		);

		expect(result.projects).toHaveLength(1);
		expect(result.projects[0]).toMatchObject({ name: 'Alpha Project', status: 'created' });
		expect(result.workflows.map((w) => w.name)).toEqual(['WF One']);
	});

	it('overwrites an existing project and removes target-only content', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		const workflow = await createWorkflow({ name: 'WF One', nodes: [], connections: {} }, project);
		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir: sourceDir },
		);

		const targetOnlyFolder = await createFolder(project, { name: 'Legacy' });
		const targetOnlyWorkflow = await createWorkflow(
			{
				name: 'Old Workflow',
				nodes: [],
				connections: {},
				parentFolder: targetOnlyFolder,
			},
			project,
		);

		// Drift existing rows to exercise overwrite.
		await Container.get(ProjectRepository).update(project.id, { name: 'Alpha Project (edited)' });
		await Container.get(WorkflowRepository).update(workflow.id, { name: 'WF One (edited)' });

		const result = await service.importPackageFromDirectory(
			{ user: owner, ...importPolicy },
			{ sourceDir },
		);

		expect(result.projects).toHaveLength(1);
		expect(result.projects[0]).toMatchObject({
			localId: project.id,
			name: 'Alpha Project',
			status: 'updated',
		});
		expect(result.workflows).toHaveLength(1);
		expect(result.workflows[0]).toMatchObject({
			localId: workflow.id,
			name: 'WF One',
			status: 'updated',
		});
		expect(result.removedWorkflows).toEqual([
			{
				workflowId: targetOnlyWorkflow.id,
				name: 'Old Workflow',
				projectId: project.id,
				parentFolderId: targetOnlyFolder.id,
				deletion: 'deleted',
			},
		]);
		expect(result.removedFolders).toEqual([
			{
				folderId: targetOnlyFolder.id,
				name: 'Legacy',
				projectId: project.id,
				parentFolderId: null,
			},
		]);

		expect(await Container.get(ProjectRepository).count({ where: { type: 'team' } })).toBe(1);
		expect((await Container.get(ProjectRepository).findOneBy({ id: project.id }))?.name).toBe(
			'Alpha Project',
		);
		expect(await Container.get(WorkflowRepository).count()).toBe(1);
		expect((await Container.get(WorkflowRepository).findOneBy({ id: workflow.id }))?.name).toBe(
			'WF One',
		);
		expect(
			await Container.get(WorkflowRepository).findOneBy({ id: targetOnlyWorkflow.id }),
		).toBeNull();
		expect(await Container.get(FolderRepository).findOneBy({ id: targetOnlyFolder.id })).toBeNull();
	});

	// LIGO-1105
	it('deletes a previously archived workflow and its now-empty folder under hard-delete', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		const keptWorkflow = await createWorkflow(
			{ name: 'WF One', nodes: [], connections: {} },
			project,
		);
		// Snapshot after the source deleted workflow A and its folder.
		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir: sourceDir },
		);

		const legacyFolder = await createFolder(project, { name: 'Legacy' });
		const workflowA = await createWorkflow(
			{
				name: 'Workflow A',
				nodes: [],
				connections: {},
				parentFolder: legacyFolder,
				isArchived: true,
			},
			project,
		);

		// Step 1: source archives workflow A; an earlier pull archives it on the target.
		const archivedSnapshotDir = await mkdtemp(path.join(tmpdir(), 'n8n-import-archived-'));
		try {
			await service.exportPackageToDirectory(
				{ user: owner, projectIds: [project.id], includeArchived: true },
				{ targetDir: archivedSnapshotDir },
			);
			await Container.get(WorkflowRepository).update(workflowA.id, { isArchived: false });

			await service.importPackageFromDirectory(
				{ user: owner, ...importPolicy },
				{ sourceDir: archivedSnapshotDir },
			);
			expect(
				(await Container.get(WorkflowRepository).findOneBy({ id: workflowA.id }))?.isArchived,
			).toBe(true);
		} finally {
			await rm(archivedSnapshotDir, { recursive: true, force: true });
		}

		// Step 2: source deletes workflow A; the next pull must delete it and its now-empty folder.
		const result = await service.importPackageFromDirectory(
			{ user: owner, ...importPolicy },
			{ sourceDir },
		);

		expect(result.removedWorkflows).toEqual([
			{
				workflowId: workflowA.id,
				name: 'Workflow A',
				projectId: project.id,
				parentFolderId: legacyFolder.id,
				deletion: 'deleted',
			},
		]);
		expect(result.removedFolders).toEqual([
			{
				folderId: legacyFolder.id,
				name: 'Legacy',
				projectId: project.id,
				parentFolderId: null,
			},
		]);
		expect(await Container.get(WorkflowRepository).findOneBy({ id: workflowA.id })).toBeNull();
		expect(await Container.get(FolderRepository).findOneBy({ id: legacyFolder.id })).toBeNull();
		expect(
			await Container.get(WorkflowRepository).findOneBy({ id: keptWorkflow.id }),
		).not.toBeNull();
	});

	// LIGO-1105
	it('keeps an archived target-only workflow and its folder untouched under archive', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		const keptWorkflow = await createWorkflow(
			{ name: 'WF One', nodes: [], connections: {} },
			project,
		);
		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir: sourceDir },
		);

		const legacyFolder = await createFolder(project, { name: 'Legacy' });
		const archivedWorkflow = await createWorkflow(
			{
				name: 'Workflow A',
				nodes: [],
				connections: {},
				parentFolder: legacyFolder,
				isArchived: true,
			},
			project,
		);

		const result = await service.importPackageFromDirectory(
			{ user: owner, ...importPolicy, overwriteDeletionPolicy: 'archive' },
			{ sourceDir },
		);

		expect(result.removedWorkflows).toEqual([]);
		expect(result.removedFolders).toEqual([]);
		expect(
			(await Container.get(WorkflowRepository).findOneBy({ id: archivedWorkflow.id }))?.isArchived,
		).toBe(true);
		expect(await Container.get(FolderRepository).findOneBy({ id: legacyFolder.id })).not.toBeNull();
		expect(
			await Container.get(WorkflowRepository).findOneBy({ id: keptWorkflow.id }),
		).not.toBeNull();
	});

	it('round-trips a project with a nested folder hierarchy', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		const parentFolder = await createFolder(project, { name: 'Operations' });
		const childFolder = await createFolder(project, { name: 'Orders', parentFolder });
		const workflow = await createWorkflow(
			{ name: 'Process order', nodes: [], connections: {}, parentFolder: childFolder },
			project,
		);
		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir: sourceDir },
		);

		// The apply-time preflight reads the package with the inventory reader. A
		// workflow two folders deep sits at `folders/<a>/<b>/workflows/...`, so the
		// reader must accept that location instead of rejecting the whole apply.
		const reader = new DirectoryPackageReader(sourceDir, {
			maxUncompressedBytes: 1e9,
			maxEntryBytes: 1e9,
			maxEntries: 1e6,
			maxPathLength: 4096,
		});
		const inventory = await Container.get(PackageDirectoryInventoryReader).read(reader);
		expect(inventory.workflows).toHaveLength(1);
		expect(inventory.workflows[0].path).toMatch(
			/\/folders\/operations-[^/]+\/orders-[^/]+\/workflows\/process-order-[^/]+\/workflow\.json$/,
		);

		// Force the create path (fresh target).
		await testDb.truncate([
			'Folder',
			'WorkflowEntity',
			'SharedWorkflow',
			'ProjectRelation',
			'Project',
		]);

		const result = await service.importPackageFromDirectory(
			{ user: owner, ...importPolicy },
			{ sourceDir },
		);

		expect(result.projects).toHaveLength(1);
		expect(result.workflows.map((w) => w.name)).toEqual(['Process order']);

		const importedParent = await Container.get(FolderRepository).findOneBy({ id: parentFolder.id });
		const importedChild = await Container.get(FolderRepository).findOneBy({ id: childFolder.id });
		expect(importedParent?.parentFolderId).toBeNull();
		expect(importedChild?.parentFolderId).toBe(parentFolder.id);

		const importedWorkflow = await Container.get(WorkflowRepository).findOne({
			where: { id: workflow.id },
			relations: { parentFolder: true },
		});
		expect(importedWorkflow?.parentFolder?.id).toBe(childFolder.id);
	});

	it('does not emit the user package-import event', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		await createWorkflow({ name: 'WF One', nodes: [], connections: {} }, project);
		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir: sourceDir },
		);
		await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'ProjectRelation', 'Project']);

		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

		await service.importPackageFromDirectory({ user: owner, ...importPolicy }, { sourceDir });

		expect(emitSpy).not.toHaveBeenCalledWith('n8n-package-imported', expect.anything());
		emitSpy.mockRestore();
	});

	it('rejects a working copy that exceeds the package-wide entry limit', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		await createWorkflow({ name: 'WF One', nodes: [], connections: {} }, project);
		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir: sourceDir },
		);
		await testDb.truncate(['WorkflowEntity', 'SharedWorkflow', 'ProjectRelation', 'Project']);

		const config = Container.get(PackageImportConfig);
		const originalMaxEntries = config.maxEntries;
		config.maxEntries = 1;
		try {
			await expect(
				service.importPackageFromDirectory({ user: owner, ...importPolicy }, { sourceDir }),
			).rejects.toThrow('too many entries');
		} finally {
			config.maxEntries = originalMaxEntries;
		}
	});

	it('rejects directory packages that do not contain projects', async () => {
		const project = await createTeamProject('Alpha Project', owner);
		const workflow = await createWorkflow({ name: 'WF One', nodes: [], connections: {} }, project);
		await service.exportPackageToDirectory(
			{ user: owner, workflowIds: [workflow.id] },
			{ targetDir: sourceDir },
		);

		await expect(
			service.importPackageFromDirectory({ user: owner, ...importPolicy }, { sourceDir }),
		).rejects.toThrow('Directory packages must contain projects');
	});

	it('is a no-op for a working copy with no projects', async () => {
		await service.exportPackageToDirectory(
			{ user: owner, projectIds: [] },
			{ targetDir: sourceDir },
		);

		const result = await service.importPackageFromDirectory(
			{ user: owner, ...importPolicy },
			{ sourceDir },
		);

		expect(result.projects).toHaveLength(0);
		expect(result.workflows).toHaveLength(0);
	});
});
