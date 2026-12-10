import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getProjectByNameOrFail,
	linkUserToProject,
	getAllProjectRelations,
	getProjectRoleForUser,
	testDb,
	mockInstance,
} from '@n8n/backend-test-utils';
import { EntityManager } from '@n8n/typeorm';
import {
	GLOBAL_MEMBER_ROLE,
	ProjectRepository,
	ProjectRelationRepository,
	ProjectRelation,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { MockInstance } from 'vitest';

import { FeatureNotLicensedError } from '@/errors/feature-not-licensed.error';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { ProjectService } from '@/services/project.service.ee';
import { Telemetry } from '@/telemetry';
import {
	createMemberWithApiKey,
	createOwnerWithApiKey,
	createAdmin,
	createMember,
	createUserShell,
	createServiceAccountWithProject,
} from '@test-integration/db/users';
import { setupTestServer } from '@test-integration/utils';
import { publicApiEndpoints } from '@test-integration/endpoint-groups/public-api';

describe('Projects in Public API', () => {
	const testServer = setupTestServer({ endpointGroups: [publicApiEndpoints] });
	mockInstance(Telemetry);

	let emitSpy: MockInstance<EventService['emit']>;

	beforeAll(async () => {
		await testDb.init();
	});

	beforeEach(async () => {
		await testDb.truncate(['Project', 'User']);
		emitSpy = vi.spyOn(Container.get(EventService), 'emit');
	});

	afterEach(() => {
		emitSpy.mockRestore();
	});

	describe('GET /projects', () => {
		it('if licensed, should return all projects with pagination', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const projects = await Promise.all([
				createTeamProject(),
				createTeamProject(),
				createTeamProject(),
			]);

			/**
			 * Act
			 */
			const response = await testServer.publicApiAgentFor(owner).get('/projects');

			/**
			 * Assert
			 */
			expect(response.status).toBe(200);
			expect(response.body).toHaveProperty('data');
			expect(response.body).toHaveProperty('nextCursor');
			expect(Array.isArray(response.body.data)).toBe(true);
			expect(response.body.data.length).toBe(projects.length + 1); // +1 for the owner's personal project

			projects.forEach(({ id, name }) => {
				expect(response.body.data).toContainEqual(expect.objectContaining({ id, name }));
			});
		});

		it('if not authenticated, should reject', async () => {
			/**
			 * Act
			 */
			const response = await testServer.publicApiAgentWithoutApiKey().get('/projects');

			/**
			 * Assert
			 */
			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message', 'Unauthorized');
		});

		it('if not licensed, should reject', async () => {
			/**
			 * Arrange
			 */
			const owner = await createOwnerWithApiKey();

			/**
			 * Act
			 */
			const response = await testServer.publicApiAgentFor(owner).get('/projects');

			/**
			 * Assert
			 */
			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:projectRole:admin').message,
			);
		});

		it('if missing scope, should reject', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const member = await createMemberWithApiKey();

			/**
			 * Act
			 */
			const response = await testServer.publicApiAgentFor(member).get('/projects');

			/**
			 * Assert
			 */
			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('should return every project field', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject('Marketing');

			const response = await testServer.publicApiAgentFor(owner).get('/projects');

			expect(response.status).toBe(200);
			expect(response.body.data).toContainEqual({
				id: project.id,
				name: 'Marketing',
				type: 'team',
				icon: null,
				description: null,
				customTelemetryTags: [],
				creatorId: null,
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
			});
		});

		it('should paginate with limit and cursor', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			await Promise.all([createTeamProject(), createTeamProject()]);

			const firstPage = await testServer.publicApiAgentFor(owner).get('/projects?limit=1');

			expect(firstPage.status).toBe(200);
			expect(firstPage.body.data).toHaveLength(1);
			expect(firstPage.body.nextCursor).toEqual(expect.any(String));

			const secondPage = await testServer
				.publicApiAgentFor(owner)
				.get(`/projects?cursor=${firstPage.body.nextCursor}`);

			expect(secondPage.status).toBe(200);
			expect(secondPage.body.data).toHaveLength(1);
			expect(secondPage.body.data[0].id).not.toBe(firstPage.body.data[0].id);
		});

		it('should reject an invalid cursor', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();

			const response = await testServer
				.publicApiAgentFor(owner)
				.get('/projects?cursor=not-a-cursor');

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty('message', 'An invalid cursor was provided');
		});
	});

	describe('POST /projects', () => {
		it('if licensed, should create a new project', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const projectPayload = { name: 'some-project' };

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentFor(owner)
				.post('/projects')
				.send(projectPayload);

			/**
			 * Assert
			 */
			expect(response.status).toBe(201);
			expect(response.body).toEqual({
				name: 'some-project',
				icon: null,
				type: 'team',
				creatorId: owner.id,
				description: null,
				customTelemetryTags: [],
				id: expect.any(String),
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
				role: 'project:admin',
				scopes: expect.any(Array),
			});
			await expect(getProjectByNameOrFail(projectPayload.name)).resolves.not.toThrow();
			expect(emitSpy).toHaveBeenCalledWith('team-project-created', {
				userId: owner.id,
				role: owner.role.slug,
				uiContext: undefined,
			});
		});

		it.each([-1, 1])('preserves fields and rejects an occupied ID with quota %s', async (limit) => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const payload = {
				id: 'source-project',
				name: ' Sales ',
				icon: { type: 'icon', value: 'briefcase', color: 'red' },
				description: '',
				customTelemetryTags: [
					{ key: ' team ', value: ' Sales ' },
					{ key: 'region', value: '' },
				],
			};
			const created = await testServer
				.publicApiAgentFor(owner)
				.post('/projects')
				.send(payload)
				.expect(201);
			expect(created.body).toMatchObject(payload);
			const repository = Container.get(ProjectRepository);
			const relations = Container.get(ProjectRelationRepository);
			const before = await repository.findOneByOrFail({ id: payload.id });
			const members = await relations.find({
				where: { projectId: payload.id },
				relations: ['role'],
			});
			expect(members).toMatchObject([{ userId: owner.id, role: { slug: 'project:admin' } }]);
			const otherOwner = await createOwnerWithApiKey();
			testServer.license.setQuota('quota:maxTeamProjects', limit);
			emitSpy.mockClear();

			const response = await testServer
				.publicApiAgentFor(otherOwner)
				.post('/projects')
				.send({ ...payload, name: 'Replacement' })
				.expect(409);

			expect(response.body.message).toBe('A project with this ID already exists');
			expect(await repository.findOneByOrFail({ id: payload.id })).toEqual(before);
			expect(
				await relations.find({ where: { projectId: payload.id }, relations: ['role'] }),
			).toEqual(members);
			expect(emitSpy).not.toHaveBeenCalledWith('team-project-created', expect.anything());
		});

		it('leaves a personal project unchanged when its ID is occupied', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const member = await createMember();
			const repository = Container.get(ProjectRepository);
			const project = await repository.getPersonalProjectForUserOrFail(member.id);
			const relations = Container.get(ProjectRelationRepository);
			const members = await relations.findBy({ projectId: project.id });

			await testServer
				.publicApiAgentFor(owner)
				.post('/projects')
				.send({ id: project.id, name: 'Replacement' })
				.expect(409);

			expect(await repository.findOneByOrFail({ id: project.id })).toEqual(project);
			expect(await relations.findBy({ projectId: project.id })).toEqual(members);
		});

		it('rolls back the project when the admin insert fails', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const insert = EntityManager.prototype.insert;
			const spy = vi.spyOn(EntityManager.prototype, 'insert').mockImplementation(async function (
				this: EntityManager,
				target,
				data,
			) {
				if (target === ProjectRelation) throw new Error('Admin insert failed');
				return await insert.call(this, target, data);
			});
			try {
				await testServer
					.publicApiAgentFor(owner)
					.post('/projects')
					.send({ id: 'rolled-back', name: 'Sales' })
					.expect(500);
				expect(await Container.get(ProjectRepository).findOneBy({ id: 'rolled-back' })).toBeNull();
				expect(
					await Container.get(ProjectRelationRepository).findBy({ projectId: 'rolled-back' }),
				).toEqual([]);
				expect(emitSpy).not.toHaveBeenCalledWith('team-project-created', expect.anything());
			} finally {
				spy.mockRestore();
			}
		});

		it('checks user scope for session callers', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const member = await createMember();
			await testServer
				.publicApiAgentWithCookie(member)
				.post('/projects')
				.send({ name: 'Sales' })
				.expect(403);
			const owner = await createOwnerWithApiKey();
			const response = await testServer
				.publicApiAgentWithCookie(owner)
				.post('/projects')
				.send({ name: 'Sales', icon: null, description: null, customTelemetryTags: [] })
				.expect(201);
			expect(response.body).toMatchObject({
				icon: null,
				description: null,
				customTelemetryTags: [],
			});
		});

		it('requires the API key scope even when the user can create projects', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey({ scopes: ['project:list'] });
			await testServer
				.publicApiAgentFor(owner)
				.post('/projects')
				.send({ name: 'Sales' })
				.expect(403);
		});

		it('if not authenticated, should reject', async () => {
			/**
			 * Arrange
			 */
			const projectPayload = { name: 'some-project' };

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentWithoutApiKey()
				.post('/projects')
				.send(projectPayload);

			/**
			 * Assert
			 */
			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message', 'Unauthorized');
		});

		it('if not licensed, should reject', async () => {
			/**
			 * Arrange
			 */
			const owner = await createOwnerWithApiKey();
			const projectPayload = { name: 'some-project' };

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentFor(owner)
				.post('/projects')
				.send(projectPayload);

			/**
			 * Assert
			 */
			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:projectRole:admin').message,
			);
		});

		it('if missing scope, should reject', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const member = await createMemberWithApiKey();
			const projectPayload = { name: 'some-project' };

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentFor(member)
				.post('/projects')
				.send(projectPayload);

			/**
			 * Assert
			 */
			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('should reject a body without a name', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();

			const response = await testServer.publicApiAgentFor(owner).post('/projects').send({});

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty(
				'message',
				"request/body must have required property 'name'",
			);
		});

		it('should reject an unknown body key', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();

			const response = await testServer
				.publicApiAgentFor(owner)
				.post('/projects')
				.send({ name: 'some-project', extra: true });

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty(
				'message',
				"request/body Unrecognized key(s) in object: 'extra'",
			);
		});

		it.each(['type'])('should reject the read-only field %s', async (key) => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();

			const response = await testServer
				.publicApiAgentFor(owner)
				.post('/projects')
				.send({ name: 'some-project', [key]: 'team' });

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty('message', `request/body/${key} is read-only`);
		});
	});

	describe('DELETE /projects/:id', () => {
		it('if licensed, should delete a project', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject();
			const workflow = await createWorkflow({}, project);

			/**
			 * Act
			 */
			const response = await testServer.publicApiAgentFor(owner).delete(`/projects/${project.id}`);

			/**
			 * Assert
			 */
			expect(response.status).toBe(204);
			await expect(getProjectByNameOrFail(project.id)).rejects.toThrow();
			expect(emitSpy).toHaveBeenCalledWith('team-project-deleted', {
				userId: owner.id,
				role: owner.role.slug,
				projectId: project.id,
				removalType: 'delete',
				targetProjectId: undefined,
			});
			expect(emitSpy).toHaveBeenCalledWith(
				'workflow-deleted',
				expect.objectContaining({ workflowId: workflow.id, publicApi: 'other' }),
			);

			const list = await testServer.publicApiAgentFor(owner).get('/projects');
			expect(list.body.data).not.toContainEqual(expect.objectContaining({ id: project.id }));
		});

		it('if project not found, should reject with 404', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();

			const response = await testServer.publicApiAgentFor(owner).delete('/projects/unknown-id');

			expect(response.status).toBe(404);
		});

		it('if not authenticated, should reject', async () => {
			/**
			 * Arrange
			 */
			const project = await createTeamProject();

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentWithoutApiKey()
				.delete(`/projects/${project.id}`);

			/**
			 * Assert
			 */
			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message', 'Unauthorized');
		});

		it('if not licensed, should reject', async () => {
			/**
			 * Arrange
			 */
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject();

			/**
			 * Act
			 */
			const response = await testServer.publicApiAgentFor(owner).delete(`/projects/${project.id}`);

			/**
			 * Assert
			 */
			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:projectRole:admin').message,
			);
		});

		it('if missing scope, should reject', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createMemberWithApiKey();
			const project = await createTeamProject();

			/**
			 * Act
			 */
			const response = await testServer.publicApiAgentFor(owner).delete(`/projects/${project.id}`);

			/**
			 * Assert
			 */
			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});
	});

	describe('PUT /projects/:id', () => {
		it('if licensed, should update a project', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject('old-name');

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentFor(owner)
				.put(`/projects/${project.id}`)
				.send({ name: 'new-name' });

			/**
			 * Assert
			 */
			expect(response.status).toBe(204);
			await expect(getProjectByNameOrFail('new-name')).resolves.not.toThrow();
			expect(emitSpy).toHaveBeenCalledWith('team-project-updated', {
				userId: owner.id,
				role: owner.role.slug,
				projectId: project.id,
			});

			const list = await testServer.publicApiAgentFor(owner).get('/projects');
			expect(list.body.data).toContainEqual(
				expect.objectContaining({ id: project.id, name: 'new-name' }),
			);
		});

		it('if project not found, should reject with 404', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();

			const response = await testServer
				.publicApiAgentFor(owner)
				.put('/projects/unknown-id')
				.send({ name: 'new-name' });

			expect(response.status).toBe(404);
		});

		it('if not authenticated, should reject', async () => {
			/**
			 * Arrange
			 */
			const project = await createTeamProject();

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentWithoutApiKey()
				.put(`/projects/${project.id}`)
				.send({ name: 'new-name' });

			/**
			 * Assert
			 */
			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message', 'Unauthorized');
		});

		it('if not licensed, should reject', async () => {
			/**
			 * Arrange
			 */
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject();

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentFor(owner)
				.put(`/projects/${project.id}`)
				.send({ name: 'new-name' });

			/**
			 * Assert
			 */
			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:projectRole:admin').message,
			);
		});

		it('if missing scope, should reject', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const member = await createMemberWithApiKey();
			const project = await createTeamProject();

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentFor(member)
				.put(`/projects/${project.id}`)
				.send({ name: 'new-name' });

			/**
			 * Assert
			 */
			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('should reject an unknown body key', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject('old-name');

			const response = await testServer
				.publicApiAgentFor(owner)
				.put(`/projects/${project.id}`)
				.send({ name: 'new-name', icon: { type: 'icon', value: 'layers' } });

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty(
				'message',
				"request/body Unrecognized key(s) in object: 'icon'",
			);
			await expect(getProjectByNameOrFail('old-name')).resolves.not.toThrow();
		});

		it.each(['id', 'type'])('should reject the read-only field %s', async (key) => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject('old-name');

			const response = await testServer
				.publicApiAgentFor(owner)
				.put(`/projects/${project.id}`)
				.send({ name: 'new-name', [key]: 'team' });

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty('message', `request/body/${key} is read-only`);
			await expect(getProjectByNameOrFail('old-name')).resolves.not.toThrow();
		});
	});

	describe('GET /projects/:id/users', () => {
		it('if licensed, should return project members with pagination', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			testServer.license.enable('feat:projectRole:viewer');
			testServer.license.enable('feat:projectRole:editor');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject('shared-project', owner);
			const member1 = await createMember();
			const member2 = await createUserShell(GLOBAL_MEMBER_ROLE);
			await linkUserToProject(member1, project, 'project:viewer');
			await linkUserToProject(member2, project, 'project:editor');

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentFor(owner)
				.get(`/projects/${project.id}/users`);

			/**
			 * Assert
			 */
			expect(response.status).toBe(200);
			expect(response.body).toHaveProperty('nextCursor');
			expect(response.body.data).toHaveLength(3); // owner (admin) + member1 + member2

			const memberIds = new Set(response.body.data.map((m: { id: string }) => m.id));
			expect(memberIds).toContain(owner.id);
			expect(memberIds).toContain(member1.id);

			// A shell user has no names yet, so this row shows every field, null columns included
			expect(response.body.data).toContainEqual({
				id: member2.id,
				email: member2.email,
				firstName: null,
				lastName: null,
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
				role: 'project:editor',
			});

			const adminRow = response.body.data.find((m: { id: string }) => m.id === owner.id);
			expect(adminRow.role).toBe('project:admin');
			const viewerRow = response.body.data.find((m: { id: string }) => m.id === member1.id);
			expect(viewerRow.role).toBe('project:viewer');
			const editorRow = response.body.data.find((m: { id: string }) => m.id === member2.id);
			expect(editorRow.role).toBe('project:editor');
		});

		it('if licensed, should return a service account member with its name and an empty email', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			testServer.license.enable('feat:projectRole:editor');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject('shared-project', owner);
			const serviceAccount = await createServiceAccountWithProject(
				GLOBAL_MEMBER_ROLE,
				'Deploy bot',
			);
			await linkUserToProject(serviceAccount, project, 'project:editor');

			/**
			 * Act
			 */
			const response = await testServer
				.publicApiAgentFor(owner)
				.get(`/projects/${project.id}/users`);

			/**
			 * Assert
			 */
			expect(response.status).toBe(200);
			expect(response.body.data).toContainEqual({
				id: serviceAccount.id,
				email: '',
				firstName: 'Deploy bot',
				lastName: null,
				createdAt: expect.any(String),
				updatedAt: expect.any(String),
				role: 'project:editor',
			});
		});

		it('if licensed, should respect limit and cursor for pagination', async () => {
			/**
			 * Arrange
			 */
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			testServer.license.enable('feat:projectRole:viewer');
			testServer.license.enable('feat:projectRole:editor');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject('shared-project', owner);
			const member1 = await createMember();
			const member2 = await createMember();
			await linkUserToProject(member1, project, 'project:viewer');
			await linkUserToProject(member2, project, 'project:editor');

			/**
			 * Act – first page
			 */
			const first = await testServer
				.publicApiAgentFor(owner)
				.get(`/projects/${project.id}/users`)
				.query({ limit: 2 });

			/**
			 * Assert first page
			 */
			expect(first.status).toBe(200);
			expect(first.body.data.length).toBe(2);
			expect(first.body.nextCursor).toBeDefined();

			/**
			 * Act – second page
			 */
			const second = await testServer
				.publicApiAgentFor(owner)
				.get(`/projects/${project.id}/users`)
				.query({ limit: 2, cursor: first.body.nextCursor });

			/**
			 * Assert second page
			 */
			expect(second.status).toBe(200);
			expect(second.body.data.length).toBe(1);
			const allIds = [
				...first.body.data.map((m: { id: string }) => m.id),
				...second.body.data.map((m: { id: string }) => m.id),
			];
			expect(new Set(allIds).size).toBe(3);
		});

		it('if not authenticated, should reject', async () => {
			const project = await createTeamProject();

			const response = await testServer
				.publicApiAgentWithoutApiKey()
				.get(`/projects/${project.id}/users`);

			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message', 'Unauthorized');
		});

		it('if not licensed, should reject', async () => {
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject();

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(`/projects/${project.id}/users`);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:projectRole:admin').message,
			);
		});

		it('if project not found, should reject with 404', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();

			const response = await testServer.publicApiAgentFor(owner).get('/projects/123456/users');

			expect(response.status).toBe(404);
			expect(response.body).toHaveProperty('message', 'Could not find project with ID "123456"');
		});

		it('if user has no access to project, should reject with 404', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const member = await createMemberWithApiKey({ scopes: ['user:list'] });
			const project = await createTeamProject('other-owner-project', owner);

			const response = await testServer
				.publicApiAgentFor(member)
				.get(`/projects/${project.id}/users`);

			expect(response.status).toBe(404);
			expect(response.body).toHaveProperty(
				'message',
				`Could not find project with ID "${project.id}"`,
			);
		});

		it('if missing scope, should reject', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey({ scopes: ['project:list'] });
			const project = await createTeamProject('shared-project', owner);

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(`/projects/${project.id}/users`);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		it('should reject an invalid cursor', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject('shared-project', owner);

			const response = await testServer
				.publicApiAgentFor(owner)
				.get(`/projects/${project.id}/users?cursor=not-a-cursor`);

			expect(response.status).toBe(400);
			expect(response.body).toHaveProperty('message', 'An invalid cursor was provided');
		});
	});

	describe('POST /projects/:id/users', () => {
		it('if not authenticated, should reject with 401', async () => {
			const project = await createTeamProject();

			const response = await testServer
				.publicApiAgentWithoutApiKey()
				.post(`/projects/${project.id}/users`);

			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message', 'Unauthorized');
		});

		it('if not licensed, should reject with a 403', async () => {
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject();
			const member = await createMember();

			const payload = {
				relations: [
					{
						userId: member.id,
						role: 'project:viewer',
					},
				],
			};

			const response = await testServer
				.publicApiAgentFor(owner)
				.post(`/projects/${project.id}/users`)
				.send(payload);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:projectRole:admin').message,
			);
		});

		it('if missing scope, should reject with 403', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const member = await createMemberWithApiKey();
			const project = await createTeamProject();

			const payload = {
				relations: [
					{
						userId: member.id,
						role: 'project:viewer',
					},
				],
			};

			const response = await testServer
				.publicApiAgentFor(member)
				.post(`/projects/${project.id}/users`)
				.send(payload);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		describe('when user has correct license', () => {
			beforeEach(() => {
				testServer.license.setQuota('quota:maxTeamProjects', -1);
				testServer.license.enable('feat:projectRole:admin');
			});

			it("should reject with 400 if the payload can't be validated", async () => {
				// ARRANGE
				const owner = await createOwnerWithApiKey();
				const member = await createMember();

				const payload = {
					relations: [
						{
							userId: member.id,
							// field does not exist
							invalidField: 'invalidValue',
						},
					],
				};

				// ACT
				const response = await testServer
					.publicApiAgentFor(owner)
					.post('/projects/123456/users')
					.send(payload)
					.expect(400);

				// ASSERT
				expect(response.body).toHaveProperty(
					'message',
					"request/body/relations/0 must have required property 'role'",
				);
			});

			it('should reject with 400 if the body is empty', async () => {
				const owner = await createOwnerWithApiKey();
				const project = await createTeamProject('shared-project', owner);

				const response = await testServer
					.publicApiAgentFor(owner)
					.post(`/projects/${project.id}/users`)
					.send({});

				expect(response.status).toBe(400);
				expect(response.body).toHaveProperty(
					'message',
					"request/body must have required property 'relations'",
				);
			});

			it('should reject if the relations have a role that do not exist', async () => {
				const owner = await createOwnerWithApiKey();
				const member = await createMember();
				const project = await createTeamProject('shared-project', owner);

				const payload = {
					relations: [
						{
							userId: member.id,
							role: 'project:invalid-role',
						},
					],
				};

				await testServer
					.publicApiAgentFor(owner)
					.post(`/projects/${project.id}/users`)
					.send(payload)
					.expect(400);

				// TODO: add message check once we properly validate role from database
			});

			it('should reject with 404 if no project found', async () => {
				const owner = await createOwnerWithApiKey();
				const member = await createMember();

				const payload = {
					relations: [
						{
							userId: member.id,
							role: 'project:viewer',
						},
					],
				};

				const response = await testServer
					.publicApiAgentFor(owner)
					.post('/projects/123456/users')
					.send(payload);

				expect(response.status).toBe(404);
				expect(response.body).toHaveProperty('message', 'Could not find project with ID: 123456');
			});

			it('should add expected users to project', async () => {
				testServer.license.enable('feat:projectRole:viewer');
				testServer.license.enable('feat:projectRole:editor');
				const owner = await createOwnerWithApiKey();
				const project = await createTeamProject('shared-project', owner);
				const member = await createMember();
				const member2 = await createMember();
				const projectBefore = await getAllProjectRelations({
					projectId: project.id,
				});

				const payload = {
					relations: [
						{
							userId: member.id,
							role: 'project:viewer',
						},
						{
							userId: member2.id,
							role: 'project:editor',
						},
					],
				};

				const addUsers = vi.spyOn(Container.get(ProjectService), 'addUsersToProject');

				const response = await testServer
					.publicApiAgentFor(owner)
					.post(`/projects/${project.id}/users`)
					.send(payload);

				const projectAfter = await getAllProjectRelations({
					projectId: project.id,
				});

				expect(response.status).toBe(201);
				expect(addUsers).toHaveBeenCalledWith(
					{
						user: expect.objectContaining({ id: owner.id }),
						projectId: project.id,
						relations: payload.relations,
						publicApi: 'other',
					},
					undefined,
				);
				addUsers.mockRestore();
				expect(response.text).toBe('');
				expect(response.headers['content-type']).toBeUndefined();
				expect(projectBefore.length).toEqual(1);
				expect(projectBefore[0].userId).toEqual(owner.id);

				expect(projectAfter.length).toEqual(3);
				const adminRelation = projectAfter.find(
					(relation) => relation.userId === owner.id && relation.role.slug === 'project:admin',
				);
				expect(adminRelation!.userId).toBe(owner.id);
				expect(adminRelation!.role.slug).toBe('project:admin');
				const viewerRelation = projectAfter.find(
					(relation) => relation.userId === member.id && relation.role.slug === 'project:viewer',
				);
				expect(viewerRelation!.userId).toBe(member.id);
				expect(viewerRelation!.role.slug).toBe('project:viewer');
				const editorRelation = projectAfter.find(
					(relation) => relation.userId === member2.id && relation.role.slug === 'project:editor',
				);
				expect(editorRelation!.userId).toBe(member2.id);
				expect(editorRelation!.role.slug).toBe('project:editor');
			});

			it('should reject with 400 if license does not include user role', async () => {
				const owner = await createOwnerWithApiKey();
				const project = await createTeamProject('shared-project', owner);
				const member = await createMember();

				const payload = {
					relations: [
						{
							userId: member.id,
							role: 'project:viewer',
						},
					],
				};

				const response = await testServer
					.publicApiAgentFor(owner)
					.post(`/projects/${project.id}/users`)
					.send(payload);

				expect(response.status).toBe(400);
				expect(response.body).toHaveProperty(
					'message',
					'Your instance is not licensed to use role "project:viewer".',
				);
			});

			it('should skip instance owners and admins and add the rest', async () => {
				const owner = await createOwnerWithApiKey();
				const [admin, member] = await Promise.all([createAdmin(), createMember()]);
				const project = await createTeamProject('shared-project', owner);

				await testServer
					.publicApiAgentFor(owner)
					.post(`/projects/${project.id}/users`)
					.send({
						relations: [
							{ userId: admin.id, role: 'project:admin' },
							{ userId: member.id, role: 'project:admin' },
						],
					})
					.expect(201);

				const relations = await getAllProjectRelations({ projectId: project.id });
				expect(relations.map((r) => r.userId).sort()).toEqual([owner.id, member.id].sort());
			});

			describe('when project roles are managed', () => {
				let managedSpy: MockInstance;
				beforeEach(() => {
					managedSpy = vi
						.spyOn(Container.get(ProvisioningService), 'isProjectRoleManaged')
						.mockResolvedValue(true);
				});
				afterEach(() => managedSpy.mockRestore());

				it('returns 403 and leaves membership unchanged', async () => {
					const owner = await createOwnerWithApiKey();
					const project = await createTeamProject('shared-project', owner);
					const member = await createMember();
					const before = await getAllProjectRelations({ projectId: project.id });

					const response = await testServer
						.publicApiAgentFor(owner)
						.post(`/projects/${project.id}/users`)
						.send({ relations: [{ userId: member.id, role: 'project:viewer' }] });

					expect(response.status).toBe(403);
					expect(response.body).toHaveProperty(
						'message',
						'Project roles are managed automatically and cannot be changed manually',
					);
					const after = await getAllProjectRelations({ projectId: project.id });
					expect(after.length).toEqual(before.length);
				});
			});
		});
	});

	describe('PATCH /projects/:id/users/:userId', () => {
		it('if not authenticated, should reject with 401', async () => {
			const response = await testServer
				.publicApiAgentWithoutApiKey()
				.patch('/projects/123/users/456')
				.send({ role: 'project:viewer' });

			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message', 'Unauthorized');
		});

		it('if not licensed, should reject with a 403', async () => {
			const owner = await createOwnerWithApiKey();

			const response = await testServer
				.publicApiAgentFor(owner)
				.patch('/projects/123/users/456')
				.send({ role: 'project:viewer' });

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:projectRole:admin').message,
			);
		});

		it('if missing scope, should reject with 403', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const member = await createMemberWithApiKey();

			const response = await testServer
				.publicApiAgentFor(member)
				.patch('/projects/123/users/456')
				.send({ role: 'project:viewer' });

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		describe('when user has correct license', () => {
			beforeEach(() => {
				testServer.license.setQuota('quota:maxTeamProjects', -1);
				testServer.license.enable('feat:projectRole:admin');
				// Enable role licenses required for role change operations
				testServer.license.enable('feat:projectRole:viewer');
				testServer.license.enable('feat:projectRole:editor');
			});

			it('should reject with 400 if the role do not exist', async () => {
				// ARRANGE
				const owner = await createOwnerWithApiKey();
				const member = await createMember();
				const project = await createTeamProject('shared-project', owner);
				await linkUserToProject(member, project, 'project:viewer');

				// ACT
				await testServer
					.publicApiAgentFor(owner)
					.patch(`/projects/${project.id}/users/${member.id}`)
					// role does not exist
					.send({ role: 'project:boss' })
					.expect(400);

				// ASSERT
				// TODO: add message check once we properly validate that the role exists
			});

			it("should change a user's role in a project", async () => {
				const owner = await createOwnerWithApiKey();
				const project = await createTeamProject('shared-project', owner);

				const member = await createMember();
				expect(await getProjectRoleForUser(project.id, member.id)).toBeUndefined();

				await linkUserToProject(member, project, 'project:viewer');
				expect(await getProjectRoleForUser(project.id, member.id)).toBe('project:viewer');

				await testServer
					.publicApiAgentFor(owner)
					.patch(`/projects/${project.id}/users/${member.id}`)
					.send({ role: 'project:editor' })
					.expect(204);

				expect(await getProjectRoleForUser(project.id, member.id)).toBe('project:editor');
			});

			it('should reject with 404 if no project found', async () => {
				const owner = await createOwnerWithApiKey();
				const member = await createMember();

				const response = await testServer
					.publicApiAgentFor(owner)
					.patch(`/projects/123456/users/${member.id}`)
					.send({ role: 'project:editor' })
					.expect(404);

				expect(response.body).toHaveProperty('message', 'Could not find project with ID: 123456');
			});

			it('should reject with 404 if user is not in the project', async () => {
				const owner = await createOwnerWithApiKey();
				const project = await createTeamProject('shared-project', owner);
				const member = await createMember();

				expect(await getProjectRoleForUser(project.id, member.id)).toBeUndefined();

				const response = await testServer
					.publicApiAgentFor(owner)
					.patch(`/projects/${project.id}/users/${member.id}`)
					.send({ role: 'project:editor' })
					.expect(404);

				expect(response.body).toHaveProperty(
					'message',
					`Could not find project with ID: ${project.id}`,
				);
			});

			describe('when project roles are managed', () => {
				let managedSpy: MockInstance;
				beforeEach(() => {
					managedSpy = vi
						.spyOn(Container.get(ProvisioningService), 'isProjectRoleManaged')
						.mockResolvedValue(true);
				});
				afterEach(() => managedSpy.mockRestore());

				it('returns 403 and leaves the role unchanged', async () => {
					const owner = await createOwnerWithApiKey();
					const project = await createTeamProject('shared-project', owner);
					const member = await createMember();
					await linkUserToProject(member, project, 'project:viewer');

					const response = await testServer
						.publicApiAgentFor(owner)
						.patch(`/projects/${project.id}/users/${member.id}`)
						.send({ role: 'project:editor' });

					expect(response.status).toBe(403);
					expect(response.body).toHaveProperty(
						'message',
						'Project roles are managed automatically and cannot be changed manually',
					);
					expect(await getProjectRoleForUser(project.id, member.id)).toBe('project:viewer');
				});
			});
		});
	});

	describe('DELETE /projects/:id/users/:userId', () => {
		it('if not authenticated, should reject with 401', async () => {
			const project = await createTeamProject();
			const member = await createMember();

			const response = await testServer
				.publicApiAgentWithoutApiKey()
				.delete(`/projects/${project.id}/users/${member.id}`);

			expect(response.status).toBe(401);
			expect(response.body).toHaveProperty('message', 'Unauthorized');
		});

		it('if not licensed, should reject with a 403', async () => {
			const owner = await createOwnerWithApiKey();
			const project = await createTeamProject();
			const member = await createMember();

			const response = await testServer
				.publicApiAgentFor(owner)
				.delete(`/projects/${project.id}/users/${member.id}`);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty(
				'message',
				new FeatureNotLicensedError('feat:projectRole:admin').message,
			);
		});

		it('if missing scope, should reject with 403', async () => {
			testServer.license.setQuota('quota:maxTeamProjects', -1);
			testServer.license.enable('feat:projectRole:admin');
			const member = await createMemberWithApiKey();
			const project = await createTeamProject();

			const response = await testServer
				.publicApiAgentFor(member)
				.delete(`/projects/${project.id}/users/${member.id}`);

			expect(response.status).toBe(403);
			expect(response.body).toHaveProperty('message', 'Forbidden');
		});

		describe('when user has correct license', () => {
			beforeEach(() => {
				testServer.license.setQuota('quota:maxTeamProjects', -1);
				testServer.license.enable('feat:projectRole:admin');
			});

			it('should remove given user from project', async () => {
				const owner = await createOwnerWithApiKey();
				const project = await createTeamProject('shared-project', owner);
				const member = await createMember();
				await linkUserToProject(member, project, 'project:viewer');
				const projectBefore = await getAllProjectRelations({
					projectId: project.id,
				});

				const response = await testServer
					.publicApiAgentFor(owner)
					.delete(`/projects/${project.id}/users/${member.id}`);

				const projectAfter = await getAllProjectRelations({
					projectId: project.id,
				});

				expect(response.status).toBe(204);
				expect(projectBefore.length).toEqual(2);
				expect(projectBefore.find((p) => p.role.slug === 'project:admin')?.userId).toEqual(
					owner.id,
				);
				expect(projectBefore.find((p) => p.role.slug === 'project:viewer')?.userId).toEqual(
					member.id,
				);

				expect(projectAfter.length).toEqual(1);
				expect(projectAfter[0].userId).toEqual(owner.id);
			});

			it('should reject with 404 if no project found', async () => {
				const owner = await createOwnerWithApiKey();
				const member = await createMember();

				const response = await testServer
					.publicApiAgentFor(owner)
					.delete(`/projects/123456/users/${member.id}`);

				expect(response.status).toBe(404);
				expect(response.body).toHaveProperty('message', 'Could not find project with ID: 123456');
			});

			it('should remain unchanged if user if not in project', async () => {
				const owner = await createOwnerWithApiKey();
				const project = await createTeamProject('shared-project', owner);
				const member = await createMember();
				const projectBefore = await getAllProjectRelations({
					projectId: project.id,
				});

				const response = await testServer
					.publicApiAgentFor(owner)
					.delete(`/projects/${project.id}/users/${member.id}`);

				const projectAfter = await getAllProjectRelations({
					projectId: project.id,
				});

				expect(response.status).toBe(204);
				expect(projectBefore.length).toEqual(1);
				expect(projectBefore[0].userId).toEqual(owner.id);

				expect(projectAfter.length).toEqual(1);
				expect(projectAfter[0].userId).toEqual(owner.id);
			});

			describe('when project roles are managed', () => {
				let managedSpy: MockInstance;
				beforeEach(() => {
					managedSpy = vi
						.spyOn(Container.get(ProvisioningService), 'isProjectRoleManaged')
						.mockResolvedValue(true);
				});
				afterEach(() => managedSpy.mockRestore());

				it('returns 403 and leaves membership unchanged', async () => {
					const owner = await createOwnerWithApiKey();
					const project = await createTeamProject('shared-project', owner);
					const member = await createMember();
					await linkUserToProject(member, project, 'project:viewer');
					const before = await getAllProjectRelations({ projectId: project.id });

					const response = await testServer
						.publicApiAgentFor(owner)
						.delete(`/projects/${project.id}/users/${member.id}`);

					expect(response.status).toBe(403);
					expect(response.body).toHaveProperty(
						'message',
						'Project roles are managed automatically and cannot be changed manually',
					);
					const after = await getAllProjectRelations({ projectId: project.id });
					expect(after.length).toEqual(before.length);
				});
			});
		});
	});
});
