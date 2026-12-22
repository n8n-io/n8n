import { LicenseState } from '@n8n/backend-common';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	CredentialsRepository,
	FolderRepository,
	ProjectRepository,
	WorkflowHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import type { User } from '@n8n/db';
import { Container } from '@n8n/di';
import { Credentials } from 'n8n-core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import {
	BadRequestError,
	ConflictError,
	ForbiddenError,
	UnprocessableRequestError,
} from '@n8n/errors';
import { saveCredential } from '@test-integration/db/credentials';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember, createOwner } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';
import { initNodeTypes } from '@test-integration/utils';

import { N8nPackagesService } from '../n8n-packages.service';
import { OverwriteDeletionPolicy } from '../n8n-packages.types';
import type { ImportSelection, ImportSelectionRequest } from '../n8n-packages.types';
import {
	buildEntityPackageDirectory,
	credentialRequirementsFromWorkflows,
	githubCredentialPayload,
	serializedCredential,
	serializedFolder,
	serializedProject,
	serializedWorkflow,
	serializedWorkflowWithCredential,
	subWorkflowRefOf,
	WIRE_VERSION_ID,
	workflowRequirementsFromWorkflows,
	type EntityPackageOptions,
} from './fixtures/package-fixtures';
import { executeWorkflowNode } from './utils/test-builders';

const licenseMocker = new LicenseMocker();

// Mock the active workflow manager to avoid starting triggers during publication.
mockInstance(ActiveWorkflowManager);

/** Trigger node, needed so a workflow can be published. */
function scheduleTriggerNode() {
	return {
		id: 'schedule-trigger',
		name: 'Schedule Trigger',
		type: 'n8n-nodes-base.scheduleTrigger',
		typeVersion: 1,
		position: [0, 0] as [number, number],
		parameters: {},
	};
}

async function findProject(id: string) {
	return await Container.get(ProjectRepository).findOne({ where: { id } });
}

async function findWorkflow(id: string) {
	return await Container.get(WorkflowRepository).findOne({
		where: { id },
		relations: { parentFolder: true },
	});
}

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	await initNodeTypes();
	licenseMocker.mockLicenseState(Container.get(LicenseState));
	licenseMocker.setDefaults({
		features: ['feat:projectRole:admin', 'feat:folders'],
		quotas: { 'quota:maxTeamProjects': 100 },
	});
});

afterAll(async () => {
	await testDb.terminate();
});

describe('importPackageSelectionFromDirectory', () => {
	let owner: User;
	let createdDirs: string[];

	beforeEach(async () => {
		await testDb.truncate([
			'Folder',
			'Project',
			'ProjectRelation',
			'SharedWorkflow',
			'WorkflowEntity',
			'WorkflowHistory',
		]);
		licenseMocker.reset();
		owner = await createOwner();
		createdDirs = [];
	});

	afterEach(async () => {
		await Promise.all(
			createdDirs.map(async (dir) => await rm(dir, { recursive: true, force: true })),
		);
	});

	async function packageDir(options: EntityPackageOptions): Promise<string> {
		const dir = await mkdtemp(path.join(tmpdir(), 'n8n-import-selection-'));
		createdDirs.push(dir);
		await buildEntityPackageDirectory(dir, options);
		return dir;
	}

	async function importSelection(
		sourceDir: string,
		selection: ImportSelection,
		overrides?: Partial<ImportSelectionRequest>,
	) {
		return await Container.get(N8nPackagesService).importPackageSelectionFromDirectory(
			{ user: owner, publicApi: false, ...overrides },
			{ sourceDir },
			selection,
		);
	}

	const twoWorkflowPackage: EntityPackageOptions = {
		projects: [{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) }],
		workflows: [
			{
				target: 'projects/p1/workflows/wfa',
				workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
			},
			{
				target: 'projects/p1/workflows/wfb',
				workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
			},
		],
	};

	it('imports only the selected workflows, leaving the rest of the package out', async () => {
		const result = await importSelection(await packageDir(twoWorkflowPackage), {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFA'],
		});

		expect(result.workflows).toHaveLength(1);
		expect(result.workflows[0]).toMatchObject({ sourceWorkflowId: 'WFA', status: 'created' });
		// The default ID policy preserves source IDs in the destination.
		expect(await findWorkflow('WFA')).not.toBeNull();
		expect(await findWorkflow('WFB')).toBeNull();
		expect(await findProject('P1')).not.toBeNull();
	});

	it('creates only the folders above a selected workflow, not the other folders of the package', async () => {
		const dir = await packageDir({
			projects: [{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) }],
			folders: [
				{ target: 'projects/p1/folders/ops', folder: serializedFolder({ id: 'OPS', name: 'ops' }) },
				{
					target: 'projects/p1/folders/ops/orders',
					folder: serializedFolder({ id: 'ORD', name: 'orders', parentFolderId: 'OPS' }),
				},
				{
					target: 'projects/p1/folders/archive',
					folder: serializedFolder({ id: 'ARC', name: 'archive' }),
				},
			],
			workflows: [
				{
					target: 'projects/p1/folders/ops/orders/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
				},
				{
					target: 'projects/p1/folders/archive/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
				},
			],
		});

		await importSelection(dir, { selectedProjectId: 'P1', selectedWorkflowIds: ['WFA'] });

		const folders = Container.get(FolderRepository);
		expect((await findWorkflow('WFA'))?.parentFolder?.id).toBe('ORD');
		expect((await folders.findOneBy({ id: 'ORD' }))?.parentFolderId).toBe('OPS');
		expect(await folders.findOneBy({ id: 'ARC' })).toBeNull();
	});

	it('needs the folders license only when the selection creates a folder, not to reuse one', async () => {
		licenseMocker.disable('feat:folders');
		const dir = await packageDir({
			projects: [{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) }],
			folders: [
				{ target: 'projects/p1/folders/ops', folder: serializedFolder({ id: 'OPS', name: 'ops' }) },
			],
			workflows: [
				{
					target: 'projects/p1/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
				},
				{
					target: 'projects/p1/folders/ops/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
				},
			],
		});

		await importSelection(dir, { selectedProjectId: 'P1', selectedWorkflowIds: ['WFA'] });
		expect(await findWorkflow('WFA')).not.toBeNull();

		await expect(
			importSelection(dir, { selectedProjectId: 'P1', selectedWorkflowIds: ['WFB'] }),
		).rejects.toBeInstanceOf(ForbiddenError);
		expect(await findWorkflow('WFB')).toBeNull();
		expect(await Container.get(FolderRepository).count()).toBe(0);

		// The folder exists from a time when the instance had the license.
		licenseMocker.enable('feat:folders');
		await importSelection(dir, { selectedProjectId: 'P1', selectedWorkflowIds: ['WFB'] });
		licenseMocker.disable('feat:folders');

		const reimport = await importSelection(dir, {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFB'],
		});
		expect(reimport.workflows).toEqual([
			expect.objectContaining({ sourceWorkflowId: 'WFB', status: 'updated' }),
		]);
		expect((await findWorkflow('WFB'))?.parentFolder?.id).toBe('OPS');
	});

	it('is additive: a re-import touches only the selection, never pre-existing target workflows', async () => {
		await importSelection(await packageDir(twoWorkflowPackage), {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFA'],
		});
		const project = await Container.get(ProjectRepository).findOneOrFail({ where: { id: 'P1' } });
		const keeper = await createWorkflow({ name: 'Keeper' }, project);

		const renamedDir = await packageDir({
			projects: [{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) }],
			workflows: [
				{
					target: 'projects/p1/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa renamed' }),
				},
			],
		});
		const result = await importSelection(renamedDir, {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFA'],
		});

		expect(result.workflows[0]).toMatchObject({ sourceWorkflowId: 'WFA', status: 'updated' });
		expect((await findWorkflow('WFA'))?.name).toBe('wfa renamed');
		expect(result.removedWorkflows).toEqual([]);
		const survivor = await findWorkflow(keeper.id);
		expect(survivor?.isArchived).toBe(false);
		expect(survivor?.name).toBe('Keeper');
	});

	it('confines the import to the selected project, never touching another package project', async () => {
		const bystander = await createTeamProject('Bystander', owner);
		const untouched = await createWorkflow({ name: 'Untouched' }, bystander);

		const sourceDir = await packageDir({
			projects: [
				{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) },
				{ target: 'projects/p2', project: serializedProject({ id: 'P2', name: 'p2' }) },
			],
			workflows: [
				{
					target: 'projects/p1/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
				},
				{
					target: 'projects/p2/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
				},
			],
		});

		const result = await importSelection(sourceDir, {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFA'],
		});

		expect(result.projects.map((p) => p.localId)).toEqual(['P1']);
		expect(await findProject('P1')).not.toBeNull();
		expect(await findProject('P2')).toBeNull();
		expect(await findWorkflow('WFB')).toBeNull();
		expect((await findWorkflow(untouched.id))?.isArchived).toBe(false);
	});

	it('drops selected ids that belong to another project', async () => {
		const sourceDir = await packageDir({
			projects: [
				{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) },
				{ target: 'projects/p2', project: serializedProject({ id: 'P2', name: 'p2' }) },
			],
			workflows: [
				{
					target: 'projects/p1/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
				},
				{
					target: 'projects/p2/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
				},
			],
		});

		const result = await importSelection(sourceDir, {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFA', 'WFB'],
		});

		expect(result.workflows.map((w) => w.sourceWorkflowId)).toEqual(['WFA']);
		expect(await findWorkflow('WFB')).toBeNull();
		expect(await findProject('P2')).toBeNull();
	});

	it('rejects a selected project the package does not contain, writing nothing', async () => {
		await expect(
			importSelection(await packageDir(twoWorkflowPackage), {
				selectedProjectId: 'MISSING',
				selectedWorkflowIds: ['WFA'],
			}),
		).rejects.toBeInstanceOf(BadRequestError);

		expect(await findProject('P1')).toBeNull();
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});

	it('rejects a non-project (workflow) directory package, like a whole-scope directory import', async () => {
		const workflowPackageDir = await packageDir({
			workflows: [
				{ target: 'workflows/wfa', workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }) },
			],
		});

		await expect(
			importSelection(workflowPackageDir, {
				selectedProjectId: 'P1',
				selectedWorkflowIds: ['WFA'],
			}),
		).rejects.toThrow('Directory packages must contain projects');
	});

	it('is a no-op for an empty working copy, like a whole-scope directory import', async () => {
		const emptyDir = await packageDir({});

		const result = await importSelection(emptyDir, {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFA'],
		});

		expect(result.projects).toHaveLength(0);
		expect(result.workflows).toHaveLength(0);
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});

	it('honours an overridden conflictPolicy', async () => {
		await importSelection(await packageDir(twoWorkflowPackage), {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFA'],
		});

		const renamedDir = await packageDir({
			projects: [{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) }],
			workflows: [
				{
					target: 'projects/p1/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa renamed' }),
				},
			],
		});

		const result = await importSelection(
			renamedDir,
			{ selectedProjectId: 'P1', selectedWorkflowIds: ['WFA'] },
			{ conflictPolicy: 'skip' },
		);

		expect(result.workflows[0]).toMatchObject({ sourceWorkflowId: 'WFA', status: 'skipped' });
		expect((await findWorkflow('WFA'))?.name).toBe('wfa');
	});

	it('fails a conflicting re-import under conflictPolicy=fail, changing nothing', async () => {
		await importSelection(await packageDir(twoWorkflowPackage), {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['WFA'],
		});

		const renamedDir = await packageDir({
			projects: [{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) }],
			workflows: [
				{
					target: 'projects/p1/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa renamed' }),
				},
			],
		});

		await expect(
			importSelection(
				renamedDir,
				{ selectedProjectId: 'P1', selectedWorkflowIds: ['WFA'] },
				{ conflictPolicy: 'fail' },
			),
		).rejects.toMatchObject({
			constructor: ConflictError,
			meta: {
				issues: [{ type: 'workflow-conflict', sourceWorkflowId: 'WFA', existingWorkflowId: 'WFA' }],
			},
		});

		// The existing workflow is untouched: the blocked import writes nothing.
		expect((await findWorkflow('WFA'))?.name).toBe('wfa');
	});

	it('imports an out-of-subset sub-workflow reference broken-but-preserved, soft-failing its publish', async () => {
		const parent = serializedWorkflow({
			id: 'CHEDDAR',
			name: 'Parent',
			publishedVersionId: WIRE_VERSION_ID,
			nodes: [scheduleTriggerNode(), executeWorkflowNode('BRIE')],
		});
		const sub = serializedWorkflow({
			id: 'BRIE',
			name: 'Sub-workflow',
			publishedVersionId: WIRE_VERSION_ID,
			nodes: [scheduleTriggerNode()],
		});
		const sourceDir = await packageDir({
			projects: [{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) }],
			workflows: [
				{ target: 'projects/p1/workflows/cheddar', workflow: parent },
				{ target: 'projects/p1/workflows/brie', workflow: sub },
			],
			manifestExtras: {
				requirements: { workflows: workflowRequirementsFromWorkflows([parent, sub]) },
			},
		});

		const result = await importSelection(sourceDir, {
			selectedProjectId: 'P1',
			selectedWorkflowIds: ['CHEDDAR'],
		});

		const parentSummary = result.workflows.find((w) => w.sourceWorkflowId === 'CHEDDAR');
		expect(parentSummary?.status).toBe('created');
		const importedParent = await findWorkflow(parentSummary!.localId);
		expect(subWorkflowRefOf(importedParent!)).toBe('BRIE');
		expect(await findWorkflow('BRIE')).toBeNull();
		expect(parentSummary?.publishing.state).toBe('failed');
		expect(parentSummary?.publishing.error).toMatch(/BRIE.*not published/);
	});

	it('imports the selected subset from a real exported directory', async () => {
		const sourceDir = await mkdtemp(path.join(tmpdir(), 'n8n-export-selection-'));
		createdDirs.push(sourceDir);

		const project = await createTeamProject('Alpha Project', owner);
		const wfOne = await createWorkflow({ name: 'WF One', nodes: [], connections: {} }, project);
		const wfTwo = await createWorkflow({ name: 'WF Two', nodes: [], connections: {} }, project);
		await Container.get(N8nPackagesService).exportPackageToDirectory(
			{ user: owner, projectIds: [project.id] },
			{ targetDir: sourceDir },
		);

		// Clear the workflows so the re-import must recreate exactly the selected subset.
		await testDb.truncate(['WorkflowEntity', 'SharedWorkflow']);

		const result = await importSelection(sourceDir, {
			selectedProjectId: project.id,
			selectedWorkflowIds: [wfOne.id],
		});

		expect(result.workflows.map((w) => w.sourceWorkflowId)).toEqual([wfOne.id]);
		expect(await findWorkflow(wfOne.id)).not.toBeNull();
		expect(await findWorkflow(wfTwo.id)).toBeNull();
	});

	describe('explicit deletes', () => {
		it('rejects a selected create before creating the project or workflows', async () => {
			await expect(
				importSelection(await packageDir(twoWorkflowPackage), {
					selectedProjectId: 'P1',
					selectedWorkflowIds: ['WFA', 'WFB'],
					deletedWorkflowIds: ['WFA'],
				}),
			).rejects.toMatchObject({
				constructor: ConflictError,
				meta: {
					issues: [
						{
							type: 'workflow-removal-conflict',
							sourceWorkflowId: 'WFA',
							workflowId: 'WFA',
							projectId: 'P1',
						},
					],
				},
			});

			expect(await findProject('P1')).toBeNull();
			expect(await findWorkflow('WFA')).toBeNull();
			expect(await findWorkflow('WFB')).toBeNull();
		});

		it.each([
			{ isArchived: false, conflictPolicy: 'new-version', idPolicy: 'source' },
			{ isArchived: true, conflictPolicy: 'new-version', idPolicy: 'source' },
			{ isArchived: false, conflictPolicy: 'skip', idPolicy: 'source' },
		] as const)(
			'rejects an overlap with archived=$isArchived, conflict=$conflictPolicy, ids=$idPolicy',
			async ({ isArchived, conflictPolicy, idPolicy }) => {
				const sourceDir = await packageDir(twoWorkflowPackage);
				const seeded = await importSelection(
					sourceDir,
					{ selectedProjectId: 'P1', selectedWorkflowIds: ['WFA'] },
					{ idPolicy },
				);
				const workflowId = seeded.workflows[0].localId;
				await Container.get(WorkflowRepository).update(workflowId, { isArchived });
				const before = await findWorkflow(workflowId);
				const historyBefore = await Container.get(WorkflowHistoryRepository).countBy({
					workflowId,
				});
				const projectBefore = await findProject('P1');

				await expect(
					importSelection(
						sourceDir,
						{
							selectedProjectId: 'P1',
							selectedWorkflowIds: ['WFA', 'WFB'],
							deletedWorkflowIds: [workflowId],
						},
						{ conflictPolicy },
					),
				).rejects.toMatchObject({
					constructor: ConflictError,
					meta: {
						issues: [
							{
								type: 'workflow-removal-conflict',
								sourceWorkflowId: 'WFA',
								workflowId,
								projectId: 'P1',
							},
						],
					},
				});

				expect(await findWorkflow(workflowId)).toEqual(before);
				expect(await Container.get(WorkflowHistoryRepository).countBy({ workflowId })).toBe(
					historyBefore,
				);
				expect(await findWorkflow('WFB')).toBeNull();
				expect(await findProject('P1')).toEqual(projectBefore);
			},
		);

		it('allows deletion of a workflow that is only referenced by the selection', async () => {
			await seedBothWorkflows();
			const parent = serializedWorkflow({
				id: 'WFA',
				name: 'Parent',
				nodes: [executeWorkflowNode('WFB')],
			});
			const sub = serializedWorkflow({ id: 'WFB', name: 'Sub' });
			const sourceDir = await packageDir({
				projects: twoWorkflowPackage.projects,
				workflows: [{ target: 'projects/p1/workflows/wfa', workflow: parent }],
				manifestExtras: {
					requirements: { workflows: workflowRequirementsFromWorkflows([parent, sub]) },
				},
			});

			const result = await importSelection(sourceDir, {
				selectedProjectId: 'P1',
				selectedWorkflowIds: ['WFA'],
				deletedWorkflowIds: ['WFB'],
			});

			expect(result.workflows).toEqual([
				expect.objectContaining({ sourceWorkflowId: 'WFA', status: 'updated' }),
			]);
			expect(result.removedWorkflows).toEqual([
				expect.objectContaining({ workflowId: 'WFB', deletion: 'archived' }),
			]);
			expect((await findWorkflow('WFB'))?.isArchived).toBe(true);
			expect(subWorkflowRefOf((await findWorkflow('WFA'))!)).toBe('WFB');
		});

		async function seedBothWorkflows() {
			await importSelection(await packageDir(twoWorkflowPackage), {
				selectedProjectId: 'P1',
				selectedWorkflowIds: ['WFA', 'WFB'],
			});
		}

		it('archives a workflow named for deletion by default, even under the additive merge profile', async () => {
			await seedBothWorkflows();
			expect((await findWorkflow('WFB'))?.isArchived).toBe(false);

			const result = await importSelection(await packageDir(twoWorkflowPackage), {
				selectedProjectId: 'P1',
				selectedWorkflowIds: ['WFA'],
				deletedWorkflowIds: ['WFB'],
			});

			expect(result.removedWorkflows).toEqual([
				{
					workflowId: 'WFB',
					name: 'wfb',
					projectId: 'P1',
					parentFolderId: null,
					deletion: 'archived',
				},
			]);
			expect((await findWorkflow('WFB'))?.isArchived).toBe(true);
			expect((await findWorkflow('WFA'))?.isArchived).toBe(false);
		});

		it('hard-deletes a workflow named for deletion when overwriteDeletionPolicy is hard-delete', async () => {
			await seedBothWorkflows();
			expect((await findWorkflow('WFB'))?.isArchived).toBe(false);

			const result = await importSelection(
				await packageDir(twoWorkflowPackage),
				{
					selectedProjectId: 'P1',
					selectedWorkflowIds: ['WFA'],
					deletedWorkflowIds: ['WFB'],
				},
				{ overwriteDeletionPolicy: OverwriteDeletionPolicy.HardDelete },
			);

			expect(result.removedWorkflows).toEqual([
				{
					workflowId: 'WFB',
					name: 'wfb',
					projectId: 'P1',
					parentFolderId: null,
					deletion: 'deleted',
				},
			]);
			expect(await findWorkflow('WFB')).toBeNull();
			expect((await findWorkflow('WFA'))?.isArchived).toBe(false);
		});

		it('hard-deletes an already-archived workflow when overwriteDeletionPolicy is hard-delete', async () => {
			await seedBothWorkflows();
			await Container.get(WorkflowRepository).update('WFB', { isArchived: true });

			const result = await importSelection(
				await packageDir(twoWorkflowPackage),
				{
					selectedProjectId: 'P1',
					selectedWorkflowIds: ['WFA'],
					deletedWorkflowIds: ['WFB'],
				},
				{ overwriteDeletionPolicy: OverwriteDeletionPolicy.HardDelete },
			);

			expect(result.removedWorkflows).toEqual([
				{
					workflowId: 'WFB',
					name: 'wfb',
					projectId: 'P1',
					parentFolderId: null,
					deletion: 'deleted',
				},
			]);
			expect(await findWorkflow('WFB')).toBeNull();
		});

		it('tolerates deleting an already-archived or absent workflow as a no-op', async () => {
			await seedBothWorkflows();

			await importSelection(await packageDir(twoWorkflowPackage), {
				selectedProjectId: 'P1',
				selectedWorkflowIds: ['WFA'],
				deletedWorkflowIds: ['WFB'],
			});
			expect((await findWorkflow('WFB'))?.isArchived).toBe(true);

			const result = await importSelection(await packageDir(twoWorkflowPackage), {
				selectedProjectId: 'P1',
				selectedWorkflowIds: ['WFA'],
				deletedWorkflowIds: ['WFB', 'GHOST'],
			});

			expect(result.removedWorkflows).toEqual([]);
			expect((await findWorkflow('WFB'))?.isArchived).toBe(true);
		});

		it('confines deletes to the scoped project, never removing a bystander project workflow', async () => {
			await seedBothWorkflows();
			const bystander = await createTeamProject('Bystander', owner);
			const outsider = await createWorkflow({ name: 'Outsider' }, bystander);

			const result = await importSelection(await packageDir(twoWorkflowPackage), {
				selectedProjectId: 'P1',
				selectedWorkflowIds: ['WFA'],
				deletedWorkflowIds: [outsider.id],
			});

			expect(result.removedWorkflows).toEqual([]);
			expect((await findWorkflow(outsider.id))?.isArchived).toBe(false);
		});

		it('rejects an explicit delete the caller may not perform, writing nothing', async () => {
			const projectRepository = Container.get(ProjectRepository);
			await projectRepository.save(
				projectRepository.create({ id: 'P1', name: 'p1', type: 'team' }),
			);
			const project = await projectRepository.findOneOrFail({ where: { id: 'P1' } });
			const protectedWorkflow = await createWorkflow({ name: 'Protected' }, project);

			// Grant import permissions without workflow:delete to test the project permission check.
			const member = await createMember();
			const importOnlyRole = await createCustomRoleWithScopeSlugs(
				[
					'project:read',
					'project:list',
					'project:update',
					'workflow:create',
					'workflow:read',
					'workflow:update',
					'workflow:import',
					'workflow:list',
					'workflow:publish',
					'folder:create',
					'folder:read',
					'folder:update',
					'folder:list',
					'credential:read',
					'credential:list',
				],
				{ roleType: 'project' },
			);
			await linkUserToProject(member, project, importOnlyRole.slug);

			const sourceDir = await packageDir({
				projects: [{ target: 'projects/p1', project: serializedProject({ id: 'P1', name: 'p1' }) }],
				workflows: [
					{
						target: 'projects/p1/workflows/wfa',
						workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
					},
				],
			});

			let caught: unknown;
			try {
				await importSelection(
					sourceDir,
					{
						selectedProjectId: 'P1',
						selectedWorkflowIds: ['WFA'],
						deletedWorkflowIds: [protectedWorkflow.id],
					},
					{ user: member },
				);
			} catch (error) {
				caught = error;
			}

			expect(caught).toBeInstanceOf(UnprocessableRequestError);
			expect((caught as UnprocessableRequestError).meta?.issues).toContainEqual({
				type: 'workflow-removal-forbidden',
				workflowId: protectedWorkflow.id,
				name: 'Protected',
				projectId: 'P1',
			});

			expect(await findWorkflow('WFA')).toBeNull();
			expect((await findWorkflow(protectedWorkflow.id))?.isArchived).toBe(false);
		});
	});
});

describe('importPackageSelectionFromDirectory with selected credentials', () => {
	let owner: User;
	let createdDirs: string[];

	beforeEach(async () => {
		await testDb.truncate([
			'Folder',
			'Project',
			'ProjectRelation',
			'SharedCredentials',
			'CredentialsEntity',
			'SharedWorkflow',
			'WorkflowEntity',
			'WorkflowHistory',
		]);
		licenseMocker.reset();
		owner = await createOwner();
		createdDirs = [];
	});

	afterEach(async () => {
		await Promise.all(
			createdDirs.map(async (dir) => await rm(dir, { recursive: true, force: true })),
		);
	});

	/** A package whose project folder holds the credential, as Promote writes it. */
	async function importCredentials(
		projectId: string,
		credentials: Array<{
			id: string;
			name: string;
			target?: string;
			data?: Record<string, string>;
			dataIsComplete?: boolean;
			description?: string;
		}>,
		selectedCredentialIds: string[],
		{ withoutFileIds = [], user = owner }: { withoutFileIds?: string[]; user?: User } = {},
	) {
		const dir = await mkdtemp(path.join(tmpdir(), 'n8n-import-selection-'));
		createdDirs.push(dir);
		await buildEntityPackageDirectory(dir, {
			projects: [
				{ target: 'projects/p1', project: serializedProject({ id: projectId, name: 'p1' }) },
			],
			credentials: credentials.map(({ id, name, target, ...payload }) => ({
				target: target ?? `projects/p1/credentials/credential-${id}`,
				credential: serializedCredential({ id, name, ...payload }),
			})),
		});
		// The manifest still lists the credential, but its folder is gone.
		for (const id of withoutFileIds) {
			await rm(path.join(dir, `projects/p1/credentials/credential-${id}`), {
				recursive: true,
				force: true,
			});
		}
		return await Container.get(N8nPackagesService).importPackageSelectionFromDirectory(
			{ user, publicApi: false },
			{ sourceDir: dir },
			{ selectedProjectId: projectId, selectedWorkflowIds: [], selectedCredentialIds },
		);
	}

	it('requires update access for a directory import outside Apply', async () => {
		const project = await createTeamProject('Alpha', owner);
		const member = await createMember();
		const role = await createCustomRoleWithScopeSlugs(
			['project:read', 'project:update', 'promotions:apply', 'credential:read'],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, project, role.slug);
		const credential = await saveCredential(githubCredentialPayload({ name: 'GitHub' }), {
			project,
			role: 'credential:owner',
		});

		await expect(
			importCredentials(project.id, [{ id: credential.id, name: 'New name' }], [credential.id], {
				user: member,
			}),
		).rejects.toMatchObject({
			meta: { issues: [{ type: 'credential-update-forbidden', targetId: credential.id }] },
		});
		const stored = await Container.get(CredentialsRepository).findOneByOrFail({
			id: credential.id,
		});
		expect(stored.name).toBe('GitHub');
	});

	it('blocks a missing credential and creates nothing', async () => {
		const project = await createTeamProject('Alpha', owner);

		await expect(
			importCredentials(
				project.id,
				[{ id: 'CRED1', name: 'GitHub', data: { server: '={{ $vars.GITHUB_URL }}' } }],
				['CRED1'],
			),
		).rejects.toThrow('Import blocked');
		expect(await Container.get(CredentialsRepository).findOneBy({ id: 'CRED1' })).toBeNull();
	});

	it('updates the name and the expressions of a credential and keeps its secrets', async () => {
		const project = await createTeamProject('Alpha', owner);
		const existing = await saveCredential(
			githubCredentialPayload({
				name: 'Old name',
				data: { accessToken: 'stored-secret', server: 'https://api.github.com' },
			}),
			{ project, role: 'credential:owner' },
		);

		const result = await importCredentials(
			project.id,
			[
				{
					id: existing.id,
					name: 'New name',
					data: { server: '={{ $vars.GITHUB_URL }}' },
				},
			],
			[existing.id],
		);

		expect(result.credentials.updated).toEqual([existing.id]);
		const row = await Container.get(CredentialsRepository).findOneByOrFail({ id: existing.id });
		expect(row.name).toBe('New name');
		const data = await new Credentials(
			{ id: row.id, name: row.name },
			row.type,
			row.data,
		).getData();
		expect(data).toEqual({ accessToken: 'stored-secret', server: '={{ $vars.GITHUB_URL }}' });
	});

	it('leaves a credential of another project as it is', async () => {
		const project = await createTeamProject('Alpha', owner);
		const other = await createTeamProject('Other', owner);
		const foreign = await saveCredential(githubCredentialPayload({ name: 'Other name' }), {
			project: other,
			role: 'credential:owner',
		});

		const result = await importCredentials(
			project.id,
			[{ id: foreign.id, name: 'New name' }],
			[foreign.id],
		);

		expect(result.credentials).toMatchObject({ stubbed: [], updated: [] });
		const stored = await Container.get(CredentialsRepository).findOneByOrFail({ id: foreign.id });
		expect(stored.name).toBe('Other name');
	});

	it('rejects a credential that the package keeps outside the project folder', async () => {
		const project = await createTeamProject('Alpha', owner);

		await expect(
			importCredentials(
				project.id,
				[{ id: 'CRED1', name: 'GitHub', target: 'credentials/credential-CRED1' }],
				['CRED1'],
			),
		).rejects.toThrow(BadRequestError);
		expect(await Container.get(CredentialsRepository).findOneBy({ id: 'CRED1' })).toBeNull();
	});

	it('reports a missing credential once when a selected workflow also requires it', async () => {
		const project = await createTeamProject('Alpha', owner);
		const workflow = serializedWorkflowWithCredential({
			id: 'WFA',
			name: 'wfa',
			credentialId: 'CRED1',
			credentialName: 'GitHub',
		});
		const dir = await mkdtemp(path.join(tmpdir(), 'n8n-import-selection-'));
		createdDirs.push(dir);
		await buildEntityPackageDirectory(dir, {
			projects: [
				{ target: 'projects/p1', project: serializedProject({ id: project.id, name: 'p1' }) },
			],
			workflows: [{ target: 'projects/p1/workflows/wfa', workflow }],
			credentials: [
				{
					target: 'projects/p1/credentials/credential-CRED1',
					credential: serializedCredential({ id: 'CRED1', name: 'GitHub' }),
				},
			],
			manifestExtras: {
				requirements: { credentials: credentialRequirementsFromWorkflows([workflow]) },
			},
		});

		let caught: unknown;
		try {
			await Container.get(N8nPackagesService).importPackageSelectionFromDirectory(
				{ user: owner, publicApi: false },
				{ sourceDir: dir },
				{
					selectedProjectId: project.id,
					selectedWorkflowIds: ['WFA'],
					selectedCredentialIds: ['CRED1'],
				},
			);
		} catch (error) {
			caught = error;
		}

		expect(caught).toBeInstanceOf(UnprocessableRequestError);
		const issues = (caught as UnprocessableRequestError).meta?.issues as Array<{
			type: string;
			sourceId?: string;
			usedBy?: Array<{ id: string }>;
		}>;
		const credentialIssues = issues.filter(
			({ type, sourceId }) => type === 'credential-unresolved' && sourceId === 'CRED1',
		);
		expect(credentialIssues).toHaveLength(1);
		expect(credentialIssues[0].usedBy).toEqual([expect.objectContaining({ id: 'WFA' })]);
		expect(await Container.get(CredentialsRepository).findOneBy({ id: 'CRED1' })).toBeNull();
	});

	it('rejects a selected credential whose file the package lacks', async () => {
		const project = await createTeamProject('Alpha', owner);

		await expect(
			importCredentials(project.id, [{ id: 'CRED1', name: 'GitHub' }], ['CRED1'], {
				withoutFileIds: ['CRED1'],
			}),
		).rejects.toThrow('Package manifest references a missing credential file');
	});
});
