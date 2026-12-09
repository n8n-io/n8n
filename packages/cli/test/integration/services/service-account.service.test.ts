import {
	createWorkflow,
	getPersonalProject,
	shareWorkflowWithProjects,
	testDb,
} from '@n8n/backend-test-utils';
import {
	AuthIdentity,
	Project,
	ProjectRelation,
	ProjectRepository,
	ServiceAccountDetails,
	SharedWorkflow,
	User,
	WorkflowEntity,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import type { Scope } from '@n8n/permissions';
import { DataSource, EntityManager } from '@n8n/typeorm';

import { userHasScopes } from '@/permissions.ee/check-access';
import { ServiceAccountService } from '@/services/service-account.service';
import { UserService } from '@/services/user.service';

import { createMember } from '../shared/db/users';

describe('ServiceAccountService', () => {
	let service: ServiceAccountService;
	let manager: EntityManager;

	beforeAll(async () => {
		await testDb.init();
		service = Container.get(ServiceAccountService);
		manager = Container.get(DataSource).manager;
	});

	beforeEach(async () => {
		await testDb.truncate([
			'SharedWorkflow',
			'WorkflowEntity',
			'ProjectRelation',
			'Project',
			'User',
		]);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	/**
	 * Every row that a service account owns, so a test can assert all of them at
	 * once. The project is found by its id: a deleted account sets `creatorId` to
	 * null, so a query by creator would miss a project that was left behind.
	 */
	async function rowsOf(serviceAccountId: string, projectId: string) {
		return {
			user: await manager.findOne(User, {
				where: { id: serviceAccountId },
				relations: { role: true },
			}),
			details: await manager.findOneBy(ServiceAccountDetails, { userId: serviceAccountId }),
			project: await manager.findOneBy(Project, { id: projectId }),
			relations: await manager.find(ProjectRelation, {
				where: { userId: serviceAccountId },
				relations: { role: true },
			}),
		};
	}

	describe('create', () => {
		it('creates the account, its details and a personal project with read-only ownership', async () => {
			const { serviceAccount, project } = await service.create('Support agent');

			const rows = await rowsOf(serviceAccount.id, project.id);
			expect(rows.user?.kind).toBe('service');
			expect(rows.user?.role.slug).toBe('global:agent');
			expect(rows.details?.name).toBe('Support agent');
			expect(rows.project).toMatchObject({
				id: project.id,
				type: 'personal',
				creatorId: serviceAccount.id,
				name: 'Support agent',
			});
			expect(rows.relations).toHaveLength(1);
			expect(rows.relations[0]).toMatchObject({ projectId: project.id });
			expect(rows.relations[0].role.slug).toBe('project:agentOwner');
		});

		it('saves no row when an insert fails', async () => {
			const save = EntityManager.prototype.save;
			vi.spyOn(EntityManager.prototype, 'save').mockImplementation(async function (
				this: EntityManager,
				...args: Parameters<EntityManager['save']>
			) {
				if (args[0] instanceof ProjectRelation) throw new Error('Insert failed');
				return await save.apply(this, args);
			} as EntityManager['save']);

			await expect(service.create('Support agent')).rejects.toThrow('Insert failed');

			expect(await manager.count(User, { where: { kind: 'service' } })).toBe(0);
			expect(await manager.count(ServiceAccountDetails)).toBe(0);
			expect(await manager.count(Project)).toBe(0);
		});
	});

	describe('remove', () => {
		// These accounts belong to no agent, so there is no agent row to delete first.
		const noAgent = { cleanUp: async () => {}, deleteInTransaction: async () => {} };

		it('removes the account, its details, its personal project and the shares into it', async () => {
			const person = await createMember();
			const workflow = await createWorkflow({}, person);
			const { serviceAccount, project } = await service.create('Support agent');
			await shareWorkflowWithProjects(workflow, [{ project }]);

			await service.remove(serviceAccount.id, person, undefined, {}, noAgent);

			expect(await rowsOf(serviceAccount.id, project.id)).toEqual({
				user: null,
				details: null,
				project: null,
				relations: [],
			});
			expect(await manager.existsBy(SharedWorkflow, { projectId: project.id })).toBe(false);
			// The person still owns the workflow.
			expect(await manager.existsBy(WorkflowEntity, { id: workflow.id })).toBe(true);
		});

		it('also removes an identity binding of the account', async () => {
			const person = await createMember();
			const { serviceAccount, project } = await service.create('Support agent');
			await manager.save(AuthIdentity.create(serviceAccount, 'agent-subject', 'oidc'));

			await service.remove(serviceAccount.id, person, undefined, {}, noAgent);

			expect(await rowsOf(serviceAccount.id, project.id)).toMatchObject({
				user: null,
				project: null,
			});
			expect(await manager.existsBy(AuthIdentity, { userId: serviceAccount.id })).toBe(false);
		});

		it('moves the work of the personal project to the transfer project, as for a person', async () => {
			const person = await createMember();
			const { serviceAccount, project } = await service.create('Support agent');
			const workflow = await createWorkflow({}, project);
			const target = await getPersonalProject(person);

			await service.remove(serviceAccount.id, person, target.id, {}, noAgent);

			expect(await rowsOf(serviceAccount.id, project.id)).toMatchObject({
				user: null,
				project: null,
			});
			const owner = await manager.findOneByOrFail(SharedWorkflow, {
				workflowId: workflow.id,
				role: 'workflow:owner',
			});
			expect(owner.projectId).toBe(target.id);
		});

		it('deletes the work of the personal project without a transfer project, as for a person', async () => {
			const person = await createMember();
			const { serviceAccount, project } = await service.create('Support agent');
			const workflow = await createWorkflow({}, project);

			await service.remove(serviceAccount.id, person, undefined, {}, noAgent);

			expect(await rowsOf(serviceAccount.id, project.id)).toMatchObject({
				user: null,
				project: null,
			});
			expect(await manager.existsBy(WorkflowEntity, { id: workflow.id })).toBe(false);
		});

		it('gives the agent account its read-only role back when the deletion fails', async () => {
			const person = await createMember();
			const { serviceAccount } = await service.create('Support agent');
			vi.spyOn(Container.get(UserService), 'deleteServiceAccount').mockRejectedValue(
				new Error('Delete failed'),
			);

			await expect(
				service.remove(serviceAccount.id, person, undefined, {}, noAgent),
			).rejects.toThrow('Delete failed');

			const [relation] = await manager.find(ProjectRelation, {
				where: { userId: serviceAccount.id },
				relations: { role: true },
			});
			expect(relation.role.slug).toBe('project:agentOwner');
		});

		it('does nothing for the id of a person', async () => {
			const person = await createMember();
			const actor = await createMember();

			await service.remove(person.id, actor, undefined, {}, noAgent);

			expect(await manager.existsBy(User, { id: person.id })).toBe(true);
			expect(await manager.existsBy(Project, { type: 'personal', creatorId: person.id })).toBe(
				true,
			);
		});
	});

	describe('personal project access', () => {
		const writeScopes: Scope[] = ['workflow:create', 'credential:create'];
		const readScopes: Scope[] = ['workflow:read', 'workflow:list', 'credential:list'];

		async function createAgentAccount() {
			const { serviceAccount, project } = await service.create('Support agent');
			const account = await manager.findOneOrFail(User, {
				where: { id: serviceAccount.id },
				relations: { role: { scopes: true } },
			});
			return { account, project };
		}

		const hasScopesInProject = async (account: User, projectId: string, scopes: Scope[]) =>
			await userHasScopes(account, scopes, false, { projectId });

		it('lets a new agent account only read and list in its personal project', async () => {
			const { account, project } = await createAgentAccount();

			expect(await hasScopesInProject(account, project.id, readScopes)).toBe(true);
			for (const scope of writeScopes) {
				expect(await hasScopesInProject(account, project.id, [scope])).toBe(false);
			}
			expect(await service.hasPersonalProjectFullAccess(account.id)).toBe(false);
		});

		it('still finds the personal project of the agent account', async () => {
			const { account, project } = await createAgentAccount();

			const found = await Container.get(ProjectRepository).getPersonalProjectForUser(account.id);

			expect(found?.id).toBe(project.id);
		});

		it('gives full ownership on opt-in and takes it away on opt-out', async () => {
			const { account, project } = await createAgentAccount();

			await service.setPersonalProjectFullAccess(account.id, true);

			expect(await service.hasPersonalProjectFullAccess(account.id)).toBe(true);
			expect(await hasScopesInProject(account, project.id, writeScopes)).toBe(true);
			const [relation] = await manager.find(ProjectRelation, {
				where: { userId: account.id },
				relations: { role: true },
			});
			expect(relation.role.slug).toBe('project:personalOwner');

			await service.setPersonalProjectFullAccess(account.id, false);

			expect(await service.hasPersonalProjectFullAccess(account.id)).toBe(false);
			for (const scope of writeScopes) {
				expect(await hasScopesInProject(account, project.id, [scope])).toBe(false);
			}
			expect(await hasScopesInProject(account, project.id, readScopes)).toBe(true);
		});

		it('refuses to change the access of a person', async () => {
			const person = await createMember();
			const personalProject = await getPersonalProject(person);

			await expect(service.setPersonalProjectFullAccess(person.id, false)).rejects.toThrow(
				UserError,
			);

			const [relation] = await manager.find(ProjectRelation, {
				where: { userId: person.id, projectId: personalProject.id },
				relations: { role: true },
			});
			expect(relation.role.slug).toBe('project:personalOwner');
		});
	});
});
