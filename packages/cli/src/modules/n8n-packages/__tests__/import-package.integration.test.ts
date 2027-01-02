import { WorkflowService } from '@/workflows/workflow.service';
import { ImportOrchestrator } from '../engine/import-orchestrator';
import { LicenseState } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	mockInstance,
	randomCredentialPayload,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import type { Folder, OperationContext, Project } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import {
	ProjectRepository,
	SharedWorkflowRepository,
	WorkflowHistoryRepository,
	WorkflowRepository,
	CredentialsRepository,
	SecretsProviderConnectionRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { Credentials } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { CredentialTypes } from '@/credential-types';
import { BadRequestError, ForbiddenError, UnprocessableRequestError } from '@n8n/errors';
import type { RelayEventMap } from '@/events/maps/relay.event-map';
import {
	affixRoleToSaveCredential,
	saveCredential,
	shareCredentialWithProjects,
} from '@test-integration/db/credentials';
import { createFolder } from '@test-integration/db/folders';
import { createMember, createOwner } from '@test-integration/db/users';
import { LicenseMocker } from '@test-integration/license';
import { initNodeTypes } from '@test-integration/utils';

import { TarPackageWriter } from '../io/tar/tar-package-writer';
import { N8nPackagesService } from '../n8n-packages.service';
import { importPackageRequest } from './fixtures/import-request';
import {
	ImportConflictPolicy,
	WorkflowIdPolicy,
	WorkflowPublishingPolicy,
	type ImportPackageRequest,
} from '../n8n-packages.types';
import { FORMAT_VERSION } from '../spec/constants';
import type { PackageManifest } from '../spec/manifest.schema';
import {
	buildImportPackageBuffer,
	githubCredentialPayload,
	PACKAGE_GITHUB_CREDENTIAL_TYPE,
	serializedWorkflow,
	serializedWorkflowWithCredential,
	WIRE_VERSION_ID,
	type PackageWorkflow,
} from './fixtures/package-fixtures';
import { buildWorkflowReferencingCredential } from './utils/test-builders';
import { streamToBuffer } from './utils/tar-support';

type ImportPackageParams = Pick<ImportPackageRequest, 'user' | 'packageBuffer'> &
	Partial<ImportPackageRequest>;

async function importPackage(params: ImportPackageParams) {
	return await Container.get(N8nPackagesService).importPackage(
		importPackageRequest({ variableParentPolicy: 'project', ...params }),
	);
}

/**
 * Workflow with a structurally invalid connection: the source node referenced
 * by `connections` does not exist in `nodes`. `validateWorkflowStructure`
 * rejects this during the pipeline's pre-pass.
 */
const brokenWorkflow = (id: string, name: string): PackageWorkflow =>
	serializedWorkflow({
		id,
		name,
		connections: {
			'Phantom Node That Does Not Exist': {
				main: [[{ node: 'Manual Trigger', type: 'main', index: 0 }]],
			},
		},
	});

/**
 * Seeds an owned workflow in a project with a given `sourceWorkflowId` (the
 * `createWorkflow` helper's `Partial<IWorkflowDb>` param doesn't expose that
 * column, so it's set directly after creation).
 */
async function seedExistingWorkflow(
	project: Project,
	name: string,
	sourceWorkflowId: string,
	parentFolder?: Folder,
) {
	const workflow = await createWorkflow({ name }, project);
	await Container.get(WorkflowRepository).update(workflow.id, {
		sourceWorkflowId,
		...(parentFolder ? { parentFolder } : {}),
	});
	workflow.sourceWorkflowId = sourceWorkflowId;
	return workflow;
}

// A workflow needs a trigger to be published.
const scheduleTriggerNodes = () => [
	{
		id: 'schedule-trigger',
		name: 'Schedule Trigger',
		type: 'n8n-nodes-base.scheduleTrigger',
		typeVersion: 1,
		position: [0, 0] as [number, number],
		parameters: {},
	},
];

const credentialNode = (credentialId: string, credentialName: string) => ({
	id: 'http-node',
	name: 'HTTP Request',
	type: 'n8n-nodes-base.httpRequest',
	typeVersion: 1,
	position: [300, 0] as [number, number],
	parameters: {},
	credentials: {
		[PACKAGE_GITHUB_CREDENTIAL_TYPE]: { id: credentialId, name: credentialName },
	},
});

const unknownNode = () => ({
	id: 'unknown-node',
	name: 'Unknown Node',
	type: 'n8n-nodes-community.chatBot',
	typeVersion: 1,
	position: [200, 0] as [number, number],
	parameters: {},
});

const licenseMocker = new LicenseMocker();
const saveOwnedCredential = affixRoleToSaveCredential('credential:owner');

// Reactivating an active workflow on new-version import calls into the active
// workflow manager; mock it so trigger registration succeeds without real infra.
// The assertions below target that legacy path, so the publication service is off.
const activeWorkflowManager = mockInstance(ActiveWorkflowManager);
const workflowsConfig = Container.get(WorkflowsConfig);
const originalUseWorkflowPublicationService = workflowsConfig.useWorkflowPublicationService;

beforeAll(async () => {
	workflowsConfig.useWorkflowPublicationService = false;
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	// Register node types so the reactivation path's webhook-conflict check can
	// resolve the trigger nodes used by the seeded/imported workflows.
	await initNodeTypes();
	licenseMocker.mockLicenseState(Container.get(LicenseState));

	const credentialTypesMock = mockInstance(CredentialTypes);
	credentialTypesMock.recognizes.mockImplementation(
		(type: string) => type !== 'totallyUnknownCredentialType',
	);
});

afterAll(async () => {
	workflowsConfig.useWorkflowPublicationService = originalUseWorkflowPublicationService;
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'WorkflowEntity',
		'WorkflowHistory',
		'SharedWorkflow',
		'Folder',
		'Project',
		'CredentialsEntity',
		'SharedCredentials',
		'SecretsProviderConnection',
	]);
});

describe('Package import batch validation', () => {
	it('rejects the package before any workflow is persisted when prepare-phase validation fails', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const tarBuffer = await buildImportPackageBuffer([
			serializedWorkflow({ id: 'wf-source-1', name: 'Good Workflow' }),
			brokenWorkflow('wf-source-2', 'Broken Workflow'),
			serializedWorkflow({ id: 'wf-source-3', name: 'Never Reached' }),
		]);

		const workflowRepo = Container.get(WorkflowRepository);
		const sharedRepo = Container.get(SharedWorkflowRepository);

		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const workflowsBefore = await workflowRepo.count();
		const sharedBefore = await sharedRepo.count({ where: { projectId: personalProject.id } });

		await expect(
			importPackage({
				user: owner,
				packageBuffer: tarBuffer,
			}),
		).rejects.toThrow();

		const workflowsAfter = await workflowRepo.count();
		const sharedAfter = await sharedRepo.count({ where: { projectId: personalProject.id } });

		expect(workflowsAfter).toBe(workflowsBefore);
		expect(sharedAfter).toBe(sharedBefore);
		expect(emit).not.toHaveBeenCalledWith('workflow-created', expect.anything());
		expect(emit).not.toHaveBeenCalledWith('n8n-package-imported', expect.anything());
	});

	it('saves both workflows and reports one import with the client and login', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const tarBuffer = await buildImportPackageBuffer([
			serializedWorkflow({ id: 'wf-source-1', name: 'First' }),
			serializedWorkflow({ id: 'wf-source-2', name: 'Second' }),
		]);

		const ctx: OperationContext = { security: mock<SecurityContext>({ subIdentityId: 'login-1' }) };
		const emitSpy = vi.spyOn(Container.get(EventService), 'emit');
		const result = await importPackage({
			ctx,
			publicApi: 'editor_ui',
			user: owner,
			packageBuffer: tarBuffer,
		});

		expect(result.workflows).toHaveLength(2);
		expect(result.bindings.credentials).toEqual({});

		const workflowRepo = Container.get(WorkflowRepository);
		const sharedRepo = Container.get(SharedWorkflowRepository);

		expect(await workflowRepo.count()).toBe(2);
		expect(await sharedRepo.count({ where: { projectId: personalProject.id } })).toBe(2);

		const allWorkflows = await workflowRepo.find({ order: { name: 'ASC' } });
		expect(allWorkflows.map((w) => w.sourceWorkflowId)).toEqual(['wf-source-1', 'wf-source-2']);
		const createdEvents = emitSpy.mock.calls.filter(([name]) => name === 'workflow-created');
		const importedEvents = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');

		expect(createdEvents.map(([, payload]) => payload)).toEqual([
			expect.objectContaining({ source: 'import', publicApi: 'editor_ui', loginId: 'login-1' }),
			expect.objectContaining({ source: 'import', publicApi: 'editor_ui', loginId: 'login-1' }),
		]);
		expect(importedEvents).toHaveLength(1);

		const importedPayload = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
		expect(importedPayload.loginId).toBe('login-1');
		expect(importedPayload.workflowIds.slice().sort()).toEqual(['wf-source-1', 'wf-source-2']);
		expect(importedPayload.credentialIds).toEqual({
			matched: [],
			created: [],
			updated: [],
		});
		expect(importedPayload.folderId).toBeNull();
		expect(importedPayload.options.workflowConflictPolicy).toBe(ImportConflictPolicy.Fail);
		expect(importedPayload.options.workflowIdPolicy).toBe(WorkflowIdPolicy.Source);
		expect(importedPayload.options.agentIdPolicy).toBe(WorkflowIdPolicy.Source);
		expect(importedPayload.options.credentialMatchingMode).toBe('id-only');
		expect(importedPayload.options.credentialMissingMode).toBe('must-preexist');
		expect(importedPayload.options.workflowPublishingPolicy).toBe(
			WorkflowPublishingPolicy.PreservePublishedState,
		);
		expect(importedPayload.options.agentPublishingPolicy).toBe(
			WorkflowPublishingPolicy.PreservePublishedState,
		);
		expect(importedPayload.options.dataTableMatchingMode).toBe('by-id');
		expect(importedPayload.options.dataTableMissingMode).toBe('create');
		expect(importedPayload.options.dataTableSchemaConflictPolicy).toBe('keep-existing');
		expect(importedPayload.packageSourceId).toBe('integration-test-source');
		expect(importedPayload.packageVersion).toBe(FORMAT_VERSION);
		expect(importedPayload.counts.workflows).toEqual({
			created: 2,
			updated: 0,
			skipped: 0,
			archived: 0,
			deleted: 0,
		});
	});

	it('rejects a manifest with the obsolete exportedAt field', async () => {
		const owner = await createOwner();

		const tarBuffer = await buildImportPackageBuffer(
			[serializedWorkflow({ id: 'wf-older', name: 'Older' })],
			{ manifestExtras: { exportedAt: '2026-05-18T12:00:00.000Z' } as Partial<PackageManifest> },
		);

		await expect(importPackage({ user: owner, packageBuffer: tarBuffer })).rejects.toThrow(
			'Package manifest failed validation',
		);
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});
});

describe('Package import routing matrix', () => {
	async function singleWorkflowPackage(): Promise<Buffer> {
		return await buildImportPackageBuffer([
			serializedWorkflow({ id: 'wf-routed', name: 'Routed Workflow' }),
		]);
	}

	it('blocks folder import when a matching workflow already exists elsewhere in the project', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const folder = await createFolder(personalProject, { name: 'Target Folder' });

		const firstImport = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-root', name: 'Root Workflow' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});
		expect(firstImport.workflows[0].parentFolderId).toBeNull();

		const workflowRepo = Container.get(WorkflowRepository);
		const countBefore = await workflowRepo.count();

		await expect(
			importPackage({
				user: owner,
				folderId: folder.id,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-root', name: 'Folder Workflow' }),
				]),
				conflictPolicy: ImportConflictPolicy.NewVersion,
				idPolicy: WorkflowIdPolicy.Source,
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('Import blocked'),
			meta: {
				issues: [
					{
						type: 'workflow-folder-conflict',
						sourceWorkflowId: 'wf-root',
						existingWorkflowId: 'wf-root',
						existingParentFolderId: null,
						targetFolderId: folder.id,
						name: 'Root Workflow',
					},
				],
			},
		});

		expect(await workflowRepo.count()).toBe(countBefore);
		const stored = await workflowRepo.findOneOrFail({
			where: { id: 'wf-root' },
			relations: ['parentFolder'],
		});
		expect(stored.name).toBe('Root Workflow');
		expect(stored.parentFolder).toBeNull();
	});

	it.each([
		{ destination: 'personal folder', personal: true, root: false },
		{ destination: 'team project root', personal: false, root: true },
		{ destination: 'team project folder', personal: false, root: false },
	])('imports to the requested $destination', async ({ personal, root }) => {
		const owner = await createOwner();
		const project = personal
			? await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(owner.id)
			: await createTeamProject('Team Project', owner);
		const folder = root ? undefined : await createFolder(project, { name: 'Imports' });
		const result = await importPackage({
			user: owner,
			projectId: personal ? undefined : project.id,
			folderId: folder?.id,
			packageBuffer: await singleWorkflowPackage(),
		});
		const shared = await Container.get(SharedWorkflowRepository).findOneOrFail({
			where: { projectId: project.id },
		});
		expect(shared.role).toBe('workflow:owner');

		const workflow = await Container.get(WorkflowRepository).findOneOrFail({
			where: { name: 'Routed Workflow' },
			relations: ['parentFolder'],
		});
		expect(workflow.parentFolder?.id ?? null).toBe(folder?.id ?? null);
		expect(result.workflows[0]).toMatchObject({
			projectId: project.id,
			parentFolderId: folder?.id ?? null,
			localId: workflow.id,
		});
	});
});

describe('Package import idPolicy: source', () => {
	it('updates the existing workflow in place on re-import, without duplicating', async () => {
		const owner = await createOwner();

		const created = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v1', description: 'From the source' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(created.workflows[0]).toMatchObject({
			localId: 'STILTON',
			sourceWorkflowId: 'STILTON',
			status: 'created',
		});
		const workflowRepo = Container.get(WorkflowRepository);
		expect(await workflowRepo.findOneByOrFail({ id: 'STILTON' })).toMatchObject({
			sourceWorkflowId: 'STILTON',
			description: 'From the source',
		});
		const emit = vi.spyOn(Container.get(EventService), 'emit');
		const reimport = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v2' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(reimport.workflows[0]).toMatchObject({ localId: 'STILTON', status: 'updated' });
		expect(emit).toHaveBeenCalledWith(
			'n8n-package-imported',
			expect.objectContaining({
				counts: expect.objectContaining({
					workflows: { created: 0, updated: 1, skipped: 0, archived: 0, deleted: 0 },
				}),
			}),
		);
		expect(await workflowRepo.count()).toBe(1);
		// The second package has no description, so the update clears the first one.
		expect(await workflowRepo.findOneByOrFail({ id: 'STILTON' })).toMatchObject({
			name: 'Stilton v2',
			description: null,
		});
	});

	it('rejects an invalid source id on an update, and leaves the matched workflow unchanged', async () => {
		const owner = await createOwner();
		const project = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const existing = await seedExistingWorkflow(project, 'Stilton v1', 'a.b');

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'a.b', name: 'Stilton v2' }),
				]),
				conflictPolicy: ImportConflictPolicy.NewVersion,
				idPolicy: WorkflowIdPolicy.Source,
			}),
		).rejects.toThrow('Invalid workflow ids in package: a.b');

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: existing.id });
		expect(stored.name).toBe('Stilton v1');
	});

	it('updates in place when re-imported into the same folder', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const folder = await createFolder(personalProject, { name: 'Imports' });

		await importPackage({
			user: owner,
			folderId: folder.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v1' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const reimport = await importPackage({
			user: owner,
			folderId: folder.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton v2' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			idPolicy: WorkflowIdPolicy.Source,
		});

		expect(reimport.workflows[0]).toMatchObject({
			localId: 'STILTON',
			status: 'updated',
			parentFolderId: folder.id,
		});

		const stored = await Container.get(WorkflowRepository).findOneOrFail({
			where: { id: 'STILTON' },
			relations: ['parentFolder'],
		});
		expect(stored.name).toBe('Stilton v2');
		expect(stored.parentFolder?.id).toBe(folder.id);
	});

	it('blocks the whole package when one source id already exists in a different project', async () => {
		const owner = await createOwner();
		const projectP1 = await createTeamProject('P1', owner);
		const projectP2 = await createTeamProject('P2', owner);

		// STILTON already lives in P1.
		await importPackage({
			user: owner,
			projectId: projectP1.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		const workflowRepo = Container.get(WorkflowRepository);
		const countBefore = await workflowRepo.count();

		// Importing the same id into P2 must fail with an id-conflict issue naming P1.
		await expect(
			importPackage({
				user: owner,
				projectId: projectP2.id,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'GOUDA', name: 'Gouda' }),
					serializedWorkflow({ id: 'STILTON', name: 'Stilton clone' }),
				]),
				idPolicy: WorkflowIdPolicy.Source,
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('Import blocked'),
			meta: {
				issues: [
					{
						type: 'workflow-id-conflict',
						sourceWorkflowId: 'STILTON',
						existingWorkflowId: 'STILTON',
						existingProjectId: projectP1.id,
						isArchived: false,
						name: 'Stilton',
					},
				],
			},
		});

		// Nothing written, not even the free GOUDA, and P1 still owns its workflow.
		expect(await workflowRepo.count()).toBe(countBefore);
		const p1Share = await Container.get(SharedWorkflowRepository).findOneByOrFail({
			workflowId: 'STILTON',
		});
		expect(p1Share.projectId).toBe(projectP1.id);
	});

	it('updates the content and follows the archived state of each re-imported version', async () => {
		const owner = await createOwner();
		await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'STILTON', name: 'Stilton' }),
			]),
			idPolicy: WorkflowIdPolicy.Source,
		});

		// An archived workflow still matches, so each version updates it in place.
		for (const { name, isArchived } of [
			{ name: 'Stilton v2', isArchived: true },
			{ name: 'Stilton v3', isArchived: true },
			{ name: 'Stilton v4', isArchived: false },
		]) {
			const result = await importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'STILTON', name, isArchived }),
				]),
				conflictPolicy: ImportConflictPolicy.NewVersion,
				idPolicy: WorkflowIdPolicy.Source,
			});

			expect(result.workflows).toEqual([
				expect.objectContaining({
					sourceWorkflowId: 'STILTON',
					localId: 'STILTON',
					status: 'updated',
					isArchived,
				}),
			]);
			const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: 'STILTON' });
			expect(stored).toMatchObject({ name, isArchived });
		}
	});
});

describe('Package import workflow conflict policy', () => {
	it.each<ImportConflictPolicy>([ImportConflictPolicy.NewVersion, ImportConflictPolicy.Skip])(
		'%s handles matched and fresh workflows in one package',
		async (conflictPolicy) => {
			const owner = await createOwner();
			const personalProject = await Container.get(
				ProjectRepository,
			).getPersonalProjectForUserOrFail(owner.id);
			const folder = await createFolder(personalProject, { name: 'Existing folder' });
			const existing = await seedExistingWorkflow(
				personalProject,
				'Existing workflow',
				'wf-existing',
				folder,
			);
			await Container.get(WorkflowRepository).update(existing.id, {
				description: 'Existing description',
			});

			const baseNodes = serializedWorkflow({
				id: 'wf-existing',
				name: 'Imported replacement',
			}).nodes;

			const result = await importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({
						id: 'wf-existing',
						name: 'Imported replacement',
						description: 'Imported description',
						nodes: [
							...baseNodes,
							{
								id: 'set-node',
								name: 'Set Data',
								type: 'n8n-nodes-base.set',
								typeVersion: 3,
								position: [200, 0],
								parameters: {},
							},
						],
					}),
					serializedWorkflow({ id: 'wf-fresh', name: 'Fresh workflow' }),
				]),
				conflictPolicy,
			});

			const matchedSummary = result.workflows.find(
				({ sourceWorkflowId }) => sourceWorkflowId === 'wf-existing',
			);
			const freshSummary = result.workflows.find(
				({ sourceWorkflowId }) => sourceWorkflowId === 'wf-fresh',
			);

			expect(matchedSummary).toMatchObject({
				localId: existing.id,
				status: conflictPolicy === ImportConflictPolicy.NewVersion ? 'updated' : 'skipped',
				parentFolderId: folder.id,
			});
			expect(freshSummary).toMatchObject({
				status: 'created',
				name: 'Fresh workflow',
				parentFolderId: null,
			});

			const workflows = await Container.get(WorkflowRepository).find();
			expect(workflows).toHaveLength(2);

			const storedExisting = await Container.get(WorkflowRepository).findOneOrFail({
				where: { id: existing.id },
				relations: ['parentFolder'],
			});
			expect(storedExisting).toMatchObject(
				conflictPolicy === ImportConflictPolicy.NewVersion
					? { name: 'Imported replacement', description: 'Imported description' }
					: { name: 'Existing workflow', description: 'Existing description' },
			);
			// The update path must leave the workflow in its original folder; the
			// handler only patches the response object's `parentFolder`, so assert
			// the persisted row directly rather than trusting that field.
			expect(storedExisting.parentFolder?.id).toBe(folder.id);
		},
	);

	it('new-version reactivates an active workflow and advances its active version', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const active = await createActiveWorkflow({ name: 'Active workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });
		const originalActiveVersionId = active.activeVersionId;
		expect(originalActiveVersionId).not.toBeNull();

		const historyRepo = Container.get(WorkflowHistoryRepository);
		const historyBefore = await historyRepo.count({ where: { workflowId: active.id } });

		const result = await importPackage({
			user: owner,
			// Different nodes than the seeded workflow → saves a new version → republishes.
			// Uses a real trigger node so the reactivation validation passes.
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-active',
					name: 'Active updated',
					// Published in the package and in the target project so preserve-published-state should publish the new version.
					publishedVersionId: WIRE_VERSION_ID,
					nodes: [
						{
							id: 'schedule-trigger',
							name: 'Schedule Trigger',
							type: 'n8n-nodes-base.scheduleTrigger',
							typeVersion: 1,
							position: [0, 0],
							parameters: {},
						},
					],
				}),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
		);
		expect(summary).toMatchObject({
			localId: active.id,
			status: 'updated',
		});
		// A non-null activeVersionId is how the response signals the workflow is published.
		expect(summary?.activeVersionId).toEqual(expect.any(String));
		expect(summary?.activeVersionId).not.toBe(originalActiveVersionId);

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.active).toBe(true);
		expect(stored.activeVersionId).toBe(summary?.activeVersionId);
		expect(stored.activeVersionId).not.toBe(originalActiveVersionId);

		// A new history version was written for the imported content.
		const historyAfter = await historyRepo.count({ where: { workflowId: active.id } });
		expect(historyAfter).toBe(historyBefore + 1);

		// Reactivation went through the active workflow manager.
		expect(activeWorkflowManager.add.mock.calls.map(([id]) => id)).toContain(active.id);
	});

	it.each(['local', 'source'] as const)(
		'reports one conflict for a matching %s ID and imports nothing under fail',
		async (match) => {
			const owner = await createOwner();
			const personalProject = await Container.get(
				ProjectRepository,
			).getPersonalProjectForUserOrFail(owner.id);
			const existing =
				match === 'source'
					? await seedExistingWorkflow(personalProject, 'Existing workflow', 'wf-existing')
					: await createWorkflow({ name: 'Existing workflow' }, personalProject);
			const sourceWorkflowId = match === 'source' ? 'wf-existing' : existing.id;
			const workflowRepo = Container.get(WorkflowRepository);
			const workflowsBefore = await workflowRepo.count();
			const emit = vi.spyOn(Container.get(EventService), 'emit');

			await expect(
				importPackage({
					user: owner,
					packageBuffer: await buildImportPackageBuffer([
						serializedWorkflow({ id: sourceWorkflowId, name: 'Conflicting workflow' }),
						serializedWorkflow({ id: 'wf-fresh', name: 'Fresh workflow' }),
					]),
					conflictPolicy: ImportConflictPolicy.Fail,
					idPolicy: WorkflowIdPolicy.Source,
				}),
			).rejects.toMatchObject({
				message: expect.stringContaining('Import blocked'),
				meta: {
					issues: [
						{
							type: 'workflow-conflict',
							sourceWorkflowId,
							existingWorkflowId: existing.id,
							name: 'Existing workflow',
						},
					],
				},
			});

			expect(await workflowRepo.count()).toBe(workflowsBefore);
			expect(emit).not.toHaveBeenCalledWith('n8n-package-imported', expect.anything());
		},
	);

	it('updates a locally authored workflow by ID on its first re-import', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const original = await createWorkflow({ name: 'Authored here' }, personalProject);

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: original.id, name: 'Updated via re-import' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		expect(result.workflows).toEqual([
			expect.objectContaining({
				sourceWorkflowId: original.id,
				localId: original.id,
				status: 'updated',
			}),
		]);
		expect(result.bindings.workflows).toEqual({ [original.id]: original.id });

		// Updated in place — no duplicate created.
		const workflows = await Container.get(WorkflowRepository).find();
		expect(workflows).toHaveLength(1);
		expect(workflows[0].name).toBe('Updated via re-import');
	});

	it('blocks when duplicate active source workflow matches exist', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const first = await seedExistingWorkflow(personalProject, 'First match', 'wf-ambiguous');
		const second = await seedExistingWorkflow(personalProject, 'Second match', 'wf-ambiguous');

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({ id: 'wf-ambiguous', name: 'Incoming' }),
				]),
				conflictPolicy: ImportConflictPolicy.Skip,
			}),
		).rejects.toMatchObject({
			message: expect.stringContaining('Import blocked'),
			meta: {
				issues: [
					{
						type: 'workflow-lineage-conflict',
						sourceWorkflowId: 'wf-ambiguous',
						projectId: personalProject.id,
						existingWorkflows: [
							{ id: first.id, name: 'First match', isArchived: false },
							{ id: second.id, name: 'Second match', isArchived: false },
						].sort((left, right) => left.id.localeCompare(right.id)),
					},
				],
			},
		});
	});

	it('prefers an active workflow over an archived duplicate source match', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const archived = await seedExistingWorkflow(personalProject, 'Archived match', 'wf-legacy');
		await Container.get(WorkflowRepository).update(archived.id, { isArchived: true });
		const active = await seedExistingWorkflow(personalProject, 'Active match', 'wf-legacy');

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-legacy', name: 'Updated active match' }),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});

		expect(result.workflows[0]).toMatchObject({ localId: active.id, status: 'updated' });
		const workflowRepo = Container.get(WorkflowRepository);
		expect((await workflowRepo.findOneByOrFail({ id: active.id })).name).toBe(
			'Updated active match',
		);
		expect((await workflowRepo.findOneByOrFail({ id: archived.id })).name).toBe('Archived match');
	});
});

describe('Package import rejection cases', () => {
	async function singleWorkflowPackage(): Promise<Buffer> {
		return await buildImportPackageBuffer([serializedWorkflow({ id: 'wf-x', name: 'X' })]);
	}

	it('rejects an unsupported format before content writes', async () => {
		const owner = await createOwner();
		const workflowRepo = Container.get(WorkflowRepository);
		const projectRepo = Container.get(ProjectRepository);
		const projectsBefore = await projectRepo.count();
		const tarBuffer = await buildImportPackageBuffer(
			[serializedWorkflow({ id: 'unsupported-format', name: 'Support' })],
			{ manifestExtras: { packageFormatVersion: '2' as string } as Partial<PackageManifest> },
		);

		const importPromise = importPackage({ user: owner, packageBuffer: tarBuffer });
		await expect(importPromise).rejects.toBeInstanceOf(BadRequestError);
		await expect(importPromise).rejects.toThrow(
			'Package format 2 is not supported. Expected format 1.',
		);
		expect(await workflowRepo.count()).toBe(0);
		expect(await projectRepo.count()).toBe(projectsBefore);
	});

	it('rejects a workflow without its metadata file', async () => {
		const owner = await createOwner();

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer(
					[serializedWorkflow({ id: 'wf-x', name: 'X' })],
					{ workflowMetadata: 'omit' },
				),
			}),
		).rejects.toThrow(/metadata file is missing at workflows\/wf-0\/workflow-metadata\.json/);
	});

	it('rejects a workflow whose metadata file does not match the schema', async () => {
		const owner = await createOwner();

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer(
					[serializedWorkflow({ id: 'wf-x', name: 'X' })],
					{ workflowMetadata: { publishedVersionId: '' } },
				),
			}),
		).rejects.toThrow(/metadata file at workflows\/wf-0\/workflow-metadata\.json failed schema/);
	});

	it('rejects when the requested folder is not in the target project', async () => {
		const owner = await createOwner();
		const teamProject = await createTeamProject('Team Project', owner);
		// Folder lives in a *different* project.
		const otherProject = await createTeamProject('Other Project', owner);
		const strayFolder = await createFolder(otherProject, { name: 'Wrong Place' });

		await expect(
			importPackage({
				user: owner,
				projectId: teamProject.id,
				folderId: strayFolder.id,
				packageBuffer: await singleWorkflowPackage(),
			}),
		).rejects.toThrow(/folder/i);
	});

	it('rejects when the manifest references a workflow file that is not in the tar', async () => {
		const owner = await createOwner();
		const writer = new TarPackageWriter();
		writer.writeFile(
			'manifest.json',
			JSON.stringify({
				packageFormatVersion: FORMAT_VERSION,
				sourceN8nVersion: '1.0.0',
				sourceId: 'integration-test-source',
				workflows: [{ id: 'wf-missing', name: 'Missing', target: 'workflows/nowhere-to-be-found' }],
			}),
		);
		// Intentionally NOT writing workflows/nowhere-to-be-found/workflow.json

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await streamToBuffer(writer.finalize()),
			}),
		).rejects.toThrow(/missing/i);
	});
});

describe('Package import event emission', () => {
	it('records matched and created credential ids on n8n-package-imported', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const firstCredential = await saveOwnedCredential(
			githubCredentialPayload({ name: 'First GitHub' }),
			{ project: personalProject },
		);
		const secondCredential = await saveOwnedCredential(
			githubCredentialPayload({ name: 'Second GitHub' }),
			{ project: personalProject },
		);
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		await importPackage({
			user: owner,
			credentialMissingMode: 'create-stub',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-first-cred',
						name: 'First credential workflow',
						credentialId: firstCredential.id,
						credentialName: firstCredential.name,
					}),
					serializedWorkflowWithCredential({
						id: 'wf-second-cred',
						name: 'Second credential workflow',
						credentialId: secondCredential.id,
						credentialName: secondCredential.name,
					}),
					serializedWorkflowWithCredential({
						id: 'wf-stub-cred',
						name: 'Stub credential workflow',
						credentialId: 'missing-cred',
						credentialName: 'Missing GitHub',
					}),
				],
				{ sourceId: 'credential-audit-test' },
			),
		});

		const importedEvents = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');
		expect(importedEvents).toHaveLength(1);

		const importedPayload = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
		expect(importedPayload.credentialIds.matched).toEqual(
			expect.arrayContaining([firstCredential.id, secondCredential.id]),
		);
		expect(importedPayload.credentialIds.matched).toHaveLength(2);
		expect(importedPayload.credentialIds.created).toHaveLength(1);
		expect(importedPayload.credentialIds.created[0]).toBe('missing-cred');
		expect(importedPayload.credentialIds.updated).toEqual([]);
		expect(importedPayload.counts).toEqual({
			agents: { created: 0, updated: 0, skipped: 0 },
			workflows: {
				created: 3,
				updated: 0,
				skipped: 0,
				archived: 0,
				deleted: 0,
			},
			folders: {
				removed: 0,
			},
			credentials: {
				matched: 2,
				created: 1,
				updated: 0,
				requirements: 3,
			},
			dataTables: {
				matched: 0,
				created: 0,
				updated: 0,
				requirements: 0,
			},
			variables: {
				matched: 0,
				missing: 0,
				created: 0,
				stubbed: 0,
				updated: 0,
				requirements: 0,
			},
			tags: {
				matched: 0,
				created: 0,
				renamed: 0,
				reconciled: 0,
				skipped: 0,
				requirements: 0,
			},
		});
	});

	it('excludes skipped workflow ids from n8n-package-imported payload', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		await seedExistingWorkflow(personalProject, 'Existing workflow', 'wf-existing-skip');
		const eventService = Container.get(EventService);
		const emitSpy = vi.spyOn(eventService, 'emit');

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({ id: 'wf-existing-skip', name: 'Skipped duplicate' }),
				serializedWorkflow({ id: 'wf-new-only', name: 'Fresh workflow' }),
			]),
			conflictPolicy: ImportConflictPolicy.Skip,
		});

		const importedEvents = emitSpy.mock.calls.filter(([name]) => name === 'n8n-package-imported');
		expect(importedEvents).toHaveLength(1);

		const { workflowIds, counts } = importedEvents[0][1] as RelayEventMap['n8n-package-imported'];
		expect(workflowIds).toEqual(['wf-new-only']);
		expect(result.workflows).toContainEqual(
			expect.objectContaining({ status: 'skipped', sourceWorkflowId: 'wf-existing-skip' }),
		);
		expect(counts.workflows).toEqual({
			created: 1,
			updated: 0,
			skipped: 1,
			archived: 0,
			deleted: 0,
		});
	});
});

describe('Package import credential resolution', () => {
	const sourceId = 'credential-resolution-test';

	it('imports when credentials are accessible to the importer', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);

		const ownedCredential = await saveOwnedCredential(
			githubCredentialPayload({ name: 'GitHub Auth' }),
			{
				project: personalProject,
			},
		);
		const globalCredential = await saveCredential(
			githubCredentialPayload({ name: 'Global GitHub', isGlobal: true }),
			{ user: owner, role: 'credential:owner' },
		);

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-with-owned-cred',
						name: 'With owned cred',
						credentialId: ownedCredential.id,
						credentialName: ownedCredential.name,
					}),
					serializedWorkflowWithCredential({
						id: 'wf-with-global-cred',
						name: 'With global cred',
						credentialId: globalCredential.id,
						credentialName: globalCredential.name,
					}),
				],
				{ sourceId },
			),
		});

		expect(result.bindings.credentials).toEqual({
			[ownedCredential.id]: ownedCredential.id,
			[globalCredential.id]: globalCredential.id,
		});
		expect(await Container.get(WorkflowRepository).count()).toBe(2);
	});

	it('should succeed when importing workflows with explicit credential bindings', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const targetCredential = await saveOwnedCredential(
			githubCredentialPayload({ name: 'Target GitHub' }),
			{
				project: personalProject,
			},
		);

		const result = await importPackage({
			user: owner,
			bindings: { credentials: new Map([['source-credential', targetCredential.id]]) },
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-bound-cred',
						name: 'With bound cred',
						credentialId: 'source-credential',
						credentialName: 'Source GitHub',
					}),
				],
				{ sourceId },
			),
		});

		expect(result.bindings.credentials).toEqual({
			'source-credential': targetCredential.id,
		});

		const workflow = await Container.get(WorkflowRepository).findOneOrFail({
			where: { name: 'With bound cred' },
		});
		expect(workflow.nodes[0].credentials?.[PACKAGE_GITHUB_CREDENTIAL_TYPE]?.id).toBe(
			targetCredential.id,
		);
	});

	it('blocks an explicit credential binding whose target type differs from the requirement', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		// The bound target is a real, accessible credential — but a different type
		// than the workflow node's githubApi slot requires.
		const mismatchedCredential = await saveOwnedCredential(
			randomCredentialPayload({ type: 'slackApi' }),
			{ project: personalProject },
		);

		await expect(
			importPackage({
				user: owner,
				bindings: { credentials: new Map([['source-credential', mismatchedCredential.id]]) },
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflowWithCredential({
							id: 'wf-wrong-type-binding',
							name: 'Wrong type binding',
							credentialId: 'source-credential',
							credentialName: 'Source GitHub',
						}),
					],
					{ sourceId },
				),
			}),
		).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					expect.objectContaining({
						type: 'credential-unresolved',
						kind: 'type_mismatch',
						sourceId: 'source-credential',
						targetId: mismatchedCredential.id,
						expectedType: PACKAGE_GITHUB_CREDENTIAL_TYPE,
						actualType: 'slackApi',
					}),
				]),
			},
		});

		// The import is gated before anything is written.
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});

	it('reports mixed unknown_type and not_found failures in one response', async () => {
		const owner = await createOwner();

		await expect(
			importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflowWithCredential({
							id: 'wf-unknown-type',
							name: 'Unknown Type',
							credentialId: 'cred-unknown',
							credentialName: 'Bad Type',
							credentialType: 'totallyUnknownCredentialType',
						}),
						serializedWorkflowWithCredential({
							id: 'wf-missing',
							name: 'Missing',
							credentialId: 'missing-a',
							credentialName: 'A',
						}),
					],
					{ sourceId },
				),
			}),
		).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					expect.objectContaining({
						type: 'credential-unresolved',
						kind: 'unknown_type',
						sourceId: 'cred-unknown',
					}),
					expect.objectContaining({
						type: 'credential-unresolved',
						kind: 'not_found',
						sourceId: 'missing-a',
					}),
				]),
			},
		});

		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});
});

describe('ImportPipeline credential matching modes', () => {
	const sourceId = 'credential-matching-mode-test';
	const SOURCE_CRED_ID = 'src-cred';
	const MATCHING_NAME = 'QA GitHub';

	async function setUpdatedAt(credentialId: string, iso: string) {
		await Container.get(CredentialsRepository).update(credentialId, { updatedAt: new Date(iso) });
	}

	async function importWithMode(params: {
		user: Awaited<ReturnType<typeof createOwner>>;
		projectId?: string;
		credentialMatchingMode: ImportPackageRequest['credentialMatchingMode'];
		workflowId: string;
		credentialName?: string;
	}) {
		return await importPackage({
			user: params.user,
			projectId: params.projectId,
			credentialMatchingMode: params.credentialMatchingMode,
			credentialMissingMode: 'must-preexist',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: params.workflowId,
						name: params.workflowId,
						credentialId: SOURCE_CRED_ID,
						credentialName: params.credentialName ?? 'Source GitHub',
					}),
				],
				{ sourceId },
			),
		});
	}

	const expectNotFound = async (promise: Promise<unknown>) =>
		await expect(promise).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					expect.objectContaining({
						type: 'credential-unresolved',
						kind: 'not_found',
						sourceId: SOURCE_CRED_ID,
					}),
				]),
			},
		});

	describe('name-and-type', () => {
		it('binds to the most recently updated candidate when several share the same name and type', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			const older = await saveOwnedCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				project: teamProject,
			});
			const newer = await saveOwnedCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				project: teamProject,
			});
			await setUpdatedAt(older.id, '2024-01-01T00:00:00.000Z');
			await setUpdatedAt(newer.id, '2024-06-01T00:00:00.000Z');

			const first = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'name-and-type',
				workflowId: 'wf-tie-1',
				credentialName: MATCHING_NAME,
			});
			expect(first.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: newer.id });
			expect(first.credentials).toEqual({
				matched: [SOURCE_CRED_ID],
				stubbed: [],
				seeded: [],
				incomplete: [],
				updated: [],
			});

			// Bumping the older credential's updatedAt past the newer one flips the winner
			await setUpdatedAt(older.id, '2024-12-01T00:00:00.000Z');
			const second = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'name-and-type',
				workflowId: 'wf-tie-2',
				credentialName: MATCHING_NAME,
			});
			expect(second.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: older.id });
		});
	});

	describe('scope priority (owned > shared-in > global)', () => {
		it('prefers the target-project-owned credential over shared-in and global, even when it is the oldest', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const teamProject = await createTeamProject('Team Project', owner);

			const owned = await saveOwnedCredential(githubCredentialPayload({ name: 'Owned' }), {
				project: teamProject,
			});
			await setUpdatedAt(owned.id, '2024-01-01T00:00:00.000Z');

			const shared = await saveCredential(githubCredentialPayload({ name: 'Shared' }), {
				user: member,
				role: 'credential:owner',
			});
			await shareCredentialWithProjects(shared, [teamProject]);
			await setUpdatedAt(shared.id, '2024-06-01T00:00:00.000Z');

			const global = await saveCredential(
				githubCredentialPayload({ name: 'Global', isGlobal: true }),
				{ user: member, role: 'credential:owner' },
			);
			await setUpdatedAt(global.id, '2024-12-01T00:00:00.000Z');

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				workflowId: 'wf-scope-owned',
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: owned.id });
		});

		it('falls back to a credential shared into the target project over a newer global one when none is owned', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const teamProject = await createTeamProject('Team Project', owner);

			const shared = await saveCredential(githubCredentialPayload({ name: 'Shared' }), {
				user: member,
				role: 'credential:owner',
			});
			await shareCredentialWithProjects(shared, [teamProject]);
			await setUpdatedAt(shared.id, '2024-01-01T00:00:00.000Z');
			const global = await saveCredential(
				githubCredentialPayload({ name: 'Global', isGlobal: true }),
				{ user: member, role: 'credential:owner' },
			);
			await setUpdatedAt(global.id, '2024-12-01T00:00:00.000Z');

			const result = await importWithMode({
				user: owner,
				projectId: teamProject.id,
				credentialMatchingMode: 'type-only',
				workflowId: 'wf-scope-shared',
			});

			expect(result.bindings.credentials).toEqual({ [SOURCE_CRED_ID]: shared.id });
		});

		it('does not match a credential that only lives in another project (importing into a team project)', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const teamProject = await createTeamProject('Team Project', owner);
			// A matching-name/type credential owned by the member's personal project,
			// neither shared into the team project nor global — out of reach for the
			// team project import.
			await saveCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				user: member,
				role: 'credential:owner',
			});

			await expectNotFound(
				importWithMode({
					user: owner,
					projectId: teamProject.id,
					credentialMatchingMode: 'name-and-type',
					workflowId: 'wf-scope-isolated',
					credentialName: MATCHING_NAME,
				}),
			);
			expect(await Container.get(WorkflowRepository).count()).toBe(0);
		});
	});

	describe('id-only (default) is unchanged', () => {
		it('does not fall back to name/type matching for a credential whose id differs', async () => {
			const owner = await createOwner();
			const teamProject = await createTeamProject('Team Project', owner);
			await saveOwnedCredential(githubCredentialPayload({ name: MATCHING_NAME }), {
				project: teamProject,
			});

			await expectNotFound(
				importWithMode({
					user: owner,
					projectId: teamProject.id,
					credentialMatchingMode: 'id-only',
					workflowId: 'wf-id-only',
					credentialName: MATCHING_NAME,
				}),
			);
			expect(await Container.get(WorkflowRepository).count()).toBe(0);
		});
	});
});

describe('credential-missing-mode: create-stub', () => {
	const sourceId = 'create-stub-test';

	it('creates one stub credential and binds it in every workflow that uses the missing credential', async () => {
		const owner = await createOwner();

		const request = {
			user: owner,
			credentialMissingMode: 'create-stub' as const,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-a',
						name: 'Workflow A',
						credentialId: 'shared-missing',
						credentialName: 'Shared Missing',
					}),
					serializedWorkflowWithCredential({
						id: 'wf-b',
						name: 'Workflow B',
						credentialId: 'shared-missing',
						credentialName: 'Shared Missing',
					}),
				],
				{ sourceId },
			),
		};
		const result = await importPackage(request);

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: ['shared-missing'],
			seeded: [],
			incomplete: [],
			updated: [],
		});
		expect(result.bindings.credentials).toEqual({ 'shared-missing': 'shared-missing' });
		expect(await Container.get(CredentialsRepository).find()).toEqual([
			expect.objectContaining({ id: 'shared-missing' }),
		]);
		const workflows = await Container.get(WorkflowRepository).find();
		expect(
			workflows.map(({ nodes }) => nodes[0].credentials?.[PACKAGE_GITHUB_CREDENTIAL_TYPE]?.id),
		).toEqual(['shared-missing', 'shared-missing']);
		const repeated = await importPackage({
			...request,
			conflictPolicy: ImportConflictPolicy.NewVersion,
		});
		expect(repeated.credentials).toMatchObject({ matched: ['shared-missing'], stubbed: [] });
		expect(repeated.bindings.credentials).toEqual({ 'shared-missing': 'shared-missing' });
		expect(await Container.get(CredentialsRepository).count()).toBe(1);
	});

	it.each(['create-stub', 'create-with-values'] as const)(
		'requires the credential:create scope when %s creates a credential, and writes nothing without it',
		async (credentialMissingMode) => {
			const owner = await createOwner();
			const packageBuffer = await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-missing-cred',
						name: 'Missing cred workflow',
						credentialId: 'missing-cred',
						credentialName: 'Missing GitHub',
					}),
				],
				{ sourceId },
			);

			await expect(
				importPackage({
					user: owner,
					credentialMissingMode,
					apiKeyScopes: ['workflow:import'],
					packageBuffer,
				}),
			).rejects.toThrow(ForbiddenError);
			expect(await Container.get(CredentialsRepository).count()).toBe(0);
			expect(await Container.get(WorkflowRepository).count()).toBe(0);

			const result = await importPackage({
				user: owner,
				credentialMissingMode,
				apiKeyScopes: ['workflow:import', 'credential:create'],
				packageBuffer,
			});
			expect(result.credentials.stubbed).toEqual(['missing-cred']);
		},
	);
});

describe('credential-missing-mode: create-with-values', () => {
	const sourceId = 'create-with-values-test';
	beforeEach(async () => {
		await Container.get(SecretsProviderConnectionRepository).save({
			providerKey: 'github',
			type: 'dummy',
			encryptedSettings: '{}',
		});
	});
	afterEach(() => licenseMocker.reset());

	it('lists a credential as incomplete when its package data has no completeness flag', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-seeded',
						name: 'Seeded cred workflow',
						credentialId: 'missing-cred',
						credentialName: 'Missing GitHub',
					}),
				],
				{
					sourceId,
					credentials: [
						{
							id: 'missing-cred',
							name: 'Missing GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: '={{ $secrets.github.token }}' },
						},
					],
				},
			),
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: [],
			seeded: [],
			incomplete: ['missing-cred'],
			updated: [],
		});

		const targetId = result.bindings.credentials['missing-cred'];
		const stored = await Container.get(CredentialsRepository).findOneByOrFail({ id: targetId });
		const decrypted = await new Credentials(
			{ id: stored.id, name: stored.name },
			stored.type,
			stored.data,
		).getData();
		expect(decrypted).toEqual({ accessToken: '={{ $secrets.github.token }}' });
	});

	it('rejects seeded external-secret data when the user lacks externalSecret:list', async () => {
		const member = await createMember();

		await expect(
			importPackage({
				user: member,
				credentialMissingMode: 'create-with-values',
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflowWithCredential({
							id: 'wf-seeded',
							name: 'Seeded cred workflow',
							credentialId: 'missing-cred',
							credentialName: 'Missing GitHub',
						}),
					],
					{
						sourceId,
						credentials: [
							{
								id: 'missing-cred',
								name: 'Missing GitHub',
								type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
								data: { accessToken: '={{ $secrets.github.token }}' },
							},
						],
					},
				),
			}),
		).rejects.toThrow('Lacking permissions to reference external secrets in credentials');
		expect(await Container.get(CredentialsRepository).count()).toBe(0);
		expect(await Container.get(WorkflowRepository).count()).toBe(0);
	});

	it('publishes workflows with seeded credentials but blocks those with fallback stubs', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-seeded',
						name: 'Seeded',
						publishedVersionId: WIRE_VERSION_ID,
						nodes: [...scheduleTriggerNodes(), credentialNode('seeded-cred', 'Seeded GitHub')],
					}),
					serializedWorkflow({
						id: 'wf-stubbed',
						name: 'Stubbed',
						publishedVersionId: WIRE_VERSION_ID,
						nodes: [
							...scheduleTriggerNodes(),
							{ ...credentialNode('bare-cred', 'Bare GitHub'), id: 'http-node-2' },
						],
					}),
				],
				{
					sourceId,
					credentials: [
						{
							id: 'seeded-cred',
							name: 'Seeded GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: '={{ $secrets.github.token }}' },
							dataIsComplete: true,
						},
					],
				},
			),
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: ['bare-cred'],
			seeded: ['seeded-cred'],
			incomplete: [],
			updated: [],
		});

		const seeded = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-seeded',
		);
		const stubbed = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-stubbed',
		);
		expect(seeded?.publishing).toEqual({ state: 'published' });
		expect(stubbed?.publishing).toEqual({ state: 'blocked', blockedReason: 'stub-credential' });
	});

	it('blocks publishing a workflow whose credential the import created from partial package data', async () => {
		licenseMocker.enable('feat:projectRole:admin');
		licenseMocker.setQuota('quota:maxTeamProjects', 100);
		const owner = await createOwner();
		const project = await createTeamProject('Partial data', owner);
		const credential = await saveOwnedCredential(
			{
				name: 'Header Auth',
				type: 'httpHeaderAuth',
				data: { name: 'X-Auth', value: '={{ $secrets.github.token }}' },
			},
			{ project },
		);
		await buildWorkflowReferencingCredential({ name: 'Uses header auth', project, credential });
		const { stream } = await Container.get(N8nPackagesService).exportPackage({
			user: owner,
			projectIds: [project.id],
		});
		const packageBuffer = await streamToBuffer(stream);

		await testDb.truncate([
			'Folder',
			'Project',
			'ProjectRelation',
			'SharedWorkflow',
			'WorkflowEntity',
			'SharedCredentials',
			'CredentialsEntity',
		]);
		const importer = await createOwner();

		const result = await importPackage({
			user: importer,
			packageBuffer,
			credentialMissingMode: 'create-with-values',
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			variableParentPolicy: undefined,
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: [],
			seeded: [],
			incomplete: [credential.id],
			updated: [],
		});
		expect(result.workflows[0]?.publishing).toEqual({
			state: 'blocked',
			blockedReason: 'incomplete-credential',
		});
	});

	it('reports an empty stub or a missing node type before an incomplete credential', async () => {
		const owner = await createOwner();
		const incompleteNode = credentialNode('incomplete-cred', 'Incomplete GitHub');

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			missingNodeTypeMode: 'import-anyway',
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-stub',
						name: 'Stub',
						nodes: [
							...scheduleTriggerNodes(),
							incompleteNode,
							{ ...credentialNode('bare-cred', 'Bare GitHub'), id: 'http-node-2', name: 'HTTP 2' },
						],
					}),
					serializedWorkflow({
						id: 'wf-unknown',
						name: 'Unknown node type',
						nodes: [...scheduleTriggerNodes(), incompleteNode, unknownNode()],
					}),
				],
				{
					sourceId,
					credentials: [
						{
							id: 'incomplete-cred',
							name: 'Incomplete GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: '={{ $secrets.github.token }}' },
							dataIsComplete: false,
						},
					],
				},
			),
		});

		expect(result.credentials).toEqual({
			matched: [],
			stubbed: ['bare-cred'],
			seeded: [],
			incomplete: ['incomplete-cred'],
			updated: [],
		});
		const publishingOf = (id: string) =>
			result.workflows.find(({ sourceWorkflowId }) => sourceWorkflowId === id)?.publishing;
		expect(publishingOf('wf-stub')).toEqual({ state: 'blocked', blockedReason: 'stub-credential' });
		expect(publishingOf('wf-unknown')).toEqual({
			state: 'blocked',
			blockedReason: 'missing-node-type',
		});
	});

	it('drops a literal value from bundled credential data and creates the credential as a stub', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-leak',
						name: 'Leaky workflow',
						credentialId: 'leaky-cred',
						credentialName: 'Leaky GitHub',
					}),
				],
				{
					sourceId,
					credentials: [
						{
							id: 'leaky-cred',
							name: 'Leaky GitHub',
							type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
							data: { accessToken: 'ghp_literal_secret' },
						},
					],
				},
			),
		});

		// The literal never reaches the destination, so no package data is left to seed from.
		expect(result.credentials.stubbed).toEqual(['leaky-cred']);
		expect(result.credentials.seeded).toEqual([]);
		expect(result.credentials.incomplete).toEqual([]);
		expect(await Container.get(CredentialsRepository).count()).toBe(1);
	});

	it('does not require the credential:create scope when every credential resolves', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const credential = await saveOwnedCredential(githubCredentialPayload({ name: 'GitHub' }), {
			project: personalProject,
		});

		const result = await importPackage({
			user: owner,
			credentialMissingMode: 'create-with-values',
			apiKeyScopes: ['workflow:import'],
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflowWithCredential({
						id: 'wf-resolved-cred',
						name: 'Resolved cred workflow',
						credentialId: credential.id,
						credentialName: credential.name,
					}),
				],
				{ sourceId },
			),
		});

		expect(result.credentials).toEqual({
			matched: [credential.id],
			stubbed: [],
			seeded: [],
			incomplete: [],
			updated: [],
		});
	});
});

describe('Package import workflow publishing policy', () => {
	it.each([
		{
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
			archived: true,
			sourcePublished: false,
		},
		{
			publishingPolicy: WorkflowPublishingPolicy.MatchSource,
			archived: true,
			sourcePublished: true,
		},
		{
			publishingPolicy: WorkflowPublishingPolicy.UnpublishAll,
			archived: false,
			sourcePublished: false,
		},
		{
			publishingPolicy: WorkflowPublishingPolicy.MatchSource,
			archived: false,
			sourcePublished: false,
		},
		{
			publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
			archived: false,
			sourcePublished: true,
		},
	])(
		'keeps the planned publication action after a state change under $publishingPolicy (archived: $archived)',
		async ({ publishingPolicy, archived, sourcePublished }) => {
			const owner = await createOwner();
			const packageBuffer = await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'planned-workflow',
					name: 'Planned workflow',
					isArchived: archived,
					publishedVersionId: sourcePublished ? WIRE_VERSION_ID : null,
					nodes: scheduleTriggerNodes(),
				}),
			]);
			const seeded = await importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({
						id: 'planned-workflow',
						name: 'Planned workflow',
						isArchived: archived,
						publishedVersionId: sourcePublished ? WIRE_VERSION_ID : null,
						nodes: scheduleTriggerNodes().map((node) => ({
							...node,
							name: 'Initial Schedule Trigger',
						})),
					}),
				]),
			});
			const workflowId = seeded.workflows[0].localId;
			const service = Container.get(WorkflowService);
			const orchestrator = Container.get(ImportOrchestrator);
			const apply = orchestrator.apply.bind(orchestrator);
			let activeVersionId: string | null = null;
			const applySpy = vi.spyOn(orchestrator, 'apply').mockImplementationOnce(async (...args) => {
				if (archived) {
					await service.unarchive(owner, workflowId);
				} else {
					const published = await service.activateWorkflow(owner, workflowId);
					activeVersionId = published.activeVersionId;
				}
				return await apply(...args);
			});
			const result = await importPackage({
				user: owner,
				packageBuffer,
				conflictPolicy: ImportConflictPolicy.NewVersion,
				publishingPolicy,
				apiKeyScopes: archived
					? ['workflow:import', 'workflow:delete']
					: ['workflow:import', 'workflow:activate'],
			});
			expect(applySpy).toHaveBeenCalledOnce();
			expect(result.workflows[0].publishing).toEqual({ state: 'unchanged' });
			const saved = await Container.get(WorkflowRepository).findOneByOrFail({ id: workflowId });
			expect(saved.isArchived).toBe(false);
			expect(saved.activeVersionId).toBe(activeVersionId);
			if (!archived) expect(saved.versionId).not.toBe(activeVersionId);
		},
	);

	it('"publish-all" publishes a draft from the package and keeps it in the target folder', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const folder = await createFolder(personalProject, { name: 'Published imports' });

		const result = await importPackage({
			user: owner,
			folderId: folder.id,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-fresh',
					name: 'Fresh workflow',
					publishedVersionId: null,
					nodes: scheduleTriggerNodes(),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.Fail,
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
		});

		expect(result.workflows).toEqual([
			expect.objectContaining({
				status: 'created',
				parentFolderId: folder.id,
				activeVersionId: expect.any(String),
			}),
		]);
	});

	it.each<
		{ reason: string; nodes: PackageWorkflow['nodes'] } & Pick<
			ImportPackageRequest,
			'credentialMissingMode' | 'missingNodeTypeMode'
		>
	>([
		{
			reason: 'stub-credential',
			credentialMissingMode: 'create-stub',
			missingNodeTypeMode: 'fail',
			nodes: [credentialNode('missing-cred', 'Missing GitHub')],
		},
		{
			reason: 'incomplete-credential',
			credentialMissingMode: 'create-with-values',
			missingNodeTypeMode: 'fail',
			nodes: [credentialNode('incomplete-cred', 'Incomplete GitHub')],
		},
		{
			reason: 'missing-node-type',
			credentialMissingMode: 'must-preexist',
			missingNodeTypeMode: 'import-anyway',
			nodes: [unknownNode()],
		},
	])(
		'keeps the prior published version active when $reason blocks republishing an update',
		async ({ reason, credentialMissingMode, missingNodeTypeMode, nodes }) => {
			const owner = await createOwner();
			const personalProject = await Container.get(
				ProjectRepository,
			).getPersonalProjectForUserOrFail(owner.id);
			const active = await createActiveWorkflow({ name: 'Published workflow' }, personalProject);
			await Container.get(WorkflowRepository).update(active.id, {
				sourceWorkflowId: 'wf-blocked-update',
			});
			const originalActiveVersionId = active.activeVersionId;
			expect(originalActiveVersionId).not.toBeNull();

			const result = await importPackage({
				user: owner,
				credentialMissingMode,
				missingNodeTypeMode,
				conflictPolicy: ImportConflictPolicy.NewVersion,
				publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflow({
							id: 'wf-blocked-update',
							name: 'Published workflow updated',
							publishedVersionId: WIRE_VERSION_ID,
							nodes: [...scheduleTriggerNodes(), ...nodes],
						}),
					],
					{
						credentials: [
							{
								id: 'incomplete-cred',
								name: 'Incomplete GitHub',
								type: PACKAGE_GITHUB_CREDENTIAL_TYPE,
								data: { accessToken: '={{ $vars.githubToken }}' },
								dataIsComplete: false,
							},
						],
					},
				),
			});

			expect(result.workflows).toEqual([
				expect.objectContaining({
					status: 'updated',
					activeVersionId: originalActiveVersionId,
					publishing: { state: 'unchanged', skippedPublishReason: reason },
				}),
			]);
			const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
			expect(stored.activeVersionId).toBe(originalActiveVersionId);
		},
	);

	it.each([
		{
			publishingPolicy: WorkflowPublishingPolicy.MatchSource,
			publishedVersionId: 'live-elsewhere',
		},
		{ publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState, publishedVersionId: null },
	])(
		'keeps the previous version live after importing a draft under $publishingPolicy',
		async ({ publishingPolicy, publishedVersionId }) => {
			const owner = await createOwner();
			const personalProject = await Container.get(
				ProjectRepository,
			).getPersonalProjectForUserOrFail(owner.id);
			const active = await createActiveWorkflow({ name: 'Active workflow' }, personalProject);
			await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });
			const originalActiveVersionId = active.activeVersionId;
			expect(originalActiveVersionId).toEqual(expect.any(String));

			const result = await importPackage({
				user: owner,
				packageBuffer: await buildImportPackageBuffer([
					serializedWorkflow({
						id: 'wf-active',
						name: 'Active updated',
						nodes: scheduleTriggerNodes(),
						publishedVersionId,
					}),
				]),
				conflictPolicy: ImportConflictPolicy.NewVersion,
				publishingPolicy,
			});

			const summary = result.workflows.find(
				({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
			);
			expect(summary?.activeVersionId).toBe(originalActiveVersionId);

			// The package content lands as a draft, but the version that was live stays live.
			const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
			expect(stored.activeVersionId).toBe(originalActiveVersionId);
			expect(stored.versionId).not.toBe(originalActiveVersionId);
		},
	);

	it('"unpublish-all" unpublishes a previously published matched workflow', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow({ name: 'Active workflow' }, personalProject);
		await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-active',
					name: 'Active updated',
					publishedVersionId: WIRE_VERSION_ID,
					nodes: scheduleTriggerNodes(),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.UnpublishAll,
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
		);
		expect(summary?.activeVersionId).toBeNull();

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.active).toBe(false);
		expect(stored.activeVersionId).toBeNull();
	});

	it('"preserve-published-state" republishes on settings-only updates to published workflows', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const active = await createActiveWorkflow(
			{ name: 'Active workflow', settings: { executionOrder: 'v0' } },
			personalProject,
		);
		await Container.get(WorkflowRepository).update(active.id, { sourceWorkflowId: 'wf-active' });

		const baseWorkflow = serializedWorkflow({
			id: 'wf-active',
			name: 'Active workflow',
			publishedVersionId: WIRE_VERSION_ID,
			settings: { executionOrder: 'v1' },
		});

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([baseWorkflow]),
			conflictPolicy: ImportConflictPolicy.NewVersion,
			publishingPolicy: WorkflowPublishingPolicy.PreservePublishedState,
		});

		const summary = result.workflows.find(
			({ sourceWorkflowId }) => sourceWorkflowId === 'wf-active',
		);
		expect(summary?.activeVersionId).toEqual(expect.any(String));
		// The version id does not change, so only the new activation shows the republish.
		expect(activeWorkflowManager.add.mock.calls.map(([id]) => id)).toContain(active.id);

		const stored = await Container.get(WorkflowRepository).findOneByOrFail({ id: active.id });
		expect(stored.active).toBe(true);
		expect(stored.activeVersionId).toEqual(expect.any(String));
	});

	const webhookNodes = (id: string, path: string, httpMethod?: string) => [
		{
			id,
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			webhookId: id,
			parameters: httpMethod ? { path, httpMethod } : { path },
		},
	];

	it('"publish-all" publishes one of two workflows sharing a webhook path and reports the other as failed', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-webhook-a',
					name: 'Webhook A',
					publishedVersionId: null,
					nodes: webhookNodes('wh-a', '/test'),
				}),
				serializedWorkflow({
					id: 'wf-webhook-b',
					name: 'Webhook B',
					publishedVersionId: null,
					nodes: webhookNodes('wh-b', '/test'),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.Fail,
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
		});

		expect(result.workflows).toHaveLength(2);
		expect(
			result.workflows.map(({ status, publishing, activeVersionId }) => ({
				status,
				publishing,
				activeVersionId,
			})),
		).toEqual(
			expect.arrayContaining([
				{
					status: 'created',
					publishing: { state: 'published' },
					activeVersionId: expect.any(String),
				},
				{
					status: 'created',
					publishing: { state: 'failed', error: 'There is a conflict with one of the webhooks.' },
					activeVersionId: null,
				},
			]),
		);
	});

	it('"publish-all" publishes both workflows when they share a webhook path under different methods', async () => {
		const owner = await createOwner();

		const result = await importPackage({
			user: owner,
			packageBuffer: await buildImportPackageBuffer([
				serializedWorkflow({
					id: 'wf-webhook-get',
					name: 'Webhook GET',
					publishedVersionId: null,
					nodes: webhookNodes('wh-get', '/test'),
				}),
				serializedWorkflow({
					id: 'wf-webhook-post',
					name: 'Webhook POST',
					publishedVersionId: null,
					nodes: webhookNodes('wh-post', '/test', 'POST'),
				}),
			]),
			conflictPolicy: ImportConflictPolicy.Fail,
			publishingPolicy: WorkflowPublishingPolicy.PublishAll,
		});

		expect(result.workflows.map(({ publishing }) => publishing)).toEqual([
			{ state: 'published' },
			{ state: 'published' },
		]);
	});
});

describe('Package import missing node type mode', () => {
	const sourceId = 'missing-node-type-mode-test';

	it('fail (default) lists every missing pair and writes nothing', async () => {
		const owner = await createOwner();

		const importPromise = importPackage({
			user: owner,
			// create-stub so the rollback assertion below proves no stub was written either.
			credentialMissingMode: 'create-stub',
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-alpha',
						name: 'Alpha',
						nodes: [...scheduleTriggerNodes(), unknownNode()],
					}),
					serializedWorkflow({
						id: 'wf-beta',
						name: 'Beta',
						nodes: [
							...scheduleTriggerNodes(),
							unknownNode(),
							credentialNode('missing-cred', 'Missing GitHub'),
						],
					}),
					serializedWorkflow({
						id: 'wf-gamma',
						name: 'Gamma',
						// Known node type at a version this instance does not have.
						nodes: [{ ...serializedWorkflow().nodes[0], typeVersion: 9 }],
					}),
				],
				{ sourceId },
			),
		});
		await expect(importPromise).rejects.toBeInstanceOf(UnprocessableRequestError);
		await expect(importPromise).rejects.toMatchObject({
			meta: {
				issues: expect.arrayContaining([
					{
						type: 'missing-node-type',
						nodeType: 'n8n-nodes-community.chatBot',
						typeVersion: 1,
						usedBy: [
							{ kind: 'workflow', id: 'wf-alpha' },
							{ kind: 'workflow', id: 'wf-beta' },
						],
					},
					{
						type: 'missing-node-type',
						nodeType: 'n8n-nodes-base.manualTrigger',
						typeVersion: 9,
						usedBy: [{ kind: 'workflow', id: 'wf-gamma' }],
					},
				]),
			},
		});

		expect(await Container.get(WorkflowRepository).count()).toBe(0);
		expect(await Container.get(CredentialsRepository).count()).toBe(0);
	});

	it.each([WorkflowPublishingPolicy.PublishAll, WorkflowPublishingPolicy.MatchSource])(
		'import-anyway blocks publishing only the affected workflows under %s',
		async (publishingPolicy) => {
			const owner = await createOwner();

			const result = await importPackage({
				user: owner,
				missingNodeTypeMode: 'import-anyway',
				// The affected workflow also gets a stubbed credential: the reported
				// reason must still be missing-node-type (it takes precedence).
				credentialMissingMode: 'create-stub',
				publishingPolicy,
				packageBuffer: await buildImportPackageBuffer(
					[
						serializedWorkflow({
							id: 'wf-ok',
							name: 'Publishable',
							publishedVersionId: WIRE_VERSION_ID,
							nodes: scheduleTriggerNodes(),
						}),
						serializedWorkflow({
							id: 'wf-broken',
							name: 'Missing node type',
							publishedVersionId: WIRE_VERSION_ID,
							nodes: [
								...scheduleTriggerNodes(),
								unknownNode(),
								credentialNode('missing-cred', 'Missing GitHub'),
							],
						}),
					],
					{ sourceId },
				),
			});

			const ok = result.workflows.find(({ sourceWorkflowId }) => sourceWorkflowId === 'wf-ok');
			const broken = result.workflows.find(
				({ sourceWorkflowId }) => sourceWorkflowId === 'wf-broken',
			);

			expect(ok?.activeVersionId).toEqual(expect.any(String));
			expect(ok?.publishing).toEqual({ state: 'published' });
			expect(broken?.activeVersionId).toBeNull();
			expect(broken?.publishing).toEqual({
				state: 'blocked',
				blockedReason: 'missing-node-type',
			});
		},
	);

	it('fail ignores missing node types in workflows the conflict policy skips', async () => {
		const owner = await createOwner();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			owner.id,
		);
		const existing = await createWorkflow({ name: 'Already there' }, personalProject);
		await Container.get(WorkflowRepository).update(existing.id, {
			sourceWorkflowId: 'wf-skipped-broken',
		});

		const result = await importPackage({
			user: owner,
			conflictPolicy: ImportConflictPolicy.Skip,
			packageBuffer: await buildImportPackageBuffer(
				[
					serializedWorkflow({
						id: 'wf-skipped-broken',
						name: 'Already there',
						nodes: [...scheduleTriggerNodes(), unknownNode()],
					}),
					serializedWorkflow({ id: 'wf-clean', name: 'Clean', nodes: scheduleTriggerNodes() }),
				],
				{ sourceId },
			),
		});

		expect(result.workflows).toHaveLength(2);
		expect(
			result.workflows.find(({ sourceWorkflowId }) => sourceWorkflowId === 'wf-skipped-broken')
				?.status,
		).toBe('skipped');
		expect(
			result.workflows.find(({ sourceWorkflowId }) => sourceWorkflowId === 'wf-clean')?.status,
		).toBe('created');
	});
});
