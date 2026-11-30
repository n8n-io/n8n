import {
	createTeamProject,
	getPersonalProject,
	linkUserToProject,
	testModules,
} from '@n8n/backend-test-utils';
import { BinaryDataRepository, SettingsRepository, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { StorageConfig } from 'n8n-core';

import { KnowledgeFile } from '@/modules/knowledge/entities';
import { KnowledgeFileStore } from '@/modules/knowledge/files/knowledge-file-store';
import { KnowledgeConfig } from '@/modules/knowledge/knowledge.config';
import { KnowledgeProjectDeletionRepository } from '@/modules/knowledge/repositories/knowledge-project-deletion.repository';
import { ProjectService } from '@/services/project.service.ee';
import { UserService } from '@/services/user.service';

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
		return response.body.data as { id: string };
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
				expect(file.storedAt).toBe('db');
				expect(await readStoredContent(file)).toBeNull();
			}
			expect(await readStoredContent(otherFile)).not.toBeNull();
			expect(await hasDeletionMarker(project.id)).toBe(false);
		});

		it('deletes the stored content when the content is on the filesystem', async () => {
			const storageConfig = Container.get(StorageConfig);
			const previousMode = storageConfig.mode;
			storageConfig.mode = 'filesystem';

			try {
				const refunds = await createCollection(project.id, 'Refunds');
				const file = await uploadStoredFile(project.id, refunds.id, 'refunds.txt');
				expect(file.storedAt).toBe('fs');
				expect(await readStoredContent(file)).not.toBeNull();

				await Container.get(ProjectService).deleteProject(owner, project.id);

				expect(await readStoredContent(file)).toBeNull();
			} finally {
				storageConfig.mode = previousMode;
			}
		});

		it('deletes the stored content when the collections flag is off', async () => {
			const refunds = await createCollection(project.id, 'Refunds');
			const file = await uploadStoredFile(project.id, refunds.id, 'refunds.txt');
			Container.get(KnowledgeConfig).collectionsEnabled = false;

			await Container.get(ProjectService).deleteProject(owner, project.id);

			expect(await readStoredContent(file)).toBeNull();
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
		it('deletes the stored content of the collections of the personal project', async () => {
			const personalProject = await getPersonalProject(editor);
			const notes = await createCollection(personalProject.id, 'Notes');
			const file = await uploadStoredFile(personalProject.id, notes.id, 'notes.txt');

			await Container.get(UserService).deleteUser(owner, editor.id);

			expect(await readStoredContent(file)).toBeNull();
			expect(await hasDeletionMarker(personalProject.id)).toBe(false);
		});

		it('deletes the stored content of the personal collections when the work goes to another user', async () => {
			const personalProject = await getPersonalProject(editor);
			const notes = await createCollection(personalProject.id, 'Notes');
			const file = await uploadStoredFile(personalProject.id, notes.id, 'notes.txt');
			const transferee = await getPersonalProject(owner);

			await Container.get(UserService).deleteUser(owner, editor.id, transferee.id);

			expect(await readStoredContent(file)).toBeNull();
			expect(await hasDeletionMarker(personalProject.id)).toBe(false);
		});
	});
});
