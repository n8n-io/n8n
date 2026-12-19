import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	testDb,
} from '@n8n/backend-test-utils';
import { UNLIMITED_LICENSE_QUOTA } from '@n8n/constants';
import { ProjectRepository, VariablesRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { AssignableProjectRole } from '@n8n/permissions';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { CacheService, type EventService } from '@n8n/backend-services';
import { ProjectService } from '@/services/project.service.ee';
import { UserService } from '@/services/user.service';
import { createAdmin, createMember } from '@test-integration/db/users';
import { createProjectVariable, createVariable } from '@test-integration/db/variables';

import { VariablesService } from '../variables.service.ee';

describe('VariablesService', () => {
	let variablesService: VariablesService;
	let variablesRepository: VariablesRepository;
	let cacheService: CacheService;
	let projectService: ProjectService;
	let licenseState: { isVariablesLicensed: Mock; getMaxVariables: Mock };

	beforeAll(async () => {
		await testDb.init();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	beforeEach(() => {
		variablesRepository = Container.get(VariablesRepository);
		cacheService = Container.get(CacheService);
		projectService = Container.get(ProjectService);
		licenseState = {
			isVariablesLicensed: vi.fn().mockReturnValue(true),
			getMaxVariables: vi.fn().mockReturnValue(5),
		};

		variablesService = new VariablesService(
			cacheService,
			variablesRepository,
			mock<EventService>(),
			licenseState as any,
			projectService,
		);
	});

	afterEach(async () => {
		vi.clearAllMocks();
		await testDb.truncate(['Variables']);
	});

	describe('create', () => {
		test('user without variable:create scope should not be able to create a variable', async () => {
			// ARRANGE
			const user = await createMember();

			// ACT & ASSERT
			await expect(
				variablesService.create(user, {
					key: 'VAR1',
					type: 'string',
					value: 'value1',
				}),
			).rejects.toThrow('You are not allowed to create a variable');
		});

		test('user with variable:create scope should be able to create a variable', async () => {
			// ARRANGE
			const user = await createAdmin();

			// ACT
			const variable = await variablesService.create(user, {
				key: 'VAR1',
				type: 'string',
				value: 'value1',
			});

			// ASSERT
			expect(variable).toMatchObject({ key: 'VAR1', type: 'string', value: 'value1' });
		});

		test('user with project scope should be able to create a variable in that project', async () => {
			// ARRANGE
			const user = await createMember();
			const project = await createTeamProject(undefined, user);

			const variable = await variablesService.create(user, {
				key: 'VAR1',
				type: 'string',
				value: 'value1',
				projectId: project.id,
			});

			// ASSERT
			expect(variable).toMatchObject({
				key: 'VAR1',
				type: 'string',
				value: 'value1',
				projectId: project.id,
			});
		});

		test('user with global project variable scope should be able to create a variable in any project', async () => {
			// ARRANGE
			const user = await createAdmin();
			const project = await createTeamProject();

			const variable = await variablesService.create(user, {
				key: 'VAR1',
				type: 'string',
				value: 'value1',
				projectId: project.id,
			});

			// ASSERT
			expect(variable).toMatchObject({
				key: 'VAR1',
				type: 'string',
				value: 'value1',
				projectId: project.id,
			});
		});

		test('user should not be able to create global variable that already exists', async () => {
			// ARRANGE
			const user = await createAdmin();

			await variablesService.create(user, {
				key: 'VAR1',
				type: 'string',
				value: 'value1',
			});

			// ACT & ASSERT
			await expect(
				variablesService.create(user, {
					key: 'VAR1',
					type: 'string',
					value: 'value1',
				}),
			).rejects.toThrow('A global variable with key "VAR1" already exists');
		});

		test('user should not be able to create project variable that already exists in the same project', async () => {
			// ARRANGE
			const user = await createAdmin();
			const project = await createTeamProject();

			await variablesService.create(user, {
				key: 'VAR1',
				type: 'string',
				value: 'value1',
				projectId: project.id,
			});

			// ACT & ASSERT
			await expect(
				variablesService.create(user, {
					key: 'VAR1',
					type: 'string',
					value: 'value1',
					projectId: project.id,
				}),
			).rejects.toThrow('A variable with key "VAR1" already exists in the specified project');
		});

		test('user should not be able to create a variable once the quota is used up', async () => {
			// ARRANGE
			const user = await createAdmin();
			licenseState.getMaxVariables.mockReturnValue(1);
			await createVariable();

			// ACT & ASSERT
			await expect(
				variablesService.create(user, {
					key: 'VAR1',
					type: 'string',
					value: 'value1',
				}),
			).rejects.toThrow('Variables limit reached');
		});
	});

	describe('create after project deletion', () => {
		it('creates the same project variable after the project is deleted and recreated with the same id', async () => {
			// ARRANGE
			const admin = await createAdmin();
			const project = await createTeamProject('Promoted', admin);
			await createProjectVariable('API_URL', 'https://example.com', project);

			await projectService.deleteProject(admin, project.id);

			const projectRepository = Container.get(ProjectRepository);
			await projectRepository.save(
				projectRepository.create({ id: project.id, name: 'Promoted', type: 'team' }),
			);

			// ACT & ASSERT
			await expect(
				variablesService.create(admin, {
					key: 'API_URL',
					type: 'string',
					value: 'https://example.com',
					projectId: project.id,
				}),
			).resolves.toMatchObject({ key: 'API_URL' });
		});
	});

	describe('personal project', () => {
		it('lets a member create, list, read, update and delete a variable in their personal project', async () => {
			// ARRANGE
			const member = await createMember();
			const personalProject = await getPersonalProject(member);

			// ACT & ASSERT: create
			const variable = await variablesService.create(member, {
				key: 'VAR1',
				type: 'string',
				value: 'value1',
				projectId: personalProject.id,
			});
			expect(variable).toMatchObject({ key: 'VAR1', projectId: personalProject.id });

			// ACT & ASSERT: list, without and with the project filter, as the editor and the API do
			await expect(variablesService.getAllForUser(member)).resolves.toEqual([
				expect.objectContaining({ id: variable.id }),
			]);
			await expect(
				variablesService.getAllForUser(member, { projectId: personalProject.id }),
			).resolves.toEqual([expect.objectContaining({ id: variable.id })]);

			// ACT & ASSERT: read
			await expect(variablesService.getForUser(member, variable.id)).resolves.toMatchObject({
				id: variable.id,
				key: 'VAR1',
			});

			// ACT & ASSERT: update
			await expect(
				variablesService.update(member, variable.id, {
					key: 'VAR1',
					type: 'string',
					value: 'value2',
					projectId: personalProject.id,
				}),
			).resolves.toMatchObject({ id: variable.id, value: 'value2' });

			// ACT & ASSERT: delete
			await variablesService.deleteForUser(member, variable.id);
			await expect(variablesService.getAllForUser(member)).resolves.toEqual([]);
		});

		it("does not list another member's personal variables", async () => {
			// ARRANGE
			const member = await createMember();
			const otherMember = await createMember();
			await variablesService.create(otherMember, {
				key: 'OTHER',
				type: 'string',
				value: 'secret',
				projectId: (await getPersonalProject(otherMember)).id,
			});

			// ACT & ASSERT
			await expect(variablesService.getAllForUser(member)).resolves.toEqual([]);
		});
	});

	describe('getAllCached', () => {
		it('should get all cached variables', async () => {
			// ARRANGE
			const user = await createAdmin();

			await variablesService.create(user, {
				key: 'VAR1',
				type: 'string',
				value: 'value1',
			});

			await variablesService.create(user, {
				key: 'VAR2',
				type: 'string',
				value: 'value2',
			});

			// ACT
			const variables = await variablesService.getAllCached();

			// ASSERT
			const firstVar = variables.find((v) => v.key === 'VAR1');
			const secondVar = variables.find((v) => v.key === 'VAR2');
			expect(firstVar).toMatchObject({ key: 'VAR1', type: 'string', value: 'value1' });
			expect(secondVar).toMatchObject({ key: 'VAR2', type: 'string', value: 'value2' });
		});
	});

	describe('getRemainingVariableQuota', () => {
		it('reports no quota at all when the license grants an unlimited one', async () => {
			// ARRANGE
			licenseState.getMaxVariables.mockReturnValue(UNLIMITED_LICENSE_QUOTA);
			await createVariable();

			// ACT & ASSERT
			expect(await variablesService.getRemainingVariableQuota()).toBeNull();
		});

		it('reports how much of the limit is left', async () => {
			// ARRANGE
			licenseState.getMaxVariables.mockReturnValue(5);
			await createVariable();
			await createVariable();

			// ACT & ASSERT
			expect(await variablesService.getRemainingVariableQuota()).toEqual({
				limit: 5,
				remaining: 3,
			});
		});

		it('counts project variables against the same instance-wide limit', async () => {
			// ARRANGE
			licenseState.getMaxVariables.mockReturnValue(5);
			const project = await createTeamProject();
			await createVariable();
			await createProjectVariable(undefined, undefined, project);

			// ACT & ASSERT
			expect(await variablesService.getRemainingVariableQuota()).toEqual({
				limit: 5,
				remaining: 3,
			});
		});

		it("frees the quota of a deleted member's personal variables", async () => {
			// ARRANGE
			licenseState.getMaxVariables.mockReturnValue(5);
			const admin = await createAdmin();
			const member = await createMember();
			await variablesService.create(member, {
				key: 'VAR1',
				type: 'string',
				value: 'value1',
				projectId: (await getPersonalProject(member)).id,
			});

			// ACT
			await Container.get(UserService).deleteUser(admin, member.id);

			// ASSERT
			expect(await variablesService.getRemainingVariableQuota()).toEqual({
				limit: 5,
				remaining: 5,
			});
		});

		it('reports nothing left, rather than a negative remainder, once past the limit', async () => {
			// ARRANGE: a limit can drop below the existing count when a license is downgraded.
			licenseState.getMaxVariables.mockReturnValue(1);
			await createVariable();
			await createVariable();

			// ACT & ASSERT
			expect(await variablesService.getRemainingVariableQuota()).toEqual({
				limit: 1,
				remaining: 0,
			});
		});
	});

	describe('getAllForUser', () => {
		it('user with variable:read scope should be able to get variables', async () => {
			// ARRANGE
			const user = await createMember();
			const variable = await createVariable();

			// ACT
			const variations = await variablesService.getAllForUser(user, {});

			// ASSERT
			expect(variations).toHaveLength(1);
			expect(variations[0]).toMatchObject({
				id: variable.id,
				key: variable.key,
				type: variable.type,
				value: variable.value,
			});
		});

		it('user without projectVariable:list scope should not be able to get project variables', async () => {
			// ARRANGE
			const user = await createMember();
			const project = await createTeamProject();

			await createProjectVariable(undefined, undefined, project);

			// ACT & ASSERT
			const variables = await variablesService.getAllForUser(user, {});
			expect(variables).toHaveLength(0);
		});

		it('user with projectVariable:list scope should be able to get project variables', async () => {
			// ARRANGE
			const user = await createAdmin();
			const project = await createTeamProject();

			const variable = await createProjectVariable(undefined, undefined, project);

			// ACT
			const variables = await variablesService.getAllForUser(user, {});

			// ASSERT
			expect(variables).toHaveLength(1);
			expect(variables[0]).toMatchObject({
				id: variable.id,
				key: variable.key,
				type: variable.type,
				value: variable.value,
				project: { id: project.id, name: project.name },
			});
		});

		it('state filter should work for global variable', async () => {
			// ARRANGE
			const user = await createAdmin();

			await createVariable('VAR1', 'value1');
			await createVariable('VAR2', '');

			// ACT
			const variables = await variablesService.getAllForUser(user, { state: 'empty' });

			// ASSERT
			expect(variables).toHaveLength(1);
			expect(variables[0]).toMatchObject({ key: 'VAR2' });
		});

		it('state and project filter should work for project variable', async () => {
			// ARRANGE
			const user = await createAdmin();
			const project1 = await createTeamProject();
			const project2 = await createTeamProject();

			await createProjectVariable('VAR1', 'value1', project1);
			await createProjectVariable('VAR2', '', project1);
			await createProjectVariable('VAR3', 'value3', project2);

			// ACT
			const variables = await variablesService.getAllForUser(user, {
				state: 'empty',
				projectId: project1.id,
			});

			// ASSERT
			expect(variables).toHaveLength(1);
			expect(variables[0]).toMatchObject({ key: 'VAR2', project: { id: project1.id } });
		});
	});

	describe('getForUser', () => {
		it('user with variable:read scope should be able to get a variable', async () => {
			// ARRANGE
			const user = await createMember();
			const variable = await createVariable();

			// ACT
			const fetchedVariable = await variablesService.getForUser(user, variable.id);

			// ASSERT
			expect(fetchedVariable).toBeDefined();
			expect(fetchedVariable).toMatchObject({
				id: variable.id,
				key: variable.key,
				type: variable.type,
				value: variable.value,
			});
		});

		it('user without projectVariable:read scope should not be able to get a project variable', async () => {
			// ARRANGE
			const user = await createMember();
			const project = await createTeamProject();

			const variable = await createProjectVariable(undefined, undefined, project);

			// ACT & ASSERT
			await expect(variablesService.getForUser(user, variable.id)).rejects.toThrow(
				'You are not allowed to access this variable',
			);
		});

		it('user with projectVariable:read scope should be able to get a project variable', async () => {
			// ARRANGE
			const user = await createAdmin();
			const project = await createTeamProject();

			const variable = await createProjectVariable(undefined, undefined, project);

			// ACT
			const fetchedVariable = await variablesService.getForUser(user, variable.id);

			// ASSERT
			expect(fetchedVariable).toBeDefined();
			expect(fetchedVariable).toMatchObject({
				id: variable.id,
				key: variable.key,
				type: variable.type,
				value: variable.value,
				project: { id: project.id, name: project.name },
			});
		});
	});

	describe('deleteForUser', () => {
		it('user without global variable:delete scope should not be able to delete a global variable', async () => {
			// ARRANGE
			const user = await createMember();
			const variable = await createVariable();

			// ACT & ASSERT
			await expect(variablesService.deleteForUser(user, variable.id)).rejects.toThrow(
				'You are not allowed to delete this variable',
			);
		});

		it('user with global variable:delete scope should be able to delete a global variable', async () => {
			// ARRANGE
			const user = await createAdmin();
			const variable = await createVariable();

			// ACT
			await variablesService.deleteForUser(user, variable.id);

			// ASSERT
			expect(await variablesService.getAllForUser(user, {})).toHaveLength(0);
		});

		it('user with global projectVariable:delete scope should be able to delete a project variable', async () => {
			// ARRANGE
			const user = await createAdmin();
			const project = await createTeamProject();

			const variable = await createProjectVariable(undefined, undefined, project);

			// ACT
			await variablesService.deleteForUser(user, variable.id);

			// ASSERT
			const variables = await variablesService.getAllForUser(user, {});
			expect(variables).toHaveLength(0);
		});

		it('user without projectVariable:delete scope should not be able to delete a project variable', async () => {
			// ARRANGE
			const user = await createMember();
			const project = await createTeamProject();
			await linkUserToProject(user, project, 'project:viewer');

			const variable = await createProjectVariable(undefined, undefined, project);

			// ACT & ASSERT
			await expect(variablesService.deleteForUser(user, variable.id)).rejects.toThrow(
				'You are not allowed to delete this variable',
			);
		});

		it.each<AssignableProjectRole>(['project:admin', 'project:editor'])(
			'user with projectVariable:delete scope (role %s) should be able to delete a project variable in that project',
			async (role) => {
				// ARRANGE
				const user = await createMember();
				const project = await createTeamProject();
				await linkUserToProject(user, project, role);

				const variable = await createProjectVariable(undefined, undefined, project);

				// ACT
				await variablesService.deleteForUser(user, variable.id);

				// ASSERT
				const variables = await variablesService.getAllForUser(user, {});
				expect(variables).toHaveLength(0);
			},
		);
	});

	describe('update', () => {
		it('user without global variable:update scope should not be able to update a global variable', async () => {
			// ARRANGE
			const user = await createMember();
			const variable = await createVariable('VAR1', 'value1');

			// ACT & ASSERT
			await expect(
				variablesService.update(user, variable.id, {
					key: 'VAR1',
					type: 'string',
					value: 'value2',
				}),
			).rejects.toThrow('You are not allowed to update this variable');
		});

		it('user with global variable:update scope should be able to update a global variable', async () => {
			// ARRANGE
			const user = await createAdmin();
			const variable = await createVariable('VAR1', 'value1');

			// ACT
			const updatedVariable = await variablesService.update(user, variable.id, {
				value: 'value2',
			});

			// ASSERT
			expect(updatedVariable).toBeDefined();
			expect(updatedVariable).toMatchObject({
				id: variable.id,
				key: 'VAR1',
				type: 'string',
				value: 'value2',
			});
		});

		it('user without projectVariable:update scope should not be able to update a project variable', async () => {
			// ARRANGE
			const user = await createMember();
			const project = await createTeamProject();
			const variable = await createProjectVariable('VAR1', 'value1', project);

			// ACT & ASSERT
			await expect(
				variablesService.update(user, variable.id, {
					value: 'value2',
				}),
			).rejects.toThrow('You are not allowed to update this variable');
		});

		it('user without projectVariable:update scope on destination project should not be able to update a project variable', async () => {
			// ARRANGE
			const user = await createMember();
			const project1 = await createTeamProject();
			const project2 = await createTeamProject();
			await linkUserToProject(user, project1, 'project:editor');

			const variable = await createProjectVariable('VAR1', 'value1', project1);

			// ACT & ASSERT
			await expect(
				variablesService.update(user, variable.id, {
					key: 'VAR1',
					type: 'string',
					value: 'value2',
					projectId: project2.id,
				}),
			).rejects.toThrow('You are not allowed to move this variable to the specified project');
		});

		it('user without global projectVariable:update scope should not be able to update a project variable to global', async () => {
			// ARRANGE
			const user = await createMember();
			const project = await createTeamProject();
			await linkUserToProject(user, project, 'project:editor');

			const variable = await createProjectVariable('VAR1', 'value1', project);

			// ACT & ASSERT
			await expect(
				variablesService.update(user, variable.id, {
					key: 'VAR1',
					type: 'string',
					value: 'value2',
					projectId: null,
				}),
			).rejects.toThrow('You are not allowed to move this variable to the global scope');
		});

		it('user with projectVariable:update scope should be able to update a project variable in that project', async () => {
			// ARRANGE
			const user = await createMember();
			const project = await createTeamProject();
			await linkUserToProject(user, project, 'project:editor');

			const variable = await createProjectVariable('VAR1', 'value1', project);

			// ACT
			const updatedVariable = await variablesService.update(user, variable.id, {
				key: 'VAR1',
				type: 'string',
				value: 'value2',
				projectId: project.id,
			});

			// ASSERT
			expect(updatedVariable).toBeDefined();
			expect(updatedVariable).toMatchObject({
				id: variable.id,
				key: 'VAR1',
				type: 'string',
				value: 'value2',
				project: { id: project.id, name: project.name },
			});
		});

		it('user should not be able to change variable key to one that already exists (global)', async () => {
			// ARRANGE
			const user = await createAdmin();
			await createVariable('VAR1', 'value1');
			const variable2 = await createVariable('VAR2', 'value2');

			// ACT & ASSERT
			await expect(
				variablesService.update(user, variable2.id, {
					key: 'VAR1',
					type: 'string',
					value: 'value2',
				}),
			).rejects.toThrow('A global variable with key "VAR1" already exists');
		});

		it('user should not be able to change variable key to one that already exists (project)', async () => {
			// ARRANGE
			const user = await createAdmin();
			const project = await createTeamProject();

			await createProjectVariable('VAR1', 'value1', project);
			const variable2 = await createProjectVariable('VAR2', 'value2', project);

			// ACT & ASSERT
			await expect(
				variablesService.update(user, variable2.id, {
					key: 'VAR1',
					type: 'string',
					value: 'value2',
					projectId: project.id,
				}),
			).rejects.toThrow('A variable with key "VAR1" already exists in the specified project');
		});

		it('user should not be able to move a variable into a project that already has that key', async () => {
			// ARRANGE
			const user = await createAdmin();
			const target = await createTeamProject();
			const source = await createTeamProject();
			await createProjectVariable('SHARED_KEY', '1', target);
			const moved = await createProjectVariable('SHARED_KEY', '2', source);

			// ACT & ASSERT — only the scope changes, but the key would collide
			await expect(
				variablesService.update(user, moved.id, { projectId: target.id }),
			).rejects.toThrow('A variable with key "SHARED_KEY" already exists in the specified project');
		});

		it('user should not be able to change variable key to one that already exists (global -> project)', async () => {
			// ARRANGE
			const user = await createAdmin();
			const variable1 = await createVariable('VAR1', 'value1');
			const project = await createTeamProject();
			await createProjectVariable('VAR2', 'value2', project);

			// ACT & ASSERT
			await expect(
				variablesService.update(user, variable1.id, {
					key: 'VAR2',
					type: 'string',
					value: 'value1',
					projectId: project.id,
				}),
			).rejects.toThrow('A variable with key "VAR2" already exists in the specified project');
		});

		it('user should not be able to change variable key to one that already exists (project -> global)', async () => {
			// ARRANGE
			const user = await createAdmin();
			const project = await createTeamProject();
			const variable1 = await createProjectVariable('VAR1', 'value1', project);
			await createVariable('VAR2', 'value2');

			// ACT & ASSERT
			await expect(
				variablesService.update(user, variable1.id, {
					key: 'VAR2',
					type: 'string',
					value: 'value1',
					projectId: null,
				}),
			).rejects.toThrow('A global variable with key "VAR2" already exists');
		});

		it('user with projectVariable:update scope on both projects should be able to update variable on destination project', async () => {
			// ARRANGE
			const user = await createMember();
			const project1 = await createTeamProject();
			const project2 = await createTeamProject();
			await linkUserToProject(user, project1, 'project:editor');
			await linkUserToProject(user, project2, 'project:editor');

			const variable = await createProjectVariable('VAR1', 'value1', project1);

			// ACT
			const updatedVariable = await variablesService.update(user, variable.id, {
				key: 'VAR1',
				type: 'string',
				value: 'value2',
				projectId: project2.id,
			});

			// ASSERT
			expect(updatedVariable).toBeDefined();
			expect(updatedVariable).toMatchObject({
				id: variable.id,
				key: 'VAR1',
				type: 'string',
				value: 'value2',
				project: { id: project2.id, name: project2.name },
			});
		});

		describe('variable key validation', () => {
			const legacyInvalidVariableKey = '1_old_invalid_key';
			const validVariableKey = 'iSupportDot_Notation';

			it('should allow updating value without changing legacy key that does not fulfill regex rule', async () => {
				const admin = await createAdmin();
				const variable = await createVariable(legacyInvalidVariableKey, 'foo');

				const updatedVariable = await variablesService.update(admin, variable.id, {
					value: 'new value',
				});

				expect(updatedVariable.key).toBe(legacyInvalidVariableKey);
				expect(updatedVariable.value).toBe('new value');
			});

			it('should allow changing key from one invalid format to valid', async () => {
				const admin = await createAdmin();
				const variable = await createVariable(legacyInvalidVariableKey, 'foo');

				const updatedVariable = await variablesService.update(admin, variable.id, {
					key: validVariableKey,
				});

				expect(updatedVariable.key).toBe(validVariableKey);
			});

			it('should reject changing key from invalid format to invalid fromat', async () => {
				const admin = await createAdmin();
				const variable = await createVariable(legacyInvalidVariableKey, 'foo');

				await expect(
					variablesService.update(admin, variable.id, {
						key: legacyInvalidVariableKey + 'changed-and-still-invalid',
					}),
				).rejects.toThrow(
					"When changing the variable key, it can only contain letters, numbers, and underscores (A-Za-z0-9_). Existing keys that don't follow this rule can be kept as-is for backwards-compatibility",
				);
			});

			it('should reject changing key from valid to invalid format', async () => {
				const admin = await createAdmin();
				const variable = await createVariable(validVariableKey, 'foo');

				await expect(
					variablesService.update(admin, variable.id, { key: legacyInvalidVariableKey }),
				).rejects.toThrow(
					"When changing the variable key, it can only contain letters, numbers, and underscores (A-Za-z0-9_). Existing keys that don't follow this rule can be kept as-is for backwards-compatibility",
				);
			});
		});
	});
});
