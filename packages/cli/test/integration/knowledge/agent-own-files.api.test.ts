import { createTeamProject, linkUserToProject, testModules } from '@n8n/backend-test-utils';
import { ProjectRepository, type Project, type User } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AgentsService } from '@/modules/agents/agents.service';
import type { ProjectAgent } from '@/modules/agents/entities/agent.entity';
import {
	AgentFile,
	KnowledgeCollection,
	KnowledgeFile,
	SharedKnowledgeCollection,
} from '@/modules/knowledge/entities';
import { KnowledgeFileStore } from '@/modules/knowledge/files/knowledge-file-store';
import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import { KnowledgeSandboxProviderProxy } from '@/modules/knowledge/knowledge-sandbox-provider-proxy';
import { KnowledgeConfig } from '@/modules/knowledge/knowledge.config';
import { KnowledgeRetrievalService } from '@/modules/knowledge/retrieval/knowledge-retrieval.service';
import { KnowledgeMirrorService } from '@/modules/knowledge/retrieval/mirror.service';
import { ProjectService } from '@/services/project.service.ee';
import { SandboxSettingsService } from '@/services/sandbox-settings.service';

import { createAgent } from '../shared/db/agents';
import { createMember, createOwner } from '../shared/db/users';
import { setupTestServer } from '../shared/utils';

beforeAll(async () => {
	await testModules.loadModules(['knowledge', 'agents']);
});

// The test server registers module routes only when it loads an endpoint group.
const server = setupTestServer({ endpointGroups: ['ai'] });

describe('agent own file routes', () => {
	let project: Project;
	let owner: User;
	let editor: User;
	let agent: ProjectAgent;
	const defaultMaxTotalSizeMb = Container.get(KnowledgeConfig).maxTotalSizeMb;

	const filesPath = () => `/projects/${project.id}/agents/v2/${agent.id}/files`;

	async function upload(filename: string, content = 'hello') {
		return await server
			.authAgentFor(editor)
			.post(filesPath())
			.attach('files', Buffer.from(content), { filename, contentType: 'text/plain' });
	}

	const privateCollections = async () =>
		await Container.get(DataSource)
			.getRepository(KnowledgeCollection)
			.findBy({ agentId: agent.id });

	beforeEach(async () => {
		Container.get(KnowledgeConfig).collectionsEnabled = true;
		// The file routes need an Agent sandbox. No test here searches the files.
		vi.spyOn(Container.get(SandboxSettingsService), 'isAgentSandboxEnabled').mockReturnValue(true);
		vi.spyOn(Container.get(KnowledgeMirrorService), 'syncMirrorInBackground').mockResolvedValue();

		owner = await createOwner();
		project = await createTeamProject('Docs', owner);
		editor = await createMember();
		await linkUserToProject(editor, project, 'project:editor');
		agent = await createAgent({ name: 'Support agent', projectId: project.id });
	});

	afterEach(() => {
		vi.restoreAllMocks();
		Container.get(KnowledgeConfig).maxTotalSizeMb = defaultMaxTotalSizeMb;
	});

	it('stores an upload in a new private collection, then lists, reads and deletes it', async () => {
		const uploaded = await upload('guide.txt', 'hello');

		expect(uploaded.status).toBe(200);
		const [file] = uploaded.body.data;
		expect(file).toMatchObject({ agentId: agent.id, fileName: 'guide.txt', fileSizeBytes: 5 });

		const [collection] = await privateCollections();
		const personalProject = await Container.get(ProjectRepository).getPersonalProjectForUserOrFail(
			agent.identityId,
		);
		expect(collection).toMatchObject({
			kind: 'agent',
			name: `agent-${agent.id}`,
			slug: 'support_agent',
			projectId: personalProject.id,
			isGlobal: false,
			createdById: editor.id,
		});
		const dataSource = Container.get(DataSource);
		expect(
			await dataSource
				.getRepository(SharedKnowledgeCollection)
				.findBy({ knowledgeCollectionId: collection.id }),
		).toEqual([
			expect.objectContaining({
				projectId: personalProject.id,
				role: 'knowledgeCollection:owner',
			}),
		]);
		expect(await dataSource.getRepository(KnowledgeFile).findOneBy({ id: file.id })).toMatchObject({
			knowledgeCollectionId: collection.id,
			createdById: editor.id,
		});
		expect(await dataSource.getRepository(AgentFile).countBy({ agentId: agent.id })).toBe(0);

		const list = await server.authAgentFor(editor).get(filesPath()).expect(200);
		expect(list.body.data).toEqual([file]);

		const content = await server
			.authAgentFor(editor)
			.get(`${filesPath()}/${file.id}/content`)
			.expect(200);
		expect(content.body.data).toEqual({ content: 'hello', truncated: false });

		await server.authAgentFor(editor).delete(`${filesPath()}/${file.id}`).expect(200);
		expect((await server.authAgentFor(editor).get(filesPath()).expect(200)).body.data).toEqual([]);
		await server.authAgentFor(editor).get(`${filesPath()}/${file.id}/content`).expect(404);
	});

	it('lists no files and reads none for an agent without a private collection', async () => {
		expect((await server.authAgentFor(editor).get(filesPath()).expect(200)).body.data).toEqual([]);
		await server.authAgentFor(editor).get(`${filesPath()}/any-file/content`).expect(404);
		await server.authAgentFor(editor).delete(`${filesPath()}/any-file`).expect(200);
		expect(await privateCollections()).toEqual([]);
	});

	it('refuses a file name that the agent already has, with the agent wording', async () => {
		expect((await upload('guide.txt')).status).toBe(200);

		const response = await upload('guide.txt', 'other content');

		expect(response.status).toBe(400);
		expect(response.body.message).toBe(
			'A knowledge file named "guide.txt" already exists for this agent',
		);
	});

	it('refuses an upload above the storage limit of the agent', async () => {
		Container.get(KnowledgeConfig).maxTotalSizeMb = 1;

		const response = await upload('large.txt', 'x'.repeat(1024 * 1024 + 1));

		expect(response.status).toBe(400);
		expect(response.body.message).toMatch(/^Not enough storage\. These files need /);
	});

	it('counts the files of the private collection for the storage limit of the agent', async () => {
		Container.get(KnowledgeConfig).maxTotalSizeMb = 1;
		expect((await upload('first.txt', 'x'.repeat(1024 * 1024 - 2))).status).toBe(200);

		const response = await upload('second.txt', 'abc');

		expect(response.status).toBe(400);
		expect(response.body.message).toMatch(/^Not enough storage\. These files need /);
	});

	it('creates one private collection for two first uploads at the same time', async () => {
		const [first, second] = await Promise.all([upload('a.txt'), upload('b.txt')]);

		expect([first.status, second.status]).toEqual([200, 200]);
		const collections = await privateCollections();
		expect(collections).toHaveLength(1);
		expect(
			await Container.get(DataSource)
				.getRepository(KnowledgeFile)
				.countBy({ knowledgeCollectionId: collections[0].id }),
		).toBe(2);
	});

	describe('with a file of the agent in agent_files', () => {
		let agentFile: { id: string };

		beforeEach(async () => {
			// The file is in `agent_files` because it was uploaded while collections were off.
			Container.get(KnowledgeConfig).collectionsEnabled = false;
			const uploaded = await upload('old.txt', 'old');
			expect(uploaded.status).toBe(200);
			agentFile = uploaded.body.data[0];
			Container.get(KnowledgeConfig).collectionsEnabled = true;
		});

		it('lists it before the files of the private collection, and reads and deletes it', async () => {
			const [newFile] = (await upload('new.txt')).body.data;

			const list = await server.authAgentFor(editor).get(filesPath()).expect(200);
			expect(list.body.data).toEqual([agentFile, newFile]);

			const content = await server
				.authAgentFor(editor)
				.get(`${filesPath()}/${agentFile.id}/content`)
				.expect(200);
			expect(content.body.data).toEqual({ content: 'old', truncated: false });

			await server.authAgentFor(editor).delete(`${filesPath()}/${agentFile.id}`).expect(200);
			expect(
				await Container.get(DataSource).getRepository(AgentFile).countBy({ agentId: agent.id }),
			).toBe(0);
			expect((await server.authAgentFor(editor).get(filesPath()).expect(200)).body.data).toEqual([
				newFile,
			]);
		});

		it('refuses an upload with its name, with the agent wording', async () => {
			const response = await upload('old.txt', 'other content');

			expect(response.status).toBe(400);
			expect(response.body.message).toBe(
				'A knowledge file named "old.txt" already exists for this agent',
			);
		});

		it('counts it for the storage limit of the agent', async () => {
			Container.get(KnowledgeConfig).maxTotalSizeMb = 1;

			// With the 3 bytes of `old.txt`, this is 1 byte above the limit.
			const response = await upload('large.txt', 'x'.repeat(1024 * 1024 - 2));

			expect(response.status).toBe(400);
			expect(response.body.message).toMatch(/^Not enough storage\. These files need /);
		});
	});

	it('lists, reads, counts and deletes a file of the private collection after collections go off', async () => {
		Container.get(KnowledgeConfig).maxTotalSizeMb = 1;
		const [file] = (await upload('private.txt', 'private')).body.data;
		Container.get(KnowledgeConfig).collectionsEnabled = false;

		const list = await server.authAgentFor(editor).get(filesPath()).expect(200);
		expect(list.body.data).toEqual([file]);
		const content = await server
			.authAgentFor(editor)
			.get(`${filesPath()}/${file.id}/content`)
			.expect(200);
		expect(content.body.data).toEqual({ content: 'private', truncated: false });

		// With the 7 bytes of `private.txt`, this is 1 byte above the limit.
		expect((await upload('large.txt', 'x'.repeat(1024 * 1024 - 6))).status).toBe(400);

		await server.authAgentFor(editor).delete(`${filesPath()}/${file.id}`).expect(200);
		expect((await server.authAgentFor(editor).get(filesPath()).expect(200)).body.data).toEqual([]);
	});

	it('refuses a file name of the private collection when collections are off', async () => {
		expect((await upload('guide.txt')).status).toBe(200);
		Container.get(KnowledgeConfig).collectionsEnabled = false;

		const response = await upload('guide.txt', 'other content');

		expect(response.status).toBe(400);
		expect(response.body.message).toBe(
			'A knowledge file named "guide.txt" already exists for this agent',
		);
	});

	it('stores an upload in the agent files when collections are off', async () => {
		Container.get(KnowledgeConfig).collectionsEnabled = false;

		const uploaded = await upload('guide.txt', 'hello');

		expect(uploaded.status).toBe(200);
		const [file] = uploaded.body.data;
		expect(await privateCollections()).toEqual([]);
		expect(
			await Container.get(DataSource).getRepository(AgentFile).findOneBy({ id: file.id }),
		).toMatchObject({ agentId: agent.id, fileName: 'guide.txt' });
		expect((await server.authAgentFor(editor).get(filesPath()).expect(200)).body.data).toEqual([
			file,
		]);
	});

	it('retrieves the agent files and the private collection with collections on and off', async () => {
		// The file list needs no sandbox, so the test skips the sandbox configuration check.
		vi.spyOn(Container.get(KnowledgeSandboxProviderProxy), 'assertConfiguration').mockReturnValue();
		const retrieval = Container.get(KnowledgeRetrievalService);
		const scope: KnowledgeConsumerScope = {
			kind: 'agent',
			projectId: project.id,
			agentId: agent.id,
		};
		const mirroredFiles = async () =>
			(await retrieval.findFiles(scope, { pattern: '*' })).files.map(({ file }) => file);

		Container.get(KnowledgeConfig).collectionsEnabled = false;
		await expect(retrieval.hasFiles(scope)).resolves.toBe(false);
		expect((await upload('own.txt')).status).toBe(200);

		// An agent with files only in `agent_files` keeps them with collections on.
		Container.get(KnowledgeConfig).collectionsEnabled = true;
		await expect(retrieval.hasFiles(scope)).resolves.toBe(true);
		expect(await mirroredFiles()).toEqual(['own.txt']);

		expect((await upload('private.txt')).status).toBe(200);
		expect(await mirroredFiles()).toEqual(['own.txt', 'private.txt']);

		Container.get(KnowledgeConfig).collectionsEnabled = false;
		expect(await mirroredFiles()).toEqual(['own.txt', 'private.txt']);
	});

	it.each(['agent', 'project'] as const)(
		'deletes the stored content of the agent files and the private collection files on a %s delete',
		async (deleted) => {
			expect((await upload('private.txt', 'private')).status).toBe(200);
			// The delete does not read the flag, so the private collection goes also with collections off.
			Container.get(KnowledgeConfig).collectionsEnabled = false;
			expect((await upload('own.txt', 'own')).status).toBe(200);

			const dataSource = Container.get(DataSource);
			const [collection] = await privateCollections();
			const storedFiles = [
				...(await dataSource.getRepository(AgentFile).findBy({ agentId: agent.id })),
				...(await dataSource
					.getRepository(KnowledgeFile)
					.findBy({ knowledgeCollectionId: collection.id })),
			];
			const fileStore = Container.get(KnowledgeFileStore);
			const storedContent = async () =>
				await Promise.all(
					storedFiles.map(async (file) => (await fileStore.readAsBuffer(file))?.toString() ?? null),
				);
			expect(await storedContent()).toEqual(['own', 'private']);

			if (deleted === 'agent') {
				await Container.get(AgentsService).delete(agent.id, owner, project.id);
			} else {
				await Container.get(ProjectService).deleteProject(owner, project.id);
			}

			expect(await privateCollections()).toEqual([]);
			expect(await dataSource.getRepository(AgentFile).countBy({ agentId: agent.id })).toBe(0);
			expect(
				await dataSource
					.getRepository(KnowledgeFile)
					.countBy({ knowledgeCollectionId: collection.id }),
			).toBe(0);
			expect(await storedContent()).toEqual([null, null]);
		},
	);
});
