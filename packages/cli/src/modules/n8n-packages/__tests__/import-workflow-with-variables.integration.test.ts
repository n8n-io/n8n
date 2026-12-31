import { LicenseState } from '@n8n/backend-common';
import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { Project, User } from '@n8n/db';
import { VariablesRepository, WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';

import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { type ConflictError, ForbiddenError } from '@n8n/errors';
import { VariableCountLimitReachedError } from '@/errors/variable-count-limit-reached.error';
import { WorkflowCreationService } from '@/workflows/workflow-creation.service';
import { createCustomRoleWithScopeSlugs } from '@test-integration/db/roles';
import { createMember, createOwner } from '@test-integration/db/users';
import { createProjectVariable, createVariable } from '@test-integration/db/variables';
import { LicenseMocker } from '@test-integration/license';
import { initNodeTypes } from '@test-integration/utils';

import { N8nPackagesService } from '../n8n-packages.service';
import { importPackageRequest } from './fixtures/import-request';
import { ImportOrchestrator, type ImportOrchestrationInput } from '../engine/import-orchestrator';
import type { ImportPackageRequest } from '../n8n-packages.types';
import type { PackageRequirementConsumer } from '../spec/requirements.schema';
import { streamToBuffer } from './utils/tar-support';
import { buildWorkflowReferencingVariables } from './utils/test-builders';

let service: N8nPackagesService;
let variablesRepository: VariablesRepository;
let workflowRepository: WorkflowRepository;
let variablesService: VariablesService;

const licenseMocker = new LicenseMocker();

beforeAll(async () => {
	await testModules.loadModules(['n8n-packages']);
	await testDb.init();
	await initNodeTypes();
	licenseMocker.mockLicenseState(Container.get(LicenseState));
	service = Container.get(N8nPackagesService);
	variablesRepository = Container.get(VariablesRepository);
	workflowRepository = Container.get(WorkflowRepository);
	variablesService = Container.get(VariablesService);
});

afterAll(async () => {
	await testDb.terminate();
});

beforeEach(async () => {
	await testDb.truncate([
		'WorkflowEntity',
		'SharedWorkflow',
		'Variables',
		'ProjectRelation',
		'Project',
	]);
	await variablesService.updateCache();
});

type ImportParams = { user: User; projectId?: string; packageBuffer: Buffer } & Partial<
	Omit<ImportPackageRequest, 'user' | 'projectId' | 'packageBuffer'>
>;

/** A member who may import workflows into the project, but may only list and read its variables. */
async function memberWithReadOnlyVariables(project: Project) {
	const member = await createMember();
	const role = await createCustomRoleWithScopeSlugs(
		[
			'project:read',
			'project:list',
			'workflow:create',
			'workflow:read',
			'workflow:update',
			'workflow:import',
			'workflow:list',
			'folder:read',
			'folder:list',
			'projectVariable:list',
			'projectVariable:read',
		],
		{ roleType: 'project' },
	);
	await linkUserToProject(member, project, role.slug);
	return member;
}

async function importPackage(params: ImportParams) {
	return await service.importPackage(
		importPackageRequest({ variableParentPolicy: 'project', ...params }),
	);
}

async function exportWorkflowPackage(
	user: User,
	workflowId: string,
	includeVariableValues = true,
): Promise<Buffer> {
	const { stream } = await service.exportPackage({
		user,
		workflowIds: [workflowId],
		includeVariableValues,
	});
	const packageBuffer = await streamToBuffer(stream);
	await workflowRepository.delete(workflowId);
	return packageBuffer;
}

async function variablesInProject(projectId: string) {
	return await variablesRepository.find({
		where: { project: { id: projectId } },
		relations: { project: true },
	});
}

async function variableLayout() {
	const rows = await variablesRepository.find({ relations: { project: true } });
	return rows.map((v) => ({ key: v.key, scope: v.project?.id ?? 'global', value: v.value }));
}

async function packageReferencing(
	owner: User,
	sourceValue: string,
	{ includeVariableValues = true } = {},
) {
	const sourceProject = await createTeamProject('Source', owner);
	await createProjectVariable('API_URL', sourceValue, sourceProject);
	const workflow = await buildWorkflowReferencingVariables({
		name: 'Workflow with vars',
		project: sourceProject,
		variableNames: ['API_URL'],
	});
	return {
		sourceProject,
		workflow,
		packageBuffer: await exportWorkflowPackage(owner, workflow.id, includeVariableValues),
	};
}

describe('variable error consumers', () => {
	afterEach(() => {
		licenseMocker.reset();
	});

	it('keeps Agents and workflows with the same ID in missing, conflict, and quota errors', async () => {
		const usedBy: PackageRequirementConsumer[] = [
			{ kind: 'agent', id: 'shared-id' },
			{ kind: 'workflow', id: 'shared-id' },
		];
		licenseMocker.reset();
		licenseMocker.enable('feat:variables');
		licenseMocker.setQuota('quota:maxVariables', 2);
		const owner = await createOwner();
		const project = await createTeamProject('Target', owner);
		await createProjectVariable('CONFLICT', 'target-value', project);
		await createProjectVariable('MATCHED', 'same-value', project);
		const orchestrator = Container.get(ImportOrchestrator);
		const input: ImportOrchestrationInput = {
			context: { user: owner, projectId: project.id, folderId: null, publicApi: false },
			folders: [],
			workflows: [],
			credentialRequest: {
				requirements: [],
				matchingMode: 'id-only',
				missingMode: 'must-preexist',
				conflictPolicy: 'keep-existing',
				updateScope: { projectIds: new Set([project.id]) },
			},
			dataTableRequest: {
				requirements: [],
				packageDataTables: [],
				matchingMode: 'by-id',
				missingMode: 'create',
				schemaConflictPolicy: 'keep-existing',
			},
			tagRequest: { requirements: [], missingMode: 'create', conflictPolicy: 'skip' },
			variableRequest: {
				requirements: [
					{ name: 'API_URL', globalPlacement: false, usedBy },
					{
						name: 'CONFLICT',
						globalPlacement: false,
						packageValue: 'package-value',
						usedBy,
					},
					{
						name: 'MATCHED',
						globalPlacement: false,
						packageValue: 'same-value',
						usedBy: [{ kind: 'workflow', id: 'unrelated' }],
					},
				],
				missingMode: 'must-preexist',
				conflictPolicy: 'fail',
			},
			options: {
				conflictPolicy: 'fail',
				publishingPolicy: 'preserve-published-state',
				idPolicy: 'source',
				missingNodeTypeMode: 'fail',
				folderConflictPolicy: 'merge',
				overwriteDeletionPolicy: 'archive',
			},
			checkRootPlacement: false,
		};

		const blockedPlan = await orchestrator.plan(input);
		await expect(
			orchestrator.assertNotBlocked([blockedPlan], { apiKeyScopes: undefined }),
		).rejects.toMatchObject({
			meta: {
				issues: [
					{ type: 'variable-unresolved', name: 'API_URL', usedBy },
					{ type: 'variable-conflict', name: 'CONFLICT', projectId: project.id, usedBy },
				],
			},
		});

		const creationPlan = await orchestrator.plan({
			...input,
			variableRequest: {
				...input.variableRequest,
				missingMode: 'create-stub',
				conflictPolicy: 'keep-existing',
			},
		});
		await expect(
			orchestrator.assertNotBlocked([creationPlan], { apiKeyScopes: undefined }),
		).rejects.toMatchObject({
			meta: {
				issues: [
					{
						type: 'variable-limit-exceeded',
						limit: 2,
						remaining: 0,
						requested: 1,
						names: ['API_URL'],
						usedBy,
					},
				],
			},
		});
	});
});

describe('workflow package import — with variables', () => {
	describe('do-nothing missing mode', () => {
		it('imports the workflow, reports the missing name as a warning, and needs no variable:create', async () => {
			const owner = await createOwner();
			const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com');
			const targetProject = await createTeamProject('Target', owner);

			const variablesBefore = await variablesRepository.count();

			const result = await importPackage({
				user: owner,
				projectId: targetProject.id,
				packageBuffer,
				apiKeyScopes: ['workflow:import'],
				variableMissingMode: 'do-nothing',
			});

			expect(result.workflows).toHaveLength(1);
			expect(result.workflows[0].status).toBe('created');
			expect(result.variables).toEqual({
				matched: [],
				missing: ['API_URL'],
				created: [],
				stubbed: [],
				updated: [],
			});
			expect(await variablesRepository.count()).toBe(variablesBefore);
			expect(await variablesInProject(targetProject.id)).toEqual([]);
			expect(await workflowRepository.count()).toBe(1);
		});
	});

	describe('must-preexist missing mode', () => {
		it('blocks the import and writes nothing when a referenced variable is unresolved', async () => {
			const owner = await createOwner();
			const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com');
			const targetProject = await createTeamProject('Target', owner);

			const workflowsBefore = await workflowRepository.count();

			await expect(
				importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableMissingMode: 'must-preexist',
				}),
			).rejects.toMatchObject({
				message: /Import blocked/,
				meta: {
					issues: [expect.objectContaining({ type: 'variable-unresolved', name: 'API_URL' })],
				},
			});

			expect(await workflowRepository.count()).toBe(workflowsBefore);
			expect(await variablesInProject(targetProject.id)).toEqual([]);
		});

		it('resolves both project and global variables without creating copies', async () => {
			const owner = await createOwner();
			const source = await createTeamProject('Source', owner);
			const target = await createTeamProject('Target', owner);
			await createProjectVariable('API_URL', 'source', source);
			await createProjectVariable('API_URL', 'target', target);
			await createVariable('REGION', 'global');
			const workflow = await buildWorkflowReferencingVariables({
				name: 'Workflow with vars',
				project: source,
				variableNames: ['API_URL', 'REGION'],
			});
			const result = await importPackage({
				user: owner,
				projectId: target.id,
				packageBuffer: await exportWorkflowPackage(owner, workflow.id),
				variableMissingMode: 'must-preexist',
			});
			expect(result.workflows[0].status).toBe('created');
			expect(result.variables.matched.slice().sort()).toEqual(['API_URL', 'REGION']);
			expect(await variablesInProject(target.id)).toMatchObject([
				{ key: 'API_URL', value: 'target' },
			]);
			expect(await variablesRepository.count()).toBe(3);
		});
	});

	describe('variable creation', () => {
		beforeEach(() => {
			licenseMocker.reset();
			licenseMocker.enable('feat:variables');
		});

		it.each([
			{ mode: 'create-stub', value: '' },
			{ mode: 'create-with-value', value: 'https://source.example.com' },
		] as const)('uses the personal project for $mode without a target', async ({ mode, value }) => {
			const owner = await createOwner();
			const { sourceProject, packageBuffer } = await packageReferencing(
				owner,
				'https://source.example.com',
			);
			const member = await createMember();
			const result = await importPackage({
				user: member,
				packageBuffer,
				variableMissingMode: mode,
			});
			const personal = await getPersonalProject(member);
			expect(result.variables[mode === 'create-stub' ? 'stubbed' : 'created']).toEqual(['API_URL']);
			const layout = await variableLayout();
			expect(layout).toHaveLength(2);
			expect(layout).toEqual(
				expect.arrayContaining([
					{ key: 'API_URL', scope: sourceProject.id, value: 'https://source.example.com' },
					{ key: 'API_URL', scope: personal.id, value },
				]),
			);
		});

		it.each([
			{ mode: 'create-stub', placement: 'project', value: '' },
			{ mode: 'create-stub', placement: 'global', value: '' },
			{ mode: 'create-with-value', placement: 'project', value: 'source' },
			{ mode: 'create-with-value', placement: 'global', value: 'source' },
		] as const)('creates a $placement variable with $mode', async ({ mode, placement, value }) => {
			const owner = await createOwner();
			const { sourceProject, packageBuffer } = await packageReferencing(owner, 'source');
			const target = await createTeamProject('Target', owner);
			const result = await importPackage({
				user: owner,
				projectId: target.id,
				packageBuffer,
				variableMissingMode: mode,
				variableParentPolicy: placement,
				apiKeyScopes: ['workflow:import', 'variable:create'],
			});
			expect(result.workflows[0].status).toBe('created');
			expect(result.variables).toEqual({
				matched: [],
				missing: [],
				updated: [],
				created: mode === 'create-with-value' ? ['API_URL'] : [],
				stubbed: mode === 'create-stub' ? ['API_URL'] : [],
			});
			const layout = await variableLayout();
			expect(layout).toHaveLength(2);
			expect(layout).toEqual(
				expect.arrayContaining([
					{ key: 'API_URL', scope: sourceProject.id, value: 'source' },
					{ key: 'API_URL', scope: placement === 'global' ? 'global' : target.id, value },
				]),
			);
		});

		it('creates an empty stub under create-with-value when the package excludes variable values', async () => {
			const owner = await createOwner();
			const targetProject = await createTeamProject('Target', owner);
			const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com', {
				includeVariableValues: false,
			});

			const result = await importPackage({
				user: owner,
				projectId: targetProject.id,
				packageBuffer,
				variableMissingMode: 'create-with-value',
			});

			expect(result.variables).toEqual({
				matched: [],
				missing: [],
				created: [],
				stubbed: ['API_URL'],
				updated: [],
			});
			expect(await variableLayout()).toEqual(
				expect.arrayContaining([{ key: 'API_URL', scope: targetProject.id, value: '' }]),
			);
		});

		it('rejects global placement for a user without the global variable:create scope', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com');
			const targetProject = await createTeamProject('Target', owner);
			// An editor may import workflows and create project variables, but global placement
			// additionally requires the global variable:create scope, which members lack.
			await linkUserToProject(member, targetProject, 'project:editor');

			const workflowsBefore = await workflowRepository.count();
			const variablesBefore = await variablesRepository.count();

			await expect(
				importPackage({
					user: member,
					projectId: targetProject.id,
					packageBuffer,
					variableMissingMode: 'create-stub',
					variableParentPolicy: 'global',
				}),
			).rejects.toThrow('You are not allowed to create global variables');

			expect(await workflowRepository.count()).toBe(workflowsBefore);
			expect(await variablesRepository.count()).toBe(variablesBefore);
		});

		it('rejects project placement for a user without projectVariable:create in the target', async () => {
			const owner = await createOwner();
			const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com');
			const targetProject = await createTeamProject('Target', owner);
			const member = await memberWithReadOnlyVariables(targetProject);

			const workflowsBefore = await workflowRepository.count();
			const variablesBefore = await variablesRepository.count();

			await expect(
				importPackage({
					user: member,
					projectId: targetProject.id,
					packageBuffer,
					variableMissingMode: 'create-stub',
					variableParentPolicy: 'project',
				}),
			).rejects.toThrow('You are not allowed to create variables in this project');

			expect(await workflowRepository.count()).toBe(workflowsBefore);
			expect(await variablesRepository.count()).toBe(variablesBefore);
		});

		it('rejects the import outright for a project viewer on the target project', async () => {
			const owner = await createOwner();
			const member = await createMember();
			const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com');
			const targetProject = await createTeamProject('Target', owner);
			// Viewers cannot import at all (no workflow:import), so the rejection happens at
			// import-permission resolution, before any variable RBAC runs.
			await linkUserToProject(member, targetProject, 'project:viewer');

			const workflowsBefore = await workflowRepository.count();
			const variablesBefore = await variablesRepository.count();

			await expect(
				importPackage({
					user: member,
					projectId: targetProject.id,
					packageBuffer,
					variableMissingMode: 'create-stub',
				}),
			).rejects.toThrow('You do not have permission to import into this project.');

			expect(await workflowRepository.count()).toBe(workflowsBefore);
			expect(await variablesRepository.count()).toBe(variablesBefore);
		});

		it.each(['create-stub', 'create-with-value'] as const)(
			'rejects %s when the API key lacks the variable:create scope',
			async (variableMissingMode) => {
				const owner = await createOwner();
				const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com');
				const targetProject = await createTeamProject('Target', owner);

				const workflowsBefore = await workflowRepository.count();

				await expect(
					importPackage({
						user: owner,
						projectId: targetProject.id,
						packageBuffer,
						apiKeyScopes: ['workflow:import'],
						variableMissingMode,
					}),
				).rejects.toBeInstanceOf(ForbiddenError);

				expect(await workflowRepository.count()).toBe(workflowsBefore);
			},
		);

		it('blocks the import and writes nothing when creating the stub would exceed the quota', async () => {
			licenseMocker.setQuota('quota:maxVariables', 0);
			const owner = await createOwner();
			const { packageBuffer, workflow } = await packageReferencing(
				owner,
				'https://source.example.com',
			);
			const targetProject = await createTeamProject('Target', owner);

			const workflowsBefore = await workflowRepository.count();

			await expect(
				importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableMissingMode: 'create-stub',
					variableParentPolicy: 'project',
				}),
			).rejects.toMatchObject({
				message: /Import blocked/,
				meta: {
					issues: [
						{
							type: 'variable-limit-exceeded',
							limit: 0,
							remaining: 0,
							requested: 1,
							names: ['API_URL'],
							usedBy: [{ kind: 'workflow', id: workflow.id }],
						},
					],
				},
			});

			expect(await workflowRepository.count()).toBe(workflowsBefore);
			expect(await variablesInProject(targetProject.id)).toEqual([]);
		});

		it('fails the import, leaving the workflow, when the stub fails a quota the preflight had cleared', async () => {
			const owner = await createOwner();
			const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com');
			const targetProject = await createTeamProject('Target', owner);

			const workflowsBefore = await workflowRepository.count();
			// The workflow survives the failure: an accepted trade for applying variables after it.
			vi.spyOn(variablesService, 'create').mockRejectedValueOnce(
				new VariableCountLimitReachedError('Variables limit reached'),
			);

			await expect(
				importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableMissingMode: 'create-stub',
				}),
			).rejects.toThrow('Variables limit reached');

			expect(await workflowRepository.count()).toBe(workflowsBefore + 1);
			expect(await variablesInProject(targetProject.id)).toEqual([]);
		});
	});

	describe('variables licence gate', () => {
		beforeEach(() => {
			licenseMocker.reset();
			licenseMocker.enable('feat:variables');
		});

		it('names the missing licence, not the API key scope, when a create-stub import lacks both', async () => {
			const owner = await createOwner();
			const targetProject = await createTeamProject('Target', owner);
			const { packageBuffer } = await packageReferencing(owner, 'https://source.example.com');
			const workflowsBefore = await workflowRepository.count();
			licenseMocker.disable('feat:variables');

			await expect(
				importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					apiKeyScopes: ['workflow:import'],
					variableMissingMode: 'create-stub',
				}),
			).rejects.toThrow(/license does not allow variables/);

			expect(await workflowRepository.count()).toBe(workflowsBefore);
			expect(await variablesInProject(targetProject.id)).toEqual([]);
		});

		it.each(['do-nothing', 'must-preexist', 'create-stub', 'create-with-value'] as const)(
			'keeps the existing value under %s, and needs no licence or variable:create',
			async (variableMissingMode) => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { sourceProject, packageBuffer } = await packageReferencing(owner, 'from-source');
				await createProjectVariable('API_URL', 'from-target', targetProject);
				licenseMocker.disable('feat:variables');

				const result = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					apiKeyScopes: ['workflow:import'],
					variableMissingMode,
				});

				expect(result.workflows[0].status).toBe('created');
				expect(result.variables).toEqual({
					matched: ['API_URL'],
					missing: [],
					created: [],
					stubbed: [],
					updated: [],
				});
				const layout = await variableLayout();
				expect(layout).toHaveLength(2);
				expect(layout).toEqual(
					expect.arrayContaining([
						{ key: 'API_URL', scope: sourceProject.id, value: 'from-source' },
						{ key: 'API_URL', scope: targetProject.id, value: 'from-target' },
					]),
				);
			},
		);
	});

	describe('conflict policy', () => {
		beforeEach(() => {
			licenseMocker.reset();
			licenseMocker.enable('feat:variables');
		});

		describe('keep-existing', () => {
			it('leaves a differing global value untouched', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, 'from-source');
				await createVariable('API_URL', 'from-global');

				const result = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableConflictPolicy: 'keep-existing',
				});

				expect(result.variables).toMatchObject({ matched: ['API_URL'], updated: [] });
				expect(await variableLayout()).toEqual(
					expect.arrayContaining([{ key: 'API_URL', scope: 'global', value: 'from-global' }]),
				);
				expect(await variablesInProject(targetProject.id)).toEqual([]);
			});
		});

		describe('overwrite', () => {
			it('replaces a differing project-scoped value for an API key with variable:update, and reports it as updated', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { sourceProject, packageBuffer } = await packageReferencing(owner, 'from-source');
				await createProjectVariable('API_URL', 'from-target', targetProject);

				const result = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					apiKeyScopes: ['workflow:import', 'variable:update'],
					variableConflictPolicy: 'overwrite',
				});

				expect(result.workflows[0].status).toBe('created');
				expect(result.variables).toEqual({
					matched: [],
					missing: [],
					created: [],
					stubbed: [],
					updated: ['API_URL'],
				});
				const layout = await variableLayout();
				expect(layout).toEqual(
					expect.arrayContaining([
						{ key: 'API_URL', scope: sourceProject.id, value: 'from-source' },
						{ key: 'API_URL', scope: targetProject.id, value: 'from-source' },
					]),
				);
				expect(layout).toHaveLength(2);
			});

			it('replaces a differing global value at the global scope', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, 'from-source');
				await createVariable('API_URL', 'from-global');

				const result = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableConflictPolicy: 'overwrite',
				});

				expect(result.variables).toMatchObject({ matched: [], updated: ['API_URL'] });
				expect(await variableLayout()).toEqual(
					expect.arrayContaining([{ key: 'API_URL', scope: 'global', value: 'from-source' }]),
				);
				expect(await variablesInProject(targetProject.id)).toEqual([]);
			});

			it('leaves the overwrite unapplied when the workflow write fails', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, 'from-source');
				await createProjectVariable('API_URL', 'from-target', targetProject);
				const workflowsBefore = await workflowRepository.count();
				vi.spyOn(Container.get(WorkflowCreationService), 'createWorkflow').mockRejectedValueOnce(
					new Error('workflow write failed'),
				);

				await expect(
					importPackage({
						user: owner,
						projectId: targetProject.id,
						packageBuffer,
						variableConflictPolicy: 'overwrite',
					}),
				).rejects.toThrow('workflow write failed');

				expect(await workflowRepository.count()).toBe(workflowsBefore);
				expect((await variablesInProject(targetProject.id))[0].value).toBe('from-target');
			});

			it('skips an overwrite whose variable another writer deleted after the plan', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, 'from-source');
				const target = await createProjectVariable('API_URL', 'from-target', targetProject);
				// Deletes the row once the plan has read it, which is the window the write reopens.
				vi.spyOn(variablesService, 'getAllCached').mockImplementationOnce(async () => {
					const planned = await variablesRepository.find({ relations: { project: true } });
					await variablesRepository.delete(target.id);
					await variablesService.updateCache();
					return planned;
				});

				const result = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableConflictPolicy: 'overwrite',
				});

				// Nothing left to overwrite, so the import finishes rather than failing on a missing row.
				expect(result.workflows[0].status).toBe('created');
				expect(result.variables).toMatchObject({ matched: ['API_URL'], updated: [] });
				expect(await variablesInProject(targetProject.id)).toEqual([]);
			});
		});

		describe('fail', () => {
			it('blocks the import and writes nothing when a value differs', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { workflow, packageBuffer } = await packageReferencing(owner, 'from-source');
				await createProjectVariable('API_URL', 'from-target', targetProject);
				const workflowsBefore = await workflowRepository.count();

				await expect(
					importPackage({
						user: owner,
						projectId: targetProject.id,
						packageBuffer,
						variableConflictPolicy: 'fail',
					}),
				).rejects.toMatchObject({
					message: /Import blocked/,
					meta: {
						issues: [
							{
								type: 'variable-conflict',
								name: 'API_URL',
								projectId: targetProject.id,
								usedBy: [{ kind: 'workflow', id: workflow.id }],
							},
						],
					},
				});

				expect(await workflowRepository.count()).toBe(workflowsBefore);
				expect((await variablesInProject(targetProject.id))[0].value).toBe('from-target');
			});

			it('names the global scope of the conflicting variable by omitting the project id', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { workflow, packageBuffer } = await packageReferencing(owner, 'from-source');
				await createVariable('API_URL', 'from-global');

				const error = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableConflictPolicy: 'fail',
				}).catch((e: unknown) => e);

				expect((error as ConflictError).meta?.issues).toEqual([
					{
						type: 'variable-conflict',
						name: 'API_URL',
						usedBy: [{ kind: 'workflow', id: workflow.id }],
					},
				]);
			});
		});

		// An empty target value is still a value, unlike an empty package value, which is nothing to write.
		it('fills an empty target value under overwrite', async () => {
			const owner = await createOwner();
			const targetProject = await createTeamProject('Target', owner);
			const { packageBuffer } = await packageReferencing(owner, 'from-source');
			await createProjectVariable('API_URL', '', targetProject);

			const result = await importPackage({
				user: owner,
				projectId: targetProject.id,
				packageBuffer,
				variableConflictPolicy: 'overwrite',
			});

			expect(result.variables).toMatchObject({ matched: [], updated: ['API_URL'] });
			expect((await variablesInProject(targetProject.id))[0].value).toBe('from-source');
		});

		it.each([
			{ policy: 'overwrite', packageHas: 'no values', value: 'from-source', withValues: false },
			{ policy: 'overwrite', packageHas: 'an empty value', value: '', withValues: true },
			{ policy: 'fail', packageHas: 'an empty value', value: '', withValues: true },
		] as const)(
			'keeps the target value under $policy when the package has $packageHas',
			async ({ policy, value, withValues }) => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, value, {
					includeVariableValues: withValues,
				});
				await createProjectVariable('API_URL', 'from-target', targetProject);

				const result = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableConflictPolicy: policy,
				});

				expect(result.workflows[0].status).toBe('created');
				expect(result.variables).toMatchObject({ matched: ['API_URL'], updated: [] });
				expect((await variablesInProject(targetProject.id))[0].value).toBe('from-target');
			},
		);

		it.each(['overwrite', 'fail'] as const)(
			'imports an identical value under %s as matched, and needs no licence',
			async (variableConflictPolicy) => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, 'same-everywhere');
				await createProjectVariable('API_URL', 'same-everywhere', targetProject);
				licenseMocker.disable('feat:variables');

				const result = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableConflictPolicy,
				});

				expect(result.workflows[0].status).toBe('created');
				expect(result.variables).toMatchObject({ matched: ['API_URL'], updated: [] });
			},
		);

		it.each(['overwrite', 'fail'] as const)(
			'defers to the missing mode under %s when the variable does not resolve',
			async (variableConflictPolicy) => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, 'from-source');

				const result = await importPackage({
					user: owner,
					projectId: targetProject.id,
					packageBuffer,
					variableMissingMode: 'create-with-value',
					variableConflictPolicy,
				});

				expect(result.variables).toMatchObject({ created: ['API_URL'], updated: [] });
				expect((await variablesInProject(targetProject.id))[0].value).toBe('from-source');
			},
		);

		describe('gating', () => {
			it('rejects an overwrite of a global variable without the global variable:update scope', async () => {
				const owner = await createOwner();
				const member = await createMember();
				const targetProject = await createTeamProject('Target', owner);
				// An editor may import and update project variables, but rewriting a global row
				// additionally requires the global variable:update scope, which members lack.
				await linkUserToProject(member, targetProject, 'project:editor');
				const { packageBuffer } = await packageReferencing(owner, 'from-source');
				await createVariable('API_URL', 'from-global');
				const workflowsBefore = await workflowRepository.count();

				await expect(
					importPackage({
						user: member,
						projectId: targetProject.id,
						packageBuffer,
						variableConflictPolicy: 'overwrite',
					}),
				).rejects.toThrow('You are not allowed to update global variables');

				expect(await workflowRepository.count()).toBe(workflowsBefore);
				expect(await variableLayout()).toEqual(
					expect.arrayContaining([{ key: 'API_URL', scope: 'global', value: 'from-global' }]),
				);
			});

			it('rejects an overwrite without projectVariable:update in the target project', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const member = await memberWithReadOnlyVariables(targetProject);
				const { packageBuffer } = await packageReferencing(owner, 'from-source');
				await createProjectVariable('API_URL', 'from-target', targetProject);
				const workflowsBefore = await workflowRepository.count();

				await expect(
					importPackage({
						user: member,
						projectId: targetProject.id,
						packageBuffer,
						variableConflictPolicy: 'overwrite',
					}),
				).rejects.toThrow('You are not allowed to update variables in this project');

				expect(await workflowRepository.count()).toBe(workflowsBefore);
				expect((await variablesInProject(targetProject.id))[0].value).toBe('from-target');
			});

			it('rejects an overwrite when the API key lacks the variable:update scope', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, 'from-source');
				await createProjectVariable('API_URL', 'from-target', targetProject);
				const workflowsBefore = await workflowRepository.count();

				await expect(
					importPackage({
						user: owner,
						projectId: targetProject.id,
						packageBuffer,
						apiKeyScopes: ['workflow:import'],
						variableConflictPolicy: 'overwrite',
					}),
				).rejects.toBeInstanceOf(ForbiddenError);

				expect(await workflowRepository.count()).toBe(workflowsBefore);
				expect((await variablesInProject(targetProject.id))[0].value).toBe('from-target');
			});

			it('rejects an overwrite when variables are not licensed', async () => {
				const owner = await createOwner();
				const targetProject = await createTeamProject('Target', owner);
				const { packageBuffer } = await packageReferencing(owner, 'from-source');
				await createProjectVariable('API_URL', 'from-target', targetProject);
				licenseMocker.disable('feat:variables');
				const workflowsBefore = await workflowRepository.count();

				await expect(
					importPackage({
						user: owner,
						projectId: targetProject.id,
						packageBuffer,
						variableConflictPolicy: 'overwrite',
					}),
				).rejects.toThrow(/license does not allow variables/);

				expect(await workflowRepository.count()).toBe(workflowsBefore);
				expect((await variablesInProject(targetProject.id))[0].value).toBe('from-target');
			});
		});
	});
});
