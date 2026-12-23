import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import {
	linkUserToProject,
	createTeamProject,
	getAllProjectRelations,
	createWorkflow,
	getPersonalProject,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	ExecutionLimitAssignmentService,
	ExecutionLimitPolicyService,
	ExecutionLimitsSnapshot,
} from '@n8n/backend-module-execution-limits';
import { EventService } from '@n8n/backend-services';
import {
	ProjectRelationRepository,
	ProjectRelation,
	ProjectRepository,
	RoleRepository,
	SharedWorkflowRepository,
	type Project,
	type User,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { LicenseMocker } from '@test-integration/license';

import { cleanupRolesAndScopes, createCustomRoleWithScopeSlugs } from './shared/db/roles';
import { createOwner, createUser } from './shared/db/users';

import { License } from '@/license';
import { packagedModules } from '@/modules/modules.manifest';
import { userHasScopes } from '@/permissions.ee/check-access';
import { ProjectService } from '@/services/project.service.ee';

describe('ProjectService', () => {
	let projectService: ProjectService;
	let sharedWorkflowRepository: SharedWorkflowRepository;

	beforeAll(async () => {
		await testModules.loadModules(['execution-limits'], packagedModules);
		await testDb.init();

		projectService = Container.get(ProjectService);
		sharedWorkflowRepository = Container.get(SharedWorkflowRepository);

		const license: LicenseMocker = new LicenseMocker();
		license.mock(Container.get(License));
		license.mockLicenseState(Container.get(LicenseState));
		license.enable('feat:projectRole:editor');
		license.setQuota('quota:maxTeamProjects', -1);
		license.enable('feat:executionLimits');
		await Container.get(ModuleRegistry).initModules('main', ['execution-limits']);
	});

	afterEach(async () => {
		await testDb.truncate([
			'User',
			'Project',
			'ProjectRelation',
			'WorkflowEntity',
			'SharedWorkflow',
			'Settings',
			'ExecutionLimitAudit',
		]);
		await Container.get(DataSource).getRepository('ExecutionLimitPolicy').delete({});
	});

	afterAll(async () => {
		await cleanupRolesAndScopes();
		await testDb.terminate();
	});

	describe('execution limit policies', () => {
		const changes: unknown[] = [];
		let policyService: ExecutionLimitPolicyService;
		let assignmentService: ExecutionLimitAssignmentService;
		let owner: User;
		const actor = () => ({ userId: owner.id, publicApi: false }) as const;

		const assignmentsOf = async (projectId: string) =>
			(
				await Container.get(DataSource)
					.getRepository('ExecutionLimitPolicyAssignment')
					.findBy({ projectId })
			).map((row) => (row as { policyId: string }).policyId);

		beforeAll(() => {
			policyService = Container.get(ExecutionLimitPolicyService);
			assignmentService = Container.get(ExecutionLimitAssignmentService);
			Container.get(EventService).on('execution-limit-audit-recorded', (event) =>
				changes.push(event),
			);
		});

		beforeEach(async () => {
			owner = await createOwner();
			changes.length = 0;
		});

		it('deletes the project-specific limits of a project when the project is deleted', async () => {
			const project = await createTeamProject('Project-specific limits', owner);
			await assignmentService.setProjectSpecificLimits(
				project.id,
				{ periodUnit: 'week', maxExecutions: 10 },
				actor(),
			);
			const [ownPolicyId] = await assignmentsOf(project.id);
			changes.length = 0;

			await projectService.deleteProject(owner, project.id);

			expect(
				await Container.get(DataSource)
					.getRepository('ExecutionLimitPolicy')
					.findOneBy({ id: ownPolicyId }),
			).toBeNull();
			expect(changes).toEqual([
				{
					action: 'deleted',
					policyId: ownPolicyId,
					projectId: project.id,
					scope: null,
					before: { name: null, periodUnit: 'week', maxExecutions: 10 },
					after: null,
					updatedBy: owner.id,
				},
			]);
		});

		describe('deleteProject', () => {
			let project: Project;
			let policyId: string;

			beforeEach(async () => {
				project = await createTeamProject('Limited', owner);
				({ id: policyId } = await policyService.createPolicy(
					{ name: 'Limited', periodUnit: 'month', maxExecutions: 10 },
					actor(),
				));
				await assignmentService.assignPolicyToProjects(policyId, [project.id], actor());
				changes.length = 0;
			});

			it('removes the assignment of the project and keeps the shared policy', async () => {
				await projectService.deleteProject(owner, project.id);

				expect(await assignmentsOf(project.id)).toEqual([]);
				expect(
					await Container.get(DataSource)
						.getRepository('ExecutionLimitPolicy')
						.findOneBy({ id: policyId }),
				).not.toBeNull();
				expect(changes).toEqual([
					{
						action: 'unassigned',
						policyId,
						projectId: project.id,
						scope: null,
						before: { name: 'Limited', periodUnit: 'month', maxExecutions: 10 },
						after: null,
						updatedBy: owner.id,
					},
				]);
			});

			it('keeps the policy when the project delete fails', async () => {
				vi.spyOn(
					Container.get(ProjectRepository),
					'removeProjectForDeletion',
				).mockRejectedValueOnce(new Error('The project delete failed'));

				await expect(projectService.deleteProject(owner, project.id)).rejects.toThrow(
					'The project delete failed',
				);

				expect(await assignmentsOf(project.id)).toEqual([policyId]);
				expect(changes).toEqual([]);
			});
		});

		describe('createTeamProject', () => {
			const createPolicy = async (name: string) =>
				(
					await policyService.createPolicy(
						{ name, periodUnit: 'month', maxExecutions: 10 },
						actor(),
					)
				).id;
			const createProject = async (name: string) =>
				await projectService.createTeamProject(owner, { name });

			it('gives the new project the newProjects policy', async () => {
				const policyId = await createPolicy('New projects');
				await assignmentService.assignPolicyToScope(policyId, 'newProjects', actor());

				const project = await createProject('New');

				expect(await assignmentsOf(project.id)).toEqual([policyId]);
				expect(
					Container.get(ExecutionLimitsSnapshot).read(project.id, 'team')?.project,
				).toMatchObject({ policy: { id: policyId }, maxExecutions: 10 });
			});

			it('writes no assignment for a personal project and gives a new team project only the newProjects policy', async () => {
				const [personalPolicy, newProjectsPolicy] = [
					await createPolicy('Personal'),
					await createPolicy('New projects'),
				];
				await assignmentService.assignPolicyToScope(personalPolicy, 'personalProjects', actor());
				await assignmentService.assignPolicyToScope(newProjectsPolicy, 'newProjects', actor());

				const personal = await getPersonalProject(await createUser());
				const team = await createProject('New');

				expect(await assignmentsOf(personal.id)).toEqual([]);
				expect(await assignmentsOf(team.id)).toEqual([newProjectsPolicy]);
				expect(
					Container.get(ExecutionLimitsSnapshot).read(personal.id, 'personal')?.project,
				).toMatchObject({ policy: { id: personalPolicy }, maxExecutions: 10 });
			});

			it('assigns no policy when newProjects has no policy', async () => {
				const project = await createProject('New');

				expect(await assignmentsOf(project.id)).toEqual([]);
			});

			it('assigns no policy when the instance is not licensed', async () => {
				const policyId = await createPolicy('New projects');
				await assignmentService.assignPolicyToScope(policyId, 'newProjects', actor());
				const licensedSpy = vi
					.spyOn(Container.get(LicenseState), 'isExecutionLimitsLicensed')
					.mockReturnValue(false);

				try {
					const project = await createProject('New');

					expect(await assignmentsOf(project.id)).toEqual([]);
				} finally {
					licensedSpy.mockRestore();
				}
			});

			it('keeps the policy of the project when newProjects changes later', async () => {
				const [first, second] = [await createPolicy('First'), await createPolicy('Second')];
				await assignmentService.assignPolicyToScope(first, 'newProjects', actor());
				const project = await createProject('New');

				await assignmentService.assignPolicyToScope(second, 'newProjects', actor());
				expect(await assignmentsOf(project.id)).toEqual([first]);
				await assignmentService.unassignPolicyFromScope('newProjects', actor());
				expect(await assignmentsOf(project.id)).toEqual([first]);
			});
		});
	});

	describe('project reads', () => {
		let user: User;
		let personal: Project;
		let admin: Project;
		let editor: Project;
		let viewer: Project;
		let unrelated: Project;

		beforeEach(async () => {
			user = await createUser();
			personal = await getPersonalProject(user);
			admin = await createTeamProject('Admin project', user);
			editor = await createTeamProject('Editor project');
			viewer = await createTeamProject('Viewer project');
			unrelated = await createTeamProject('Unrelated project');
			await linkUserToProject(user, editor, 'project:editor');
			await linkUserToProject(user, viewer, 'project:viewer');
			await linkUserToProject(await createUser(), viewer, 'project:admin');
		});

		it("lists the user's projects with all requested scopes, including their personal project, when IDs are omitted", async () => {
			const ids = await projectService.getProjectIdsWithScope(user, ['workflow:create']);

			expect(ids.sort()).toEqual([personal.id, admin.id, editor.id].sort());
		});

		it('keeps only the supplied projects with all requested scopes', async () => {
			const ids = await projectService.getProjectIdsWithScope(
				user,
				['workflow:create'],
				[personal.id, viewer.id, unrelated.id],
			);

			expect(ids).toEqual([personal.id]);
		});

		it('keeps global access independent of project membership and type', async () => {
			const owner = await createOwner();
			const projects = [
				personal,
				admin,
				editor,
				viewer,
				unrelated,
				await getPersonalProject(owner),
			];
			const ids = await projectService.getProjectIdsWithScope(owner, ['workflow:create']);

			expect(ids).toEqual(expect.arrayContaining(projects.map(({ id }) => id)));
			expect(
				await projectService.getProjectIdsWithScope(owner, ['workflow:create'], [unrelated.id]),
			).toEqual([unrelated.id]);
			expect(
				await projectService.getProjectWithScope(owner, unrelated.id, ['workflow:create']),
			).toMatchObject({ id: unrelated.id });
			expect(
				await projectService.findProjectsByIdsForUser(owner, [unrelated.id], ['workflow:create']),
			).toMatchObject([{ id: unrelated.id }]);
		});

		it('returns no projects for an empty ID list, with or without global access', async () => {
			for (const actor of [user, await createOwner()]) {
				expect(await projectService.getProjectIdsWithScope(actor, ['workflow:create'], [])).toEqual(
					[],
				);
				expect(
					await projectService.findProjectsByIdsForUser(actor, [], ['workflow:create']),
				).toEqual([]);
			}
			expect(await projectService.findExistingProjectIds([])).toEqual(new Set());
		});

		it('returns no projects when no project roles qualify', async () => {
			const repository = Container.get(ProjectRepository);

			expect(await repository.findOneWithUserRoles(admin.id, user.id, [])).toBeNull();
			expect(await repository.findIdsWithUserRoles(user.id, [])).toEqual([]);
			expect(await repository.findByIdsWithUserRoles([admin.id], user.id, [])).toEqual([]);
		});

		it('reads project membership changes from the active transaction', async () => {
			const repository = Container.get(ProjectRepository);
			const rollback = new Error('Roll back the test transaction');

			await expect(
				repository.runInTransaction({}, async (manager, ctx) => {
					await manager.update(
						ProjectRelation,
						{ projectId: admin.id, userId: user.id },
						{ role: { slug: 'project:viewer' } },
					);

					expect(
						await projectService.getProjectWithScope(user, admin.id, ['workflow:create'], ctx),
					).toBeNull();
					throw rollback;
				}),
			).rejects.toThrow(rollback);

			expect(
				await projectService.getProjectWithScope(user, admin.id, ['workflow:create']),
			).toMatchObject({ id: admin.id });
		});

		it('returns only existing IDs and removes duplicates', async () => {
			expect(
				await projectService.findExistingProjectIds([admin.id, 'missing-project', admin.id]),
			).toEqual(new Set([admin.id]));
		});

		it('filters by the requesting user and sorts by creation time, then ID', async () => {
			const repository = Container.get(ProjectRepository);
			await repository.update([admin.id, editor.id], { createdAt: new Date('2025-01-01') });
			await repository.update(personal.id, { createdAt: new Date('2025-01-02') });

			const projects = await projectService.findProjectsByIdsForUser(
				user,
				[personal.id, viewer.id, editor.id, unrelated.id, admin.id],
				['workflow:create'],
			);

			expect(projects.map(({ id }) => id)).toEqual([...[admin.id, editor.id].sort(), personal.id]);
		});

		it('returns only the projects the user owns or administers', async () => {
			const projects = await projectService.getUserOwnedOrAdminProjects(user.id);

			expect(projects.map(({ id }) => id).sort()).toEqual([personal.id, admin.id].sort());
		});

		it('loads the requesting user role and its scopes for the supplied projects', async () => {
			const projects = await projectService.addUserScopes(user, [admin, viewer, unrelated]);

			expect(projects.map(({ id, role }) => ({ id, role }))).toEqual([
				{ id: admin.id, role: 'project:admin' },
				{ id: viewer.id, role: 'project:viewer' },
				{ id: unrelated.id, role: 'global:member' },
			]);
			expect(projects[0].scopes).toContain('workflow:create');
			expect(projects[1].scopes).toContain('workflow:read');
			expect(projects[1].scopes).not.toContain('workflow:create');
			expect(projects[2].scopes).not.toContain('workflow:read');
		});

		it('uses custom role scopes and requires every requested scope', async () => {
			const role = await createCustomRoleWithScopeSlugs(['workflow:read']);
			await linkUserToProject(user, unrelated, role.slug);

			expect(
				await projectService.getProjectWithScope(user, unrelated.id, ['workflow:read']),
			).toMatchObject({ id: unrelated.id });
			expect(
				await projectService.getProjectWithScope(user, unrelated.id, [
					'workflow:read',
					'workflow:create',
				]),
			).toBeNull();
		});
	});

	describe('addUsersToProject', () => {
		it("don't throw a unique constraint violation error when adding a user that is already part of the project", async () => {
			// ARRANGE
			const user = await createUser();
			const project = await createTeamProject('project', user);

			// ACT
			// add user again
			await projectService.addUsersToProject({
				user,
				projectId: project.id,
				relations: [{ userId: user.id, role: 'project:admin' }],
			});

			// ASSERT
			const relations = await getAllProjectRelations({ projectId: project.id });
			expect(relations).toHaveLength(1);
			expect(relations[0]).toMatchObject({
				projectId: project.id,
				userId: user.id,
				role: { slug: 'project:admin' },
			});
		});

		it('allows changing a users role', async () => {
			// ARRANGE
			const user = await createUser();
			const project = await createTeamProject('project', user);

			// ACT
			// add user again
			await projectService.addUsersToProject({
				user,
				projectId: project.id,
				relations: [{ userId: user.id, role: 'project:editor' }],
			});

			// ASSERT
			const relations = await getAllProjectRelations({ projectId: project.id });
			expect(relations).toHaveLength(1);
			expect(relations[0]).toMatchObject({
				projectId: project.id,
				userId: user.id,
				role: { slug: 'project:editor' },
			});
		});
	});

	describe('addUser', () => {
		it("don't throw a unique constraint violation error when adding a user that is already part of the project", async () => {
			// ARRANGE
			const user = await createUser();
			const project = await createTeamProject('project', user);

			// ACT
			// add user again
			await projectService.addUser(project.id, { userId: user.id, role: 'project:admin' });

			// ASSERT
			const relations = await getAllProjectRelations({ projectId: project.id });
			expect(relations).toHaveLength(1);
			expect(relations[0]).toMatchObject({
				projectId: project.id,
				userId: user.id,
				role: { slug: 'project:admin' },
			});
		});
	});

	describe('findRolesInProjects', () => {
		describe('when user has roles in projects where workflow is accessible', () => {
			it('should return roles and project IDs', async () => {
				const user = await createUser();

				const firstProject = await createTeamProject('Project 1');
				const secondProject = await createTeamProject('Project 2');

				await linkUserToProject(user, firstProject, 'project:admin');
				await linkUserToProject(user, secondProject, 'project:viewer');

				const workflow = await createWorkflow();

				await sharedWorkflowRepository.insert({
					projectId: firstProject.id,
					workflowId: workflow.id,
					role: 'workflow:owner',
				});

				await sharedWorkflowRepository.insert({
					projectId: secondProject.id,
					workflowId: workflow.id,
					role: 'workflow:owner',
				});

				const projectIds = await projectService.findProjectsWorkflowIsIn(workflow.id);

				expect(projectIds).toEqual(expect.arrayContaining([firstProject.id, secondProject.id]));
			});
		});

		describe('when user has no roles in projects where workflow is accessible', () => {
			it('should return project IDs but no roles', async () => {
				const firstProject = await createTeamProject('Project 1');
				const secondProject = await createTeamProject('Project 2');

				// workflow shared with projects, but user not added to any project

				const workflow = await createWorkflow();

				await sharedWorkflowRepository.insert({
					projectId: firstProject.id,
					workflowId: workflow.id,
					role: 'workflow:owner',
				});

				await sharedWorkflowRepository.insert({
					projectId: secondProject.id,
					workflowId: workflow.id,
					role: 'workflow:owner',
				});

				const projectIds = await projectService.findProjectsWorkflowIsIn(workflow.id);

				expect(projectIds).toEqual(expect.arrayContaining([firstProject.id, secondProject.id]));
			});
		});

		describe('when user has roles in projects where workflow is inaccessible', () => {
			it('should return project IDs but no roles', async () => {
				const user = await createUser();

				const firstProject = await createTeamProject('Project 1');
				const secondProject = await createTeamProject('Project 2');

				await linkUserToProject(user, firstProject, 'project:admin');
				await linkUserToProject(user, secondProject, 'project:viewer');

				const workflow = await createWorkflow();

				// user added to projects, but workflow not shared with projects

				const projectIds = await projectService.findProjectsWorkflowIsIn(workflow.id);

				expect(projectIds).toHaveLength(0);
			});
		});
	});

	describe('getProjectRelationsForUser', () => {
		type Statement = { sql: string; parameters: unknown[] };

		// Both drivers call `logger.logQuery` for every statement, so swapping the logger
		// captures what a call runs without reconfiguring the connection.
		async function captureStatements<T>(run: () => Promise<T>) {
			const dataSource = Container.get(DataSource);
			const original = dataSource.logger;
			const statements: Statement[] = [];
			const capturing = Object.create(original) as DataSource['logger'];
			capturing.logQuery = (sql: string, parameters?: unknown[]) => {
				statements.push({ sql, parameters: parameters ?? [] });
			};
			dataSource.logger = capturing;
			try {
				return { result: await run(), statements };
			} finally {
				dataSource.logger = original;
			}
		}

		// Rows the database returns for a statement, before TypeORM collapses them into entities.
		async function rowsMaterialized({ sql, parameters }: Statement) {
			const rows = await Container.get(DataSource).query<Array<{ n: number | string }>>(
				`SELECT COUNT(*) AS n FROM (${sql}) AS materialized`,
				parameters,
			);
			return Number(rows[0].n);
		}

		const normalize = (
			relations: Awaited<ReturnType<ProjectService['getProjectRelationsForUser']>>,
		) =>
			relations
				.map((relation) => ({
					projectId: relation.projectId,
					project: relation.project.id,
					role: relation.role.slug,
					scopes: relation.role.scopes.map((scope) => scope.slug).sort(),
				}))
				.sort((a, b) => a.projectId.localeCompare(b.projectId));

		it('returns every relation with its project, role and the scopes of that role', async () => {
			const user = await createUser();
			const adminProject = await createTeamProject('Admin project');
			const editorProject = await createTeamProject('Editor project');
			await linkUserToProject(user, adminProject, 'project:admin');
			await linkUserToProject(user, editorProject, 'project:editor');

			const relations = await projectService.getProjectRelationsForUser(user);

			expect(relations).toHaveLength(3);
			const byRole = new Map(relations.map((relation) => [relation.role.slug, relation]));
			expect(byRole.get('project:admin')?.project.id).toBe(adminProject.id);
			expect(byRole.get('project:editor')?.project.id).toBe(editorProject.id);
			expect(byRole.get('project:personalOwner')?.project.type).toBe('personal');

			const roleRepository = Container.get(RoleRepository);
			for (const slug of ['project:personalOwner', 'project:admin', 'project:editor']) {
				const role = await roleRepository.findBySlug(slug);
				const expectedScopes = role!.scopes.map((scope) => scope.slug).sort();
				expect(expectedScopes.length).toBeGreaterThan(0);
				expect(
					byRole
						.get(slug)
						?.role.scopes.map((scope) => scope.slug)
						.sort(),
				).toEqual(expectedScopes);
			}
		});

		it('matches a find with eager role scopes relation for relation', async () => {
			const user = await createUser();
			const projects = await Promise.all(
				['P1', 'P2', 'P3'].map(async (name) => await createTeamProject(name)),
			);
			await linkUserToProject(user, projects[0], 'project:admin');
			await linkUserToProject(user, projects[1], 'project:editor');
			await linkUserToProject(user, projects[2], 'project:viewer');

			const eager = await Container.get(ProjectRelationRepository).find({
				where: { userId: user.id },
				relations: ['project', 'role'],
			});
			const actual = await projectService.getProjectRelationsForUser(user);

			expect(normalize(actual)).toEqual(normalize(eager));
			expect(actual).toHaveLength(4);
		});

		it('materializes one row per relation instead of one row per scope', async () => {
			const user = await createUser();
			for (const name of ['P1', 'P2', 'P3']) {
				await linkUserToProject(user, await createTeamProject(name), 'project:admin');
			}

			const { result, statements } = await captureStatements(
				async () => await projectService.getProjectRelationsForUser(user),
			);

			expect(result).toHaveLength(4);
			// One statement for the relations, one for the distinct roles and their scopes.
			expect(statements).toHaveLength(2);
			const [relationStatement, roleStatement] = statements;
			expect(relationStatement.sql).toMatch(/project_relation"\s+"ProjectRelation"/);
			expect(relationStatement.sql).not.toMatch(/role_scope/);
			expect(await rowsMaterialized(relationStatement)).toBe(4);
			expect(roleStatement.sql).toMatch(/role_scope/);
		});
	});

	describe('with a service account as the caller', () => {
		test('a service account with project:admin manages the members of its project', async () => {
			const serviceAccount = await createUser({ kind: 'service' });
			const person = await createUser();
			const project = await createTeamProject('Team', await createOwner());
			await linkUserToProject(serviceAccount, project, 'project:admin');

			// The controller gates these calls with this scope.
			expect(
				await userHasScopes(serviceAccount, ['project:manageMembers'], false, {
					projectId: project.id,
				}),
			).toBe(true);

			await projectService.addUsersToProject({
				user: serviceAccount,
				projectId: project.id,
				relations: [{ userId: person.id, role: 'project:editor' }],
			});
			const added = await Container.get(ProjectRelationRepository).findOne({
				where: { projectId: project.id, userId: person.id },
				relations: { role: true },
			});
			expect(added?.role.slug).toBe('project:editor');

			await projectService.deleteUserFromProject(serviceAccount, project.id, person.id);
			const removed = await Container.get(ProjectRelationRepository).findOneBy({
				projectId: project.id,
				userId: person.id,
			});
			expect(removed).toBeNull();
		});
	});
});
