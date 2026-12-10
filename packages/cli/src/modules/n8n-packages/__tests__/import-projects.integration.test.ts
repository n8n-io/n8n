import { LicenseState } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	FolderRepository,
	ProjectRelationRepository,
	ProjectRepository,
	SharedWorkflowRepository,
	TagRepository,
	VariablesRepository,
	WorkflowRepository,
	WorkflowTagMappingRepository,
} from '@n8n/db';
import type { OperationContext, Project, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import { pickVariableForProject } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { ConflictError, ForbiddenError, UnprocessableRequestError } from '@n8n/errors';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import { createFolder } from '@test-integration/db/folders';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createTag } from '@test-integration/db/tags';
import { createMember, createOwner } from '@test-integration/db/users';
import { createProjectVariable, createVariable } from '@test-integration/db/variables';
import { LicenseMocker } from '@test-integration/license';
import { initNodeTypes } from '@test-integration/utils';

import { TarPackageReader } from '../io/tar/tar-package-reader';
import { PackageImportConfig } from '../n8n-packages.config';
import { N8nPackagesService } from '../n8n-packages.service';
import type { PackageVariableRequirement } from '../spec/requirements.schema';
import { importPackageRequest } from './fixtures/import-request';
import type {
	ImportPackageRequest,
	OverwriteDeletionPolicy,
	ProjectConflictPolicy,
} from '../n8n-packages.types';
import {
	buildEntityPackageBuffer,
	credentialRequirementsFromWorkflows,
	type PackageVariableEntry,
	serializedFolder,
	serializedProject,
	serializedWorkflow,
	serializedWorkflowWithCredential,
	serializedWorkflowWithSubWorkflow,
	subWorkflowRefOf,
	workflowRequirementsFromWorkflows,
} from './fixtures/package-fixtures';
import { streamToBuffer } from './utils/tar-support';

async function importProjects(
	user: User,
	packageBuffer: Buffer,
	apiKeyScopes?: string[],
	overrides?: Partial<ImportPackageRequest>,
) {
	return await Container.get(N8nPackagesService).importPackage(
		importPackageRequest({
			user,
			packageBuffer,
			apiKeyScopes,
			conflictPolicy: 'new-version',
			...overrides,
		}),
	);
}

const licenseMocker = new LicenseMocker();

// Publishing tests exercise the real publish path; mock the trigger infra it touches.
mockInstance(ActiveWorkflowManager);

async function findProject(id: string) {
	return await Container.get(ProjectRepository).findOne({ where: { id } });
}

async function findFolder(id: string) {
	return await Container.get(FolderRepository).findOne({
		where: { id },
		relations: { homeProject: true },
	});
}

async function findWorkflow(id: string) {
	return await Container.get(WorkflowRepository).findOne({
		where: { id },
		relations: { parentFolder: true },
	});
}

async function isAdminOf(projectId: string, userId: string): Promise<boolean> {
	const count = await Container.get(ProjectRelationRepository).count({
		where: { projectId, userId, role: { slug: 'project:admin' } },
	});
	return count > 0;
}

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	// Register node types so the plan-phase missing-node-type check can resolve
	// the node types used by the package fixtures.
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

beforeEach(async () => {
	await testDb.truncate([
		'WorkflowTagMapping',
		'TagEntity',
		'Folder',
		'Project',
		'ProjectRelation',
		'SharedWorkflow',
		'WorkflowEntity',
	]);
	licenseMocker.reset();
});

describe('project shell import', () => {
	let owner: User;

	beforeEach(async () => {
		owner = await createOwner();
	});

	it('creates a team project owned by the importer, reusing the source id', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
			],
		});

		const result = await importProjects(owner, packageBuffer);

		expect(result.projects).toEqual([
			{ sourceProjectId: 'P1', localId: 'P1', name: 'brie', status: 'created' },
		]);
		const project = await findProject('P1');
		expect(project?.name).toBe('brie');
		expect(project?.type).toBe('team');
		expect(await isAdminOf('P1', owner.id)).toBe(true);
	});

	it('creates multiple projects in one package', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
		});

		const result = await importProjects(owner, packageBuffer);

		expect(result.projects.map((p) => p.localId).sort()).toEqual(['P1', 'P2']);
		expect(await findProject('P1')).not.toBeNull();
		expect(await findProject('P2')).not.toBeNull();
	});

	it('creates two distinct projects that share a name but differ by id', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/brie-1', project: serializedProject({ id: 'P2', name: 'brie' }) },
			],
		});

		await importProjects(owner, packageBuffer);

		expect((await findProject('P1'))?.name).toBe('brie');
		expect((await findProject('P2'))?.name).toBe('brie');
	});

	it('matches an existing project by id on re-import and updates it in place', async () => {
		await importProjects(
			owner,
			await buildEntityPackageBuffer({
				projects: [
					{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				],
			}),
		);

		const result = await importProjects(
			owner,
			await buildEntityPackageBuffer({
				projects: [
					{
						target: 'projects/brie',
						project: serializedProject({ id: 'P1', name: 'brie renamed' }),
					},
				],
			}),
			undefined,
			{ projectConflictPolicy: 'overwrite' },
		);

		expect(result.projects).toEqual([
			{ sourceProjectId: 'P1', localId: 'P1', name: 'brie renamed', status: 'updated' },
		]);
		expect(await Container.get(ProjectRepository).count({ where: { type: 'team' } })).toBe(1);
		expect((await findProject('P1'))?.name).toBe('brie renamed');
	});

	describe('projectConflictPolicy', () => {
		/** A renamed P1 carrying a workflow, plus a second project that does not exist on the target. */
		const reimportPackage = async (extraProject = false) =>
			await buildEntityPackageBuffer({
				projects: [
					{
						target: 'projects/brie',
						project: serializedProject({
							id: 'P1',
							name: 'brie renamed',
							description: 'from package',
						}),
					},
					...(extraProject
						? [
								{
									target: 'projects/stilton',
									project: serializedProject({ id: 'P2', name: 'stilton' }),
								},
							]
						: []),
				],
				workflows: [
					{
						target: 'projects/brie/workflows/wf',
						workflow: serializedWorkflow({ id: 'WF', name: 'wf' }),
					},
				],
			});

		beforeEach(async () => {
			await importProjects(
				owner,
				await buildEntityPackageBuffer({
					projects: [
						{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
					],
				}),
			);
		});

		it('leaves the existing project details untouched under merge, still importing its contents', async () => {
			const result = await importProjects(owner, await reimportPackage(), ['workflow:import'], {
				projectConflictPolicy: 'merge',
			});

			expect(result.projects).toEqual([
				{ sourceProjectId: 'P1', localId: 'P1', name: 'brie', status: 'skipped' },
			]);
			const project = await findProject('P1');
			expect(project?.name).toBe('brie');
			expect(project?.description).toBeNull();
			expect(result.workflows[0]).toMatchObject({ projectId: 'P1', status: 'created' });
		});

		it('requires project:update under overwrite only when the package changes the project details', async () => {
			const overwrite = {
				projectConflictPolicy: 'overwrite',
				folderConflictPolicy: 'merge',
			} as const;

			await expect(
				importProjects(owner, await reimportPackage(), ['workflow:import'], overwrite),
			).rejects.toBeInstanceOf(ForbiddenError);
			expect((await findProject('P1'))?.name).toBe('brie');
			expect(await Container.get(WorkflowRepository).count()).toBe(0);

			await importProjects(
				owner,
				await reimportPackage(),
				['workflow:import', 'project:update'],
				overwrite,
			);
			expect((await findProject('P1'))?.name).toBe('brie renamed');

			const unchanged = await importProjects(
				owner,
				await reimportPackage(),
				['workflow:import'],
				overwrite,
			);
			expect(unchanged.projects).toEqual([
				expect.objectContaining({ sourceProjectId: 'P1', status: 'skipped' }),
			]);
		});

		it('refuses the whole package under fail, writing nothing for any project', async () => {
			const blocked = importProjects(owner, await reimportPackage(true), undefined, {
				projectConflictPolicy: 'fail',
			});

			await expect(blocked).rejects.toBeInstanceOf(ConflictError);
			// Only the conflict is reported: the refused project decides the import before any
			// project's contents are planned, so P2 is never created either.
			await expect(blocked).rejects.toMatchObject({
				meta: {
					issues: [
						{
							type: 'project-conflict',
							kind: 'fail-policy',
							sourceProjectId: 'P1',
							name: 'brie renamed',
						},
					],
				},
			});

			const project = await findProject('P1');
			expect(project?.name).toBe('brie');
			expect(project?.description).toBeNull();
			expect(await findProject('P2')).toBeNull();
			expect(await Container.get(WorkflowRepository).count()).toBe(0);
		});
	});

	describe('folderConflictPolicy: overwrite', () => {
		const projectPackage = async () =>
			await buildEntityPackageBuffer({
				projects: [
					{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				],
				folders: [
					{ target: 'projects/brie/folders/a', folder: serializedFolder({ id: 'FA', name: 'a' }) },
				],
				workflows: [
					{
						target: 'projects/brie/folders/a/workflows/wf',
						workflow: serializedWorkflow({ id: 'WF', name: 'wf' }),
					},
				],
			});

		let project: Project;
		let packagedWorkflowId: string;

		beforeEach(async () => {
			const first = await importProjects(owner, await projectPackage());
			project = await Container.get(ProjectRepository).findOneOrFail({ where: { id: 'P1' } });
			packagedWorkflowId = first.workflows[0].localId;
		});

		/** States the intent once, at project level; the folder policy inherits it. */
		const reconcile = async (
			projectConflictPolicy: ProjectConflictPolicy,
			overwriteDeletionPolicy: OverwriteDeletionPolicy = 'archive',
		) =>
			await importProjects(owner, await projectPackage(), undefined, {
				projectConflictPolicy,
				overwriteDeletionPolicy,
			});

		it('archives a root workflow the package does not contain, retaining the packaged one', async () => {
			const stale = await createWorkflow({ name: 'Stale' }, project);

			const result = await reconcile('overwrite');

			expect(result.removedWorkflows).toEqual([
				{
					workflowId: stale.id,
					name: 'Stale',
					projectId: 'P1',
					parentFolderId: null,
					deletion: 'archived',
				},
			]);
			expect((await findWorkflow(stale.id))?.isArchived).toBe(true);
			// The package's own workflow is matched by sourceWorkflowId, so it is retained.
			expect((await findWorkflow(packagedWorkflowId))?.isArchived).toBe(false);
		});

		it('retains a sub-workflow dependency the package references but does not carry', async () => {
			const sub = await createWorkflow({ name: 'Sub' }, project);

			const packageBuffer = await buildEntityPackageBuffer({
				projects: [
					{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				],
				folders: [
					{ target: 'projects/brie/folders/a', folder: serializedFolder({ id: 'FA', name: 'a' }) },
				],
				workflows: [
					{
						target: 'projects/brie/folders/a/workflows/wf',
						workflow: serializedWorkflow({ id: 'WF', name: 'wf' }),
					},
				],
				manifestExtras: {
					requirements: {
						workflows: [{ id: sub.id, name: 'Sub', usedBy: [{ kind: 'workflow', id: 'WF' }] }],
					},
				},
			});

			const result = await importProjects(owner, packageBuffer, undefined, {
				projectConflictPolicy: 'overwrite',
			});

			// Archiving it would leave the packaged parent unable to publish.
			expect(result.removedWorkflows).toEqual([]);
			expect((await findWorkflow(sub.id))?.isArchived).toBe(false);
		});

		it('archives inside a package-defined folder but shelters a target-only folder', async () => {
			const stale = await createWorkflow(
				{ name: 'Stale', parentFolder: await findFolder('FA') },
				project,
			);
			const sheltered = await createFolder(project, { name: 'sheltered' });
			const kept = await createWorkflow({ name: 'Kept', parentFolder: sheltered }, project);

			const result = await reconcile('overwrite');

			expect(result.removedWorkflows).toEqual([
				{
					workflowId: stale.id,
					name: 'Stale',
					projectId: 'P1',
					parentFolderId: 'FA',
					deletion: 'archived',
				},
			]);
			expect((await findWorkflow(kept.id))?.isArchived).toBe(false);
		});

		it('drops the row entirely under hard-delete, keeping the packaged workflow', async () => {
			const stale = await createWorkflow({ name: 'Stale' }, project);

			const result = await reconcile('overwrite', 'hard-delete');

			expect(result.removedWorkflows).toEqual([
				{
					workflowId: stale.id,
					name: 'Stale',
					projectId: 'P1',
					parentFolderId: null,
					deletion: 'deleted',
				},
			]);
			expect(await findWorkflow(stale.id)).toBeNull();
			expect(await findWorkflow(packagedWorkflowId)).not.toBeNull();
		});

		// LIGO-1105
		it('deletes archived workflows omitted from the package under hard-delete', async () => {
			const archivedRoot = await createWorkflow(
				{ name: 'Archived Root', isArchived: true },
				project,
			);
			const archivedInFolder = await createWorkflow(
				{ name: 'Archived In Folder', parentFolder: await findFolder('FA'), isArchived: true },
				project,
			);

			const result = await reconcile('overwrite', 'hard-delete');

			expect(result.removedWorkflows).toEqual(
				expect.arrayContaining([
					{
						workflowId: archivedRoot.id,
						name: 'Archived Root',
						projectId: 'P1',
						parentFolderId: null,
						deletion: 'deleted',
					},
					{
						workflowId: archivedInFolder.id,
						name: 'Archived In Folder',
						projectId: 'P1',
						parentFolderId: 'FA',
						deletion: 'deleted',
					},
				]),
			);
			expect(result.removedWorkflows).toHaveLength(2);
			expect(await findWorkflow(archivedRoot.id)).toBeNull();
			expect(await findWorkflow(archivedInFolder.id)).toBeNull();
			expect(await findWorkflow(packagedWorkflowId)).not.toBeNull();
			expect(await findFolder('FA')).not.toBeNull();
		});

		it('follows an explicit folder policy over the inherited one', async () => {
			const stale = await createWorkflow({ name: 'Stale' }, project);

			// Project says overwrite, but folders were told otherwise, so nothing is removed.
			const result = await importProjects(owner, await projectPackage(), undefined, {
				projectConflictPolicy: 'overwrite',
				folderConflictPolicy: 'merge',
			});

			expect(result.removedWorkflows).toEqual([]);
			expect((await findWorkflow(stale.id))?.isArchived).toBe(false);
		});

		it('removes an empty folder the package does not define, sheltering an occupied one', async () => {
			const empty = await createFolder(project, { name: 'empty' });
			const occupied = await createFolder(project, { name: 'occupied' });
			const kept = await createWorkflow({ name: 'Kept', parentFolder: occupied }, project);

			const result = await reconcile('overwrite');

			expect(result.removedFolders).toEqual([
				{ folderId: empty.id, name: 'empty', projectId: 'P1', parentFolderId: null },
			]);
			expect(await findFolder(empty.id)).toBeNull();
			// Its workflow was sheltered by the workflow pass, so the folder holding it stays too.
			expect(await findFolder(occupied.id)).not.toBeNull();
			expect((await findWorkflow(kept.id))?.isArchived).toBe(false);
		});

		it('needs the folders license to remove an empty folder', async () => {
			const empty = await createFolder(project, { name: 'empty' });
			licenseMocker.disable('feat:folders');

			await expect(reconcile('overwrite')).rejects.toBeInstanceOf(ForbiddenError);
			expect(await findFolder(empty.id)).not.toBeNull();
		});

		it('shelters a target-only folder holding only an archived workflow', async () => {
			const shelved = await createFolder(project, { name: 'shelved' });
			const archived = await createWorkflow(
				{ name: 'Archived', parentFolder: shelved, isArchived: true },
				project,
			);

			const result = await reconcile('overwrite', 'hard-delete');

			// Target-only folders are out of package-import reconciliation's reach, so the archived
			// workflow stays and the folder holding it must survive too.
			expect(result.removedWorkflows).toEqual([]);
			expect(result.removedFolders).toEqual([]);
			expect(await findFolder(shelved.id)).not.toBeNull();
			const survivor = await findWorkflow(archived.id);
			expect(survivor?.isArchived).toBe(true);
			expect(survivor?.parentFolder?.id).toBe(shelved.id);
		});

		it('keeps the folders the package defines, even when reconciliation empties them', async () => {
			const result = await reconcile('overwrite');

			expect(result.removedFolders).toEqual([]);
			expect(await findFolder('FA')).not.toBeNull();
		});

		it('removes no folders under merge', async () => {
			const empty = await createFolder(project, { name: 'empty' });

			const result = await reconcile('merge');

			expect(result.removedFolders).toEqual([]);
			expect(await findFolder(empty.id)).not.toBeNull();
		});

		it('archives nothing under merge', async () => {
			const stale = await createWorkflow({ name: 'Stale' }, project);

			const result = await reconcile('merge');

			expect(result.removedWorkflows).toEqual([]);
			expect((await findWorkflow(stale.id))?.isArchived).toBe(false);
		});

		it('does not re-report an already-archived workflow on a second reconcile', async () => {
			await createWorkflow({ name: 'Stale' }, project);

			await reconcile('overwrite');

			expect((await reconcile('overwrite')).removedWorkflows).toEqual([]);
		});

		it('requires workflow:delete and folder:delete only when the import removes one', async () => {
			const overwrite = async (apiKeyScopes: string[]) =>
				await importProjects(owner, await projectPackage(), apiKeyScopes, {
					projectConflictPolicy: 'overwrite',
				});

			await overwrite(['workflow:import']);

			const stale = await createWorkflow({ name: 'Stale' }, project);
			await expect(overwrite(['workflow:import'])).rejects.toBeInstanceOf(ForbiddenError);
			expect((await findWorkflow(stale.id))?.isArchived).toBe(false);
			await overwrite(['workflow:import', 'workflow:delete']);
			expect((await findWorkflow(stale.id))?.isArchived).toBe(true);

			const empty = await createFolder(project, { name: 'empty' });
			await expect(overwrite(['workflow:import', 'workflow:delete'])).rejects.toBeInstanceOf(
				ForbiddenError,
			);
			expect(await findFolder(empty.id)).not.toBeNull();
			await overwrite(['workflow:import', 'folder:delete']);
			expect(await findFolder(empty.id)).toBeNull();
		});

		it.each(['merge', 'fail'] as const)(
			'rejects overwrite paired with projectConflictPolicy=%s, removing nothing',
			async (projectConflictPolicy) => {
				const stale = await createWorkflow({ name: 'Stale' }, project);

				await expect(
					importProjects(owner, await projectPackage(), undefined, {
						folderConflictPolicy: 'overwrite',
						projectConflictPolicy,
					}),
				).rejects.toThrow(/requires projectConflictPolicy=overwrite/);

				expect((await findWorkflow(stale.id))?.isArchived).toBe(false);
			},
		);

		it('reconciles only the project it is importing, never another project', async () => {
			const bystander = await createTeamProject('Bystander', owner);
			const untouched = await createWorkflow({ name: 'Untouched' }, bystander);

			const result = await reconcile('overwrite');

			expect(result.removedWorkflows).toEqual([]);
			expect((await findWorkflow(untouched.id))?.isArchived).toBe(false);
		});
	});

	it('rejects a project package whose manifest project id disagrees with its project.json', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/p', project: serializedProject({ id: 'real-id', name: 'p' }) },
			],
			// Manifest points the same target at a different id than project.json declares. The project is
			// created under project.json's id, but its contents scope by manifest id — so they must agree.
			manifestExtras: { projects: [{ id: 'manifest-id', name: 'p', target: 'projects/p' }] },
		});

		await expect(importProjects(owner, packageBuffer)).rejects.toThrow(
			/declares id "real-id" but the manifest lists it as "manifest-id"/,
		);
		// Rejected while parsing, before any project shell is created.
		expect(await Container.get(ProjectRepository).count({ where: { type: 'team' } })).toBe(0);
	});

	it('requires only project:create for a package that creates projects', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
			],
		});

		await expect(importProjects(owner, packageBuffer, ['workflow:import'])).rejects.toBeInstanceOf(
			ForbiddenError,
		);
		expect(await findProject('P1')).toBeNull();

		await importProjects(owner, packageBuffer, ['project:create']);
		expect(await findProject('P1')).not.toBeNull();
	});

	it('refuses to import over an existing personal project id', async () => {
		const personal = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: personal.id, name: 'brie' }) },
			],
		});

		const error = await importProjects(owner, packageBuffer).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ForbiddenError);
		expect((error as ForbiddenError).message).toBe(
			'Cannot import project "brie": its id belongs to a non-team project on this instance.',
		);

		const plan = await Container.get(N8nPackagesService).planPackage(
			importPackageRequest({ user: owner, packageBuffer, conflictPolicy: 'new-version' }),
			new TarPackageReader(packageBuffer, Container.get(PackageImportConfig)),
			'enforce',
		);
		expect(plan.issues).toEqual([
			{ type: 'project-conflict', kind: 'not-team', sourceProjectId: personal.id, name: 'brie' },
		]);
	});

	it('rejects an invalid workflow id at plan time, before it writes anything', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{
					target: 'projects/team-ligo',
					project: serializedProject({ id: 'P1', name: 'team-ligo' }),
				},
			],
			folders: [
				{
					target: 'projects/team-ligo/folders/in_progress',
					folder: serializedFolder({ id: 'IP', name: 'in_progress' }),
				},
			],
			workflows: [
				{
					target: 'projects/team-ligo/folders/in_progress/workflows/triage',
					workflow: serializedWorkflow({ id: '-bad', name: 'triage' }),
				},
			],
		});

		await expect(
			Container.get(N8nPackagesService).planPackage(
				importPackageRequest({ user: owner, packageBuffer, conflictPolicy: 'new-version' }),
				new TarPackageReader(packageBuffer, Container.get(PackageImportConfig)),
				'check',
			),
		).rejects.toThrow('Invalid workflow ids in package: -bad');

		await expect(importProjects(owner, packageBuffer)).rejects.toThrow(
			'Invalid workflow ids in package: -bad',
		);

		expect(await findProject('P1')).toBeNull();
		expect(await findFolder('IP')).toBeNull();
		expect(await findWorkflow('-bad')).toBeNull();
	});

	it('recreates the project folder tree and places nested workflows into the project scope', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{
					target: 'projects/team-ligo',
					project: serializedProject({ id: 'P1', name: 'team-ligo' }),
				},
			],
			folders: [
				// An empty folder shell alongside a populated, nested hierarchy.
				{
					target: 'projects/team-ligo/folders/to_production',
					folder: serializedFolder({ id: 'TP', name: 'to_production' }),
				},
				{
					target: 'projects/team-ligo/folders/in_progress',
					folder: serializedFolder({ id: 'IP', name: 'in_progress' }),
				},
				{
					target: 'projects/team-ligo/folders/in_progress/nested',
					folder: serializedFolder({ id: 'NE', name: 'nested', parentFolderId: 'IP' }),
				},
			],
			workflows: [
				{
					target: 'projects/team-ligo/folders/in_progress/workflows/triage',
					workflow: serializedWorkflow({ id: 'WF1', name: 'triage' }),
				},
				{
					target: 'projects/team-ligo/folders/in_progress/nested/workflows/playground',
					workflow: serializedWorkflow({ id: 'WF2', name: 'playground' }),
				},
			],
		});

		const result = await importProjects(owner, packageBuffer);

		expect(result.projects).toEqual([
			{ sourceProjectId: 'P1', localId: 'P1', name: 'team-ligo', status: 'created' },
		]);
		// Every folder (incl. the empty shell) lands in the project; the nested one keeps its parent.
		for (const id of ['TP', 'IP', 'NE']) {
			expect((await findFolder(id))?.homeProject.id).toBe('P1');
		}
		expect((await findFolder('NE'))?.parentFolderId).toBe('IP');
		// Each workflow is placed under the folder it belongs to, scoped to the project.
		const triage = result.workflows.find((w) => w.sourceWorkflowId === 'WF1')!;
		const playground = result.workflows.find((w) => w.sourceWorkflowId === 'WF2')!;
		expect(triage.projectId).toBe('P1');
		expect((await findWorkflow(triage.localId))?.parentFolder?.id).toBe('IP');
		expect((await findWorkflow(playground.localId))?.parentFolder?.id).toBe('NE');
	});

	it('populates each project in a multi-project package into its own scope', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
			folders: [
				{ target: 'projects/brie/folders/a', folder: serializedFolder({ id: 'FA', name: 'a' }) },
				{ target: 'projects/stilton/folders/b', folder: serializedFolder({ id: 'FB', name: 'b' }) },
			],
			workflows: [
				{
					target: 'projects/brie/folders/a/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
				},
				{
					target: 'projects/stilton/folders/b/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
				},
			],
		});

		const result = await importProjects(owner, packageBuffer);

		expect(result.projects.map((p) => p.localId).sort()).toEqual(['P1', 'P2']);
		expect((await findFolder('FA'))?.homeProject.id).toBe('P1');
		expect((await findFolder('FB'))?.homeProject.id).toBe('P2');
		const wfa = result.workflows.find((w) => w.sourceWorkflowId === 'WFA')!;
		const wfb = result.workflows.find((w) => w.sourceWorkflowId === 'WFB')!;
		expect(wfa.projectId).toBe('P1');
		expect(wfb.projectId).toBe('P2');
		expect((await findWorkflow(wfa.localId))?.parentFolder?.id).toBe('FA');
		expect((await findWorkflow(wfb.localId))?.parentFolder?.id).toBe('FB');
	});

	it('creates a tag shared across two projects exactly once and attaches it in both', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
			workflows: [
				{
					target: 'projects/brie/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa', tagIds: ['TAG1'] }),
				},
				{
					target: 'projects/stilton/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb', tagIds: ['TAG1'] }),
				},
			],
			manifestExtras: {
				requirements: {
					tags: [
						{
							id: 'TAG1',
							name: 'shared',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				},
			},
		});

		const result = await importProjects(owner, packageBuffer);

		expect(result.tags).toEqual({
			matched: [],
			created: ['shared'],
			renamed: [],
			reconciled: [],
			skipped: [],
		});
		expect(await Container.get(TagRepository).find()).toEqual([
			expect.objectContaining({ id: 'TAG1', name: 'shared' }),
		]);
		const mappings = await Container.get(WorkflowTagMappingRepository).find();
		expect(mappings.map(({ workflowId, tagId }) => ({ workflowId, tagId }))).toEqual(
			expect.arrayContaining(
				result.workflows.map(({ localId }) => ({ workflowId: localId, tagId: 'TAG1' })),
			),
		);
		expect(mappings).toHaveLength(2);
	});

	it('reconciles a collided tag shared across two projects exactly once', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
			workflows: [
				{
					target: 'projects/brie/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa', tagIds: ['TAG1'] }),
				},
				{
					target: 'projects/stilton/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb', tagIds: ['TAG1'] }),
				},
			],
			manifestExtras: {
				requirements: {
					tags: [
						{
							id: 'TAG1',
							name: 'prod',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				},
			},
		});
		await createTag({ name: 'prod' });

		const result = await importProjects(owner, packageBuffer, undefined, {
			tagConflictPolicy: 'rename',
		});

		expect(result.tags).toEqual({
			matched: [],
			created: [],
			renamed: [],
			reconciled: ['prod'],
			skipped: [],
		});
		expect(await Container.get(TagRepository).find()).toEqual([
			expect.objectContaining({ id: 'TAG1', name: 'prod' }),
		]);
		const mappings = await Container.get(WorkflowTagMappingRepository).find();
		expect(mappings.map(({ workflowId, tagId }) => ({ workflowId, tagId }))).toEqual(
			expect.arrayContaining(
				result.workflows.map(({ localId }) => ({ workflowId: localId, tagId: 'TAG1' })),
			),
		);
		expect(mappings).toHaveLength(2);
	});

	it('blocks a package whose projects reconcile and rename the same target tag', async () => {
		// Each project only resolves the tags its own workflows use, so neither project
		// sees that the other one also wants to change this same tag; only a check across
		// the whole package can catch the two projects disagreeing on what should happen to it.
		await createTag({ id: 'H', name: 'prod' });
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
			workflows: [
				{
					target: 'projects/brie/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa', tagIds: ['X'] }),
				},
				{
					target: 'projects/stilton/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb', tagIds: ['H'] }),
				},
			],
			manifestExtras: {
				requirements: {
					tags: [
						{ id: 'X', name: 'prod', usedBy: [{ kind: 'workflow', id: 'WFA' }] },
						{ id: 'H', name: 'staging', usedBy: [{ kind: 'workflow', id: 'WFB' }] },
					],
				},
			},
		});

		let caught: unknown;
		await importProjects(owner, packageBuffer, undefined, { tagConflictPolicy: 'rename' }).catch(
			(error: unknown) => (caught = error),
		);

		expect(caught).toBeInstanceOf(ConflictError);
		expect(caught).toMatchObject({
			meta: {
				issues: [
					expect.objectContaining({
						type: 'tag-unresolved',
						kind: 'name-collision',
						sourceId: 'X',
						name: 'prod',
						existingTagId: 'H',
						usedBy: [{ kind: 'workflow', id: 'WFA' }],
					}),
				],
			},
		});
		expect(await findProject('P1')).toBeNull();
		expect(await findProject('P2')).toBeNull();
		expect(await Container.get(TagRepository).find()).toEqual([
			expect.objectContaining({ id: 'H', name: 'prod' }),
		]);
	});

	it('reuses the project and folder and updates the workflow on re-import, but writes nothing for a role that cannot write the workflows', async () => {
		const pkg = async () =>
			await buildEntityPackageBuffer({
				projects: [
					{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				],
				folders: [
					{ target: 'projects/brie/folders/a', folder: serializedFolder({ id: 'FA', name: 'a' }) },
				],
				workflows: [
					{
						target: 'projects/brie/folders/a/workflows/wf',
						workflow: serializedWorkflow({ id: 'WF', name: 'wf' }),
					},
				],
			});

		const first = await importProjects(owner, await pkg());
		const localId = first.workflows[0].localId;

		const second = await importProjects(owner, await pkg());

		expect(second.workflows[0]).toMatchObject({ status: 'updated', localId, parentFolderId: 'FA' });
		expect(await Container.get(ProjectRepository).count({ where: { type: 'team' } })).toBe(1);
		expect(await Container.get(FolderRepository).countBy({ id: 'FA' })).toBe(1);
		expect(await Container.get(WorkflowRepository).countBy({ id: localId })).toBe(1);

		// The role can create the new folder, but not the workflows. The import stops before the
		// folder write that the role allows.
		const member = await createMember();
		const role = await createCustomRoleWithScopeSlugs(
			[
				'project:read',
				'project:update',
				'workflow:read',
				'workflow:import',
				'folder:read',
				'folder:create',
			],
			{ roleType: 'project' },
		);
		await linkUserToProject(member, (await findProject('P1'))!, role.slug);
		const before = await findWorkflow(localId);
		const changed = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
			],
			folders: [
				{ target: 'projects/brie/folders/a', folder: serializedFolder({ id: 'FA', name: 'a' }) },
				{ target: 'projects/brie/folders/b', folder: serializedFolder({ id: 'FB', name: 'b' }) },
			],
			workflows: [
				{
					target: 'projects/brie/folders/a/workflows/wf',
					workflow: serializedWorkflow({ id: 'WF', name: 'wf changed' }),
				},
				{
					target: 'projects/brie/folders/b/workflows/new',
					workflow: serializedWorkflow({ id: 'WN', name: 'new' }),
				},
			],
		});

		const blocked = importProjects(member, changed);

		await expect(blocked).rejects.toBeInstanceOf(UnprocessableRequestError);
		await expect(blocked).rejects.toMatchObject({
			meta: {
				issues: [
					{
						type: 'workflow-write-forbidden',
						sourceWorkflowId: 'WN',
						name: 'new',
						projectId: 'P1',
						action: 'create',
					},
					{
						type: 'workflow-write-forbidden',
						sourceWorkflowId: 'WF',
						existingWorkflowId: localId,
						name: 'wf',
						projectId: 'P1',
						action: 'update',
					},
				],
			},
		});
		expect(await findFolder('FB')).toBeNull();
		expect(await findWorkflow(localId)).toMatchObject({
			name: 'wf',
			versionId: before?.versionId,
		});
	});

	it('resolves a project workflow credential in the project scope, blocking when it is missing', async () => {
		const workflow = serializedWorkflowWithCredential({
			id: 'WF',
			name: 'triage',
			credentialId: 'missing-cred',
			credentialName: 'Linear',
		});
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
			],
			folders: [
				{ target: 'projects/brie/folders/a', folder: serializedFolder({ id: 'FA', name: 'a' }) },
			],
			workflows: [{ target: 'projects/brie/folders/a/workflows/triage', workflow }],
			manifestExtras: {
				requirements: { credentials: credentialRequirementsFromWorkflows([workflow]) },
			},
		});

		// The project workflow's credential requirement resolves in the project scope; under must-preexist
		// a missing credential blocks the import before anything is written — no folder, no project shell.
		await expect(importProjects(owner, packageBuffer)).rejects.toBeInstanceOf(
			UnprocessableRequestError,
		);
		expect(await findFolder('FA')).toBeNull();
		expect(await findProject('P1')).toBeNull();
	});

	it('imports a project-root workflow (no enclosing folder) at the project root', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
			],
			workflows: [
				{
					target: 'projects/brie/workflows/root-wf',
					workflow: serializedWorkflow({ id: 'RWF', name: 'root-wf' }),
				},
			],
		});

		const result = await importProjects(owner, packageBuffer);

		const summary = result.workflows.find((w) => w.sourceWorkflowId === 'RWF')!;
		expect(summary).toMatchObject({ projectId: 'P1', parentFolderId: null });
		// Persisted at the project root (no parent folder), owned by the imported project.
		expect((await findWorkflow(summary.localId))?.parentFolder).toBeNull();
		const shared = await Container.get(SharedWorkflowRepository).findOneBy({
			workflowId: summary.localId,
		});
		expect(shared?.projectId).toBe('P1');
	});

	it('gates the whole package: a later project blocking leaves earlier projects unwritten', async () => {
		const blocked = serializedWorkflowWithCredential({
			id: 'WFB',
			name: 'wfb',
			credentialId: 'missing-cred',
			credentialName: 'Linear',
		});
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/alpha', project: serializedProject({ id: 'P1', name: 'alpha' }) },
				{ target: 'projects/beta', project: serializedProject({ id: 'P2', name: 'beta' }) },
			],
			folders: [
				{ target: 'projects/alpha/folders/a', folder: serializedFolder({ id: 'FA', name: 'a' }) },
				{ target: 'projects/beta/folders/b', folder: serializedFolder({ id: 'FB', name: 'b' }) },
			],
			workflows: [
				{
					target: 'projects/alpha/folders/a/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
				},
				{ target: 'projects/beta/folders/b/workflows/wfb', workflow: blocked },
			],
			manifestExtras: {
				requirements: { credentials: credentialRequirementsFromWorkflows([blocked]) },
			},
		});

		// The second project's workflow needs a missing credential: every project is planned and
		// validated before anything is written, so a block leaves nothing behind — not the first
		// project's folder/workflow, nor either project shell.
		await expect(importProjects(owner, packageBuffer)).rejects.toBeInstanceOf(
			UnprocessableRequestError,
		);
		expect(await findFolder('FA')).toBeNull();
		expect(await findFolder('FB')).toBeNull();
		expect(await findProject('P1')).toBeNull();
		expect(await findProject('P2')).toBeNull();
	});

	it('reports missing node types per project scope and writes nothing', async () => {
		const unknownNode = {
			id: 'unknown-node',
			name: 'Unknown Node',
			type: 'n8n-nodes-community.chatBot',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			parameters: {},
		};
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
			workflows: [
				{
					target: 'projects/brie/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa', nodes: [unknownNode] }),
				},
				{
					target: 'projects/stilton/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb', nodes: [unknownNode] }),
				},
			],
		});

		// Every project scope is planned before anything is written; the same missing
		// pair yields one issue per scope, each with that scope's workflows.
		const importPromise = importProjects(owner, packageBuffer);
		await expect(importPromise).rejects.toBeInstanceOf(UnprocessableRequestError);
		await expect(importPromise).rejects.toMatchObject({
			meta: {
				issues: [
					{
						type: 'missing-node-type',
						nodeType: 'n8n-nodes-community.chatBot',
						typeVersion: 1,
						usedBy: [{ kind: 'workflow', id: 'WFA' }],
					},
					{
						type: 'missing-node-type',
						nodeType: 'n8n-nodes-community.chatBot',
						typeVersion: 1,
						usedBy: [{ kind: 'workflow', id: 'WFB' }],
					},
				],
			},
		});

		expect(await findProject('P1')).toBeNull();
		expect(await findProject('P2')).toBeNull();
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});

	it('creates a new project under publish-all, planned before the project exists', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
			],
			workflows: [
				{
					target: 'projects/brie/workflows/wf',
					workflow: serializedWorkflow({ id: 'WF', name: 'wf' }),
				},
			],
		});

		// publish-all checks publish permission during planning, which now runs before the project
		// is created. A project being created has no row to look up, so the import must not fail — its
		// creator is admin and can always publish.
		const result = await importProjects(owner, packageBuffer, undefined, {
			publishingPolicy: 'publish-all',
		});

		expect(result.projects).toEqual([
			{ sourceProjectId: 'P1', localId: 'P1', name: 'brie', status: 'created' },
		]);
		expect(result.workflows.find((w) => w.sourceWorkflowId === 'WF')?.projectId).toBe('P1');
		expect(await findProject('P1')).not.toBeNull();
	});

	describe('variable resolution', () => {
		afterEach(async () => {
			const seeded = await Container.get(VariablesRepository).find();
			if (seeded.length > 0) {
				await Container.get(VariablesService).deleteByIds(seeded.map(({ id }) => id));
			}
		});

		/**
		 * Two team projects — brie (P1, workflow WFA) and stilton (P2, workflow WFB) — with an
		 * optional bundled variable `catalog` and the variable `requirements` its workflows declare.
		 * A catalog entry's `target` encodes scope: `variables/x` is global, `projects/<name>/variables/x`
		 * is that project's. Requirements use `usedBy` to identify their workflow consumers.
		 */
		const twoProjectPackage = async (
			opts: {
				catalog?: Array<{ id: string; name: string; target: string }>;
				variables?: PackageVariableEntry[];
				requirements?: PackageVariableRequirement[];
			} = {},
		) =>
			await buildEntityPackageBuffer({
				projects: [
					{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
					{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
				],
				workflows: [
					{
						target: 'projects/brie/workflows/wfa',
						workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
					},
					{
						target: 'projects/stilton/workflows/wfb',
						workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
					},
				],
				variables: opts.variables,
				manifestExtras: {
					...(opts.catalog ? { variables: opts.catalog } : {}),
					...(opts.requirements ? { requirements: { variables: opts.requirements } } : {}),
				},
			});

		/** Both projects' workflows reference `API_URL` as a name-only requirement (nothing bundled). */
		const apiUrlPackage = async () =>
			await twoProjectPackage({
				requirements: [
					{
						name: 'API_URL',
						usedBy: [
							{ kind: 'workflow', id: 'WFA' },
							{ kind: 'workflow', id: 'WFB' },
						],
					},
				],
			});

		/** Single team project brie (P1, workflow WFA) whose workflow needs a top-level (global) variable. */
		const packageWithGlobalVariable = async () =>
			await buildEntityPackageBuffer({
				projects: [
					{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				],
				workflows: [
					{
						target: 'projects/brie/workflows/wfa',
						workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
					},
				],
				manifestExtras: {
					variables: [{ id: 'v1', name: 'GLOBAL_VAR', target: 'variables/global_var' }],
					requirements: {
						variables: [{ name: 'GLOBAL_VAR', usedBy: [{ kind: 'workflow', id: 'WFA' }] }],
					},
				},
			});

		describe('do-nothing missing mode', () => {
			it('reports resolution across projects and deduplicates shared names', async () => {
				await createVariable('GLOBAL_URL', 'https://global.example.com');
				const packageBuffer = await twoProjectPackage({
					requirements: [
						{
							name: 'GLOBAL_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
						{
							name: 'ABSENT_VAR',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

				const result = await importProjects(owner, packageBuffer);

				expect(result.variables).toEqual({
					matched: ['GLOBAL_URL'],
					missing: ['ABSENT_VAR'],
					created: [],
					stubbed: [],
					updated: [],
				});
				// do-nothing mode does not create variables.
				expect(await Container.get(VariablesRepository).count()).toBe(1);
			});

			it('lists a name under both matched and missing when it resolves in only some projects', async () => {
				const packageBuffer = await apiUrlPackage();
				await importProjects(owner, packageBuffer);
				await createProjectVariable(
					'API_URL',
					'https://p1.example.com',
					(await findProject('P1'))!,
				);

				const result = await importProjects(owner, packageBuffer);

				expect(result.variables).toEqual({
					matched: ['API_URL'],
					missing: ['API_URL'],
					created: [],
					stubbed: [],
					updated: [],
				});
			});
		});

		describe('must-preexist missing mode', () => {
			it('blocks the import when a referenced variable is unresolved', async () => {
				await createVariable('GLOBAL_URL', 'https://global.example.com');
				const packageBuffer = await twoProjectPackage({
					requirements: [
						{
							name: 'GLOBAL_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
						{
							name: 'ABSENT_VAR',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

				const error = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'must-preexist',
				}).catch((e: unknown) => e);

				expect(error).toBeInstanceOf(UnprocessableRequestError);
				expect((error as UnprocessableRequestError).message).toMatch(/Import blocked/);
				// One issue per consuming workflow of the unresolved name.
				expect((error as UnprocessableRequestError).meta?.issues).toEqual([
					{
						type: 'variable-unresolved',
						name: 'ABSENT_VAR',
						usedBy: [{ kind: 'workflow', id: 'WFA' }],
					},
					{
						type: 'variable-unresolved',
						name: 'ABSENT_VAR',
						usedBy: [{ kind: 'workflow', id: 'WFB' }],
					},
				]);

				expect(await findProject('P1')).toBeNull();
				expect(await findProject('P2')).toBeNull();
				// must-preexist never creates variables; only the seeded global remains.
				expect(await Container.get(VariablesRepository).count()).toBe(1);
			});

			it('blocks only on the projects where the variable is unresolved', async () => {
				const workflowStates = async () =>
					await Container.get(WorkflowRepository).find({
						select: ['id', 'versionId', 'updatedAt'],
						order: { id: 'ASC' },
					});
				const packageBuffer = await apiUrlPackage();
				await importProjects(owner, packageBuffer);
				await createProjectVariable(
					'API_URL',
					'https://p1.example.com',
					(await findProject('P1'))!,
				);
				const workflowsBefore = await workflowStates();

				const error = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'must-preexist',
				}).catch((e: unknown) => e);

				expect(error).toBeInstanceOf(UnprocessableRequestError);
				// API_URL resolves in P1 (seeded above) but not P2, so only WFB blocks.
				expect((error as UnprocessableRequestError).meta?.issues).toEqual([
					{
						type: 'variable-unresolved',
						name: 'API_URL',
						usedBy: [{ kind: 'workflow', id: 'WFB' }],
					},
				]);
				expect(await workflowStates()).toEqual(workflowsBefore);
			});
		});

		describe('create-stub missing mode', () => {
			beforeEach(() => {
				licenseMocker.enable('feat:variables');
			});

			it('creates each missing variable at its package-driven scope', async () => {
				// PROJECT_VAR is bundled under the brie project; GLOBAL_VAR at the package top level.
				const packageBuffer = await twoProjectPackage({
					catalog: [
						{ id: 'v1', name: 'PROJECT_VAR', target: 'projects/brie/variables/project_var' },
						{ id: 'v2', name: 'GLOBAL_VAR', target: 'variables/global_var' },
					],
					requirements: [
						{ name: 'PROJECT_VAR', usedBy: [{ kind: 'workflow', id: 'WFA' }] },
						{ name: 'GLOBAL_VAR', usedBy: [{ kind: 'workflow', id: 'WFB' }] },
					],
				});

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-stub',
				});

				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: expect.arrayContaining(['GLOBAL_VAR', 'PROJECT_VAR']),
					updated: [],
				});
				expect(result.variables.stubbed).toHaveLength(2);

				// Each stub is created empty, at the scope its catalog entry declared.
				const created = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				const layout = created.map((v) => ({
					key: v.key,
					scope: v.project?.id ?? 'global',
					value: v.value,
				}));
				expect(layout).toEqual(
					expect.arrayContaining([
						{ key: 'PROJECT_VAR', scope: 'P1', value: '' },
						{ key: 'GLOBAL_VAR', scope: 'global', value: '' },
					]),
				);
				expect(layout).toHaveLength(2);
			});

			it('places a top-level variable globally when no policy is given', async () => {
				const result = await importProjects(owner, await packageWithGlobalVariable(), undefined, {
					variableMissingMode: 'create-stub',
				});

				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: ['GLOBAL_VAR'],
					updated: [],
				});

				const created = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				const layout = created.map((v) => ({ key: v.key, scope: v.project?.id ?? 'global' }));
				expect(layout).toEqual([{ key: 'GLOBAL_VAR', scope: 'global' }]);
			});

			it.each(['project', 'global'] as const)(
				'rejects variableParentPolicy=%s, which a project package cannot honour',
				async (variableParentPolicy) => {
					await expect(
						importProjects(owner, await packageWithGlobalVariable(), undefined, {
							variableMissingMode: 'create-stub',
							variableParentPolicy,
						}),
					).rejects.toThrow(/variableParentPolicy is not supported for project packages/);

					expect(await Container.get(VariablesRepository).count()).toBe(0);
				},
			);

			it('creates one row per consuming project for a name-only requirement', async () => {
				const packageBuffer = await apiUrlPackage();

				const emitSpy = vi.spyOn(Container.get(EventService), 'emit');
				const ctx: OperationContext = {
					security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
				};

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-stub',
					ctx,
				});

				// A name-only requirement (no bundled entry) falls back to each consuming project.
				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: ['API_URL'],
					updated: [],
				});
				const created = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				const layout = created.map((v) => ({ key: v.key, scope: v.project?.id ?? 'global' }));
				expect(layout).toEqual(
					expect.arrayContaining([
						{ key: 'API_URL', scope: 'P1' },
						{ key: 'API_URL', scope: 'P2' },
					]),
				);
				expect(layout).toHaveLength(2);

				// Telemetry counts rows, so the one stubbed name reported by the summary counts
				// twice here — once per project that received a variable.
				const importedEvents = emitSpy.mock.calls.filter(
					([name]) => name === 'n8n-package-imported',
				);
				expect(importedEvents).toHaveLength(1);
				const payload = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
				expect(payload.counts.variables).toMatchObject({ created: 0, stubbed: 2 });
				expect(payload.loginId).toBe('login-1');
				const variableEvents = emitSpy.mock.calls.filter(([name]) => name === 'variable-created');
				expect(variableEvents.map(([, event]) => (event as { loginId?: string }).loginId)).toEqual([
					'login-1',
					'login-1',
				]);
			});

			it('creates one row per project when both bundle the same name', async () => {
				const packageBuffer = await twoProjectPackage({
					catalog: [
						{ id: 'v1', name: 'API_URL', target: 'projects/brie/variables/api_url' },
						{ id: 'v2', name: 'API_URL', target: 'projects/stilton/variables/api_url' },
					],
					requirements: [
						{
							name: 'API_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-stub',
				});

				// Each project's own entry wins for its own scope, so neither borrows the other's.
				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: ['API_URL'],
					updated: [],
				});
				const created = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				const layout = created.map((v) => ({ key: v.key, scope: v.project?.id ?? 'global' }));
				expect(layout).toEqual(
					expect.arrayContaining([
						{ key: 'API_URL', scope: 'P1' },
						{ key: 'API_URL', scope: 'P2' },
					]),
				);
				expect(layout).toHaveLength(2);
			});

			it('stubs for the consuming project when a hand-made package bundles the name elsewhere', async () => {
				// Malformed input: an export resolves each requirement against the consuming workflow's
				// own project, so no export bundles THEIRS under workflow-less brie. The stub belongs
				// with the consumer, since a brie row would leave WFB just as broken.
				const packageBuffer = await buildEntityPackageBuffer({
					projects: [
						{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
						{
							target: 'projects/stilton',
							project: serializedProject({ id: 'P2', name: 'stilton' }),
						},
					],
					workflows: [
						{
							target: 'projects/stilton/workflows/wfb',
							workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
						},
					],
					manifestExtras: {
						variables: [{ id: 'v1', name: 'THEIRS', target: 'projects/brie/variables/theirs' }],
						requirements: {
							variables: [{ name: 'THEIRS', usedBy: [{ kind: 'workflow', id: 'WFB' }] }],
						},
					},
				});

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-stub',
				});

				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: ['THEIRS'],
					updated: [],
				});
				const created = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				const layout = created.map((v) => ({ key: v.key, scope: v.project?.id ?? 'global' }));
				expect(layout).toEqual([{ key: 'THEIRS', scope: 'P2' }]);
			});

			it('creates a shared global variable once and a same-key project variable at its own destination', async () => {
				const packageBuffer = await twoProjectPackage({
					catalog: [
						// SHARED_URL is global and used by both projects: one row, stubbed once.
						{ id: 'v1', name: 'SHARED_URL', target: 'variables/shared_url' },
						// API_URL exists both at the top level and inside stilton: brie's scope sees the
						// global entry while stilton's own entry wins for its scope — two distinct rows.
						{ id: 'v2', name: 'API_URL', target: 'variables/api_url' },
						{ id: 'v3', name: 'API_URL', target: 'projects/stilton/variables/api_url' },
					],
					requirements: [
						{
							name: 'SHARED_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
						{
							name: 'API_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-stub',
				});

				// Each name is stubbed once in the summary, regardless of how many rows it maps to.
				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: expect.arrayContaining(['API_URL', 'SHARED_URL']),
					updated: [],
				});
				expect(result.variables.stubbed).toHaveLength(2);

				// SHARED_URL lands once (global); API_URL lands twice — global for brie, project-scoped
				// for stilton — proving the fresh global row doesn't cancel stilton's project creation.
				const created = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				const layout = created.map((v) => ({ key: v.key, scope: v.project?.id ?? 'global' }));
				expect(layout).toEqual(
					expect.arrayContaining([
						{ key: 'SHARED_URL', scope: 'global' },
						{ key: 'API_URL', scope: 'global' },
						{ key: 'API_URL', scope: 'P2' },
					]),
				);
				expect(layout).toHaveLength(3);
			});

			it('imports two projects needing one global variable under a quota of one', async () => {
				// Both projects plan the same global row, so the preflight must weigh one creation
				// against the free slot; counting per project would report 2 and block the import.
				licenseMocker.setQuota('quota:maxVariables', 1);
				const packageBuffer = await twoProjectPackage({
					catalog: [{ id: 'v1', name: 'SHARED_URL', target: 'variables/shared_url' }],
					requirements: [
						{
							name: 'SHARED_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-stub',
				});

				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: ['SHARED_URL'],
					updated: [],
				});
				const created = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				expect(
					created.map((variable) => ({ key: variable.key, project: variable.project })),
				).toEqual([{ key: 'SHARED_URL', project: null }]);
			});

			it('lists a name under both matched and stubbed when it pre-exists in only some projects', async () => {
				const packageBuffer = await apiUrlPackage();
				await importProjects(owner, packageBuffer);
				await createProjectVariable(
					'API_URL',
					'https://p1.example.com',
					(await findProject('P1'))!,
				);

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-stub',
				});

				expect(result.variables).toEqual({
					matched: ['API_URL'],
					missing: [],
					created: [],
					stubbed: ['API_URL'],
					updated: [],
				});
				const rows = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				const layout = rows.map((v) => ({
					key: v.key,
					scope: v.project?.id ?? 'global',
					value: v.value,
				}));
				expect(layout).toEqual(
					expect.arrayContaining([
						// The stub (empty value) lands only in P2, where the name did not resolve.
						{ key: 'API_URL', scope: 'P2', value: '' },
						// P1 keeps just its pre-seeded row — the import must not add a stub beside it.
						{ key: 'API_URL', scope: 'P1', value: 'https://p1.example.com' },
					]),
				);
				expect(layout).toHaveLength(2);
			});

			it('rejects a global variable stub for a caller without the global variable:create scope', async () => {
				// A member who is admin of the existing target project may update it (and import
				// workflows into it), but lacks the global variable:create scope.
				const member = await createMember();
				const projectRepository = Container.get(ProjectRepository);
				await projectRepository.save(
					projectRepository.create({ id: 'P1', name: 'brie', type: 'team' }),
				);
				await linkUserToProject(member, (await findProject('P1'))!, 'project:admin');

				await expect(
					importProjects(member, await packageWithGlobalVariable(), undefined, {
						variableMissingMode: 'create-stub',
					}),
				).rejects.toThrow('You are not allowed to create global variables');

				expect(await Container.get(VariablesRepository).count()).toBe(0);
			});

			it('rejects the import when the API key lacks the variable:create scope', async () => {
				await expect(
					importProjects(
						owner,
						await packageWithGlobalVariable(),
						['project:create', 'project:update', 'workflow:import'],
						{ variableMissingMode: 'create-stub' },
					),
				).rejects.toBeInstanceOf(ForbiddenError);

				expect(await findProject('P1')).toBeNull();
			});

			it('blocks up front with a single limit issue when the package exceeds the variable quota', async () => {
				licenseMocker.setQuota('quota:maxVariables', 1);
				const packageBuffer = await twoProjectPackage({
					catalog: [
						{ id: 'v1', name: 'VAR_A', target: 'projects/brie/variables/var_a' },
						{ id: 'v2', name: 'VAR_B', target: 'projects/stilton/variables/var_b' },
					],
					requirements: [
						{ name: 'VAR_A', usedBy: [{ kind: 'workflow', id: 'WFA' }] },
						{ name: 'VAR_B', usedBy: [{ kind: 'workflow', id: 'WFB' }] },
					],
				});

				const error = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-stub',
				}).catch((e: unknown) => e);

				expect(error).toBeInstanceOf(UnprocessableRequestError);
				// The aggregate preflight reports the overrun exactly once, not per project scope.
				expect((error as UnprocessableRequestError).meta?.issues).toEqual([
					{
						type: 'variable-limit-exceeded',
						limit: 1,
						remaining: 1,
						requested: 2,
						names: ['VAR_A', 'VAR_B'],
						usedBy: [
							{ kind: 'workflow', id: 'WFA' },
							{ kind: 'workflow', id: 'WFB' },
						],
					},
				]);
				expect(await findProject('P1')).toBeNull();
				expect(await findProject('P2')).toBeNull();
				expect(await Container.get(VariablesRepository).count()).toBe(0);
			});
		});

		describe('create-with-value missing mode', () => {
			beforeEach(() => {
				licenseMocker.enable('feat:variables');
			});

			it('preserves different per-project values for the same variable name', async () => {
				const packageBuffer = await twoProjectPackage({
					variables: [
						{
							id: 'v1',
							target: 'projects/brie/variables/api_url',
							variable: { name: 'API_URL', type: 'string', value: 'https://brie.example.com' },
						},
						{
							id: 'v2',
							target: 'projects/stilton/variables/api_url',
							variable: { name: 'API_URL', type: 'string', value: 'https://stilton.example.com' },
						},
					],
					requirements: [
						{
							name: 'API_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-with-value',
				});

				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: ['API_URL'],
					stubbed: [],
					updated: [],
				});
				const rows = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				expect(
					rows.map(({ key, value, project }) => ({ key, value, projectId: project?.id })),
				).toEqual(
					expect.arrayContaining([
						{ key: 'API_URL', value: 'https://brie.example.com', projectId: 'P1' },
						{ key: 'API_URL', value: 'https://stilton.example.com', projectId: 'P2' },
					]),
				);
				expect(rows).toHaveLength(2);
			});

			it('creates a top-level bundled variable globally with its value', async () => {
				const packageBuffer = await twoProjectPackage({
					variables: [
						{
							id: 'v1',
							target: 'variables/shared_url',
							variable: { name: 'SHARED_URL', type: 'string', value: 'https://shared.example.com' },
						},
					],
					requirements: [
						{
							name: 'SHARED_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-with-value',
				});

				expect(result.variables.created).toEqual(['SHARED_URL']);
				const rows = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				expect(rows.map(({ key, value, project }) => ({ key, value, project }))).toEqual([
					{ key: 'SHARED_URL', value: 'https://shared.example.com', project: null },
				]);
			});

			it('reports a name as both created and stubbed when only one project carries a value', async () => {
				const packageBuffer = await twoProjectPackage({
					variables: [
						{
							id: 'v1',
							target: 'projects/brie/variables/api_url',
							variable: { name: 'API_URL', type: 'string', value: 'https://brie.example.com' },
						},
					],
					requirements: [
						{
							name: 'API_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-with-value',
				});

				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: ['API_URL'],
					stubbed: ['API_URL'],
					updated: [],
				});
			});
		});

		describe('overwrite conflict policy', () => {
			beforeEach(() => {
				licenseMocker.enable('feat:variables');
			});

			const sharedGlobalPackage = async (value: string) =>
				await twoProjectPackage({
					variables: [
						{
							id: 'v1',
							target: 'variables/shared_url',
							variable: { name: 'SHARED_URL', type: 'string', value },
						},
					],
					requirements: [
						{
							name: 'SHARED_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

			const perProjectPackage = async (brie: string, stilton: string) =>
				await twoProjectPackage({
					variables: [
						{
							id: 'v1',
							target: 'projects/brie/variables/api_url',
							variable: { name: 'API_URL', type: 'string', value: brie },
						},
						{
							id: 'v2',
							target: 'projects/stilton/variables/api_url',
							variable: { name: 'API_URL', type: 'string', value: stilton },
						},
					],
					requirements: [
						{
							name: 'API_URL',
							usedBy: [
								{ kind: 'workflow', id: 'WFA' },
								{ kind: 'workflow', id: 'WFB' },
							],
						},
					],
				});

			it('reports one update when both projects resolve the same global variable', async () => {
				await createVariable('SHARED_URL', 'https://existing.example.com');
				const packageBuffer = await sharedGlobalPackage('https://bundled.example.com');

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableConflictPolicy: 'overwrite',
				});

				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: [],
					updated: ['SHARED_URL'],
				});
				const rows = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				expect(rows.map(({ key, value, project }) => ({ key, value, project }))).toEqual([
					{ key: 'SHARED_URL', value: 'https://bundled.example.com', project: null },
				]);
			});

			it('leaves a differing global value alone under keep-existing', async () => {
				await createVariable('SHARED_URL', 'https://existing.example.com');
				const packageBuffer = await sharedGlobalPackage('https://bundled.example.com');

				const result = await importProjects(owner, packageBuffer);

				expect(result.variables).toMatchObject({ matched: ['SHARED_URL'], updated: [] });
				expect((await Container.get(VariablesRepository).find())[0].value).toBe(
					'https://existing.example.com',
				);
			});

			it('blocks the whole package under fail, leaving no project behind', async () => {
				await createVariable('SHARED_URL', 'https://existing.example.com');
				const packageBuffer = await sharedGlobalPackage('https://bundled.example.com');

				const error = await importProjects(owner, packageBuffer, undefined, {
					variableConflictPolicy: 'fail',
				}).catch((e: unknown) => e);

				expect(error).toBeInstanceOf(ConflictError);
				expect((error as ConflictError).meta?.issues).toEqual([
					{
						type: 'variable-conflict',
						name: 'SHARED_URL',
						usedBy: [{ kind: 'workflow', id: 'WFA' }],
					},
					{
						type: 'variable-conflict',
						name: 'SHARED_URL',
						usedBy: [{ kind: 'workflow', id: 'WFB' }],
					},
				]);
				expect(await findProject('P1')).toBeNull();
				expect(await findProject('P2')).toBeNull();
				expect((await Container.get(VariablesRepository).find())[0].value).toBe(
					'https://existing.example.com',
				);
			});

			it('blocks when the projects disagree about the value one row would hold', async () => {
				// Neither project has its own row yet, so both resolve to the global and would write it.
				await createVariable('API_URL', 'https://existing.example.com');
				const packageBuffer = await perProjectPackage(
					'https://brie.example.com',
					'https://stilton.example.com',
				);

				const error = await importProjects(owner, packageBuffer, undefined, {
					variableConflictPolicy: 'overwrite',
				}).catch((e: unknown) => e);

				expect(error).toBeInstanceOf(ConflictError);
				// One issue per scope, as the `fail` policy reports the same collision.
				expect((error as ConflictError).meta?.issues).toEqual([
					{ type: 'variable-conflict', name: 'API_URL', usedBy: [{ kind: 'workflow', id: 'WFA' }] },
					{ type: 'variable-conflict', name: 'API_URL', usedBy: [{ kind: 'workflow', id: 'WFB' }] },
				]);
				expect(await findProject('P1')).toBeNull();
				expect(await findProject('P2')).toBeNull();
				expect((await Container.get(VariablesRepository).find())[0].value).toBe(
					'https://existing.example.com',
				);
			});

			it('updates each project row on its own when both projects already own one', async () => {
				const packageBuffer = await perProjectPackage(
					'https://brie.example.com',
					'https://stilton.example.com',
				);
				// A project has to exist before it can hold a variable, so the first import creates them.
				await importProjects(owner, packageBuffer);
				for (const [sourceId, value] of [
					['P1', 'https://old-brie.example.com'],
					['P2', 'https://old-stilton.example.com'],
				]) {
					await createProjectVariable('API_URL', value, (await findProject(sourceId))!);
				}

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableConflictPolicy: 'overwrite',
				});

				expect(result.variables).toMatchObject({ updated: ['API_URL'] });
				const rows = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				expect(
					rows.map(({ key, value, project }) => ({ key, value, scope: project?.id ?? 'global' })),
				).toEqual(
					expect.arrayContaining([
						{ key: 'API_URL', value: 'https://brie.example.com', scope: 'P1' },
						{ key: 'API_URL', value: 'https://stilton.example.com', scope: 'P2' },
					]),
				);
				expect(rows).toHaveLength(2);
			});

			it('writes the shared row once when the projects agree on the value', async () => {
				await createVariable('API_URL', 'https://existing.example.com');
				const packageBuffer = await perProjectPackage(
					'https://agreed.example.com',
					'https://agreed.example.com',
				);
				const updateSpy = vi.spyOn(Container.get(VariablesService), 'update');
				const emitSpy = vi.spyOn(Container.get(EventService), 'emit');

				try {
					const result = await importProjects(owner, packageBuffer, undefined, {
						variableConflictPolicy: 'overwrite',
					});

					expect(result.variables).toMatchObject({ updated: ['API_URL'] });
					// Both projects wanted the same value, so the second scope has nothing left to write.
					expect(updateSpy).toHaveBeenCalledTimes(1);
					const rows = await Container.get(VariablesRepository).find({
						relations: { project: true },
					});
					expect(rows.map(({ key, value, project }) => ({ key, value, project }))).toEqual([
						{ key: 'API_URL', value: 'https://agreed.example.com', project: null },
					]);
					const importedEvents = emitSpy.mock.calls.filter(
						([name]) => name === 'n8n-package-imported',
					);
					const payload = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
					expect(payload.counts.variables).toMatchObject({ updated: 1 });
				} finally {
					updateSpy.mockRestore();
					emitSpy.mockRestore();
				}
			});

			it('reuses a global the target already configured rather than shadowing it', async () => {
				// Where a variable sat in the source says nothing about where it must land in the target.
				await createVariable('API_URL', 'https://prod.example.com');
				const packageBuffer = await perProjectPackage(
					'https://staging-brie.example.com',
					'https://staging-stilton.example.com',
				);

				const result = await importProjects(owner, packageBuffer, undefined, {
					variableMissingMode: 'create-with-value',
				});

				expect(result.variables).toMatchObject({ matched: ['API_URL'], created: [], updated: [] });
				const rows = await Container.get(VariablesRepository).find({
					relations: { project: true },
				});
				expect(rows.map(({ key, value, project }) => ({ key, value, project }))).toEqual([
					{ key: 'API_URL', value: 'https://prod.example.com', project: null },
				]);
				for (const projectId of ['P1', 'P2']) {
					expect(pickVariableForProject(rows, 'API_URL', projectId)?.value).toBe(
						'https://prod.example.com',
					);
				}
			});
		});
	});

	it('emits a single n8n-package-imported event aggregating every project in the package', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
			workflows: [
				{
					target: 'projects/brie/workflows/wfa',
					workflow: serializedWorkflow({ id: 'WFA', name: 'wfa' }),
				},
				{
					target: 'projects/stilton/workflows/wfb',
					workflow: serializedWorkflow({ id: 'WFB', name: 'wfb' }),
				},
			],
		});

		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');
		try {
			await importProjects(owner, packageBuffer);

			const importedEvents = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');
			expect(importedEvents).toHaveLength(1);

			const payload = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
			expect(payload.projectIds.sort()).toEqual(['P1', 'P2']);
			expect(payload.workflowIds).toHaveLength(2);
			expect(payload.folderId).toBeNull();
			expect(payload.counts.workflows.created).toBe(2);
		} finally {
			emitSpy.mockRestore();
		}
	});

	it('preserves a sub-workflow reference that points into another project', async () => {
		// Project brie's workflow calls a sub-workflow that lives in project stilton.
		const parent = serializedWorkflowWithSubWorkflow({
			id: 'CHEDDAR',
			name: 'Parent',
			subWorkflowId: 'BRIE',
		});
		const subWorkflow = serializedWorkflow({ id: 'BRIE', name: 'Sub-workflow' });

		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
			workflows: [
				{ target: 'projects/brie/workflows/parent', workflow: parent },
				{ target: 'projects/stilton/workflows/sub', workflow: subWorkflow },
			],
			manifestExtras: {
				requirements: { workflows: workflowRequirementsFromWorkflows([parent, subWorkflow]) },
			},
		});

		const result = await importProjects(owner, packageBuffer);

		const importedParent = result.workflows.find((w) => w.sourceWorkflowId === 'CHEDDAR')!;
		const importedSub = result.workflows.find((w) => w.sourceWorkflowId === 'BRIE')!;

		expect(importedParent.projectId).toBe('P1');
		expect(importedSub.projectId).toBe('P2');
		expect(importedParent.localId).toBe('CHEDDAR');
		expect(importedSub.localId).toBe('BRIE');
		expect(subWorkflowRefOf((await findWorkflow(importedParent.localId))!)).toBe(
			importedSub.localId,
		);
	});

	it('publishes a parent whose sub-workflow lives in a project written after it', async () => {
		// Activation rejects a parent whose sub-workflow is not yet published. The calling project is
		// listed first here, so only a publish phase that runs after every project is written — and
		// orders dependencies first — can get both published.
		const scheduleTrigger = {
			id: 'schedule-trigger',
			name: 'Schedule Trigger',
			type: 'n8n-nodes-base.scheduleTrigger',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			parameters: {},
		};
		const parentBase = serializedWorkflowWithSubWorkflow({
			id: 'CHEDDAR',
			name: 'Parent',
			subWorkflowId: 'BRIE',
		});
		const parent = { ...parentBase, nodes: [scheduleTrigger, ...parentBase.nodes] };
		const subWorkflow = serializedWorkflow({
			id: 'BRIE',
			name: 'Sub-workflow',
			nodes: [scheduleTrigger],
		});

		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{ target: 'projects/brie', project: serializedProject({ id: 'P1', name: 'brie' }) },
				{ target: 'projects/stilton', project: serializedProject({ id: 'P2', name: 'stilton' }) },
			],
			workflows: [
				{ target: 'projects/brie/workflows/parent', workflow: parent },
				{ target: 'projects/stilton/workflows/sub', workflow: subWorkflow },
			],
			manifestExtras: {
				requirements: { workflows: workflowRequirementsFromWorkflows([parent, subWorkflow]) },
			},
		});

		const result = await importProjects(owner, packageBuffer, undefined, {
			publishingPolicy: 'publish-all',
		});

		const summaryFor = (sourceWorkflowId: string) =>
			result.workflows.find((entry) => entry.sourceWorkflowId === sourceWorkflowId);

		expect(summaryFor('BRIE')?.publishing).toEqual({ state: 'published' });
		expect(summaryFor('CHEDDAR')?.publishing).toEqual({ state: 'published' });
	});
});

describe('project custom span attributes (LIGO-862)', () => {
	let owner: User;

	const tags = [
		{ key: 'team', value: 'ligo' },
		{ key: 'env', value: 'prod' },
	];

	beforeEach(async () => {
		owner = await createOwner();
	});

	it('persists customTelemetryTags on a newly created project', async () => {
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{
					target: 'projects/brie',
					project: serializedProject({ id: 'P1', name: 'brie', customTelemetryTags: tags }),
				},
			],
		});

		await importProjects(owner, packageBuffer);

		expect((await findProject('P1'))?.customTelemetryTags).toEqual(tags);
	});

	it('round-trips customTelemetryTags through a real export and import', async () => {
		const service = Container.get(N8nPackagesService);
		const project = await createTeamProject('telemetry', owner);
		await Container.get(ProjectRepository).update(project.id, { customTelemetryTags: tags });

		const { stream } = await service.exportPackage({ user: owner, projectIds: [project.id] });
		const packageBuffer = await streamToBuffer(stream);

		// Wipe the instance so the re-import takes the create path with a clean slate.
		await testDb.truncate([
			'Folder',
			'Project',
			'ProjectRelation',
			'SharedWorkflow',
			'WorkflowEntity',
		]);
		const importer = await createOwner();

		await importProjects(importer, packageBuffer);

		expect((await findProject(project.id))?.customTelemetryTags).toEqual(tags);
	});

	it('does not wipe existing tags when re-importing an older package without the field', async () => {
		const project = await createTeamProject('keep-tags', owner);
		await Container.get(ProjectRepository).update(project.id, { customTelemetryTags: tags });

		// A package exported before the field existed: project.json carries no customTelemetryTags.
		const packageBuffer = await buildEntityPackageBuffer({
			projects: [
				{
					target: 'projects/keep-tags',
					project: serializedProject({ id: project.id, name: project.name }),
				},
			],
		});

		const result = await importProjects(owner, packageBuffer, undefined, {
			projectConflictPolicy: 'overwrite',
		});

		expect(result.projects).toEqual([
			{ sourceProjectId: project.id, localId: project.id, name: project.name, status: 'skipped' },
		]);
		// A missing field keeps its value, so nothing changes and the project is not updated.
		expect((await findProject(project.id))?.customTelemetryTags).toEqual(tags);
	});
});
