import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { BinaryDataRepository, ProjectRepository, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { createAgent } from '@test-integration/db/agents';

import { AgentKnowledgeService } from '@/modules/agents/agent-knowledge.service';
import { AgentSandboxRuntimeService } from '@/modules/agents/agent-sandbox-runtime.service';
import { AgentsService } from '@/modules/agents/agents.service';
import type { ProjectAgent } from '@/modules/agents/entities/agent.entity';
import { AgentProjectDeletionRepository } from '@/modules/agents/repositories/agent-project-deletion.repository';
import { registerKnowledgeAdapters } from '@/modules/agents/register-knowledge-adapters';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import {
	AgentFile,
	KnowledgeCollection,
	KnowledgeFile,
	SharedKnowledgeCollection,
} from '@/modules/knowledge/entities';
import { privateCollectionName } from '@/modules/knowledge/files/own-file-source.service';
import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import { KnowledgeConfig } from '@/modules/knowledge/knowledge.config';
import { KnowledgeCollectionRepository } from '@/modules/knowledge/repositories/knowledge-collection.repository';
import { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import { KnowledgeMirrorService } from '@/modules/knowledge/retrieval/mirror.service';
import { ProjectService } from '@/services/project.service.ee';

import { createOwner } from '../shared/db/users';

/**
 * The own files of an agent through the agents facade, with collections on:
 * they live in the private collection of the agent, which the first upload
 * creates, and go with the agent.
 */
describe('Own files of an agent in its private collection', () => {
	let dataSource: DataSource;
	let owner: User;
	let project: Project;
	let agent: ProjectAgent;
	let personalProject: Project;
	let facade: AgentKnowledgeService;
	let binaryData: BinaryDataRepository;

	beforeAll(async () => {
		await testModules.loadModules(['knowledge', 'agents']);
		await testDb.init();
		// `loadModules` skips the module init that registers the sandbox provider of the mirror.
		registerKnowledgeAdapters();
		dataSource = Container.get(DataSource);
		facade = Container.get(AgentKnowledgeService);
		binaryData = Container.get(BinaryDataRepository);
	});

	beforeEach(async () => {
		Container.get(KnowledgeConfig).collectionsEnabled = true;
		// No sandbox in these tests: the mirror refresh and the teardown are the job of other tests.
		vi.spyOn(Container.get(KnowledgeMirrorService), 'syncMirrorInBackground').mockImplementation(
			() => {},
		);
		vi.spyOn(
			Container.get(AgentSandboxRuntimeService),
			'destroyKnowledgeSandbox',
		).mockResolvedValue();
		vi.spyOn(facade, 'destroyKnowledgeSandbox').mockResolvedValue();

		owner = await createOwner();
		project = await createTeamProject('Support', owner);
		agent = await createAgent({ name: 'Café FAQ', projectId: project.id });
		personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			agent.identityId,
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		Container.get(KnowledgeConfig).collectionsEnabled = false;
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	const upload = async (files: Array<{ fileName: string; content: string }>, target = agent) =>
		await facade.uploadTextFiles(target.id, target.projectId, files);

	const privateCollections = async (agentId = agent.id) =>
		await dataSource.getRepository(KnowledgeCollection).findBy({ agentId });

	const collectionFiles = async (collectionId: string) =>
		await dataSource.getRepository(KnowledgeFile).findBy({ knowledgeCollectionId: collectionId });

	const agentFileRows = async (agentId = agent.id) =>
		await dataSource.getRepository(AgentFile).findBy({ agentId });

	const storedContent = async (storageKey: string) =>
		await binaryData.findContentByFileId(storageKey);

	it('creates the private collection on the first upload and reuses it on the next', async () => {
		const [first] = await upload([{ fileName: 'hours.md', content: 'Open 9 to 5.' }]);

		expect(first.file).toMatchObject({
			agentId: agent.id,
			fileName: 'hours.md',
			mimeType: 'text/markdown',
			fileSizeBytes: 12,
		});

		const [collection, ...others] = await privateCollections();
		expect(others).toEqual([]);
		expect(collection).toMatchObject({
			kind: 'agent',
			agentId: agent.id,
			projectId: personalProject.id,
			name: privateCollectionName(agent.id),
			slug: 'cafe_faq',
			isGlobal: false,
			createdById: null,
			description: null,
		});
		// KNO-361 reads the owner row for access. A wrong row would stay invisible until then.
		expect(
			await dataSource
				.getRepository(SharedKnowledgeCollection)
				.findBy({ knowledgeCollectionId: collection.id }),
		).toEqual([
			expect.objectContaining({ projectId: personalProject.id, role: 'knowledgeCollection:owner' }),
		]);

		const [row] = await collectionFiles(collection.id);
		expect(row).toMatchObject({
			id: first.file.id,
			name: 'hours.md',
			storedAt: 'db',
			createdById: null,
		});
		expect(await storedContent(row.storageKey)).toEqual(Buffer.from('Open 9 to 5.'));
		expect(await agentFileRows()).toEqual([]);

		await upload([{ fileName: 'returns.md', content: 'Thirty days.' }]);

		expect(await privateCollections()).toHaveLength(1);
		expect((await collectionFiles(collection.id)).map((file) => file.name).sort()).toEqual([
			'hours.md',
			'returns.md',
		]);
	});

	it('keeps the private collection out of the collection list of its home project', async () => {
		await upload([{ fileName: 'hours.md', content: 'Open 9 to 5.' }]);

		const listed = await Container.get(KnowledgeCollectionRepository).findSharedSummaries(
			[personalProject.id, project.id],
			{},
		);

		expect(listed).toEqual([]);
	});

	it('lists and deletes the files of the private collection, with their content', async () => {
		const [hours, returns] = await upload([
			{ fileName: 'hours.md', content: 'Open 9 to 5.' },
			{ fileName: 'returns.md', content: 'Thirty days.' },
		]);
		const [collection] = await privateCollections();
		const [hoursRow] = (await collectionFiles(collection.id)).filter(
			(file) => file.id === hours.file.id,
		);

		// Sorted: the two rows of one upload can share a creation time.
		expect(
			(await facade.listFiles(agent.id, project.id)).map((file) => file.fileName).sort(),
		).toEqual(['hours.md', 'returns.md']);

		await expect(facade.deleteFile(agent.id, project.id, hours.file.id)).resolves.toBe(true);

		expect((await facade.listFiles(agent.id, project.id)).map((file) => file.id)).toEqual([
			returns.file.id,
		]);
		expect(await storedContent(hoursRow.storageKey)).toBeNull();
		await expect(facade.deleteFile(agent.id, project.id, hours.file.id)).resolves.toBe(false);

		await expect(facade.deleteFile(agent.id, project.id, returns.file.id)).resolves.toBe(true);

		// An emptied private collection stays for the next upload.
		expect(await facade.listFiles(agent.id, project.id)).toEqual([]);
		expect(await privateCollections()).toHaveLength(1);
		expect(await collectionFiles(collection.id)).toEqual([]);
	});

	it('refuses a name that the private collection already has, as for agent_files', async () => {
		await upload([{ fileName: 'hours.md', content: 'Open 9 to 5.' }]);

		await expect(upload([{ fileName: 'hours.md', content: 'Open 8 to 6.' }])).rejects.toMatchObject(
			{
				reason: 'duplicate_name',
				message: 'A knowledge file named "hours.md" already exists for this agent',
			},
		);
	});

	it('uses agent_files with collections off, and neither source shows the files of the other', async () => {
		await upload([{ fileName: 'private.md', content: 'In the collection.' }]);
		Container.get(KnowledgeConfig).collectionsEnabled = false;

		const [legacy] = await upload([{ fileName: 'legacy.md', content: 'In agent_files.' }]);

		expect((await agentFileRows()).map((file) => file.id)).toEqual([legacy.file.id]);
		expect(await privateCollections()).toHaveLength(1);
		expect((await facade.listFiles(agent.id, project.id)).map((file) => file.fileName)).toEqual([
			'legacy.md',
		]);

		Container.get(KnowledgeConfig).collectionsEnabled = true;

		expect((await facade.listFiles(agent.id, project.id)).map((file) => file.fileName)).toEqual([
			'private.md',
		]);
	});

	it('retrieves the own files from the source that the flag selects', async () => {
		// `findFiles` answers from the database, so it runs without a sandbox.
		vi.spyOn(Container.get(AgentSandboxRuntimeService), 'isEnabled').mockReturnValue(true);
		const retrieval = Container.get(KnowledgeRetrievalService);
		const scope: KnowledgeConsumerScope = {
			kind: 'agent',
			projectId: project.id,
			agentId: agent.id,
		};
		const found = async () =>
			(await retrieval.findFiles(scope, { pattern: '*' })).files.map((file) => ({
				file: file.file,
				fileId: file.fileId,
			}));

		await expect(retrieval.hasFiles(scope)).resolves.toBe(false);

		const [privateFile] = await upload([{ fileName: 'private.md', content: 'In the collection.' }]);

		await expect(retrieval.hasFiles(scope)).resolves.toBe(true);
		expect(await found()).toEqual([{ file: 'private.md', fileId: privateFile.file.id }]);

		Container.get(KnowledgeConfig).collectionsEnabled = false;

		await expect(retrieval.hasFiles(scope)).resolves.toBe(false);
		expect(await found()).toEqual([]);

		const [legacy] = await upload([{ fileName: 'legacy.md', content: 'In agent_files.' }]);

		await expect(retrieval.hasFiles(scope)).resolves.toBe(true);
		expect(await found()).toEqual([{ file: 'legacy.md', fileId: legacy.file.id }]);
	});

	it('refuses an upload while the service account of the agent is being deleted', async () => {
		const projectDeletion = Container.get(AgentProjectDeletionRepository);
		await projectDeletion.beginDeletion(personalProject.id);

		await expect(upload([{ fileName: 'hours.md', content: 'Open 9 to 5.' }])).rejects.toThrow(
			'This project is being deleted. Agent writes are unavailable.',
		);
		expect(await privateCollections()).toEqual([]);

		await projectDeletion.completeDeletion(personalProject.id);

		await expect(upload([{ fileName: 'hours.md', content: 'Open 9 to 5.' }])).resolves.toHaveLength(
			1,
		);
	});

	it('deletes the private collection, its rows and its content with the agent, and keeps the collection of another agent', async () => {
		const [deleted] = await upload([{ fileName: 'hours.md', content: 'Open 9 to 5.' }]);
		const kept = await createAgent({ name: 'Kept agent', projectId: project.id });
		const [keptFile] = await upload([{ fileName: 'kept.md', content: 'Stays.' }], kept);
		const [collection] = await privateCollections();
		const [row] = await collectionFiles(collection.id);
		const [keptCollection] = await privateCollections(kept.id);
		const [keptRow] = await collectionFiles(keptCollection.id);

		await Container.get(AgentsService).delete(agent.id, owner, project.id);

		expect(await Container.get(AgentRepository).findById(agent.id)).toBeNull();
		expect(await privateCollections()).toEqual([]);
		expect(await dataSource.getRepository(KnowledgeFile).findBy({ id: deleted.file.id })).toEqual(
			[],
		);
		expect(await storedContent(row.storageKey)).toBeNull();
		// The service account passes the team project as its transferee. Nothing moves there.
		expect(
			await dataSource.getRepository(KnowledgeCollection).findBy({ projectId: project.id }),
		).toEqual([]);
		expect(
			await dataSource
				.getRepository(KnowledgeCollection)
				.findBy({ name: privateCollectionName(agent.id) }),
		).toEqual([]);

		expect(await privateCollections(kept.id)).toHaveLength(1);
		expect(
			await dataSource.getRepository(KnowledgeFile).findBy({ id: keptFile.file.id }),
		).toHaveLength(1);
		expect(await storedContent(keptRow.storageKey)).toEqual(Buffer.from('Stays.'));
	});

	it('deletes the content of both sources with the agent, whatever the flag says', async () => {
		const [privateFile] = await upload([{ fileName: 'private.md', content: 'In the collection.' }]);
		Container.get(KnowledgeConfig).collectionsEnabled = false;
		const [legacy] = await upload([{ fileName: 'legacy.md', content: 'In agent_files.' }]);
		const [collection] = await privateCollections();
		const [privateRow] = await collectionFiles(collection.id);
		const [legacyRow] = await agentFileRows();
		expect(privateRow.id).toBe(privateFile.file.id);
		expect(legacyRow.id).toBe(legacy.file.id);

		await Container.get(AgentsService).delete(agent.id, owner, project.id);

		expect(await privateCollections()).toEqual([]);
		expect(await agentFileRows()).toEqual([]);
		expect(await storedContent(privateRow.storageKey)).toBeNull();
		expect(await storedContent(legacyRow.storageKey)).toBeNull();
	});

	it('deletes the private collections of the agents of a project with the project', async () => {
		await upload([{ fileName: 'hours.md', content: 'Open 9 to 5.' }]);
		const otherProject = await createTeamProject('Kept project', owner);
		const kept = await createAgent({ name: 'Kept agent', projectId: otherProject.id });
		await upload([{ fileName: 'kept.md', content: 'Stays.' }], kept);
		const [collection] = await privateCollections();
		const [row] = await collectionFiles(collection.id);

		await Container.get(ProjectService).deleteProject(owner, project.id);

		expect(await Container.get(ProjectRepository).findOneBy({ id: project.id })).toBeNull();
		expect(await Container.get(AgentRepository).findById(agent.id)).toBeNull();
		expect(await privateCollections()).toEqual([]);
		expect(await storedContent(row.storageKey)).toBeNull();
		expect(await privateCollections(kept.id)).toHaveLength(1);
	});
});
