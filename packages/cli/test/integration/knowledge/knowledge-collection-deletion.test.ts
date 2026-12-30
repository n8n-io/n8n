import { EventService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	getPersonalProject,
	linkUserToProject,
	testModules,
} from '@n8n/backend-test-utils';
import {
	BinaryDataRepository,
	SettingsRepository,
	SharedWorkflowRepository,
	UserRepository,
	type Project,
	type User,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import {
	AgentKnowledgeDependency,
	KnowledgeCollection,
	KnowledgeFile,
} from '@/modules/knowledge/entities';
import { KnowledgeFileStore } from '@/modules/knowledge/files/knowledge-file-store';
import { KnowledgeConfig } from '@/modules/knowledge/knowledge.config';
import { KnowledgeProjectDeletionRepository } from '@/modules/knowledge/repositories/knowledge-project-deletion.repository';
import { ProjectService } from '@/services/project.service.ee';
import { UserService } from '@/services/user.service';

import { createAgent } from '../shared/db/agents';
import { createMember, createOwner } from '../shared/db/users';
import { setupTestServer } from '../shared/utils';

beforeAll(async () => {
	await testModules.loadModules(['knowledge', 'agents']);
});

// The test server registers module routes only when it loads an endpoint group.
const server = setupTestServer({ endpointGroups: ['ai'] });

describe('stored content of collection files when a project or a user is deleted', () => {
	let owner: User;
	let editor: User;
	let project: Project;

	beforeEach(async () => {
		Container.get(KnowledgeConfig).collectionsEnabled = true;

		owner = await createOwner();
		editor = await createMember();
		project = await createTeamProject('Support', owner);
		await linkUserToProject(editor, project, 'project:editor');
	});

	async function createCollection(projectId: string, name: string, user = editor) {
		const response = await server
			.authAgentFor(user)
			.post(`/projects/${projectId}/knowledge/collections`)
			.send({ name, description: `${name} documents` });
		expect(response.status).toBe(200);
		return response.body.data as { id: string; slug: string };
	}

	async function uploadFile(
		projectId: string,
		collectionId: string,
		filename: string,
		user = editor,
	) {
		return await server
			.authAgentFor(user)
			.post(`/projects/${projectId}/knowledge/collections/${collectionId}/files`)
			.attach('files', Buffer.from('Refunds take five days.'), {
				filename,
				contentType: 'text/plain',
			});
	}

	async function uploadStoredFile(
		projectId: string,
		collectionId: string,
		filename: string,
		user = editor,
	) {
		const response = await uploadFile(projectId, collectionId, filename, user);
		expect(response.status).toBe(200);
		const [uploaded] = response.body.data as Array<{ id: string }>;

		return await Container.get(DataSource)
			.getRepository(KnowledgeFile)
			.findOneByOrFail({ id: uploaded.id });
	}

	async function readStoredContent({ storedAt, storageKey }: KnowledgeFile) {
		return await Container.get(KnowledgeFileStore).readAsBuffer({ storedAt, storageKey });
	}

	async function findCollection(id: string) {
		return await Container.get(DataSource).getRepository(KnowledgeCollection).findOneBy({ id });
	}

	async function hasDeletionMarker(projectId: string) {
		return await Container.get(SettingsRepository).existsBy({
			key: `knowledge.projectDeletion.${projectId}`,
		});
	}

	describe('project delete', () => {
		it('deletes the stored content of the files of its collections and keeps the content of another project', async () => {
			const refunds = await createCollection(project.id, 'Refunds');
			const pricing = await createCollection(project.id, 'Pricing');
			const files = [
				await uploadStoredFile(project.id, refunds.id, 'refunds.txt'),
				await uploadStoredFile(project.id, pricing.id, 'pricing.txt'),
			];
			const otherProject = await createTeamProject('Sales', owner);
			const leads = await createCollection(otherProject.id, 'Leads', owner);
			const otherFile = await uploadStoredFile(otherProject.id, leads.id, 'leads.txt', owner);

			await Container.get(ProjectService).deleteProject(owner, project.id);

			for (const file of files) {
				expect(await readStoredContent(file)).toBeNull();
			}

			expect(await readStoredContent(otherFile)).not.toBeNull();
			expect(await hasDeletionMarker(project.id)).toBe(false);
		});

		it('deletes the stored content when the collections flag is off', async () => {
			const refunds = await createCollection(project.id, 'Refunds');
			const file = await uploadStoredFile(project.id, refunds.id, 'refunds.txt');
			Container.get(KnowledgeConfig).collectionsEnabled = false;

			await Container.get(ProjectService).deleteProject(owner, project.id);

			expect(await readStoredContent(file)).toBeNull();
		});

		it('moves the collections with their files to the target project', async () => {
			const refunds = await createCollection(project.id, 'Refunds');
			const file = await uploadStoredFile(project.id, refunds.id, 'refunds.txt');
			const target = await createTeamProject('Sales', owner);
			await createCollection(target.id, 'Refunds', owner);
			const updatedAtBefore = (await findCollection(refunds.id))?.updatedAt;

			await Container.get(ProjectService).deleteProject(owner, project.id, {
				migrateToProject: target.id,
			});

			expect(await findCollection(refunds.id)).toMatchObject({
				projectId: target.id,
				name: `Refunds (${refunds.slug})`,
				updatedAt: updatedAtBefore,
			});
			expect(await readStoredContent(file)).not.toBeNull();
			expect(await hasDeletionMarker(project.id)).toBe(false);
		});

		it('tells the agents of another project that they lost a moved collection', async () => {
			const refunds = await createCollection(project.id, 'Refunds');
			// The delete removes the agents of the deleted project first, so use an agent of a third project.
			const marketing = await createTeamProject('Marketing', owner);
			const agent = await createAgent({ projectId: marketing.id });
			await Container.get(DataSource)
				.getRepository(AgentKnowledgeDependency)
				.insert({ agentId: agent.id, knowledgeCollectionId: refunds.id });
			const target = await createTeamProject('Sales', owner);
			const emit = vi.spyOn(Container.get(EventService), 'emit');

			await Container.get(ProjectService).deleteProject(owner, project.id, {
				migrateToProject: target.id,
			});

			expect(emit).toHaveBeenCalledWith('knowledge-collection-removed-from-agents', {
				collectionId: refunds.id,
				agentIds: [agent.id],
				reason: 'moved',
			});
		});

		it('adds a number to the name when the target project has the name with the slug too', async () => {
			const refunds = await createCollection(project.id, 'Refunds');
			const target = await createTeamProject('Sales', owner);
			await createCollection(target.id, 'Refunds', owner);
			await createCollection(target.id, `Refunds (${refunds.slug})`, owner);

			await Container.get(ProjectService).deleteProject(owner, project.id, {
				migrateToProject: target.id,
			});

			expect(await findCollection(refunds.id)).toMatchObject({
				projectId: target.id,
				name: `Refunds (${refunds.slug}) 2`,
			});
		});

		it('accepts new collections again when a move to the target project fails', async () => {
			await createCollection(project.id, 'Refunds');
			const target = await createTeamProject('Sales', owner);
			vi.spyOn(Container.get(SharedWorkflowRepository), 'makeOwner').mockRejectedValueOnce(
				new Error('Database is not available'),
			);

			await expect(
				Container.get(ProjectService).deleteProject(owner, project.id, {
					migrateToProject: target.id,
				}),
			).rejects.toThrow('Database is not available');

			await createCollection(project.id, 'Pricing');
		});

		it('refuses a new collection while the project is being deleted', async () => {
			await Container.get(KnowledgeProjectDeletionRepository).beginDeletion(project.id);

			const response = await server
				.authAgentFor(editor)
				.post(`/projects/${project.id}/knowledge/collections`)
				.send({ name: 'Late', description: 'Late documents' });

			expect(response.status).toBe(400);
			expect(response.body.message).toBe(
				"This project is being deleted. Knowledge collections can't be created in it.",
			);
		});

		it('refuses the transfer before anything moves when the target project is being deleted', async () => {
			const refunds = await createCollection(project.id, 'Refunds');
			const target = await createTeamProject('Sales', owner);
			await Container.get(KnowledgeProjectDeletionRepository).beginDeletion(target.id);

			await expect(
				Container.get(ProjectService).deleteProject(owner, project.id, {
					migrateToProject: target.id,
				}),
			).rejects.toThrow('This project is being deleted');

			expect(await findCollection(refunds.id)).toMatchObject({ projectId: project.id });
			expect(await hasDeletionMarker(project.id)).toBe(false);
		});
	});

	describe('upload while the project is being deleted', () => {
		it('refuses the upload, and keeps no file row and no stored content', async () => {
			const refunds = await createCollection(project.id, 'Refunds');
			const binaryData = Container.get(BinaryDataRepository);
			const storedContentBefore = await binaryData.count();
			await Container.get(KnowledgeProjectDeletionRepository).beginDeletion(project.id);

			const response = await uploadFile(project.id, refunds.id, 'late.txt');

			expect(response.status).toBe(400);
			expect(response.body.message).toBe(
				"This project is being deleted. Files can't be uploaded to its knowledge collections.",
			);
			expect(
				await Container.get(DataSource)
					.getRepository(KnowledgeFile)
					.countBy({ knowledgeCollectionId: refunds.id }),
			).toBe(0);
			expect(await binaryData.count()).toBe(storedContentBefore);
		});
	});

	describe('user delete', () => {
		it('deletes the personal collections and their stored content without a transfer', async () => {
			const personalProject = await getPersonalProject(editor);
			const notes = await createCollection(personalProject.id, 'Notes');
			const file = await uploadStoredFile(personalProject.id, notes.id, 'notes.txt');

			await Container.get(UserService).deleteUser(owner, editor.id);

			expect(await findCollection(notes.id)).toBeNull();
			expect(await readStoredContent(file)).toBeNull();
			expect(await hasDeletionMarker(personalProject.id)).toBe(false);
		});

		it('moves the personal collections with their files to the user who gets the work', async () => {
			const personalProject = await getPersonalProject(editor);
			const notes = await createCollection(personalProject.id, 'Notes');
			const file = await uploadStoredFile(personalProject.id, notes.id, 'notes.txt');
			const updatedAtBefore = (await findCollection(notes.id))?.updatedAt;

			await Container.get(UserService).deleteUser(owner, editor.id, project.id);

			const moved = await findCollection(notes.id);
			expect(moved).toMatchObject({
				projectId: project.id,
				name: 'Notes',
				updatedAt: updatedAtBefore,
			});
			expect(await readStoredContent(file)).not.toBeNull();
		});

		it('adds the slug to a name that the other user already has', async () => {
			const personalProject = await getPersonalProject(editor);
			await createCollection(project.id, 'Notes');
			const notes = await createCollection(personalProject.id, 'Notes');

			await Container.get(UserService).deleteUser(owner, editor.id, project.id);

			expect(await findCollection(notes.id)).toMatchObject({
				projectId: project.id,
				name: `Notes (${notes.slug})`,
			});
		});

		it('keeps the user, the workflows and the collections when the move fails', async () => {
			const personalProject = await getPersonalProject(editor);
			const notes = await createCollection(personalProject.id, 'Notes');
			const file = await uploadStoredFile(personalProject.id, notes.id, 'notes.txt');
			const workflow = await createWorkflow({ name: 'Refund flow' }, editor);
			await Container.get(KnowledgeProjectDeletionRepository).beginDeletion(project.id);

			await expect(
				Container.get(UserService).deleteUser(owner, editor.id, project.id),
			).rejects.toThrow("This project is being deleted. Knowledge collections can't be moved");

			expect(await Container.get(UserRepository).findOneBy({ id: editor.id })).not.toBeNull();
			expect(
				await Container.get(SharedWorkflowRepository).existsBy({
					workflowId: workflow.id,
					projectId: personalProject.id,
				}),
			).toBe(true);
			expect(await findCollection(notes.id)).toMatchObject({ projectId: personalProject.id });
			expect(await readStoredContent(file)).not.toBeNull();
		});

		it('keeps the files and accepts uploads when the account delete fails', async () => {
			const personalProject = await getPersonalProject(editor);
			const notes = await createCollection(personalProject.id, 'Notes');
			const file = await uploadStoredFile(personalProject.id, notes.id, 'notes.txt');
			vi.spyOn(Container.get(UserRepository), 'deleteAccount').mockRejectedValueOnce(
				new Error('Database is down'),
			);

			await expect(Container.get(UserService).deleteUser(owner, editor.id)).rejects.toThrow(
				'Database is down',
			);

			expect(await readStoredContent(file)).not.toBeNull();
			expect((await uploadFile(personalProject.id, notes.id, 'later.txt')).status).toBe(200);
		});
	});
});
